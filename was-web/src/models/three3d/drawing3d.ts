import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import {
  abs,
  cameraPosition,
  clamp,
  dot,
  float,
  Fn,
  instanceColor,
  normalWorld,
  normalize,
  positionWorld,
  pow,
  vec3,
} from 'three/tsl';
import {
  type GridCoord3D,
  type GridFace3D,
  type IFace3D,
  type ILight3D,
  type IMapOptions3D,
  type LightAnchor3D,
  MapType,
  type TokenAnchor3D,
  type TokenSize3D,
  getTokenOccupiedCells3D,
  lightAnchor3DString,
} from '@wallandshadow/shared';

import {
  getLightEmissionColor,
  getLightFixtureColor,
  hexColours,
} from '../featureColour';
import { CameraController3D } from './camera3d';
import {
  clampStippleCorridorWidth,
  DEFAULT_DISPLAY_SETTINGS_3D,
  type DisplaySettings3D,
  type StippleMode3D,
} from './displaySettings3d';
import {
  type BoxInstanceTransform,
  HALF_THICKNESS,
  HEX_FLOOR_RADIUS,
  HEX_PANEL_WIDTH,
  HEX_VERTEX_TRI_RADIUS,
  type HexTriInstanceTransform,
  INNER_SPAN,
  buildNonOverlappingGeometrySparse,
} from './geometryBuilder3d';
import {
  HEX_RADIUS,
  LIGHT_SPHERE_RADIUS,
  WALL_THICKNESS,
  type WorldPoint3D,
  cellCenterToWorld,
  floorFaceCenter,
  getLight3DWorldPosition,
  getToken3DEyeWorldPosition,
  tokenAnchor3DToWorldBase,
  verticalFaceTransform,
  worldToCellCoord,
} from './grid3d';
import {
  isCellVisibleToAnyViewer,
  isPointVisibleToAnyViewer,
} from './gridDda3d';
import {
  type DirtyBox3D,
  LIGHT_ATLAS_COLS,
  LIGHT_ATLAS_ROWS,
  type LightAtlasSlot3D,
  assignActiveLightsToAtlas3D,
  commitLightBakeBatch3D,
  countDirtyLightSlots3D,
  createLightAtlasSlots,
  getLightBakeBudget,
  markAllActiveLightsDirty3D,
  markLightsDirtyInBox3D,
  peekLightBakeBatch3D,
} from './lightAtlas3d';
import { TileSelectiveAtlasBaker3D } from './lightAtlasBaker3d';
import { MAX_LIGHTS, MAX_VIEWERS } from './materials3d';
import {
  type ProductionMaterialBundle,
  type ProductionShaderUniforms,
  createProductionMaterialBundle,
  createProductionUniforms,
} from './materials3dProd';
import { OccupancyGrid3D } from './occupancyGrid3d';
import {
  OCT_ATLAS_COLS,
  OCT_ATLAS_ROWS,
  OCT_TILE_SIZE,
} from './octahedral3d';
import { RendererCore3D } from './rendererCore3d';
import {
  DEFAULT_FLOOR_HALF_SPAN_XZ,
  DEFAULT_FLOOR_RECENTER_MARGIN_XZ,
  DEFAULT_FLOOR_SKIRT_HALF_SPAN_XZ,
  DEFAULT_OCCUPANCY_RECENTER_MARGIN_XZ,
  HEX_DEFAULT_FLOOR_PAD_WORLD,
  type WindowBounds3D,
  type WorldRectXZ,
  buildOccupancyFacePlacements,
  computeDefaultFloorSkirtRects,
  computeDefaultFloorWindow,
  computeDefaultFloorWorldRect,
  computeHexFloorCellsInWorldRect,
  computeSlidingOccupancyBounds,
  isCoordInBounds,
  isCoordInDefaultFloorRect,
  shouldExpandOccupancyY,
  shouldRecenterWindow,
  shouldRecenterWorldRectXZ,
} from './slidingWindow3d';
import {
  type LoadedTokenTemplate,
  buildProceduralTokenTemplates,
  disposeTokenTemplate,
  loadGlbPawnTemplate,
} from './tokenLoader3d';
import type {
  AdapterDiagnostics,
  CameraMode,
  FaceOccupancy,
  FacePlacement3D,
  GridType3D,
  TokenModelKind,
} from './types';

export type RenderState3D = 'active' | 'idle';

export interface Drawing3DInitOptions {
  readonly deferRenderUntilWarmup?: boolean;
}

export interface RenderScheduler3DOptions {
  readonly onFrame: () => void;
  readonly hasPendingWork: () => boolean;
  readonly scheduleFrame?: (cb: () => void) => number;
  readonly cancelFrame?: (id: number) => void;
}

/**
 * Demand-driven animation-frame scheduler that stays at 0 FPS when idle,
 * coalesces bursts of invalidations within a tick, and keeps stepping only
 * while `hasPendingWork()` reports remaining work (e.g. time-sliced bakes or
 * error-flash fades).
 */
export class RenderScheduler3D {
  private readonly _onFrame: () => void;
  private readonly _hasPendingWork: () => boolean;
  private readonly _scheduleFrame: (cb: () => void) => number;
  private readonly _cancelFrame: (id: number) => void;

  private _rafId: number | null = null;
  private _needsRender = false;
  private _renderedFrames = 0;
  private _disposed = false;
  private _inFrame = false;

  constructor(options: RenderScheduler3DOptions) {
    this._onFrame = options.onFrame;
    this._hasPendingWork = options.hasPendingWork;
    this._scheduleFrame = options.scheduleFrame ?? ((cb) => requestAnimationFrame(cb));
    this._cancelFrame = options.cancelFrame ?? ((id) => cancelAnimationFrame(id));
  }

  get state(): RenderState3D {
    return this._rafId !== null || this._needsRender || this._inFrame ? 'active' : 'idle';
  }

  get renderedFrames(): number {
    return this._renderedFrames;
  }

  requestRender(): void {
    if (this._disposed) {
      return;
    }
    this._needsRender = true;
    if (this._rafId === null && !this._inFrame) {
      this._rafId = this._scheduleFrame(this._tick);
    }
  }

  recordExternalRender(): void {
    if (this._disposed) {
      return;
    }
    this._renderedFrames++;
  }

  cancelPending(): void {
    this._needsRender = false;
    if (this._rafId !== null) {
      const id = this._rafId;
      this._rafId = null;
      this._cancelFrame(id);
    }
  }

  dispose(): void {
    this._disposed = true;
    this.cancelPending();
  }

  private readonly _tick = (): void => {
    this._rafId = null;
    if (this._disposed) {
      return;
    }
    this._needsRender = false;
    this._inFrame = true;
    try {
      this._onFrame();
      this._renderedFrames++;
    } finally {
      this._inFrame = false;
    }

    if (this._disposed) {
      return;
    }
    if (this._needsRender || this._hasPendingWork()) {
      this._rafId = this._scheduleFrame(this._tick);
    }
  };
}

export interface DebugInfo3D {
  readonly gridType: GridType3D;
  readonly activeY: number;
  readonly cameraMode: CameraMode;
  readonly cameraPos: WorldPoint3D;
  readonly cameraTarget: WorldPoint3D;
  readonly cameraCell: GridCoord3D;
  readonly yawDeg: number;
  readonly pitchDeg: number;
  readonly zoom: number;
  readonly fov: number;
  readonly losMode: Drawing3DLosMode;
  readonly viewerCount: number;
  readonly viewers: readonly WorldPoint3D[];
  readonly totalLights: number;
  readonly activeLights: number;
  readonly maxShadowLights: number;
  readonly occupancyBounds: WindowBounds3D | null;
  readonly occupancySize: { readonly x: number; readonly y: number; readonly z: number } | null;
  readonly defaultFloor: boolean;
  readonly defaultFloorRect: WorldRectXZ | null;
  readonly backend: string;
  readonly gpuVendor: string;
  readonly renderState: RenderState3D;
  readonly renderedFrames: number;
  readonly pendingLightBakes: number;
  readonly lastFrameMs: number;
}

export interface ProjectedNote3D {
  readonly id: string;
  readonly text: string;
  readonly colour: number;
  readonly visibleToPlayers: boolean;
  readonly clientX: number;
  readonly clientY: number;
}

export interface ProjectedTokenOverlay3D {
  readonly id: string;
  readonly name: string;
  readonly text: string;
  readonly colour: number;
  readonly spriteUrl?: string;
  readonly screenX: number;
  readonly screenY: number;
  readonly radiusPx: number;
  readonly visible: boolean;
  readonly selectable: boolean;
  readonly selected: boolean;
  readonly errorFlash?: boolean;
}

export interface Drawing3DPreviewWall {
  readonly face: GridFace3D;
  readonly colour: number;
  readonly valid: boolean;
}

export interface Drawing3DPreviewFloor {
  readonly coord: GridCoord3D;
  readonly colour: number;
  readonly valid: boolean;
}

export interface Drawing3DPreviewToken {
  readonly anchor: TokenAnchor3D;
  readonly size: TokenSize3D;
  readonly colour: number;
  readonly valid: boolean;
}

export interface Drawing3DPreviewLight {
  readonly anchor: LightAnchor3D;
  readonly colour: number;
  readonly valid: boolean;
}

export interface Drawing3DPreviewState {
  readonly walls?: readonly Drawing3DPreviewWall[];
  readonly floors?: readonly Drawing3DPreviewFloor[];
  readonly tokens?: readonly Drawing3DPreviewToken[];
  readonly lights?: readonly Drawing3DPreviewLight[];
}

export interface Drawing3DNoteInput {
  readonly id: string;
  readonly position: GridCoord3D;
  readonly text: string;
  readonly colour: number;
  readonly visibleToPlayers: boolean;
}

export interface Drawing3DTokenInput {
  readonly id: string;
  readonly anchor: TokenAnchor3D;
  readonly size: TokenSize3D;
  readonly colour: number;
  readonly text: string;
  readonly name?: string;
  readonly note?: string;
  readonly noteVisibleToPlayers?: boolean;
  readonly spriteUrl?: string;
  readonly selectable?: boolean;
  readonly owned?: boolean;
  readonly isViewer?: boolean;
  readonly modelId?: string;
}

export interface Drawing3DViewerInput {
  readonly anchor: TokenAnchor3D;
  readonly size: TokenSize3D;
}

export interface Drawing3DMarqueeRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type Drawing3DLosMode = 'all' | 'dim' | 'los';

export interface Drawing3DSnapshot {
  readonly gridType: GridType3D;
  readonly options3d: IMapOptions3D;
  readonly faces: readonly IFace3D[];
  readonly lights?: readonly ILight3D[];
  readonly showLightXray?: boolean;
  readonly tokens: readonly Drawing3DTokenInput[];
  readonly notes: readonly Drawing3DNoteInput[];
  readonly activeY: number;
  readonly viewers: readonly Drawing3DViewerInput[];
  readonly losMode: Drawing3DLosMode;
  readonly showActiveYGrid?: boolean;
  readonly selectedTokenIds: readonly string[];
  readonly hoverPreview?: Drawing3DPreviewState | null;
  readonly dragPreview?: Drawing3DPreviewState | null;
  readonly marqueeRect?: Drawing3DMarqueeRect | null;
}

type OverlaysCallback = (
  tokens: readonly ProjectedTokenOverlay3D[],
  notes: readonly ProjectedNote3D[]
) => void;

const DEFAULT_FLOOR_HEX = '#3b4252';
const INVALID_PREVIEW_HEX = '#f43f5e';
const SCENE_BG_DEFAULT_HEX = '#0c101a';
const SCENE_BG_BLACK_HEX = '#000000';

/**
 * Resolves the 3D scene clear colour for the active LoS mode.
 *
 * In strict player LoS (`losMode === 'los'`, including owner/FFA group-vision preview),
 * unseen geometry renders pitch black (`#000000`). Keeping the void background `#000000`
 * as well ensures hidden floor holes behind walls and unseen walls/islands on floor-less
 * maps never leak their silhouette against a lighter navy backdrop.
 *
 * In builder modes (`'all'` and `'dim'`), the dark-navy `#0c101a` void stays distinct
 * from dimmed (`0.25`) out-of-LoS floors so authors can clearly spot holes and map edges.
 */
export function resolveSceneBackgroundHex3D(losMode: Drawing3DLosMode): string {
  return losMode === 'los' ? SCENE_BG_BLACK_HEX : SCENE_BG_DEFAULT_HEX;
}
const ERROR_FLASH_DURATION_MS = 480;
const ERROR_FLASH_HEX = 0xef4444;
const DEFAULT_FLOOR_SLAB_HEIGHT = WALL_THICKNESS - 0.004;
const DEFAULT_FLOOR_SLAB_Y_OFFSET = -0.002;
const DEFAULT_FLOOR_TOP_Y = DEFAULT_FLOOR_SLAB_HEIGHT * 0.5 + DEFAULT_FLOOR_SLAB_Y_OFFSET;
const HEX_SKIRT_Y_DROP = 0.015;
const DEFAULT_FLOOR_SKIRT_SHADE = 0.96;
const DEFAULT_FLOOR_CAPACITY = (DEFAULT_FLOOR_HALF_SPAN_XZ * 2 + 1) ** 2;
const ACTIVE_GRID_SQUARE_HALF_SPAN = 20;
const ACTIVE_GRID_HEX_RADIUS = 14;
const ACTIVE_GRID_Y_OFFSET = HALF_THICKNESS + 0.005;
const OVERLAY_EPSILON_PX = 0.25;
const MAX_VIEWER_LOS_DIST_SAMPLES = 1;
const DEFAULT_LOS_DIM_FLOOR = 0.25;
const FALLBACK_PALETTE_HEX = '#6b7280';
const LIGHT_XRAY_RENDER_ORDER = 100;
const LIGHT_PREVIEW_RENDER_ORDER = 3;
const LIGHT_PREVIEW_XRAY_RENDER_ORDER = 101;
const LIGHT_SELECTION_MOVE_THRESHOLD_SQ = 0.05 * 0.05;
const LIGHT_DIST_TIE_EPS = 1e-9;
const TOKEN_MODEL_KINDS: readonly TokenModelKind[] = [
  'pawn-glb',
  'sentinel',
  'tower',
  'behemoth',
];
const VIEWER_EYE_EPSILON = 1e-5;

/**
 * Resolves the TSL shader lighting/LoS uniform indices for the active `losMode`
 * and whether any placed lights exist on the map.
 */
export function resolveLightingUniforms3D(
  losMode: Drawing3DLosMode,
  lightCount: number
): { lightingMode: number; losMethod: number; losDimFloor: number } {
  const hasLights = lightCount > 0;
  if (losMode === 'all') {
    return {
      lightingMode: hasLights ? 1 : 0,
      losMethod: hasLights ? 2 : 0,
      losDimFloor: 0,
    };
  }
  return {
    lightingMode: hasLights ? 3 : 2,
    losMethod: hasLights ? 2 : 0,
    losDimFloor: losMode === 'dim' ? DEFAULT_LOS_DIM_FLOOR : 0,
  };
}

/**
 * Selects up to `maxActive` placed lights closest to `target`, breaking distance
 * ties deterministically by `lightAnchor3DString`.
 */
export function selectActiveLights3D(
  lights: readonly ILight3D[],
  gridType: GridType3D,
  target: WorldPoint3D,
  maxActive: number
): ILight3D[] {
  if (maxActive <= 0 || lights.length === 0) {
    return [];
  }
  const ranked = lights.map((light) => {
    const pos = getLight3DWorldPosition(gridType, light.position);
    const dx = pos.x - target.x;
    const dy = pos.y - target.y;
    const dz = pos.z - target.z;
    return {
      light,
      distSq: dx * dx + dy * dy + dz * dz,
      key: lightAnchor3DString(light.position),
    };
  });
  ranked.sort((a, b) => {
    if (Math.abs(a.distSq - b.distSq) > LIGHT_DIST_TIE_EPS) {
      return a.distSq - b.distSq;
    }
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });
  return ranked.slice(0, maxActive).map((entry) => entry.light);
}

// Reusable scratch objects (zero per-frame allocations)
const SCRATCH_MATRIX = new THREE.Matrix4();
const SCRATCH_POS = new THREE.Vector3();
const SCRATCH_QUAT = new THREE.Quaternion();
const SCRATCH_SCALE = new THREE.Vector3();
const SCRATCH_UP = new THREE.Vector3(0, 1, 0);
const SCRATCH_FWD = new THREE.Vector3();
const SCRATCH_NDC = new THREE.Vector3();
const SCRATCH_EDGE = new THREE.Vector3();
const SCRATCH_CAM_RIGHT = new THREE.Vector3();
const SCRATCH_COLOR = new THREE.Color();
const SCRATCH_BASE_FLOOR_COLOR = new THREE.Color(DEFAULT_FLOOR_HEX);
const SCRATCH_NOTE_POS = new THREE.Vector3();

