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
  /** Translucent-only box joints framing occupancy=2 walls where no solid wall or floor occupies the joint */
  readonly translucentWallBoxJoints: readonly BoxInstanceTransform[];
  /** Floor-only box joints: square floor seams/corners, or hex horizontal floor seams with no incident wall */
  readonly floorBoxJoints: readonly BoxInstanceTransform[];
  /** Hex-only equilateral-triangle prism vertical posts & wall-touching 3D corner nodes */
  readonly wallTriJoints: readonly HexTriInstanceTransform[];
  /** Hex-only equilateral-triangle prism translucent-only posts & corner nodes */
  readonly translucentWallTriJoints: readonly HexTriInstanceTransform[];
  /** Hex-only equilateral-triangle prism floor-only 3D corner nodes */
  readonly floorTriJoints: readonly HexTriInstanceTransform[];
}

export const HALF_THICKNESS = WALL_THICKNESS * 0.5;
export const QUARTER_THICKNESS = WALL_THICKNESS * 0.25;
export const INNER_SPAN = CELL_HEIGHT - WALL_THICKNESS;
export const HEX_PANEL_WIDTH = INNER_SPAN * HEX_RADIUS;
export const HEX_FLOOR_RADIUS = INNER_SPAN * HEX_RADIUS;
/** Circumradius of the exact equilateral-triangle joint prism at every hex vertex: 2h / sqrt(3) = t / sqrt(3) */
export const HEX_VERTEX_TRI_RADIUS = WALL_THICKNESS * INV_SQRT3;

function faceKey(x: number, y: number, z: number, ch: CanonicalFaceChannel): string {
  return `${x},${y},${z}:${ch}`;
}

interface HalfSlabSpec {
  readonly bucket: 'wall' | 'floor' | 'translucent';
  readonly colourIndex: number;
}

function resolveHalfSlab(wallCol: number, floorCol: number, hasTranslucent: boolean): HalfSlabSpec | null {
  if (wallCol >= 0) return { bucket: 'wall', colourIndex: wallCol };
  if (floorCol >= 0) return { bucket: 'floor', colourIndex: floorCol };
  if (hasTranslucent) return { bucket: 'translucent', colourIndex: 0 };
  return null;
}

/**
 * Emits a horizontal box joint split at `Y = vy` into strictly disjoint upper (`[vy, vy+h]`)
 * and lower (`[vy-h, vy]`) half-slabs so walls below a floor NEVER bleed onto the floor's
 * upper surface and walls above a floor NEVER bleed onto the ceiling underside below.
 * Merges into a single `t`-thick box when both halves have the identical bucket & colour.
 */
function emitSplitBoxJoint(
  cx: number,
  vy: number,
  cz: number,
  sx: number,
  sz: number,
  yawRad: number,
  upperWallCol: number,
  lowerWallCol: number,
  floorCol: number,
  upperTranslucent: boolean,
  lowerTranslucent: boolean,
  wallBoxJoints: BoxInstanceTransform[],
  floorBoxJoints: BoxInstanceTransform[],
  translucentWallBoxJoints: BoxInstanceTransform[]
): void {
  const upper = resolveHalfSlab(upperWallCol, floorCol, upperTranslucent);
  const lower = resolveHalfSlab(lowerWallCol, floorCol, lowerTranslucent);

  const pickTarget = (b: HalfSlabSpec['bucket']) =>
    b === 'wall' ? wallBoxJoints : b === 'floor' ? floorBoxJoints : translucentWallBoxJoints;

  if (
    upper !== null &&
    lower !== null &&
    upper.bucket === lower.bucket &&
    upper.colourIndex === lower.colourIndex
  ) {
    pickTarget(upper.bucket).push({
      center: { x: cx, y: vy, z: cz },
      scale: [sx, WALL_THICKNESS, sz],
      yawRad,
      colourIndex: upper.colourIndex,
    });
    return;
  }

  if (upper !== null) {
    pickTarget(upper.bucket).push({
      center: { x: cx, y: vy + QUARTER_THICKNESS, z: cz },
      scale: [sx, HALF_THICKNESS, sz],
      yawRad,
      colourIndex: upper.colourIndex,
    });
  }

  if (lower !== null) {
    pickTarget(lower.bucket).push({
      center: { x: cx, y: vy - QUARTER_THICKNESS, z: cz },
      scale: [sx, HALF_THICKNESS, sz],
      yawRad,
      colourIndex: lower.colourIndex,
    });
  }
}

