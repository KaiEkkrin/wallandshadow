import { describe, expect, test } from 'vitest';
import type { IFace3D } from '@wallandshadow/shared';
import { CameraController3D } from '../src/models/three3d/camera3d';
import { OccupancyGrid3D } from '../src/models/three3d/occupancyGrid3d';
import { worldToCellCoord } from '../src/models/three3d/grid3d';
import {
  DEFAULT_FLOOR_HALF_SPAN_XZ,
  DEFAULT_FLOOR_RECENTER_MARGIN_XZ,
  DEFAULT_FLOOR_SKIRT_HALF_SPAN_XZ,
  HEX_DEFAULT_FLOOR_PAD_WORLD,
  buildOccupancyFacePlacements,
  buildVisibleFacePlacements,
  computeDefaultFloorSkirtRects,
  computeDefaultFloorWindow,
  computeDefaultFloorWorldRect,
  computeHexFloorCellsInWorldRect,
  computeSlidingOccupancyBounds,
  isCoordInDefaultFloorRect,
  shouldExpandOccupancyY,
  shouldRecenterWindow,
  shouldRecenterWindowXZ,
  shouldRecenterWorldRectXZ,
  type WindowBounds3D,
  type WorldRectXZ,
} from '../src/models/three3d/slidingWindow3d';

function windowDimensions(bounds: WindowBounds3D): {
  sizeX: number;
  sizeY: number;
  sizeZ: number;
} {
  // Matches OccupancyGrid3D's +2 max-boundary padding
  return {
    sizeX: bounds.max.x - bounds.min.x + 2,
    sizeY: bounds.max.y - bounds.min.y + 2,
    sizeZ: bounds.max.z - bounds.min.z + 2,
  };
}

