import * as THREE from 'three';
import type { WebGPURenderer } from 'three/webgpu';

import { OCT_ATLAS_HEIGHT, OCT_ATLAS_WIDTH } from './octahedral3d';

/**
 * Owns the 2048x1024 RGBA8 cached per-observer octahedral hit-distance atlas
 * render target and the offscreen fullscreen quad used to bake it on demand.
 */
export class OctahedralBaker3D {
  private readonly _renderTarget: THREE.RenderTarget;
  private readonly _quadGeom: THREE.BufferGeometry;
  private readonly _quadMesh: THREE.Mesh;
  private readonly _bakeScene: THREE.Scene;
  private readonly _bakeCamera: THREE.OrthographicCamera;
  private _disposed = false;

  constructor() {
    const rt = new THREE.RenderTarget(OCT_ATLAS_WIDTH, OCT_ATLAS_HEIGHT, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    });
    rt.texture.wrapS = THREE.ClampToEdgeWrapping;
    rt.texture.wrapT = THREE.ClampToEdgeWrapping;
    rt.texture.colorSpace = THREE.NoColorSpace;
    this._renderTarget = rt;

    const quadGeom = new THREE.PlaneGeometry(2, 2);
    this._quadGeom = quadGeom;
    this._quadMesh = new THREE.Mesh(quadGeom);
    this._bakeScene = new THREE.Scene();
    this._bakeScene.add(this._quadMesh);
    this._bakeCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  }

  get texture(): THREE.Texture {
    return this._renderTarget.texture;
  }

  bake(renderer: WebGPURenderer, bakeMaterial: THREE.Material): void {
    if (this._disposed) {
      return;
    }
    if (this._quadMesh.material !== bakeMaterial) {
      this._quadMesh.material = bakeMaterial;
    }
    const prevRt = renderer.getRenderTarget();
    try {
      renderer.setRenderTarget(this._renderTarget);
      renderer.render(this._bakeScene, this._bakeCamera);
    } finally {
      renderer.setRenderTarget(prevRt);
    }
  }

  dispose(): void {
    if (this._disposed) {
      return;
    }
    this._disposed = true;
    this._quadGeom.dispose();
    this._renderTarget.dispose();
  }
}