/**
 * Same `Y = vy` half-slab split for `hex3d` equilateral-triangle 3D corner prisms.
 */
function emitSplitHexTriJoint(
  cx: number,
  vy: number,
  cz: number,
  yawRad: number,
  upperWallCol: number,
  lowerWallCol: number,
  floorCol: number,
  upperTranslucent: boolean,
  lowerTranslucent: boolean,
  wallTriJoints: HexTriInstanceTransform[],
  floorTriJoints: HexTriInstanceTransform[],
  translucentWallTriJoints: HexTriInstanceTransform[]
): void {
  const upper = resolveHalfSlab(upperWallCol, floorCol, upperTranslucent);
  const lower = resolveHalfSlab(lowerWallCol, floorCol, lowerTranslucent);

  const pickTarget = (b: HalfSlabSpec['bucket']) =>
    b === 'wall' ? wallTriJoints : b === 'floor' ? floorTriJoints : translucentWallTriJoints;

  if (
    upper !== null &&
    lower !== null &&
    upper.bucket === lower.bucket &&
    upper.colourIndex === lower.colourIndex
  ) {
    pickTarget(upper.bucket).push({
      center: { x: cx, y: vy, z: cz },
      height: WALL_THICKNESS,
      yawRad,
      colourIndex: upper.colourIndex,
    });
    return;
  }

  if (upper !== null) {
    pickTarget(upper.bucket).push({
      center: { x: cx, y: vy + QUARTER_THICKNESS, z: cz },
      height: HALF_THICKNESS,
      yawRad,
      colourIndex: upper.colourIndex,
    });
  }

  if (lower !== null) {
    pickTarget(lower.bucket).push({
      center: { x: cx, y: vy - QUARTER_THICKNESS, z: cz },
      height: HALF_THICKNESS,
      yawRad,
      colourIndex: lower.colourIndex,
    });
  }
}

