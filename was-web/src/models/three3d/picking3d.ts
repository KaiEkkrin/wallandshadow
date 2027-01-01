import * as THREE from 'three';
import {
  canonicalizeHexFace3D,
  canonicalizeHexVertex3D,
  canonicalizeSquareFace3D,
  faces3DEqual,
  isFaceSolid3D,
  type GridCoord3D,
  type GridFace3D,
  type HexLocalFaceDir3D,
  type IFace3D,
  type IFeatureDictionary3D,
  type ILight3D,
  type IMapOptions3D,
  type IToken3D,
  type LightAnchor3D,
  type LightSide3D,
  type SquareLocalFaceDir3D,
  type TokenAnchor3D,
  type TokenSize3D,
} from '@wallandshadow/shared';

import type { StippleMode3D } from './displaySettings3d';
import type { Drawing3DMarqueeRect, ProjectedTokenOverlay3D } from './drawing3d';
import {
  CELL_HEIGHT,
  FLOOR_THICKNESS,
  HEX_CANONICAL_NORMALS,
  type WorldPoint3D,
  cellCenterToWorld,
  getFace3DNormal,
  getLight3DWorldPosition,
  tokenAnchor3DToWorldBase,
  verticalFaceTransform,
  vertex3DToWorld,
  worldToCellCoord,
} from './grid3d';
import { isFloorSurfaceVisibleToAnyViewer } from './gridDda3d';
import { OccupancyGrid3D } from './occupancyGrid3d';
import type { GridType3D } from './types';

/**
 * Stipple-cut tuning constants mirroring `applyForegroundStipple` in `materials3d.ts`.
 * Keep these isolated here so playtest adjustments require editing a single block.
 */
export const STIPPLE_CORRIDOR_INNER_RADIUS = 1.72;
export const STIPPLE_CORRIDOR_OUTER_RADIUS = 3.98;
export const STIPPLE_CORRIDOR_MIN_WIDTH = 0.001;
export const STIPPLE_CORRIDOR_TARGET_MARGIN = 0.55;
export const STIPPLE_CORRIDOR_DEPTH_FADE = 1.2;
export const STIPPLE_CORRIDOR_MAX_FADE = 0.78;
export const STIPPLE_CORRIDOR_FLOOR_SAFE_OFFSET = 0.35;
export const STIPPLE_CORRIDOR_PICK_FADE_THRESHOLD = 0.25;
export const STIPPLE_Y_SLICE_CUT_OFFSET = 0.95;

/**
 * Hysteresis threshold (fraction of a cell width) for orthogonal wall-drag snapping.
 * While dragging a wall on `square3d`, perpendicular pointer drift below this fraction
 * stays locked onto the current wall line so hand-drawn straight walls don't sprout
 * stray perpendicular stubs; swerving past it cleanly turns a corner.
 */
export const WALL_DRAG_ORTHO_HYSTERESIS = 0.38;
export const HEX_WALL_DRAG_HYSTERESIS = 0.22;
export const LIGHT_PICK_RADIUS = 0.20;

const TOKEN_BODY_RADIUS_FACTOR = 0.45;
const RAY_PARALLEL_EPS = 1e-6;
const WALL_EDGE_EPS = 1e-6;
const LIGHT_OCCLUSION_EPS = 0.05;
const FLOOR_TOP_Y_OFFSET = FLOOR_THICKNESS / 2;
const FLOOR_NORMAL: WorldPoint3D = { x: 0, y: 1, z: 0 };

const HEX_CORNERS: readonly (0 | 1 | 2 | 3 | 4 | 5)[] = [0, 1, 2, 3, 4, 5];

export interface PickDirectFloorParams {
  ray: THREE.Ray;
  cameraPos: WorldPoint3D;
  targetPos: WorldPoint3D;
  activeY: number;
  gridType: GridType3D;
  size: TokenSize3D;
  faces: IFeatureDictionary3D<GridFace3D, IFace3D>;
  options: IMapOptions3D;
  occupancy: OccupancyGrid3D | null;
  viewerEyes: readonly WorldPoint3D[] | null;
  stippleMode: StippleMode3D;
  corridorWidth: number;
}

export interface PickTokenAtScreenPointParams {
  ray: THREE.Ray;
  screenX: number;
  screenY: number;
  cameraPos: WorldPoint3D;
  targetPos: WorldPoint3D;
  stippleMode: StippleMode3D;
  corridorWidth: number;
  tokens: readonly IToken3D[];
  gridType: GridType3D;
  overlays: readonly ProjectedTokenOverlay3D[];
}

function normalizeZero(n: number): number {
  return n === 0 ? 0 : n;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const span = edge1 - edge0;
  if (span <= 0) {
    return x >= edge1 ? 1 : 0;
  }
  const t = Math.max(0, Math.min(1, (x - edge0) / span));
  return t * t * (3 - 2 * t);
}

function intersectHorizontalPlane(ray: THREE.Ray, planeY: number): { t: number; point: WorldPoint3D } | null {
  const dy = ray.direction.y;
  if (Math.abs(dy) < RAY_PARALLEL_EPS) {
    return null;
  }
  const t = (planeY - ray.origin.y) / dy;
  if (!Number.isFinite(t) || t < 0) {
    return null;
  }
  return {
    t,
    point: {
      x: ray.origin.x + ray.direction.x * t,
      y: planeY,
      z: ray.origin.z + ray.direction.z * t,
    },
  };
}

