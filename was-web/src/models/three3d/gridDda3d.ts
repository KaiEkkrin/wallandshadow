import {
  CanonicalFaceChannel,
  GridCoord3D,
} from './types';
import {
  FLOOR_THICKNESS,
  HALF_SQRT3,
  HEX_APOTHEM,
  WorldPoint3D,
  cellCenterToWorld,
  worldToCellCoord,
} from './grid3d';
import { OCT_MAX_DIST } from './octahedral3d';
import { OccupancyGrid3D } from './occupancyGrid3d';

export interface DdaRayResult {
  readonly visible: boolean;
  readonly steps: number;
  readonly blockedAt?: { readonly coord: GridCoord3D; readonly channel: CanonicalFaceChannel };
}

/**
 * Upper-ledge floor visibility toggle (Option A vs Option B for A/B playtesting).
 * - `true` (Option A, default): upward-facing floor surfaces (`normalWorld.y > 0.5`)
 *   viewed from below (`eye.y < pos.y`) evaluate LoS at the open cell center directly
 *   above the floor without back-face early-out, so open visible balconies light up while
 *   sealed / walled-off upper rooms remain pitch black.
 * - `false` (Option B): flip to `false` to switch both CPU (`isFloorSurfaceVisibleToAnyViewer`)
 *   and GPU (`materials3d.ts`) to strict geometric face visibility, hiding upper floor top
 *   surfaces from viewers strictly below them.
 */
export const ENABLE_UPPER_LEDGE_FLOOR_VISIBILITY = true;

/** Maximum semantic Line-of-Sight ray distance in world units (matches GPU `OCT_MAX_DIST`). */
export const MAX_LOS_SIGHT_DIST = OCT_MAX_DIST;

/** Maximum Grid-DDA cell-stepping iterations (matches GPU `Loop(MAX_DDA_STEPS)`). */
export const MAX_DDA_STEPS = 72;

const EPS = 1e-6;
const LARGE_T = 1e9;
/**
 * Tiny fixed asymmetric ray-origin bias shared identically by CPU and GPU DDA.
 * Prevents exact 30°/45°/90° grid-aligned rays from riding coplanar with hex/square
 * wall planes or intersecting exact vertices where float64 (CPU) and float32 (GPU)
 * rounding could otherwise tie-break differently.
 */
export const DDA_ORIGIN_BIAS_X = 0.0017;
export const DDA_ORIGIN_BIAS_Y = 0.0011;
export const DDA_ORIGIN_BIAS_Z = 0.0023;

/**
 * Deterministic multi-sample observer offsets shared identically by CPU (`gridDda3d.ts`)
 * and GPU TSL (`materials3d.ts`) for soft 3D Grid-DDA shadows.
 * All offsets stay strictly inside the observer's open cell (<= 0.22 < 0.46) so no sample
 * ever pokes across an adjacent wall.
 * - 1 sample:  [0]        (hard shadow)
 * - 5 samples: [0..4]     (center + 4 horizontal cardinal ring)
 * - 9 samples: [0..8]     (center + 8 horizontal ring with slight vertical stagger — default)
 * - 13 samples: [0..12]   (center + 8 outer ring + 4 inner vertical-staggered ring)
 */
const R_OUTER = 0.22;
const R_DIAG = R_OUTER * Math.SQRT1_2;
const R_INNER = 0.11;
export const MAX_SOFT_SAMPLES = 13;

export const SOFT_LOS_OFFSETS: readonly (readonly [number, number, number])[] = [
  [0, 0, 0],
  [R_OUTER, 0.05, 0],
  [-R_OUTER, -0.05, 0],
  [0, 0.05, R_OUTER],
  [0, -0.05, -R_OUTER],
  [R_DIAG, -0.05, R_DIAG],
  [-R_DIAG, 0.05, R_DIAG],
  [R_DIAG, 0.05, -R_DIAG],
  [-R_DIAG, -0.05, -R_DIAG],
  [R_INNER, 0.11, R_INNER],
  [-R_INNER, -0.11, R_INNER],
  [R_INNER, -0.11, -R_INNER],
  [-R_INNER, 0.11, -R_INNER],
];

/**
 * Analytical 3D Grid-DDA visibility test on CPU.
 *
 * Uses the exact same cell stepping rules as the GPU TSL shader (`materials3d.ts`):
 * - `square3d`: 3-axis Amanatides-Woo DDA stepping across X, Y, Z integer planes.
 * - `hex3d`: 4-slab Hex-Prism DDA stepping across the 3 pointy-top hex normals
 *   (`n0=(1,0)`, `n1=(0.5,√3/2)`, `n2=(-0.5,√3/2)`) plus the Y horizontal plane.
 *
 * Returns `visible: true` if no sight-blocking (`occupancy === 1`) face separates
 * `origin` and `target`.
 */
