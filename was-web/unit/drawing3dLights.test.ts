import { describe, expect, test } from 'vitest';
import {
  type IFace3D,
  type ILight3D,
  lightAnchor3DString,
} from '@wallandshadow/shared';
import {
  filterInBoundsViewerEyes3D,
  getViewerOccupancyCells3D,
  hasOutOfRangeOccupancyY3D,
  resolveLightingUniforms3D,
  selectActiveLights3D,
  shouldShowLightXray3D,
  type Drawing3DViewerInput,
} from '../src/models/three3d/drawing3d';
import { isCellVisibleToAnyViewer } from '../src/models/three3d/gridDda3d';
import { OccupancyGrid3D } from '../src/models/three3d/occupancyGrid3d';
import {
  buildOccupancyFacePlacements,
  computeSlidingOccupancyBounds,
  shouldExpandOccupancyY,
} from '../src/models/three3d/slidingWindow3d';
import {
  getLight3DWorldPosition,
  getToken3DEyeWorldPosition,
} from '../src/models/three3d/grid3d';

function makeSquareFloorLight(x: number, y: number, z: number, colour = 6, radius = 8): ILight3D {
  return {
    position: {
      face: { x, y, z, face: 'floor' },
      side: 1,
    },
    colour,
    radius,
  };
}

function makeSquareWallLight(
  x: number,
  y: number,
  z: number,
  face: 'f0' | 'f1',
  side: 1 | -1,
  colour = 6,
  radius = 8
): ILight3D {
  return {
    position: {
      face: { x, y, z, face },
      side,
    },
    colour,
    radius,
  };
}

describe('resolveLightingUniforms3D', () => {
  test('maps every losMode and light presence combination to exact uniform indices', () => {
    expect(resolveLightingUniforms3D('all', 0)).toEqual({
      lightingMode: 0,
      losMethod: 0,
      losDimFloor: 0,
    });
    expect(resolveLightingUniforms3D('all', 2)).toEqual({
      lightingMode: 1,
      losMethod: 2,
      losDimFloor: 0,
    });
    expect(resolveLightingUniforms3D('los', 0)).toEqual({
      lightingMode: 2,
      losMethod: 0,
      losDimFloor: 0,
    });
    expect(resolveLightingUniforms3D('los', 2)).toEqual({
      lightingMode: 3,
      losMethod: 2,
      losDimFloor: 0,
    });
    expect(resolveLightingUniforms3D('dim', 0)).toEqual({
      lightingMode: 2,
      losMethod: 0,
      losDimFloor: 0.25,
    });
    expect(resolveLightingUniforms3D('dim', 2)).toEqual({
      lightingMode: 3,
      losMethod: 2,
      losDimFloor: 0.25,
    });
  });
});