/**
 * Mirrors the GPU Bayer screen-door stipple rules from `materials3d.ts` on CPU so
 * analytical picking passes through foreground geometry that is visually faded out.
 *
 * - `'off'`: never stippled.
 * - `'y-slice'`: skips points strictly above `targetPos.y + 0.95`.
 * - `'corridor'`: skips points closer to `cameraPos` than `targetPos` (minus `0.55`)
 *   within the scaled corridor cone (`1.72`..`3.98` * `max(corridorWidth, 0.001)`),
 *   keeping floor points at `y <= targetPos.y + 0.35` solid.
 */
export function isPointStippledOut(
  point: WorldPoint3D,
  cameraPos: WorldPoint3D,
  targetPos: WorldPoint3D,
  stippleMode: StippleMode3D,
  corridorWidth: number,
  isFloor = true
): boolean {
  switch (stippleMode) {
    case 'off':
      return false;
    case 'y-slice':
      return point.y > targetPos.y + STIPPLE_Y_SLICE_CUT_OFFSET;
    case 'corridor': {
      if (isFloor && point.y <= targetPos.y + STIPPLE_CORRIDOR_FLOOR_SAFE_OFFSET) {
        return false;
      }

      const toTargetX = targetPos.x - cameraPos.x;
      const toTargetY = targetPos.y - cameraPos.y;
      const toTargetZ = targetPos.z - cameraPos.z;
      const targetDist = Math.hypot(toTargetX, toTargetY, toTargetZ);
      const safeTargetDist = Math.max(targetDist, STIPPLE_CORRIDOR_MIN_WIDTH);
      const viewDirX = toTargetX / safeTargetDist;
      const viewDirY = toTargetY / safeTargetDist;
      const viewDirZ = toTargetZ / safeTargetDist;

      const toFragX = point.x - cameraPos.x;
      const toFragY = point.y - cameraPos.y;
      const toFragZ = point.z - cameraPos.z;
      const fragAlong = toFragX * viewDirX + toFragY * viewDirY + toFragZ * viewDirZ;

      const closerMargin = targetDist - STIPPLE_CORRIDOR_TARGET_MARGIN - fragAlong;
      if (closerMargin <= 0) {
        return false;
      }

      const closestX = cameraPos.x + viewDirX * fragAlong;
      const closestY = cameraPos.y + viewDirY * fragAlong;
      const closestZ = cameraPos.z + viewDirZ * fragAlong;
      const radialDist = Math.hypot(
        point.x - closestX,
        point.y - closestY,
        point.z - closestZ
      );

      const safeWidth = Math.max(corridorWidth, STIPPLE_CORRIDOR_MIN_WIDTH);
      const inner = STIPPLE_CORRIDOR_INNER_RADIUS * safeWidth;
      const outer = STIPPLE_CORRIDOR_OUTER_RADIUS * safeWidth;
      const radialMask = 1 - smoothstep(inner, outer, radialDist);
      const depthMask = smoothstep(0, STIPPLE_CORRIDOR_DEPTH_FADE, closerMargin);
      const fadeAmount = radialMask * depthMask * STIPPLE_CORRIDOR_MAX_FADE;

      return fadeAmount >= STIPPLE_CORRIDOR_PICK_FADE_THRESHOLD;
    }
    default: {
      const exhaustive: never = stippleMode;
      return exhaustive;
    }
  }
}

/**
 * Intersects `ray` with the horizontal plane `Y = activeY`.
 * Returns `null` if the ray is parallel to the plane or points away from it.
 */
export function pickActivePlanePoint(ray: THREE.Ray, activeY: number): WorldPoint3D | null {
  const hit = intersectHorizontalPlane(ray, activeY);
  return hit ? hit.point : null;
}

/**
 * Snaps a world-space point to the closest canonical vertical wall face at elevation `activeY`.
 */
