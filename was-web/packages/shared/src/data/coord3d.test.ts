import { describe, test, expect } from 'vitest';
import {
  MapType,
  is3DMapType,
  isValidMapType,
  defaultMapOptions3D,
  validateMapOptions3D,
  validateMapOptions3DPatch,
  normalizeMapOptions3D,
} from './map';
import {
  GridCoord3D,
  SquareLocalFaceDir3D,
  HexLocalFaceDir3D,
  canonicalizeSquareFace3D,
  canonicalizeHexFace3D,
  canonicalizeSquareVertex3D,
  canonicalizeHexVertex3D,
  getSharedFace3D,
  getFaceAdjacentCells3D,
  getCellFaces3D,
  isValidFaceChannel3D,
  isValidVertexIndex3D,
  faces3DEqual,
  vertices3DEqual,
  face3DString,
  coord3DAdd,
  coord3DSub,
  coords3DEqual,
} from './coord3d';

describe('MapType and 3D map options', () => {
  test('is3DMapType and isValidMapType classify all map types accurately', () => {
    expect(is3DMapType(MapType.Square3D)).toBe(true);
    expect(is3DMapType(MapType.Hex3D)).toBe(true);
    expect(is3DMapType(MapType.Square)).toBe(false);
    expect(is3DMapType(MapType.Hex)).toBe(false);
    expect(is3DMapType('invalid')).toBe(false);

    expect(isValidMapType(MapType.Square)).toBe(true);
    expect(isValidMapType(MapType.Hex)).toBe(true);
    expect(isValidMapType(MapType.Square3D)).toBe(true);
    expect(isValidMapType(MapType.Hex3D)).toBe(true);
    expect(isValidMapType('cube')).toBe(false);
    expect(isValidMapType(123)).toBe(false);
  });

  test('validateMapOptions3D validates, defaults, and strips unknown fields', () => {
    expect(validateMapOptions3D({})).toEqual({ defaultFloor: true });
    expect(validateMapOptions3D({ defaultFloor: false, extra: 'ignored' })).toEqual({ defaultFloor: false });
    expect(validateMapOptions3D({ defaultFloor: 'yes' })).toBeNull();
    expect(validateMapOptions3D(null)).toBeNull();
    expect(validateMapOptions3D([])).toBeNull();
  });

  test('validateMapOptions3DPatch validates partial patches', () => {
    expect(validateMapOptions3DPatch({})).toEqual({});
    expect(validateMapOptions3DPatch({ defaultFloor: false })).toEqual({ defaultFloor: false });
    expect(validateMapOptions3DPatch({ defaultFloor: 1 })).toBeNull();
    expect(validateMapOptions3DPatch('bad')).toBeNull();
  });

  test('normalizeMapOptions3D falls back to defaults for null/undefined', () => {
    expect(normalizeMapOptions3D(null)).toEqual(defaultMapOptions3D);
    expect(normalizeMapOptions3D(undefined)).toEqual(defaultMapOptions3D);
    expect(normalizeMapOptions3D({ defaultFloor: false })).toEqual({ defaultFloor: false });
  });
});

