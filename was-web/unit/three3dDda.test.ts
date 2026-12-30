import { describe, expect, it } from 'vitest';

import {
  MapType,
  getTokenFootprintCellsAtY3D,
} from '@wallandshadow/shared';
import {
  INV_SQRT3,
  cellCenterToWorld,
  getSharedCanonicalFace,
  getToken3DEyeWorldPosition,
  getTokenEyeWorldPosition,
  getTokenOccupiedCells3D,
  tokenAnchor3DToWorldBase,
  vertex3DToWorld,
  worldToCellCoord,
} from '../src/models/three3d/grid3d';
import {
  OccupancyGrid3D,
  decodeOccupancyByte,
  encodeOccupancyByte,
} from '../src/models/three3d/occupancyGrid3d';
import {
  DDA_ORIGIN_BIAS_X,
  DDA_ORIGIN_BIAS_Y,
  DDA_ORIGIN_BIAS_Z,
  ENABLE_UPPER_LEDGE_FLOOR_VISIBILITY,
  MAX_DDA_STEPS,
  MAX_LOS_SIGHT_DIST,
  MAX_SOFT_SAMPLES,
  SOFT_LOS_OFFSETS,
  computeSoftVisibility3D,
  isCellVisibleToAnyViewer,
  isFloorSurfaceVisibleToAnyViewer,
  isPointVisibleToAnyViewer,
  traceRayDda3D,
} from '../src/models/three3d/gridDda3d';
import {
  OCT_ATLAS_COLS,
  OCT_ATLAS_ROWS,
  OCT_MAX_DIST,
  OCT_TILE_SIZE,
  octDecodeDir,
  octEncodeDir,
  octUvToAtlasUv,
  packOctHitDist,
  unpackOctHitDist,
} from '../src/models/three3d/octahedral3d';
import { buildSandboxScene } from '../src/models/three3d/sandboxScenes';