export function snapWorldPointToWallFace(
  gridType: GridType3D,
  world: WorldPoint3D,
  activeY: number
): GridFace3D {
  const y = normalizeZero(Math.trunc(activeY));
  if (gridType === 'square3d') {
    const cx = Math.floor(world.x);
    const cz = Math.floor(world.z);
    const fx = world.x - cx;
    const fz = world.z - cz;

    let bestDir: SquareLocalFaceDir3D = '-x';
    let bestDist = fx;

    const dPosX = 1 - fx;
    if (dPosX < bestDist) {
      bestDist = dPosX;
      bestDir = '+x';
    }
    if (fz < bestDist) {
      bestDist = fz;
      bestDir = '-z';
    }
    const dPosZ = 1 - fz;
    if (dPosZ < bestDist) {
      bestDir = '+z';
    }

    const face = canonicalizeSquareFace3D({ x: cx, y, z: cz }, bestDir);
    return {
      x: normalizeZero(face.x),
      y: normalizeZero(face.y),
      z: normalizeZero(face.z),
      face: face.face,
    };
  }

  const rawCell = worldToCellCoord('hex3d', world.x, y, world.z);
  const cell: GridCoord3D = {
    x: normalizeZero(rawCell.x),
    y,
    z: normalizeZero(rawCell.z),
  };
  const center = cellCenterToWorld('hex3d', cell);
  const dx = world.x - center.x;
  const dz = world.z - center.z;

  // Regular pointy-top hex edges sit at equal apothem distance along the 6 outward normals,
  // so maximizing dot((dx, dz), normal) selects the closest edge identically.
  let bestDir: HexLocalFaceDir3D = 0;
  let bestDot = -Infinity;
  for (let i = 0; i < 3; i++) {
    const [nx, nz] = HEX_CANONICAL_NORMALS[i];
    const dotPos = dx * nx + dz * nz;
    if (dotPos > bestDot) {
      bestDot = dotPos;
      bestDir = i === 0 ? 0 : i === 1 ? 1 : 2;
    }
    const dotNeg = -dotPos;
    if (dotNeg > bestDot) {
      bestDot = dotNeg;
      bestDir = i === 0 ? 3 : i === 1 ? 4 : 5;
    }
  }

  const face = canonicalizeHexFace3D(cell, bestDir);
  return {
    x: normalizeZero(face.x),
    y: normalizeZero(face.y),
    z: normalizeZero(face.z),
    face: face.face,
  };
}

/**
 * Wall-drag snapping with orthogonal hysteresis:
 * - On `square3d`: while the pointer remains within `WALL_DRAG_ORTHO_HYSTERESIS` of the
 *   current wall line (`X = lastFace.x` for `f0`, or `Z = lastFace.z` for `f1`), stays
 *   locked along that line and interpolates any skipped collinear segments. Once the
 *   pointer swerves past the threshold, snaps freely to turn a clean corner.
 * - On `hex3d`: suppresses minor perpendicular jitter right along `lastFace` within
 *   `HEX_WALL_DRAG_HYSTERESIS` before committing to a different edge orientation.
 */
export function snapWallDragFaces(
  gridType: GridType3D,
  world: WorldPoint3D,
  activeY: number,
  lastFace: GridFace3D
): GridFace3D[] {
  const y = normalizeZero(Math.trunc(activeY));
  if (gridType === 'square3d') {
    if (lastFace.face === 'f0') {
      const perpDist = Math.abs(world.x - lastFace.x);
      if (perpDist < WALL_DRAG_ORTHO_HYSTERESIS) {
        const targetZ = normalizeZero(Math.floor(world.z));
        if (targetZ === lastFace.z) {
          return [];
        }
        const step = targetZ > lastFace.z ? 1 : -1;
        const faces: GridFace3D[] = [];
        for (let z = lastFace.z + step; step > 0 ? z <= targetZ : z >= targetZ; z += step) {
          faces.push({ x: normalizeZero(lastFace.x), y, z: normalizeZero(z), face: 'f0' });
        }
        return faces;
      }
    } else if (lastFace.face === 'f1') {
      const perpDist = Math.abs(world.z - lastFace.z);
      if (perpDist < WALL_DRAG_ORTHO_HYSTERESIS) {
        const targetX = normalizeZero(Math.floor(world.x));
        if (targetX === lastFace.x) {
          return [];
        }
        const step = targetX > lastFace.x ? 1 : -1;
        const faces: GridFace3D[] = [];
        for (let x = lastFace.x + step; step > 0 ? x <= targetX : x >= targetX; x += step) {
          faces.push({ x: normalizeZero(x), y, z: normalizeZero(lastFace.z), face: 'f1' });
        }
        return faces;
      }
    }
    const corner = snapWorldPointToWallFace('square3d', world, y);
    return faces3DEqual(corner, lastFace) ? [] : [corner];
  }

  const candidate = snapWorldPointToWallFace('hex3d', world, y);
  if (faces3DEqual(candidate, lastFace)) {
    return [];
  }
  if (lastFace.face === 'f0' || lastFace.face === 'f1' || lastFace.face === 'f2') {
    const idx = lastFace.face === 'f0' ? 0 : lastFace.face === 'f1' ? 1 : 2;
    const [nx, nz] = HEX_CANONICAL_NORMALS[idx];
    const xform = verticalFaceTransform('hex3d', lastFace, lastFace.face);
    const perpDist = Math.abs(
      (world.x - xform.center.x) * nx + (world.z - xform.center.z) * nz
    );
    if (candidate.face !== lastFace.face && perpDist < HEX_WALL_DRAG_HYSTERESIS) {
      return [];
    }
  }
  return [candidate];
}

/**
 * Snaps a world-space point to the canonical `TokenAnchor3D` for `size` at elevation `y`:
 * - Sizes `1` & `3`: containing cell (`kind: 'cell'`).
 * - Sizes `2` & `4`: nearest canonical vertex (`kind: 'vertex'`, `v: 0` on `square3d`, `v: 0 | 1` on `hex3d`).
 */
