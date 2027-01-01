import { describe, expect, it } from 'vitest';

import {
  HALF_THICKNESS,
  HEX_FLOOR_RADIUS,
  HEX_PANEL_WIDTH,
  HEX_VERTEX_TRI_RADIUS,
  INNER_SPAN,
  NonOverlappingMapGeometry,
  buildNonOverlappingGeometry,
  buildNonOverlappingGeometrySparse,
} from '../src/models/three3d/geometryBuilder3d';
import { WALL_THICKNESS } from '../src/models/three3d/grid3d';
import { OccupancyGrid3D } from '../src/models/three3d/occupancyGrid3d';
import { SCENE_PRESET_IDS, buildSandboxScene } from '../src/models/three3d/sandboxScenes';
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
  for (const j of geom.translucentWallBoxJoints) {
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

  it('frames translucent (occupancy=2) walls tightly with zero overlap in square3d and hex3d', () => {
    const def = buildSandboxScene('occlusion-gauntlet');
    const grid = new OccupancyGrid3D(def.gridType, def.defaultFloor, def.boundsMin, def.boundsMax, def.faces);
    const geom = buildNonOverlappingGeometry(grid, def.boundsMax, def.faces);

    // Translucent wall at (0,0,0) f1 must have a translucent top beam at (0.5, 1.0, 0.0) and zero overlap
    expect(geom.translucentWallPanels.length).toBeGreaterThan(0);
    expect(geom.translucentWallBoxJoints.length).toBeGreaterThan(0);

    const allBoxes: Aabb3[] = [
      ...geom.wallPanels.map((w) => boxToAabb(w.center, w.scale, w.yawRad)),
      ...geom.translucentWallPanels.map((w) => boxToAabb(w.center, w.scale, w.yawRad)),
      ...geom.floorPanels.map((f) => boxToAabb(f.center, [INNER_SPAN, WALL_THICKNESS, INNER_SPAN], 0)),
      ...geom.wallBoxJoints.map((j) => boxToAabb(j.center, j.scale, j.yawRad)),
      ...geom.translucentWallBoxJoints.map((j) => boxToAabb(j.center, j.scale, j.yawRad)),
      ...geom.floorBoxJoints.map((j) => boxToAabb(j.center, j.scale, j.yawRad)),
    ];
    for (let i = 0; i < allBoxes.length; i++) {
      for (let j = i + 1; j < allBoxes.length; j++) {
        expect(overlapVolume(allBoxes[i], allBoxes[j])).toBe(0);
      }
    }
    grid.dispose();
  });

  it('proves zero 3D convex-prism interior overlap across the full hex-citadel preset via 2D XZ + Y SAT', () => {
    interface Prism2D {
      readonly minY: number;
      readonly maxY: number;
      readonly verts: readonly (readonly [number, number])[];
      readonly axes: readonly (readonly [number, number])[];
    }

    const buildAxes = (verts: readonly (readonly [number, number])[]): (readonly [number, number])[] => {
      const axes: (readonly [number, number])[] = [];
      for (let i = 0; i < verts.length; i++) {
        const [x0, z0] = verts[i];
        const [x1, z1] = verts[(i + 1) % verts.length];
        const nx = -(z1 - z0);
        const nz = x1 - x0;
        const len = Math.hypot(nx, nz);
        if (len > 1e-9) axes.push([nx / len, nz / len]);
      }
      return axes;
    };

    const boxToPrism = (
      center: { x: number; y: number; z: number },
      scale: readonly [number, number, number],
      yawRad: number
    ): Prism2D => {
      const c = Math.cos(yawRad);
      const s = Math.sin(yawRad);
      const hx = scale[0] * 0.5;
      const hz = scale[2] * 0.5;
      const local: readonly (readonly [number, number])[] = [
        [-hx, -hz],
        [hx, -hz],
        [hx, hz],
        [-hx, hz],
      ];
      // Three.js rotation around +Y: x' = x*cos + z*sin, z' = -x*sin + z*cos
      const verts = local.map(([lx, lz]) => [
        center.x + lx * c + lz * s,
        center.z - lx * s + lz * c,
      ] as const);
      return {
        minY: center.y - scale[1] * 0.5,
        maxY: center.y + scale[1] * 0.5,
        verts,
        axes: buildAxes(verts),
      };
    };

    const cylinderToPrism = (
      center: { x: number; y: number; z: number },
      radius: number,
      height: number,
      sides: number,
      yawRad: number
    ): Prism2D => {
      const c = Math.cos(yawRad);
      const s = Math.sin(yawRad);
      const verts: (readonly [number, number])[] = [];
      for (let k = 0; k < sides; k++) {
        const theta = (k / sides) * Math.PI * 2;
        const lx = radius * Math.sin(theta);
        const lz = radius * Math.cos(theta);
        verts.push([center.x + lx * c + lz * s, center.z - lx * s + lz * c]);
      }
      return {
        minY: center.y - height * 0.5,
        maxY: center.y + height * 0.5,
        verts,
        axes: buildAxes(verts),
      };
    };

    const prismsOverlap = (a: Prism2D, b: Prism2D): boolean => {
      const oy = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
      if (oy <= 1e-5) return false;
      for (const [ax, az] of [...a.axes, ...b.axes]) {
        let aMin = Infinity;
        let aMax = -Infinity;
        for (const [vx, vz] of a.verts) {
          const p = vx * ax + vz * az;
          if (p < aMin) aMin = p;
          if (p > aMax) aMax = p;
        }
        let bMin = Infinity;
        let bMax = -Infinity;
        for (const [vx, vz] of b.verts) {
          const p = vx * ax + vz * az;
          if (p < bMin) bMin = p;
          if (p > bMax) bMax = p;
        }
        if (Math.min(aMax, bMax) - Math.max(aMin, bMin) <= 1e-5) {
          return false;
        }
      }
      return true;
    };

    const def = buildSandboxScene('hex-citadel');
    const grid = new OccupancyGrid3D(def.gridType, def.defaultFloor, def.boundsMin, def.boundsMax, def.faces);
    const geom = buildNonOverlappingGeometry(grid, def.boundsMax, def.faces);

    const allPrisms: Prism2D[] = [
      ...geom.wallPanels.map((w) => boxToPrism(w.center, w.scale, w.yawRad)),
      ...geom.translucentWallPanels.map((w) => boxToPrism(w.center, w.scale, w.yawRad)),
      ...geom.wallBoxJoints.map((j) => boxToPrism(j.center, j.scale, j.yawRad)),
      ...geom.translucentWallBoxJoints.map((j) => boxToPrism(j.center, j.scale, j.yawRad)),
      ...geom.floorBoxJoints.map((j) => boxToPrism(j.center, j.scale, j.yawRad)),
      ...geom.floorPanels.map((f) => cylinderToPrism(f.center, HEX_FLOOR_RADIUS, WALL_THICKNESS, 6, 0)),
      ...geom.wallTriJoints.map((t) => cylinderToPrism(t.center, HEX_VERTEX_TRI_RADIUS, t.height, 3, t.yawRad)),
      ...geom.translucentWallTriJoints.map((t) => cylinderToPrism(t.center, HEX_VERTEX_TRI_RADIUS, t.height, 3, t.yawRad)),
      ...geom.floorTriJoints.map((t) => cylinderToPrism(t.center, HEX_VERTEX_TRI_RADIUS, t.height, 3, t.yawRad)),
    ];

    for (let i = 0; i < allPrisms.length; i++) {
      for (let j = i + 1; j < allPrisms.length; j++) {
        expect(prismsOverlap(allPrisms[i], allPrisms[j])).toBe(false);
      }
    }
    grid.dispose();
  });

  it('buildNonOverlappingGeometrySparse matches dense output on all sandbox scenes', () => {
    const round = (v: number): number => {
      const r = Math.round(v * 1e6);
      return r === 0 ? 0 : r;
    };
    const keyJoin = (parts: readonly number[]): string => parts.join(',');
    const sortByKey = <T>(items: readonly T[], toKey: (item: T) => string): readonly T[] =>
      [...items].sort((a, b) => toKey(a).localeCompare(toKey(b)));
    const canonicalizeBox = (b: NonOverlappingMapGeometry['wallPanels'][number]) => ({
      center: [round(b.center.x), round(b.center.y), round(b.center.z)],
      scale: [round(b.scale[0]), round(b.scale[1]), round(b.scale[2])],
      yawRad: round(b.yawRad),
      colourIndex: b.colourIndex,
    });
    const canonicalizeTri = (t: NonOverlappingMapGeometry['wallTriJoints'][number]) => ({
      center: [round(t.center.x), round(t.center.y), round(t.center.z)],
      height: round(t.height),
      yawRad: round(t.yawRad),
      colourIndex: t.colourIndex,
    });
    const canonicalizeFloor = (f: NonOverlappingMapGeometry['floorPanels'][number]) => ({
      coord: [f.coord.x, f.coord.y, f.coord.z],
      center: [round(f.center.x), round(f.center.y), round(f.center.z)],
      colourIndex: f.colourIndex,
    });
    const canonicalizeGeom = (g: NonOverlappingMapGeometry) => ({
      gridType: g.gridType,
      wallPanels: sortByKey(g.wallPanels.map(canonicalizeBox), (b) =>
        keyJoin([...b.center, ...b.scale, b.yawRad, b.colourIndex])
      ),
      translucentWallPanels: sortByKey(g.translucentWallPanels.map(canonicalizeBox), (b) =>
        keyJoin([...b.center, ...b.scale, b.yawRad, b.colourIndex])
      ),
      floorPanels: sortByKey(g.floorPanels.map(canonicalizeFloor), (f) =>
        keyJoin([...f.coord, ...f.center, f.colourIndex])
      ),
      wallBoxJoints: sortByKey(g.wallBoxJoints.map(canonicalizeBox), (b) =>
        keyJoin([...b.center, ...b.scale, b.yawRad, b.colourIndex])
      ),
      translucentWallBoxJoints: sortByKey(g.translucentWallBoxJoints.map(canonicalizeBox), (b) =>
        keyJoin([...b.center, ...b.scale, b.yawRad, b.colourIndex])
      ),
      floorBoxJoints: sortByKey(g.floorBoxJoints.map(canonicalizeBox), (b) =>
        keyJoin([...b.center, ...b.scale, b.yawRad, b.colourIndex])
      ),
      wallTriJoints: sortByKey(g.wallTriJoints.map(canonicalizeTri), (t) =>
        keyJoin([...t.center, t.height, t.yawRad, t.colourIndex])
      ),
      translucentWallTriJoints: sortByKey(g.translucentWallTriJoints.map(canonicalizeTri), (t) =>
        keyJoin([...t.center, t.height, t.yawRad, t.colourIndex])
      ),
      floorTriJoints: sortByKey(g.floorTriJoints.map(canonicalizeTri), (t) =>
        keyJoin([...t.center, t.height, t.yawRad, t.colourIndex])
      ),
    });

    for (const id of SCENE_PRESET_IDS) {
      const def = buildSandboxScene(id);
      const solidFaces = def.faces.filter((f) => f.occupancy !== 0);
      const grid = new OccupancyGrid3D(def.gridType, false, def.boundsMin, def.boundsMax, solidFaces);
      const dense = buildNonOverlappingGeometry(grid, def.boundsMax, solidFaces);
      const sparse = buildNonOverlappingGeometrySparse(def.gridType, solidFaces, {
        hexMaxFloorRadius: Math.max(Math.abs(def.boundsMax.x) - 1, 5),
        squareMaxFloorXZ: { x: def.boundsMax.x, z: def.boundsMax.z },
      });
      expect(canonicalizeGeom(sparse)).toEqual(canonicalizeGeom(dense));
      grid.dispose();
    }

    // Also compare sparse against the genuine dense path (defaultFloor=true) with materialized Y=0 floors
    for (const id of ['square-rooms', 'hex-citadel', 'occlusion-gauntlet'] as const) {
      const def = buildSandboxScene(id);
      const grid = new OccupancyGrid3D(def.gridType, true, def.boundsMin, def.boundsMax, def.faces);
      const dense = buildNonOverlappingGeometry(grid, def.boundsMax, def.faces);
      const materializedFloors: FacePlacement3D[] = [];
      for (let z = grid.minZ; z < grid.minZ + grid.sizeZ; z++) {
        for (let x = grid.minX; x < grid.minX + grid.sizeX; x++) {
          if (grid.getFace({ x, y: 0, z }, 'floor') === 1) {
            materializedFloors.push({ coord: { x, y: 0, z }, channel: 'floor', occupancy: 1 });
          }
        }
      }
      const sparseFaces: FacePlacement3D[] = [...materializedFloors, ...def.faces];
      const sparse = buildNonOverlappingGeometrySparse(def.gridType, sparseFaces, {
        hexMaxFloorRadius: Math.max(Math.abs(def.boundsMax.x) - 1, 5),
        squareMaxFloorXZ: { x: def.boundsMax.x, z: def.boundsMax.z },
      });
      expect(canonicalizeGeom(sparse)).toEqual(canonicalizeGeom(dense));
      grid.dispose();
    }
  });

  it('buildNonOverlappingGeometrySparse handles wide-span walls and omitted floor bounds without dense allocation', () => {
    const faces: FacePlacement3D[] = [
      { coord: { x: -60, y: 0, z: -60 }, channel: 'f0', occupancy: 1, colourIndex: 1 },
      { coord: { x: 60, y: 4, z: 60 }, channel: 'f1', occupancy: 1, colourIndex: 2 },
    ];
    const geom = buildNonOverlappingGeometrySparse('square3d', faces);

    // Each isolated wall emits:
    // - 1 wall panel
    // - 2 vertical Y-edge joints
    // - 2 horizontal edge joints (bottom & top)
    // - 4 corner cubes
    expect(geom.wallPanels).toHaveLength(2);
    expect(geom.wallBoxJoints).toHaveLength(16);
    expect(geom.translucentWallPanels).toHaveLength(0);
    expect(geom.translucentWallBoxJoints).toHaveLength(0);
    expect(geom.floorPanels).toHaveLength(0);
    expect(geom.floorBoxJoints).toHaveLength(0);
    expect(geom.wallTriJoints).toHaveLength(0);
    expect(geom.translucentWallTriJoints).toHaveLength(0);
    expect(geom.floorTriJoints).toHaveLength(0);

    // Verify last-write-wins (including clearing via occupancy=0) and unbounded floors when options are omitted
    const wideFloorFaces: FacePlacement3D[] = [
      { coord: { x: 50, y: 0, z: 50 }, channel: 'floor', occupancy: 1, colourIndex: 3 },
      { coord: { x: 50, y: 0, z: 50 }, channel: 'f0', occupancy: 1, colourIndex: 1 },
      { coord: { x: 50, y: 0, z: 50 }, channel: 'f0', occupancy: 0 },
      { coord: { x: 50, y: 0, z: 50 }, channel: 'floor', occupancy: 1, colourIndex: 4 },
    ];
    const floorGeom = buildNonOverlappingGeometrySparse('square3d', wideFloorFaces);
    expect(floorGeom.wallPanels).toHaveLength(0);
    expect(floorGeom.wallBoxJoints).toHaveLength(0);
    expect(floorGeom.floorPanels).toHaveLength(1);
    expect(floorGeom.floorPanels[0].colourIndex).toBe(4);
    // 1 floor emits 4 horizontal seam strips + 4 corner cubes
    expect(floorGeom.floorBoxJoints).toHaveLength(8);
  });
});