describe('3D grid coordinates & token geometry', () => {
  it('round-trips cell centers through worldToCellCoord for both square3d and hex3d without -0 artifacts', () => {
    for (const gridType of ['square3d', 'hex3d'] as const) {
      for (let x = -4; x <= 4; x++) {
        for (let y = -1; y <= 2; y++) {
          for (let z = -4; z <= 4; z++) {
            const c = { x, y, z };
            const w = cellCenterToWorld(gridType, c);
            const rt = worldToCellCoord(gridType, w.x, w.y, w.z);
            expect(rt).toEqual(c);
            expect(Object.is(rt.x, -0)).toBe(false);
            expect(Object.is(rt.y, -0)).toBe(false);
            expect(Object.is(rt.z, -0)).toBe(false);
          }
        }
      }
    }
  });

  it('computes symmetric shared canonical faces for all adjacent cells and returns null for non-adjacent cells', () => {
    const sqPairs = [
      [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }],
      [{ x: 0, y: 0, z: 0 }, { x: -1, y: 0, z: 0 }],
      [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }],
      [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 }],
      [{ x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }],
      [{ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 }],
    ] as const;
    for (const [a, b] of sqPairs) {
      const f1 = getSharedCanonicalFace('square3d', a, b);
      const f2 = getSharedCanonicalFace('square3d', b, a);
      expect(f1).not.toBeNull();
      expect(f1).toEqual(f2);
    }
    expect(getSharedCanonicalFace('square3d', { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 1 })).toBeNull();
    expect(getSharedCanonicalFace('square3d', { x: 0, y: 0, z: 0 }, { x: 2, y: 0, z: 0 })).toBeNull();

    const hexPairs = [
      [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }],
      [{ x: 0, y: 0, z: 0 }, { x: -1, y: 0, z: 0 }],
      [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }],
      [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 }],
      [{ x: 0, y: 0, z: 0 }, { x: -1, y: 0, z: 1 }],
      [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: -1 }],
      [{ x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }],
      [{ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 }],
    ] as const;
    for (const [a, b] of hexPairs) {
      const f1 = getSharedCanonicalFace('hex3d', a, b);
      const f2 = getSharedCanonicalFace('hex3d', b, a);
      expect(f1).not.toBeNull();
      expect(f1).toEqual(f2);
    }
    expect(getSharedCanonicalFace('hex3d', { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 1 })).toBeNull();
  });

  it('enforces size-tall 3D token footprints (sizes 1-4) and rejects interior wall/floor clipping', () => {
    expect(getTokenOccupiedCells3D('square3d', { x: 0, y: 0, z: 0 }, 1)).toHaveLength(1);
    expect(getTokenOccupiedCells3D('square3d', { x: 0, y: 0, z: 0 }, 2)).toHaveLength(8); // 2x2x2
    expect(getTokenOccupiedCells3D('square3d', { x: 0, y: 0, z: 0 }, 3)).toHaveLength(27); // 3x3x3
    expect(getTokenOccupiedCells3D('square3d', { x: 0, y: 0, z: 0 }, 4)).toHaveLength(64); // 4x4x4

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

  it('places hex3d v=0 and v=1 vertex anchors equidistant at R=1/sqrt(3) from their 3 shared hex centers', () => {
    for (const anchorBase of [
      { x: 0, y: 0, z: 0 },
      { x: 2, y: 1, z: -1 },
      { x: -3, y: -1, z: 2 },
    ]) {
      for (const v of [0, 1] as const) {
        const anchor = { kind: 'vertex' as const, ...anchorBase, v };
        const vw = vertex3DToWorld('hex3d', anchor.x, anchor.y, anchor.z, v);
        const bw = tokenAnchor3DToWorldBase('hex3d', anchor, 2);
        const bw4 = tokenAnchor3DToWorldBase('hex3d', anchor, 4);

        expect(vw).toEqual(bw);
        expect(bw4).toEqual(bw);
        expect(bw.y).toBe(anchor.y);

        // Exact 3 shared hex centers from HEX_SIZE_2_V0 / HEX_SIZE_2_V1 in @wallandshadow/shared
        const sharedCells = getTokenFootprintCellsAtY3D(MapType.Hex3D, anchor, 2, anchor.y);
        expect(sharedCells).toHaveLength(3);
        for (const cell of sharedCells) {
          const cc = cellCenterToWorld('hex3d', cell);
          expect(Math.hypot(bw.x - cc.x, bw.z - cc.z)).toBeCloseTo(INV_SQRT3, 10);
        }

        // Verify canonical sublattice angle (v=0 at 30° from self center, v=1 at 90°)
        const selfCenter = cellCenterToWorld('hex3d', anchorBase);
        const angleDeg = (Math.atan2(vw.z - selfCenter.z, vw.x - selfCenter.x) * 180) / Math.PI;
        expect(angleDeg).toBeCloseTo(v === 0 ? 30 : 90, 10);
      }
    }

    // Square3D v=0 sits at exact integer corner (x, y, z)
    expect(vertex3DToWorld('square3d', 3, 2, -4, 0)).toEqual({ x: 3, y: 2, z: -4 });
    expect(
      tokenAnchor3DToWorldBase('square3d', { kind: 'vertex', x: 3, y: 2, z: -4, v: 0 }, 2)
    ).toEqual({ x: 3, y: 2, z: -4 });

    // Cell-anchored sizes 1 & 3 map to cell center X/Z with base Y = anchor.y
    const sqCell = cellCenterToWorld('square3d', { x: 1, y: 2, z: 3 });
    expect(
      tokenAnchor3DToWorldBase('square3d', { kind: 'cell', x: 1, y: 2, z: 3 }, 1)
    ).toEqual({ x: sqCell.x, y: 2, z: sqCell.z });
    const hexCell = cellCenterToWorld('hex3d', { x: -1, y: 1, z: 2 });
    expect(
      tokenAnchor3DToWorldBase('hex3d', { kind: 'cell', x: -1, y: 1, z: 2 }, 3)
    ).toEqual({ x: hexCell.x, y: 1, z: hexCell.z });

    // Reject invalid vertex indices and mismatched anchor kinds
    expect(() => vertex3DToWorld('square3d', 0, 0, 0, 1)).toThrow();
    expect(() => vertex3DToWorld('hex3d', 0, 0, 0, 2)).toThrow();
    expect(() =>
      tokenAnchor3DToWorldBase('square3d', { kind: 'vertex', x: 0, y: 0, z: 0, v: 0 }, 1)
    ).toThrow();
    expect(() =>
      tokenAnchor3DToWorldBase('hex3d', { kind: 'cell', x: 0, y: 0, z: 0 }, 2)
    ).toThrow();
  });

  it('computes getToken3DEyeWorldPosition heights for sizes 1..4', () => {
    const cases: readonly { size: 1 | 2 | 3 | 4; expectedOffset: number }[] = [
      { size: 1, expectedOffset: 0.65 },
      { size: 2, expectedOffset: 1.65 },
      { size: 3, expectedOffset: 2.65 },
      { size: 4, expectedOffset: 3.65 },
    ];
    for (const gridType of ['square3d', 'hex3d'] as const) {
      for (const { size, expectedOffset } of cases) {
        const anchor =
          size === 1 || size === 3
            ? { kind: 'cell' as const, x: 2, y: 1, z: -1 }
            : { kind: 'vertex' as const, x: 2, y: 1, z: -1, v: gridType === 'hex3d' ? 1 : 0 };
        const base = tokenAnchor3DToWorldBase(gridType, anchor, size);
        const eye = getToken3DEyeWorldPosition(gridType, anchor, size);
        expect(eye.x).toBeCloseTo(base.x, 10);
        expect(eye.z).toBeCloseTo(base.z, 10);
        expect(eye.y).toBeCloseTo(anchor.y + expectedOffset, 10);
      }
    }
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

  it('respects defaultFloor=false both inside and outside grid bounds', () => {
    const grid = new OccupancyGrid3D(
      'square3d',
      false,
      { x: -2, y: -1, z: -2 },
      { x: 2, y: 2, z: 2 },
      [{ coord: { x: 0, y: 0, z: 0 }, channel: 'floor', occupancy: 1 }]
    );
    expect(grid.getFace({ x: 0, y: 0, z: 0 }, 'floor')).toBe(1);
    expect(grid.getFace({ x: 1, y: 0, z: 0 }, 'floor')).toBe(0);
    expect(grid.getFace({ x: 40, y: 0, z: 40 }, 'floor')).toBe(0);
    grid.dispose();
  });
});

describe('Analytical 3D Grid-DDA — Square3D', () => {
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

    // Blocked by solid vertical wall along +X with exact blockedAt coord & channel
    const resX = traceRayDda3D(grid, origin, cellCenterToWorld('square3d', { x: 2, y: 0, z: 0 }));
    expect(resX.visible).toBe(false);
    expect(resX.blockedAt).toEqual({ coord: { x: 1, y: 0, z: 0 }, channel: 'f0' });

    // Open along -X
    expect(traceRayDda3D(grid, origin, cellCenterToWorld('square3d', { x: -2, y: 0, z: 0 })).visible).toBe(true);
    // Passes through translucent wall along +Z
    expect(traceRayDda3D(grid, origin, cellCenterToWorld('square3d', { x: 0, y: 0, z: 2 })).visible).toBe(true);
    // Passes straight down through explicit Y=0 floor hole at (0,0,0)
    expect(traceRayDda3D(grid, origin, cellCenterToWorld('square3d', { x: 0, y: -1, z: 0 })).visible).toBe(true);
    // Blocked looking down into (2,-1,0) where Y=0 defaultFloor is solid
    const resDown = traceRayDda3D(
      grid,
      cellCenterToWorld('square3d', { x: 2, y: 0, z: 0 }),
      cellCenterToWorld('square3d', { x: 2, y: -1, z: 0 })
    );
    expect(resDown.visible).toBe(false);
    expect(resDown.blockedAt).toEqual({ coord: { x: 2, y: 0, z: 0 }, channel: 'floor' });

    grid.dispose();
  });

  it('traces oblique multi-floor rays cleanly through aligned vertical shafts and stops at intermediate ceilings', () => {
    const grid = new OccupancyGrid3D(
      'square3d',
      true,
      { x: -3, y: -1, z: -3 },
      { x: 3, y: 3, z: 3 },
      [
        // Hole in Y=0 floor at (0,0,0)
        { coord: { x: 0, y: 0, z: 0 }, channel: 'floor', occupancy: 0 },
        // Solid mezzanine floor at Y=1 everywhere around (0,1,0) except a hole at (1,1,0)
        { coord: { x: 0, y: 1, z: 0 }, channel: 'floor', occupancy: 1 },
        { coord: { x: 2, y: 1, z: 0 }, channel: 'floor', occupancy: 1 },
      ]
    );

    // Oblique ray from (0,-1,0) -> (2,2,0) passes through open (0,0,0) hole and open (1,1,0) hole
    const basement = cellCenterToWorld('square3d', { x: 0, y: -1, z: 0 });
    const attic = cellCenterToWorld('square3d', { x: 2, y: 2, z: 0 });
    expect(traceRayDda3D(grid, basement, attic).visible).toBe(true);
    expect(traceRayDda3D(grid, attic, basement).visible).toBe(true);

    // Plugging the (1,1,0) mezzanine hole blocks the exact same oblique shaft
    grid.setFace({ x: 1, y: 1, z: 0 }, 'floor', 1);
    const blocked = traceRayDda3D(grid, basement, attic);
    expect(blocked.visible).toBe(false);
    expect(blocked.blockedAt).toEqual({ coord: { x: 1, y: 1, z: 0 }, channel: 'floor' });
    grid.dispose();
  });

  it('handles zero-length, near-zero, and out-of-bounds defaultFloor rays deterministically', () => {
    const withFloor = new OccupancyGrid3D(
      'square3d',
      true,
      { x: -2, y: -1, z: -2 },
      { x: 2, y: 2, z: 2 },
      []
    );
    const p = { x: 0.5, y: 0.5, z: 0.5 };
    expect(traceRayDda3D(withFloor, p, p)).toEqual({ visible: true, steps: 0 });
    expect(traceRayDda3D(withFloor, p, { x: p.x + 1e-6, y: p.y, z: p.z }).visible).toBe(true);

    // Out-of-bounds crossing of infinite Y=0 floor is blocked when defaultFloor=true
    expect(
      traceRayDda3D(withFloor, { x: 20.5, y: 0.5, z: 20.5 }, { x: 20.5, y: -0.5, z: 20.5 }).visible
    ).toBe(false);
    withFloor.dispose();

    // Same out-of-bounds ray is open when defaultFloor=false
    const noFloor = new OccupancyGrid3D(
      'square3d',
      false,
      { x: -2, y: -1, z: -2 },
      { x: 2, y: 2, z: 2 },
      []
    );
    expect(
      traceRayDda3D(noFloor, { x: 20.5, y: 0.5, z: 20.5 }, { x: 20.5, y: -0.5, z: 20.5 }).visible
    ).toBe(true);
    noFloor.dispose();
  });

  it('maintains ray reciprocity across interior cells of square-rooms and handles long rays across stress-square', () => {
    const sqDef = buildSandboxScene('square-rooms');
    const sqGrid = new OccupancyGrid3D(
      sqDef.gridType,
      sqDef.defaultFloor,
      sqDef.boundsMin,
      sqDef.boundsMax,
      sqDef.faces
    );

    // Non-grazing cell pairs across square-rooms must agree on visibility in both directions
    const sampleCells = [
      { x: -3, y: 0, z: -2 },
      { x: 0, y: 0, z: 0 },
      { x: 3, y: 0, z: 2 },
      { x: 0, y: 1, z: -2 },
      { x: -2, y: 0, z: 3 },
      { x: 2, y: 1, z: 1 },
    ];
    for (let i = 0; i < sampleCells.length; i++) {
      for (let j = i + 1; j < sampleCells.length; j++) {
        const a = cellCenterToWorld('square3d', sampleCells[i]);
        const b = cellCenterToWorld('square3d', sampleCells[j]);
        expect(traceRayDda3D(sqGrid, a, b).visible).toBe(traceRayDda3D(sqGrid, b, a).visible);
      }
    }
    sqGrid.dispose();

    // Stress-square grazing doorway probes ((2,0,-4) and (8,0,-10)) must be deterministic and consistent
    const stressDef = buildSandboxScene('stress-square');
    const stressGrid = new OccupancyGrid3D(
      stressDef.gridType,
      stressDef.defaultFloor,
      stressDef.boundsMin,
      stressDef.boundsMax,
      stressDef.faces
    );
    const viewerEyes3 = stressDef.tokens
      .filter((t) => t.isViewer)
      .slice(0, 3)
      .map((t) => getTokenEyeWorldPosition('square3d', t.anchor, t.size));

    // Viewer 2 at (9,0,-3) sees both grazing doorway probes with deterministic bias
    expect(isCellVisibleToAnyViewer(stressGrid, viewerEyes3, { x: 2, y: 0, z: -4 }, 1)).toBe(true);
    expect(isCellVisibleToAnyViewer(stressGrid, viewerEyes3, { x: 8, y: 0, z: -10 }, 1)).toBe(true);

    // Long unobstructed ray (> 30 cells above the stress-square roof) terminates within maxSteps
    const longRes = traceRayDda3D(
      stressGrid,
      { x: -18.5, y: 4.5, z: -18.5 },
      { x: 18.5, y: 4.5, z: 18.5 },
      96
    );
    expect(longRes.visible).toBe(true);
    expect(longRes.steps).toBeGreaterThan(30);
    expect(longRes.steps).toBeLessThan(96);
    stressGrid.dispose();
  });
});

