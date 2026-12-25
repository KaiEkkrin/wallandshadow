import {
  CanonicalFaceChannel,
  FacePlacement3D,
  GridCoord3D,
  GridType3D,
} from './types';
import {
  CELL_HEIGHT,
  HALF_SQRT3,
  HEX_RADIUS,
  INV_SQRT3,
  WALL_THICKNESS,
  WorldPoint3D,
  floorFaceCenter,
  verticalFaceTransform,
} from './grid3d';
import { OccupancyGrid3D } from './occupancyGrid3d';

export interface BoxInstanceTransform {
  readonly center: WorldPoint3D;
  readonly scale: readonly [number, number, number];
  readonly yawRad: number;
  readonly colourIndex: number;
}

export interface HexTriInstanceTransform {
  readonly center: WorldPoint3D;
  readonly height: number;
  readonly yawRad: number;
  readonly colourIndex: number;
}

export interface FloorPanelInstance {
  readonly coord: GridCoord3D;
  readonly center: WorldPoint3D;
  readonly colourIndex: number;
}

export interface NonOverlappingMapGeometry {
  readonly gridType: GridType3D;
  /** Inset vertical solid wall panels: (W, 1-t, t) — strictly disjoint from all edges & floors */
  readonly wallPanels: readonly BoxInstanceTransform[];
  /** Inset vertical translucent (occupancy=2) wall panels: (W, 1-t, t) */
  readonly translucentWallPanels: readonly BoxInstanceTransform[];
  /** Inset horizontal floor panels: square (1-t, t, 1-t) or hex (R_floor, t) */
  readonly floorPanels: readonly FloorPanelInstance[];
  /** Wall-colored box joints: square edge strips & corners, or hex horizontal edge beams touching a wall */
  readonly wallBoxJoints: readonly BoxInstanceTransform[];
  /** Floor-only box joints: square floor seams/corners, or hex horizontal floor seams with no incident wall */
  readonly floorBoxJoints: readonly BoxInstanceTransform[];
  /** Hex-only equilateral-triangle prism vertical posts & wall-touching 3D corner nodes */
  readonly wallTriJoints: readonly HexTriInstanceTransform[];
  /** Hex-only equilateral-triangle prism floor-only 3D corner nodes */
  readonly floorTriJoints: readonly HexTriInstanceTransform[];
}

export const HALF_THICKNESS = WALL_THICKNESS * 0.5;
export const INNER_SPAN = CELL_HEIGHT - WALL_THICKNESS;
export const HEX_PANEL_WIDTH = INNER_SPAN * HEX_RADIUS;
export const HEX_FLOOR_RADIUS = INNER_SPAN * HEX_RADIUS;
/** Circumradius of the exact equilateral-triangle joint prism at every hex vertex: 2h / sqrt(3) = t / sqrt(3) */
export const HEX_VERTEX_TRI_RADIUS = WALL_THICKNESS * INV_SQRT3;

function faceKey(x: number, y: number, z: number, ch: CanonicalFaceChannel): string {
  return `${x},${y},${z}:${ch}`;
}

/**
 * Builds a mathematically disjoint (zero-overlap, zero-gap) panel + edge + corner
 * instance decomposition of a 3D map for either `square3d` or `hex3d`.
 *
 * - **`square3d`**: Cartesian partition of ℝ³ into `J_k = [k-h, k+h]` and `I_k = (k+h, k+1-h)`.
 *   Covers all 15 non-empty edge subsets per grid edge and all 4,095 non-empty 3D corner
 *   subsets per grid vertex with zero overlapping volume and zero corner pinholes.
 * - **`hex3d`**: Inset pointy-top hex panels (`R' = (1-t)/√3`), inset vertical wall panels
 *   (`W = (1-t)/√3`), horizontal edge beams (`W × t × t`), and exact equilateral-triangle
 *   vertex prisms (`r = t/√3`) across both vertex sublattices (`V_A` yaw=0, `V_B` yaw=π).
 *   Covers all 7 vertical-vertex wall subsets, all 15 horizontal-edge subsets, and all
 *   511 3D hex-corner subsets with zero overlap and zero gaps.
 */