export function traceRayDda3D(
  grid: OccupancyGrid3D,
  origin: WorldPoint3D,
  target: WorldPoint3D,
  maxSteps = MAX_DDA_STEPS
): DdaRayResult {
  const ox = origin.x + DDA_ORIGIN_BIAS_X;
  const oy = origin.y + DDA_ORIGIN_BIAS_Y;
  const oz = origin.z + DDA_ORIGIN_BIAS_Z;
  const biasedOrigin: WorldPoint3D = { x: ox, y: oy, z: oz };

  const dx = target.x - ox;
  const dy = target.y - oy;
  const dz = target.z - oz;
  const dist = Math.hypot(dx, dy, dz);
  if (dist < 1e-4) {
    return { visible: true, steps: 0 };
  }
  if (dist >= MAX_LOS_SIGHT_DIST) {
    return { visible: false, steps: 0 };
  }

  const dirX = dx / dist;
  const dirY = dy / dist;
  const dirZ = dz / dist;
  // Pull target back slightly to avoid grazing ambiguity when target sits on a boundary plane
  const maxT = Math.max(0, dist - 0.015);

  if (grid.gridType === 'square3d') {
    return traceSquareDda(grid, biasedOrigin, dirX, dirY, dirZ, maxT, maxSteps);
  }
  return traceHexPrismDda(grid, biasedOrigin, dirX, dirY, dirZ, maxT, maxSteps);
}

function traceSquareDda(
  grid: OccupancyGrid3D,
  origin: WorldPoint3D,
  dirX: number,
  dirY: number,
  dirZ: number,
  maxT: number,
  maxSteps: number
): DdaRayResult {
  let cx = Math.floor(origin.x);
  let cy = Math.floor(origin.y);
  let cz = Math.floor(origin.z);

  const stepX = dirX >= 0 ? 1 : -1;
  const stepY = dirY >= 0 ? 1 : -1;
  const stepZ = dirZ >= 0 ? 1 : -1;

  const invX = Math.abs(dirX) > EPS ? Math.abs(1 / dirX) : LARGE_T;
  const invY = Math.abs(dirY) > EPS ? Math.abs(1 / dirY) : LARGE_T;
  const invZ = Math.abs(dirZ) > EPS ? Math.abs(1 / dirZ) : LARGE_T;

  let tMaxX =
    Math.abs(dirX) > EPS
      ? ((dirX > 0 ? cx + 1 - origin.x : origin.x - cx) * invX)
      : LARGE_T;
  let tMaxY =
    Math.abs(dirY) > EPS
      ? ((dirY > 0 ? cy + 1 - origin.y : origin.y - cy) * invY)
      : LARGE_T;
  let tMaxZ =
    Math.abs(dirZ) > EPS
      ? ((dirZ > 0 ? cz + 1 - origin.z : origin.z - cz) * invZ)
      : LARGE_T;

  for (let step = 0; step < maxSteps; step++) {
    const tNext = Math.min(tMaxX, tMaxY, tMaxZ);
    if (tNext >= maxT) {
      return { visible: true, steps: step };
    }

    if (tMaxX <= tMaxY && tMaxX <= tMaxZ) {
      const faceCoord: GridCoord3D =
        stepX > 0 ? { x: cx + 1, y: cy, z: cz } : { x: cx, y: cy, z: cz };
      if (grid.blocksSight(faceCoord, 'f0')) {
        return { visible: false, steps: step + 1, blockedAt: { coord: faceCoord, channel: 'f0' } };
      }
      cx += stepX;
      tMaxX += invX;
    } else if (tMaxZ <= tMaxY) {
      const faceCoord: GridCoord3D =
        stepZ > 0 ? { x: cx, y: cy, z: cz + 1 } : { x: cx, y: cy, z: cz };
      if (grid.blocksSight(faceCoord, 'f1')) {
        return { visible: false, steps: step + 1, blockedAt: { coord: faceCoord, channel: 'f1' } };
      }
      cz += stepZ;
      tMaxZ += invZ;
    } else {
      const faceCoord: GridCoord3D =
        stepY > 0 ? { x: cx, y: cy + 1, z: cz } : { x: cx, y: cy, z: cz };
      if (grid.blocksSight(faceCoord, 'floor')) {
        return { visible: false, steps: step + 1, blockedAt: { coord: faceCoord, channel: 'floor' } };
      }
      cy += stepY;
      tMaxY += invY;
    }
  }

  return { visible: false, steps: maxSteps };
}

