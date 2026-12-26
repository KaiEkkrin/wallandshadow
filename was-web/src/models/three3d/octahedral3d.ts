import { WorldPoint3D } from './grid3d';

/**
 * Shared constants and pure CPU reference math for the Cached Per-Observer
 * Analytical Grid-DDA Octahedral Hit-Distance Atlas (Cigolle et al. 2014, Y-up).
 *
 * The TSL shaders in `materials3d.ts` implement the exact same formulas on GPU;
 * keeping this pure TypeScript counterpart lets unit tests verify round-trip
 * unit-sphere accuracy, fold continuity, tile addressing, and 16-bit RGBA8
 * hit-distance encoding directly without requiring a GPU context.
 */
export const OCT_ATLAS_COLS = 4;
export const OCT_ATLAS_ROWS = 2;
export const OCT_TILE_SIZE = 512;
export const OCT_ATLAS_WIDTH = OCT_ATLAS_COLS * OCT_TILE_SIZE;
export const OCT_ATLAS_HEIGHT = OCT_ATLAS_ROWS * OCT_TILE_SIZE;
export const OCT_MAX_DIST = 64.0;

function signNotZero(v: number): number {
  return v >= 0 ? 1 : -1;
}

/**
 * Encodes a 3D direction (Y-up, need not be unit-length) onto the octahedral
 * square `[-1, 1]^2`, matching `sampleOctAtlasDist` in `materials3d.ts`.
 */
export function octEncodeDir(dx: number, dy: number, dz: number): readonly [number, number] {
  const l1 = Math.max(Math.abs(dx) + Math.abs(dy) + Math.abs(dz), 1e-6);
  let px = dx / l1;
  let pz = dz / l1;
  if (dy < 0) {
    const oldX = px;
    const oldZ = pz;
    px = (1 - Math.abs(oldZ)) * signNotZero(oldX);
    pz = (1 - Math.abs(oldX)) * signNotZero(oldZ);
  }
  return [px, pz];
}

/**
 * Decodes octahedral coordinates `[-1, 1]^2` back to a unit 3D direction (Y-up),
 * matching `octDecodeDir` in `materials3d.ts`.
 */
export function octDecodeDir(u: number, v: number): WorldPoint3D {
  const vy = 1 - Math.abs(u) - Math.abs(v);
  let vx = u;
  let vz = v;
  if (vy < 0) {
    const newX = (1 - Math.abs(v)) * signNotZero(u);
    const newZ = (1 - Math.abs(u)) * signNotZero(v);
    vx = newX;
    vz = newZ;
  }
  const len = Math.hypot(vx, vy, vz) || 1;
  return { x: vx / len, y: vy / len, z: vz / len };
}

/**
 * Packs a hit distance in `[0, OCT_MAX_DIST]` into two 8-bit unsigned channels
 * `(hiByte, loByte)` matching `octahedralBakerMaterial` in `materials3d.ts`.
 */
export function packOctHitDist(dist: number): readonly [number, number] {
  const dNorm = Math.max(0, Math.min(1, dist / OCT_MAX_DIST));
  const scaled = dNorm * 255.0;
  const hi = Math.floor(scaled);
  const lo = Math.round((scaled - hi) * 255.0);
  return [hi, lo];
}

/**
 * Unpacks two 8-bit unsigned channels `(hiByte, loByte)` back to world-space
 * distance in `[0, OCT_MAX_DIST]`, matching `sampleOctAtlasDist` in `materials3d.ts`.
 */
export function unpackOctHitDist(hiByte: number, loByte: number): number {
  const hiNorm = hiByte / 255.0;
  const loNorm = loByte / 255.0;
  return (hiNorm + loNorm / 255.0) * OCT_MAX_DIST;
}

/**
 * Maps `(viewerIdx, octU, octV)` to normalized atlas UV coordinates clamped
 * strictly inside the observer's tile texel centers `[0.5/N, 1 - 0.5/N]`.
 */
export function octUvToAtlasUv(
  viewerIdx: number,
  octU: number,
  octV: number
): readonly [number, number] {
  const halfTexel = 0.5 / OCT_TILE_SIZE;
  const localU = Math.max(halfTexel, Math.min(1 - halfTexel, octU * 0.5 + 0.5));
  const localV = Math.max(halfTexel, Math.min(1 - halfTexel, octV * 0.5 + 0.5));
  const col = viewerIdx % OCT_ATLAS_COLS;
  const row = Math.floor(viewerIdx / OCT_ATLAS_COLS);
  return [(col + localU) / OCT_ATLAS_COLS, (row + localV) / OCT_ATLAS_ROWS];
}
