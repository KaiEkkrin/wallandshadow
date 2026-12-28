import type { IFace3D, IMapOptions3D } from '@wallandshadow/shared';

import type { FacePlacement3D, GridCoord3D } from './types';

export interface WindowBounds3D {
  readonly min: GridCoord3D;
  readonly max: GridCoord3D;
}

export const DEFAULT_OCCUPANCY_HALF_SPAN_XZ = 64;
export const DEFAULT_OCCUPANCY_MAX_SPAN_Y = 31;
export const MAX_OCCUPANCY_SIZE_X = 256;
export const MAX_OCCUPANCY_AREA_YZ = 4096;
export const DEFAULT_OCCUPANCY_RECENTER_MARGIN_XZ = 24;

export const DEFAULT_FLOOR_HALF_SPAN_XZ = 36;
export const DEFAULT_FLOOR_RECENTER_MARGIN_XZ = 30;

function isInsideXZ(coord: GridCoord3D, minX: number, maxX: number, minZ: number, maxZ: number): boolean {
  return coord.x >= minX && coord.x <= maxX && coord.z >= minZ && coord.z <= maxZ;
}

export function isCoordInBounds(coord: GridCoord3D, bounds: WindowBounds3D): boolean {
  return (
    coord.x >= bounds.min.x &&
    coord.x <= bounds.max.x &&
    coord.y >= bounds.min.y &&
    coord.y <= bounds.max.y &&
    coord.z >= bounds.min.z &&
    coord.z <= bounds.max.z
  );
}

/**
 * Computes a sliding occupancy window centered on `cameraTarget` whose
 * `OccupancyGrid3D` texture dimensions always satisfy:
 * - `sizeX <= 256` (at default `halfSpanXZ = 64`, `sizeX = 130`)
 * - `sizeY * sizeZ <= 4096` (strictly below WebGPU/WebGL2 `8192` limit)
 *
 * Only Y coordinates of viewers and faces inside the XZ window influence the
 * vertical span so sparse distant features never inflate the occupancy texture.
 */
export function computeSlidingOccupancyBounds(params: {
  cameraTarget: GridCoord3D;
  viewerCells: readonly GridCoord3D[];
  faceCoords: Iterable<GridCoord3D>;
  defaultFloor: boolean;
  halfSpanXZ?: number;
  maxSpanY?: number;
}): WindowBounds3D {
  const maxHalfSpanXZ = Math.floor((MAX_OCCUPANCY_SIZE_X - 2) / 2);
  const rawHalfSpan = params.halfSpanXZ ?? DEFAULT_OCCUPANCY_HALF_SPAN_XZ;
  const halfSpanXZ = Math.max(0, Math.min(Math.floor(rawHalfSpan), maxHalfSpanXZ));

  const cx = Math.floor(params.cameraTarget.x);
  const cy = Math.floor(params.cameraTarget.y);
  const cz = Math.floor(params.cameraTarget.z);

  const minX = cx - halfSpanXZ;
  const maxX = cx + halfSpanXZ;
  const minZ = cz - halfSpanXZ;
  const maxZ = cz + halfSpanXZ;

  // OccupancyGrid3D adds +2 padding per axis when allocating its RGBA8 DataTexture.
  const sizeZ = maxZ - minZ + 2;
  const requestedMaxSizeY = Math.max(2, Math.floor(params.maxSpanY ?? DEFAULT_OCCUPANCY_MAX_SPAN_Y));
  const areaCappedMaxSizeY = Math.max(2, Math.floor(MAX_OCCUPANCY_AREA_YZ / sizeZ));
  const maxSizeY = Math.min(requestedMaxSizeY, areaCappedMaxSizeY);
  const maxYDelta = Math.max(0, maxSizeY - 2);

  let rawMinY = cy;
  let rawMaxY = cy;
  if (params.defaultFloor) {
    rawMinY = Math.min(rawMinY, 0);
    rawMaxY = Math.max(rawMaxY, 0);
  }

  for (const vc of params.viewerCells) {
    if (!isInsideXZ(vc, minX, maxX, minZ, maxZ)) continue;
    const vy = Math.floor(vc.y);
    if (vy < rawMinY) rawMinY = vy;
    if (vy > rawMaxY) rawMaxY = vy;
  }

  for (const fc of params.faceCoords) {
    if (!isInsideXZ(fc, minX, maxX, minZ, maxZ)) continue;
    const fy = Math.floor(fc.y);
    if (fy < rawMinY) rawMinY = fy;
    if (fy > rawMaxY) rawMaxY = fy;
  }

  let minY = rawMinY;
  let maxY = rawMaxY;

  if (maxY - minY > maxYDelta) {
    const lowerHalf = Math.floor(maxYDelta / 2);
    minY = Math.max(rawMinY, cy - lowerHalf);
    maxY = minY + maxYDelta;
    if (maxY > rawMaxY) {
      maxY = rawMaxY;
      minY = maxY - maxYDelta;
    }

    // Keep Y=0 inside the clamped span when defaultFloor is active and Y=0 is reachable from cy.
    if (params.defaultFloor && Math.abs(cy) <= maxYDelta) {
      if (minY > 0) {
        minY = 0;
        maxY = maxYDelta;
      } else if (maxY < 0) {
        maxY = 0;
        minY = -maxYDelta;
      }
    }
  }

  return {
    min: { x: minX, y: minY, z: minZ },
    max: { x: maxX, y: maxY, z: maxZ },
  };
}

/**
 * Computes the generous `Y = 0` visual window for implicit default-floor tiles
 * centered around `cameraTarget` so zooming out and panning down never exposes
 * hard floor edges.
 */