export function buildNonOverlappingGeometry(
  grid: OccupancyGrid3D,
  boundsMax: GridCoord3D,
  explicitFaces: readonly FacePlacement3D[]
): NonOverlappingMapGeometry {
  const faceColourLookup = new Map<string, number>();
  for (const f of explicitFaces) {
    faceColourLookup.set(faceKey(f.coord.x, f.coord.y, f.coord.z, f.channel), f.colourIndex ?? 0);
  }

  // Helper to decide whether a cell's floor is rendered (matches hex silhouette bounds & square bounds)
  const renderedFloorSet = new Set<string>();
  const floorPanels: FloorPanelInstance[] = [];
  const maxHexR = Math.max(Math.abs(boundsMax.x) - 1, 5);

  const isFloorRendered = (x: number, y: number, z: number): boolean =>
    renderedFloorSet.has(`${x},${y},${z}`);

  const getFloorColour = (x: number, y: number, z: number): number =>
    faceColourLookup.get(faceKey(x, y, z, 'floor')) ?? (y === 0 ? 0 : 2);

  const getWallColour = (x: number, y: number, z: number, ch: 'f0' | 'f1' | 'f2'): number =>
    faceColourLookup.get(faceKey(x, y, z, ch)) ?? 0;

  const hasSolidWall = (x: number, y: number, z: number, ch: 'f0' | 'f1' | 'f2'): boolean =>
    grid.getFace({ x, y, z }, ch) === 1;

  // 1. Collect rendered floor panels
  for (let y = grid.minY; y < grid.minY + grid.sizeY; y++) {
    for (let z = grid.minZ; z < grid.minZ + grid.sizeZ; z++) {
      for (let x = grid.minX; x < grid.minX + grid.sizeX; x++) {
        const c: GridCoord3D = { x, y, z };
        if (grid.getFace(c, 'floor') !== 1) continue;

        if (grid.gridType === 'hex3d') {
          const hDist = Math.max(Math.abs(x), Math.abs(z), Math.abs(x + z));
          if (y === 0 && hDist > maxHexR) continue;
        } else {
          if (x > boundsMax.x || z > boundsMax.z) continue;
        }

        renderedFloorSet.add(`${x},${y},${z}`);
        floorPanels.push({
          coord: c,
          center: floorFaceCenter(grid.gridType, c),
          colourIndex: getFloorColour(x, y, z),
        });
      }
    }
  }

  const wallPanels: BoxInstanceTransform[] = [];
  const translucentWallPanels: BoxInstanceTransform[] = [];
  const wallBoxJoints: BoxInstanceTransform[] = [];
  const floorBoxJoints: BoxInstanceTransform[] = [];
  const wallTriJoints: HexTriInstanceTransform[] = [];
  const floorTriJoints: HexTriInstanceTransform[] = [];

  const channels: readonly ('f0' | 'f1' | 'f2')[] =
    grid.gridType === 'square3d' ? ['f0', 'f1'] : ['f0', 'f1', 'f2'];
  const panelWidth = grid.gridType === 'square3d' ? INNER_SPAN : HEX_PANEL_WIDTH;

  // 2. Collect inset vertical wall panels (strictly inset by HALF_THICKNESS on all 4 edges)
  for (let y = grid.minY; y < grid.minY + grid.sizeY; y++) {
    for (let z = grid.minZ; z < grid.minZ + grid.sizeZ; z++) {
      for (let x = grid.minX; x < grid.minX + grid.sizeX; x++) {
        const c: GridCoord3D = { x, y, z };
        for (const ch of channels) {
          const occ = grid.getFace(c, ch);
          if (occ === 0) continue;
          const xform = verticalFaceTransform(grid.gridType, c, ch);
          const inst: BoxInstanceTransform = {
            center: xform.center,
            scale: [panelWidth, INNER_SPAN, WALL_THICKNESS],
            yawRad: xform.yawRad,
            colourIndex: getWallColour(x, y, z, ch),
          };
          if (occ === 1) {
            wallPanels.push(inst);
          } else {
            translucentWallPanels.push(inst);
          }
        }
      }
    }
  }

  // 3. Emit strictly disjoint edge strips & 3D corner joints
  if (grid.gridType === 'square3d') {
    buildSquareJoints(
      grid,
      hasSolidWall,
      isFloorRendered,
      getWallColour,
      getFloorColour,
      wallBoxJoints,
      floorBoxJoints
    );
  } else {
    buildHexJoints(
      grid,
      hasSolidWall,
      isFloorRendered,
      getWallColour,
      getFloorColour,
      wallBoxJoints,
      floorBoxJoints,
      wallTriJoints,
      floorTriJoints
    );
  }

  return {
    gridType: grid.gridType,
    wallPanels,
    translucentWallPanels,
    floorPanels,
    wallBoxJoints,
    floorBoxJoints,
    wallTriJoints,
    floorTriJoints,
  };
}