describe('slidingWindow3d', () => {
  test('window around (0, 0, 0) spans [-64, 64] XZ (at most 130 wide) and covers placed Y levels including 0 when defaultFloor is true', () => {
    const bounds = computeSlidingOccupancyBounds({
      cameraTarget: { x: 0, y: 0, z: 0 },
      viewerCells: [{ x: 2, y: 2, z: -1 }],
      faceCoords: [
        { x: 0, y: -2, z: 0 },
        { x: 4, y: 5, z: 3 },
      ],
      defaultFloor: true,
    });

    expect(bounds.min.x).toBe(-64);
    expect(bounds.max.x).toBe(64);
    expect(bounds.min.z).toBe(-64);
    expect(bounds.max.z).toBe(64);
    expect(bounds.min.y).toBeLessThanOrEqual(-2);
    expect(bounds.max.y).toBeGreaterThanOrEqual(5);
    expect(bounds.min.y).toBeLessThanOrEqual(0);
    expect(bounds.max.y).toBeGreaterThanOrEqual(0);

    const dims = windowDimensions(bounds);
    expect(dims.sizeX).toBeLessThanOrEqual(130);
    expect(dims.sizeZ).toBeLessThanOrEqual(130);
    expect(dims.sizeX).toBeLessThanOrEqual(256);
    expect(dims.sizeY * dims.sizeZ).toBeLessThanOrEqual(4096);
  });

  test('covers Y=0 when defaultFloor is true even when cameraTarget and faces are above 0', () => {
    const bounds = computeSlidingOccupancyBounds({
      cameraTarget: { x: 0, y: 3, z: 0 },
      viewerCells: [],
      faceCoords: [{ x: 1, y: 4, z: 1 }],
      defaultFloor: true,
    });

    expect(bounds.min.y).toBeLessThanOrEqual(0);
    expect(bounds.max.y).toBeGreaterThanOrEqual(4);
  });

  test('sparse distant features at (0, 0, 0) and (500, 0, 500) never blow up texture dimensions', () => {
    const bounds = computeSlidingOccupancyBounds({
      cameraTarget: { x: 0, y: 0, z: 0 },
      viewerCells: [{ x: 500, y: 80, z: 500 }],
      faceCoords: [
        { x: 0, y: -1, z: 0 },
        { x: 0, y: 200, z: 0 },
        { x: 500, y: 0, z: 500 },
        { x: 500, y: 120, z: 500 },
      ],
      defaultFloor: true,
    });

    const dims = windowDimensions(bounds);
    expect(dims.sizeX).toBeLessThanOrEqual(256);
    expect(dims.sizeY * dims.sizeZ).toBeLessThanOrEqual(4096);
    expect(dims.sizeY * dims.sizeZ).toBeLessThan(8192);
    expect(bounds.min.y).toBeLessThanOrEqual(0);
    expect(bounds.max.y).toBeGreaterThanOrEqual(0);

    // Confirm OccupancyGrid3D instantiates cleanly within the exact same texture limits
    const grid = new OccupancyGrid3D('square3d', true, bounds.min, bounds.max, []);
    try {
      expect(grid.sizeX).toBeLessThanOrEqual(256);
      expect(grid.sizeY * grid.sizeZ).toBeLessThanOrEqual(4096);
      expect(grid.sizeY * grid.sizeZ).toBeLessThan(8192);
    } finally {
      grid.dispose();
    }
  });

  test('moving camera target to (500, 0, 500) triggers shouldRecenterWindow and recenters bounds', () => {
    const initial = computeSlidingOccupancyBounds({
      cameraTarget: { x: 0, y: 0, z: 0 },
      viewerCells: [],
      faceCoords: [{ x: 500, y: 2, z: 500 }],
      defaultFloor: true,
    });

    expect(shouldRecenterWindow(initial, { x: 0, y: 0, z: 0 })).toBe(false);
    expect(shouldRecenterWindow(initial, { x: 10, y: 0, z: -10 })).toBe(false);
    expect(shouldRecenterWindow(initial, { x: 500, y: 0, z: 500 })).toBe(true);

    const recentered = computeSlidingOccupancyBounds({
      cameraTarget: { x: 500, y: 0, z: 500 },
      viewerCells: [],
      faceCoords: [{ x: 500, y: 2, z: 500 }],
      defaultFloor: true,
    });

    expect(recentered.min.x).toBe(436);
    expect(recentered.max.x).toBe(564);
    expect(recentered.min.z).toBe(436);
    expect(recentered.max.z).toBe(564);
    expect(recentered.min.y).toBeLessThanOrEqual(0);
    expect(recentered.max.y).toBeGreaterThanOrEqual(2);
    expect(shouldRecenterWindow(recentered, { x: 500, y: 0, z: 500 })).toBe(false);
  });

  test('shouldRecenterWindow respects XZ margin and vertical Y bounds', () => {
    const bounds: WindowBounds3D = {
      min: { x: -64, y: 0, z: -64 },
      max: { x: 64, y: 4, z: 64 },
    };

    expect(shouldRecenterWindow(bounds, { x: 40, y: 2, z: -40 }, 24)).toBe(false);
    expect(shouldRecenterWindow(bounds, { x: 41, y: 2, z: 0 }, 24)).toBe(true);
    expect(shouldRecenterWindow(bounds, { x: 0, y: 2, z: -41 }, 24)).toBe(true);
    expect(shouldRecenterWindow(bounds, { x: 0, y: -1, z: 0 }, 24)).toBe(true);
    expect(shouldRecenterWindow(bounds, { x: 0, y: 5, z: 0 }, 24)).toBe(true);
  });

  test('shouldRecenterWindowXZ ignores activeY != 0 for the Y=0 default-floor window while checking XZ margins', () => {
    const floorWindow = computeDefaultFloorWindow({ x: 0, y: 0, z: 0 });
    expect(
      shouldRecenterWindowXZ(floorWindow, { x: 0, y: -3, z: 0 }, DEFAULT_FLOOR_RECENTER_MARGIN_XZ)
    ).toBe(false);
    expect(
      shouldRecenterWindowXZ(floorWindow, { x: 12, y: 50, z: -12 }, DEFAULT_FLOOR_RECENTER_MARGIN_XZ)
    ).toBe(false);
    expect(
      shouldRecenterWindowXZ(floorWindow, { x: 13, y: 0, z: 0 }, DEFAULT_FLOOR_RECENTER_MARGIN_XZ)
    ).toBe(true);
    expect(
      shouldRecenterWindowXZ(floorWindow, { x: 0, y: 2, z: -13 }, DEFAULT_FLOOR_RECENTER_MARGIN_XZ)
    ).toBe(true);
  });

  test('computeDefaultFloorWindow spans generous +-36 XZ around camera target at Y=0', () => {
    const floorWindow = computeDefaultFloorWindow({ x: 10, y: 3, z: -5 });
    expect(floorWindow).toEqual({
      min: { x: 10 - DEFAULT_FLOOR_HALF_SPAN_XZ, y: 0, z: -5 - DEFAULT_FLOOR_HALF_SPAN_XZ },
      max: { x: 10 + DEFAULT_FLOOR_HALF_SPAN_XZ, y: 0, z: -5 + DEFAULT_FLOOR_HALF_SPAN_XZ },
    });
  });

  test('default floor inner window + non-overlapping skirt covers every Y=0 frustum corner at zoom=65, pitch=28°, aspect=16/9 for square3d and hex3d', () => {
    const pointInRect = (rect: WorldRectXZ, x: number, z: number, eps = 1e-6) =>
      x >= rect.minX - eps && x <= rect.maxX + eps && z >= rect.minZ - eps && z <= rect.maxZ + eps;
    const rectsOverlap = (a: WorldRectXZ, b: WorldRectXZ) =>
      a.minX < b.maxX && a.maxX > b.minX && a.minZ < b.maxZ && a.maxZ > b.minZ;

    const gridTypes = ['square3d', 'hex3d'] as const;
    const yaws = [0, 35, 45, 90, 135, 180, 270];
    const ndcCorners: ReadonlyArray<readonly [number, number]> = [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
      [0, 1],
    ];

    for (const gridType of gridTypes) {
      const innerRect = computeDefaultFloorWorldRect(
        gridType,
        { x: 0, y: 0, z: 0 },
        DEFAULT_FLOOR_HALF_SPAN_XZ
      );
      const skirts = computeDefaultFloorSkirtRects(innerRect, DEFAULT_FLOOR_SKIRT_HALF_SPAN_XZ);
      expect(skirts).toHaveLength(4);

      // Skirt strips must never overlap innerRect (keeping Y=0 holes open black voids) or each other
      for (let i = 0; i < skirts.length; i++) {
        expect(rectsOverlap(innerRect, skirts[i])).toBe(false);
        for (let j = i + 1; j < skirts.length; j++) {
          expect(rectsOverlap(skirts[i], skirts[j])).toBe(false);
        }
      }

      const camCtrl = new CameraController3D(16 / 9);
      const targetX = (innerRect.minX + innerRect.maxX) * 0.5;
      const targetZ = (innerRect.minZ + innerRect.maxZ) * 0.5;

      for (const yawDeg of yaws) {
        camCtrl.applyConfig({
          mode: 'diablo-persp',
          fov: 32,
          pitchDeg: 28,
          yawDeg,
          zoom: 65,
          target: { x: targetX, y: 0.5, z: targetZ },
        });
        const cam = camCtrl.perspectiveCamera;
        cam.updateMatrixWorld(true);

        // Compute world ray through each frustum corner and intersect Y = 0
        for (const [ndcX, ndcY] of ndcCorners) {
          const near = cam.position.clone();
          const farPoint = near.clone();
          // Use unproject via Vector3 clone created from existing camera position
          const pNear = near.set(ndcX, ndcY, -1).unproject(cam);
          const pFar = farPoint.set(ndcX, ndcY, 1).unproject(cam);
          const dir = pFar.sub(pNear);
          expect(dir.y).toBeLessThan(0);
          const t = -pNear.y / dir.y;
          const hitX = pNear.x + dir.x * t;
          const hitZ = pNear.z + dir.z * t;

          const covered =
            pointInRect(innerRect, hitX, hitZ) ||
            skirts.some((s) => pointInRect(s, hitX, hitZ));
          expect(covered).toBe(true);
        }
      }
    }
  });

  test('hex3d default floor cells cover every edge and corner of innerRect and support world-space recentering', () => {
    const innerRect = computeDefaultFloorWorldRect(
      'hex3d',
      { x: 4, y: 0, z: -3 },
      DEFAULT_FLOOR_HALF_SPAN_XZ
    );
    const hexCells = computeHexFloorCellsInWorldRect(innerRect, HEX_DEFAULT_FLOOR_PAD_WORLD);
    const keySet = new Set(hexCells.map((c) => `${c.x},${c.z}`));

    for (let i = 0; i <= 10; i++) {
      const t = i / 10;
      const x = innerRect.minX + (innerRect.maxX - innerRect.minX) * t;
      const z = innerRect.minZ + (innerRect.maxZ - innerRect.minZ) * t;
      const borderPoints: ReadonlyArray<readonly [number, number]> = [
        [x, innerRect.minZ],
        [x, innerRect.maxZ],
        [innerRect.minX, z],
        [innerRect.maxX, z],
      ];
      for (const [px, pz] of borderPoints) {
        const cell = worldToCellCoord('hex3d', px, 0, pz);
        expect(keySet.has(`${cell.x},${cell.z}`)).toBe(true);
        expect(isCoordInDefaultFloorRect('hex3d', cell, innerRect)).toBe(true);
      }
    }

    const cx = (innerRect.minX + innerRect.maxX) * 0.5;
    const cz = (innerRect.minZ + innerRect.maxZ) * 0.5;
    expect(shouldRecenterWorldRectXZ(innerRect, { x: cx, z: cz })).toBe(false);
    expect(
      shouldRecenterWorldRectXZ(innerRect, { x: innerRect.minX + DEFAULT_FLOOR_RECENTER_MARGIN_XZ - 0.1, z: cz })
    ).toBe(true);
  });

  test('buildVisibleFacePlacements populates Y=0 implicit floors, omits absent holes, and preserves coloured explicit Y=0 overlays', () => {
    const windowBounds: WindowBounds3D = {
      min: { x: -4, y: -1, z: -4 },
      max: { x: 4, y: 3, z: 4 },
    };
    const defaultFloorWindow: WindowBounds3D = {
      min: { x: -1, y: 0, z: -1 },
      max: { x: 1, y: 0, z: 1 },
    };

    const faces: IFace3D[] = [
      // Hole punched in Y=0 default floor at (0, 0, 0)
      { position: { x: 0, y: 0, z: 0, face: 'floor' }, colour: 0, kind: 'absent' },
      // Coloured explicit Y=0 floor overlay at (1, 0, 0)
      { position: { x: 1, y: 0, z: 0, face: 'floor' }, colour: 3, kind: 'solid' },
      // Solid wall inside windowBounds
      { position: { x: -2, y: 0, z: 1, face: 'f0' }, colour: 2, kind: 'solid' },
      // Distant wall outside windowBounds (must be excluded)
      { position: { x: 50, y: 0, z: 50, face: 'f1' }, colour: 1, kind: 'solid' },
    ];

    const placements = buildVisibleFacePlacements(
      faces,
      { defaultFloor: true },
      windowBounds,
      defaultFloorWindow
    );

    const floorAt = (x: number, z: number) =>
      placements.filter(
        (p) => p.channel === 'floor' && p.coord.x === x && p.coord.y === 0 && p.coord.z === z
      );

    // 3x3 = 9 cells minus 1 absent hole = 8 Y=0 floor placements
    const y0Floors = placements.filter((p) => p.channel === 'floor' && p.coord.y === 0);
    expect(y0Floors).toHaveLength(8);

    // Hole omitted completely
    expect(floorAt(0, 0)).toHaveLength(0);

    // Coloured explicit Y=0 overlay preserved once with colourIndex 3
    expect(floorAt(1, 0)).toEqual([
      { coord: { x: 1, y: 0, z: 0 }, channel: 'floor', occupancy: 1, colourIndex: 3 },
    ]);

    // Implicit Y=0 tile populated with occupancy 1
    expect(floorAt(-1, -1)).toEqual([
      { coord: { x: -1, y: 0, z: -1 }, channel: 'floor', occupancy: 1 },
    ]);

    // In-bounds wall included; out-of-bounds wall excluded
    expect(placements).toContainEqual({
      coord: { x: -2, y: 0, z: 1 },
      channel: 'f0',
      occupancy: 1,
      colourIndex: 2,
    });
    expect(placements.some((p) => p.coord.x === 50)).toBe(false);
  });

  test('buildVisibleFacePlacements omits implicit Y=0 floors when defaultFloor is false', () => {
    const windowBounds: WindowBounds3D = {
      min: { x: -2, y: 0, z: -2 },
      max: { x: 2, y: 2, z: 2 },
    };
    const defaultFloorWindow: WindowBounds3D = {
      min: { x: -1, y: 0, z: -1 },
      max: { x: 1, y: 0, z: 1 },
    };
    const faces: IFace3D[] = [
      { position: { x: 0, y: 0, z: 0, face: 'floor' }, colour: 4, kind: 'solid' },
    ];

    const placements = buildVisibleFacePlacements(
      faces,
      { defaultFloor: false },
      windowBounds,
      defaultFloorWindow
    );

    expect(placements).toEqual([
      { coord: { x: 0, y: 0, z: 0 }, channel: 'floor', occupancy: 1, colourIndex: 4 },
    ]);
  });

  test('buildOccupancyFacePlacements retains explicit absent holes and +1 positive-boundary faces for OccupancyGrid3D', () => {
    const windowBounds: WindowBounds3D = {
      min: { x: -2, y: -1, z: -2 },
      max: { x: 2, y: 2, z: 2 },
    };
    const faces: IFace3D[] = [
      { position: { x: 0, y: 0, z: 0, face: 'floor' }, colour: 0, kind: 'absent' },
      { position: { x: 1, y: 0, z: 0, face: 'f0' }, colour: 2, kind: 'solid' },
      // Canonical X- wall bounding the positive side of cell x=2 lives at x=3 (max.x + 1)
      { position: { x: 3, y: 0, z: 0, face: 'f0' }, colour: 2, kind: 'solid' },
      { position: { x: 4, y: 0, z: 0, face: 'f0' }, colour: 2, kind: 'solid' },
      { position: { x: 99, y: 0, z: 0, face: 'f0' }, colour: 2, kind: 'solid' },
    ];

    const placements = buildOccupancyFacePlacements(faces, windowBounds);
    expect(placements).toEqual([
      { coord: { x: 0, y: 0, z: 0 }, channel: 'floor', occupancy: 0, colourIndex: 0 },
      { coord: { x: 1, y: 0, z: 0 }, channel: 'f0', occupancy: 1, colourIndex: 2 },
      { coord: { x: 3, y: 0, z: 0 }, channel: 'f0', occupancy: 1, colourIndex: 2 },
    ]);
  });

  test('shouldExpandOccupancyY returns true only when desired extends below min.y or above max.y', () => {
    const initial: WindowBounds3D = {
      min: { x: -64, y: 0, z: -64 },
      max: { x: 64, y: 0, z: 64 },
    };
    const expandedUp = computeSlidingOccupancyBounds({
      cameraTarget: { x: 0, y: 0, z: 0 },
      viewerCells: [],
      faceCoords: [
        { x: 2, y: 1, z: 0 },
        { x: -1, y: 1, z: 0 },
      ],
      defaultFloor: true,
    });
    const expandedDown = computeSlidingOccupancyBounds({
      cameraTarget: { x: 0, y: 0, z: 0 },
      viewerCells: [],
      faceCoords: [{ x: 0, y: -2, z: 0 }],
      defaultFloor: true,
    });

    expect(shouldExpandOccupancyY(initial, initial)).toBe(false);
    expect(shouldExpandOccupancyY(initial, expandedUp)).toBe(true);
    expect(shouldExpandOccupancyY(initial, expandedDown)).toBe(true);
    expect(shouldExpandOccupancyY(expandedUp, initial)).toBe(false);
  });
});
