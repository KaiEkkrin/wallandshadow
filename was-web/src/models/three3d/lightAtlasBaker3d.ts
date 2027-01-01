import * as THREE from 'three';
import type { WebGPURenderer } from 'three/webgpu';

import { computeTileNdcRect } from './lightAtlas3d';

function createAtlasRenderTarget(
  cols: number,
  rows: number,
  tileSize: number
): THREE.RenderTarget {
  const rt = new THREE.RenderTarget(cols * tileSize, rows * tileSize, {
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
  return rt;
}

/**
 * Tile-selective offscreen baker for `cols × rows` octahedral hit-distance atlases.
 * Uses a single `InstancedMesh` of unit quads carrying an `aTileIndex` instanced
 * attribute so any subset of dirty tiles bakes in one draw call while untouched
 * tiles remain intact via `autoClear = false`.
 */
export class TileSelectiveAtlasBaker3D {
  private readonly _cols: number;
  private readonly _rows: number;
  private readonly _capacity: number;
  private _tileSize: number;
  private _renderTarget: THREE.RenderTarget;
  private readonly _quadGeom: THREE.BufferGeometry;
  private readonly _tileIndexAttr: THREE.InstancedBufferAttribute;
  private readonly _quadMesh: THREE.InstancedMesh;
  private readonly _bakeScene: THREE.Scene;
  private readonly _bakeCamera: THREE.OrthographicCamera;
  private readonly _tmpMatrix = new THREE.Matrix4();
  private readonly _tmpPos = new THREE.Vector3();
  private readonly _tmpQuat = new THREE.Quaternion();
  private readonly _tmpScale = new THREE.Vector3();
  private _disposed = false;

  constructor(cols: number, rows: number, tileSize: number) {
    if (!Number.isInteger(cols) || cols <= 0 || !Number.isInteger(rows) || rows <= 0) {
      throw new RangeError(`Invalid atlas grid dimensions: ${cols}x${rows}`);
    }
    if (!Number.isInteger(tileSize) || tileSize <= 0) {
      throw new RangeError(`Invalid atlas tileSize: ${tileSize}`);
    }
    this._cols = cols;
    this._rows = rows;
    this._capacity = cols * rows;
    this._tileSize = tileSize;
    this._renderTarget = createAtlasRenderTarget(cols, rows, tileSize);

    const quadGeom = new THREE.PlaneGeometry(1, 1);
    const tileIndexAttr = new THREE.InstancedBufferAttribute(new Float32Array(this._capacity), 1);
    tileIndexAttr.setUsage(THREE.DynamicDrawUsage);
    quadGeom.setAttribute('aTileIndex', tileIndexAttr);
    this._quadGeom = quadGeom;
    this._tileIndexAttr = tileIndexAttr;

    const mesh = new THREE.InstancedMesh(quadGeom, new THREE.MeshBasicMaterial(), this._capacity);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.count = 0;
    this._defaultMaterial = mesh.material;
    this._quadMesh = mesh;

    this._bakeScene = new THREE.Scene();
    this._bakeScene.add(mesh);
    // Keep z = 0 centered inside [-1, 1] clip depth on both WebGPU [0, 1] and WebGL2 [-1, 1].
    this._bakeCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
  }

  private readonly _defaultMaterial: THREE.Material;

  get texture(): THREE.Texture {
    return this._renderTarget.texture;
  }

  get tileSize(): number {
    return this._tileSize;
  }

  get cols(): number {
    return this._cols;
  }

  get rows(): number {
    return this._rows;
  }

  /** Recreates the RenderTarget for a new tileSize, disposes the old one, and returns the new texture. */
  resize(tileSize: number): THREE.Texture {
    if (!Number.isInteger(tileSize) || tileSize <= 0) {
      throw new RangeError(`Invalid atlas tileSize: ${tileSize}`);
    }
    if (this._disposed || tileSize === this._tileSize) {
      return this._renderTarget.texture;
    }
    const oldRt = this._renderTarget;
    const nextRt = createAtlasRenderTarget(this._cols, this._rows, tileSize);
    this._renderTarget = nextRt;
    this._tileSize = tileSize;
    oldRt.dispose();
    return nextRt.texture;
  }

  /**
   * Renders only `dirtyTileIndices` into the atlas RenderTarget using `autoClear = false`
   * (or clears + renders when `clearAll` is true, e.g., first bake or after resize).
   * Each tile quad writes its tile index into instanced attribute `aTileIndex`.
   */
  bakeTiles(
    renderer: WebGPURenderer,
    bakeMaterial: THREE.Material,
    dirtyTileIndices: readonly number[],
    clearAll = false
  ): void {
    if (this._disposed || dirtyTileIndices.length === 0) {
      return;
    }
    if (dirtyTileIndices.length > this._capacity) {
      throw new RangeError(
        `Cannot bake ${dirtyTileIndices.length} tiles into ${this._cols}x${this._rows} atlas (capacity ${this._capacity})`
      );
    }

    for (let i = 0; i < dirtyTileIndices.length; i++) {
      const tileIdx = dirtyTileIndices[i];
      const rect = computeTileNdcRect(tileIdx, this._cols, this._rows);
      this._tmpPos.set(rect.centerX, rect.centerY, 0);
      this._tmpScale.set(rect.width, rect.height, 1);
      this._tmpMatrix.compose(this._tmpPos, this._tmpQuat, this._tmpScale);
      this._quadMesh.setMatrixAt(i, this._tmpMatrix);
      this._tileIndexAttr.setX(i, tileIdx);
    }
    this._quadMesh.count = dirtyTileIndices.length;
    this._quadMesh.instanceMatrix.needsUpdate = true;
    this._tileIndexAttr.needsUpdate = true;

    if (this._quadMesh.material !== bakeMaterial) {
      this._quadMesh.material = bakeMaterial;
    }

    const prevRt = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    try {
      renderer.setRenderTarget(this._renderTarget);
      renderer.autoClear = clearAll;
      renderer.render(this._bakeScene, this._bakeCamera);
    } finally {
      renderer.autoClear = prevAutoClear;
      renderer.setRenderTarget(prevRt);
    }
  }

  /** Exposes the bake scene & camera for `renderer.compileAsync()`. */
  getBakeSceneAndCamera(bakeMaterial: THREE.Material): {
    readonly scene: THREE.Scene;
    readonly camera: THREE.OrthographicCamera;
  } {
    if (this._quadMesh.material !== bakeMaterial) {
      this._quadMesh.material = bakeMaterial;
    }
    if (this._quadMesh.count === 0) {
      this._tmpMatrix.identity();
      this._quadMesh.setMatrixAt(0, this._tmpMatrix);
      this._tileIndexAttr.setX(0, 0);
      this._quadMesh.count = 1;
      this._quadMesh.instanceMatrix.needsUpdate = true;
      this._tileIndexAttr.needsUpdate = true;
    }
    return {
      scene: this._bakeScene,
      camera: this._bakeCamera,
    };
  }

  dispose(): void {
    if (this._disposed) {
      return;
    }
    this._disposed = true;
    this._quadGeom.dispose();
    this._defaultMaterial.dispose();
    this._renderTarget.dispose();
  }
}
