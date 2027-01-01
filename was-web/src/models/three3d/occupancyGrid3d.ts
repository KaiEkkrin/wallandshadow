import * as THREE from 'three';

import {
  CanonicalFaceChannel,
  FaceOccupancy,
  FacePlacement3D,
  GridCoord3D,
  GridType3D,
  TokenSize3D,
} from './types';
import {
  coord3DKey,
  getSharedCanonicalFace,
  getTokenOccupiedCells3D,
} from './grid3d';

/**
 * Encode 2-bit face occupancy into an RGBA8 channel byte with huge quantization margin:
 * - 0 (empty)       -> 0
 * - 1 (solid)       -> 128
 * - 2 (translucent) -> 255
 * Decoding via `Math.floor((byte / 255) * 2 + 0.5)` recovers exact 0, 1, or 2
 * on both CPU and GPU (WebGPU WGSL + WebGL2 GLSL).
 */
export function encodeOccupancyByte(occ: FaceOccupancy): number {
  if (occ === 0) return 0;
  if (occ === 1) return 128;
  return 255;
}

export function decodeOccupancyByte(byte: number): FaceOccupancy {
  const v = Math.floor((byte / 255) * 2 + 0.5);
  if (v <= 0) return 0;
  if (v === 1) return 1;
  return 2;
}

const CHANNEL_OFFSET: Record<CanonicalFaceChannel, number> = {
  f0: 0,
  f1: 1,
  f2: 2,
  floor: 3,
};

/**
 * Compact 3D face occupancy grid storing 2-bit face state (`0=empty, 1=solid, 2=translucent`)
 * packed into an RGBA8 2D `DataTexture` of size `sizeX × (sizeY * sizeZ)`.
 *
 * Texel layout:
 *   tx = x - minX   (0 .. sizeX - 1)
 *   ty = (y - minY) * sizeZ + (z - minZ)   (0 .. sizeY * sizeZ - 1)
 *   R = f0, G = f1, B = f2, A = floor (Y-)
 *
 * Single owner of its `THREE.DataTexture`; call `dispose()` when finished.
 */
export class OccupancyGrid3D {
  readonly gridType: GridType3D;
  readonly defaultFloor: boolean;
  readonly sizeX: number;
  readonly sizeY: number;
  readonly sizeZ: number;

  private _minX: number;
  private _minY: number;
  private _minZ: number;
  private readonly _data: Uint8Array;
  private _texture: THREE.DataTexture | null = null;

  constructor(
    gridType: GridType3D,
    defaultFloor: boolean,
    boundsMin: GridCoord3D,
    boundsMax: GridCoord3D,
    faces: readonly FacePlacement3D[]
  ) {
    this.gridType = gridType;
    this.defaultFloor = defaultFloor;
    // Pad bounds by +1 on max axes so canonical negative faces of max-boundary cells fit cleanly
    this._minX = boundsMin.x;
    this._minY = boundsMin.y;
    this._minZ = boundsMin.z;
    this.sizeX = Math.max(1, boundsMax.x - boundsMin.x + 2);
    this.sizeY = Math.max(1, boundsMax.y - boundsMin.y + 2);
    this.sizeZ = Math.max(1, boundsMax.z - boundsMin.z + 2);

    const texWidth = this.sizeX;
    const texHeight = this.sizeY * this.sizeZ;
    this._data = new Uint8Array(texWidth * texHeight * 4);
    this.populate(faces);
  }

  get minX(): number { return this._minX; }
  get minY(): number { return this._minY; }
  get minZ(): number { return this._minZ; }

  private writeFace(coord: GridCoord3D, channel: CanonicalFaceChannel, occupancy: FaceOccupancy): boolean {
    const base = this.texelIndex(coord.x, coord.y, coord.z);
    if (base < 0) return false;
    this._data[base + CHANNEL_OFFSET[channel]] = encodeOccupancyByte(occupancy);
    return true;
  }

  private populate(faces: readonly FacePlacement3D[]): void {
    // Pre-populate Y=0 default floor for all in-bounds cells when enabled
    if (this.defaultFloor && 0 >= this._minY && 0 < this._minY + this.sizeY) {
      for (let x = this._minX; x < this._minX + this.sizeX; x++) {
        for (let z = this._minZ; z < this._minZ + this.sizeZ; z++) {
          this.writeFace({ x, y: 0, z }, 'floor', 1);
        }
      }
    }

    // Apply explicit wall, floor, and hole (`occupancy: 0` at y=0) placements
    for (const face of faces) {
      this.writeFace(face.coord, face.channel, face.occupancy);
    }
  }