function getPaletteColor(colourIndex: number, out: THREE.Color): THREE.Color {
  const len = hexColours.length;
  if (len === 0) {
    return out.set(FALLBACK_PALETTE_HEX);
  }
  const safeIdx = ((Math.trunc(colourIndex) % len) + len) % len;
  return out.set(hexColours[safeIdx]);
}

function getPaletteHex(colourIndex: number): string {
  const len = hexColours.length;
  if (len === 0) {
    return FALLBACK_PALETTE_HEX;
  }
  const safeIdx = ((Math.trunc(colourIndex) % len) + len) % len;
  return hexColours[safeIdx];
}

function stippleMode3DToIndex(mode: StippleMode3D): number {
  switch (mode) {
    case 'off':
      return 0;
    case 'corridor':
      return 1;
    case 'y-slice':
      return 4;
    default: {
      const exhaustive: never = mode;
      return exhaustive;
    }
  }
}

function resolveTokenModelKind(modelId: string | undefined): TokenModelKind {
  switch (modelId) {
    case 'tower':
      return 'tower';
    case 'sentinel':
      return 'sentinel';
    case 'behemoth':
      return 'behemoth';
    default:
      return 'pawn-glb';
  }
}

function hasActivePreview(preview: Drawing3DPreviewState | null | undefined): boolean {
  if (!preview) return false;
  return (
    (preview.walls?.length ?? 0) > 0 ||
    (preview.floors?.length ?? 0) > 0 ||
    (preview.tokens?.length ?? 0) > 0 ||
    (preview.lights?.length ?? 0) > 0
  );
}

function createWallPanelGeometry(width: number): THREE.BufferGeometry {
  return new THREE.BoxGeometry(width, INNER_SPAN, WALL_THICKNESS);
}

function createSquareFloorPanelGeometry(): THREE.BufferGeometry {
  return new THREE.BoxGeometry(INNER_SPAN, WALL_THICKNESS, INNER_SPAN);
}

function createHexFloorPanelGeometry(): THREE.BufferGeometry {
  const indexed = new THREE.CylinderGeometry(HEX_FLOOR_RADIUS, HEX_FLOOR_RADIUS, WALL_THICKNESS, 6);
  const flat = indexed.toNonIndexed();
  indexed.dispose();
  flat.computeVertexNormals();
  return flat;
}

function createDefaultFloorGeometry(gridType: GridType3D): THREE.BufferGeometry {
  if (gridType === 'square3d') {
    const geom = new THREE.BoxGeometry(1.0, DEFAULT_FLOOR_SLAB_HEIGHT, 1.0);
    geom.translate(0, DEFAULT_FLOOR_SLAB_Y_OFFSET, 0);
    return geom;
  }
  const indexed = new THREE.CylinderGeometry(
    HEX_RADIUS,
    HEX_RADIUS,
    DEFAULT_FLOOR_SLAB_HEIGHT,
    6
  );
  const flat = indexed.toNonIndexed();
  indexed.dispose();
  flat.translate(0, DEFAULT_FLOOR_SLAB_Y_OFFSET, 0);
  flat.computeVertexNormals();
  return flat;
}

function createHexVertexTriGeometry(): THREE.BufferGeometry {
  const indexed = new THREE.CylinderGeometry(HEX_VERTEX_TRI_RADIUS, HEX_VERTEX_TRI_RADIUS, 1.0, 3);
  const flat = indexed.toNonIndexed();
  indexed.dispose();
  flat.computeVertexNormals();
  return flat;
}

function createActiveGridGeometry(gridType: GridType3D): THREE.BufferGeometry {
  const positions: number[] = [];
  if (gridType === 'square3d') {
    const span = ACTIVE_GRID_SQUARE_HALF_SPAN;
    for (let i = -span; i <= span; i++) {
      positions.push(i, 0, -span, i, 0, span);
      positions.push(-span, 0, i, span, 0, i);
    }
  } else {
    const rMax = ACTIVE_GRID_HEX_RADIUS;
    for (let r = -rMax; r <= rMax; r++) {
      for (let q = -rMax; q <= rMax; q++) {
        if (Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r)) > rMax) continue;
        const c = cellCenterToWorld('hex3d', { x: q, y: 0, z: r });
        for (let k = 0; k < 6; k++) {
          const a0 = ((k * 60 + 30) * Math.PI) / 180;
          const a1 = (((k + 1) * 60 + 30) * Math.PI) / 180;
          positions.push(
            c.x + Math.cos(a0) * HEX_RADIUS,
            0,
            c.z + Math.sin(a0) * HEX_RADIUS,
            c.x + Math.cos(a1) * HEX_RADIUS,
            0,
            c.z + Math.sin(a1) * HEX_RADIUS
          );
        }
      }
    }
  }
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  return geom;
}

function createLuminousPreviewMaterial(): MeshBasicNodeMaterial {
  const mat = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const rimNode = Fn(() => {
    const n = normalize(normalWorld);
    const v = normalize(cameraPosition.sub(positionWorld));
    return pow(clamp(float(1.0).sub(abs(dot(n, v))), 0.0, 1.0), 2.1);
  });
  mat.colorNode = Fn(() => {
    const rim = rimNode();
    return instanceColor.mul(rim.mul(1.35).add(0.45));
  })();
  mat.opacityNode = Fn(() => {
    const rim = rimNode();
    return clamp(rim.mul(0.62).add(0.26), 0.0, 0.92);
  })();
  return mat;
}