function traceHexPrismDda(
  grid: OccupancyGrid3D,
  origin: WorldPoint3D,
  dirX: number,
  dirY: number,
  dirZ: number,
  maxT: number,
  maxSteps: number
): DdaRayResult {
  const startCell = worldToCellCoord('hex3d', origin.x, origin.y, origin.z);
  let cq = startCell.x;
  let cy = startCell.y;
  let cr = startCell.z;

  // Projections of ray origin and direction onto the 3 canonical pointy-top hex normals
  const o0 = origin.x;
  const o1 = 0.5 * origin.x + HALF_SQRT3 * origin.z;
  const o2 = -0.5 * origin.x + HALF_SQRT3 * origin.z;

  const d0 = dirX;
  const d1 = 0.5 * dirX + HALF_SQRT3 * dirZ;
  const d2 = -0.5 * dirX + HALF_SQRT3 * dirZ;

  const stepY = dirY >= 0 ? 1 : -1;
  const invY = Math.abs(dirY) > EPS ? Math.abs(1 / dirY) : LARGE_T;
  let tMaxY =
    Math.abs(dirY) > EPS
      ? ((dirY > 0 ? cy + 1 - origin.y : origin.y - cy) * invY)
      : LARGE_T;

  for (let step = 0; step < maxSteps; step++) {
    // Current hex center projected onto the 3 canonical normals:
    // center.x = cq + 0.5*cr, center.z = HALF_SQRT3 * cr
    const c0 = cq + 0.5 * cr;
    const c1 = 0.5 * cq + cr;
    const c2 = -0.5 * cq + 0.5 * cr;

    const t0 =
      Math.abs(d0) > EPS
        ? ((d0 > 0 ? c0 + HEX_APOTHEM - o0 : c0 - HEX_APOTHEM - o0) / d0)
        : LARGE_T;
    const t1 =
      Math.abs(d1) > EPS
        ? ((d1 > 0 ? c1 + HEX_APOTHEM - o1 : c1 - HEX_APOTHEM - o1) / d1)
        : LARGE_T;
    const t2 =
      Math.abs(d2) > EPS
        ? ((d2 > 0 ? c2 + HEX_APOTHEM - o2 : c2 - HEX_APOTHEM - o2) / d2)
        : LARGE_T;

    // Guard tiny negative numerical noise if origin is right on a face
    const safeT0 = t0 > -1e-5 ? t0 : LARGE_T;
    const safeT1 = t1 > -1e-5 ? t1 : LARGE_T;
    const safeT2 = t2 > -1e-5 ? t2 : LARGE_T;

    const tNext = Math.min(safeT0, safeT1, safeT2, tMaxY);
    if (tNext >= maxT) {
      return { visible: true, steps: step };
    }

    if (safeT0 <= safeT1 && safeT0 <= safeT2 && safeT0 <= tMaxY) {
      if (d0 > 0) {
        const faceCoord: GridCoord3D = { x: cq, y: cy, z: cr };
        if (grid.blocksSight(faceCoord, 'f0')) {
          return { visible: false, steps: step + 1, blockedAt: { coord: faceCoord, channel: 'f0' } };
        }
        cq += 1;
      } else {
        const faceCoord: GridCoord3D = { x: cq - 1, y: cy, z: cr };
        if (grid.blocksSight(faceCoord, 'f0')) {
          return { visible: false, steps: step + 1, blockedAt: { coord: faceCoord, channel: 'f0' } };
        }
        cq -= 1;
      }
    } else if (safeT1 <= safeT2 && safeT1 <= tMaxY) {
      if (d1 > 0) {
        const faceCoord: GridCoord3D = { x: cq, y: cy, z: cr };
        if (grid.blocksSight(faceCoord, 'f1')) {
          return { visible: false, steps: step + 1, blockedAt: { coord: faceCoord, channel: 'f1' } };
        }
        cr += 1;
      } else {
        const faceCoord: GridCoord3D = { x: cq, y: cy, z: cr - 1 };
        if (grid.blocksSight(faceCoord, 'f1')) {
          return { visible: false, steps: step + 1, blockedAt: { coord: faceCoord, channel: 'f1' } };
        }
        cr -= 1;
      }
    } else if (safeT2 <= tMaxY) {
      if (d2 > 0) {
        const faceCoord: GridCoord3D = { x: cq, y: cy, z: cr };
        if (grid.blocksSight(faceCoord, 'f2')) {
          return { visible: false, steps: step + 1, blockedAt: { coord: faceCoord, channel: 'f2' } };
        }
        cq -= 1;
        cr += 1;
      } else {
        const faceCoord: GridCoord3D = { x: cq + 1, y: cy, z: cr - 1 };
        if (grid.blocksSight(faceCoord, 'f2')) {
          return { visible: false, steps: step + 1, blockedAt: { coord: faceCoord, channel: 'f2' } };
        }
        cq += 1;
        cr -= 1;
      }
    } else {
      const faceCoord: GridCoord3D =
        stepY > 0 ? { x: cq, y: cy + 1, z: cr } : { x: cq, y: cy, z: cr };
      if (grid.blocksSight(faceCoord, 'floor')) {
        return { visible: false, steps: step + 1, blockedAt: { coord: faceCoord, channel: 'floor' } };
      }
      cy += stepY;
      tMaxY += invY;
    }
  }

  return { visible: false, steps: maxSteps };
}

