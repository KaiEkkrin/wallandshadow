import * as THREE from 'three';
import {
  canonicalizeHexFace3D,
  canonicalizeHexVertex3D,
  canonicalizeSquareFace3D,
  isFaceSolid3D,
  type GridCoord3D,
  type GridFace3D,
  type HexLocalFaceDir3D,
  type IFace3D,
  type IFeatureDictionary3D,
  type IMapOptions3D,
  type IToken3D,
  type SquareLocalFaceDir3D,
  type TokenAnchor3D,
  type TokenSize3D,
} from '@wallandshadow/shared';

import type { StippleMode3D } from './displaySettings3d';
import type { Drawing3DMarqueeRect, ProjectedTokenOverlay3D } from './drawing3d';
import {
  FLOOR_THICKNESS,
  HEX_CANONICAL_NORMALS,
  type WorldPoint3D,
  cellCenterToWorld,
  tokenAnchor3DToWorldBase,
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

const RAY_PARALLEL_EPS = 1e-6;
const FLOOR_TOP_Y_OFFSET = FLOOR_THICKNESS / 2;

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

/**
 * Picks the closest visible, selectable, non-stippled token whose projected overlay circle
 * contains `(screenX, screenY)`. Ties on camera distance break toward the overlay center
 * closest to the cursor.
 */
export function pickTokenAtScreenPoint(
  params: PickTokenAtScreenPointParams
): IToken3D | undefined {
  const {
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

  let bestToken: IToken3D | undefined;
  let bestCamDist = Infinity;
  let bestScreenDist = Infinity;

  for (const overlay of overlays) {
    if (!overlay.visible || !overlay.selectable) {
      continue;
    }
    const screenDist = Math.hypot(screenX - overlay.screenX, screenY - overlay.screenY);
    if (screenDist > overlay.radiusPx) {
      continue;
    }
    const token = tokenById.get(overlay.id);
    if (token === undefined) {
      continue;
    }

    const base = tokenAnchor3DToWorldBase(gridType, token.anchor, token.size);
    const center: WorldPoint3D = {
      x: base.x,
      y: base.y + FLOOR_TOP_Y_OFFSET + token.size * 0.5,
      z: base.z,
    };
    const stipplePoint: WorldPoint3D =
      stippleMode === 'y-slice'
        ? {
            x: base.x,
            y: base.y + FLOOR_TOP_Y_OFFSET + Math.min(token.size * 0.5, 0.5),
            z: base.z,
          }
        : center;
    if (isPointStippledOut(stipplePoint, cameraPos, targetPos, stippleMode, corridorWidth, false)) {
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
      bestToken = token;
      bestCamDist = camDist;
      bestScreenDist = screenDist;
    }
  }

  return bestToken;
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
