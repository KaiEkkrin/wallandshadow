import { describe, expect, test } from 'vitest';
import type { IFace3D } from '@wallandshadow/shared';
import { OccupancyGrid3D } from '../src/models/three3d/occupancyGrid3d';
import {
  buildOccupancyFacePlacements,
  buildVisibleFacePlacements,
  computeDefaultFloorWindow,
  computeSlidingOccupancyBounds,
  shouldExpandOccupancyY,
  shouldRecenterWindow,
  shouldRecenterWindowXZ,
  type WindowBounds3D,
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
    expect(shouldRecenterWindowXZ(floorWindow, { x: 0, y: -3, z: 0 }, 30)).toBe(false);
    expect(shouldRecenterWindowXZ(floorWindow, { x: 5, y: 2, z: -5 }, 30)).toBe(false);
    expect(shouldRecenterWindowXZ(floorWindow, { x: 6, y: 50, z: -6 }, 30)).toBe(false);
    expect(shouldRecenterWindowXZ(floorWindow, { x: 7, y: 0, z: 0 }, 30)).toBe(true);
    expect(shouldRecenterWindowXZ(floorWindow, { x: 0, y: 2, z: -7 }, 30)).toBe(true);
  });

  test('computeDefaultFloorWindow spans generous +-36 XZ around camera target at Y=0', () => {
    const floorWindow = computeDefaultFloorWindow({ x: 10, y: 3, z: -5 });
    expect(floorWindow).toEqual({
      min: { x: -26, y: 0, z: -41 },
      max: { x: 46, y: 0, z: 31 },
    });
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

  test('buildOccupancyFacePlacements retains explicit absent holes as occupancy 0 for OccupancyGrid3D', () => {
    const windowBounds: WindowBounds3D = {
      min: { x: -2, y: -1, z: -2 },
      max: { x: 2, y: 2, z: 2 },
    };
    const faces: IFace3D[] = [
      { position: { x: 0, y: 0, z: 0, face: 'floor' }, colour: 0, kind: 'absent' },
      { position: { x: 1, y: 0, z: 0, face: 'f0' }, colour: 2, kind: 'solid' },
      { position: { x: 99, y: 0, z: 0, face: 'f0' }, colour: 2, kind: 'solid' },
    ];

    const placements = buildOccupancyFacePlacements(faces, windowBounds);
    expect(placements).toEqual([
      { coord: { x: 0, y: 0, z: 0 }, channel: 'floor', occupancy: 0, colourIndex: 0 },
      { coord: { x: 1, y: 0, z: 0 }, channel: 'f0', occupancy: 1, colourIndex: 2 },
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