function buildSquareJoints(
  grid: OccupancyGrid3D,
  hasSolidWall: (x: number, y: number, z: number, ch: 'f0' | 'f1' | 'f2') => boolean,
  isFloorRendered: (x: number, y: number, z: number) => boolean,
  getWallColour: (x: number, y: number, z: number, ch: 'f0' | 'f1' | 'f2') => number,
  getFloorColour: (x: number, y: number, z: number) => number,
  wallBoxJoints: BoxInstanceTransform[],
  floorBoxJoints: BoxInstanceTransform[]
): void {
  const xStart = grid.minX;
  const xEnd = grid.minX + grid.sizeX;
  const yStart = grid.minY;
  const yEnd = grid.minY + grid.sizeY;
  const zStart = grid.minZ;
  const zEnd = grid.minZ + grid.sizeZ;

  // 3a. Vertical Y-edges at (vx, ey, vz), spanning Y in [ey + h, ey + 1 - h]
  // Incident faces: 4 vertical walls (2 X-walls + 2 Z-walls) -> all 15 non-empty subsets
  for (let ey = yStart; ey < yEnd; ey++) {
    for (let vz = zStart; vz <= zEnd; vz++) {
      for (let vx = xStart; vx <= xEnd; vx++) {
        let wallCol = -1;
        if (hasSolidWall(vx, ey, vz, 'f0')) wallCol = getWallColour(vx, ey, vz, 'f0');
        else if (hasSolidWall(vx, ey, vz - 1, 'f0')) wallCol = getWallColour(vx, ey, vz - 1, 'f0');
        else if (hasSolidWall(vx, ey, vz, 'f1')) wallCol = getWallColour(vx, ey, vz, 'f1');
        else if (hasSolidWall(vx - 1, ey, vz, 'f1')) wallCol = getWallColour(vx - 1, ey, vz, 'f1');

        if (wallCol >= 0) {
          wallBoxJoints.push({
            center: { x: vx, y: ey + 0.5, z: vz },
            scale: [WALL_THICKNESS, INNER_SPAN, WALL_THICKNESS],
            yawRad: 0,
            colourIndex: wallCol,
          });
        }
      }
    }
  }

  // 3b. Horizontal X-edges at (ex, vy, vz), spanning X in [ex + h, ex + 1 - h]
  // Incident faces: 2 Z-walls (above/below vy) + 2 floors (front/back of vz) -> all 15 non-empty subsets
  for (let vy = yStart; vy <= yEnd; vy++) {
    for (let vz = zStart; vz <= zEnd; vz++) {
      for (let ex = xStart; ex < xEnd; ex++) {
        let wallCol = -1;
        if (hasSolidWall(ex, vy, vz, 'f1')) wallCol = getWallColour(ex, vy, vz, 'f1');
        else if (hasSolidWall(ex, vy - 1, vz, 'f1')) wallCol = getWallColour(ex, vy - 1, vz, 'f1');

        if (wallCol >= 0) {
          wallBoxJoints.push({
            center: { x: ex + 0.5, y: vy, z: vz },
            scale: [INNER_SPAN, WALL_THICKNESS, WALL_THICKNESS],
            yawRad: 0,
            colourIndex: wallCol,
          });
          continue;
        }

        let floorCol = -1;
        if (isFloorRendered(ex, vy, vz)) floorCol = getFloorColour(ex, vy, vz);
        else if (isFloorRendered(ex, vy, vz - 1)) floorCol = getFloorColour(ex, vy, vz - 1);

        if (floorCol >= 0) {
          floorBoxJoints.push({
            center: { x: ex + 0.5, y: vy, z: vz },
            scale: [INNER_SPAN, WALL_THICKNESS, WALL_THICKNESS],
            yawRad: 0,
            colourIndex: floorCol,
          });
        }
      }
    }
  }

  // 3c. Horizontal Z-edges at (vx, vy, ez), spanning Z in [ez + h, ez + 1 - h]
  // Incident faces: 2 X-walls (above/below vy) + 2 floors (left/right of vx) -> all 15 non-empty subsets
  for (let vy = yStart; vy <= yEnd; vy++) {
    for (let ez = zStart; ez < zEnd; ez++) {
      for (let vx = xStart; vx <= xEnd; vx++) {
        let wallCol = -1;
        if (hasSolidWall(vx, vy, ez, 'f0')) wallCol = getWallColour(vx, vy, ez, 'f0');
        else if (hasSolidWall(vx, vy - 1, ez, 'f0')) wallCol = getWallColour(vx, vy - 1, ez, 'f0');

        if (wallCol >= 0) {
          wallBoxJoints.push({
            center: { x: vx, y: vy, z: ez + 0.5 },
            scale: [WALL_THICKNESS, WALL_THICKNESS, INNER_SPAN],
            yawRad: 0,
            colourIndex: wallCol,
          });
          continue;
        }

        let floorCol = -1;
        if (isFloorRendered(vx, vy, ez)) floorCol = getFloorColour(vx, vy, ez);
        else if (isFloorRendered(vx - 1, vy, ez)) floorCol = getFloorColour(vx - 1, vy, ez);

        if (floorCol >= 0) {
          floorBoxJoints.push({
            center: { x: vx, y: vy, z: ez + 0.5 },
            scale: [WALL_THICKNESS, WALL_THICKNESS, INNER_SPAN],
            yawRad: 0,
            colourIndex: floorCol,
          });
        }
      }
    }
  }

  // 3d. 3D Corner Cubes at (vx, vy, vz), size (t, t, t)
  // Incident faces: 8 vertical walls + 4 horizontal floors = 12 faces -> all 4,095 non-empty subsets
  for (let vy = yStart; vy <= yEnd; vy++) {
    for (let vz = zStart; vz <= zEnd; vz++) {
      for (let vx = xStart; vx <= xEnd; vx++) {
        let wallCol = -1;
        for (const dy of [0, -1]) {
          for (const dz of [0, -1]) {
            if (wallCol < 0 && hasSolidWall(vx, vy + dy, vz + dz, 'f0')) {
              wallCol = getWallColour(vx, vy + dy, vz + dz, 'f0');
            }
          }
          for (const dx of [0, -1]) {
            if (wallCol < 0 && hasSolidWall(vx + dx, vy + dy, vz, 'f1')) {
              wallCol = getWallColour(vx + dx, vy + dy, vz, 'f1');
            }
          }
        }

        if (wallCol >= 0) {
          wallBoxJoints.push({
            center: { x: vx, y: vy, z: vz },
            scale: [WALL_THICKNESS, WALL_THICKNESS, WALL_THICKNESS],
            yawRad: 0,
            colourIndex: wallCol,
          });
          continue;
        }

        let floorCol = -1;
        for (const dx of [0, -1]) {
          for (const dz of [0, -1]) {
            if (floorCol < 0 && isFloorRendered(vx + dx, vy, vz + dz)) {
              floorCol = getFloorColour(vx + dx, vy, vz + dz);
            }
          }
        }

        if (floorCol >= 0) {
          floorBoxJoints.push({
            center: { x: vx, y: vy, z: vz },
            scale: [WALL_THICKNESS, WALL_THICKNESS, WALL_THICKNESS],
            yawRad: 0,
            colourIndex: floorCol,
          });
        }
      }
    }
  }
}

