import type { GridFace3D, LightAnchor3D, TokenAnchor3D } from '@wallandshadow/shared';

import {
  CanonicalFaceChannel,
  GridCoord3D,
  GridType3D,
  TokenSize3D,
} from './types';

export const SQRT3 = Math.sqrt(3);
export const INV_SQRT3 = 1 / SQRT3;
export const HALF_SQRT3 = SQRT3 / 2;

/**
 * Cell height and center-to-center horizontal pitch are both 1.0 world units
 * for both `square3d` and `hex3d`.
 *
 * For `hex3d` (pointy-top hexagonal prisms):
 * - Flat-to-flat width = 1.0  =>  apothem = 0.5, circumradius R = 1 / sqrt(3) ≈ 0.57735
 * - Each of the 6 vertical walls has width = R = 1 / sqrt(3) and height = 1.0
 */
export const CELL_HEIGHT = 1.0;
export const HEX_APOTHEM = 0.5;
export const HEX_RADIUS = INV_SQRT3;
export const WALL_THICKNESS = 0.08;
export const FLOOR_THICKNESS = 0.08;

/**
 * Placed 3D light geometry constants:
 * - `LIGHT_FACE_OFFSET`: emission center distance from host face center plane.
 *   Clears `WALL_THICKNESS / 2 = FLOOR_THICKNESS / 2 = 0.04` by `0.18`.
 * - `LIGHT_SPHERE_RADIUS`: visible fixture sphere radius (`0.07` clear of host surface).
 * - `LIGHT_SHADOW_NEAR`: shadow camera near clip, strictly `< 0.18` so host faces
 *   do not clip out of the shadow frustum or self-shadow inside the light gap.
 */
export const LIGHT_FACE_OFFSET = 0.22;
export const LIGHT_SPHERE_RADIUS = 0.11;
export const LIGHT_SHADOW_NEAR = 0.14;

/**
 * The 3 canonical positive-direction outward unit normals on the X-Z plane
 * for pointy-top hexes (matching `f0`, `f1`, `f2` face channels):
 * - f0: neighbor (+1, 0)  -> normal (1, 0)
 * - f1: neighbor (0, +1)  -> normal (0.5, sqrt(3)/2)
 * - f2: neighbor (-1, +1) -> normal (-0.5, sqrt(3)/2)
 */
export const HEX_CANONICAL_NORMALS: readonly (readonly [number, number])[] = [
  [1, 0],
  [0.5, HALF_SQRT3],
  [-0.5, HALF_SQRT3],
];

export const HEX_CANONICAL_NEIGHBOR_DELTAS: readonly (readonly [number, number])[] = [
  [1, 0],
  [0, 1],
  [-1, 1],
];

export interface WorldPoint3D {
  x: number;
  y: number;
  z: number;
}

export function coord3DKey(c: GridCoord3D): string {
  return `${c.x},${c.y},${c.z}`;
}

export function faceKey3D(coord: GridCoord3D, channel: CanonicalFaceChannel): string {
  return `${coord.x},${coord.y},${coord.z}:${channel}`;
}

/**
 * Returns the world-space center of cell `(x, y, z)`.
 */
export function cellCenterToWorld(gridType: GridType3D, c: GridCoord3D): WorldPoint3D {
  if (gridType === 'square3d') {
    return {
      x: c.x + 0.5,
      y: c.y + 0.5,
      z: c.z + 0.5,
    };
  }
  return {
    x: c.x + 0.5 * c.z,
    y: c.y + 0.5,
    z: HALF_SQRT3 * c.z,
  };
}

/**
 * Converts a world-space point `(wx, wy, wz)` to its containing integer `GridCoord3D`.
 * Uses exact cube-coordinate rounding for `hex3d` so CPU and GPU TSL match identically.
 */
export function worldToCellCoord(gridType: GridType3D, wx: number, wy: number, wz: number): GridCoord3D {
  const y = Math.floor(wy);
  if (gridType === 'square3d') {
    return {
      x: Math.floor(wx),
      y,
      z: Math.floor(wz),
    };
  }

  // Exact pointy-top axial coordinates from world (wx, wz)
  const fq = wx - wz * INV_SQRT3;
  const fr = (2 * INV_SQRT3) * wz;
  const fs = -fq - fr;

  let rq = Math.round(fq);
  let rr = Math.round(fr);
  const rs = Math.round(fs);

  const dq = Math.abs(rq - fq);
  const dr = Math.abs(rr - fr);
  const ds = Math.abs(rs - fs);

  if (dq > dr && dq > ds) {
    rq = -rr - rs;
  } else if (dr > ds) {
    rr = -rq - rs;
  }

  return {
    x: rq === 0 ? 0 : rq,
    y: y === 0 ? 0 : y,
    z: rr === 0 ? 0 : rr,
  };
}

