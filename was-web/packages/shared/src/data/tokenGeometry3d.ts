import {
  GridCoord3D,
  GridFace3D,
  coord3DString,
  getSharedFace3D,
} from './coord3d';
import {
  IFace3D,
  IFeatureDictionary3D,
  TokenAnchor3D,
  TokenSize3D,
  isFaceSolid3D,
  isValidTokenAnchorForSize3D,
} from './feature3d';
import { IMapOptions3D, MapType, MapType3D } from './map';

// Exact integer axial (dq, dr) offsets for hex3d token footprints.
// - Size 1: 1 hex (cell-anchored)
// - Size 2: 3 hexes sharing canonical vertex v=0 (sublattice A) or v=1 (sublattice B)
// - Size 3: 7 hexes (radius-1 hex cluster, cell-anchored)
// - Size 4: 12 hexes (3-fold symmetric cluster around canonical vertex v=0 or v=1)

const HEX_SIZE_2_V0: readonly (readonly [number, number])[] = [
  [0, 0],
  [1, 0],
  [0, 1],
];

const HEX_SIZE_2_V1: readonly (readonly [number, number])[] = [
  [0, 0],
  [0, 1],
  [-1, 1],
];

const HEX_SIZE_3: readonly (readonly [number, number])[] = [
  [0, 0],
  [1, 0],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [0, -1],
  [1, -1],
];

const HEX_SIZE_4_V0: readonly (readonly [number, number])[] = [
  // Inner 3 (dist = R)
  [0, 0],
  [1, 0],
  [0, 1],
  // Mid 3 (dist = 2R)
  [1, -1],
  [-1, 1],
  [1, 1],
  // Outer 6 (dist = sqrt(7)*R)
  [0, -1],
  [-1, 0],
  [-1, 2],
  [0, 2],
  [2, 0],
  [2, -1],
];

const HEX_SIZE_4_V1: readonly (readonly [number, number])[] = [
  // Inner 3 (dist = R)
  [0, 0],
  [0, 1],
  [-1, 1],
  // Mid 3 (dist = 2R)
  [1, 0],
  [-1, 0],
  [-1, 2],
  // Outer 6 (dist = sqrt(7)*R)
  [1, -1],
  [0, -1],
  [1, 1],
  [0, 2],
  [-2, 2],
  [-2, 1],
];

/**
 * Returns the horizontal footprint cells occupied by a token at a single vertical layer `y`.
 * Throws if `anchor` does not match `ty` and `size`.
 */
export function getTokenFootprintCellsAtY3D(
  ty: MapType3D,
  anchor: TokenAnchor3D,
  size: TokenSize3D,
  y: number,
): GridCoord3D[] {
  if (!isValidTokenAnchorForSize3D(ty, size, anchor)) {
    throw new Error(`Invalid token anchor (${anchor.kind}) for ${ty} size ${size}`);
  }

  const cells: GridCoord3D[] = [];
  if (ty === MapType.Square3D) {
    if (size === 1) {
      cells.push({ x: anchor.x, y, z: anchor.z });
    } else if (size === 2) {
      // 2x2 centered on corner (x, y, z)
      for (let dx = -1; dx <= 0; dx++) {
        for (let dz = -1; dz <= 0; dz++) {
          cells.push({ x: anchor.x + dx, y, z: anchor.z + dz });
        }
      }
    } else if (size === 3) {
      // 3x3 centered on cell (x, y, z)
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          cells.push({ x: anchor.x + dx, y, z: anchor.z + dz });
        }
      }
    } else {
      // 4x4 centered on corner (x, y, z)
      for (let dx = -2; dx <= 1; dx++) {
        for (let dz = -2; dz <= 1; dz++) {
          cells.push({ x: anchor.x + dx, y, z: anchor.z + dz });
        }
      }
    }
    return cells;
  }

  // Hex3D
  if (size === 1) {
    cells.push({ x: anchor.x, y, z: anchor.z });
    return cells;
  }
  if (size === 3) {
    for (const [dq, dr] of HEX_SIZE_3) {
      cells.push({ x: anchor.x + dq, y, z: anchor.z + dr });
    }
    return cells;
  }

  // Vertex-anchored sizes 2 & 4
  const v = anchor.kind === 'vertex' ? anchor.v : 0;
  const offsets =
    size === 2
      ? (v === 0 ? HEX_SIZE_2_V0 : HEX_SIZE_2_V1)
      : (v === 0 ? HEX_SIZE_4_V0 : HEX_SIZE_4_V1);
  for (const [dq, dr] of offsets) {
    cells.push({ x: anchor.x + dq, y, z: anchor.z + dr });
  }
  return cells;
}

/**
 * Returns ALL 3D cells occupied by a token of `size` (`1..4`).
 * A token of size `s` occupies `s` vertical layers (`anchor.y` through `anchor.y + s - 1`).
 */
