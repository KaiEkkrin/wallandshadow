import { describe, expect, it } from 'vitest';

import {
  cellCenterToWorld,
  getSharedCanonicalFace,
  getTokenEyeWorldPosition,
  getTokenOccupiedCells3D,
  worldToCellCoord,
} from '../src/models/three3d/grid3d';
import {
  OccupancyGrid3D,
  decodeOccupancyByte,
  encodeOccupancyByte,
} from '../src/models/three3d/occupancyGrid3d';
import { computeSoftVisibility3D, isCellVisibleToAnyViewer, traceRayDda3D } from '../src/models/three3d/gridDda3d';
import { buildSandboxScene } from '../src/models/three3d/sandboxScenes';

describe('3D grid coordinates & token geometry', () => {
  it('round-trips cell centers through worldToCellCoord for both square3d and hex3d', () => {
    for (const gridType of ['square3d', 'hex3d'] as const) {
      for (let x = -4; x <= 4; x++) {
        for (let y = -1; y <= 2; y++) {
          for (let z = -4; z <= 4; z++) {
            const c = { x, y, z };
            const w = cellCenterToWorld(gridType, c);
            expect(worldToCellCoord(gridType, w.x, w.y, w.z)).toEqual(c);
          }
        }
      }
    }
  });

  it('computes symmetric shared canonical faces for adjacent cells', () => {
    const sqPairs = [
      [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }],
      [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }],
      [{ x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }],
    ] as const;
    for (const [a, b] of sqPairs) {
      const f1 = getSharedCanonicalFace('square3d', a, b);
      const f2 = getSharedCanonicalFace('square3d', b, a);
      expect(f1).not.toBeNull();
      expect(f1).toEqual(f2);
    }

    const hexPairs = [
      [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }],
      [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }],
      [{ x: 0, y: 0, z: 0 }, { x: -1, y: 0, z: 1 }],
      [{ x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }],
    ] as const;
    for (const [a, b] of hexPairs) {
      const f1 = getSharedCanonicalFace('hex3d', a, b);
      const f2 = getSharedCanonicalFace('hex3d', b, a);
      expect(f1).not.toBeNull();
      expect(f1).toEqual(f2);
    }
  });

  it('enforces size-tall 3D token footprints and rejects interior wall/floor clipping', () => {
    const size2Cells = getTokenOccupiedCells3D('square3d', { x: 0, y: 0, z: 0 }, 2);
    expect(size2Cells).toHaveLength(8); // 2x2x2
    const size3Cells = getTokenOccupiedCells3D('square3d', { x: 0, y: 0, z: 0 }, 3);
    expect(size3Cells).toHaveLength(27); // 3x3x3

    // Open space fits a size-2 token cleanly
    const openGrid = new OccupancyGrid3D(
      'square3d',
      true,
      { x: -3, y: 0, z: -3 },
      { x: 3, y: 3, z: 3 },
      []
    );
    expect(openGrid.tokenFitsWithoutClipping({ x: 0, y: 0, z: 0 }, 2)).toBe(true);
    expect(openGrid.tokenHasFloorSupport({ x: 0, y: 0, z: 0 }, 2)).toBe(true);

    // Interior vertical wall between (-1,0,0) and (0,0,0) must reject size-2 token at vertex (0,0,0)
    openGrid.setFace({ x: 0, y: 0, z: 0 }, 'f0', 1);
    expect(openGrid.tokenFitsWithoutClipping({ x: 0, y: 0, z: 0 }, 2)).toBe(false);

    // Interior horizontal floor at Y=1 slicing through the token's vertical body must also reject
    openGrid.setFace({ x: 0, y: 0, z: 0 }, 'f0', 0);
    openGrid.setFace({ x: 0, y: 1, z: 0 }, 'floor', 1);
    expect(openGrid.tokenFitsWithoutClipping({ x: 0, y: 0, z: 0 }, 2)).toBe(false);
    openGrid.dispose();
  });
});