describe('Analytical 3D Grid-DDA — Hex3D 4-Slab Prism', () => {
  it('blocks sight across all 3 canonical pointy-top hex wall axes in both ray directions with exact blockedAt', () => {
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
    const cOpen1 = cellCenterToWorld('hex3d', { x: -1, y: 0, z: 0 });
    const cOpen2 = cellCenterToWorld('hex3d', { x: 0, y: 0, z: -1 });
    const cOpen3 = cellCenterToWorld('hex3d', { x: 1, y: 0, z: -1 });

    // Both forward and reverse rays across each solid hex face must be occluded at that exact face
    const r0Fwd = traceRayDda3D(grid, c0, cF0);
    const r0Rev = traceRayDda3D(grid, cF0, c0);
    expect(r0Fwd.visible).toBe(false);
    expect(r0Fwd.blockedAt).toEqual({ coord: { x: 0, y: 0, z: 0 }, channel: 'f0' });
    expect(r0Rev.visible).toBe(false);
    expect(r0Rev.blockedAt).toEqual({ coord: { x: 0, y: 0, z: 0 }, channel: 'f0' });

    const r1Fwd = traceRayDda3D(grid, c0, cF1);
    const r1Rev = traceRayDda3D(grid, cF1, c0);
    expect(r1Fwd.visible).toBe(false);
    expect(r1Fwd.blockedAt).toEqual({ coord: { x: 0, y: 0, z: 0 }, channel: 'f1' });
    expect(r1Rev.visible).toBe(false);
    expect(r1Rev.blockedAt).toEqual({ coord: { x: 0, y: 0, z: 0 }, channel: 'f1' });

    const r2Fwd = traceRayDda3D(grid, c0, cF2);
    const r2Rev = traceRayDda3D(grid, cF2, c0);
    expect(r2Fwd.visible).toBe(false);
    expect(r2Fwd.blockedAt).toEqual({ coord: { x: 0, y: 0, z: 0 }, channel: 'f2' });
    expect(r2Rev.visible).toBe(false);
    expect(r2Rev.blockedAt).toEqual({ coord: { x: 0, y: 0, z: 0 }, channel: 'f2' });

    // The remaining 3 open hex faces remain unobstructed in both directions
    for (const openTarget of [cOpen1, cOpen2, cOpen3]) {
      expect(traceRayDda3D(grid, c0, openTarget).visible).toBe(true);
      expect(traceRayDda3D(grid, openTarget, c0).visible).toBe(true);
    }

    grid.dispose();
  });

  it('traces multi-level hex rays through floor holes and handles 30°/90°/150° hex wall-grazing corridors', () => {
    const grid = new OccupancyGrid3D(
      'hex3d',
      true,
      { x: -5, y: -1, z: -5 },
      { x: 5, y: 2, z: 5 },
      [
        // Pit hole in Y=0 floor at (0,0,0)
        { coord: { x: 0, y: 0, z: 0 }, channel: 'floor', occupancy: 0 },
        // Translucent hex wall at (1,0,0) f0
        { coord: { x: 1, y: 0, z: 0 }, channel: 'f0', occupancy: 2 },
        // Solid hex wall parallel to a 30° corridor ray
        { coord: { x: 0, y: 0, z: 1 }, channel: 'f0', occupancy: 1 },
        { coord: { x: 0, y: 0, z: 2 }, channel: 'f0', occupancy: 1 },
      ]
    );

    // Straight vertical ray through hex floor hole succeeds; adjacent solid floor blocks
    expect(
      traceRayDda3D(
        grid,
        cellCenterToWorld('hex3d', { x: 0, y: 1, z: 0 }),
        cellCenterToWorld('hex3d', { x: 0, y: -1, z: 0 })
      ).visible
    ).toBe(true);
    expect(
      traceRayDda3D(
        grid,
        cellCenterToWorld('hex3d', { x: 1, y: 0, z: 0 }),
        cellCenterToWorld('hex3d', { x: 1, y: -1, z: 0 })
      ).visible
    ).toBe(false);

    // Translucent hex wall passes sight
    expect(
      traceRayDda3D(
        grid,
        cellCenterToWorld('hex3d', { x: 0, y: 0, z: 0 }),
        cellCenterToWorld('hex3d', { x: 3, y: 0, z: 0 })
      ).visible
    ).toBe(true);

    // 30°/90°/150° grazing rays down open hex corridors terminate cleanly without getting stuck
    for (const targetCoord of [
      { x: 0, y: 0, z: 3 },
      { x: 3, y: 0, z: -3 },
      { x: -3, y: 0, z: 3 },
    ]) {
      const res = traceRayDda3D(
        grid,
        cellCenterToWorld('hex3d', { x: 0, y: 0, z: 0 }),
        cellCenterToWorld('hex3d', targetCoord)
      );
      expect(res.visible).toBe(true);
      expect(res.steps).toBeLessThan(20);
    }

    grid.dispose();
  });

  it('verifies hex-citadel and stress-hex multi-viewer semantic visibility invariants', () => {
    const hexDef = buildSandboxScene('stress-hex');
    const hexGrid = new OccupancyGrid3D(
      hexDef.gridType,
      hexDef.defaultFloor,
      hexDef.boundsMin,
      hexDef.boundsMax,
      hexDef.faces
    );

    const viewerEyes4 = hexDef.tokens
      .filter((t) => t.isViewer)
      .slice(0, 4)
      .map((t) => getTokenEyeWorldPosition('hex3d', t.anchor, t.size));

    // Viewer 0 always sees its own cell; grazing stress-hex probe (0,0,7) is deterministic
    expect(isCellVisibleToAnyViewer(hexGrid, viewerEyes4, hexDef.tokens[0].anchor, 1)).toBe(true);
    expect(isCellVisibleToAnyViewer(hexGrid, viewerEyes4, { x: 0, y: 0, z: 7 }, 1)).toBe(true);
    hexGrid.dispose();
  });
});

