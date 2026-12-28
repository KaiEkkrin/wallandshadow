import { MapType, MapType3D } from './map';

/**
 * Y-up 3D integer cell coordinate.
 * - `square3d`: standard integer cube coordinates `(x, y, z)`.
 * - `hex3d`: pointy-top axial coordinates `(x = q, z = r)` with vertical level `y`.
 * In both grids, `y = 0` is the default ground plane.
 */
export type GridCoord3D = {
  x: number;
  y: number;
  z: number;
};

/**
 * Canonical faces owned by a single 3D cell so every shared wall or floor
 * has a single canonical key (aligned with ADR #442):
 *
 * - `square3d` owns 3 canonical faces per cell `(x, y, z)`:
 *   - `'f0'`: `X-` vertical wall separating `(x - 1, y, z)` and `(x, y, z)`
 *   - `'f1'`: `Z-` vertical wall separating `(x, y, z - 1)` and `(x, y, z)`
 *   - `'floor'`: `Y-` horizontal floor separating `(x, y - 1, z)` and `(x, y, z)`
 *
 * - `hex3d` (pointy-top) owns 4 canonical faces per cell `(q, y, r)`:
 *   - `'f0'`: vertical wall toward `(+1, 0)` neighbor, normal `(1, 0)`
 *   - `'f1'`: vertical wall toward `(0, +1)` neighbor, normal `(0.5, sqrt(3)/2)`
 *   - `'f2'`: vertical wall toward `(-1, +1)` neighbor, normal `(-0.5, sqrt(3)/2)`
 *   - `'floor'`: `Y-` hexagonal horizontal floor separating `(q, y - 1, r)` and `(q, y, r)`
 */
export type SquareFaceChannel3D = 'f0' | 'f1' | 'floor';
export type HexFaceChannel3D = 'f0' | 'f1' | 'f2' | 'floor';
export type FaceChannel3D = SquareFaceChannel3D | HexFaceChannel3D;

export type GridFace3D = GridCoord3D & {
  face: FaceChannel3D;
};

/**
 * Canonical 3D vertex coordinate on the horizontal plane at elevation `y`.
 * - `square3d`: each cell `(x, y, z)` owns 1 canonical vertex `v = 0` at integer
 *   grid corner `(x, y, z)`, shared by cells `(x-1, z-1)`, `(x, z-1)`, `(x-1, z)`, `(x, z)`.
 * - `hex3d`: each cell `(q, y, r)` owns 2 canonical vertices (`v = 0` and `v = 1`):
 *   - `v = 0` (sublattice A, 30°): shared by `(q, r)`, `(q + 1, r)`, `(q, r + 1)`.
 *   - `v = 1` (sublattice B, 90°): shared by `(q, r)`, `(q, r + 1)`, `(q - 1, r + 1)`.
 */
export type GridVertex3D = GridCoord3D & {
  v: number;
};

/** Local face directions on a `square3d` cell. */
export type SquareLocalFaceDir3D = '+x' | '-x' | '+y' | '-y' | '+z' | '-z';

/**
 * Local face directions on a `hex3d` cell:
 * - `0`: neighbor `(+1, 0)`   (canonical `f0` of self)
 * - `1`: neighbor `(0, +1)`   (canonical `f1` of self)
 * - `2`: neighbor `(-1, +1)`  (canonical `f2` of self)
 * - `3`: neighbor `(-1, 0)`   (canonical `f0` of `(-1, 0)`)
 * - `4`: neighbor `(0, -1)`   (canonical `f1` of `(0, -1)`)
 * - `5`: neighbor `(+1, -1)`  (canonical `f2` of `(+1, -1)`)
 * - `'+y'`: ceiling (`floor` of `(q, y + 1, r)`)
 * - `'-y'`: floor (`floor` of `(q, y, r)`)
 */
export type HexLocalFaceDir3D = 0 | 1 | 2 | 3 | 4 | 5 | '+y' | '-y';

export function isValidFaceChannel3D(ty: MapType3D, face: unknown): face is FaceChannel3D {
  if (ty === MapType.Square3D) {
    return face === 'f0' || face === 'f1' || face === 'floor';
  }
  return face === 'f0' || face === 'f1' || face === 'f2' || face === 'floor';
}

export function isValidVertexIndex3D(ty: MapType3D, v: unknown): v is number {
  if (typeof v !== 'number' || !Number.isInteger(v)) {
    return false;
  }
  return ty === MapType.Square3D ? v === 0 : (v === 0 || v === 1);
}