function createTokenGhostMaterial(hex: string): MeshBasicNodeMaterial {
  const c = new THREE.Color(hex);
  const mat = new MeshBasicNodeMaterial({
    color: c,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const rimNode = Fn(() => {
    const n = normalize(normalWorld);
    const v = normalize(cameraPosition.sub(positionWorld));
    return pow(clamp(float(1.0).sub(abs(dot(n, v))), 0.0, 1.0), 2.0);
  });
  mat.colorNode = Fn(() => {
    const rim = rimNode();
    return vec3(c.r, c.g, c.b).mul(rim.mul(1.3).add(0.5));
  })();
  mat.opacityNode = Fn(() => {
    const rim = rimNode();
    return clamp(rim.mul(0.58).add(0.28), 0.0, 0.9);
  })();
  return mat;
}

function tokenOverlaysEqual(
  a: readonly ProjectedTokenOverlay3D[],
  b: readonly ProjectedTokenOverlay3D[]
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const pa = a[i];
    const pb = b[i];
    if (
      pa.id !== pb.id ||
      pa.name !== pb.name ||
      pa.text !== pb.text ||
      pa.colour !== pb.colour ||
      pa.spriteUrl !== pb.spriteUrl ||
      pa.visible !== pb.visible ||
      pa.selectable !== pb.selectable ||
      pa.selected !== pb.selected ||
      (pa.errorFlash ?? false) !== (pb.errorFlash ?? false) ||
      Math.abs(pa.screenX - pb.screenX) > OVERLAY_EPSILON_PX ||
      Math.abs(pa.screenY - pb.screenY) > OVERLAY_EPSILON_PX ||
      Math.abs(pa.radiusPx - pb.radiusPx) > OVERLAY_EPSILON_PX
    ) {
      return false;
    }
  }
  return true;
}

function noteOverlaysEqual(
  a: readonly ProjectedNote3D[],
  b: readonly ProjectedNote3D[]
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const pa = a[i];
    const pb = b[i];
    if (
      pa.id !== pb.id ||
      pa.text !== pb.text ||
      pa.colour !== pb.colour ||
      pa.visibleToPlayers !== pb.visibleToPlayers ||
      Math.abs(pa.clientX - pb.clientX) > OVERLAY_EPSILON_PX ||
      Math.abs(pa.clientY - pb.clientY) > OVERLAY_EPSILON_PX
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Determines whether a token should be mounted and projected under the active
 * LoS mode. In strict `'los'` mode:
 * - Active viewers and player-owned tokens stay visible.
 * - Non-viewer tokens fail closed when no viewer eyes or occupancy grid exist.
 * - Otherwise a non-viewer token is visible iff ANY of its occupied 3D cells
 *   (from `getTokenOccupiedCells3D`) is visible to at least one viewer.
 */
export function isTokenVisibleInLos3D(params: {
  readonly gridType: GridType3D;
  readonly token: Drawing3DTokenInput;
  readonly losMode: Drawing3DLosMode;
  readonly occupancyGrid: OccupancyGrid3D | null;
  readonly viewerEyes: readonly WorldPoint3D[];
}): boolean {
  if (params.losMode !== 'los') {
    return true;
  }
  if (params.token.isViewer === true || params.token.owned === true) {
    return true;
  }
  if (params.viewerEyes.length === 0 || params.occupancyGrid === null) {
    return false;
  }
  const mapType = params.gridType === 'square3d' ? MapType.Square3D : MapType.Hex3D;
  const occupiedCells = getTokenOccupiedCells3D(mapType, params.token.anchor, params.token.size);
  return occupiedCells.some((cell) =>
    isCellVisibleToAnyViewer(
      params.occupancyGrid!,
      params.viewerEyes,
      cell,
      MAX_VIEWER_LOS_DIST_SAMPLES
    )
  );
}

/**
 * Filters tokens to only those visible under the active LoS mode so culled
 * enemies are omitted from both 3D pawn meshes and projected React overlays.
 */
export function filterVisibleTokensForLos3D(params: {
  readonly gridType: GridType3D;
  readonly tokens: readonly Drawing3DTokenInput[];
  readonly losMode: Drawing3DLosMode;
  readonly occupancyGrid: OccupancyGrid3D | null;
  readonly viewerEyes: readonly WorldPoint3D[];
}): Drawing3DTokenInput[] {
  if (params.losMode !== 'los') {
    return [...params.tokens];
  }
  return params.tokens.filter((token) =>
    isTokenVisibleInLos3D({
      gridType: params.gridType,
      token,
      losMode: params.losMode,
      occupancyGrid: params.occupancyGrid,
      viewerEyes: params.viewerEyes,
    })
  );
}

interface ActiveTokenRecord {
  input: Drawing3DTokenInput;
  readonly anchorWorldCenter: THREE.Vector3;
  readonly anchorWorldRadius: number;
  readonly baseX: number;
  readonly baseY: number;
  readonly baseZ: number;
  selected: boolean;
}

interface ActiveCellNoteRecord {
  readonly input: Drawing3DNoteInput;
  readonly worldPos: THREE.Vector3;
}

interface PreviewFloorMeshPair {
  readonly gridType: GridType3D;
  readonly geom: THREE.BufferGeometry;
  readonly mesh: THREE.InstancedMesh;
}

interface ViewerBakedEyeState {
  x: number;
  y: number;
  z: number;
  valid: boolean;
}

interface WarmupMeshRestoreState {
  readonly mesh: THREE.InstancedMesh;
  readonly visible: boolean;
  readonly count: number;
  readonly isPreview: boolean;
}

/**
 * Defense-in-depth visibility guard for occluded light X-ray passes:
 * strict `'los'` mode never leaks occluded light silhouettes regardless of caller flags.
 */
export function shouldShowLightXray3D(
  showLightXray: boolean | undefined,
  losMode: Drawing3DLosMode,
  lightCount: number
): boolean {
  return Boolean(showLightXray && losMode !== 'los' && lightCount > 0);
}

/**
 * Returns the occupancy grid cells that must be covered for `viewers`: each
 * viewer's base anchor cell plus its resolved LoS eye cell (which rises up to
 * `anchor.y + size - 1` for size 2..4 tokens and may differ in X/Z on hex
 * vertex anchors).
 */
export function getViewerOccupancyCells3D(
  gridType: GridType3D,
  viewers: readonly Drawing3DViewerInput[]
): GridCoord3D[] {
  const cells: GridCoord3D[] = [];
  for (let i = 0; i < viewers.length; i++) {
    const v = viewers[i];
    const anchorCell: GridCoord3D = { x: v.anchor.x, y: v.anchor.y, z: v.anchor.z };
    cells.push(anchorCell);
    const eye = getToken3DEyeWorldPosition(gridType, v.anchor, v.size);
    const eyeCell = worldToCellCoord(gridType, eye.x, eye.y, eye.z);
    if (
      eyeCell.x !== anchorCell.x ||
      eyeCell.y !== anchorCell.y ||
      eyeCell.z !== anchorCell.z
    ) {
      cells.push(eyeCell);
    }
  }
  return cells;
}

/**
 * Returns true if any in-window face or viewer occupancy cell (including large
 * token eye heights) extends vertically beyond `bounds.min.y..bounds.max.y`.
 */
export function hasOutOfRangeOccupancyY3D(
  gridType: GridType3D,
  viewers: readonly Drawing3DViewerInput[],
  faces: readonly IFace3D[],
  bounds: WindowBounds3D
): boolean {
  const { min, max } = bounds;
  const viewerCells = getViewerOccupancyCells3D(gridType, viewers);
  for (let i = 0; i < viewerCells.length; i++) {
    const c = viewerCells[i];
    if (c.x >= min.x && c.x <= max.x && c.z >= min.z && c.z <= max.z) {
      if (c.y < min.y || c.y > max.y) return true;
    }
  }
  for (let i = 0; i < faces.length; i++) {
    const p = faces[i].position;
    if (p.x >= min.x && p.x <= max.x && p.z >= min.z && p.z <= max.z) {
      if (p.y < min.y || p.y > max.y) return true;
    }
  }
  return false;
}

/**
 * Resolves active viewer eye positions for GPU/CPU Grid-DDA, excluding any viewer
 * whose eye cell lies outside `occupancyBounds`. An out-of-window viewer's surrounding
 * walls are not populated in `OccupancyGrid3D`, so tracing rays from it would see
 * straight through unloaded walls into sealed rooms or exterior space.
 */
export function filterInBoundsViewerEyes3D(
  gridType: GridType3D,
  viewers: readonly Drawing3DViewerInput[],
  occupancyBounds: WindowBounds3D | null,
  maxViewers: number = MAX_VIEWERS
): WorldPoint3D[] {
  const eyes: WorldPoint3D[] = [];
  for (let i = 0; i < viewers.length && eyes.length < maxViewers; i++) {
    const v = viewers[i];
    const eye = getToken3DEyeWorldPosition(gridType, v.anchor, v.size);
    if (occupancyBounds !== null) {
      const eyeCell = worldToCellCoord(gridType, eye.x, eye.y, eye.z);
      if (!isCoordInBounds(eyeCell, occupancyBounds)) {
        continue;
      }
    }
    eyes.push(eye);
  }
  return eyes;
}

/**
 * Production Three.js WebGPU/WebGL2 + TSL 3D map renderer.
 * Strictly isolated from the 2D `src/models/three/` renderer stack.
 * Performs zero GPU-to-CPU readbacks.
 */
export class Drawing3D {
  private readonly _cameraController: CameraController3D;
  private readonly _scheduler: RenderScheduler3D;
  private _container: HTMLElement | null = null;
  private _canvas: HTMLCanvasElement | null = null;
  private _rendererCore: RendererCore3D | null = null;
  private _resizeObserver: ResizeObserver | null = null;

  private _scene: THREE.Scene | null = null;
  private _explicitGeomGroup: THREE.Group | null = null;
  private _tokenGroup: THREE.Group | null = null;
  private _previewGroup: THREE.Group | null = null;

  private _occupancyGrid: OccupancyGrid3D | null = null;
  private _occupancyBounds: WindowBounds3D | null = null;
  private _defaultFloorWindow: WindowBounds3D | null = null;
  private _defaultFloorRect: WorldRectXZ | null = null;
  private _lastOccupancyMap = new Map<string, FaceOccupancy>();
  private _explicitY0FloorKeys = new Set<string>();
  private _lastExplicitY0Signature = '';
  private _lastExplicitGeomSignature = '';
  private _lastDefaultFloorSignature = '';
  private _lastTokenMeshSignature = '';
  private _lastSelectionRingSignature = '';
  private _lastNoteSignature = '';

  private _materialsGridType: GridType3D | null = null;
  private _viewerAtlasBaker: TileSelectiveAtlasBaker3D | null = null;
  private _viewerAtlasNeedsClear = true;
  private _viewerBakedEyes: ViewerBakedEyeState[] = Array.from(
    { length: MAX_VIEWERS },
    () => ({ x: 0, y: 0, z: 0, valid: false })
  );
  private _viewerDirtyTiles = new Set<number>();

  private _lightAtlasBaker: TileSelectiveAtlasBaker3D | null = null;
  private _lightAtlasNeedsClear = true;
  private _lightAtlasSlots: LightAtlasSlot3D[] = createLightAtlasSlots(MAX_LIGHTS);

  private _uniforms: ProductionShaderUniforms | null = null;
  private _materials: ProductionMaterialBundle | null = null;
  private _tokenMeshes = new Map<TokenModelKind, THREE.InstancedMesh>();
  private _templates: Record<TokenModelKind, LoadedTokenTemplate> | null = null;

  private _explicitGeometries: THREE.BufferGeometry[] = [];
  private _explicitMeshes: THREE.InstancedMesh[] = [];
  private _defaultFloorMesh: THREE.InstancedMesh | null = null;
  private _defaultFloorGeom: THREE.BufferGeometry | null = null;
  private _defaultFloorSkirtMesh: THREE.InstancedMesh | null = null;
  private _defaultFloorSkirtGeom: THREE.BufferGeometry | null = null;
  private _defaultFloorGridType: GridType3D | null = null;

  private _activeGridLines: THREE.LineSegments | null = null;
  private _activeGridGeom: THREE.BufferGeometry | null = null;
  private _activeGridMat: THREE.LineBasicMaterial | null = null;
  private _activeGridGridType: GridType3D | null = null;

  private _previewMaterial: MeshBasicNodeMaterial | null = null;
  private _previewWallGeom: THREE.BufferGeometry | null = null;
  private _previewWallMesh: THREE.InstancedMesh | null = null;
  private _previewFloorPair: PreviewFloorMeshPair | null = null;
  private _previewTokenGroup: THREE.Group | null = null;
  private _previewTokenMaterials = new Map<string, MeshBasicNodeMaterial>();
  private _previewLightMat: THREE.MeshBasicMaterial | null = null;
  private _previewLightMesh: THREE.InstancedMesh | null = null;
  private _previewLightXrayMesh: THREE.InstancedMesh | null = null;

  private _lightSphereGeom: THREE.SphereGeometry | null = null;
  private _lightFixtureMesh: THREE.InstancedMesh | null = null;
  private _lightXrayMesh: THREE.InstancedMesh | null = null;
  private _lastLightsSignature = '';
  private _lastLightSelectionTarget = new THREE.Vector3(NaN, NaN, NaN);

  private _selectionRingGeom: THREE.BufferGeometry | null = null;
  private _selectionRingMat: THREE.MeshBasicMaterial | null = null;
  private _selectionRingMesh: THREE.InstancedMesh | null = null;
  private _selectionRingGridType: GridType3D | null = null;

  private _errorFlashRingGeom: THREE.BufferGeometry | null = null;
  private _errorFlashRingMat: THREE.MeshBasicMaterial | null = null;
  private _errorFlashRingMesh: THREE.Mesh | null = null;
  private _errorFlashRingGridType: GridType3D | null = null;
  private _errorFlashTokenId: string | null = null;
  private _errorFlashExpiresAt = 0;

  private _displaySettings: DisplaySettings3D | null = null;
  private _snapshot: Drawing3DSnapshot | null = null;
  private _activeY = 0;
  private _viewerEyes: WorldPoint3D[] = [];
  private _tokenRecords: ActiveTokenRecord[] = [];
  private _noteRecords: ActiveCellNoteRecord[] = [];

  private _overlaysCallback: OverlaysCallback | null = null;
  private _lastProjectedTokens: ProjectedTokenOverlay3D[] = [];
  private _lastProjectedNotes: ProjectedNote3D[] = [];
  private _hasEmittedOverlays = false;

  private _lastFrameMs = 0;
  private _syncGen = 0;
  private _previewSyncGen = 0;
  private _initGen = 0;
  private _initializing = false;
  private _initialized = false;
  private _awaitingWarmup = false;
  private _warmingUp = false;
  private _warmupPromise: Promise<void> | null = null;
  private _renderRequestedDuringWarmup = false;
  private _disposed = false;
  private _hasInitialCameraTarget = false;

  private readonly _handleVisibilityChange = (): void => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      this._requestRender();
    }
  };

  private readonly _handleContextRestored = (): void => {
    if (this._disposed) {
      return;
    }
    this._markAllActiveViewersDirty();
    this._viewerAtlasNeedsClear = true;
    markAllActiveLightsDirty3D(this._lightAtlasSlots);
    this._lightAtlasNeedsClear = true;
    this._requestRender();
  };

  constructor() {
    this._cameraController = new CameraController3D(16 / 9);
    this._scheduler = new RenderScheduler3D({
      onFrame: () => this._renderSingleFrame(false),
      hasPendingWork: () => this._hasPendingRenderWork(),
    });
  }

  get cameraController(): CameraController3D {
    return this._cameraController;
  }

  get occupancyGrid(): OccupancyGrid3D | null {
    return this._occupancyGrid;
  }

  async init(
    container: HTMLElement,
    displaySettings: DisplaySettings3D,
    options?: Drawing3DInitOptions
  ): Promise<AdapterDiagnostics> {
    if (this._disposed) {
      throw new Error('Cannot initialize a disposed Drawing3D instance');
    }
    if (this._initializing || this._initialized) {
      throw new Error('Drawing3D.init() cannot be called twice without dispose()');
    }

    const myGen = ++this._initGen;
    this._initializing = true;
    try {
      this._container = container;
      this._displaySettings = { ...displaySettings };

      const rect = container.getBoundingClientRect();
      const aspect = rect.width > 0 && rect.height > 0 ? rect.width / rect.height : 16 / 9;
      this._cameraController.setAspect(aspect);

      const scene = new THREE.Scene();
      scene.background = new THREE.Color('#0c101a');
      this._scene = scene;

      const explicitGeomGroup = new THREE.Group();
      const tokenGroup = new THREE.Group();
      const previewGroup = new THREE.Group();
      scene.add(explicitGeomGroup);
      scene.add(tokenGroup);
      scene.add(previewGroup);
      this._explicitGeomGroup = explicitGeomGroup;
      this._tokenGroup = tokenGroup;
      this._previewGroup = previewGroup;

      // 1. Load GLB pawn template (with procedural fallback if GLB fails) + procedural archetypes
      const procedural = buildProceduralTokenTemplates();
      let glbPawn: LoadedTokenTemplate;
      try {
        glbPawn = await loadGlbPawnTemplate();
      } catch (err) {
        console.warn('Drawing3D failed to load token-pawn.glb; using procedural fallback:', err);
        glbPawn = {
          kind: 'pawn-glb',
          bodyGeometries: procedural.sentinel.bodyGeometries.map((g) => g.clone()),
          mergedBodyGeometry: procedural.sentinel.mergedBodyGeometry.clone(),
          anchorCenter: procedural.sentinel.anchorCenter.clone(),
          anchorRadius: procedural.sentinel.anchorRadius,
          source: 'procedural',
        };
      }

      if (this._disposed || myGen !== this._initGen) {
        disposeTokenTemplate(glbPawn);
        disposeTokenTemplate(procedural.sentinel);
        disposeTokenTemplate(procedural.tower);
        disposeTokenTemplate(procedural.behemoth);
        return {
          requestedBackend: 'webgpu',
          activeBackend: 'unknown',
          gpuVendor: 'disposed',
          gpuArchitecture: '',
          gpuDevice: '',
          gpuDescription: '',
          webglRenderer: '',
          maxTextureSize: 0,
        };
      }

      this._templates = {
        'pawn-glb': glbPawn,
        sentinel: procedural.sentinel,
        tower: procedural.tower,
        behemoth: procedural.behemoth,
      };

      // 2. Initialize WebGPU/WebGL2 renderer via shared RendererCore3D
      const rendererCore = new RendererCore3D({
        container,
        onError: (message, err) => {
          console.error(message, err);
        },
      });
      this._rendererCore = rendererCore;

      const diag = await rendererCore.init({
        backend: 'auto',
        renderScale: displaySettings.renderScale,
        upscaler: displaySettings.upscaler,
        scene,
        camera: this._cameraController.activeCamera,
      });

      if (this._disposed || myGen !== this._initGen) {
        rendererCore.dispose();
        return diag;
      }

      // 3. Observe container resizes, camera mutations, tab visibility, and context restore
      if (typeof ResizeObserver !== 'undefined') {
        const ro = new ResizeObserver(() => {
          this._handleResize();
        });
        ro.observe(container);
        this._resizeObserver = ro;
      }

      this._cameraController.setOnChange(() => this._requestRender());
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', this._handleVisibilityChange);
      }
      if (rendererCore.renderer?.domElement) {
        this._canvas = rendererCore.renderer.domElement;
        this._canvas.addEventListener('webglcontextrestored', this._handleContextRestored);
      }

      this._awaitingWarmup = options?.deferRenderUntilWarmup === true;
      this._initialized = true;

      // 4. If a snapshot arrived before init() resolved, materialize it now
      if (this._snapshot) {
        this._syncAllFromSnapshot(this._snapshot, true);
      }

      return diag;
    } finally {
      this._initializing = false;
    }
  }

  /**
   * Pre-compiles all production shader pipelines and offscreen baker scenes,
   * bakes every initial dirty viewer and active light tile, renders frame 1,
   * and transitions into demand-driven 0-FPS scheduling.
   */
  async warmupAndRenderFirstFrame(): Promise<void> {
    if (
      this._disposed ||
      !this._initialized ||
      !this._rendererCore?.renderer ||
      !this._scene ||
      !this._snapshot
    ) {
      return;
    }
    if (this._warmupPromise !== null) {
      return this._warmupPromise;
    }

    const warmupPromise = this._runWarmupAndRenderFirstFrame();
    this._warmupPromise = warmupPromise;
    try {
      await warmupPromise;
    } finally {
      if (this._warmupPromise === warmupPromise) {
        this._warmupPromise = null;
      }
    }
  }

  private async _runWarmupAndRenderFirstFrame(): Promise<void> {
    const myGen = this._initGen;
    const rendererCore = this._rendererCore;
    const scene = this._scene;
    const snapshot = this._snapshot;
    if (!rendererCore?.renderer || !scene || !snapshot) {
      return;
    }

    // Cancel any pre-existing rAF queued before warmup and suppress renders until
    // prewarm meshes are restored and all shader pipelines + bakers have compiled.
    this._warmingUp = true;
    this._renderRequestedDuringWarmup = false;
    this._scheduler.cancelPending();

    try {
      if (!this._materials || !this._viewerAtlasBaker || !this._lightAtlasBaker) {
        this._syncAllFromSnapshot(snapshot, true);
      }
      const materials = this._materials;
      const viewerBaker = this._viewerAtlasBaker;
      const lightBaker = this._lightAtlasBaker;
      if (!materials || !viewerBaker || !lightBaker) {
        return;
      }

      const warmupRestore: WarmupMeshRestoreState[] = [];
      const prewarmMeshes: readonly { mesh: THREE.InstancedMesh | null | undefined; isPreview: boolean }[] = [
        { mesh: this._lightFixtureMesh, isPreview: false },
        { mesh: this._lightXrayMesh, isPreview: false },
        { mesh: this._selectionRingMesh, isPreview: false },
        { mesh: this._previewWallMesh, isPreview: true },
        { mesh: this._previewLightMesh, isPreview: true },
        { mesh: this._previewLightXrayMesh, isPreview: true },
        { mesh: this._tokenMeshes.get('pawn-glb'), isPreview: false },
      ];
      for (const { mesh, isPreview } of prewarmMeshes) {
        if (!mesh) continue;
        if (!mesh.visible || mesh.count === 0) {
          warmupRestore.push({ mesh, visible: mesh.visible, count: mesh.count, isPreview });
          mesh.visible = true;
          mesh.count = Math.max(1, mesh.count);
        }
      }

      const syncGenBefore = this._syncGen;
      const previewSyncGenBefore = this._previewSyncGen;
      try {
        await rendererCore.compileAsync(scene, this._cameraController.activeCamera);
      } finally {
        if (!this._disposed && myGen === this._initGen) {
          for (const entry of warmupRestore) {
            const unchanged = entry.isPreview
              ? this._previewSyncGen === previewSyncGenBefore
              : this._syncGen === syncGenBefore;
            if (unchanged) {
              entry.mesh.visible = entry.visible;
              entry.mesh.count = entry.count;
            }
          }
        }
      }

      if (this._disposed || myGen !== this._initGen) {
        return;
      }

      if (this._viewerAtlasBaker && this._materials) {
        const viewerBake = this._viewerAtlasBaker.getBakeSceneAndCamera(
          this._materials.viewerBakerMaterial
        );
        await rendererCore.compileAsync(viewerBake.scene, viewerBake.camera);
        if (this._disposed || myGen !== this._initGen) {
          return;
        }
      }

      if (this._lightAtlasBaker && this._materials) {
        const lightBake = this._lightAtlasBaker.getBakeSceneAndCamera(
          this._materials.lightBakerMaterial
        );
        await rendererCore.compileAsync(lightBake.scene, lightBake.camera);
        if (this._disposed || myGen !== this._initGen) {
          return;
        }
      }

      this._renderSingleFrame(true, true);
      this._scheduler.recordExternalRender();
      const followUpRender =
        this._renderRequestedDuringWarmup || this._hasPendingRenderWork();
      this._warmingUp = false;
      this._awaitingWarmup = false;
      this._renderRequestedDuringWarmup = false;
      if (!this._disposed && myGen === this._initGen && followUpRender) {
        this._requestRender();
      }
    } finally {
      this._warmingUp = false;
      this._awaitingWarmup = false;
      this._renderRequestedDuringWarmup = false;
    }
  }

  applyDisplaySettings(settings: DisplaySettings3D): void {
    const prev = this._displaySettings;
    this._displaySettings = { ...settings };
    const renderChanged =
      prev === null ||
      prev.stippleMode !== settings.stippleMode ||
      prev.stippleCorridorWidth !== settings.stippleCorridorWidth ||
      prev.shadowMapSize !== settings.shadowMapSize ||
      prev.renderScale !== settings.renderScale ||
      prev.upscaler !== settings.upscaler;

    if (this._uniforms) {
      this._uniforms.uStippleMode.value = stippleMode3DToIndex(settings.stippleMode);
      this._uniforms.uStippleWidth.value = clampStippleCorridorWidth(
        settings.stippleCorridorWidth
      );
    }
    if (prev?.shadowMapSize !== settings.shadowMapSize && this._lightAtlasBaker && !this._disposed) {
      const nextTex = this._lightAtlasBaker.resize(settings.shadowMapSize);
      if (this._uniforms) {
        this._uniforms.lightAtlasTexNode.value = nextTex;
        this._uniforms.uLightAtlasTileSize.value = settings.shadowMapSize;
      }
      markAllActiveLightsDirty3D(this._lightAtlasSlots);
      this._lightAtlasNeedsClear = true;
    }
    if (
      this._rendererCore &&
      this._scene &&
      !this._disposed &&
      (prev?.renderScale !== settings.renderScale || prev?.upscaler !== settings.upscaler)
    ) {
      this._rendererCore.setDisplayOptions(
        settings.renderScale,
        settings.upscaler,
        this._scene,
        this._cameraController.activeCamera
      );
    }
    if (renderChanged) {
      this._requestRender();
    }
  }

  syncScene(snapshot: Drawing3DSnapshot): void {
    const prev = this._snapshot;
    this._snapshot = snapshot;
    this._activeY = Math.trunc(snapshot.activeY);

    if (this._disposed || !this._scene || !this._rendererCore?.renderer) {
      return;
    }

    if (!this._hasInitialCameraTarget || prev?.gridType !== snapshot.gridType) {
      this._hasInitialCameraTarget = true;
      const center = cellCenterToWorld(snapshot.gridType, { x: 0, y: this._activeY, z: 0 });
      this._cameraController.applyConfig({
        mode: 'diablo-persp',
        fov: 32,
        pitchDeg: 50,
        yawDeg: 35,
        zoom: 16,
        target: center,
      });
    }

    const forceOccupancyReset =
      prev === null ||
      prev.gridType !== snapshot.gridType ||
      prev.options3d.defaultFloor !== snapshot.options3d.defaultFloor;

    this._syncAllFromSnapshot(snapshot, forceOccupancyReset);
    this._requestRender();
  }

  /**
   * Fast preview-only update used on `mousemove` hover/drag so preview meshes
   * refresh without face sorting, occupancy diffing, or token-mesh rebuilds.
   */
  syncPreview(
    hoverPreview: Drawing3DPreviewState | null,
    dragPreview: Drawing3DPreviewState | null,
    marqueeRect: Drawing3DMarqueeRect | null
  ): void {
    const prev = this._snapshot;
    if (!prev) {
      return;
    }
    const next: Drawing3DSnapshot = {
      ...prev,
      hoverPreview,
      dragPreview,
      marqueeRect,
    };
    this._snapshot = next;
    if (this._disposed || !this._scene || !this._rendererCore?.renderer) {
      return;
    }
    this._rebuildPreviews(next);
    this._requestRender();
  }

  setCameraMode(mode: 'diablo-persp' | 'top-down'): void {
    const nextPitch = mode === 'top-down' ? 89 : 50;
    this._cameraController.applyConfig({
      mode,
      fov: 32,
      pitchDeg: nextPitch,
      yawDeg: this._cameraController.yawDeg,
      zoom: this._cameraController.zoom,
    });
    this._syncCameraUniforms();
    this._handleResize();
    this._requestRender();
  }

  resetView(target?: WorldPoint3D): void {
    const gridType = this._snapshot?.gridType ?? 'square3d';
    const nextTarget =
      target ?? cellCenterToWorld(gridType, { x: 0, y: this._activeY, z: 0 });
    const mode = this._cameraController.mode === 'top-down' ? 'top-down' : 'diablo-persp';
    this._cameraController.applyConfig({
      mode,
      fov: 32,
      pitchDeg: mode === 'top-down' ? 89 : 50,
      yawDeg: 35,
      zoom: 16,
      target: nextTarget,
    });
    this._syncCameraUniforms();
    this._maybeRecenterWindows();
    this._handleResize();
    this._requestRender();
  }

  setActiveY(y: number): void {
    const nextY = Math.trunc(y);
    this._activeY = nextY;
    const t = this._cameraController.target;
    this._cameraController.setTarget(t.x, nextY + 0.5, t.z);
    this._syncCameraUniforms();
    this._updateActiveGridTransform();
    this._maybeRecenterWindows();
    this._requestRender();
  }

  /**
   * Pans the camera target to `target` (optionally updating `activeY`) while preserving
   * the user's current zoom, yaw, and pitch.
   */
  focusTarget(target: WorldPoint3D, activeY?: number): void {
    if (activeY !== undefined) {
      this._activeY = Math.trunc(activeY);
    }
    this._cameraController.setTarget(target.x, target.y, target.z);
    this._syncCameraUniforms();
    this._updateActiveGridTransform();
    this._maybeRecenterWindows();
    this._requestRender();
  }

  /**
   * Triggers a brief red highlight flash on the given token (both 3D base ring and
   * projected portrait overlay) to indicate a rejected selection attempt.
   */
  flashTokenError(tokenId: string): void {
    if (this._disposed) return;
    this._errorFlashTokenId = tokenId;
    this._errorFlashExpiresAt = performance.now() + ERROR_FLASH_DURATION_MS;
    this._requestRender();
  }

  onOverlaysUpdate(cb: OverlaysCallback): void {
    this._overlaysCallback = cb;
    if (this._hasEmittedOverlays) {
      cb(this._lastProjectedTokens, this._lastProjectedNotes);
    }
  }

  getDebugInfo(): DebugInfo3D | null {
    const snapshot = this._snapshot;
    if (this._disposed || !snapshot) {
      return null;
    }
    const cam = this._cameraController.activeCamera;
    const t = this._cameraController.target;
    const camCell = this._getCameraCellCoord(snapshot.gridType);
    const occGrid = this._occupancyGrid;
    let activeLights = 0;
    for (let i = 0; i < this._lightAtlasSlots.length; i++) {
      if (this._lightAtlasSlots[i].active) {
        activeLights++;
      }
    }
    const diag = this._rendererCore?.getDiagnostics(true);
    return {
      gridType: snapshot.gridType,
      activeY: this._activeY,
      cameraMode: this._cameraController.mode,
      cameraPos: { x: cam.position.x, y: cam.position.y, z: cam.position.z },
      cameraTarget: { x: t.x, y: t.y, z: t.z },
      cameraCell: camCell,
      yawDeg: this._cameraController.yawDeg,
      pitchDeg: this._cameraController.pitchDeg,
      zoom: this._cameraController.zoom,
      fov: this._cameraController.fov,
      losMode: snapshot.losMode,
      viewerCount: this._viewerEyes.length,
      viewers: this._viewerEyes.map((v) => ({ x: v.x, y: v.y, z: v.z })),
      totalLights: snapshot.lights?.length ?? 0,
      activeLights,
      maxShadowLights: MAX_LIGHTS,
      occupancyBounds: this._occupancyBounds,
      occupancySize: occGrid
        ? { x: occGrid.sizeX, y: occGrid.sizeY, z: occGrid.sizeZ }
        : null,
      defaultFloor: snapshot.options3d.defaultFloor,
      defaultFloorRect: this._defaultFloorRect,
      backend: diag?.activeBackend ?? 'unknown',
      gpuVendor: diag?.gpuVendor ?? 'unknown',
      renderState: this._scheduler.state,
      renderedFrames: this._scheduler.renderedFrames,
      pendingLightBakes: countDirtyLightSlots3D(this._lightAtlasSlots),
      lastFrameMs: this._lastFrameMs,
    };
  }

  getViewportRect(): DOMRect | null {
    if (!this._container) return null;
    return this._container.getBoundingClientRect();
  }

  dispose(): void {
    this._initGen++;
    this._disposed = true;
    this._awaitingWarmup = false;

    this._scheduler.dispose();
    this._cameraController.setOnChange(null);

    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this._handleVisibilityChange);
    }
    if (this._canvas) {
      this._canvas.removeEventListener('webglcontextrestored', this._handleContextRestored);
      this._canvas = null;
    }

    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }

    this._disposeSceneBindings();
    this._disposeActiveGrid();
    this._disposePreviewResources();
    this._disposeSelectionRingResources();
    this._disposeErrorFlashRingResources();

    if (this._lightSphereGeom) {
      this._lightSphereGeom.dispose();
      this._lightSphereGeom = null;
    }

    if (this._templates) {
      disposeTokenTemplate(this._templates['pawn-glb']);
      disposeTokenTemplate(this._templates.sentinel);
      disposeTokenTemplate(this._templates.tower);
      disposeTokenTemplate(this._templates.behemoth);
      this._templates = null;
    }

    if (this._rendererCore) {
      this._rendererCore.dispose();
      this._rendererCore = null;
    }

    this._scene = null;
    this._explicitGeomGroup = null;
    this._tokenGroup = null;
    this._previewGroup = null;
    this._container = null;
    this._overlaysCallback = null;
  }

  private _requestRender(): void {
    if (this._disposed || !this._initialized || this._awaitingWarmup) {
      return;
    }
    if (this._warmingUp) {
      this._renderRequestedDuringWarmup = true;
      return;
    }
    this._scheduler.requestRender();
  }

  private _hasPendingRenderWork(): boolean {
    if (this._disposed) {
      return false;
    }
    const viewerWork =
      this._viewerDirtyTiles.size > 0 &&
      this._snapshot !== null &&
      this._snapshot.losMode !== 'all' &&
      this._viewerEyes.length > 0;
    return (
      this._errorFlashTokenId !== null ||
      viewerWork ||
      countDirtyLightSlots3D(this._lightAtlasSlots) > 0
    );
  }

  private _markAllActiveViewersDirty(): void {
    for (let i = 0; i < this._viewerEyes.length; i++) {
      this._viewerDirtyTiles.add(i);
    }
  }

  private _resetViewerBakedEyes(): void {
    for (let i = 0; i < this._viewerBakedEyes.length; i++) {
      this._viewerBakedEyes[i].valid = false;
    }
    this._viewerDirtyTiles.clear();
  }

  private _getCameraCellCoord(gridType: GridType3D): GridCoord3D {
    const t = this._cameraController.target;
    const cell = worldToCellCoord(gridType, t.x, this._activeY, t.z);
    return { x: cell.x, y: this._activeY, z: cell.z };
  }

  private _hasOutOfRangeY(snapshot: Drawing3DSnapshot, bounds: WindowBounds3D): boolean {
    return hasOutOfRangeOccupancyY3D(
      snapshot.gridType,
      snapshot.viewers,
      snapshot.faces,
      bounds
    );
  }

  private _syncAllFromSnapshot(snapshot: Drawing3DSnapshot, forceOccupancyReset: boolean): void {
    this._syncGen++;
    const camCell = this._getCameraCellCoord(snapshot.gridType);
    const camWorld = cellCenterToWorld(snapshot.gridType, camCell);
    const needsMaterialInit =
      this._materials === null ||
      this._uniforms === null ||
      this._materialsGridType !== snapshot.gridType ||
      this._viewerAtlasBaker === null ||
      this._lightAtlasBaker === null;

    let nextOccBounds: WindowBounds3D | null = null;
    let needsOccUpdate =
      forceOccupancyReset ||
      needsMaterialInit ||
      this._occupancyGrid === null ||
      this._occupancyBounds === null ||
      shouldRecenterWindow(this._occupancyBounds, camCell, DEFAULT_OCCUPANCY_RECENTER_MARGIN_XZ);

    if (
      !needsOccUpdate &&
      this._occupancyBounds !== null &&
      this._hasOutOfRangeY(snapshot, this._occupancyBounds)
    ) {
      const desired = computeSlidingOccupancyBounds({
        cameraTarget: camCell,
        viewerCells: getViewerOccupancyCells3D(snapshot.gridType, snapshot.viewers),
        faceCoords: snapshot.faces.map((f) => ({
          x: f.position.x,
          y: f.position.y,
          z: f.position.z,
        })),
        defaultFloor: snapshot.options3d.defaultFloor,
      });
      if (shouldExpandOccupancyY(this._occupancyBounds, desired)) {
        needsOccUpdate = true;
        nextOccBounds = desired;
      }
    }

    const needsFloorWindowRecenter =
      snapshot.options3d.defaultFloor &&
      (forceOccupancyReset ||
        needsMaterialInit ||
        this._defaultFloorRect === null ||
        shouldRecenterWorldRectXZ(
          this._defaultFloorRect,
          camWorld,
          DEFAULT_FLOOR_RECENTER_MARGIN_XZ
        ));

    if (needsMaterialInit) {
      this._disposeSceneBindings();
      this._updateOccupancyWindow(snapshot, camCell, nextOccBounds ?? undefined);
      this._createMaterialsAndBakers(snapshot.gridType);
    } else if (needsOccUpdate) {
      this._updateOccupancyWindow(snapshot, camCell, nextOccBounds ?? undefined);
    } else {
      this._diffUpdateOccupancyFaces(snapshot);
    }

    if (snapshot.options3d.defaultFloor) {
      if (needsFloorWindowRecenter || needsOccUpdate) {
        this._defaultFloorWindow = computeDefaultFloorWindow(camCell, DEFAULT_FLOOR_HALF_SPAN_XZ);
        this._defaultFloorRect = computeDefaultFloorWorldRect(
          snapshot.gridType,
          camCell,
          DEFAULT_FLOOR_HALF_SPAN_XZ
        );
        this._lastDefaultFloorSignature = '';
      }
    } else {
      this._defaultFloorWindow = null;
      this._defaultFloorRect = null;
      this._lastDefaultFloorSignature = '';
      this._disposeDefaultFloorMesh();
    }

    this._syncExplicitY0Keys(snapshot.faces);
    this._rebuildExplicitGeometryIfNeeded(snapshot, needsOccUpdate);
    this._rebuildDefaultFloorMeshIfNeeded(snapshot, needsFloorWindowRecenter || needsOccUpdate);
    this._syncViewerAndDisplayUniforms(snapshot);
    if (needsOccUpdate) {
      this._markAllActiveViewersDirty();
      markAllActiveLightsDirty3D(this._lightAtlasSlots);
    }
    this._syncLights(snapshot);
    this._rebuildTokensAndNotes(snapshot);
    this._rebuildPreviews(snapshot);
    this._syncActiveGrid(snapshot.gridType, snapshot.showActiveYGrid ?? true);
    this._syncCameraUniforms();
  }

  private _updateOccupancyWindow(
    snapshot: Drawing3DSnapshot,
    camCell: GridCoord3D,
    precomputedBounds?: WindowBounds3D
  ): void {
    const bounds =
      precomputedBounds ??
      computeSlidingOccupancyBounds({
        cameraTarget: camCell,
        viewerCells: getViewerOccupancyCells3D(snapshot.gridType, snapshot.viewers),
        faceCoords: snapshot.faces.map((f) => ({
          x: f.position.x,
          y: f.position.y,
          z: f.position.z,
        })),
        defaultFloor: snapshot.options3d.defaultFloor,
      });
    this._occupancyBounds = bounds;

    const occPlacements = buildOccupancyFacePlacements(snapshot.faces, bounds);
    const existingGrid = this._occupancyGrid;
    const canResetInPlace =
      existingGrid !== null &&
      existingGrid.gridType === snapshot.gridType &&
      existingGrid.defaultFloor === snapshot.options3d.defaultFloor &&
      existingGrid.resetInPlace(bounds.min, bounds.max, occPlacements);

    if (!canResetInPlace) {
      const nextGrid = new OccupancyGrid3D(
        snapshot.gridType,
        snapshot.options3d.defaultFloor,
        bounds.min,
        bounds.max,
        occPlacements
      );
      if (this._uniforms) {
        this._uniforms.occTexNode.value = nextGrid.getTexture();
      }
      if (existingGrid) {
        existingGrid.dispose();
      }
      this._occupancyGrid = nextGrid;
    }

    const activeGrid = this._occupancyGrid;
    if (activeGrid && this._uniforms) {
      this._uniforms.uGridMin.value.set(activeGrid.minX, activeGrid.minY, activeGrid.minZ);
      this._uniforms.uGridSize.value.set(activeGrid.sizeX, activeGrid.sizeY, activeGrid.sizeZ);
      this._uniforms.uDefaultFloor.value = activeGrid.defaultFloor ? 1 : 0;
    }

    this._lastOccupancyMap.clear();
    for (const p of occPlacements) {
      this._lastOccupancyMap.set(
        `${p.coord.x},${p.coord.y},${p.coord.z}:${p.channel}`,
        p.occupancy
      );
    }

    this._resetViewerBakedEyes();
    this._lastExplicitGeomSignature = '';
    this._lastDefaultFloorSignature = '';
  }

  private _createMaterialsAndBakers(gridType: GridType3D): void {
    const grid = this._occupancyGrid;
    if (!grid) return;

    const shadowMapSize =
      this._displaySettings?.shadowMapSize ?? DEFAULT_DISPLAY_SETTINGS_3D.shadowMapSize;
    const viewerBaker = new TileSelectiveAtlasBaker3D(
      OCT_ATLAS_COLS,
      OCT_ATLAS_ROWS,
      OCT_TILE_SIZE
    );
    const lightBaker = new TileSelectiveAtlasBaker3D(
      LIGHT_ATLAS_COLS,
      LIGHT_ATLAS_ROWS,
      shadowMapSize
    );
    this._viewerAtlasBaker = viewerBaker;
    this._lightAtlasBaker = lightBaker;
    this._viewerAtlasNeedsClear = true;
    this._lightAtlasNeedsClear = true;
    this._resetViewerBakedEyes();
    this._lightAtlasSlots = createLightAtlasSlots(MAX_LIGHTS);

    const uniforms = createProductionUniforms(
      grid,
      viewerBaker.texture,
      lightBaker.texture,
      shadowMapSize
    );
    const materials = createProductionMaterialBundle(gridType, uniforms);
    this._uniforms = uniforms;
    this._materials = materials;
    this._materialsGridType = gridType;

    this._precreatePipelineMeshes(gridType);
  }

  private _precreatePipelineMeshes(gridType: GridType3D): void {
    const scene = this._scene;
    const materials = this._materials;
    if (!scene || !materials) return;

    // Pre-create zero-count hidden InstancedMeshes so warmupAndRenderFirstFrame() compiles
    // every production material pipeline up front before the user interacts.
    this._ensureLightOverlayMeshes(MAX_LIGHTS);
    if (this._lightFixtureMesh) {
      this._lightFixtureMesh.count = 0;
      this._lightFixtureMesh.visible = false;
    }
    if (this._lightXrayMesh) {
      this._lightXrayMesh.count = 0;
      this._lightXrayMesh.visible = false;
    }

    this._ensureSelectionRingMesh(gridType, 8);
    if (this._selectionRingMesh) {
      this._selectionRingMesh.count = 0;
      this._selectionRingMesh.visible = false;
    }

    if (this._previewGroup) {
      if (!this._previewMaterial) {
        this._previewMaterial = createLuminousPreviewMaterial();
      }
      if (!this._previewWallGeom) {
        this._previewWallGeom = new THREE.BoxGeometry(1, 1, 1);
      }
      if (!this._previewWallMesh) {
        const mesh = new THREE.InstancedMesh(this._previewWallGeom, this._previewMaterial, 16);
        mesh.frustumCulled = false;
        mesh.renderOrder = 3;
        SCRATCH_MATRIX.identity();
        mesh.setMatrixAt(0, SCRATCH_MATRIX);
        mesh.setColorAt(0, SCRATCH_COLOR.set(0xffffff));
        mesh.count = 0;
        mesh.visible = false;
        this._previewGroup.add(mesh);
        this._previewWallMesh = mesh;
      }
      this._ensurePreviewLightMeshes(4);
      if (this._previewLightMesh) {
        this._previewLightMesh.count = 0;
        this._previewLightMesh.visible = false;
      }
      if (this._previewLightXrayMesh) {
        this._previewLightXrayMesh.count = 0;
        this._previewLightXrayMesh.visible = false;
      }
    }

    if (this._tokenGroup && this._templates && !this._tokenMeshes.has('pawn-glb')) {
      const tpl = this._templates['pawn-glb'];
      const mesh = new THREE.InstancedMesh(tpl.mergedBodyGeometry, materials.tokenMaterial, 8);
      mesh.frustumCulled = false;
      SCRATCH_MATRIX.identity();
      mesh.setMatrixAt(0, SCRATCH_MATRIX);
      mesh.setColorAt(0, SCRATCH_COLOR.set(0xffffff));
      mesh.count = 0;
      mesh.visible = false;
      this._tokenGroup.add(mesh);
      this._tokenMeshes.set('pawn-glb', mesh);
    }
  }

  private _diffUpdateOccupancyFaces(snapshot: Drawing3DSnapshot): void {
    const grid = this._occupancyGrid;
    const bounds = this._occupancyBounds;
    if (!grid || !bounds) return;

    const nextMap = new Map<string, FaceOccupancy>();
    const occPlacements = buildOccupancyFacePlacements(snapshot.faces, bounds);
    let dirtyBox: DirtyBox3D | null = null;

    const expandDirtyBox = (x: number, y: number, z: number): void => {
      const w = cellCenterToWorld(snapshot.gridType, { x, y, z });
      if (dirtyBox === null) {
        dirtyBox = {
          minX: w.x,
          minY: w.y,
          minZ: w.z,
          maxX: w.x,
          maxY: w.y,
          maxZ: w.z,
        };
      } else {
        if (w.x < dirtyBox.minX) dirtyBox.minX = w.x;
        if (w.y < dirtyBox.minY) dirtyBox.minY = w.y;
        if (w.z < dirtyBox.minZ) dirtyBox.minZ = w.z;
        if (w.x > dirtyBox.maxX) dirtyBox.maxX = w.x;
        if (w.y > dirtyBox.maxY) dirtyBox.maxY = w.y;
        if (w.z > dirtyBox.maxZ) dirtyBox.maxZ = w.z;
      }
    };

    for (const p of occPlacements) {
      const key = `${p.coord.x},${p.coord.y},${p.coord.z}:${p.channel}`;
      nextMap.set(key, p.occupancy);
      const prevOcc =
        this._lastOccupancyMap.get(key) ??
        (snapshot.options3d.defaultFloor && p.channel === 'floor' && p.coord.y === 0 ? 1 : 0);
      if (prevOcc !== p.occupancy) {
        grid.setFace(p.coord, p.channel, p.occupancy);
        expandDirtyBox(p.coord.x, p.coord.y, p.coord.z);
      }
    }

    for (const [key, prevOcc] of this._lastOccupancyMap) {
      if (nextMap.has(key)) continue;
      const colonIdx = key.indexOf(':');
      const coordParts = key.slice(0, colonIdx).split(',');
      const channel = key.slice(colonIdx + 1);
      const x = Number(coordParts[0]);
      const y = Number(coordParts[1]);
      const z = Number(coordParts[2]);
      if (channel === 'f0' || channel === 'f1' || channel === 'f2' || channel === 'floor') {
        const restoredOcc: FaceOccupancy =
          snapshot.options3d.defaultFloor && channel === 'floor' && y === 0 ? 1 : 0;
        if (prevOcc !== restoredOcc) {
          grid.setFace({ x, y, z }, channel, restoredOcc);
          expandDirtyBox(x, y, z);
        }
      }
    }

    this._lastOccupancyMap = nextMap;
    if (dirtyBox !== null) {
      this._markAllActiveViewersDirty();
      markLightsDirtyInBox3D(this._lightAtlasSlots, dirtyBox, 1.0);
    }
  }

  private _syncExplicitY0Keys(faces: readonly IFace3D[]): void {
    const nextKeys = new Set<string>();
    const sigParts: string[] = [];
    for (const face of faces) {
      if (face.position.face === 'floor' && face.position.y === 0) {
        const key = `${face.position.x},${face.position.z}`;
        nextKeys.add(key);
        sigParts.push(`${key}:${face.kind}`);
      }
    }
    const nextSig = sigParts.sort().join('|');
    if (nextSig !== this._lastExplicitY0Signature) {
      this._explicitY0FloorKeys = nextKeys;
      this._lastExplicitY0Signature = nextSig;
      this._lastDefaultFloorSignature = '';
    }
  }

  private _rebuildExplicitGeometryIfNeeded(
    snapshot: Drawing3DSnapshot,
    forceRebuild: boolean
  ): void {
    const group = this._explicitGeomGroup;
    const materials = this._materials;
    const occBounds = this._occupancyBounds;
    const floorRect = this._defaultFloorRect;
    if (!group || !materials || !occBounds) return;

    const solidPlacements: FacePlacement3D[] = [];
    const sigParts: string[] = [];

    for (const face of snapshot.faces) {
      if (face.kind !== 'solid') continue;
      const { x, y, z, face: channel } = face.position;
      const coord: GridCoord3D = { x, y, z };
      const inOcc = isCoordInBounds(coord, occBounds);
      const inFloor =
        snapshot.options3d.defaultFloor &&
        floorRect !== null &&
        channel === 'floor' &&
        isCoordInDefaultFloorRect(snapshot.gridType, coord, floorRect);
      if (!inOcc && !inFloor) continue;

      solidPlacements.push({
        coord,
        channel,
        occupancy: 1,
        colourIndex: face.colour,
      });
      sigParts.push(`${x},${y},${z}:${channel}:${face.colour}`);
    }

    const nextSig = `${snapshot.gridType}|${sigParts.sort().join(';')}`;
    if (!forceRebuild && nextSig === this._lastExplicitGeomSignature) {
      return;
    }
    this._lastExplicitGeomSignature = nextSig;

    this._clearExplicitGeometries();
    if (solidPlacements.length === 0) return;

    const geomData = buildNonOverlappingGeometrySparse(snapshot.gridType, solidPlacements);
    const panelWidth = snapshot.gridType === 'square3d' ? INNER_SPAN : HEX_PANEL_WIDTH;

    const addBoxMesh = (
      geom: THREE.BufferGeometry,
      mat: THREE.Material,
      items: readonly BoxInstanceTransform[],
      useScale: boolean
    ): void => {
      if (items.length === 0) {
        geom.dispose();
        return;
      }
      this._explicitGeometries.push(geom);
      const mesh = new THREE.InstancedMesh(geom, mat, items.length);
      mesh.frustumCulled = false;
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        SCRATCH_POS.set(it.center.x, it.center.y, it.center.z);
        SCRATCH_QUAT.setFromAxisAngle(SCRATCH_UP, it.yawRad);
        if (useScale) {
          SCRATCH_SCALE.set(it.scale[0], it.scale[1], it.scale[2]);
        } else {
          SCRATCH_SCALE.set(1, 1, 1);
        }
        SCRATCH_MATRIX.compose(SCRATCH_POS, SCRATCH_QUAT, SCRATCH_SCALE);
        mesh.setMatrixAt(i, SCRATCH_MATRIX);
        mesh.setColorAt(i, getPaletteColor(it.colourIndex, SCRATCH_COLOR));
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      this._explicitMeshes.push(mesh);
      group.add(mesh);
    };

    const addHexTriMesh = (
      mat: THREE.Material,
      items: readonly HexTriInstanceTransform[]
    ): void => {
      if (items.length === 0) return;
      const geom = createHexVertexTriGeometry();
      this._explicitGeometries.push(geom);
      const mesh = new THREE.InstancedMesh(geom, mat, items.length);
      mesh.frustumCulled = false;
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        SCRATCH_POS.set(it.center.x, it.center.y, it.center.z);
        SCRATCH_QUAT.setFromAxisAngle(SCRATCH_UP, it.yawRad);
        SCRATCH_SCALE.set(1, it.height, 1);
        SCRATCH_MATRIX.compose(SCRATCH_POS, SCRATCH_QUAT, SCRATCH_SCALE);
        mesh.setMatrixAt(i, SCRATCH_MATRIX);
        mesh.setColorAt(i, getPaletteColor(it.colourIndex, SCRATCH_COLOR));
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      this._explicitMeshes.push(mesh);
      group.add(mesh);
    };

    addBoxMesh(createWallPanelGeometry(panelWidth), materials.wallMaterial, geomData.wallPanels, false);
    addBoxMesh(new THREE.BoxGeometry(1, 1, 1), materials.wallJointMaterial, geomData.wallBoxJoints, true);
    addBoxMesh(new THREE.BoxGeometry(1, 1, 1), materials.floorJointMaterial, geomData.floorBoxJoints, true);
    addHexTriMesh(materials.wallJointMaterial, geomData.wallTriJoints);
    addHexTriMesh(materials.floorJointMaterial, geomData.floorTriJoints);

    if (geomData.floorPanels.length > 0) {
      const floorGeom =
        snapshot.gridType === 'square3d'
          ? createSquareFloorPanelGeometry()
          : createHexFloorPanelGeometry();
      this._explicitGeometries.push(floorGeom);
      const floorMesh = new THREE.InstancedMesh(
        floorGeom,
        materials.floorMaterial,
        geomData.floorPanels.length
      );
      floorMesh.frustumCulled = false;
      for (let i = 0; i < geomData.floorPanels.length; i++) {
        const fl = geomData.floorPanels[i];
        SCRATCH_POS.set(fl.center.x, fl.center.y, fl.center.z);
        SCRATCH_QUAT.identity();
        SCRATCH_SCALE.set(1, 1, 1);
        SCRATCH_MATRIX.compose(SCRATCH_POS, SCRATCH_QUAT, SCRATCH_SCALE);
        floorMesh.setMatrixAt(i, SCRATCH_MATRIX);
        floorMesh.setColorAt(i, getPaletteColor(fl.colourIndex, SCRATCH_COLOR));
      }
      floorMesh.instanceMatrix.needsUpdate = true;
      if (floorMesh.instanceColor) floorMesh.instanceColor.needsUpdate = true;
      this._explicitMeshes.push(floorMesh);
      group.add(floorMesh);
    }
  }

  private _rebuildDefaultFloorMeshIfNeeded(
    snapshot: Drawing3DSnapshot,
    forceRebuild: boolean
  ): void {
    const scene = this._scene;
    const materials = this._materials;
    if (!scene || !materials) return;

    if (!snapshot.options3d.defaultFloor) {
      this._disposeDefaultFloorMesh();
      return;
    }

    const floorWin = this._defaultFloorWindow;
    const floorRect = this._defaultFloorRect;
    if (!floorWin || !floorRect) return;

    const sig = `${snapshot.gridType}:${floorRect.minX.toFixed(2)},${floorRect.minZ.toFixed(2)}..${floorRect.maxX.toFixed(2)},${floorRect.maxZ.toFixed(2)}:${this._lastExplicitY0Signature}`;
    if (!forceRebuild && sig === this._lastDefaultFloorSignature) {
      if (this._defaultFloorMesh) {
        this._defaultFloorMesh.visible = true;
      }
      if (this._defaultFloorSkirtMesh) {
        this._defaultFloorSkirtMesh.visible = true;
      }
      return;
    }
    this._lastDefaultFloorSignature = sig;

    const hexCells =
      snapshot.gridType === 'hex3d'
        ? computeHexFloorCellsInWorldRect(floorRect, HEX_DEFAULT_FLOOR_PAD_WORLD)
        : null;
    const totalCells =
      hexCells !== null
        ? hexCells.length
        : (floorWin.max.x - floorWin.min.x + 1) * (floorWin.max.z - floorWin.min.z + 1);
    const neededCap = Math.max(DEFAULT_FLOOR_CAPACITY, totalCells);

    if (
      !this._defaultFloorMesh ||
      this._defaultFloorGridType !== snapshot.gridType ||
      this._defaultFloorMesh.instanceMatrix.count < neededCap
    ) {
      this._disposeDefaultFloorMesh();
      const geom = createDefaultFloorGeometry(snapshot.gridType);
      const mesh = new THREE.InstancedMesh(geom, materials.floorMaterial, neededCap);
      mesh.frustumCulled = false;
      scene.add(mesh);
      this._defaultFloorGeom = geom;
      this._defaultFloorMesh = mesh;
      this._defaultFloorGridType = snapshot.gridType;
    }

    const mesh = this._defaultFloorMesh;
    mesh.visible = true;
    SCRATCH_QUAT.identity();
    SCRATCH_SCALE.set(1, 1, 1);

    let count = 0;
    if (hexCells !== null) {
      for (let i = 0; i < hexCells.length; i++) {
        const cell = hexCells[i];
        if (this._explicitY0FloorKeys.has(`${cell.x},${cell.z}`)) continue;
        const center = floorFaceCenter('hex3d', cell);
        SCRATCH_POS.set(center.x, center.y, center.z);
        SCRATCH_MATRIX.compose(SCRATCH_POS, SCRATCH_QUAT, SCRATCH_SCALE);
        mesh.setMatrixAt(count, SCRATCH_MATRIX);
        const tri = (((cell.x - cell.z) % 3) + 3) % 3;
        const shade = tri === 0 ? 0.92 : tri === 1 ? 0.99 : 1.06;
        SCRATCH_COLOR.copy(SCRATCH_BASE_FLOOR_COLOR).multiplyScalar(shade);
        mesh.setColorAt(count, SCRATCH_COLOR);
        count++;
      }
    } else {
      for (let z = floorWin.min.z; z <= floorWin.max.z; z++) {
        for (let x = floorWin.min.x; x <= floorWin.max.x; x++) {
          if (this._explicitY0FloorKeys.has(`${x},${z}`)) continue;
          const center = floorFaceCenter('square3d', { x, y: 0, z });
          SCRATCH_POS.set(center.x, center.y, center.z);
          SCRATCH_MATRIX.compose(SCRATCH_POS, SCRATCH_QUAT, SCRATCH_SCALE);
          mesh.setMatrixAt(count, SCRATCH_MATRIX);
          const shade = ((x + z) & 1) === 0 ? 1.0 : 0.92;
          SCRATCH_COLOR.copy(SCRATCH_BASE_FLOOR_COLOR).multiplyScalar(shade);
          mesh.setColorAt(count, SCRATCH_COLOR);
          count++;
        }
      }
    }

    mesh.count = count;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;

    this._rebuildDefaultFloorSkirt(snapshot.gridType, floorRect);
  }

  private _rebuildDefaultFloorSkirt(gridType: GridType3D, floorRect: WorldRectXZ): void {
    const scene = this._scene;
    const materials = this._materials;
    if (!scene || !materials) return;

    const strips = computeDefaultFloorSkirtRects(floorRect, DEFAULT_FLOOR_SKIRT_HALF_SPAN_XZ);
    if (strips.length === 0) {
      if (this._defaultFloorSkirtMesh) {
        this._defaultFloorSkirtMesh.visible = false;
      }
      return;
    }

    if (!this._defaultFloorSkirtMesh) {
      const geom = new THREE.PlaneGeometry(1, 1);
      geom.rotateX(-Math.PI / 2);
      // Use floorJointMaterial (same LoS/stipple/dimming shader, zero UV panel border).
      const mesh = new THREE.InstancedMesh(geom, materials.floorJointMaterial, 4);
      mesh.frustumCulled = false;
      scene.add(mesh);
      this._defaultFloorSkirtGeom = geom;
      this._defaultFloorSkirtMesh = mesh;
    }

    const skirtMesh = this._defaultFloorSkirtMesh;
    skirtMesh.visible = true;
    // Square3D sits strictly outside integer tile edges with zero overlap; Hex3D drops
    // slightly below the slab top so the jagged outer hex rim never z-fights at far range
    // while keeping the entire inner window unobstructed for Y=0 holes.
    const skirtY = gridType === 'hex3d' ? DEFAULT_FLOOR_TOP_Y - HEX_SKIRT_Y_DROP : DEFAULT_FLOOR_TOP_Y;
    SCRATCH_QUAT.identity();
    SCRATCH_COLOR.copy(SCRATCH_BASE_FLOOR_COLOR).multiplyScalar(DEFAULT_FLOOR_SKIRT_SHADE);

    for (let i = 0; i < strips.length; i++) {
      const s = strips[i];
      SCRATCH_POS.set((s.minX + s.maxX) * 0.5, skirtY, (s.minZ + s.maxZ) * 0.5);
      SCRATCH_SCALE.set(s.maxX - s.minX, 1, s.maxZ - s.minZ);
      SCRATCH_MATRIX.compose(SCRATCH_POS, SCRATCH_QUAT, SCRATCH_SCALE);
      skirtMesh.setMatrixAt(i, SCRATCH_MATRIX);
      skirtMesh.setColorAt(i, SCRATCH_COLOR);
    }

    skirtMesh.count = strips.length;
    skirtMesh.instanceMatrix.needsUpdate = true;
    if (skirtMesh.instanceColor) skirtMesh.instanceColor.needsUpdate = true;
  }

  private _syncViewerAndDisplayUniforms(snapshot: Drawing3DSnapshot): void {
    const uniforms = this._uniforms;
    if (!uniforms) return;

    const lightCount = snapshot.lights?.length ?? 0;
    const resolved = resolveLightingUniforms3D(snapshot.losMode, lightCount);
    uniforms.uLightingMode.value = resolved.lightingMode;
    uniforms.uLosDimFloor.value = resolved.losDimFloor;

    if (this._displaySettings) {
      uniforms.uStippleMode.value = stippleMode3DToIndex(this._displaySettings.stippleMode);
      uniforms.uStippleWidth.value = clampStippleCorridorWidth(
        this._displaySettings.stippleCorridorWidth
      );
    }

    const nextEyes = filterInBoundsViewerEyes3D(
      snapshot.gridType,
      snapshot.viewers,
      this._occupancyBounds,
      MAX_VIEWERS
    );
    const activeViewerCount = nextEyes.length;
    const viewerArr = uniforms.uViewerPos.array;

    for (let i = 0; i < activeViewerCount; i++) {
      const eye = nextEyes[i];
      const slot = viewerArr?.[i];
      if (slot instanceof THREE.Vector3) {
        slot.set(eye.x, eye.y, eye.z);
      }
      const baked = this._viewerBakedEyes[i];
      if (
        !baked.valid ||
        Math.abs(baked.x - eye.x) > VIEWER_EYE_EPSILON ||
        Math.abs(baked.y - eye.y) > VIEWER_EYE_EPSILON ||
        Math.abs(baked.z - eye.z) > VIEWER_EYE_EPSILON
      ) {
        this._viewerDirtyTiles.add(i);
      }
    }

    for (let i = activeViewerCount; i < MAX_VIEWERS; i++) {
      this._viewerBakedEyes[i].valid = false;
      this._viewerDirtyTiles.delete(i);
    }

    uniforms.uViewerCount.value = activeViewerCount;
    this._viewerEyes = nextEyes;

    // In strict LoS mode, match the void clear colour to pitch-black umbra (#000000) so
    // hidden floor holes behind walls and unseen geometry on floor-less maps never leak
    // against a dark-navy background (and players with zero tokens see solid black).
    if (this._scene && this._scene.background instanceof THREE.Color) {
      this._scene.background.set(resolveSceneBackgroundHex3D(snapshot.losMode));
    }
  }

  private _ensureLightSphereGeom(): THREE.SphereGeometry {
    if (!this._lightSphereGeom) {
      this._lightSphereGeom = new THREE.SphereGeometry(LIGHT_SPHERE_RADIUS, 16, 12);
    }
    return this._lightSphereGeom;
  }

  private _ensureLightOverlayMeshes(minCapacity: number): void {
    const scene = this._scene;
    const materials = this._materials;
    if (!scene || !materials) return;

    const cap = Math.max(MAX_LIGHTS, minCapacity);
    if (!this._lightFixtureMesh || this._lightFixtureMesh.instanceMatrix.count < minCapacity) {
      if (this._lightFixtureMesh) {
        this._lightFixtureMesh.removeFromParent();
        this._lightFixtureMesh.dispose();
      }
      const mesh = new THREE.InstancedMesh(
        this._ensureLightSphereGeom(),
        materials.lightFixtureMaterial,
        cap
      );
      mesh.frustumCulled = false;
      SCRATCH_MATRIX.identity();
      mesh.setMatrixAt(0, SCRATCH_MATRIX);
      mesh.setColorAt(0, SCRATCH_COLOR.set(0xffffff));
      mesh.count = 0;
      mesh.visible = false;
      scene.add(mesh);
      this._lightFixtureMesh = mesh;
      this._lastLightsSignature = '';
    }

    if (!this._lightXrayMesh || this._lightXrayMesh.instanceMatrix.count < minCapacity) {
      if (this._lightXrayMesh) {
        this._lightXrayMesh.removeFromParent();
        this._lightXrayMesh.dispose();
      }
      const xrayMesh = new THREE.InstancedMesh(
        this._ensureLightSphereGeom(),
        materials.lightXrayMaterial,
        cap
      );
      xrayMesh.frustumCulled = false;
      xrayMesh.renderOrder = LIGHT_XRAY_RENDER_ORDER;
      SCRATCH_MATRIX.identity();
      xrayMesh.setMatrixAt(0, SCRATCH_MATRIX);
      xrayMesh.setColorAt(0, SCRATCH_COLOR.set(0xffffff));
      xrayMesh.count = 0;
      xrayMesh.visible = false;
      scene.add(xrayMesh);
      this._lightXrayMesh = xrayMesh;
      this._lastLightsSignature = '';
    }
  }

  private _ensurePreviewLightMeshes(minCapacity: number): void {
    const previewGroup = this._previewGroup;
    const materials = this._materials;
    if (!previewGroup || !materials) return;

    if (!this._previewLightMat) {
      this._previewLightMat = new THREE.MeshBasicMaterial({
        transparent: true,
        opacity: 0.92,
        depthWrite: false,
      });
    }
    const cap = Math.max(4, minCapacity);
    if (!this._previewLightMesh || this._previewLightMesh.instanceMatrix.count < minCapacity) {
      if (this._previewLightMesh) {
        this._previewLightMesh.removeFromParent();
        this._previewLightMesh.dispose();
      }
      const mesh = new THREE.InstancedMesh(
        this._ensureLightSphereGeom(),
        this._previewLightMat,
        cap
      );
      mesh.frustumCulled = false;
      mesh.renderOrder = LIGHT_PREVIEW_RENDER_ORDER;
      SCRATCH_MATRIX.identity();
      mesh.setMatrixAt(0, SCRATCH_MATRIX);
      mesh.setColorAt(0, SCRATCH_COLOR.set(0xffffff));
      mesh.count = 0;
      mesh.visible = false;
      previewGroup.add(mesh);
      this._previewLightMesh = mesh;
    }
    if (
      !this._previewLightXrayMesh ||
      this._previewLightXrayMesh.instanceMatrix.count < minCapacity
    ) {
      if (this._previewLightXrayMesh) {
        this._previewLightXrayMesh.removeFromParent();
        this._previewLightXrayMesh.dispose();
      }
      const xrayMesh = new THREE.InstancedMesh(
        this._ensureLightSphereGeom(),
        materials.lightXrayMaterial,
        cap
      );
      xrayMesh.frustumCulled = false;
      xrayMesh.renderOrder = LIGHT_PREVIEW_XRAY_RENDER_ORDER;
      SCRATCH_MATRIX.identity();
      xrayMesh.setMatrixAt(0, SCRATCH_MATRIX);
      xrayMesh.setColorAt(0, SCRATCH_COLOR.set(0xffffff));
      xrayMesh.count = 0;
      xrayMesh.visible = false;
      previewGroup.add(xrayMesh);
      this._previewLightXrayMesh = xrayMesh;
    }
  }

  private _syncLights(snapshot: Drawing3DSnapshot): void {
    const scene = this._scene;
    const materials = this._materials;
    if (!scene || !materials) return;

    const lights = snapshot.lights ?? [];
    const camTarget = this._cameraController.target;
    assignActiveLightsToAtlas3D({
      slots: this._lightAtlasSlots,
      lights,
      gridType: snapshot.gridType,
      target: { x: camTarget.x, y: camTarget.y, z: camTarget.z },
      maxActive: MAX_LIGHTS,
    });

    const uniforms = this._uniforms;
    if (uniforms) {
      const lightPosArr = uniforms.uLightPos.array;
      const lightColArr = uniforms.uLightColorRadius.array;
      const tileIdxArr = uniforms.uLightTileIndex.array;
      let activeIdx = 0;
      for (let i = 0; i < this._lightAtlasSlots.length; i++) {
        const slot = this._lightAtlasSlots[i];
        if (!slot.active) continue;
        const posSlot = lightPosArr?.[slot.tileIndex];
        if (posSlot instanceof THREE.Vector3) {
          posSlot.set(slot.posX, slot.posY, slot.posZ);
        }
        const colSlot = lightColArr?.[slot.tileIndex];
        if (colSlot instanceof THREE.Vector4) {
          getLightEmissionColor(slot.colour, SCRATCH_COLOR);
          colSlot.set(SCRATCH_COLOR.r, SCRATCH_COLOR.g, SCRATCH_COLOR.b, slot.radius);
        }
        if (Array.isArray(tileIdxArr)) {
          tileIdxArr[activeIdx] = slot.tileIndex;
        }
        activeIdx++;
      }
      uniforms.uLightCount.value = activeIdx;
    }

    if (lights.length === 0) {
      if (this._lightFixtureMesh) {
        this._lightFixtureMesh.visible = false;
        this._lightFixtureMesh.count = 0;
      }
      if (this._lightXrayMesh) {
        this._lightXrayMesh.visible = false;
        this._lightXrayMesh.count = 0;
      }
      this._lastLightsSignature = '';
      this._lastLightSelectionTarget.set(NaN, NaN, NaN);
      return;
    }

    this._lastLightSelectionTarget.copy(camTarget);
    this._ensureLightOverlayMeshes(lights.length);

    const sigParts: string[] = [snapshot.gridType];
    for (let i = 0; i < lights.length; i++) {
      const l = lights[i];
      sigParts.push(`${lightAnchor3DString(l.position)}:${l.colour}`);
    }
    const nextSig = sigParts.join('|');

    if (
      this._lightFixtureMesh &&
      this._lightXrayMesh &&
      nextSig !== this._lastLightsSignature
    ) {
      this._lastLightsSignature = nextSig;
      SCRATCH_QUAT.identity();
      SCRATCH_SCALE.set(1, 1, 1);
      for (let i = 0; i < lights.length; i++) {
        const l = lights[i];
        const pos = getLight3DWorldPosition(snapshot.gridType, l.position);
        SCRATCH_POS.set(pos.x, pos.y, pos.z);
        SCRATCH_MATRIX.compose(SCRATCH_POS, SCRATCH_QUAT, SCRATCH_SCALE);
        this._lightFixtureMesh.setMatrixAt(i, SCRATCH_MATRIX);
        this._lightXrayMesh.setMatrixAt(i, SCRATCH_MATRIX);
        getLightFixtureColor(l.colour, SCRATCH_COLOR);
        this._lightFixtureMesh.setColorAt(i, SCRATCH_COLOR);
        this._lightXrayMesh.setColorAt(i, SCRATCH_COLOR);
      }
      this._lightFixtureMesh.count = lights.length;
      this._lightFixtureMesh.instanceMatrix.needsUpdate = true;
      if (this._lightFixtureMesh.instanceColor) {
        this._lightFixtureMesh.instanceColor.needsUpdate = true;
      }
      this._lightXrayMesh.count = lights.length;
      this._lightXrayMesh.instanceMatrix.needsUpdate = true;
      if (this._lightXrayMesh.instanceColor) {
        this._lightXrayMesh.instanceColor.needsUpdate = true;
      }
    }

    if (this._lightFixtureMesh) {
      this._lightFixtureMesh.visible = true;
    }
    if (this._lightXrayMesh) {
      this._lightXrayMesh.visible = shouldShowLightXray3D(
        snapshot.showLightXray,
        snapshot.losMode,
        lights.length
      );
    }
  }

  private _maybeRefreshActiveLights(): void {
    const snapshot = this._snapshot;
    if (!snapshot?.lights || snapshot.lights.length <= MAX_LIGHTS) {
      return;
    }
    const t = this._cameraController.target;
    const prev = this._lastLightSelectionTarget;
    if (
      !Number.isNaN(prev.x) &&
      (t.x - prev.x) ** 2 + (t.y - prev.y) ** 2 + (t.z - prev.z) ** 2 <
        LIGHT_SELECTION_MOVE_THRESHOLD_SQ
    ) {
      return;
    }
    this._syncLights(snapshot);
  }

  private _rebuildTokensAndNotes(snapshot: Drawing3DSnapshot): void {
    const tokenGroup = this._tokenGroup;
    const materials = this._materials;
    if (!tokenGroup || !materials) return;

    const selectedSet = new Set(snapshot.selectedTokenIds);
    const visibleTokens = filterVisibleTokensForLos3D({
      gridType: snapshot.gridType,
      tokens: snapshot.tokens,
      losMode: snapshot.losMode,
      occupancyGrid: this._occupancyGrid,
      viewerEyes: this._viewerEyes,
    });

    const sigParts: string[] = [snapshot.gridType];
    for (let i = 0; i < visibleTokens.length; i++) {
      const tok = visibleTokens[i];
      const v = tok.anchor.kind === 'vertex' ? tok.anchor.v : -1;
      sigParts.push(
        `${tok.id},${tok.anchor.kind},${tok.anchor.x},${tok.anchor.y},${tok.anchor.z},${v},${tok.size},${tok.colour},${tok.modelId ?? ''}`
      );
    }
    const tokenMeshSig = sigParts.join(';');
    let tokensRebuilt = false;

    if (tokenMeshSig !== this._lastTokenMeshSignature) {
      this._lastTokenMeshSignature = tokenMeshSig;
      tokensRebuilt = true;
      this._tokenRecords = [];

      const buckets = new Map<TokenModelKind, Drawing3DTokenInput[]>();
      for (const kind of TOKEN_MODEL_KINDS) {
        buckets.set(kind, []);
      }

      if (this._templates) {
        for (const tok of visibleTokens) {
          const modelKind = resolveTokenModelKind(tok.modelId);
          buckets.get(modelKind)?.push(tok);

          const tpl = this._templates[modelKind];
          const base = tokenAnchor3DToWorldBase(snapshot.gridType, tok.anchor, tok.size);
          const tokenBaseY = base.y + HALF_THICKNESS;
          const scaleFactor = tok.size * 0.92;
          const anchorWorldCenter = new THREE.Vector3(
            base.x + tpl.anchorCenter.x * scaleFactor,
            tokenBaseY + tpl.anchorCenter.y * scaleFactor,
            base.z + tpl.anchorCenter.z * scaleFactor
          );
          this._tokenRecords.push({
            input: tok,
            anchorWorldCenter,
            anchorWorldRadius: tpl.anchorRadius * scaleFactor,
            baseX: base.x,
            baseY: tokenBaseY + 0.012,
            baseZ: base.z,
            selected: selectedSet.has(tok.id),
          });
        }

        SCRATCH_QUAT.identity();
        for (const kind of TOKEN_MODEL_KINDS) {
          const items = buckets.get(kind) ?? [];
          let mesh = this._tokenMeshes.get(kind);
          if (items.length === 0) {
            if (mesh) {
              mesh.count = 0;
              mesh.visible = false;
            }
            continue;
          }

          if (!mesh || mesh.instanceMatrix.count < items.length) {
            if (mesh) {
              mesh.removeFromParent();
              mesh.dispose();
            }
            const capacity = Math.max(8, Math.ceil(items.length * 1.5));
            const tpl = this._templates[kind];
            mesh = new THREE.InstancedMesh(
              tpl.mergedBodyGeometry,
              materials.tokenMaterial,
              capacity
            );
            mesh.frustumCulled = false;
            tokenGroup.add(mesh);
            this._tokenMeshes.set(kind, mesh);
          }

          for (let i = 0; i < items.length; i++) {
            const tok = items[i];
            const base = tokenAnchor3DToWorldBase(snapshot.gridType, tok.anchor, tok.size);
            const scaleFactor = tok.size * 0.92;
            SCRATCH_POS.set(base.x, base.y + HALF_THICKNESS, base.z);
            SCRATCH_SCALE.set(scaleFactor, scaleFactor, scaleFactor);
            SCRATCH_MATRIX.compose(SCRATCH_POS, SCRATCH_QUAT, SCRATCH_SCALE);
            mesh.setMatrixAt(i, SCRATCH_MATRIX);
            mesh.setColorAt(i, getPaletteColor(tok.colour, SCRATCH_COLOR));
          }
          mesh.count = items.length;
          mesh.visible = true;
          mesh.instanceMatrix.needsUpdate = true;
          if (mesh.instanceColor) {
            mesh.instanceColor.needsUpdate = true;
          }
        }
      }
    } else if (this._tokenRecords.length === visibleTokens.length) {
      // Refresh non-mesh overlay metadata and selection flags without touching token InstancedMeshes.
      for (let i = 0; i < visibleTokens.length; i++) {
        const tok = visibleTokens[i];
        this._tokenRecords[i].input = tok;
        this._tokenRecords[i].selected = selectedSet.has(tok.id);
      }
    }

    const selectionRingSigParts: string[] = [snapshot.gridType];
    const selectedRingBases: { x: number; y: number; z: number; size: TokenSize3D }[] = [];
    for (let i = 0; i < this._tokenRecords.length; i++) {
      const rec = this._tokenRecords[i];
      if (!rec.selected) continue;
      selectionRingSigParts.push(rec.input.id);
      selectedRingBases.push({
        x: rec.baseX,
        y: rec.baseY,
        z: rec.baseZ,
        size: rec.input.size,
      });
    }
    const selectionRingSig = selectionRingSigParts.join(',');
    if (tokensRebuilt || selectionRingSig !== this._lastSelectionRingSignature) {
      this._lastSelectionRingSignature = selectionRingSig;
      this._updateSelectionRings(snapshot.gridType, selectedRingBases);
    }

    const noteSigParts: string[] = [snapshot.gridType];
    for (let i = 0; i < snapshot.notes.length; i++) {
      const note = snapshot.notes[i];
      noteSigParts.push(
        `${note.id},${note.position.x},${note.position.y},${note.position.z},${note.colour},${note.visibleToPlayers ? 1 : 0},${note.text}`
      );
    }
    const noteSig = noteSigParts.join(';');
    if (noteSig !== this._lastNoteSignature) {
      this._lastNoteSignature = noteSig;
      this._noteRecords = [];
      for (const note of snapshot.notes) {
        const center = cellCenterToWorld(snapshot.gridType, note.position);
        this._noteRecords.push({
          input: note,
          worldPos: new THREE.Vector3(center.x, center.y, center.z),
        });
      }
    }
  }

  private _ensureSelectionRingMesh(gridType: GridType3D, minCapacity: number): void {
    const scene = this._scene;
    if (!scene) return;

    if (
      !this._selectionRingMesh ||
      this._selectionRingGridType !== gridType ||
      this._selectionRingMesh.instanceMatrix.count < minCapacity
    ) {
      this._disposeSelectionRingResources();
      const geom = new THREE.RingGeometry(0.42, 0.5, gridType === 'hex3d' ? 6 : 32);
      geom.rotateX(-Math.PI / 2);
      const mat = new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const capacity = Math.max(8, minCapacity);
      const mesh = new THREE.InstancedMesh(geom, mat, capacity);
      mesh.frustumCulled = false;
      mesh.renderOrder = 2;
      SCRATCH_MATRIX.identity();
      mesh.setMatrixAt(0, SCRATCH_MATRIX);
      mesh.count = 0;
      mesh.visible = false;
      scene.add(mesh);
      this._selectionRingGeom = geom;
      this._selectionRingMat = mat;
      this._selectionRingMesh = mesh;
      this._selectionRingGridType = gridType;
    }
  }

  private _updateSelectionRings(
    gridType: GridType3D,
    rings: readonly { x: number; y: number; z: number; size: TokenSize3D }[]
  ): void {
    if (!this._scene) return;

    if (rings.length === 0) {
      if (this._selectionRingMesh) {
        this._selectionRingMesh.visible = false;
        this._selectionRingMesh.count = 0;
      }
      return;
    }

    this._ensureSelectionRingMesh(gridType, rings.length);
    const mesh = this._selectionRingMesh;
    if (!mesh) return;
    mesh.visible = true;
    SCRATCH_QUAT.identity();
    for (let i = 0; i < rings.length; i++) {
      const r = rings[i];
      SCRATCH_POS.set(r.x, r.y, r.z);
      SCRATCH_SCALE.set(r.size, 1, r.size);
      SCRATCH_MATRIX.compose(SCRATCH_POS, SCRATCH_QUAT, SCRATCH_SCALE);
      mesh.setMatrixAt(i, SCRATCH_MATRIX);
    }
    mesh.count = rings.length;
    mesh.instanceMatrix.needsUpdate = true;
  }

  private _rebuildPreviews(snapshot: Drawing3DSnapshot): void {
    const previewGroup = this._previewGroup;
    if (!previewGroup) return;
    this._previewSyncGen++;

    const walls: Drawing3DPreviewWall[] = [];
    const floors: Drawing3DPreviewFloor[] = [];
    const tokens: Drawing3DPreviewToken[] = [];
    const lights: Drawing3DPreviewLight[] = [];

    for (const src of [snapshot.hoverPreview, snapshot.dragPreview]) {
      if (!src) continue;
      if (src.walls) {
        for (const w of src.walls) {
          if (w.face.face === 'floor') {
            floors.push({
              coord: { x: w.face.x, y: w.face.y, z: w.face.z },
              colour: w.colour,
              valid: w.valid,
            });
          } else {
            walls.push(w);
          }
        }
      }
      if (src.floors) floors.push(...src.floors);
      if (src.tokens) tokens.push(...src.tokens);
      if (src.lights) lights.push(...src.lights);
    }

    if (walls.length === 0 && floors.length === 0 && tokens.length === 0 && lights.length === 0) {
      if (this._previewWallMesh) this._previewWallMesh.visible = false;
      if (this._previewFloorPair) this._previewFloorPair.mesh.visible = false;
      if (this._previewTokenGroup) this._previewTokenGroup.clear();
      if (this._previewLightMesh) this._previewLightMesh.visible = false;
      if (this._previewLightXrayMesh) this._previewLightXrayMesh.visible = false;
      return;
    }

    if (!this._previewMaterial) {
      this._previewMaterial = createLuminousPreviewMaterial();
    }

    // 1. Preview walls
    if (walls.length > 0) {
      if (
        !this._previewWallMesh ||
        this._previewWallMesh.instanceMatrix.count < walls.length
      ) {
        if (this._previewWallMesh) {
          this._previewWallMesh.removeFromParent();
          this._previewWallMesh.dispose();
        }
        if (!this._previewWallGeom) {
          this._previewWallGeom = new THREE.BoxGeometry(1, 1, 1);
        }
        const cap = Math.max(16, walls.length);
        const mesh = new THREE.InstancedMesh(
          this._previewWallGeom,
          this._previewMaterial,
          cap
        );
        mesh.frustumCulled = false;
        mesh.renderOrder = 3;
        previewGroup.add(mesh);
        this._previewWallMesh = mesh;
      }

      const panelWidth = snapshot.gridType === 'square3d' ? INNER_SPAN : HEX_PANEL_WIDTH;
      const mesh = this._previewWallMesh;
      mesh.visible = true;
      for (let i = 0; i < walls.length; i++) {
        const w = walls[i];
        const ch = w.face.face;
        if (ch === 'floor') continue;
        const xform = verticalFaceTransform(snapshot.gridType, w.face, ch);
        SCRATCH_POS.set(xform.center.x, xform.center.y, xform.center.z);
        SCRATCH_QUAT.setFromAxisAngle(SCRATCH_UP, xform.yawRad);
        SCRATCH_SCALE.set(panelWidth, INNER_SPAN, WALL_THICKNESS * 1.15);
        SCRATCH_MATRIX.compose(SCRATCH_POS, SCRATCH_QUAT, SCRATCH_SCALE);
        mesh.setMatrixAt(i, SCRATCH_MATRIX);
        if (w.valid) {
          getPaletteColor(w.colour, SCRATCH_COLOR);
        } else {
          SCRATCH_COLOR.set(INVALID_PREVIEW_HEX);
        }
        mesh.setColorAt(i, SCRATCH_COLOR);
      }
      mesh.count = walls.length;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    } else if (this._previewWallMesh) {
      this._previewWallMesh.visible = false;
    }

    // 2. Preview floors
    if (floors.length > 0) {
      if (
        !this._previewFloorPair ||
        this._previewFloorPair.gridType !== snapshot.gridType ||
        this._previewFloorPair.mesh.instanceMatrix.count < floors.length
      ) {
        if (this._previewFloorPair) {
          this._previewFloorPair.mesh.removeFromParent();
          this._previewFloorPair.mesh.dispose();
          this._previewFloorPair.geom.dispose();
          this._previewFloorPair = null;
        }
        const geom =
          snapshot.gridType === 'square3d'
            ? new THREE.BoxGeometry(INNER_SPAN, WALL_THICKNESS * 0.6, INNER_SPAN)
            : createHexFloorPanelGeometry();
        const cap = Math.max(16, floors.length);
        const mesh = new THREE.InstancedMesh(geom, this._previewMaterial, cap);
        mesh.frustumCulled = false;
        mesh.renderOrder = 3;
        previewGroup.add(mesh);
        this._previewFloorPair = { gridType: snapshot.gridType, geom, mesh };
      }

      const mesh = this._previewFloorPair.mesh;
      mesh.visible = true;
      SCRATCH_QUAT.identity();
      SCRATCH_SCALE.set(1, 1, 1);
      for (let i = 0; i < floors.length; i++) {
        const fl = floors[i];
        const center = floorFaceCenter(snapshot.gridType, fl.coord);
        SCRATCH_POS.set(center.x, center.y + 0.015, center.z);
        SCRATCH_MATRIX.compose(SCRATCH_POS, SCRATCH_QUAT, SCRATCH_SCALE);
        mesh.setMatrixAt(i, SCRATCH_MATRIX);
        if (fl.valid) {
          getPaletteColor(fl.colour, SCRATCH_COLOR);
        } else {
          SCRATCH_COLOR.set(INVALID_PREVIEW_HEX);
        }
        mesh.setColorAt(i, SCRATCH_COLOR);
      }
      mesh.count = floors.length;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    } else if (this._previewFloorPair) {
      this._previewFloorPair.mesh.visible = false;
    }

    // 3. Preview token placement ghosts
    if (!this._previewTokenGroup) {
      this._previewTokenGroup = new THREE.Group();
      previewGroup.add(this._previewTokenGroup);
    }
    this._previewTokenGroup.clear();
    if (tokens.length > 0 && this._templates) {
      const tpl = this._templates['pawn-glb'];
      for (const ghost of tokens) {
        const base = tokenAnchor3DToWorldBase(snapshot.gridType, ghost.anchor, ghost.size);
        const group = new THREE.Group();
        group.position.set(base.x, base.y + HALF_THICKNESS, base.z);
        group.scale.setScalar(ghost.size * 0.92);

        const hex = ghost.valid ? getPaletteHex(ghost.colour) : INVALID_PREVIEW_HEX;
        let ghostMat = this._previewTokenMaterials.get(hex);
        if (!ghostMat) {
          ghostMat = createTokenGhostMaterial(hex);
          this._previewTokenMaterials.set(hex, ghostMat);
        }

        for (const geom of tpl.bodyGeometries) {
          const mesh = new THREE.Mesh(geom, ghostMat);
          mesh.renderOrder = 3;
          group.add(mesh);
        }
        this._previewTokenGroup.add(group);
      }
    }

    // 4. Preview light spheres + GreaterDepth X-ray spheres (for Shift-flipped far-side placement)
    if (lights.length > 0) {
      this._ensurePreviewLightMeshes(lights.length);
      if (!this._previewLightMesh || !this._previewLightXrayMesh) {
        return;
      }

      SCRATCH_QUAT.identity();
      SCRATCH_SCALE.set(1, 1, 1);
      for (let i = 0; i < lights.length; i++) {
        const l = lights[i];
        const pos = getLight3DWorldPosition(snapshot.gridType, l.anchor);
        SCRATCH_POS.set(pos.x, pos.y, pos.z);
        SCRATCH_MATRIX.compose(SCRATCH_POS, SCRATCH_QUAT, SCRATCH_SCALE);
        this._previewLightMesh.setMatrixAt(i, SCRATCH_MATRIX);
        this._previewLightXrayMesh.setMatrixAt(i, SCRATCH_MATRIX);
        if (l.valid) {
          getLightFixtureColor(l.colour, SCRATCH_COLOR);
        } else {
          SCRATCH_COLOR.set(INVALID_PREVIEW_HEX);
        }
        this._previewLightMesh.setColorAt(i, SCRATCH_COLOR);
        this._previewLightXrayMesh.setColorAt(i, SCRATCH_COLOR);
      }
      this._previewLightMesh.count = lights.length;
      this._previewLightMesh.visible = true;
      this._previewLightMesh.instanceMatrix.needsUpdate = true;
      if (this._previewLightMesh.instanceColor) {
        this._previewLightMesh.instanceColor.needsUpdate = true;
      }
      this._previewLightXrayMesh.count = lights.length;
      this._previewLightXrayMesh.visible = shouldShowLightXray3D(
        true,
        snapshot.losMode,
        lights.length
      );
      this._previewLightXrayMesh.instanceMatrix.needsUpdate = true;
      if (this._previewLightXrayMesh.instanceColor) {
        this._previewLightXrayMesh.instanceColor.needsUpdate = true;
      }
    } else {
      if (this._previewLightMesh) this._previewLightMesh.visible = false;
      if (this._previewLightXrayMesh) this._previewLightXrayMesh.visible = false;
    }
  }

  private _syncActiveGrid(gridType: GridType3D, visible: boolean): void {
    const scene = this._scene;
    if (!scene) return;

    if (!visible) {
      if (this._activeGridLines) {
        this._activeGridLines.visible = false;
      }
      return;
    }

    if (!this._activeGridLines || this._activeGridGridType !== gridType) {
      this._disposeActiveGrid();
      const geom = createActiveGridGeometry(gridType);
      const mat = new THREE.LineBasicMaterial({
        color: this._activeY === 0 ? 0x94a3b8 : 0x38bdf8,
        transparent: true,
        opacity: this._activeY === 0 ? 0.22 : 0.38,
        depthWrite: false,
      });
      const lines = new THREE.LineSegments(geom, mat);
      lines.renderOrder = 1;
      scene.add(lines);
      this._activeGridGeom = geom;
      this._activeGridMat = mat;
      this._activeGridLines = lines;
      this._activeGridGridType = gridType;
    }

    this._activeGridLines.visible = true;
    this._updateActiveGridTransform();
  }

  private _updateActiveGridTransform(): void {
    const lines = this._activeGridLines;
    const mat = this._activeGridMat;
    const gridType = this._activeGridGridType;
    if (!lines || !mat || !gridType) return;

    const camCell = this._getCameraCellCoord(gridType);
    if (gridType === 'square3d') {
      lines.position.set(camCell.x, this._activeY + ACTIVE_GRID_Y_OFFSET, camCell.z);
    } else {
      const center = cellCenterToWorld('hex3d', { x: camCell.x, y: this._activeY, z: camCell.z });
      lines.position.set(center.x, this._activeY + ACTIVE_GRID_Y_OFFSET, center.z);
    }
    mat.color.setHex(this._activeY === 0 ? 0x94a3b8 : 0x38bdf8);
    mat.opacity = this._activeY === 0 ? 0.22 : 0.38;
  }

  private _syncCameraUniforms(): void {
    const uniforms = this._uniforms;
    if (!uniforms) return;
    uniforms.uTargetPos.value.copy(this._cameraController.target);
    this._cameraController.getForwardDirection(SCRATCH_FWD);
    uniforms.uCameraForward.value.copy(SCRATCH_FWD);
  }

  private _maybeRecenterWindows(): void {
    const snapshot = this._snapshot;
    if (!snapshot || !this._occupancyBounds) return;

    const camCell = this._getCameraCellCoord(snapshot.gridType);
    const camWorld = cellCenterToWorld(snapshot.gridType, camCell);
    if (shouldRecenterWindow(this._occupancyBounds, camCell, DEFAULT_OCCUPANCY_RECENTER_MARGIN_XZ)) {
      this._syncAllFromSnapshot(snapshot, true);
      return;
    }
    if (
      snapshot.options3d.defaultFloor &&
      (this._defaultFloorRect === null ||
        shouldRecenterWorldRectXZ(
          this._defaultFloorRect,
          camWorld,
          DEFAULT_FLOOR_RECENTER_MARGIN_XZ
        ))
    ) {
      this._defaultFloorWindow = computeDefaultFloorWindow(camCell, DEFAULT_FLOOR_HALF_SPAN_XZ);
      this._defaultFloorRect = computeDefaultFloorWorldRect(
        snapshot.gridType,
        camCell,
        DEFAULT_FLOOR_HALF_SPAN_XZ
      );
      this._rebuildDefaultFloorMeshIfNeeded(snapshot, true);
      this._maybeRefreshActiveLights();
      return;
    }
    this._maybeRefreshActiveLights();
  }

  private _bakeDirtyViewerTiles(): void {
    const renderer = this._rendererCore?.renderer;
    const snapshot = this._snapshot;
    if (
      !renderer ||
      !this._viewerAtlasBaker ||
      !this._materials ||
      !snapshot ||
      snapshot.losMode === 'all' ||
      this._viewerEyes.length === 0 ||
      this._viewerDirtyTiles.size === 0 ||
      this._disposed
    ) {
      return;
    }

    const dirtyIndices: number[] = [];
    for (const idx of this._viewerDirtyTiles) {
      if (idx >= 0 && idx < this._viewerEyes.length) {
        dirtyIndices.push(idx);
      }
    }
    if (dirtyIndices.length === 0) {
      return;
    }

    this._viewerAtlasBaker.bakeTiles(
      renderer,
      this._materials.viewerBakerMaterial,
      dirtyIndices,
      this._viewerAtlasNeedsClear
    );
    this._viewerAtlasNeedsClear = false;
    for (let i = 0; i < dirtyIndices.length; i++) {
      const idx = dirtyIndices[i];
      const eye = this._viewerEyes[idx];
      const baked = this._viewerBakedEyes[idx];
      baked.x = eye.x;
      baked.y = eye.y;
      baked.z = eye.z;
      baked.valid = true;
      this._viewerDirtyTiles.delete(idx);
    }
  }

  private _bakeDirtyLightTiles(bakeAll: boolean): void {
    const renderer = this._rendererCore?.renderer;
    const snapshot = this._snapshot;
    if (
      !renderer ||
      !this._lightAtlasBaker ||
      !this._materials ||
      !snapshot ||
      this._disposed
    ) {
      return;
    }

    const shadowMapSize =
      this._displaySettings?.shadowMapSize ?? DEFAULT_DISPLAY_SETTINGS_3D.shadowMapSize;
    const budget =
      bakeAll || this._lightAtlasNeedsClear ? MAX_LIGHTS : getLightBakeBudget(shadowMapSize);
    const camTarget = this._cameraController.target;
    const batch = peekLightBakeBatch3D(
      this._lightAtlasSlots,
      { x: camTarget.x, y: camTarget.y, z: camTarget.z },
      budget
    );
    if (batch.length === 0) {
      return;
    }

    const dirtyIndices = batch.map((slot) => slot.tileIndex);
    this._lightAtlasBaker.bakeTiles(
      renderer,
      this._materials.lightBakerMaterial,
      dirtyIndices,
      this._lightAtlasNeedsClear
    );
    commitLightBakeBatch3D(batch);
    this._lightAtlasNeedsClear = false;
  }

  private _updateErrorFlashRing(now: number): string | null {
    const tokenId = this._errorFlashTokenId;
    if (!tokenId || now >= this._errorFlashExpiresAt) {
      this._errorFlashTokenId = null;
      if (this._errorFlashRingMesh) {
        this._errorFlashRingMesh.visible = false;
      }
      return null;
    }

    const scene = this._scene;
    const snapshot = this._snapshot;
    const rec = this._tokenRecords.find((r) => r.input.id === tokenId);
    if (!scene || !snapshot || !rec) {
      if (this._errorFlashRingMesh) {
        this._errorFlashRingMesh.visible = false;
      }
      return null;
    }

    if (!this._errorFlashRingMesh || this._errorFlashRingGridType !== snapshot.gridType) {
      this._disposeErrorFlashRingResources();
      const geom = new THREE.RingGeometry(0.4, 0.54, snapshot.gridType === 'hex3d' ? 6 : 32);
      geom.rotateX(-Math.PI / 2);
      const mat = new THREE.MeshBasicMaterial({
        color: ERROR_FLASH_HEX,
        transparent: true,
        opacity: 0.95,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(geom, mat);
      mesh.renderOrder = 4;
      scene.add(mesh);
      this._errorFlashRingGeom = geom;
      this._errorFlashRingMat = mat;
      this._errorFlashRingMesh = mesh;
      this._errorFlashRingGridType = snapshot.gridType;
    }

    const remaining = Math.max(0, (this._errorFlashExpiresAt - now) / ERROR_FLASH_DURATION_MS);
    const base = tokenAnchor3DToWorldBase(snapshot.gridType, rec.input.anchor, rec.input.size);
    this._errorFlashRingMesh.visible = true;
    this._errorFlashRingMesh.position.set(base.x, base.y + HALF_THICKNESS + 0.015, base.z);
    this._errorFlashRingMesh.scale.set(rec.input.size, 1, rec.input.size);
    if (this._errorFlashRingMat) {
      this._errorFlashRingMat.opacity = 0.95 * remaining;
    }
    return tokenId;
  }

  private _renderSingleFrame(bakeAllLights: boolean, allowDuringWarmup = false): void {
    const rendererCore = this._rendererCore;
    const scene = this._scene;
    if (
      !rendererCore?.renderer ||
      !scene ||
      this._disposed ||
      ((this._warmingUp || this._awaitingWarmup) && !allowDuringWarmup)
    ) {
      return;
    }

    const frameStart = performance.now();
    this._maybeRecenterWindows();
    this._updateActiveGridTransform();
    const activeErrorFlashId = this._updateErrorFlashRing(frameStart);
    this._syncCameraUniforms();
    this._bakeDirtyViewerTiles();
    this._bakeDirtyLightTiles(bakeAllLights);

    const cam = this._cameraController.activeCamera;
    rendererCore.render(scene, cam);
    this._emitProjectedOverlaysIfChanged(cam, activeErrorFlashId);
    this._lastFrameMs = performance.now() - frameStart;
  }

  private _emitProjectedOverlaysIfChanged(
    cam: THREE.PerspectiveCamera | THREE.OrthographicCamera,
    activeErrorFlashId: string | null = null
  ): void {
    const cb = this._overlaysCallback;
    const snapshot = this._snapshot;
    const container = this._container;
    if (!cb || !snapshot || !container) return;

    const rect = container.getBoundingClientRect();
    const w = rect.width;
    const h = rect.height;
    if (w <= 0 || h <= 0) return;

    SCRATCH_CAM_RIGHT.setFromMatrixColumn(cam.matrixWorld, 0).normalize();
    // Strict 'los' mode hides out-of-LoS token overlays and notes (and hides all of them
    // when zero viewers exist, matching the pitch-black GPU shader). Owner 'dim' mode keeps
    // all tokens and notes visible over the dimmed map (spec §5.8).
    const cullByLos = snapshot.losMode === 'los';
    const hasLosContext = this._viewerEyes.length > 0 && this._occupancyGrid !== null;
    const suppressNotes =
      hasActivePreview(snapshot.dragPreview) ||
      (snapshot.marqueeRect !== null && snapshot.marqueeRect !== undefined);

    const projectedTokens: ProjectedTokenOverlay3D[] = [];
    const projectedNotes: ProjectedNote3D[] = [];

    for (const rec of this._tokenRecords) {
      // _tokenRecords is already filtered by isTokenVisibleInLos3D so culled enemies
      // and their notes are never emitted into React state.
      SCRATCH_NDC.copy(rec.anchorWorldCenter).project(cam);
      const onScreen = SCRATCH_NDC.z >= -1 && SCRATCH_NDC.z <= 1;
      const sx = (SCRATCH_NDC.x * 0.5 + 0.5) * w;
      const sy = (-SCRATCH_NDC.y * 0.5 + 0.5) * h;

      SCRATCH_EDGE.copy(rec.anchorWorldCenter)
        .addScaledVector(SCRATCH_CAM_RIGHT, rec.anchorWorldRadius)
        .project(cam);
      const edgeX = (SCRATCH_EDGE.x * 0.5 + 0.5) * w;
      const edgeY = (-SCRATCH_EDGE.y * 0.5 + 0.5) * h;
      const radiusPx = Math.max(8, Math.min(72, Math.hypot(edgeX - sx, edgeY - sy)));

      projectedTokens.push({
        id: rec.input.id,
        name: rec.input.name ?? rec.input.text,
        text: rec.input.text,
        colour: rec.input.colour,
        spriteUrl: rec.input.spriteUrl,
        screenX: sx,
        screenY: sy,
        radiusPx,
        visible: onScreen,
        selectable: rec.input.selectable ?? true,
        selected: rec.selected,
        errorFlash: activeErrorFlashId !== null && rec.input.id === activeErrorFlashId,
      });

      if (!suppressNotes && onScreen && rec.input.note && rec.input.note.length > 0) {
        SCRATCH_NOTE_POS.copy(rec.anchorWorldCenter);
        SCRATCH_NOTE_POS.y += rec.anchorWorldRadius + 0.14;
        SCRATCH_NDC.copy(SCRATCH_NOTE_POS).project(cam);
        if (SCRATCH_NDC.z >= -1 && SCRATCH_NDC.z <= 1) {
          projectedNotes.push({
            id: `token:${rec.input.id}`,
            text: rec.input.note,
            colour: rec.input.colour,
            visibleToPlayers: rec.input.noteVisibleToPlayers ?? false,
            clientX: rect.left + (SCRATCH_NDC.x * 0.5 + 0.5) * w,
            clientY: rect.top + (-SCRATCH_NDC.y * 0.5 + 0.5) * h,
          });
        }
      }
    }

    if (!suppressNotes) {
      for (const noteRec of this._noteRecords) {
        if (cullByLos) {
          const visible =
            hasLosContext && this._occupancyGrid !== null
              ? isPointVisibleToAnyViewer(
                  this._occupancyGrid,
                  this._viewerEyes,
                  noteRec.worldPos,
                  MAX_VIEWER_LOS_DIST_SAMPLES
                )
              : false;
          if (!visible) continue;
        }
        SCRATCH_NDC.copy(noteRec.worldPos).project(cam);
        if (SCRATCH_NDC.z < -1 || SCRATCH_NDC.z > 1) continue;
        projectedNotes.push({
          id: noteRec.input.id,
          text: noteRec.input.text,
          colour: noteRec.input.colour,
          visibleToPlayers: noteRec.input.visibleToPlayers,
          clientX: rect.left + (SCRATCH_NDC.x * 0.5 + 0.5) * w,
          clientY: rect.top + (-SCRATCH_NDC.y * 0.5 + 0.5) * h,
        });
      }
    }

    if (
      !this._hasEmittedOverlays ||
      !tokenOverlaysEqual(projectedTokens, this._lastProjectedTokens) ||
      !noteOverlaysEqual(projectedNotes, this._lastProjectedNotes)
    ) {
      this._hasEmittedOverlays = true;
      this._lastProjectedTokens = projectedTokens;
      this._lastProjectedNotes = projectedNotes;
      cb(projectedTokens, projectedNotes);
    }
  }

  private _handleResize(): void {
    const container = this._container;
    const rendererCore = this._rendererCore;
    const scene = this._scene;
    if (!container || !rendererCore?.renderer || !scene || this._disposed) return;

    const rect = container.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rect.width || 1));
    const height = Math.max(1, Math.floor(rect.height || 1));
    this._cameraController.setAspect(width / height);
    rendererCore.resize(scene, this._cameraController.activeCamera);
    this._requestRender();
  }

  private _clearExplicitGeometries(): void {
    if (this._explicitGeomGroup) {
      this._explicitGeomGroup.clear();
    }
    for (const mesh of this._explicitMeshes) {
      mesh.dispose();
    }
    this._explicitMeshes = [];
    for (const g of this._explicitGeometries) {
      g.dispose();
    }
    this._explicitGeometries = [];
  }

  private _disposeDefaultFloorMesh(): void {
    if (this._defaultFloorMesh) {
      this._defaultFloorMesh.removeFromParent();
      this._defaultFloorMesh.dispose();
      this._defaultFloorMesh = null;
    }
    if (this._defaultFloorGeom) {
      this._defaultFloorGeom.dispose();
      this._defaultFloorGeom = null;
    }
    if (this._defaultFloorSkirtMesh) {
      this._defaultFloorSkirtMesh.removeFromParent();
      this._defaultFloorSkirtMesh.dispose();
      this._defaultFloorSkirtMesh = null;
    }
    if (this._defaultFloorSkirtGeom) {
      this._defaultFloorSkirtGeom.dispose();
      this._defaultFloorSkirtGeom = null;
    }
    this._defaultFloorGridType = null;
  }

  private _disposeSelectionRingResources(): void {
    if (this._selectionRingMesh) {
      this._selectionRingMesh.removeFromParent();
      this._selectionRingMesh.dispose();
      this._selectionRingMesh = null;
    }
    if (this._selectionRingGeom) {
      this._selectionRingGeom.dispose();
      this._selectionRingGeom = null;
    }
    if (this._selectionRingMat) {
      this._selectionRingMat.dispose();
      this._selectionRingMat = null;
    }
    this._selectionRingGridType = null;
  }

  private _disposeErrorFlashRingResources(): void {
    if (this._errorFlashRingMesh) {
      this._errorFlashRingMesh.removeFromParent();
      this._errorFlashRingMesh = null;
    }
    if (this._errorFlashRingGeom) {
      this._errorFlashRingGeom.dispose();
      this._errorFlashRingGeom = null;
    }
    if (this._errorFlashRingMat) {
      this._errorFlashRingMat.dispose();
      this._errorFlashRingMat = null;
    }
    this._errorFlashRingGridType = null;
    this._errorFlashTokenId = null;
    this._errorFlashExpiresAt = 0;
  }

  private _disposeActiveGrid(): void {
    if (this._activeGridLines) {
      this._activeGridLines.removeFromParent();
      this._activeGridLines = null;
    }
    if (this._activeGridGeom) {
      this._activeGridGeom.dispose();
      this._activeGridGeom = null;
    }
    if (this._activeGridMat) {
      this._activeGridMat.dispose();
      this._activeGridMat = null;
    }
    this._activeGridGridType = null;
  }

  private _disposePreviewResources(): void {
    if (this._previewWallMesh) {
      this._previewWallMesh.removeFromParent();
      this._previewWallMesh.dispose();
      this._previewWallMesh = null;
    }
    if (this._previewWallGeom) {
      this._previewWallGeom.dispose();
      this._previewWallGeom = null;
    }
    if (this._previewFloorPair) {
      this._previewFloorPair.mesh.removeFromParent();
      this._previewFloorPair.mesh.dispose();
      this._previewFloorPair.geom.dispose();
      this._previewFloorPair = null;
    }
    if (this._previewTokenGroup) {
      this._previewTokenGroup.removeFromParent();
      this._previewTokenGroup = null;
    }
    if (this._previewLightMesh) {
      this._previewLightMesh.removeFromParent();
      this._previewLightMesh.dispose();
      this._previewLightMesh = null;
    }
    if (this._previewLightXrayMesh) {
      this._previewLightXrayMesh.removeFromParent();
      this._previewLightXrayMesh.dispose();
      this._previewLightXrayMesh = null;
    }
    if (this._previewLightMat) {
      this._previewLightMat.dispose();
      this._previewLightMat = null;
    }
    for (const mat of this._previewTokenMaterials.values()) {
      mat.dispose();
    }
    this._previewTokenMaterials.clear();
    if (this._previewMaterial) {
      this._previewMaterial.dispose();
      this._previewMaterial = null;
    }
  }

  private _disposeTokenMeshes(): void {
    for (const mesh of this._tokenMeshes.values()) {
      mesh.removeFromParent();
      mesh.dispose();
    }
    this._tokenMeshes.clear();
  }

  private _disposeLightResources(): void {
    if (this._lightFixtureMesh) {
      this._lightFixtureMesh.removeFromParent();
      this._lightFixtureMesh.dispose();
      this._lightFixtureMesh = null;
    }
    if (this._lightXrayMesh) {
      this._lightXrayMesh.removeFromParent();
      this._lightXrayMesh.dispose();
      this._lightXrayMesh = null;
    }
    this._lightAtlasSlots = createLightAtlasSlots(MAX_LIGHTS);
    this._lastLightsSignature = '';
    this._lastLightSelectionTarget.set(NaN, NaN, NaN);
  }

  private _disposeSceneBindings(): void {
    this._rendererCore?.disposePipeline();
    this._clearExplicitGeometries();
    this._disposeDefaultFloorMesh();
    this._disposeLightResources();
    this._disposePreviewResources();
    this._disposeTokenMeshes();
    this._disposeSelectionRingResources();
    this._disposeErrorFlashRingResources();

    if (this._materials) {
      this._materials.dispose();
      this._materials = null;
    }
    this._materialsGridType = null;

    if (this._viewerAtlasBaker) {
      this._viewerAtlasBaker.dispose();
      this._viewerAtlasBaker = null;
    }
    this._viewerAtlasNeedsClear = true;
    this._resetViewerBakedEyes();

    if (this._lightAtlasBaker) {
      this._lightAtlasBaker.dispose();
      this._lightAtlasBaker = null;
    }
    this._lightAtlasNeedsClear = true;

    if (this._occupancyGrid) {
      this._occupancyGrid.dispose();
      this._occupancyGrid = null;
    }
    this._occupancyBounds = null;
    this._defaultFloorWindow = null;
    this._defaultFloorRect = null;
    this._lastDefaultFloorSignature = '';
    this._lastTokenMeshSignature = '';
    this._lastSelectionRingSignature = '';
    this._lastNoteSignature = '';
    this._lastOccupancyMap.clear();
    this._uniforms = null;
  }
}