export function snapWorldPointToTokenAnchor(
  gridType: GridType3D,
  world: WorldPoint3D,
  y: number,
  size: TokenSize3D
): TokenAnchor3D {
  const layerY = normalizeZero(Math.trunc(y));
  if (size === 1 || size === 3) {
    const cell = worldToCellCoord(gridType, world.x, layerY, world.z);
    return {
      kind: 'cell',
      x: normalizeZero(cell.x),
      y: layerY,
      z: normalizeZero(cell.z),
    };
  }

  if (gridType === 'square3d') {
    return {
      kind: 'vertex',
      x: normalizeZero(Math.round(world.x)),
      y: layerY,
      z: normalizeZero(Math.round(world.z)),
      v: 0,
    };
  }

  const rawCell = worldToCellCoord('hex3d', world.x, layerY, world.z);
  const cell: GridCoord3D = { x: rawCell.x, y: layerY, z: rawCell.z };
  let bestVertex = canonicalizeHexVertex3D(cell, 0);
  let bestDistSq = Infinity;

  for (const corner of HEX_CORNERS) {
    const candidate = canonicalizeHexVertex3D(cell, corner);
    const wp = vertex3DToWorld('hex3d', candidate.x, candidate.y, candidate.z, candidate.v);
    const dx = wp.x - world.x;
    const dz = wp.z - world.z;
    const distSq = dx * dx + dz * dz;
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestVertex = candidate;
    }
  }

  return {
    kind: 'vertex',
    x: normalizeZero(bestVertex.x),
    y: normalizeZero(bestVertex.y),
    z: normalizeZero(bestVertex.z),
    v: bestVertex.v,
  };
}

/**
 * Emits a vertical stack of wall/face coordinates starting at `baseFace` of height `max(1, trunc(height))`.
 */
export function enumerateWallBrushFaces(baseFace: GridFace3D, height: number): GridFace3D[] {
  const h = Math.max(1, Math.trunc(height));
  const out: GridFace3D[] = [];
  for (let dy = 0; dy < h; dy++) {
    out.push({
      x: normalizeZero(baseFace.x),
      y: normalizeZero(baseFace.y + dy),
      z: normalizeZero(baseFace.z),
      face: baseFace.face,
    });
  }
  return out;
}

/**
 * Emits all cells covered by a floor brush centered on `center`:
 * - `square3d`: `brushSize × brushSize` square (`1, 4, 9, 16, 25` for sizes `1..5`).
 * - `hex3d`: concentric hex rings of radius `brushSize - 1` (`1, 7, 19` for sizes `1..3`).
 */
export function enumerateFloorBrushCells(
  gridType: GridType3D,
  center: GridCoord3D,
  brushSize: number
): GridCoord3D[] {
  const size = Math.max(1, Math.trunc(brushSize));
  const y = normalizeZero(Math.trunc(center.y));
  const cells: GridCoord3D[] = [];

  if (gridType === 'square3d') {
    const startOffset = -Math.floor((size - 1) / 2);
    const endOffset = startOffset + size - 1;
    for (let dx = startOffset; dx <= endOffset; dx++) {
      for (let dz = startOffset; dz <= endOffset; dz++) {
        cells.push({
          x: normalizeZero(center.x + dx),
          y,
          z: normalizeZero(center.z + dz),
        });
      }
    }
    return cells;
  }

  const radius = size - 1;
  for (let dq = -radius; dq <= radius; dq++) {
    const minDr = Math.max(-radius, -dq - radius);
    const maxDr = Math.min(radius, -dq + radius);
    for (let dr = minDr; dr <= maxDr; dr++) {
      cells.push({
        x: normalizeZero(center.x + dq),
        y,
        z: normalizeZero(center.z + dr),
      });
    }
  }
  return cells;
}

/**
 * Emits an inclusive rectangle of floor cells on `start.y` spanning `start` to `end`.
 * For `hex3d`, iterates odd-r offset `(col, row)` bounds so the selection reads as a
 * horizontal/vertical axis-aligned rectangle rather than a skewed axial parallelogram.
 */
export function enumerateFloorRectCells(
  gridType: GridType3D,
  start: GridCoord3D,
  end: GridCoord3D
): GridCoord3D[] {
  const y = normalizeZero(Math.trunc(start.y));
  const cells: GridCoord3D[] = [];

  if (gridType === 'square3d') {
    const minX = Math.min(start.x, end.x);
    const maxX = Math.max(start.x, end.x);
    const minZ = Math.min(start.z, end.z);
    const maxZ = Math.max(start.z, end.z);
    for (let x = minX; x <= maxX; x++) {
      for (let z = minZ; z <= maxZ; z++) {
        cells.push({ x: normalizeZero(x), y, z: normalizeZero(z) });
      }
    }
    return cells;
  }

  const startCol = start.x + Math.floor((start.z - (start.z & 1)) / 2);
  const endCol = end.x + Math.floor((end.z - (end.z & 1)) / 2);
  const minCol = Math.min(startCol, endCol);
  const maxCol = Math.max(startCol, endCol);
  const minRow = Math.min(start.z, end.z);
  const maxRow = Math.max(start.z, end.z);

  for (let row = minRow; row <= maxRow; row++) {
    const shift = Math.floor((row - (row & 1)) / 2);
    for (let col = minCol; col <= maxCol; col++) {
      cells.push({
        x: normalizeZero(col - shift),
        y,
        z: normalizeZero(row),
      });
    }
  }
  return cells;
}