describe('selectActiveLights3D', () => {
  test('returns the 16 closest lights from 24 with deterministic lightAnchor3DString tie-breaking', () => {
    const lights: ILight3D[] = [];
    for (let i = 0; i < 24; i++) {
      // Place lights along increasing radii with intentional distance ties
      const ring = Math.floor(i / 2);
      const x = i % 2 === 0 ? ring : -ring;
      const z = i % 4 < 2 ? 0 : 1;
      lights.push(makeSquareFloorLight(x, 0, z, i % 7, 8));
    }

    // Reverse input order to verify ordering does not depend on input order
    const reversed = [...lights].reverse();
    const target = { x: 0.5, y: 0.22, z: 0.5 };
    const selected = selectActiveLights3D(reversed, 'square3d', target, 16);

    const expectedKeys = [...lights]
      .sort((a, b) => {
        const pa = getLight3DWorldPosition('square3d', a.position);
        const pb = getLight3DWorldPosition('square3d', b.position);
        const da = (pa.x - target.x) ** 2 + (pa.y - target.y) ** 2 + (pa.z - target.z) ** 2;
        const db = (pb.x - target.x) ** 2 + (pb.y - target.y) ** 2 + (pb.z - target.z) ** 2;
        if (Math.abs(da - db) > 1e-9) {
          return da - db;
        }
        const ka = lightAnchor3DString(a.position);
        const kb = lightAnchor3DString(b.position);
        return ka < kb ? -1 : ka > kb ? 1 : 0;
      })
      .slice(0, 16)
      .map((l) => lightAnchor3DString(l.position));

    expect(selected).toHaveLength(16);
    expect(selected.map((l) => lightAnchor3DString(l.position))).toEqual(expectedKeys);
  });

  test('breaks exact distance ties deterministically by lightAnchor3DString', () => {
    const target = { x: 1.0, y: 0.5, z: 0.5 };
    const sidePos = makeSquareWallLight(1, 0, 0, 'f0', 1);
    const sideNeg = makeSquareWallLight(1, 0, 0, 'f0', -1);

    const fromPosFirst = selectActiveLights3D([sidePos, sideNeg], 'square3d', target, 1);
    const fromNegFirst = selectActiveLights3D([sideNeg, sidePos], 'square3d', target, 1);

    expect(lightAnchor3DString(sidePos.position)).toBe('1,0,0:f0:+');
    expect(lightAnchor3DString(sideNeg.position)).toBe('1,0,0:f0:-');
    // '+' (0x2b) sorts before '-' (0x2d) in UTF-16 code unit order
    expect(lightAnchor3DString(fromPosFirst[0].position)).toBe('1,0,0:f0:+');
    expect(lightAnchor3DString(fromNegFirst[0].position)).toBe('1,0,0:f0:+');
  });

  test('handles maxActive = 0 and lights.length <= maxActive cleanly', () => {
    const lights = [
      makeSquareFloorLight(5, 0, 0),
      makeSquareFloorLight(0, 0, 0),
    ];
    const target = { x: 0.5, y: 0.22, z: 0.5 };

    expect(selectActiveLights3D(lights, 'square3d', target, 0)).toEqual([]);
    expect(selectActiveLights3D(lights, 'square3d', target, -4)).toEqual([]);
    expect(selectActiveLights3D([], 'square3d', target, 16)).toEqual([]);

    const all = selectActiveLights3D(lights, 'square3d', target, 16);
    expect(all.map((l) => lightAnchor3DString(l.position))).toEqual([
      '0,0,0:floor:+',
      '5,0,0:floor:+',
    ]);
  });
});

describe('shouldShowLightXray3D', () => {
  test('never reveals X-ray silhouettes in strict los mode or when disabled or empty', () => {
    expect(shouldShowLightXray3D(true, 'all', 2)).toBe(true);
    expect(shouldShowLightXray3D(true, 'dim', 2)).toBe(true);
    expect(shouldShowLightXray3D(true, 'los', 2)).toBe(false);
    expect(shouldShowLightXray3D(false, 'all', 2)).toBe(false);
    expect(shouldShowLightXray3D(undefined, 'dim', 2)).toBe(false);
    expect(shouldShowLightXray3D(true, 'all', 0)).toBe(false);
  });
});

