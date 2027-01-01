import * as THREE from 'three';

import { CameraMode } from './types';

export interface CameraState3D {
  mode: CameraMode;
  fov: number;
  pitchDeg: number;
  yawDeg: number;
  zoom: number;
  target: THREE.Vector3;
}

const DEG2RAD = Math.PI / 180;

/**
 * Manages smooth switching between:
 * - `diablo-persp`: narrow-FOV perspective (~28°–35° FOV, ~45°–55° pitch), rotatable around target cell
 * - `diablo-ortho`: orthographic projection at matching pitch/yaw & apparent framing
 * - `top-down`: strict overhead projection (pitch = 89.5° to preserve clean yaw orientation)
 * - `free`: unlocked orbital/free pitch & yaw camera
 *
 * Reuses internal scratch vectors so zero per-frame allocations occur.
 */
export class CameraController3D {
  readonly perspectiveCamera: THREE.PerspectiveCamera;
  readonly orthographicCamera: THREE.OrthographicCamera;

  private readonly _target = new THREE.Vector3(0.5, 0.5, 0.5);
  private readonly _offset = new THREE.Vector3();
  private readonly _forward = new THREE.Vector3();
  private readonly _right = new THREE.Vector3();

  private _mode: CameraMode = 'diablo-persp';
  private _fov = 32;
  private _pitchDeg = 50;
  private _yawDeg = 35;
  private _zoom = 16;
  private _aspect = 16 / 9;
  private _onChange: (() => void) | null = null;

  constructor(aspect: number) {
    this._aspect = Math.max(0.1, aspect);
    this.perspectiveCamera = new THREE.PerspectiveCamera(this._fov, this._aspect, 0.25, 220);
    this.orthographicCamera = new THREE.OrthographicCamera(-10, 10, 10, -10, -80, 220);
    this.updateCameraMatrices();
  }

  get activeCamera(): THREE.PerspectiveCamera | THREE.OrthographicCamera {
    return this._mode === 'diablo-ortho' ? this.orthographicCamera : this.perspectiveCamera;
  }

  get mode(): CameraMode { return this._mode; }
  get fov(): number { return this._fov; }
  get pitchDeg(): number { return this._pitchDeg; }
  get yawDeg(): number { return this._yawDeg; }
  get zoom(): number { return this._zoom; }
  get target(): THREE.Vector3 { return this._target; }

  setOnChange(cb: (() => void) | null): void {
    this._onChange = cb;
  }

  setAspect(aspect: number): void {
    this._aspect = Math.max(0.1, aspect);
    this.updateCameraMatrices();
  }

  applyConfig(params: {
    mode: CameraMode;
    fov: number;
    pitchDeg: number;
    yawDeg: number;
    zoom: number;
    target?: { x: number; y: number; z: number };
  }): void {
    this._mode = params.mode;
    this._fov = THREE.MathUtils.clamp(params.fov, 15, 75);
    // Allow Free camera to pitch below horizontal (down to -75°) to inspect ceiling undersides!
    const minPitch = params.mode === 'free' ? -75 : 12;
    this._pitchDeg = THREE.MathUtils.clamp(params.pitchDeg, minPitch, 89);
    this._yawDeg = params.yawDeg;
    this._zoom = THREE.MathUtils.clamp(params.zoom, 5, 65);
    if (params.target) {
      this._target.set(params.target.x, params.target.y, params.target.z);
    }
    this.updateCameraMatrices();
  }

  setTarget(x: number, y: number, z: number): void {
    this._target.set(x, y, z);
    this.updateCameraMatrices();
  }

  orbitBy(deltaYawDeg: number, deltaPitchDeg: number): void {
    this._yawDeg = (this._yawDeg + deltaYawDeg) % 360;
    if (this._mode === 'free') {
      this._pitchDeg = THREE.MathUtils.clamp(this._pitchDeg + deltaPitchDeg, -75, 88);
    } else if (this._mode === 'diablo-persp' || this._mode === 'diablo-ortho') {
      this._pitchDeg = THREE.MathUtils.clamp(this._pitchDeg + deltaPitchDeg, 28, 72);
    }
    this.updateCameraMatrices();
  }

  panOnXZ(deltaScreenX: number, deltaScreenY: number): void {
    // Move target along camera-projected horizontal ground axes
    const yawRad = this._yawDeg * DEG2RAD;
    this._right.set(Math.cos(yawRad), 0, -Math.sin(yawRad));
    this._forward.set(-Math.sin(yawRad), 0, -Math.cos(yawRad));
    const scale = this._zoom * 0.0018;
    this._target.addScaledVector(this._right, -deltaScreenX * scale);
    this._target.addScaledVector(this._forward, deltaScreenY * scale);
    this.updateCameraMatrices();
  }

  zoomBy(deltaFactor: number): void {
    this._zoom = THREE.MathUtils.clamp(this._zoom * deltaFactor, 5, 65);
    this.updateCameraMatrices();
  }

  getForwardDirection(out: THREE.Vector3): THREE.Vector3 {
    const cam = this.activeCamera;
    out.subVectors(this._target, cam.position);
    if (out.lengthSq() > 1e-8) {
      out.normalize();
    } else {
      out.set(0, -1, 0);
    }
    return out;
  }

  updateCameraMatrices(): void {
    const effectivePitchDeg = this._mode === 'top-down' ? 89.2 : this._pitchDeg;
    const pitchRad = effectivePitchDeg * DEG2RAD;
    const yawRad = this._yawDeg * DEG2RAD;

    // For perspective camera, scale distance inversely with tan(fov/2) so changing FOV
    // keeps the target room framed at a consistent apparent size (great for FOV comparisons!)
    const refTan = Math.tan(16 * DEG2RAD); // reference 32° FOV
    const curTan = Math.tan((this._fov * 0.5) * DEG2RAD);
    const perspDist = this._zoom * (refTan / curTan);

    const horiz = Math.cos(pitchRad);
    const vert = Math.sin(pitchRad);

    // Perspective camera
    this._offset.set(
      Math.sin(yawRad) * horiz * perspDist,
      vert * perspDist,
      Math.cos(yawRad) * horiz * perspDist
    );
    this.perspectiveCamera.fov = this._fov;
    this.perspectiveCamera.aspect = this._aspect;
    this.perspectiveCamera.position.copy(this._target).add(this._offset);
    this.perspectiveCamera.lookAt(this._target);
    this.perspectiveCamera.updateProjectionMatrix();
    this.perspectiveCamera.updateMatrixWorld(true);

    // Orthographic camera matching the exact apparent half-height at target plane
    const halfH = this._zoom * refTan;
    const halfW = halfH * this._aspect;
    const orthoDist = 42;
    this._offset.set(
      Math.sin(yawRad) * horiz * orthoDist,
      vert * orthoDist,
      Math.cos(yawRad) * horiz * orthoDist
    );
    this.orthographicCamera.left = -halfW;
    this.orthographicCamera.right = halfW;
    this.orthographicCamera.top = halfH;
    this.orthographicCamera.bottom = -halfH;
    this.orthographicCamera.position.copy(this._target).add(this._offset);
    this.orthographicCamera.lookAt(this._target);
    this.orthographicCamera.updateProjectionMatrix();
    this.orthographicCamera.updateMatrixWorld(true);

    this._onChange?.();
  }
}