describe('64-cell LoS range parity, step exhaustion & upper-ledge floor visibility', () => {
  it('exports aligned MAX_LOS_SIGHT_DIST, MAX_DDA_STEPS, and ENABLE_UPPER_LEDGE_FLOOR_VISIBILITY', () => {
    expect(MAX_LOS_SIGHT_DIST).toBe(64.0);
    expect(MAX_DDA_STEPS).toBe(72);
    expect(ENABLE_UPPER_LEDGE_FLOOR_VISIBILITY).toBe(true);
  });

  it('returns visible: false beyond MAX_LOS_SIGHT_DIST or when maxSteps (72) is exhausted', () => {
    for (const gridType of ['square3d', 'hex3d'] as const) {
      const openGrid = new OccupancyGrid3D(
        gridType,
        true,
        { x: -2, y: 0, z: -2 },
        { x: 2, y: 2, z: 2 },
        []
      );

      // Distance 65.0 > MAX_LOS_SIGHT_DIST (64.0) must return dark without stepping
      const overRange = traceRayDda3D(
        openGrid,
        { x: 0.5, y: 5.5, z: 0.5 },
        { x: 65.5, y: 5.5, z: 0.5 }
      );
      expect(overRange).toEqual({ visible: false, steps: 0 });

      // Exact boundary dist === MAX_LOS_SIGHT_DIST (64.0) must also return dark (matches GPU dist < OCT_MAX_DIST)
      const exactBoundary = traceRayDda3D(
        openGrid,
        { x: 0.5 - DDA_ORIGIN_BIAS_X, y: 5.5 - DDA_ORIGIN_BIAS_Y, z: 0.5 - DDA_ORIGIN_BIAS_Z },
        { x: 0.5 + MAX_LOS_SIGHT_DIST, y: 5.5, z: 0.5 },
        160
      );
      expect(exactBoundary).toEqual({ visible: false, steps: 0 });

      // Just inside boundary (dist = 63.999 < 64.0) stays reachable when maxSteps allows (hex3d takes >72 steps off-center)
      const justInside = traceRayDda3D(
        openGrid,
        { x: 0.5 - DDA_ORIGIN_BIAS_X, y: 5.5 - DDA_ORIGIN_BIAS_Y, z: 0.5 - DDA_ORIGIN_BIAS_Z },
        { x: 0.5 + MAX_LOS_SIGHT_DIST - 0.001, y: 5.5, z: 0.5 },
        160
      );
      expect(justInside.visible).toBe(true);

      // Explicit step exhaustion (must return false, never seeing through unreached walls)
      const shortCap = traceRayDda3D(
        openGrid,
        { x: 0.5, y: 5.5, z: 0.5 },
        { x: 10.5, y: 5.5, z: 0.5 },
        5
      );
      expect(shortCap).toEqual({ visible: false, steps: 5 });

      openGrid.dispose();
    }

    // Default maxSteps (72) exhaustion on a diagonal ray shorter than 64.0 (~56.57 units, 80 steps)
    const sqOpen = new OccupancyGrid3D(
      'square3d',
      true,
      { x: -2, y: 0, z: -2 },
      { x: 2, y: 2, z: 2 },
      []
    );
    const diagExhausted = traceRayDda3D(
      sqOpen,
      { x: 0.5, y: 5.5, z: 0.5 },
      { x: 40.5, y: 5.5, z: 40.5 }
    );
    expect(diagExhausted).toEqual({ visible: false, steps: MAX_DDA_STEPS });

    const diagAllowed = traceRayDda3D(
      sqOpen,
      { x: 0.5, y: 5.5, z: 0.5 },
      { x: 40.5, y: 5.5, z: 40.5 },
      96
    );
    expect(diagAllowed.visible).toBe(true);
    sqOpen.dispose();
  });

  it('controls upward floor visibility from below via allowUpperLedge while keeping sealed rooms dark', () => {
    const grid = new OccupancyGrid3D(
      'square3d',
      true,
      { x: -2, y: 0, z: -2 },
      { x: 5, y: 3, z: 4 },
      [
        // Open Y=1 balcony at (2, 1, 0) — no front wall blocking it
        { coord: { x: 2, y: 1, z: 0 }, channel: 'floor', occupancy: 1 },
        // Walled-off Y=1 room at (2, 1, 2) — floor + solid front wall facing viewer
        { coord: { x: 2, y: 1, z: 2 }, channel: 'floor', occupancy: 1 },
        { coord: { x: 2, y: 1, z: 2 }, channel: 'f0', occupancy: 1 },
        { coord: { x: 2, y: 1, z: 2 }, channel: 'f1', occupancy: 1 },
        { coord: { x: 3, y: 1, z: 2 }, channel: 'f0', occupancy: 1 },
        { coord: { x: 2, y: 1, z: 3 }, channel: 'f1', occupancy: 1 },
      ]
    );

    const lowerViewer = [{ x: 0.5, y: 0.65, z: 0.5 }];

    // Empty viewer list always returns true (see-everything)
    expect(isFloorSurfaceVisibleToAnyViewer(grid, [], { x: 2, y: 1, z: 2 }, false)).toBe(true);

    // Open Y=1 balcony: visible with Option A (true / default), hidden with Option B (false)
    expect(isFloorSurfaceVisibleToAnyViewer(grid, lowerViewer, { x: 2, y: 1, z: 0 }, true)).toBe(true);
    expect(isFloorSurfaceVisibleToAnyViewer(grid, lowerViewer, { x: 2, y: 1, z: 0 })).toBe(true);
    expect(isFloorSurfaceVisibleToAnyViewer(grid, lowerViewer, { x: 2, y: 1, z: 0 }, false)).toBe(false);

    // Walled-off Y=1 room: pitch black even when allowUpperLedge is true
    expect(isFloorSurfaceVisibleToAnyViewer(grid, lowerViewer, { x: 2, y: 1, z: 2 }, true)).toBe(false);
    expect(isFloorSurfaceVisibleToAnyViewer(grid, lowerViewer, { x: 2, y: 1, z: 2 }, false)).toBe(false);

    // Same-level viewer sees the open balcony under both modes, and still cannot see into the sealed room
    const upperViewer = [{ x: 0.5, y: 1.65, z: 0.5 }];
    expect(isFloorSurfaceVisibleToAnyViewer(grid, upperViewer, { x: 2, y: 1, z: 0 }, false)).toBe(true);
    expect(isFloorSurfaceVisibleToAnyViewer(grid, upperViewer, { x: 2, y: 1, z: 2 }, true)).toBe(false);

    grid.dispose();

    // Hex3D sanity check: open Y=1 balcony vs walled-off Y=1 room
    const hexGrid = new OccupancyGrid3D(
      'hex3d',
      true,
      { x: -2, y: 0, z: -2 },
      { x: 4, y: 3, z: 4 },
      [
        { coord: { x: 2, y: 1, z: 0 }, channel: 'floor', occupancy: 1 },
        { coord: { x: 0, y: 1, z: 2 }, channel: 'floor', occupancy: 1 },
        // Enclose all 6 sides of hex (0, 1, 2)
        { coord: { x: 0, y: 1, z: 2 }, channel: 'f0', occupancy: 1 },
        { coord: { x: 0, y: 1, z: 2 }, channel: 'f1', occupancy: 1 },
        { coord: { x: 0, y: 1, z: 2 }, channel: 'f2', occupancy: 1 },
        { coord: { x: -1, y: 1, z: 2 }, channel: 'f0', occupancy: 1 },
        { coord: { x: 0, y: 1, z: 1 }, channel: 'f1', occupancy: 1 },
        { coord: { x: 1, y: 1, z: 1 }, channel: 'f2', occupancy: 1 },
      ]
    );
    const hexLowerViewer = [{ x: 0, y: 0.65, z: 0 }];
    expect(isFloorSurfaceVisibleToAnyViewer(hexGrid, hexLowerViewer, { x: 2, y: 1, z: 0 }, true)).toBe(true);
    expect(isFloorSurfaceVisibleToAnyViewer(hexGrid, hexLowerViewer, { x: 2, y: 1, z: 0 }, false)).toBe(false);
    expect(isFloorSurfaceVisibleToAnyViewer(hexGrid, hexLowerViewer, { x: 0, y: 1, z: 2 }, true)).toBe(false);
    hexGrid.dispose();
  });
});