/**
 * Returns the world-space center and Y-axis yaw rotation (radians) of a canonical vertical wall face.
 */
export function verticalFaceTransform(
  gridType: GridType3D,
  coord: GridCoord3D,
  channel: 'f0' | 'f1' | 'f2'
): { center: WorldPoint3D; yawRad: number; width: number } {
  if (gridType === 'square3d') {
    if (channel === 'f0') {
      // X- face lies on X = coord.x plane, spanning Z in [z, z+1]
      return {
        center: { x: coord.x, y: coord.y + 0.5, z: coord.z + 0.5 },
        yawRad: Math.PI / 2,
        width: 1.0,
      };
    }
    // f1: Z- face lies on Z = coord.z plane, spanning X in [x, x+1]
    return {
      center: { x: coord.x + 0.5, y: coord.y + 0.5, z: coord.z },
      yawRad: 0,
      width: 1.0,
    };
  }

  // Hex3D: face lies at cell center + HEX_APOTHEM * normal_k
  const cellCenter = cellCenterToWorld('hex3d', coord);
  const idx = channel === 'f0' ? 0 : channel === 'f1' ? 1 : 2;
  const [nx, nz] = HEX_CANONICAL_NORMALS[idx];
  // Box local +Z faces along normal (nx, nz), so local X lies along the wall tangent
  const yawRad = Math.atan2(nx, nz);
  return {
    center: {
      x: cellCenter.x + HEX_APOTHEM * nx,
      y: cellCenter.y,
      z: cellCenter.z + HEX_APOTHEM * nz,
    },
    yawRad,
    width: HEX_RADIUS,
  };
}

/**
 * Returns the world-space center of a horizontal floor face (`Y = coord.y`).
 */
export function floorFaceCenter(gridType: GridType3D, coord: GridCoord3D): WorldPoint3D {
  const c = cellCenterToWorld(gridType, coord);
  return { x: c.x, y: coord.y, z: c.z };
}

/**
 * World-space base position (bottom center at Y = anchor.y) of a token of `size` (1..4).
 * - Sizes 1 & 3 are cell-centered at `anchor`.
 * - Sizes 2 & 4 are vertex-centered at `anchor` (no handedness).
 */
export function tokenAnchorToWorldBase(
  gridType: GridType3D,
  anchor: GridCoord3D,
  size: TokenSize3D
): WorldPoint3D {
  if (gridType === 'square3d') {
    if (size === 1 || size === 3) {
      return { x: anchor.x + 0.5, y: anchor.y, z: anchor.z + 0.5 };
    }
    // Vertex at integer grid corner (anchor.x, anchor.y, anchor.z)
    return { x: anchor.x, y: anchor.y, z: anchor.z };
  }

  // Hex3D:
  // - Sizes 1 & 3: centered on hex cell `(q, y, r)`
  // - Sizes 2 & 4: centered on the shared vertex of `(q, r)`, `(q+1, r)`, `(q, r+1)`
  const c = cellCenterToWorld('hex3d', anchor);
  if (size === 1 || size === 3) {
    return { x: c.x, y: anchor.y, z: c.z };
  }
  const c1 = cellCenterToWorld('hex3d', { x: anchor.x + 1, y: anchor.y, z: anchor.z });
  const c2 = cellCenterToWorld('hex3d', { x: anchor.x, y: anchor.y, z: anchor.z + 1 });
  return {
    x: (c.x + c1.x + c2.x) / 3,
    y: anchor.y,
    z: (c.z + c1.z + c2.z) / 3,
  };
}

/**
 * Returns the horizontal footprint cells occupied by a token at a single Y layer.
 * A token of `size` occupies these cells across `y .. y + size - 1`.
 */
