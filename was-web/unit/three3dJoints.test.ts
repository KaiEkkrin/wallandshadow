import { describe, expect, it } from 'vitest';

import {
  HALF_THICKNESS,
  HEX_FLOOR_RADIUS,
  HEX_PANEL_WIDTH,
  HEX_VERTEX_TRI_RADIUS,
  INNER_SPAN,
  buildNonOverlappingGeometry,
} from '../src/models/three3d/geometryBuilder3d';
import { WALL_THICKNESS } from '../src/models/three3d/grid3d';
import { OccupancyGrid3D } from '../src/models/three3d/occupancyGrid3d';
import { buildSandboxScene } from '../src/models/three3d/sandboxScenes';
import { FacePlacement3D } from '../src/models/three3d/types';

interface Aabb3 {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

function boxToAabb(center: { x: number; y: number; z: number }, scale: readonly [number, number, number], yawRad: number): Aabb3 {
  // For axis-aligned square3d boxes (yaw is 0 or pi/2), rotate X/Z extents cleanly
  const isRotated90 = Math.abs(Math.sin(yawRad)) > 0.5;
  const sx = isRotated90 ? scale[2] : scale[0];
  const sy = scale[1];
  const sz = isRotated90 ? scale[0] : scale[2];
  return {
    minX: center.x - sx * 0.5,
    maxX: center.x + sx * 0.5,
    minY: center.y - sy * 0.5,
    maxY: center.y + sy * 0.5,
    minZ: center.z - sz * 0.5,
    maxZ: center.z + sz * 0.5,
  };
}

function overlapVolume(a: Aabb3, b: Aabb3): number {
  const ox = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
  const oy = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
  const oz = Math.min(a.maxZ, b.maxZ) - Math.max(a.minZ, b.minZ);
  if (ox <= 1e-6 || oy <= 1e-6 || oz <= 1e-6) return 0;
  return ox * oy * oz;
}

function assertNoSquareOverlaps(faces: readonly FacePlacement3D[], defaultFloor: boolean): void {
  const grid = new OccupancyGrid3D(
    'square3d',
    defaultFloor,
    { x: -2, y: -1, z: -2 },
    { x: 2, y: 2, z: 2 },
    faces
  );
  const geom = buildNonOverlappingGeometry(grid, { x: 2, y: 2, z: 2 }, faces);

  const allBoxes: Aabb3[] = [];
  for (const w of geom.wallPanels) {
    allBoxes.push(boxToAabb(w.center, w.scale, w.yawRad));
  }
  for (const w of geom.translucentWallPanels) {
    allBoxes.push(boxToAabb(w.center, w.scale, w.yawRad));
  }
  for (const f of geom.floorPanels) {
    allBoxes.push(boxToAabb(f.center, [INNER_SPAN, WALL_THICKNESS, INNER_SPAN], 0));
  }
  for (const j of geom.wallBoxJoints) {
    allBoxes.push(boxToAabb(j.center, j.scale, j.yawRad));
  }
  for (const j of geom.floorBoxJoints) {
    allBoxes.push(boxToAabb(j.center, j.scale, j.yawRad));
  }

  for (let i = 0; i < allBoxes.length; i++) {
    for (let j = i + 1; j < allBoxes.length; j++) {
      expect(overlapVolume(allBoxes[i], allBoxes[j])).toBe(0);
    }
  }
  grid.dispose();
}

describe('Non-overlapping 3D wall & floor geometry decomposition', () => {
  it('enumerates all 16 vertical-edge wall subsets in square3d with zero overlap and exact joint emission', () => {
    // The 4 vertical walls incident to vertical edge (0, 0, 0) [x=0, z=0, y in 0..1]
    const incident: readonly FacePlacement3D[] = [
      { coord: { x: 0, y: 0, z: 0 }, channel: 'f0', occupancy: 1 },
      { coord: { x: 0, y: 0, z: -1 }, channel: 'f0', occupancy: 1 },
      { coord: { x: 0, y: 0, z: 0 }, channel: 'f1', occupancy: 1 },
      { coord: { x: -1, y: 0, z: 0 }, channel: 'f1', occupancy: 1 },
    ];

    for (let mask = 0; mask < 16; mask++) {
      const subset: FacePlacement3D[] = [];
      for (let b = 0; b < 4; b++) {
        if ((mask & (1 << b)) !== 0) subset.push(incident[b]);
      }

      const grid = new OccupancyGrid3D(
        'square3d',
        false,
        { x: -2, y: 0, z: -2 },
        { x: 2, y: 1, z: 2 },
        subset
      );
      const geom = buildNonOverlappingGeometry(grid, { x: 2, y: 1, z: 2 }, subset);

      const centerPost = geom.wallBoxJoints.filter(
        (j) =>
          Math.abs(j.center.x - 0) < 1e-6 &&
          Math.abs(j.center.y - 0.5) < 1e-6 &&
          Math.abs(j.center.z - 0) < 1e-6
      );
      expect(centerPost).toHaveLength(mask === 0 ? 0 : 1);
      grid.dispose();

      assertNoSquareOverlaps(subset, false);
    }
  });

  it('enumerates all 16 horizontal-edge subsets (walls + floors) in square3d with Y-level isolation and zero overlap', () => {
    // The 4 faces incident to horizontal X-edge at (x in 0..1, y=0, z=0):
    // bit 0: upper wall (y=0), bit 1: lower wall (y=-1), bit 2: floor front, bit 3: floor back
    const incident: readonly FacePlacement3D[] = [
      { coord: { x: 0, y: 0, z: 0 }, channel: 'f1', occupancy: 1 },
      { coord: { x: 0, y: -1, z: 0 }, channel: 'f1', occupancy: 1 },
      { coord: { x: 0, y: 0, z: 0 }, channel: 'floor', occupancy: 1 },
      { coord: { x: 0, y: 0, z: -1 }, channel: 'floor', occupancy: 1 },
    ];

    for (let mask = 0; mask < 16; mask++) {
      const subset: FacePlacement3D[] = [];
      for (let b = 0; b < 4; b++) {
        if ((mask & (1 << b)) !== 0) subset.push(incident[b]);
      }

      const grid = new OccupancyGrid3D(
        'square3d',
        false,
        { x: -2, y: -1, z: -2 },
        { x: 2, y: 1, z: 2 },
        subset
      );
      const geom = buildNonOverlappingGeometry(grid, { x: 2, y: 1, z: 2 }, subset);

      const hasUpperWall = (mask & 0b0001) !== 0;
      const hasLowerWall = (mask & 0b0010) !== 0;
      const hasFloor = (mask & 0b1100) !== 0;

      const atEdge = (list: typeof geom.wallBoxJoints) =>
        list.filter(
          (j) =>
            Math.abs(j.center.x - 0.5) < 1e-6 &&
            Math.abs(j.center.z - 0) < 1e-6 &&
            Math.abs(j.center.y) <= HALF_THICKNESS
        );

      const wallPieces = atEdge(geom.wallBoxJoints);
      const floorPieces = atEdge(geom.floorBoxJoints);

      // Key semantic isolation invariant:
      // - Upper surface (y > 0) MUST be floor-colored whenever a floor exists and NO upper wall exists,
      //   even when a lower wall is directly underneath!
      if (hasFloor && !hasUpperWall && hasLowerWall) {
        expect(floorPieces.some((p) => p.center.y > 0)).toBe(true);
        expect(wallPieces.some((p) => p.center.y > 0)).toBe(false);
        expect(wallPieces.some((p) => p.center.y < 0)).toBe(true);
      }
      // - Lower surface / ceiling underside (y < 0) MUST be floor-colored whenever a floor exists
      //   and NO lower wall exists, even when an upper wall stands directly on top!
      if (hasFloor && hasUpperWall && !hasLowerWall) {
        expect(floorPieces.some((p) => p.center.y < 0)).toBe(true);
        expect(wallPieces.some((p) => p.center.y < 0)).toBe(false);
        expect(wallPieces.some((p) => p.center.y > 0)).toBe(true);
      }
      if (!hasUpperWall && !hasLowerWall && !hasFloor) {
        expect(wallPieces).toHaveLength(0);
        expect(floorPieces).toHaveLength(0);
      }

      grid.dispose();
      assertNoSquareOverlaps(subset, false);
    }
  });

  it('fills 3D square corners cleanly where vertical walls and floors meet with zero overlap', () => {
    // Complex 3D junction: 2 vertical walls + floor at Y=0 + stacked wall + balcony floor at Y=1
    const complexFaces: FacePlacement3D[] = [
      { coord: { x: 0, y: 0, z: 0 }, channel: 'f0', occupancy: 1 },
      { coord: { x: 0, y: 0, z: 0 }, channel: 'f1', occupancy: 1 },
      { coord: { x: 0, y: 1, z: 0 }, channel: 'f0', occupancy: 1 },
      { coord: { x: 0, y: 1, z: 0 }, channel: 'floor', occupancy: 1 },
      { coord: { x: -1, y: 0, z: -1 }, channel: 'floor', occupancy: 0 }, // hole in Y=0
    ];
    assertNoSquareOverlaps(complexFaces, true);

    // Also test the entire square-rooms preset has zero 3D box overlaps!
    const def = buildSandboxScene('square-rooms');
    const grid = new OccupancyGrid3D(def.gridType, def.defaultFloor, def.boundsMin, def.boundsMax, def.faces);
    const geom = buildNonOverlappingGeometry(grid, def.boundsMax, def.faces);
    const allBoxes: Aabb3[] = [
      ...geom.wallPanels.map((w) => boxToAabb(w.center, w.scale, w.yawRad)),
      ...geom.floorPanels.map((f) => boxToAabb(f.center, [INNER_SPAN, WALL_THICKNESS, INNER_SPAN], 0)),
      ...geom.wallBoxJoints.map((j) => boxToAabb(j.center, j.scale, j.yawRad)),
      ...geom.floorBoxJoints.map((j) => boxToAabb(j.center, j.scale, j.yawRad)),
    ];
    for (let i = 0; i < allBoxes.length; i++) {
      for (let j = i + 1; j < allBoxes.length; j++) {
        expect(overlapVolume(allBoxes[i], allBoxes[j])).toBe(0);
      }
    }
    grid.dispose();
  });

  it('enumerates all 8 hex3d vertical-vertex wall subsets with flush equilateral-triangle joint math', () => {
    // Verify the exact geometric flush identity between hex wall panel, hex floor tile, and triangle vertex joint:
    // Flat side of equilateral triangle (circumradius = t / sqrt(3)) has:
    //   apothem (distance from vertex along edge) = r * cos(60°) = t / (2 * sqrt(3)) = h / sqrt(3)
    //   side length = 2 * r * sin(60°) = t = WALL_THICKNESS
    const triApothem = HEX_VERTEX_TRI_RADIUS * 0.5;
    const triSideLength = HEX_VERTEX_TRI_RADIUS * Math.sqrt(3);
    expect(triSideLength).toBeCloseTo(WALL_THICKNESS, 10);
    // Inset panel width + 2 * triApothem == full hex edge length (1 / sqrt(3))
    expect(HEX_PANEL_WIDTH + 2 * triApothem).toBeCloseTo(1 / Math.sqrt(3), 10);
    // Inset hex floor flat-to-flat apothem + HALF_THICKNESS == 0.5 (exact cell apothem)
    expect(HEX_FLOOR_RADIUS * (Math.sqrt(3) / 2) + HALF_THICKNESS).toBeCloseTo(0.5, 10);

    // Enumerate all 8 subsets of the 3 walls meeting at V_A(0, 0):
    // f0(0,0), f1(0,0), f2(1,0)
    const incident: readonly FacePlacement3D[] = [
      { coord: { x: 0, y: 0, z: 0 }, channel: 'f0', occupancy: 1 },
      { coord: { x: 0, y: 0, z: 0 }, channel: 'f1', occupancy: 1 },
      { coord: { x: 1, y: 0, z: 0 }, channel: 'f2', occupancy: 1 },
    ];
    const vaX = 0.5;
    const vaZ = 0.5 / Math.sqrt(3);

    for (let mask = 0; mask < 8; mask++) {
      const subset: FacePlacement3D[] = [];
      for (let b = 0; b < 3; b++) {
        if ((mask & (1 << b)) !== 0) subset.push(incident[b]);
      }

      const grid = new OccupancyGrid3D(
        'hex3d',
        false,
        { x: -2, y: 0, z: -2 },
        { x: 2, y: 1, z: 2 },
        subset
      );
      const geom = buildNonOverlappingGeometry(grid, { x: 2, y: 1, z: 2 }, subset);

      const vaPost = geom.wallTriJoints.filter(
        (j) =>
          Math.abs(j.center.x - vaX) < 1e-6 &&
          Math.abs(j.center.y - 0.5) < 1e-6 &&
          Math.abs(j.center.z - vaZ) < 1e-6 &&
          Math.abs(j.height - INNER_SPAN) < 1e-6
      );
      expect(vaPost).toHaveLength(mask === 0 ? 0 : 1);
      grid.dispose();
    }
  });
});