describe('Multi-sample soft LoS & semantic umbra', () => {
  it('keeps all SOFT_LOS_OFFSETS strictly inside an observer cell so no sample pokes through an adjacent wall', () => {
    expect(SOFT_LOS_OFFSETS).toHaveLength(MAX_SOFT_SAMPLES);
    expect(SOFT_LOS_OFFSETS[0]).toEqual([0, 0, 0]);
    for (const [ox, oy, oz] of SOFT_LOS_OFFSETS) {
      expect(Math.hypot(ox, oz)).toBeLessThan(0.3);
      expect(Math.abs(oy)).toBeLessThan(0.2);
    }
  });

  it('keeps the hermetically sealed vault in occlusion-gauntlet 100% hidden from outside viewers across all sample counts', () => {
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

    // Sealed vault interior cell (-4, 0, -4) must NOT be visible even with 13x soft LoS!
    for (const samples of [1, 5, 9, 13]) {
      expect(computeSoftVisibility3D(grid, viewerEyes, cellCenterToWorld('square3d', { x: -4, y: 0, z: -4 }), samples)).toBe(0);
      expect(isCellVisibleToAnyViewer(grid, viewerEyes, { x: -4, y: 0, z: -4 }, samples)).toBe(false);
    }
    // Observer's own cell (0, 0, 1) and skylight hole (3, 1, 1) must be visible
    expect(isCellVisibleToAnyViewer(grid, viewerEyes, { x: 0, y: 0, z: 1 }, 9)).toBe(true);
    expect(isCellVisibleToAnyViewer(grid, viewerEyes, { x: 3, y: 1, z: 1 }, 9)).toBe(true);
    grid.dispose();
  });

  it('produces smooth non-semantic penumbra (0 < vis < 1) at wall corners and obeys probabilistic multi-viewer union', () => {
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

    const observerA = { x: 0.5, y: 0.65, z: 0.5 };
    const observerB = { x: 0.5, y: 0.65, z: 0.5 };
    const openObserver = { x: 2.5, y: 0.65, z: 2.5 };
    const penumbraPt = { x: 2.0, y: 0.5, z: 2.0 };

    // Empty viewer list defaults to see-everything (1.0)
    expect(computeSoftVisibility3D(grid, [], penumbraPt, 9)).toBe(1);

    // Single viewer penumbra strictly in (0, 1)
    const visSingle = computeSoftVisibility3D(grid, [observerA], penumbraPt, 9);
    expect(visSingle).toBeGreaterThan(0);
    expect(visSingle).toBeLessThan(1);

    // Two overlapping penumbra viewers combine via 1 - (1 - v1)(1 - v2)
    const visDouble = computeSoftVisibility3D(grid, [observerA, observerB], penumbraPt, 9);
    expect(visDouble).toBeCloseTo(1 - (1 - visSingle) * (1 - visSingle), 6);

    // Adding an unobstructed viewer brings combined visibility to 1.0
    expect(computeSoftVisibility3D(grid, [observerA, openObserver], penumbraPt, 9)).toBe(1);
    expect(isPointVisibleToAnyViewer(grid, [observerA], penumbraPt, 9)).toBe(true);

    // Out-of-range sampleCount arguments clamp safely to [1, MAX_SOFT_SAMPLES]
    expect(computeSoftVisibility3D(grid, [observerA], penumbraPt, 0)).toBe(
      computeSoftVisibility3D(grid, [observerA], penumbraPt, 1)
    );
    expect(computeSoftVisibility3D(grid, [observerA], penumbraPt, 99)).toBe(
      computeSoftVisibility3D(grid, [observerA], penumbraPt, MAX_SOFT_SAMPLES)
    );
    grid.dispose();
  });
});