export function getTokenFootprintCellsAtY(
  gridType: GridType3D,
  anchor: GridCoord3D,
  size: TokenSize3D,
  y: number
): GridCoord3D[] {
  const cells: GridCoord3D[] = [];
  if (gridType === 'square3d') {
    if (size === 1) {
      cells.push({ x: anchor.x, y, z: anchor.z });
    } else if (size === 2) {
      for (let dx = -1; dx <= 0; dx++) {
        for (let dz = -1; dz <= 0; dz++) {
          cells.push({ x: anchor.x + dx, y, z: anchor.z + dz });
        }
      }
    } else if (size === 3) {
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          cells.push({ x: anchor.x + dx, y, z: anchor.z + dz });
        }
      }
    } else {
      for (let dx = -2; dx <= 1; dx++) {
        for (let dz = -2; dz <= 1; dz++) {
          cells.push({ x: anchor.x + dx, y, z: anchor.z + dz });
        }
      }
    }
    return cells;
  }

  // Hex3D footprints:
  // - size 1: single hex (q, r)
  // - size 2: triangle of 3 hexes sharing vertex (q, r), (q+1, r), (q, r+1)
  // - size 3: radius-1 hex cluster (center + 6 neighbors = 7 hexes)
  // - size 4: expanded vertex-centered cluster (12 hexes around shared vertex)
  if (size === 1) {
    cells.push({ x: anchor.x, y, z: anchor.z });
  } else if (size === 2) {
    cells.push(
      { x: anchor.x, y, z: anchor.z },
      { x: anchor.x + 1, y, z: anchor.z },
      { x: anchor.x, y, z: anchor.z + 1 }
    );
  } else if (size === 3) {
    for (let dq = -1; dq <= 1; dq++) {
      for (let dr = -1; dr <= 1; dr++) {
        if (Math.abs(dq + dr) <= 1) {
          cells.push({ x: anchor.x + dq, y, z: anchor.z + dr });
        }
      }
    }
  } else {
    const base = tokenAnchorToWorldBase('hex3d', anchor, 4);
    for (let dq = -2; dq <= 2; dq++) {
      for (let dr = -2; dr <= 2; dr++) {
        const candidate: GridCoord3D = { x: anchor.x + dq, y, z: anchor.z + dr };
        const center = cellCenterToWorld('hex3d', candidate);
        const dist = Math.hypot(center.x - base.x, center.z - base.z);
        if (dist <= 1.65) {
          cells.push(candidate);
        }
      }
    }
  }
  return cells;
}

/**
 * Returns ALL 3D cells occupied by a token of `size` (it occupies `size` vertical cells: y..y+size-1).
 */
export function getTokenOccupiedCells3D(
  gridType: GridType3D,
  anchor: GridCoord3D,
  size: TokenSize3D
): GridCoord3D[] {
  const all: GridCoord3D[] = [];
  for (let dy = 0; dy < size; dy++) {
    all.push(...getTokenFootprintCellsAtY(gridType, anchor, size, anchor.y + dy));
  }
  return all;
}

/**
 * Returns the canonical `(coord, channel)` for the shared face between two adjacent cells `a` and `b`.
 * Returns `null` if `a` and `b` are not face-adjacent.
 */
export function getSharedCanonicalFace(
  gridType: GridType3D,
  a: GridCoord3D,
  b: GridCoord3D
): { coord: GridCoord3D; channel: CanonicalFaceChannel } | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;

  if (dx === 0 && dz === 0 && Math.abs(dy) === 1) {
    return {
      coord: dy === 1 ? b : a,
      channel: 'floor',
    };
  }
  if (dy !== 0) {
    return null;
  }

  if (gridType === 'square3d') {
    if (dx === 1 && dz === 0) return { coord: b, channel: 'f0' };
    if (dx === -1 && dz === 0) return { coord: a, channel: 'f0' };
    if (dx === 0 && dz === 1) return { coord: b, channel: 'f1' };
    if (dx === 0 && dz === -1) return { coord: a, channel: 'f1' };
    return null;
  }

  // Hex3D canonical directions:
  // f0: (+1, 0), f1: (0, +1), f2: (-1, +1)
  if (dx === 1 && dz === 0) return { coord: a, channel: 'f0' };
  if (dx === -1 && dz === 0) return { coord: b, channel: 'f0' };
  if (dx === 0 && dz === 1) return { coord: a, channel: 'f1' };
  if (dx === 0 && dz === -1) return { coord: b, channel: 'f1' };
  if (dx === -1 && dz === 1) return { coord: a, channel: 'f2' };
  if (dx === 1 && dz === -1) return { coord: b, channel: 'f2' };
  return null;
}

/**
 * World-space position of a canonical 3D vertex `(x, y, z, v)` at base elevation `y`.
 * - `square3d`: `v = 0` at integer grid corner `(x, y, z)`.
 * - `hex3d`:
 *   - `v = 0` (sublattice A, 30°): cell center `+(0.5, 0, 1/(2√3))`
 *     shared by `(q, r)`, `(q + 1, r)`, `(q, r + 1)`.
 *   - `v = 1` (sublattice B, 90°): cell center `+(0, 0, 1/√3)`
 *     shared by `(q, r)`, `(q, r + 1)`, `(q - 1, r + 1)`.
 */
export function vertex3DToWorld(
  gridType: GridType3D,
  x: number,
  y: number,
  z: number,
  v: number
): WorldPoint3D {
  if (gridType === 'square3d') {
    if (v !== 0) {
      throw new Error(`Invalid square3d vertex index: ${v}`);
    }
    return { x, y, z };
  }
  const c = cellCenterToWorld('hex3d', { x, y, z });
  if (v === 0) {
    return { x: c.x + 0.5, y, z: c.z + 0.5 * INV_SQRT3 };
  }
  if (v === 1) {
    return { x: c.x, y, z: c.z + INV_SQRT3 };
  }
  throw new Error(`Invalid hex3d vertex index: ${v}`);
}