/**
 * Raycast priority for direct click-to-move floor picking:
 * 1. In strict LoS mode with zero viewers or missing occupancy grid
 *    (`viewerEyes !== null && (viewerEyes.length === 0 || occupancy === null)`),
 *    fail closed and return `null` (matches GPU dark-screen parity).
 * 2. Intersect only distinct horizontal floor `Y` planes present in `options.defaultFloor`
 *    (`Y = 0`) and explicit solid floor entries in `faces`, sorted front-to-back by ray `t`.
 * 3. First plane hit whose cell floor is solid, not stippled out, and visible in LoS (when
 *    `viewerEyes !== null`) wins immediately.
 * 4. If no solid floor matched (e.g. clicking open void on a `defaultFloor: false` map) and
 *    the `activeY` plane was not rejected by LoS on a solid floor, fall back to `activeY`.
 */
export function pickDirectFloorDestination(params: PickDirectFloorParams): TokenAnchor3D | null {
  const {
    ray,
    cameraPos,
    targetPos,
    activeY,
    gridType,
    size,
    faces,
    options,
    occupancy,
    viewerEyes,
    stippleMode,
    corridorWidth,
  } = params;

  if (viewerEyes !== null && (viewerEyes.length === 0 || occupancy === null)) {
    return null;
  }

  const candidateYs = new Set<number>();
  if (options.defaultFloor) {
    candidateYs.add(0);
  }
  for (const face of faces) {
    if (face.position.face === 'floor' && face.kind === 'solid') {
      candidateYs.add(normalizeZero(Math.trunc(face.position.y)));
    }
  }

  const hits: { y: number; t: number; point: WorldPoint3D }[] = [];
  for (const y of candidateYs) {
    const intersection = intersectHorizontalPlane(ray, y + FLOOR_TOP_Y_OFFSET);
    if (intersection !== null) {
      hits.push({ y, t: intersection.t, point: intersection.point });
    }
  }
  hits.sort((a, b) => a.t - b.t);

  const normalizedActiveY = normalizeZero(Math.trunc(activeY));
  let rejectedByLosOnActiveY = false;

  for (const hit of hits) {
    const cell = worldToCellCoord(gridType, hit.point.x, hit.y, hit.point.z);
    const floorFace: GridFace3D = {
      x: normalizeZero(cell.x),
      y: hit.y,
      z: normalizeZero(cell.z),
      face: 'floor',
    };
    if (!isFaceSolid3D(faces, floorFace, options)) {
      continue;
    }
    if (isPointStippledOut(hit.point, cameraPos, targetPos, stippleMode, corridorWidth, true)) {
      continue;
    }
    if (
      viewerEyes !== null &&
      occupancy !== null &&
      !isFloorSurfaceVisibleToAnyViewer(occupancy, viewerEyes, {
        x: floorFace.x,
        y: floorFace.y,
        z: floorFace.z,
      })
    ) {
      if (hit.y === normalizedActiveY) {
        rejectedByLosOnActiveY = true;
      }
      continue;
    }
    return snapWorldPointToTokenAnchor(gridType, hit.point, hit.y, size);
  }

  if (rejectedByLosOnActiveY) {
    return null;
  }

  const fallbackPoint = pickActivePlanePoint(ray, normalizedActiveY);
  if (fallbackPoint === null) {
    return null;
  }
  return snapWorldPointToTokenAnchor(gridType, fallbackPoint, normalizedActiveY, size);
}

export interface TokenPickHit3D {
  readonly token: IToken3D;
  readonly selectable: boolean;
}

/**
 * Analytical intersection of `ray` against a vertical cylinder centered at `(cx, cz)`,
 * spanning `[minY, maxY]` with horizontal radius `radius`.
 * Returns the nearest non-negative ray parameter `t`, or `null` if no hit.
 */
function intersectRayVerticalCylinder(
  ray: THREE.Ray,
  cx: number,
  cz: number,
  minY: number,
  maxY: number,
  radius: number
): number | null {
  const ox = ray.origin.x - cx;
  const oz = ray.origin.z - cz;
  const dx = ray.direction.x;
  const dy = ray.direction.y;
  const dz = ray.direction.z;
  const r2 = radius * radius;

  let bestT = Infinity;

  // Curved side wall: (ox + t*dx)^2 + (oz + t*dz)^2 = r^2
  const a = dx * dx + dz * dz;
  if (a > 1e-10) {
    const b = 2 * (ox * dx + oz * dz);
    const c = ox * ox + oz * oz - r2;
    const disc = b * b - 4 * a * c;
    if (disc >= 0) {
      const sqrtD = Math.sqrt(disc);
      for (const t of [(-b - sqrtD) / (2 * a), (-b + sqrtD) / (2 * a)]) {
        if (t >= 0 && t < bestT) {
          const hy = ray.origin.y + t * dy;
          if (hy >= minY && hy <= maxY) {
            bestT = t;
          }
        }
      }
    }
  }

  // Top and bottom circular caps
  if (Math.abs(dy) > RAY_PARALLEL_EPS) {
    for (const capY of [maxY, minY]) {
      const t = (capY - ray.origin.y) / dy;
      if (t >= 0 && t < bestT) {
        const hx = ox + t * dx;
        const hz = oz + t * dz;
        if (hx * hx + hz * hz <= r2) {
          bestT = t;
        }
      }
    }
  }

  return bestT < Infinity ? bestT : null;
}