const HEX_EDGE_NEIGHBORS: readonly (readonly ['f0' | 'f1' | 'f2', number, number])[] = [
  ['f0', 1, 0],
  ['f1', 0, 1],
  ['f2', -1, 1],
];

function buildHexJoints(
  grid: OccupancyGrid3D,
  hasSolidWall: (q: number, y: number, r: number, ch: 'f0' | 'f1' | 'f2') => boolean,
  isFloorRendered: (q: number, y: number, r: number) => boolean,
  getWallColour: (q: number, y: number, r: number, ch: 'f0' | 'f1' | 'f2') => number,
  getFloorColour: (q: number, y: number, r: number) => number,
  wallBoxJoints: BoxInstanceTransform[],
  floorBoxJoints: BoxInstanceTransform[],
  wallTriJoints: HexTriInstanceTransform[],
  floorTriJoints: HexTriInstanceTransform[]
): void {
  const qStart = grid.minX - 1;
  const qEnd = grid.minX + grid.sizeX + 1;
  const yStart = grid.minY;
  const yEnd = grid.minY + grid.sizeY;
  const rStart = grid.minZ - 1;
  const rEnd = grid.minZ + grid.sizeZ + 1;

  // 3a. Horizontal hex-edge beams (W_hex x t x t) at elevation vy for each canonical edge (q, r, ch)
  // Incident faces (4): wall above, wall below, floor left, floor right -> all 15 non-empty subsets
  for (let vy = yStart; vy <= yEnd; vy++) {
    for (let r = rStart; r <= rEnd; r++) {
      for (let q = qStart; q <= qEnd; q++) {
        for (const [ch, dq, dr] of HEX_EDGE_NEIGHBORS) {
          let wallCol = -1;
          if (hasSolidWall(q, vy, r, ch)) wallCol = getWallColour(q, vy, r, ch);
          else if (hasSolidWall(q, vy - 1, r, ch)) wallCol = getWallColour(q, vy - 1, r, ch);

          if (wallCol >= 0) {
            const xform = verticalFaceTransform('hex3d', { x: q, y: vy, z: r }, ch);
            wallBoxJoints.push({
              center: { x: xform.center.x, y: vy, z: xform.center.z },
              scale: [HEX_PANEL_WIDTH, WALL_THICKNESS, WALL_THICKNESS],
              yawRad: xform.yawRad,
              colourIndex: wallCol,
            });
            continue;
          }

          let floorCol = -1;
          if (isFloorRendered(q, vy, r)) floorCol = getFloorColour(q, vy, r);
          else if (isFloorRendered(q + dq, vy, r + dr)) floorCol = getFloorColour(q + dq, vy, r + dr);

          if (floorCol >= 0) {
            const xform = verticalFaceTransform('hex3d', { x: q, y: vy, z: r }, ch);
            floorBoxJoints.push({
              center: { x: xform.center.x, y: vy, z: xform.center.z },
              scale: [HEX_PANEL_WIDTH, WALL_THICKNESS, WALL_THICKNESS],
              yawRad: xform.yawRad,
              colourIndex: floorCol,
            });
          }
        }
      }
    }
  }

  // 3b & 3c. Hex Vertices: exact 2 canonical vertex sublattices per (q, r):
  // - V_A(q, r): shared by (q,r), (q+1,r), (q,r+1), yaw = 0
  //   edges: f0(q,r), f1(q,r), f2(q+1,r)
  // - V_B(q, r): shared by (q,r), (q+1,r), (q+1,r-1), yaw = Math.PI
  //   edges: f0(q,r), f1(q+1,r-1), f2(q+1,r-1)
  const vertexDefs = (q: number, r: number): readonly {
    wx: number;
    wz: number;
    yawRad: number;
    edges: readonly (readonly [number, number, 'f0' | 'f1' | 'f2'])[];
    cells: readonly (readonly [number, number])[];
  }[] => {
    const baseWx = q + 0.5 * r + 0.5;
    const baseWz = HALF_SQRT3 * r;
    const dz = 0.5 * INV_SQRT3;
    return [
      {
        wx: baseWx,
        wz: baseWz + dz,
        yawRad: 0,
        edges: [
          [q, r, 'f0'],
          [q, r, 'f1'],
          [q + 1, r, 'f2'],
        ],
        cells: [
          [q, r],
          [q + 1, r],
          [q, r + 1],
        ],
      },
      {
        wx: baseWx,
        wz: baseWz - dz,
        yawRad: Math.PI,
        edges: [
          [q, r, 'f0'],
          [q + 1, r - 1, 'f1'],
          [q + 1, r - 1, 'f2'],
        ],
        cells: [
          [q, r],
          [q + 1, r],
          [q + 1, r - 1],
        ],
      },
    ];
  };

  for (let r = rStart; r <= rEnd; r++) {
    for (let q = qStart; q <= qEnd; q++) {
      const verts = vertexDefs(q, r);
      for (const v of verts) {
        // Vertical hex-vertex posts at layer ey (height 1 - t) -> all 7 non-empty wall subsets
        for (let ey = yStart; ey < yEnd; ey++) {
          let wallCol = -1;
          for (const [eq, er, ch] of v.edges) {
            if (hasSolidWall(eq, ey, er, ch)) {
              wallCol = getWallColour(eq, ey, er, ch);
              break;
            }
          }
          if (wallCol >= 0) {
            wallTriJoints.push({
              center: { x: v.wx, y: ey + 0.5, z: v.wz },
              height: INNER_SPAN,
              yawRad: v.yawRad,
              colourIndex: wallCol,
            });
          }
        }

        // 3D hex corner nodes at elevation vy (height t) -> all 511 non-empty 9-face subsets
        for (let vy = yStart; vy <= yEnd; vy++) {
          let wallCol = -1;
          for (const dy of [0, -1]) {
            for (const [eq, er, ch] of v.edges) {
              if (wallCol < 0 && hasSolidWall(eq, vy + dy, er, ch)) {
                wallCol = getWallColour(eq, vy + dy, er, ch);
              }
            }
          }
          if (wallCol >= 0) {
            wallTriJoints.push({
              center: { x: v.wx, y: vy, z: v.wz },
              height: WALL_THICKNESS,
              yawRad: v.yawRad,
              colourIndex: wallCol,
            });
            continue;
          }

          let floorCol = -1;
          for (const [cq, cr] of v.cells) {
            if (isFloorRendered(cq, vy, cr)) {
              floorCol = getFloorColour(cq, vy, cr);
              break;
            }
          }
          if (floorCol >= 0) {
            floorTriJoints.push({
              center: { x: v.wx, y: vy, z: v.wz },
              height: WALL_THICKNESS,
              yawRad: v.yawRad,
              colourIndex: floorCol,
            });
          }
        }
      }
    }
  }
}