describe('3D coordinate math and face canonicalization', () => {
  test('coord3DAdd and coord3DSub round-trip', () => {
    const a: GridCoord3D = { x: 2, y: -1, z: 5 };
    const b: GridCoord3D = { x: -3, y: 4, z: 2 };
    expect(coords3DEqual(coord3DSub(coord3DAdd(a, b), b), a)).toBe(true);
  });

  test('face channel and vertex index validation differ cleanly between square3d and hex3d', () => {
    expect(isValidFaceChannel3D(MapType.Square3D, 'f0')).toBe(true);
    expect(isValidFaceChannel3D(MapType.Square3D, 'f1')).toBe(true);
    expect(isValidFaceChannel3D(MapType.Square3D, 'f2')).toBe(false);
    expect(isValidFaceChannel3D(MapType.Square3D, 'floor')).toBe(true);

    expect(isValidFaceChannel3D(MapType.Hex3D, 'f0')).toBe(true);
    expect(isValidFaceChannel3D(MapType.Hex3D, 'f1')).toBe(true);
    expect(isValidFaceChannel3D(MapType.Hex3D, 'f2')).toBe(true);
    expect(isValidFaceChannel3D(MapType.Hex3D, 'floor')).toBe(true);

    expect(isValidVertexIndex3D(MapType.Square3D, 0)).toBe(true);
    expect(isValidVertexIndex3D(MapType.Square3D, 1)).toBe(false);
    expect(isValidVertexIndex3D(MapType.Hex3D, 0)).toBe(true);
    expect(isValidVertexIndex3D(MapType.Hex3D, 1)).toBe(true);
    expect(isValidVertexIndex3D(MapType.Hex3D, 2)).toBe(false);
    expect(isValidVertexIndex3D(MapType.Hex3D, 0.5)).toBe(false);
  });

  test('square3d face canonicalization maps opposing neighbor faces to the same canonical face', () => {
    const c: GridCoord3D = { x: 3, y: 1, z: -2 };
    const pairs: [SquareLocalFaceDir3D, GridCoord3D, SquareLocalFaceDir3D][] = [
      ['+x', { x: 4, y: 1, z: -2 }, '-x'],
      ['-x', { x: 2, y: 1, z: -2 }, '+x'],
      ['+z', { x: 3, y: 1, z: -1 }, '-z'],
      ['-z', { x: 3, y: 1, z: -3 }, '+z'],
      ['+y', { x: 3, y: 2, z: -2 }, '-y'],
      ['-y', { x: 3, y: 0, z: -2 }, '+y'],
    ];

    for (const [dirA, neighbor, dirB] of pairs) {
      const fA = canonicalizeSquareFace3D(c, dirA);
      const fB = canonicalizeSquareFace3D(neighbor, dirB);
      expect(faces3DEqual(fA, fB)).toBe(true);

      const sharedAB = getSharedFace3D(MapType.Square3D, c, neighbor);
      const sharedBA = getSharedFace3D(MapType.Square3D, neighbor, c);
      expect(sharedAB).toEqual(fA);
      expect(sharedBA).toEqual(fA);

      const [neg, pos] = getFaceAdjacentCells3D(MapType.Square3D, fA);
      expect(getSharedFace3D(MapType.Square3D, neg, pos)).toEqual(fA);
    }

    // Non-adjacent diagonal returns undefined
    expect(getSharedFace3D(MapType.Square3D, c, { x: 4, y: 1, z: -1 })).toBeUndefined();
    expect(getSharedFace3D(MapType.Square3D, c, { x: 4, y: 2, z: -2 })).toBeUndefined();

    // Cell has 6 distinct canonical faces
    const allFaces = getCellFaces3D(MapType.Square3D, c);
    expect(allFaces).toHaveLength(6);
    expect(new Set(allFaces.map(face3DString)).size).toBe(6);
  });

  test('hex3d face canonicalization maps all 8 opposing neighbor faces to the same canonical face', () => {
    const c: GridCoord3D = { x: -1, y: 2, z: 4 };
    const pairs: [HexLocalFaceDir3D, GridCoord3D, HexLocalFaceDir3D][] = [
      [0, { x: 0, y: 2, z: 4 }, 3],
      [1, { x: -1, y: 2, z: 5 }, 4],
      [2, { x: -2, y: 2, z: 5 }, 5],
      [3, { x: -2, y: 2, z: 4 }, 0],
      [4, { x: -1, y: 2, z: 3 }, 1],
      [5, { x: 0, y: 2, z: 3 }, 2],
      ['+y', { x: -1, y: 3, z: 4 }, '-y'],
      ['-y', { x: -1, y: 1, z: 4 }, '+y'],
    ];

    for (const [dirA, neighbor, dirB] of pairs) {
      const fA = canonicalizeHexFace3D(c, dirA);
      const fB = canonicalizeHexFace3D(neighbor, dirB);
      expect(faces3DEqual(fA, fB)).toBe(true);

      const sharedAB = getSharedFace3D(MapType.Hex3D, c, neighbor);
      const sharedBA = getSharedFace3D(MapType.Hex3D, neighbor, c);
      expect(sharedAB).toEqual(fA);
      expect(sharedBA).toEqual(fA);

      const [neg, pos] = getFaceAdjacentCells3D(MapType.Hex3D, fA);
      expect(getSharedFace3D(MapType.Hex3D, neg, pos)).toEqual(fA);
    }

    // Non-adjacent hex returns undefined (e.g. (+1, +1) in axial coords is distance 2)
    expect(getSharedFace3D(MapType.Hex3D, c, { x: 0, y: 2, z: 5 })).toBeUndefined();

    // Hex cell has 8 distinct canonical faces
    const allFaces = getCellFaces3D(MapType.Hex3D, c);
    expect(allFaces).toHaveLength(8);
    expect(new Set(allFaces.map(face3DString)).size).toBe(8);
  });

  test('square3d and hex3d vertex canonicalization identifies shared corners uniquely', () => {
    // Square3D: corner (x=1, y=0, z=1) is shared by 4 cells
    const sqV = canonicalizeSquareVertex3D({ x: 0, y: 0, z: 0 }, 1, 1);
    expect(vertices3DEqual(sqV, canonicalizeSquareVertex3D({ x: 1, y: 0, z: 0 }, 0, 1))).toBe(true);
    expect(vertices3DEqual(sqV, canonicalizeSquareVertex3D({ x: 0, y: 0, z: 1 }, 1, 0))).toBe(true);
    expect(vertices3DEqual(sqV, canonicalizeSquareVertex3D({ x: 1, y: 0, z: 1 }, 0, 0))).toBe(true);

    // Hex3D sublattice v=0: shared by (0,0), (1,0), (0,1)
    const hexV0 = canonicalizeHexVertex3D({ x: 0, y: 0, z: 0 }, 0);
    expect(hexV0).toEqual({ x: 0, y: 0, z: 0, v: 0 });
    expect(vertices3DEqual(hexV0, canonicalizeHexVertex3D({ x: 1, y: 0, z: 0 }, 2))).toBe(true);
    expect(vertices3DEqual(hexV0, canonicalizeHexVertex3D({ x: 0, y: 0, z: 1 }, 4))).toBe(true);

    // Hex3D sublattice v=1: shared by (0,0), (0,1), (-1,1)
    const hexV1 = canonicalizeHexVertex3D({ x: 0, y: 0, z: 0 }, 1);
    expect(hexV1).toEqual({ x: 0, y: 0, z: 0, v: 1 });
    expect(vertices3DEqual(hexV1, canonicalizeHexVertex3D({ x: 0, y: 0, z: 1 }, 3))).toBe(true);
    expect(vertices3DEqual(hexV1, canonicalizeHexVertex3D({ x: -1, y: 0, z: 1 }, 5))).toBe(true);
  });
});