function pickTokenInternal(
  params: PickTokenAtScreenPointParams,
  requireSelectable: boolean,
  allowCorridorStippled: boolean
): TokenPickHit3D | undefined {
  const {
    ray,
    screenX,
    screenY,
    cameraPos,
    targetPos,
    stippleMode,
    corridorWidth,
    tokens,
    gridType,
    overlays,
  } = params;

  const tokenById = new Map<string, IToken3D>();
  for (const token of tokens) {
    tokenById.set(token.id, token);
  }

  let bestHit: TokenPickHit3D | undefined;
  let bestCamDist = Infinity;
  let bestScreenDist = Infinity;

  for (const overlay of overlays) {
    if (!overlay.visible) {
      continue;
    }
    if (requireSelectable && !overlay.selectable) {
      continue;
    }
    const token = tokenById.get(overlay.id);
    if (token === undefined) {
      continue;
    }

    const base = tokenAnchor3DToWorldBase(gridType, token.anchor, token.size);
    const bodyMinY = base.y + FLOOR_TOP_Y_OFFSET;
    const bodyMaxY = bodyMinY + token.size;
    const center: WorldPoint3D = {
      x: base.x,
      y: bodyMinY + token.size * 0.5,
      z: base.z,
    };

    const screenDist = Math.hypot(screenX - overlay.screenX, screenY - overlay.screenY);
    const hitOverlay = screenDist <= overlay.radiusPx;
    const bodyT = hitOverlay
      ? null
      : intersectRayVerticalCylinder(
          ray,
          base.x,
          base.z,
          bodyMinY,
          bodyMaxY,
          TOKEN_BODY_RADIUS_FACTOR * token.size
        );
    if (!hitOverlay && bodyT === null) {
      continue;
    }

    // Evaluate stippling near the token's standing floor (with `isFloor: true`) so tokens
    // on or below the active floor remain non-stippled across all token sizes (1-4), while
    // upper-floor tokens in the corridor cone are deprioritized behind active-floor hits
    // instead of becoming unclickable when their portrait overlay is clicked directly.
    const stipplePoint: WorldPoint3D = {
      x: base.x,
      y: bodyMinY + Math.min(token.size * 0.5, 0.5),
      z: base.z,
    };
    const isStippled = isPointStippledOut(
      stipplePoint,
      cameraPos,
      targetPos,
      stippleMode,
      corridorWidth,
      true
    );
    if (isStippled && !(allowCorridorStippled && stippleMode === 'corridor')) {
      continue;
    }

    const camDist = Math.hypot(
      center.x - cameraPos.x,
      center.y - cameraPos.y,
      center.z - cameraPos.z
    );
    const closerInDepth = camDist < bestCamDist - 1e-4;
    const sameDepthCloserOnScreen =
      Math.abs(camDist - bestCamDist) <= 1e-4 && screenDist < bestScreenDist;
    if (closerInDepth || sameDepthCloserOnScreen) {
      bestHit = { token, selectable: overlay.selectable };
      bestCamDist = camDist;
      bestScreenDist = screenDist;
    }
  }

  return bestHit;
}

/**
 * Picks the closest visible token (selectable OR unselectable) hit by either its projected
 * `AnchorSphere` overlay circle or a 3D ray intersection with its body cylinder.
 * Prioritizes non-stippled hits (selectable before unselectable) and, in `'corridor'` mode,
 * falls back to stippled upper-floor tokens when nothing non-stippled lies behind the cursor.
 * Used in Select mode so clicking an unselectable enemy token triggers an error flash
 * instead of starting a camera pan.
 */
export function pickTokenHitAtScreenPoint(
  params: PickTokenAtScreenPointParams
): TokenPickHit3D | undefined {
  return (
    pickTokenInternal(params, true, false) ??
    pickTokenInternal(params, false, false) ??
    (params.stippleMode === 'corridor'
      ? (pickTokenInternal(params, true, true) ?? pickTokenInternal(params, false, true))
      : undefined)
  );
}

/**
 * Picks the closest visible, selectable token hit by either its projected overlay circle or
 * its 3D body cylinder. Prioritizes non-stippled tokens and, in `'corridor'` mode, falls back
 * to stippled upper-floor tokens when nothing non-stippled lies behind the cursor. Ties on
 * camera distance break toward the overlay center closest to the cursor.
 */
export function pickTokenAtScreenPoint(
  params: PickTokenAtScreenPointParams
): IToken3D | undefined {
  return (
    pickTokenInternal(params, true, false) ??
    (params.stippleMode === 'corridor' ? pickTokenInternal(params, true, true) : undefined)
  )?.token;
}

/**
 * Returns the IDs of all visible, selectable token overlays whose screen-space center
 * lies inside `rect` (supporting negative width/height drag rects).
 */