  /**
   * Re-populates the occupancy buffer and shifts window bounds in place when
   * `(sizeX, sizeY, sizeZ)` match, reusing the existing `THREE.DataTexture`.
   * Returns `false` without mutating state if the texture dimensions differ.
   */
  resetInPlace(
    boundsMin: GridCoord3D,
    boundsMax: GridCoord3D,
    faces: readonly FacePlacement3D[]
  ): boolean {
    const nextSizeX = Math.max(1, boundsMax.x - boundsMin.x + 2);
    const nextSizeY = Math.max(1, boundsMax.y - boundsMin.y + 2);
    const nextSizeZ = Math.max(1, boundsMax.z - boundsMin.z + 2);
    if (nextSizeX !== this.sizeX || nextSizeY !== this.sizeY || nextSizeZ !== this.sizeZ) {
      return false;
    }

    this._minX = boundsMin.x;
    this._minY = boundsMin.y;
    this._minZ = boundsMin.z;
    this._data.fill(0);
    this.populate(faces);
    if (this._texture !== null) {
      this._texture.needsUpdate = true;
    }
    return true;
  }

  private texelIndex(x: number, y: number, z: number): number {
    const lx = x - this._minX;
    const ly = y - this._minY;
    const lz = z - this._minZ;
    if (
      lx < 0 || lx >= this.sizeX ||
      ly < 0 || ly >= this.sizeY ||
      lz < 0 || lz >= this.sizeZ
    ) {
      return -1;
    }
    const ty = ly * this.sizeZ + lz;
    return (ty * this.sizeX + lx) * 4;
  }

  setFace(coord: GridCoord3D, channel: CanonicalFaceChannel, occupancy: FaceOccupancy): void {
    if (this.writeFace(coord, channel, occupancy) && this._texture !== null) {
      this._texture.needsUpdate = true;
    }
  }

  getFace(coord: GridCoord3D, channel: CanonicalFaceChannel): FaceOccupancy {
    const base = this.texelIndex(coord.x, coord.y, coord.z);
    if (base < 0) {
      // Infinite default floor plane at Y=0 outside explicit grid bounds
      if (channel === 'floor' && this.defaultFloor && coord.y === 0) {
        return 1;
      }
      return 0;
    }
    return decodeOccupancyByte(this._data[base + CHANNEL_OFFSET[channel]]);
  }

  /**
   * Returns true if the face blocks semantic Line-of-Sight.
   * Currently only `1` (solid) blocks LoS; `2` (reserved translucent) lets LoS pass.
   */
  blocksSight(coord: GridCoord3D, channel: CanonicalFaceChannel): boolean {
    return this.getFace(coord, channel) === 1;
  }

  /**
   * Returns true if the face blocks physical movement / token occupancy (`solid` or `translucent`).
   */
  blocksMovement(coord: GridCoord3D, channel: CanonicalFaceChannel): boolean {
    return this.getFace(coord, channel) !== 0;
  }

  /**
   * Verifies a token of `size` (1..4) placed at `anchor` does not clip into any
   * interior vertical walls or interior horizontal floors/ceilings across its
   * `size`-tall 3D footprint.
   */
  tokenFitsWithoutClipping(anchor: GridCoord3D, size: TokenSize3D): boolean {
    const occupied = getTokenOccupiedCells3D(this.gridType, anchor, size);
    const keySet = new Set(occupied.map(coord3DKey));

    for (let i = 0; i < occupied.length; i++) {
      const a = occupied[i];
      for (let j = i + 1; j < occupied.length; j++) {
        const b = occupied[j];
        const shared = getSharedCanonicalFace(this.gridType, a, b);
        if (shared !== null && this.blocksMovement(shared.coord, shared.channel)) {
          return false;
        }
      }
    }

    // Touch keySet only if needed later; keeps set check crisp
    return keySet.size === occupied.length;
  }

  /**
   * Returns true if at least one base cell at `anchor.y` has a solid/supporting floor underneath.
   */
  tokenHasFloorSupport(anchor: GridCoord3D, size: TokenSize3D): boolean {
    const occupied = getTokenOccupiedCells3D(this.gridType, anchor, size);
    for (const c of occupied) {
      if (c.y === anchor.y && this.blocksMovement(c, 'floor')) {
        return true;
      }
    }
    return false;
  }

  /**
   * Lazily creates and returns the packed RGBA8 `DataTexture` for GPU TSL Grid-DDA.
   */
  getTexture(): THREE.DataTexture {
    if (this._texture === null) {
      const tex = new THREE.DataTexture(
        this._data,
        this.sizeX,
        this.sizeY * this.sizeZ,
        THREE.RGBAFormat,
        THREE.UnsignedByteType
      );
      tex.magFilter = THREE.NearestFilter;
      tex.minFilter = THREE.NearestFilter;
      tex.generateMipmaps = false;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.flipY = false;
      tex.colorSpace = THREE.NoColorSpace;
      tex.needsUpdate = true;
      this._texture = tex;
    }
    return this._texture;
  }

  get textureByteSize(): number {
    return this._data.byteLength;
  }

  dispose(): void {
    if (this._texture !== null) {
      this._texture.dispose();
      this._texture = null;
    }
  }
}