export function coord3DAdd(a: GridCoord3D, b: GridCoord3D): GridCoord3D {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function coord3DSub(a: GridCoord3D, b: GridCoord3D): GridCoord3D {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function coords3DEqual(a: GridCoord3D, b: GridCoord3D | undefined): boolean {
  return b !== undefined && a.x === b.x && a.y === b.y && a.z === b.z;
}

export function coord3DString(c: GridCoord3D): string {
  return `${c.x},${c.y},${c.z}`;
}

export function faces3DEqual(a: GridFace3D, b: GridFace3D | undefined): boolean {
  return b !== undefined && coords3DEqual(a, b) && a.face === b.face;
}

export function face3DString(f: GridFace3D): string {
  return `${f.x},${f.y},${f.z}:${f.face}`;
}

export function vertices3DEqual(a: GridVertex3D, b: GridVertex3D | undefined): boolean {
  return b !== undefined && coords3DEqual(a, b) && a.v === b.v;
}

export function vertex3DString(v: GridVertex3D): string {
  return `${v.x},${v.y},${v.z}:v${v.v}`;
}

/**
 * Canonicalizes a local face direction of a `square3d` cell into its single
 * owning `GridFace3D`.
 */
export function canonicalizeSquareFace3D(cell: GridCoord3D, dir: SquareLocalFaceDir3D): GridFace3D {
  switch (dir) {
    case '-x': return { x: cell.x, y: cell.y, z: cell.z, face: 'f0' };
    case '+x': return { x: cell.x + 1, y: cell.y, z: cell.z, face: 'f0' };
    case '-z': return { x: cell.x, y: cell.y, z: cell.z, face: 'f1' };
    case '+z': return { x: cell.x, y: cell.y, z: cell.z + 1, face: 'f1' };
    case '-y': return { x: cell.x, y: cell.y, z: cell.z, face: 'floor' };
    case '+y': return { x: cell.x, y: cell.y + 1, z: cell.z, face: 'floor' };
  }
}

/**
 * Canonicalizes a local face direction of a `hex3d` cell into its single
 * owning `GridFace3D`.
 */
export function canonicalizeHexFace3D(cell: GridCoord3D, dir: HexLocalFaceDir3D): GridFace3D {
  switch (dir) {
    case 0: return { x: cell.x, y: cell.y, z: cell.z, face: 'f0' };
    case 1: return { x: cell.x, y: cell.y, z: cell.z, face: 'f1' };
    case 2: return { x: cell.x, y: cell.y, z: cell.z, face: 'f2' };
    case 3: return { x: cell.x - 1, y: cell.y, z: cell.z, face: 'f0' };
    case 4: return { x: cell.x, y: cell.y, z: cell.z - 1, face: 'f1' };
    case 5: return { x: cell.x + 1, y: cell.y, z: cell.z - 1, face: 'f2' };
    case '-y': return { x: cell.x, y: cell.y, z: cell.z, face: 'floor' };
    case '+y': return { x: cell.x, y: cell.y + 1, z: cell.z, face: 'floor' };
  }
}

/**
 * Returns the single canonical `GridFace3D` separating two face-adjacent cells,
 * or `undefined` if `a` and `b` are not face-adjacent.
 */
export function getSharedFace3D(ty: MapType3D, a: GridCoord3D, b: GridCoord3D): GridFace3D | undefined {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;

  if (dx === 0 && dz === 0 && Math.abs(dy) === 1) {
    const upper = dy === 1 ? b : a;
    return { x: upper.x, y: upper.y, z: upper.z, face: 'floor' };
  }
  if (dy !== 0) {
    return undefined;
  }

  if (ty === MapType.Square3D) {
    if (dx === 1 && dz === 0) return { x: b.x, y: b.y, z: b.z, face: 'f0' };
    if (dx === -1 && dz === 0) return { x: a.x, y: a.y, z: a.z, face: 'f0' };
    if (dx === 0 && dz === 1) return { x: b.x, y: b.y, z: b.z, face: 'f1' };
    if (dx === 0 && dz === -1) return { x: a.x, y: a.y, z: a.z, face: 'f1' };
    return undefined;
  }

  // Hex3D canonical directions: f0=(+1,0), f1=(0,+1), f2=(-1,+1)
  if (dx === 1 && dz === 0) return { x: a.x, y: a.y, z: a.z, face: 'f0' };
  if (dx === -1 && dz === 0) return { x: b.x, y: b.y, z: b.z, face: 'f0' };
  if (dx === 0 && dz === 1) return { x: a.x, y: a.y, z: a.z, face: 'f1' };
  if (dx === 0 && dz === -1) return { x: b.x, y: b.y, z: b.z, face: 'f1' };
  if (dx === -1 && dz === 1) return { x: a.x, y: a.y, z: a.z, face: 'f2' };
  if (dx === 1 && dz === -1) return { x: b.x, y: b.y, z: b.z, face: 'f2' };
  return undefined;
}

/**
 * Returns the two cells `[negSide, posSide]` separated by a canonical `GridFace3D`.
 * - For `'floor'`: `[(x, y - 1, z), (x, y, z)]` (`+1` side is above the floor).
 * - For `square3d`:
 *   - `'f0'` (`X-`): `[(x - 1, y, z), (x, y, z)]` (`+1` side is `+X`).
 *   - `'f1'` (`Z-`): `[(x, y, z - 1), (x, y, z)]` (`+1` side is `+Z`).
 * - For `hex3d`:
 *   - `'f0'`: `[(q, y, r), (q + 1, y, r)]` (`+1` side is along `f0` outward normal).
 *   - `'f1'`: `[(q, y, r), (q, y, r + 1)]`.
 *   - `'f2'`: `[(q, y, r), (q - 1, y, r + 1)]`.
 */
export function getFaceAdjacentCells3D(ty: MapType3D, face: GridFace3D): [GridCoord3D, GridCoord3D] {
  const self: GridCoord3D = { x: face.x, y: face.y, z: face.z };
  if (face.face === 'floor') {
    return [{ x: face.x, y: face.y - 1, z: face.z }, self];
  }

  if (ty === MapType.Square3D) {
    if (face.face === 'f0') {
      return [{ x: face.x - 1, y: face.y, z: face.z }, self];
    }
    if (face.face === 'f1') {
      return [{ x: face.x, y: face.y, z: face.z - 1 }, self];
    }
    throw new Error(`Invalid square3d face channel: ${face.face}`);
  }

  switch (face.face) {
    case 'f0': return [self, { x: face.x + 1, y: face.y, z: face.z }];
    case 'f1': return [self, { x: face.x, y: face.y, z: face.z + 1 }];
    case 'f2': return [self, { x: face.x - 1, y: face.y, z: face.z + 1 }];
  }
}

/**
 * Returns all canonical faces bounding a single cell (6 for `square3d`, 8 for `hex3d`).
 */
export function getCellFaces3D(ty: MapType3D, cell: GridCoord3D): GridFace3D[] {
  if (ty === MapType.Square3D) {
    return [
      canonicalizeSquareFace3D(cell, '-x'),
      canonicalizeSquareFace3D(cell, '+x'),
      canonicalizeSquareFace3D(cell, '-z'),
      canonicalizeSquareFace3D(cell, '+z'),
      canonicalizeSquareFace3D(cell, '-y'),
      canonicalizeSquareFace3D(cell, '+y'),
    ];
  }
  return [
    canonicalizeHexFace3D(cell, 0),
    canonicalizeHexFace3D(cell, 1),
    canonicalizeHexFace3D(cell, 2),
    canonicalizeHexFace3D(cell, 3),
    canonicalizeHexFace3D(cell, 4),
    canonicalizeHexFace3D(cell, 5),
    canonicalizeHexFace3D(cell, '-y'),
    canonicalizeHexFace3D(cell, '+y'),
  ];
}

/**
 * Canonicalizes a local corner index of a `hex3d` cell (`0..5`, stepping
 * counter-clockwise at 30°, 90°, 150°, 210°, 270°, 330°) into its unique
 * canonical `GridVertex3D` (`v = 0` or `v = 1`).
 */
export function canonicalizeHexVertex3D(cell: GridCoord3D, corner: 0 | 1 | 2 | 3 | 4 | 5): GridVertex3D {
  switch (corner) {
    case 0: return { x: cell.x, y: cell.y, z: cell.z, v: 0 };
    case 1: return { x: cell.x, y: cell.y, z: cell.z, v: 1 };
    case 2: return { x: cell.x - 1, y: cell.y, z: cell.z, v: 0 };
    case 3: return { x: cell.x, y: cell.y, z: cell.z - 1, v: 1 };
    case 4: return { x: cell.x, y: cell.y, z: cell.z - 1, v: 0 };
    case 5: return { x: cell.x + 1, y: cell.y, z: cell.z - 1, v: 1 };
  }
}

/**
 * Canonicalizes a local corner `(dx, dz)` (`0` or `1` along +X / +Z) of a
 * `square3d` cell into its unique canonical `GridVertex3D` (`v = 0`).
 */
export function canonicalizeSquareVertex3D(cell: GridCoord3D, dx: 0 | 1, dz: 0 | 1): GridVertex3D {
  return { x: cell.x + dx, y: cell.y, z: cell.z + dz, v: 0 };
}