export function pickTokensInScreenRect(
  overlays: readonly ProjectedTokenOverlay3D[],
  rect: Drawing3DMarqueeRect
): string[] {
  const minX = Math.min(rect.x, rect.x + rect.width);
  const maxX = Math.max(rect.x, rect.x + rect.width);
  const minY = Math.min(rect.y, rect.y + rect.height);
  const maxY = Math.max(rect.y, rect.y + rect.height);

  const ids: string[] = [];
  for (const overlay of overlays) {
    if (!overlay.visible || !overlay.selectable) {
      continue;
    }
    if (
      overlay.screenX >= minX &&
      overlay.screenX <= maxX &&
      overlay.screenY >= minY &&
      overlay.screenY <= maxY
    ) {
      ids.push(overlay.id);
    }
  }
  return ids;
}

export interface PickLightPlacementParams {
  ray: THREE.Ray;
  cameraPos: WorldPoint3D;
  targetPos: WorldPoint3D;
  gridType: GridType3D;
  faces: IFeatureDictionary3D<GridFace3D, IFace3D>;
  options: IMapOptions3D;
  stippleMode: StippleMode3D;
  corridorWidth: number;
  flipSide?: boolean;
}

export interface PickLightAtScreenPointParams {
  ray: THREE.Ray;
  cameraPos: WorldPoint3D;
  targetPos: WorldPoint3D;
  gridType: GridType3D;
  lights: readonly ILight3D[];
  faces: IFeatureDictionary3D<GridFace3D, IFace3D>;
  options: IMapOptions3D;
  stippleMode: StippleMode3D;
  corridorWidth: number;
  allowOccluded?: boolean;
}

interface SolidFaceHit3D {
  t: number;
  face: GridFace3D;
  hitPoint: WorldPoint3D;
  normal: WorldPoint3D;
  isFloor: boolean;
}

function findFirstNonStippledSolidFaceHit(
  ray: THREE.Ray,
  cameraPos: WorldPoint3D,
  targetPos: WorldPoint3D,
  gridType: GridType3D,
  faces: IFeatureDictionary3D<GridFace3D, IFace3D>,
  options: IMapOptions3D,
  stippleMode: StippleMode3D,
  corridorWidth: number
): SolidFaceHit3D | null {
  const hits: SolidFaceHit3D[] = [];

  for (const entry of faces) {
    if (entry.kind !== 'solid') {
      continue;
    }
    const pos = entry.position;
    if (pos.face === 'floor') {
      const planeY = normalizeZero(pos.y);
      const hit = intersectHorizontalPlane(ray, planeY);
      if (hit === null || hit.t <= 0) {
        continue;
      }
      const cell = worldToCellCoord(gridType, hit.point.x, planeY, hit.point.z);
      if (cell.x === pos.x && cell.z === pos.z) {
        hits.push({
          t: hit.t,
          face: {
            x: normalizeZero(pos.x),
            y: planeY,
            z: normalizeZero(pos.z),
            face: 'floor',
          },
          hitPoint: hit.point,
          normal: FLOOR_NORMAL,
          isFloor: true,
        });
      }
      continue;
    }

    const normal = getFace3DNormal(gridType, pos);
    const denom =
      ray.direction.x * normal.x +
      ray.direction.y * normal.y +
      ray.direction.z * normal.z;
    if (Math.abs(denom) < RAY_PARALLEL_EPS) {
      continue;
    }
    const xform = verticalFaceTransform(gridType, pos, pos.face);
    const t =
      ((xform.center.x - ray.origin.x) * normal.x +
        (xform.center.y - ray.origin.y) * normal.y +
        (xform.center.z - ray.origin.z) * normal.z) /
      denom;
    if (!Number.isFinite(t) || t <= 0) {
      continue;
    }
    const hitPoint: WorldPoint3D = {
      x: ray.origin.x + ray.direction.x * t,
      y: ray.origin.y + ray.direction.y * t,
      z: ray.origin.z + ray.direction.z * t,
    };
    const tangentX = -normal.z;
    const tangentZ = normal.x;
    const localU =
      (hitPoint.x - xform.center.x) * tangentX +
      (hitPoint.z - xform.center.z) * tangentZ;
    const localY = hitPoint.y - xform.center.y;
    if (
      Math.abs(localU) <= xform.width / 2 + WALL_EDGE_EPS &&
      Math.abs(localY) <= CELL_HEIGHT / 2 + WALL_EDGE_EPS
    ) {
      hits.push({
        t,
        face: {
          x: normalizeZero(pos.x),
          y: normalizeZero(pos.y),
          z: normalizeZero(pos.z),
          face: pos.face,
        },
        hitPoint,
        normal,
        isFloor: false,
      });
    }
  }

  if (options.defaultFloor) {
    const hit = intersectHorizontalPlane(ray, 0);
    if (hit !== null && hit.t > 0) {
      const cell = worldToCellCoord(gridType, hit.point.x, 0, hit.point.z);
      const floorFace: GridFace3D = {
        x: normalizeZero(cell.x),
        y: 0,
        z: normalizeZero(cell.z),
        face: 'floor',
      };
      if (faces.get(floorFace) === undefined && isFaceSolid3D(faces, floorFace, options)) {
        hits.push({
          t: hit.t,
          face: floorFace,
          hitPoint: hit.point,
          normal: FLOOR_NORMAL,
          isFloor: true,
        });
      }
    }
  }

  hits.sort((a, b) => a.t - b.t);
  for (const hit of hits) {
    if (
      !isPointStippledOut(
        hit.hitPoint,
        cameraPos,
        targetPos,
        stippleMode,
        corridorWidth,
        hit.isFloor
      )
    ) {
      return hit;
    }
  }
  return null;
}