describe('filterInBoundsViewerEyes3D', () => {
  test('excludes viewers outside the sliding occupancy window so they cannot leak through unloaded walls', () => {
    const viewers: Drawing3DViewerInput[] = [
      { anchor: { kind: 'cell', x: 0, y: 0, z: 4 }, size: 1 },
      { anchor: { kind: 'cell', x: -2, y: 0, z: 38 }, size: 1 },
    ];

    const shiftedBounds = {
      min: { x: -65, y: 0, z: -108 },
      max: { x: 63, y: 1, z: 20 },
    };
    const filtered = filterInBoundsViewerEyes3D('square3d', viewers, shiftedBounds);
    expect(filtered).toEqual([{ x: 0.5, y: 0.65, z: 4.5 }]);

    const centeredBounds = {
      min: { x: -67, y: 0, z: -67 },
      max: { x: 61, y: 1, z: 61 },
    };
    const both = filterInBoundsViewerEyes3D('square3d', viewers, centeredBounds);
    expect(both).toEqual([
      { x: 0.5, y: 0.65, z: 4.5 },
      { x: -1.5, y: 0.65, z: 38.5 },
    ]);
  });

  test('sealed corridor spanning beyond the shifted occupancy window never leaks exterior visibility', () => {
    // Build a seamless corridor spanning x in [-2, 0], z in [-39, 41] on Y=0
    const faces: IFace3D[] = [];
    for (let z = -39; z <= 41; z++) {
      // West outer wall at x = -2 (X- face of x=-2) and east outer wall at x = 1 (X- face of x=1)
      faces.push({ position: { x: -2, y: 0, z, face: 'f0' }, colour: 0, kind: 'solid' });
      faces.push({ position: { x: 1, y: 0, z, face: 'f0' }, colour: 0, kind: 'solid' });
    }
    for (let x = -2; x <= 0; x++) {
      // North/south endcaps sealing z = -39 and z = 42
      faces.push({ position: { x, y: 0, z: -39, face: 'f1' }, colour: 0, kind: 'solid' });
      faces.push({ position: { x, y: 0, z: 42, face: 'f1' }, colour: 0, kind: 'solid' });
    }

    const shiftedBounds = {
      min: { x: -65, y: 0, z: -108 },
      max: { x: 63, y: 1, z: 20 },
    };
    const placements = buildOccupancyFacePlacements(faces, shiftedBounds);
    const grid = new OccupancyGrid3D(
      'square3d',
      true,
      shiftedBounds.min,
      shiftedBounds.max,
      placements
    );

    const viewers: Drawing3DViewerInput[] = [
      { anchor: { kind: 'cell', x: 0, y: 0, z: 4 }, size: 1 },
      { anchor: { kind: 'cell', x: -2, y: 0, z: 38 }, size: 1 },
    ];

    // Without filtering, out-of-window T2 leaks straight through unloaded z=21..41 walls
    const unfilteredEyes = [
      { x: 0.5, y: 0.65, z: 4.5 },
      { x: -1.5, y: 0.65, z: 38.5 },
    ];
    expect(isCellVisibleToAnyViewer(grid, unfilteredEyes, { x: -10, y: 0, z: 10 }, 1)).toBe(true);

    // With filterInBoundsViewerEyes3D, exterior space stays strictly hidden while corridor interior stays visible
    const filteredEyes = filterInBoundsViewerEyes3D('square3d', viewers, shiftedBounds);
    expect(isCellVisibleToAnyViewer(grid, filteredEyes, { x: -10, y: 0, z: 10 }, 1)).toBe(false);
    expect(isCellVisibleToAnyViewer(grid, filteredEyes, { x: 0, y: 0, z: -10 }, 1)).toBe(true);

    // Also verify a canonical wall sitting on the +1 positive boundary (z = max.z + 1) blocks sight
    const boundaryBounds = { min: { x: -2, y: 0, z: -2 }, max: { x: 2, y: 1, z: 2 } };
    const boundaryWall: IFace3D[] = [
      { position: { x: 0, y: 0, z: 3, face: 'f1' }, colour: 0, kind: 'solid' },
    ];
    const boundaryGrid = new OccupancyGrid3D(
      'square3d',
      true,
      boundaryBounds.min,
      boundaryBounds.max,
      buildOccupancyFacePlacements(boundaryWall, boundaryBounds)
    );
    expect(
      isCellVisibleToAnyViewer(boundaryGrid, [{ x: 0.5, y: 0.65, z: 2.5 }], { x: 0, y: 0, z: 3 }, 1)
    ).toBe(false);

    grid.dispose();
    boundaryGrid.dispose();
  });

  test('keeps size 1..4 viewers in bounds on square3d maps with height-2 walls or only default floor (#485)', () => {
    // 3-square enclosed area at x=0..2, z=0 with height-2 walls (y=0, 1) and no explicit floors
    const height2Walls: IFace3D[] = [];
    for (let y = 0; y <= 1; y++) {
      height2Walls.push({ position: { x: 0, y, z: 0, face: 'f0' }, colour: 0, kind: 'solid' });
      height2Walls.push({ position: { x: 3, y, z: 0, face: 'f0' }, colour: 0, kind: 'solid' });
      for (let x = 0; x <= 2; x++) {
        height2Walls.push({ position: { x, y, z: 0, face: 'f1' }, colour: 0, kind: 'solid' });
        height2Walls.push({ position: { x, y, z: 1, face: 'f1' }, colour: 0, kind: 'solid' });
      }
    }

    const squareViewers: ReadonlyArray<{
      readonly viewer: Drawing3DViewerInput;
      readonly visibleCell: { readonly x: number; readonly y: number; readonly z: number };
      readonly blockedCell?: { readonly x: number; readonly y: number; readonly z: number };
    }> = [
      {
        viewer: { anchor: { kind: 'cell', x: 1, y: 0, z: 0 }, size: 1 },
        visibleCell: { x: 2, y: 0, z: 0 },
        blockedCell: { x: 5, y: 0, z: 6 },
      },
      {
        viewer: { anchor: { kind: 'vertex', x: 5, y: 0, z: 5, v: 0 }, size: 2 },
        visibleCell: { x: 5, y: 0, z: 6 },
      },
      {
        viewer: { anchor: { kind: 'cell', x: 5, y: 0, z: 5 }, size: 3 },
        visibleCell: { x: 5, y: 0, z: 6 },
      },
      {
        viewer: { anchor: { kind: 'vertex', x: 5, y: 0, z: 5, v: 0 }, size: 4 },
        visibleCell: { x: 5, y: 0, z: 6 },
      },
    ];

    for (const faces of [height2Walls, [] as IFace3D[]]) {
      const faceCoords = faces.map((f) => ({
        x: f.position.x,
        y: f.position.y,
        z: f.position.z,
      }));
      for (const { viewer, visibleCell, blockedCell } of squareViewers) {
        const viewerCells = getViewerOccupancyCells3D('square3d', [viewer]);
        const bounds = computeSlidingOccupancyBounds({
          cameraTarget: { x: 0, y: 0, z: 0 },
          viewerCells,
          faceCoords,
          defaultFloor: true,
        });

        const eyes = filterInBoundsViewerEyes3D('square3d', [viewer], bounds);
        const expectedEye = getToken3DEyeWorldPosition('square3d', viewer.anchor, viewer.size);
        expect(eyes).toEqual([expectedEye]);

        // Verify CPU Grid-DDA against the built OccupancyGrid3D sees reachable cells
        const grid = new OccupancyGrid3D(
          'square3d',
          true,
          bounds.min,
          bounds.max,
          buildOccupancyFacePlacements(faces, bounds)
        );
        try {
          expect(isCellVisibleToAnyViewer(grid, eyes, visibleCell, 1)).toBe(true);
          if (blockedCell && faces.length > 0) {
            expect(isCellVisibleToAnyViewer(grid, eyes, blockedCell, 1)).toBe(false);
          }
        } finally {
          grid.dispose();
        }
      }
    }
  });

  test('keeps size 1..4 viewers (including v=0 and v=1 vertices) in bounds on hex3d maps (#485)', () => {
    const height2Walls: IFace3D[] = [
      { position: { x: 0, y: 0, z: 0, face: 'f0' }, colour: 0, kind: 'solid' },
      { position: { x: 0, y: 1, z: 0, face: 'f0' }, colour: 0, kind: 'solid' },
    ];
    const faceCoords = height2Walls.map((f) => ({
      x: f.position.x,
      y: f.position.y,
      z: f.position.z,
    }));

    const hexViewers: Drawing3DViewerInput[] = [
      { anchor: { kind: 'cell', x: 0, y: 0, z: 0 }, size: 1 },
      { anchor: { kind: 'vertex', x: 2, y: 0, z: 1, v: 0 }, size: 2 },
      { anchor: { kind: 'vertex', x: 2, y: 0, z: 1, v: 1 }, size: 2 },
      { anchor: { kind: 'cell', x: 2, y: 0, z: 1 }, size: 3 },
      { anchor: { kind: 'vertex', x: 2, y: 0, z: 1, v: 0 }, size: 4 },
      { anchor: { kind: 'vertex', x: 2, y: 0, z: 1, v: 1 }, size: 4 },
    ];

    for (const viewer of hexViewers) {
      const viewerCells = getViewerOccupancyCells3D('hex3d', [viewer]);
      const bounds = computeSlidingOccupancyBounds({
        cameraTarget: { x: 0, y: 0, z: 0 },
        viewerCells,
        faceCoords,
        defaultFloor: true,
      });

      const eyes = filterInBoundsViewerEyes3D('hex3d', [viewer], bounds);
      expect(eyes).toEqual([getToken3DEyeWorldPosition('hex3d', viewer.anchor, viewer.size)]);
    }
  });

  test('hasOutOfRangeOccupancyY3D triggers vertical expansion when a size 3 or 4 viewer appears on an existing Y=0..1 map and stops once expanded', () => {
    const height2Walls: IFace3D[] = [
      { position: { x: 0, y: 0, z: 0, face: 'f0' }, colour: 0, kind: 'solid' },
      { position: { x: 0, y: 1, z: 0, face: 'f0' }, colour: 0, kind: 'solid' },
    ];
    const faceCoords = height2Walls.map((f) => ({
      x: f.position.x,
      y: f.position.y,
      z: f.position.z,
    }));

    // Initial bounds built with a size-1 viewer: max.y = 1
    const size1Viewer: Drawing3DViewerInput = { anchor: { kind: 'cell', x: 1, y: 0, z: 1 }, size: 1 };
    const initialBounds = computeSlidingOccupancyBounds({
      cameraTarget: { x: 0, y: 0, z: 0 },
      viewerCells: getViewerOccupancyCells3D('square3d', [size1Viewer]),
      faceCoords,
      defaultFloor: true,
    });
    expect(initialBounds.max.y).toBe(1);

    // Selecting/adding a size-3 or size-4 viewer at anchor.y = 0 must signal out-of-range Y
    for (const largeViewer of [
      { anchor: { kind: 'cell', x: 5, y: 0, z: 5 }, size: 3 } as Drawing3DViewerInput,
      { anchor: { kind: 'vertex', x: 5, y: 0, z: 5, v: 0 }, size: 4 } as Drawing3DViewerInput,
    ]) {
      expect(
        hasOutOfRangeOccupancyY3D('square3d', [largeViewer], height2Walls, initialBounds)
      ).toBe(true);

      const expandedBounds = computeSlidingOccupancyBounds({
        cameraTarget: { x: 0, y: 0, z: 0 },
        viewerCells: getViewerOccupancyCells3D('square3d', [largeViewer]),
        faceCoords,
        defaultFloor: true,
      });
      expect(shouldExpandOccupancyY(initialBounds, expandedBounds)).toBe(true);
      expect(expandedBounds.max.y).toBe(largeViewer.size - 1);

      // Once expanded, no further rebuild should be triggered
      expect(
        hasOutOfRangeOccupancyY3D('square3d', [largeViewer], height2Walls, expandedBounds)
      ).toBe(false);
    }

    // A distant out-of-XZ-window size-4 viewer must not trigger vertical expansion
    const distantSize4: Drawing3DViewerInput = {
      anchor: { kind: 'vertex', x: 100, y: 0, z: 100, v: 0 },
      size: 4,
    };
    expect(
      hasOutOfRangeOccupancyY3D('square3d', [distantSize4], height2Walls, initialBounds)
    ).toBe(false);
    expect(filterInBoundsViewerEyes3D('square3d', [distantSize4], initialBounds)).toEqual([]);
  });

  test('getViewerOccupancyCells3D preserves both base anchor Y and eye Y for negative-elevation large tokens', () => {
    const undergroundSize3: Drawing3DViewerInput = {
      anchor: { kind: 'cell', x: 0, y: -3, z: 0 },
      size: 3,
    };
    const cells = getViewerOccupancyCells3D('square3d', [undergroundSize3]);
    expect(cells).toContainEqual({ x: 0, y: -3, z: 0 });
    expect(cells).toContainEqual({ x: 0, y: -1, z: 0 });

    const bounds = computeSlidingOccupancyBounds({
      cameraTarget: { x: 0, y: 0, z: 0 },
      viewerCells: cells,
      faceCoords: [],
      defaultFloor: true,
    });
    expect(bounds.min.y).toBeLessThanOrEqual(-3);
    expect(bounds.max.y).toBeGreaterThanOrEqual(0);
    expect(filterInBoundsViewerEyes3D('square3d', [undergroundSize3], bounds)).toEqual([
      getToken3DEyeWorldPosition('square3d', undergroundSize3.anchor, undergroundSize3.size),
    ]);
  });
});