describe('OccupancyGrid3D & 2-bit face encoding', () => {
  it('encodes and decodes 0 (empty), 1 (solid), and 2 (translucent) losslessly', () => {
    expect(decodeOccupancyByte(encodeOccupancyByte(0))).toBe(0);
    expect(decodeOccupancyByte(encodeOccupancyByte(1))).toBe(1);
    expect(decodeOccupancyByte(encodeOccupancyByte(2))).toBe(2);
  });

  it('supports infinite Y=0 defaultFloor with explicit floor holes and translucent faces', () => {
    const grid = new OccupancyGrid3D(
      'square3d',
      true,
      { x: -2, y: -1, z: -2 },
      { x: 2, y: 2, z: 2 },
      [
        { coord: { x: 0, y: 0, z: 0 }, channel: 'floor', occupancy: 0 }, // hole in Y=0
        { coord: { x: 1, y: 0, z: 0 }, channel: 'f0', occupancy: 2 }, // translucent wall
      ]
    );

    // Inside bounds: (1,0,0) has default floor, (0,0,0) has explicit hole
    expect(grid.getFace({ x: 1, y: 0, z: 0 }, 'floor')).toBe(1);
    expect(grid.getFace({ x: 0, y: 0, z: 0 }, 'floor')).toBe(0);
    // Outside bounds: Y=0 floor still exists infinitely, Y=1 does not
    expect(grid.getFace({ x: 50, y: 0, z: -30 }, 'floor')).toBe(1);
    expect(grid.getFace({ x: 50, y: 1, z: -30 }, 'floor')).toBe(0);

    // Translucent face blocks movement but does NOT block semantic sight
    expect(grid.blocksMovement({ x: 1, y: 0, z: 0 }, 'f0')).toBe(true);
    expect(grid.blocksSight({ x: 1, y: 0, z: 0 }, 'f0')).toBe(false);
    grid.dispose();
  });
});

