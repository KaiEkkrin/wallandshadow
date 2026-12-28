import { describe, test, expect } from 'vitest';
import { MapType, MapType3D, defaultMapOptions3D } from './map';
import { GridFace3D, coord3DString, face3DString } from './coord3d';
import {
  FeatureDictionary3D,
  IFace3D,
  TokenAnchor3D,
  TokenSize3D,
  isValidTokenAnchorForSize3D,
} from './feature3d';
import {
  getTokenBaseFloorFaces3D,
  getTokenFootprintCellsAtY3D,
  getTokenOccupiedCells3D,
  getTokenInteriorFaces3D,
  hasTokenFloorSupport3D,
  tokenFitsWithoutClipping3D,
  tokenHasFloorSupport3D,
} from './tokenGeometry3d';

describe('3D token footprints and vertical occupancy (sizes 1–4)', () => {
  test('enforces cell anchor for sizes 1 & 3 and vertex anchor for sizes 2 & 4', () => {
    const cell: TokenAnchor3D = { kind: 'cell', x: 0, y: 0, z: 0 };
    const v0: TokenAnchor3D = { kind: 'vertex', x: 0, y: 0, z: 0, v: 0 };
    const v1: TokenAnchor3D = { kind: 'vertex', x: 0, y: 0, z: 0, v: 1 };

    for (const ty of [MapType.Square3D, MapType.Hex3D] as MapType3D[]) {
      expect(isValidTokenAnchorForSize3D(ty, 1, cell)).toBe(true);
      expect(isValidTokenAnchorForSize3D(ty, 3, cell)).toBe(true);
      expect(isValidTokenAnchorForSize3D(ty, 1, v0)).toBe(false);
      expect(isValidTokenAnchorForSize3D(ty, 3, v0)).toBe(false);

      expect(isValidTokenAnchorForSize3D(ty, 2, v0)).toBe(true);
      expect(isValidTokenAnchorForSize3D(ty, 4, v0)).toBe(true);
      expect(isValidTokenAnchorForSize3D(ty, 2, cell)).toBe(false);
      expect(isValidTokenAnchorForSize3D(ty, 4, cell)).toBe(false);
    }

    // Sublattice v=1 is valid only for hex3d, never square3d
    expect(isValidTokenAnchorForSize3D(MapType.Square3D, 2, v1)).toBe(false);
    expect(isValidTokenAnchorForSize3D(MapType.Hex3D, 2, v1)).toBe(true);
    expect(isValidTokenAnchorForSize3D(MapType.Hex3D, 4, v1)).toBe(true);
  });

  test.each<{
    ty: MapType3D;
    size: TokenSize3D;
    anchor: TokenAnchor3D;
    expectedPerLayer: number;
    expectedInteriorFaces: number;
  }>([
    // Square3D: per-layer 1, 4, 9, 16; vertical height = size
    { ty: MapType.Square3D, size: 1, anchor: { kind: 'cell', x: 2, y: 0, z: 3 }, expectedPerLayer: 1, expectedInteriorFaces: 0 },
    { ty: MapType.Square3D, size: 2, anchor: { kind: 'vertex', x: 2, y: 0, z: 3, v: 0 }, expectedPerLayer: 4, expectedInteriorFaces: 4 * 2 + 4 * 1 },
    { ty: MapType.Square3D, size: 3, anchor: { kind: 'cell', x: 2, y: -1, z: 3 }, expectedPerLayer: 9, expectedInteriorFaces: 12 * 3 + 9 * 2 },
    { ty: MapType.Square3D, size: 4, anchor: { kind: 'vertex', x: 2, y: 1, z: 3, v: 0 }, expectedPerLayer: 16, expectedInteriorFaces: 24 * 4 + 16 * 3 },
    // Hex3D: per-layer 1, 3, 7, 12; both v=0 and v=1 vertex sublattices have identical symmetry
    { ty: MapType.Hex3D, size: 1, anchor: { kind: 'cell', x: 1, y: 0, z: -2 }, expectedPerLayer: 1, expectedInteriorFaces: 0 },
    { ty: MapType.Hex3D, size: 2, anchor: { kind: 'vertex', x: 1, y: 0, z: -2, v: 0 }, expectedPerLayer: 3, expectedInteriorFaces: 3 * 2 + 3 * 1 },
    { ty: MapType.Hex3D, size: 2, anchor: { kind: 'vertex', x: 1, y: 0, z: -2, v: 1 }, expectedPerLayer: 3, expectedInteriorFaces: 3 * 2 + 3 * 1 },
    { ty: MapType.Hex3D, size: 3, anchor: { kind: 'cell', x: 1, y: 2, z: -2 }, expectedPerLayer: 7, expectedInteriorFaces: 12 * 3 + 7 * 2 },
    { ty: MapType.Hex3D, size: 4, anchor: { kind: 'vertex', x: 1, y: -2, z: -2, v: 0 }, expectedPerLayer: 12, expectedInteriorFaces: 24 * 4 + 12 * 3 },
    { ty: MapType.Hex3D, size: 4, anchor: { kind: 'vertex', x: 1, y: -2, z: -2, v: 1 }, expectedPerLayer: 12, expectedInteriorFaces: 24 * 4 + 12 * 3 },
  ])('$ty size $size ($anchor.kind) occupies exact cells and interior faces', ({
    ty, size, anchor, expectedPerLayer, expectedInteriorFaces,
  }) => {
    const layer = getTokenFootprintCellsAtY3D(ty, anchor, size, anchor.y);
    expect(layer).toHaveLength(expectedPerLayer);
    expect(new Set(layer.map(coord3DString)).size).toBe(expectedPerLayer);

    const occupied = getTokenOccupiedCells3D(ty, anchor, size);
    expect(occupied).toHaveLength(expectedPerLayer * size);
    expect(new Set(occupied.map(coord3DString)).size).toBe(expectedPerLayer * size);

    // Spans y through y + size - 1
    const ys = new Set(occupied.map(c => c.y));
    expect(ys.size).toBe(size);
    for (let dy = 0; dy < size; dy++) {
      expect(ys.has(anchor.y + dy)).toBe(true);
    }

    const interior = getTokenInteriorFaces3D(ty, anchor, size);
    expect(interior).toHaveLength(expectedInteriorFaces);
    expect(new Set(interior.map(face3DString)).size).toBe(expectedInteriorFaces);

    // Exterior base floor (y = anchor.y) and top ceiling (y = anchor.y + size) must NOT be interior
    const interiorKeys = new Set(interior.map(face3DString));
    for (const baseCell of layer) {
      expect(interiorKeys.has(face3DString({ ...baseCell, face: 'floor' }))).toBe(false);
      expect(interiorKeys.has(face3DString({ x: baseCell.x, y: anchor.y + size, z: baseCell.z, face: 'floor' }))).toBe(false);
    }
  });

  test('collision helper rejects interior vertical walls and interior floors, accepts exterior bounds', () => {
    const anchor: TokenAnchor3D = { kind: 'vertex', x: 0, y: 0, z: 0, v: 0 };
    const solid = new Set<string>();
    const isSolid = (f: GridFace3D) => solid.has(face3DString(f));

    // Empty air: fits cleanly
    expect(tokenFitsWithoutClipping3D(MapType.Square3D, anchor, 2, isSolid)).toBe(true);
    expect(tokenHasFloorSupport3D(MapType.Square3D, anchor, 2, isSolid)).toBe(false);

    // Base floor at y=0 and ceiling at y=2 are exterior — token fits AND has floor support
    solid.add(face3DString({ x: 0, y: 0, z: 0, face: 'floor' }));
    solid.add(face3DString({ x: 0, y: 2, z: 0, face: 'floor' }));
    expect(tokenFitsWithoutClipping3D(MapType.Square3D, anchor, 2, isSolid)).toBe(true);
    expect(tokenHasFloorSupport3D(MapType.Square3D, anchor, 2, isSolid)).toBe(true);

    // Interior horizontal floor at y=1 clips the size-2 token
    solid.add(face3DString({ x: 0, y: 1, z: 0, face: 'floor' }));
    expect(tokenFitsWithoutClipping3D(MapType.Square3D, anchor, 2, isSolid)).toBe(false);
    solid.delete(face3DString({ x: 0, y: 1, z: 0, face: 'floor' }));

    // Interior vertical wall on the upper layer (y=1) clips the size-2 token
    solid.add(face3DString({ x: 0, y: 1, z: 0, face: 'f0' }));
    expect(tokenFitsWithoutClipping3D(MapType.Square3D, anchor, 2, isSolid)).toBe(false);
  });

  test('getTokenInteriorFaces3D validates anchor even for size 1', () => {
    expect(() =>
      getTokenInteriorFaces3D(MapType.Square3D, { kind: 'vertex', x: 0, y: 0, z: 0, v: 0 }, 1),
    ).toThrow(/Invalid token anchor/);
  });

  test.each<{
    ty: MapType3D;
    size: TokenSize3D;
    anchor: TokenAnchor3D;
    expectedCount: number;
  }>([
    { ty: MapType.Square3D, size: 1, anchor: { kind: 'cell', x: 2, y: 0, z: 3 }, expectedCount: 1 },
    { ty: MapType.Square3D, size: 2, anchor: { kind: 'vertex', x: 2, y: 1, z: 3, v: 0 }, expectedCount: 4 },
    { ty: MapType.Square3D, size: 3, anchor: { kind: 'cell', x: 2, y: -1, z: 3 }, expectedCount: 9 },
    { ty: MapType.Square3D, size: 4, anchor: { kind: 'vertex', x: 2, y: 2, z: 3, v: 0 }, expectedCount: 16 },
    { ty: MapType.Hex3D, size: 1, anchor: { kind: 'cell', x: 1, y: 0, z: -2 }, expectedCount: 1 },
    { ty: MapType.Hex3D, size: 2, anchor: { kind: 'vertex', x: 1, y: 1, z: -2, v: 0 }, expectedCount: 3 },
    { ty: MapType.Hex3D, size: 2, anchor: { kind: 'vertex', x: 1, y: 1, z: -2, v: 1 }, expectedCount: 3 },
    { ty: MapType.Hex3D, size: 3, anchor: { kind: 'cell', x: 1, y: 2, z: -2 }, expectedCount: 7 },
    { ty: MapType.Hex3D, size: 4, anchor: { kind: 'vertex', x: 1, y: -2, z: -2, v: 0 }, expectedCount: 12 },
    { ty: MapType.Hex3D, size: 4, anchor: { kind: 'vertex', x: 1, y: -2, z: -2, v: 1 }, expectedCount: 12 },
  ])('getTokenBaseFloorFaces3D returns $expectedCount floor faces at anchor.y for $ty size $size', ({
    ty, size, anchor, expectedCount,
  }) => {
    const floorFaces = getTokenBaseFloorFaces3D(ty, anchor, size);
    const baseCells = getTokenFootprintCellsAtY3D(ty, anchor, size, anchor.y);

    expect(floorFaces).toHaveLength(expectedCount);
    expect(new Set(floorFaces.map(face3DString)).size).toBe(expectedCount);
    expect(floorFaces).toEqual(baseCells.map(c => ({ x: c.x, y: anchor.y, z: c.z, face: 'floor' })));
    for (const f of floorFaces) {
      expect(f.y).toBe(anchor.y);
      expect(f.face).toBe('floor');
    }
  });

  test('hasTokenFloorSupport3D checks any-cell floor support against faces and options3d', () => {
    const faces = new FeatureDictionary3D<GridFace3D, IFace3D>(face3DString);
    const anchorY0: TokenAnchor3D = { kind: 'vertex', x: 0, y: 0, z: 0, v: 0 };
    const anchorY1: TokenAnchor3D = { kind: 'vertex', x: 0, y: 1, z: 0, v: 0 };

    // defaultFloor=true supports y=0 even with no explicit faces, but not y=1
    expect(hasTokenFloorSupport3D(MapType.Square3D, faces, defaultMapOptions3D, anchorY0, 2)).toBe(true);
    expect(hasTokenFloorSupport3D(MapType.Square3D, faces, defaultMapOptions3D, anchorY1, 2)).toBe(false);

    // defaultFloor=false leaves y=0 unsupported until at least one base floor is solid
    expect(hasTokenFloorSupport3D(MapType.Square3D, faces, { defaultFloor: false }, anchorY0, 2)).toBe(false);
    faces.add({ position: { x: -1, y: 0, z: -1, face: 'floor' }, colour: 1, kind: 'solid' });
    expect(hasTokenFloorSupport3D(MapType.Square3D, faces, { defaultFloor: false }, anchorY0, 2)).toBe(true);

    // Invalid anchor returns false instead of throwing
    expect(hasTokenFloorSupport3D(
      MapType.Square3D,
      faces,
      defaultMapOptions3D,
      { kind: 'cell', x: 0, y: 0, z: 0 },
      2,
    )).toBe(false);

    // All base cells marked 'absent' on defaultFloor=true removes support
    const holeFaces = new FeatureDictionary3D<GridFace3D, IFace3D>(face3DString);
    const base = getTokenBaseFloorFaces3D(MapType.Square3D, anchorY0, 2);
    for (const f of base.slice(0, -1)) {
      holeFaces.add({ position: f, colour: 0, kind: 'absent' });
    }
    expect(hasTokenFloorSupport3D(MapType.Square3D, holeFaces, defaultMapOptions3D, anchorY0, 2)).toBe(true);
    holeFaces.add({ position: base[base.length - 1], colour: 0, kind: 'absent' });
    expect(hasTokenFloorSupport3D(MapType.Square3D, holeFaces, defaultMapOptions3D, anchorY0, 2)).toBe(false);
  });
});