describe('Octahedral S² mapping & 16-bit hit-distance encoding', () => {
  it('round-trips unit directions across upper hemisphere, lower hemisphere, equator, and cardinal axes', () => {
    const testDirs: [number, number, number][] = [
      [1, 0, 0],
      [-1, 0, 0],
      [0, 1, 0],
      [0, -1, 0],
      [0, 0, 1],
      [0, 0, -1],
    ];
    // Dense spherical fibonacci / lat-lon sample grid
    for (let lat = -85; lat <= 85; lat += 17) {
      const phi = (lat * Math.PI) / 180;
      const cosPhi = Math.cos(phi);
      const sinPhi = Math.sin(phi);
      for (let lon = 0; lon < 360; lon += 24) {
        const theta = (lon * Math.PI) / 180;
        testDirs.push([cosPhi * Math.cos(theta), sinPhi, cosPhi * Math.sin(theta)]);
      }
    }

    for (const [dx, dy, dz] of testDirs) {
      const len = Math.hypot(dx, dy, dz);
      const nx = dx / len;
      const ny = dy / len;
      const nz = dz / len;
      const [u, v] = octEncodeDir(nx, ny, nz);
      expect(u).toBeGreaterThanOrEqual(-1.000001);
      expect(u).toBeLessThanOrEqual(1.000001);
      expect(v).toBeGreaterThanOrEqual(-1.000001);
      expect(v).toBeLessThanOrEqual(1.000001);

      const decoded = octDecodeDir(u, v);
      const dot = decoded.x * nx + decoded.y * ny + decoded.z * nz;
      expect(dot).toBeGreaterThan(0.999999);
    }
  });

  it('is continuous across the y=0 equatorial seam', () => {
    for (let deg = 5; deg < 360; deg += 30) {
      const rad = (deg * Math.PI) / 180;
      const dx = Math.cos(rad);
      const dz = Math.sin(rad);
      const [uPos, vPos] = octEncodeDir(dx, 1e-4, dz);
      const [uNeg, vNeg] = octEncodeDir(dx, -1e-4, dz);
      expect(Math.hypot(uPos - uNeg, vPos - vNeg)).toBeLessThan(1e-3);
    }
  });

  it('packs and unpacks 16-bit RGBA8 hit distances monotonically with < 0.002 world-unit error', () => {
    expect(unpackOctHitDist(...packOctHitDist(0))).toBe(0);
    expect(unpackOctHitDist(...packOctHitDist(-5))).toBe(0);
    expect(unpackOctHitDist(...packOctHitDist(OCT_MAX_DIST))).toBeCloseTo(OCT_MAX_DIST, 4);
    expect(unpackOctHitDist(...packOctHitDist(OCT_MAX_DIST + 20))).toBeCloseTo(OCT_MAX_DIST, 4);

    let prev = -1;
    let maxErr = 0;
    const steps = 2000;
    for (let i = 0; i <= steps; i++) {
      const d = (i / steps) * OCT_MAX_DIST;
      const [hi, lo] = packOctHitDist(d);
      expect(hi).toBeGreaterThanOrEqual(0);
      expect(hi).toBeLessThanOrEqual(255);
      expect(lo).toBeGreaterThanOrEqual(0);
      expect(lo).toBeLessThanOrEqual(255);

      const unpacked = unpackOctHitDist(hi, lo);
      expect(unpacked).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = unpacked;
      maxErr = Math.max(maxErr, Math.abs(unpacked - d));
    }
    expect(maxErr).toBeLessThan(0.002);
  });

  it('maps all 8 observer tiles strictly inside disjoint atlas UV rectangles with half-texel inset', () => {
    const halfTexelU = 0.5 / (OCT_TILE_SIZE * OCT_ATLAS_COLS);
    const halfTexelV = 0.5 / (OCT_TILE_SIZE * OCT_ATLAS_ROWS);

    for (let viewerIdx = 0; viewerIdx < OCT_ATLAS_COLS * OCT_ATLAS_ROWS; viewerIdx++) {
      const col = viewerIdx % OCT_ATLAS_COLS;
      const row = Math.floor(viewerIdx / OCT_ATLAS_COLS);
      const minU = col / OCT_ATLAS_COLS + halfTexelU - 1e-9;
      const maxU = (col + 1) / OCT_ATLAS_COLS - halfTexelU + 1e-9;
      const minV = row / OCT_ATLAS_ROWS + halfTexelV - 1e-9;
      const maxV = (row + 1) / OCT_ATLAS_ROWS - halfTexelV + 1e-9;

      for (const octU of [-1.2, -1, -0.5, 0, 0.5, 1, 1.2]) {
        for (const octV of [-1.2, -1, -0.5, 0, 0.5, 1, 1.2]) {
          const [au, av] = octUvToAtlasUv(viewerIdx, octU, octV);
          expect(au).toBeGreaterThanOrEqual(minU);
          expect(au).toBeLessThanOrEqual(maxU);
          expect(av).toBeGreaterThanOrEqual(minV);
          expect(av).toBeLessThanOrEqual(maxV);
        }
      }
    }
  });
});