export function getTokenOccupiedCells3D(
  ty: MapType3D,
  anchor: TokenAnchor3D,
  size: TokenSize3D,
): GridCoord3D[] {
  const all: GridCoord3D[] = [];
  for (let dy = 0; dy < size; dy++) {
    all.push(...getTokenFootprintCellsAtY3D(ty, anchor, size, anchor.y + dy));
  }
  return all;
}

// Positive-direction neighbor deltas so every interior shared face between two
// occupied cells is enumerated exactly once in O(cells) time.
const SQUARE_POSITIVE_DELTAS: readonly (readonly [number, number, number])[] = [
  [1, 0, 0],
  [0, 0, 1],
  [0, 1, 0],
];

const HEX_POSITIVE_DELTAS: readonly (readonly [number, number, number])[] = [
  [1, 0, 0],
  [0, 0, 1],
  [-1, 0, 1],
  [0, 1, 0],
];

/**
 * Returns every canonical `GridFace3D` strictly inside the token's 3D footprint —
 * both interior vertical walls between horizontally adjacent occupied cells AND
 * interior horizontal floor/ceiling faces between vertically adjacent occupied layers.
 *
 * Exterior boundary faces (such as the floor beneath `anchor.y` or the ceiling
 * above `anchor.y + size - 1`) are NOT included.
 */
export function getTokenInteriorFaces3D(
  ty: MapType3D,
  anchor: TokenAnchor3D,
  size: TokenSize3D,
): GridFace3D[] {
  if (!isValidTokenAnchorForSize3D(ty, size, anchor)) {
    throw new Error(`Invalid token anchor (${anchor.kind}) for ${ty} size ${size}`);
  }
  if (size === 1) {
    return [];
  }
  const occupied = getTokenOccupiedCells3D(ty, anchor, size);
  const occupiedKeys = new Set<string>(occupied.map(coord3DString));
  const deltas = ty === MapType.Square3D ? SQUARE_POSITIVE_DELTAS : HEX_POSITIVE_DELTAS;
  const interior: GridFace3D[] = [];

  for (const cell of occupied) {
    for (const [dx, dy, dz] of deltas) {
      const neighbor: GridCoord3D = { x: cell.x + dx, y: cell.y + dy, z: cell.z + dz };
      if (!occupiedKeys.has(coord3DString(neighbor))) {
        continue;
      }
      const shared = getSharedFace3D(ty, cell, neighbor);
      if (shared !== undefined) {
        interior.push(shared);
      }
    }
  }

  return interior;
}

/**
 * Returns true iff a token of `size` placed at `anchor` does not clip into any
 * interior vertical wall or interior horizontal floor/ceiling.
 */
export function tokenFitsWithoutClipping3D(
  ty: MapType3D,
  anchor: TokenAnchor3D,
  size: TokenSize3D,
  isSolid: (face: GridFace3D) => boolean,
): boolean {
  if (!isValidTokenAnchorForSize3D(ty, size, anchor)) {
    return false;
  }
  for (const face of getTokenInteriorFaces3D(ty, anchor, size)) {
    if (isSolid(face)) {
      return false;
    }
  }
  return true;
}

/**
 * Returns the canonical base floor faces (`face: 'floor'` at `y = anchor.y`)
 * directly beneath a token's horizontal footprint.
 * Throws if `anchor` does not match `ty` and `size`.
 */
export function getTokenBaseFloorFaces3D(
  ty: MapType3D,
  anchor: TokenAnchor3D,
  size: TokenSize3D,
): GridFace3D[] {
  return getTokenFootprintCellsAtY3D(ty, anchor, size, anchor.y).map(cell => ({
    x: cell.x,
    y: anchor.y,
    z: cell.z,
    face: 'floor',
  }));
}

/**
 * Returns true iff at least one base cell at `anchor.y` has a solid floor directly
 * beneath it (`{ x, y: anchor.y, z, face: 'floor' }`).
 */
export function tokenHasFloorSupport3D(
  ty: MapType3D,
  anchor: TokenAnchor3D,
  size: TokenSize3D,
  isSolid: (face: GridFace3D) => boolean,
): boolean {
  if (!isValidTokenAnchorForSize3D(ty, size, anchor)) {
    return false;
  }
  for (const face of getTokenBaseFloorFaces3D(ty, anchor, size)) {
    if (isSolid(face)) {
      return true;
    }
  }
  return false;
}

/**
 * Returns true iff at least one base cell at `anchor.y` has a solid floor directly
 * beneath it (`{ x, y: anchor.y, z, face: 'floor' }`), evaluating `faces` with `options`.
 */
export function hasTokenFloorSupport3D(
  ty: MapType3D,
  faces: IFeatureDictionary3D<GridFace3D, IFace3D>,
  options: IMapOptions3D,
  anchor: TokenAnchor3D,
  size: TokenSize3D,
): boolean {
  return tokenHasFloorSupport3D(ty, anchor, size, face => isFaceSolid3D(faces, face, options));
}