/**
 * Multi-sample soft 3D Grid-DDA visibility in `[0, 1]`, matching the GPU TSL shader.
 * - `0.0`: full semantic umbra (all samples of all observers blocked -> non-movable).
 * - `(0, 1)`: non-semantic penumbra (partially visible -> movable).
 * - `1.0`: full visibility from at least one observer.
 */
export function computeSoftVisibility3D(
  grid: OccupancyGrid3D,
  viewerEyes: readonly WorldPoint3D[],
  target: WorldPoint3D,
  sampleCount = 1
): number {
  if (viewerEyes.length === 0) return 1;
  const kCount = Math.max(1, Math.min(MAX_SOFT_SAMPLES, sampleCount));
  let combined = 0;

  for (const eye of viewerEyes) {
    let hits = 0;
    for (let k = 0; k < kCount; k++) {
      const [ox, oy, oz] = SOFT_LOS_OFFSETS[k];
      const sampleOrigin: WorldPoint3D = {
        x: eye.x + ox,
        y: eye.y + oy,
        z: eye.z + oz,
      };
      if (traceRayDda3D(grid, sampleOrigin, target).visible) {
        hits++;
      }
    }
    const viewerVis = hits / kCount;
    combined = 1 - (1 - combined) * (1 - viewerVis);
    if (combined >= 0.999) {
      return 1;
    }
  }

  return combined;
}

/**
 * Multi-viewer semantic Line-of-Sight check: returns true iff target is NOT in full
 * Grid-DDA umbra (i.e. at least one observer sample sees `target`; penumbra is non-semantic).
 */
export function isPointVisibleToAnyViewer(
  grid: OccupancyGrid3D,
  viewerEyes: readonly WorldPoint3D[],
  target: WorldPoint3D,
  sampleCount = 1
): boolean {
  return computeSoftVisibility3D(grid, viewerEyes, target, sampleCount) > 0;
}

/**
 * Semantic cell visibility check used for move legality & parity comparison.
 */
export function isCellVisibleToAnyViewer(
  grid: OccupancyGrid3D,
  viewerEyes: readonly WorldPoint3D[],
  cell: GridCoord3D,
  sampleCount = 1
): boolean {
  const center = cellCenterToWorld(grid.gridType, cell);
  return isPointVisibleToAnyViewer(grid, viewerEyes, center, sampleCount);
}

/**
 * Semantic visibility check for an upward-facing floor surface at `cell` (`Y = cell.y`).
 * Mirrors `ENABLE_UPPER_LEDGE_FLOOR_VISIBILITY` in `materials3d.ts`:
 * - When a viewer is strictly below the floor top surface (`eye.y < floorSurfaceY`):
 *   - If `allowUpperLedge` is `true` (Option A), tests LoS to the open cell center directly
 *     above the floor (`floor(floorSurfaceY + 0.1) + 0.5`) without back-face early-out.
 *   - If `allowUpperLedge` is `false` (Option B), skips the viewer (back-facing surface).
 * - Otherwise, tests LoS to the point just above the floor slab (`floorSurfaceY + 0.03`).
 */
export function isFloorSurfaceVisibleToAnyViewer(
  grid: OccupancyGrid3D,
  viewers: readonly WorldPoint3D[],
  cell: GridCoord3D,
  allowUpperLedge: boolean = ENABLE_UPPER_LEDGE_FLOOR_VISIBILITY
): boolean {
  if (viewers.length === 0) return true;
  const center = cellCenterToWorld(grid.gridType, cell);
  const floorSurfaceY = cell.y + FLOOR_THICKNESS / 2;
  for (const eye of viewers) {
    if (eye.y < floorSurfaceY) {
      if (!allowUpperLedge) {
        continue;
      }
      const aboveTarget: WorldPoint3D = {
        x: center.x,
        y: Math.floor(floorSurfaceY + 0.1) + 0.5,
        z: center.z,
      };
      if (traceRayDda3D(grid, eye, aboveTarget).visible) {
        return true;
      }
    } else {
      const surfaceTarget: WorldPoint3D = {
        x: center.x,
        y: floorSurfaceY + 0.03,
        z: center.z,
      };
      if (traceRayDda3D(grid, eye, surfaceTarget).visible) {
        return true;
      }
    }
  }
  return false;
}