/**
 * World-space base position (bottom center at Y = anchor.y) for a discriminated
 * shared `TokenAnchor3D`:
 * - Sizes 1 & 3 require `kind: 'cell'` and sit at the cell center X/Z.
 * - Sizes 2 & 4 require `kind: 'vertex'` and sit at `vertex3DToWorld(...)`.
 */
export function tokenAnchor3DToWorldBase(
  gridType: GridType3D,
  anchor: TokenAnchor3D,
  size: TokenSize3D
): WorldPoint3D {
  const expectsCell = size === 1 || size === 3;
  if (expectsCell && anchor.kind !== 'cell') {
    throw new Error(`Invalid token anchor (${anchor.kind}) for ${gridType} size ${size}`);
  }
  if (!expectsCell && anchor.kind !== 'vertex') {
    throw new Error(`Invalid token anchor (${anchor.kind}) for ${gridType} size ${size}`);
  }
  if (anchor.kind === 'cell') {
    const c = cellCenterToWorld(gridType, anchor);
    return { x: c.x, y: anchor.y, z: c.z };
  }
  return vertex3DToWorld(gridType, anchor.x, anchor.y, anchor.z, anchor.v);
}

/**
 * Returns the eye world position used for semantic Line-of-Sight from a token
 * identified by a discriminated shared `TokenAnchor3D`.
 */
export function getToken3DEyeWorldPosition(
  gridType: GridType3D,
  anchor: TokenAnchor3D,
  size: TokenSize3D
): WorldPoint3D {
  const base = tokenAnchor3DToWorldBase(gridType, anchor, size);
  const eyeY = base.y + Math.max(0.55, size - 0.35);
  return { x: base.x, y: eyeY, z: base.z };
}

/**
 * Returns the canonical outward unit normal for `face`:
 * - `floor`: `(0, 1, 0)` on both grids
 * - `square3d`: `f0 -> (1, 0, 0)`, `f1 -> (0, 0, 1)`
 * - `hex3d`: `f0/f1/f2 -> HEX_CANONICAL_NORMALS[0/1/2]` on the X-Z plane
 */
export function getFace3DNormal(gridType: GridType3D, face: GridFace3D): WorldPoint3D {
  switch (face.face) {
    case 'floor':
      return { x: 0, y: 1, z: 0 };
    case 'f0':
      return gridType === 'square3d'
        ? { x: 1, y: 0, z: 0 }
        : { x: HEX_CANONICAL_NORMALS[0][0], y: 0, z: HEX_CANONICAL_NORMALS[0][1] };
    case 'f1':
      return gridType === 'square3d'
        ? { x: 0, y: 0, z: 1 }
        : { x: HEX_CANONICAL_NORMALS[1][0], y: 0, z: HEX_CANONICAL_NORMALS[1][1] };
    case 'f2':
      if (gridType === 'square3d') {
        throw new Error('Invalid square3d face channel: f2');
      }
      return { x: HEX_CANONICAL_NORMALS[2][0], y: 0, z: HEX_CANONICAL_NORMALS[2][1] };
    default: {
      const exhaustive: never = face.face;
      throw new Error(`Invalid face channel: ${String(exhaustive)}`);
    }
  }
}

/**
 * Returns the world-space emission center of a face-mounted 3D light, offset
 * `anchor.side * LIGHT_FACE_OFFSET` along the host face's canonical normal.
 */
export function getLight3DWorldPosition(
  gridType: GridType3D,
  anchor: LightAnchor3D
): WorldPoint3D {
  const { face, side } = anchor;
  const normal = getFace3DNormal(gridType, face);
  const center =
    face.face === 'floor'
      ? floorFaceCenter(gridType, face)
      : verticalFaceTransform(gridType, face, face.face).center;
  return {
    x: center.x + side * LIGHT_FACE_OFFSET * normal.x,
    y: center.y + side * LIGHT_FACE_OFFSET * normal.y,
    z: center.z + side * LIGHT_FACE_OFFSET * normal.z,
  };
}

/**
 * Returns the eye world position used for semantic Line-of-Sight from a token.
 */
export function getTokenEyeWorldPosition(
  gridType: GridType3D,
  anchor: GridCoord3D,
  size: TokenSize3D
): WorldPoint3D {
  const base = tokenAnchorToWorldBase(gridType, anchor, size);
  // Eye height is ~65% of a single cell above the token's base (or center of upper cell for tall tokens)
  const eyeY = base.y + Math.max(0.55, size - 0.35);
  return { x: base.x, y: eyeY, z: base.z };
}