function intersectRaySphere(
  ray: THREE.Ray,
  center: WorldPoint3D,
  radius: number
): number | null {
  const ocX = ray.origin.x - center.x;
  const ocY = ray.origin.y - center.y;
  const ocZ = ray.origin.z - center.z;
  const dx = ray.direction.x;
  const dy = ray.direction.y;
  const dz = ray.direction.z;
  const a = dx * dx + dy * dy + dz * dz;
  if (a < 1e-12) {
    return null;
  }
  const ocDotD = ocX * dx + ocY * dy + ocZ * dz;
  const b = 2 * ocDotD;
  const c = ocX * ocX + ocY * ocY + ocZ * ocZ - radius * radius;
  const disc = b * b - 4 * a * c;
  if (disc < 0) {
    return null;
  }
  // Return projected center parameter so wall occlusion checks compare against
  // the fixture emission center (0.22 off the host plane) rather than the
  // front of the 0.20 pick sphere (only 0.02 off the host plane).
  const tCenter = -ocDotD / a;
  // Reject spheres whose center is at or behind the ray origin (including when
  // the camera sits inside the pick sphere past the center facing away).
  // Also guarantees the far root t2 >= tCenter > 0.
  return tCenter > 0 ? tCenter : null;
}

/**
 * Raycasts solid wall and floor faces (including infinite `Y=0` `defaultFloor`),
 * skipping stippled-out foreground geometry and `absent` holes, to choose the
 * host face and camera-facing side (`+1` or `-1`, inverted when `flipSide: true`)
 * for placing a 3D light.
 */
export function pickLightPlacementAnchor(
  params: PickLightPlacementParams
): { anchor: LightAnchor3D; hitPoint: WorldPoint3D } | null {
  const {
    ray,
    cameraPos,
    targetPos,
    gridType,
    faces,
    options,
    stippleMode,
    corridorWidth,
    flipSide = false,
  } = params;

  const hit = findFirstNonStippledSolidFaceHit(
    ray,
    cameraPos,
    targetPos,
    gridType,
    faces,
    options,
    stippleMode,
    corridorWidth
  );
  if (hit === null) {
    return null;
  }

  const dot =
    ray.direction.x * hit.normal.x +
    ray.direction.y * hit.normal.y +
    ray.direction.z * hit.normal.z;
  let side: LightSide3D = dot < 0 ? 1 : -1;
  if (flipSide) {
    side = side === 1 ? -1 : 1;
  }

  return {
    anchor: { face: hit.face, side },
    hitPoint: hit.hitPoint,
  };
}

/**
 * Raycasts placed 3D light spheres (`LIGHT_PICK_RADIUS = 0.20`), preferring the
 * closest unoccluded light and treating lights behind stippled-out walls as
 * unoccluded. Falls back to the closest occluded light only when `allowOccluded: true`.
 */
export function pickLightAtScreenPoint(
  params: PickLightAtScreenPointParams
): ILight3D | undefined {
  const {
    ray,
    cameraPos,
    targetPos,
    gridType,
    lights,
    faces,
    options,
    stippleMode,
    corridorWidth,
    allowOccluded = false,
  } = params;

  if (lights.length === 0) {
    return undefined;
  }

  const hits: { light: ILight3D; t: number }[] = [];
  for (const light of lights) {
    const center = getLight3DWorldPosition(gridType, light.position);
    const tLight = intersectRaySphere(ray, center, LIGHT_PICK_RADIUS);
    if (tLight !== null) {
      hits.push({ light, t: tLight });
    }
  }
  if (hits.length === 0) {
    return undefined;
  }

  const firstFaceHit = findFirstNonStippledSolidFaceHit(
    ray,
    cameraPos,
    targetPos,
    gridType,
    faces,
    options,
    stippleMode,
    corridorWidth
  );
  const firstFaceT = firstFaceHit !== null ? firstFaceHit.t : Infinity;

  let bestUnoccluded: { light: ILight3D; t: number } | undefined;
  let bestOccluded: { light: ILight3D; t: number } | undefined;

  for (const hit of hits) {
    const isOccluded = firstFaceT < hit.t - LIGHT_OCCLUSION_EPS;
    if (!isOccluded) {
      if (bestUnoccluded === undefined || hit.t < bestUnoccluded.t) {
        bestUnoccluded = hit;
      }
    } else if (allowOccluded) {
      if (bestOccluded === undefined || hit.t < bestOccluded.t) {
        bestOccluded = hit;
      }
    }
  }

  return bestUnoccluded?.light ?? (allowOccluded ? bestOccluded?.light : undefined);
}