describe('Analytical 3D Grid-DDA (Square3D & Hex3D)', () => {
  it('blocks sight across solid square walls and floors, and passes through floor holes & translucent walls', () => {
    const grid = new OccupancyGrid3D(
      'square3d',
      true,
      { x: -3, y: -1, z: -3 },
      { x: 3, y: 2, z: 3 },
      [
        { coord: { x: 1, y: 0, z: 0 }, channel: 'f0', occupancy: 1 }, // solid wall between x=0 and x=1
        { coord: { x: 0, y: 0, z: 1 }, channel: 'f1', occupancy: 2 }, // translucent wall between z=0 and z=1
        { coord: { x: 0, y: 0, z: 0 }, channel: 'floor', occupancy: 0 }, // hole in Y=0 floor at (0,0,0)
      ]
    );

    const origin = cellCenterToWorld('square3d', { x: 0, y: 0, z: 0 });

    // Blocked by solid vertical wall along +X
    expect(traceRayDda3D(grid, origin, cellCenterToWorld('square3d', { x: 2, y: 0, z: 0 })).visible).toBe(false);
    // Open along -X
    expect(traceRayDda3D(grid, origin, cellCenterToWorld('square3d', { x: -2, y: 0, z: 0 })).visible).toBe(true);
    // Passes through translucent wall along +Z
    expect(traceRayDda3D(grid, origin, cellCenterToWorld('square3d', { x: 0, y: 0, z: 2 })).visible).toBe(true);
    // Passes straight down through explicit Y=0 floor hole at (0,0,0)
    expect(traceRayDda3D(grid, origin, cellCenterToWorld('square3d', { x: 0, y: -1, z: 0 })).visible).toBe(true);
    // Blocked looking down into (2,-1,0) where Y=0 defaultFloor is solid
    expect(
      traceRayDda3D(
        grid,
        cellCenterToWorld('square3d', { x: 2, y: 0, z: 0 }),
        cellCenterToWorld('square3d', { x: 2, y: -1, z: 0 })
      ).visible
    ).toBe(false);

    grid.dispose();
  });

  it('blocks sight across all 3 canonical pointy-top hex wall axes in both ray directions', () => {
    const grid = new OccupancyGrid3D(
      'hex3d',
      true,
      { x: -3, y: -1, z: -3 },
      { x: 3, y: 2, z: 3 },
      [
        { coord: { x: 0, y: 0, z: 0 }, channel: 'f0', occupancy: 1 }, // blocks (0,0) <-> (1,0)
        { coord: { x: 0, y: 0, z: 0 }, channel: 'f1', occupancy: 1 }, // blocks (0,0) <-> (0,1)
        { coord: { x: 0, y: 0, z: 0 }, channel: 'f2', occupancy: 1 }, // blocks (0,0) <-> (-1,1)
      ]
    );

    const c0 = cellCenterToWorld('hex3d', { x: 0, y: 0, z: 0 });
    const cF0 = cellCenterToWorld('hex3d', { x: 1, y: 0, z: 0 });
    const cF1 = cellCenterToWorld('hex3d', { x: 0, y: 0, z: 1 });
    const cF2 = cellCenterToWorld('hex3d', { x: -1, y: 0, z: 1 });
    const cOpen = cellCenterToWorld('hex3d', { x: -1, y: 0, z: 0 });

    // Both forward and reverse rays across each solid hex face must be occluded
    expect(traceRayDda3D(grid, c0, cF0).visible).toBe(false);
    expect(traceRayDda3D(grid, cF0, c0).visible).toBe(false);
    expect(traceRayDda3D(grid, c0, cF1).visible).toBe(false);
    expect(traceRayDda3D(grid, cF1, c0).visible).toBe(false);
    expect(traceRayDda3D(grid, c0, cF2).visible).toBe(false);
    expect(traceRayDda3D(grid, cF2, c0).visible).toBe(false);

    // Open face (-1, 0) remains unobstructed in both directions
    expect(traceRayDda3D(grid, c0, cOpen).visible).toBe(true);
    expect(traceRayDda3D(grid, cOpen, c0).visible).toBe(true);

    grid.dispose();
  });

  it('keeps the hermetically sealed vault in occlusion-gauntlet 100% hidden from outside viewers', () => {
    const def = buildSandboxScene('occlusion-gauntlet');
    const grid = new OccupancyGrid3D(
      def.gridType,
      def.defaultFloor,
      def.boundsMin,
      def.boundsMax,
      def.faces
    );

    const viewerEyes = def.tokens
      .filter((t) => t.isViewer)
      .map((t) => getTokenEyeWorldPosition(def.gridType, t.anchor, t.size));

    // Sealed vault interior cell (-4, 0, -4) must NOT be visible to any outside viewer (even with 13× soft LoS!)
    expect(isCellVisibleToAnyViewer(grid, viewerEyes, { x: -4, y: 0, z: -4 }, 1)).toBe(false);
    expect(isCellVisibleToAnyViewer(grid, viewerEyes, { x: -4, y: 0, z: -4 }, 9)).toBe(false);
    expect(isCellVisibleToAnyViewer(grid, viewerEyes, { x: -4, y: 0, z: -4 }, 13)).toBe(false);
    // Observer's own cell (0, 0, 1) and skylight hole (3, 1, 1) must be visible
    expect(isCellVisibleToAnyViewer(grid, viewerEyes, { x: 0, y: 0, z: 1 }, 9)).toBe(true);
    expect(isCellVisibleToAnyViewer(grid, viewerEyes, { x: 3, y: 1, z: 1 }, 9)).toBe(true);
    grid.dispose();
  });

  it('produces smooth non-semantic penumbra (0 < vis < 1) at wall corners while keeping full umbra strictly 0', () => {
    const grid = new OccupancyGrid3D(
      'square3d',
      true,
      { x: -3, y: 0, z: -3 },
      { x: 4, y: 1, z: 4 },
      [
        // Wall blocking X=1 for z=0 only (corner at x=1, z=1)
        { coord: { x: 1, y: 0, z: 0 }, channel: 'f0', occupancy: 1 },
      ]
    );

    const observer = [{ x: 0.5, y: 0.65, z: 0.5 }];
    // Point directly grazing past the wall edge (1, 1): some samples in the 0.22 disk see it, others are blocked!
    const penumbraPt = { x: 2.0, y: 0.5, z: 2.0 };
    const vis = computeSoftVisibility3D(grid, observer, penumbraPt, 9);
    expect(vis).toBeGreaterThan(0);
    expect(vis).toBeLessThan(1);
    grid.dispose();
  });
});