/**
 * Builds a mathematically disjoint (zero-overlap, zero-gap) panel + edge + corner
 * instance decomposition of a 3D map for either `square3d` or `hex3d`.
 *
 * Horizontal edges and 3D corners at `Y = vy` are split into upper (`[vy, vy+h]`)
 * and lower (`[vy-h, vy]`) half-slabs so vertical walls on a lower level never leak
 * their colour onto the top surface of a floor above (and walls above never leak onto
 * the ceiling underside below).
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

  const hasTranslucentWall = (x: number, y: number, z: number, ch: 'f0' | 'f1' | 'f2'): boolean =>
    grid.getFace({ x, y, z }, ch) === 2;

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
  const translucentWallBoxJoints: BoxInstanceTransform[] = [];
  const floorBoxJoints: BoxInstanceTransform[] = [];
  const wallTriJoints: HexTriInstanceTransform[] = [];
  const translucentWallTriJoints: HexTriInstanceTransform[] = [];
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

  // 3. Emit strictly disjoint edge strips & 3D corner joints (with Y-level isolation)
  if (grid.gridType === 'square3d') {
    buildSquareJoints(
      grid,
      hasSolidWall,
      hasTranslucentWall,
      isFloorRendered,
      getWallColour,
      getFloorColour,
      wallBoxJoints,
      floorBoxJoints,
      translucentWallBoxJoints
    );
  } else {
    buildHexJoints(
      grid,
      hasSolidWall,
      hasTranslucentWall,
      isFloorRendered,
      getWallColour,
      getFloorColour,
      wallBoxJoints,
      floorBoxJoints,
      translucentWallBoxJoints,
      wallTriJoints,
      floorTriJoints,
      translucentWallTriJoints
    );
  }

  return {
    gridType: grid.gridType,
    wallPanels,
    translucentWallPanels,
    floorPanels,
    wallBoxJoints,
    translucentWallBoxJoints,
    floorBoxJoints,
    wallTriJoints,
    translucentWallTriJoints,
    floorTriJoints,
  };
}

function buildSquareJoints(
  grid: OccupancyGrid3D,
  hasSolidWall: (x: number, y: number, z: number, ch: 'f0' | 'f1' | 'f2') => boolean,
  hasTranslucentWall: (x: number, y: number, z: number, ch: 'f0' | 'f1' | 'f2') => boolean,
  isFloorRendered: (x: number, y: number, z: number) => boolean,
  getWallColour: (x: number, y: number, z: number, ch: 'f0' | 'f1' | 'f2') => number,
  getFloorColour: (x: number, y: number, z: number) => number,
  wallBoxJoints: BoxInstanceTransform[],
  floorBoxJoints: BoxInstanceTransform[],
  translucentWallBoxJoints: BoxInstanceTransform[]
): void {
  const xStart = grid.minX;
  const xEnd = grid.minX + grid.sizeX;
  const yStart = grid.minY;
  const yEnd = grid.minY + grid.sizeY;
  const zStart = grid.minZ;
  const zEnd = grid.minZ + grid.sizeZ;

  // 3a. Vertical Y-edges at (vx, ey, vz), spanning Y in [ey + h, ey + 1 - h]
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
        } else if (
          hasTranslucentWall(vx, ey, vz, 'f0') ||
          hasTranslucentWall(vx, ey, vz - 1, 'f0') ||
          hasTranslucentWall(vx, ey, vz, 'f1') ||
          hasTranslucentWall(vx - 1, ey, vz, 'f1')
        ) {
          translucentWallBoxJoints.push({
            center: { x: vx, y: ey + 0.5, z: vz },
            scale: [WALL_THICKNESS, INNER_SPAN, WALL_THICKNESS],
            yawRad: 0,
            colourIndex: 0,
          });
        }
      }
    }
  }

  // 3b. Horizontal X-edges at (ex, vy, vz), split at Y = vy into upper [vy, vy+h] & lower [vy-h, vy]
  for (let vy = yStart; vy <= yEnd; vy++) {
    for (let vz = zStart; vz <= zEnd; vz++) {
      for (let ex = xStart; ex < xEnd; ex++) {
        const upperWallCol = hasSolidWall(ex, vy, vz, 'f1') ? getWallColour(ex, vy, vz, 'f1') : -1;
        const lowerWallCol = hasSolidWall(ex, vy - 1, vz, 'f1') ? getWallColour(ex, vy - 1, vz, 'f1') : -1;
        const upperTranslucent = hasTranslucentWall(ex, vy, vz, 'f1');
        const lowerTranslucent = hasTranslucentWall(ex, vy - 1, vz, 'f1');

        let floorCol = -1;
        if (isFloorRendered(ex, vy, vz)) floorCol = getFloorColour(ex, vy, vz);
        else if (isFloorRendered(ex, vy, vz - 1)) floorCol = getFloorColour(ex, vy, vz - 1);

        if (upperWallCol >= 0 || lowerWallCol >= 0 || floorCol >= 0 || upperTranslucent || lowerTranslucent) {
          emitSplitBoxJoint(
            ex + 0.5,
            vy,
            vz,
            INNER_SPAN,
            WALL_THICKNESS,
            0,
            upperWallCol,
            lowerWallCol,
            floorCol,
            upperTranslucent,
            lowerTranslucent,
            wallBoxJoints,
            floorBoxJoints,
            translucentWallBoxJoints
          );
        }
      }
    }
  }

  // 3c. Horizontal Z-edges at (vx, vy, ez), split at Y = vy
  for (let vy = yStart; vy <= yEnd; vy++) {
    for (let ez = zStart; ez < zEnd; ez++) {
      for (let vx = xStart; vx <= xEnd; vx++) {
        const upperWallCol = hasSolidWall(vx, vy, ez, 'f0') ? getWallColour(vx, vy, ez, 'f0') : -1;
        const lowerWallCol = hasSolidWall(vx, vy - 1, ez, 'f0') ? getWallColour(vx, vy - 1, ez, 'f0') : -1;
        const upperTranslucent = hasTranslucentWall(vx, vy, ez, 'f0');
        const lowerTranslucent = hasTranslucentWall(vx, vy - 1, ez, 'f0');

        let floorCol = -1;
        if (isFloorRendered(vx, vy, ez)) floorCol = getFloorColour(vx, vy, ez);
        else if (isFloorRendered(vx - 1, vy, ez)) floorCol = getFloorColour(vx - 1, vy, ez);

        if (upperWallCol >= 0 || lowerWallCol >= 0 || floorCol >= 0 || upperTranslucent || lowerTranslucent) {
          emitSplitBoxJoint(
            vx,
            vy,
            ez + 0.5,
            WALL_THICKNESS,
            INNER_SPAN,
            0,
            upperWallCol,
            lowerWallCol,
            floorCol,
            upperTranslucent,
            lowerTranslucent,
            wallBoxJoints,
            floorBoxJoints,
            translucentWallBoxJoints
          );
        }
      }
    }
  }

  // 3d. 3D Corner Cubes at (vx, vy, vz), split at Y = vy
  // Upper half sees ONLY walls at layer vy (+ floors at vy); lower half sees ONLY walls at vy-1 (+ floors at vy).
  for (let vy = yStart; vy <= yEnd; vy++) {
    for (let vz = zStart; vz <= zEnd; vz++) {
      for (let vx = xStart; vx <= xEnd; vx++) {
        let upperWallCol = -1;
        let lowerWallCol = -1;
        let upperTranslucent = false;
        let lowerTranslucent = false;

        for (const dz of [0, -1]) {
          if (upperWallCol < 0 && hasSolidWall(vx, vy, vz + dz, 'f0')) {
            upperWallCol = getWallColour(vx, vy, vz + dz, 'f0');
          }
          if (lowerWallCol < 0 && hasSolidWall(vx, vy - 1, vz + dz, 'f0')) {
            lowerWallCol = getWallColour(vx, vy - 1, vz + dz, 'f0');
          }
          if (hasTranslucentWall(vx, vy, vz + dz, 'f0')) upperTranslucent = true;
          if (hasTranslucentWall(vx, vy - 1, vz + dz, 'f0')) lowerTranslucent = true;
        }
        for (const dx of [0, -1]) {
          if (upperWallCol < 0 && hasSolidWall(vx + dx, vy, vz, 'f1')) {
            upperWallCol = getWallColour(vx + dx, vy, vz, 'f1');
          }
          if (lowerWallCol < 0 && hasSolidWall(vx + dx, vy - 1, vz, 'f1')) {
            lowerWallCol = getWallColour(vx + dx, vy - 1, vz, 'f1');
          }
          if (hasTranslucentWall(vx + dx, vy, vz, 'f1')) upperTranslucent = true;
          if (hasTranslucentWall(vx + dx, vy - 1, vz, 'f1')) lowerTranslucent = true;
        }

        let floorCol = -1;
        for (const dx of [0, -1]) {
          for (const dz of [0, -1]) {
            if (floorCol < 0 && isFloorRendered(vx + dx, vy, vz + dz)) {
              floorCol = getFloorColour(vx + dx, vy, vz + dz);
            }
          }
        }

        if (upperWallCol >= 0 || lowerWallCol >= 0 || floorCol >= 0 || upperTranslucent || lowerTranslucent) {
          emitSplitBoxJoint(
            vx,
            vy,
            vz,
            WALL_THICKNESS,
            WALL_THICKNESS,
            0,
            upperWallCol,
            lowerWallCol,
            floorCol,
            upperTranslucent,
            lowerTranslucent,
            wallBoxJoints,
            floorBoxJoints,
            translucentWallBoxJoints
          );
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
  hasTranslucentWall: (q: number, y: number, r: number, ch: 'f0' | 'f1' | 'f2') => boolean,
  isFloorRendered: (q: number, y: number, r: number) => boolean,
  getWallColour: (q: number, y: number, r: number, ch: 'f0' | 'f1' | 'f2') => number,
  getFloorColour: (q: number, y: number, r: number) => number,
  wallBoxJoints: BoxInstanceTransform[],
  floorBoxJoints: BoxInstanceTransform[],
  translucentWallBoxJoints: BoxInstanceTransform[],
  wallTriJoints: HexTriInstanceTransform[],
  floorTriJoints: HexTriInstanceTransform[],
  translucentWallTriJoints: HexTriInstanceTransform[]
): void {
  const qStart = grid.minX - 1;
  const qEnd = grid.minX + grid.sizeX + 1;
  const yStart = grid.minY;
  const yEnd = grid.minY + grid.sizeY;
  const rStart = grid.minZ - 1;
  const rEnd = grid.minZ + grid.sizeZ + 1;

  // 3a. Horizontal hex-edge beams at elevation vy, split at Y = vy
  for (let vy = yStart; vy <= yEnd; vy++) {
    for (let r = rStart; r <= rEnd; r++) {
      for (let q = qStart; q <= qEnd; q++) {
        for (const [ch, dq, dr] of HEX_EDGE_NEIGHBORS) {
          const upperWallCol = hasSolidWall(q, vy, r, ch) ? getWallColour(q, vy, r, ch) : -1;
          const lowerWallCol = hasSolidWall(q, vy - 1, r, ch) ? getWallColour(q, vy - 1, r, ch) : -1;
          const upperTranslucent = hasTranslucentWall(q, vy, r, ch);
          const lowerTranslucent = hasTranslucentWall(q, vy - 1, r, ch);

          let floorCol = -1;
          if (isFloorRendered(q, vy, r)) floorCol = getFloorColour(q, vy, r);
          else if (isFloorRendered(q + dq, vy, r + dr)) floorCol = getFloorColour(q + dq, vy, r + dr);

          if (upperWallCol >= 0 || lowerWallCol >= 0 || floorCol >= 0 || upperTranslucent || lowerTranslucent) {
            const xform = verticalFaceTransform('hex3d', { x: q, y: vy, z: r }, ch);
            emitSplitBoxJoint(
              xform.center.x,
              vy,
              xform.center.z,
              HEX_PANEL_WIDTH,
              WALL_THICKNESS,
              xform.yawRad,
              upperWallCol,
              lowerWallCol,
              floorCol,
              upperTranslucent,
              lowerTranslucent,
              wallBoxJoints,
              floorBoxJoints,
              translucentWallBoxJoints
            );
          }
        }
      }
    }
  }

  // 3b & 3c. Hex Vertices (V_A yaw=0, V_B yaw=Math.PI)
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
        // Vertical hex-vertex posts at layer ey (height 1 - t)
        for (let ey = yStart; ey < yEnd; ey++) {
          let wallCol = -1;
          let hasTrans = false;
          for (const [eq, er, ch] of v.edges) {
            if (wallCol < 0 && hasSolidWall(eq, ey, er, ch)) {
              wallCol = getWallColour(eq, ey, er, ch);
            }
            if (hasTranslucentWall(eq, ey, er, ch)) {
              hasTrans = true;
            }
          }
          if (wallCol >= 0) {
            wallTriJoints.push({
              center: { x: v.wx, y: ey + 0.5, z: v.wz },
              height: INNER_SPAN,
              yawRad: v.yawRad,
              colourIndex: wallCol,
            });
          } else if (hasTrans) {
            translucentWallTriJoints.push({
              center: { x: v.wx, y: ey + 0.5, z: v.wz },
              height: INNER_SPAN,
              yawRad: v.yawRad,
              colourIndex: 0,
            });
          }
        }

        // 3D hex corner nodes at elevation vy, split at Y = vy
        for (let vy = yStart; vy <= yEnd; vy++) {
          let upperWallCol = -1;
          let lowerWallCol = -1;
          let upperTranslucent = false;
          let lowerTranslucent = false;
          for (const [eq, er, ch] of v.edges) {
            if (upperWallCol < 0 && hasSolidWall(eq, vy, er, ch)) {
              upperWallCol = getWallColour(eq, vy, er, ch);
            }
            if (lowerWallCol < 0 && hasSolidWall(eq, vy - 1, er, ch)) {
              lowerWallCol = getWallColour(eq, vy - 1, er, ch);
            }
            if (hasTranslucentWall(eq, vy, er, ch)) upperTranslucent = true;
            if (hasTranslucentWall(eq, vy - 1, er, ch)) lowerTranslucent = true;
          }

          let floorCol = -1;
          for (const [cq, cr] of v.cells) {
            if (isFloorRendered(cq, vy, cr)) {
              floorCol = getFloorColour(cq, vy, cr);
              break;
            }
          }

          if (upperWallCol >= 0 || lowerWallCol >= 0 || floorCol >= 0 || upperTranslucent || lowerTranslucent) {
            emitSplitHexTriJoint(
              v.wx,
              vy,
              v.wz,
              v.yawRad,
              upperWallCol,
              lowerWallCol,
              floorCol,
              upperTranslucent,
              lowerTranslucent,
              wallTriJoints,
              floorTriJoints,
              translucentWallTriJoints
            );
          }
        }
      }
    }
  }
}