export function computeDefaultFloorWindow(
  cameraTarget: GridCoord3D,
  halfSpanXZ: number = DEFAULT_FLOOR_HALF_SPAN_XZ
): WindowBounds3D {
  const cx = Math.floor(cameraTarget.x);
  const cz = Math.floor(cameraTarget.z);
  const span = Math.max(0, Math.floor(halfSpanXZ));
  return {
    min: { x: cx - span, y: 0, z: cz - span },
    max: { x: cx + span, y: 0, z: cz + span },
  };
}

/**
 * Returns true when `cameraTarget` is within `marginXZ` cells of any XZ edge
 * of `current`, ignoring `cameraTarget.y`. Use for horizontal-only windows such
 * as the `Y = 0` implicit default-floor window so moving `activeY` never triggers
 * redundant floor rebuilds.
 */
export function shouldRecenterWindowXZ(
  current: WindowBounds3D,
  cameraTarget: GridCoord3D,
  marginXZ: number = DEFAULT_OCCUPANCY_RECENTER_MARGIN_XZ
): boolean {
  const cx = Math.floor(cameraTarget.x);
  const cz = Math.floor(cameraTarget.z);
  return (
    cx < current.min.x + marginXZ ||
    cx > current.max.x - marginXZ ||
    cz < current.min.z + marginXZ ||
    cz > current.max.z - marginXZ
  );
}

/**
 * Returns true when `cameraTarget` is within `marginXZ` cells of any XZ edge
 * of `current` or steps outside `[current.min.y, current.max.y]`.
 */
export function shouldRecenterWindow(
  current: WindowBounds3D,
  cameraTarget: GridCoord3D,
  marginXZ: number = DEFAULT_OCCUPANCY_RECENTER_MARGIN_XZ
): boolean {
  const cy = Math.floor(cameraTarget.y);
  return (
    shouldRecenterWindowXZ(current, cameraTarget, marginXZ) ||
    cy < current.min.y ||
    cy > current.max.y
  );
}

/**
 * Returns true when `desired` extends vertically beyond `current` (`min.y` lower
 * or `max.y` higher). Triggers occupancy expansion when multi-level faces or viewers
 * arrive after an empty `Y=0` snapshot or via incremental painting, without shrinking
 * thrash or rebuild loops when distant outliers are clamped by `maxSpanY`.
 */
export function shouldExpandOccupancyY(
  current: WindowBounds3D,
  desired: WindowBounds3D
): boolean {
  return desired.min.y < current.min.y || desired.max.y > current.max.y;
}

/**
 * Returns all explicit face entries within `windowBounds` mapped to
 * `OccupancyGrid3D` placements (`'solid'` -> `1`, `'absent'` -> `0`).
 * Preserves explicit `Y = 0` `'absent'` holes so `OccupancyGrid3D` carves them
 * out of its pre-populated default floor plane.
 */
export function buildOccupancyFacePlacements(
  faces: Iterable<IFace3D>,
  windowBounds: WindowBounds3D
): FacePlacement3D[] {
  const out: FacePlacement3D[] = [];
  for (const face of faces) {
    const { x, y, z, face: channel } = face.position;
    const coord: GridCoord3D = { x, y, z };
    if (!isCoordInBounds(coord, windowBounds)) continue;
    out.push({
      coord,
      channel,
      occupancy: face.kind === 'solid' ? 1 : 0,
      colourIndex: face.colour,
    });
  }
  return out;
}

/**
 * Builds the visible solid face placements for rendering inside `windowBounds`
 * and `defaultFloorWindow`:
 * - Populates implicit `Y = 0` default-floor tiles across `defaultFloorWindow`
 *   when `options.defaultFloor` is true.
 * - Omits explicit `{ kind: 'absent' }` holes completely.
 * - Preserves explicit `{ kind: 'solid' }` coloured `Y = 0` floor overlays
 *   exactly once with their `colourIndex`.
 */
export function buildVisibleFacePlacements(
  faces: Iterable<IFace3D>,
  options: IMapOptions3D,
  windowBounds: WindowBounds3D,
  defaultFloorWindow: WindowBounds3D
): FacePlacement3D[] {
  const out: FacePlacement3D[] = [];
  const explicitY0FloorKeys = new Set<string>();

  for (const face of faces) {
    const { x, y, z, face: channel } = face.position;
    if (channel === 'floor' && y === 0) {
      explicitY0FloorKeys.add(`${x},${z}`);
    }
    if (face.kind !== 'solid') continue;

    const coord: GridCoord3D = { x, y, z };
    const inMainWindow = isCoordInBounds(coord, windowBounds);
    const isY0FloorInFloorWindow =
      channel === 'floor' && y === 0 && isCoordInBounds(coord, defaultFloorWindow);
    if (!inMainWindow && !isY0FloorInFloorWindow) continue;

    out.push({
      coord,
      channel,
      occupancy: 1,
      colourIndex: face.colour,
    });
  }

  if (options.defaultFloor && defaultFloorWindow.min.y <= 0 && defaultFloorWindow.max.y >= 0) {
    for (let z = defaultFloorWindow.min.z; z <= defaultFloorWindow.max.z; z++) {
      for (let x = defaultFloorWindow.min.x; x <= defaultFloorWindow.max.x; x++) {
        if (explicitY0FloorKeys.has(`${x},${z}`)) continue;
        out.push({
          coord: { x, y: 0, z },
          channel: 'floor',
          occupancy: 1,
        });
      }
    }
  }

  return out;
}
