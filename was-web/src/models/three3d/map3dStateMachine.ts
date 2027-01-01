import {
  type Change3D,
  type Changes3D,
  DEFAULT_LIGHT_RADIUS_3D,
  type GridCoord3D,
  type GridFace3D,
  type IAdventureIdentified,
  type IAnnotation3D,
  type ICharacter,
  type ILight3D,
  type IMap,
  type IMapOptions3D,
  type IPlayer,
  type ISprite,
  type ISpriteManager,
  type IToken3D,
  type ITokenProperties,
  type IUserPolicy,
  type LightAnchor3D,
  type MapType3D,
  SimpleChangeTracker3D,
  type TokenAnchor3D,
  type TokenSize3D,
  coord3DString,
  createFace3DAdd,
  createFace3DRemove,
  createLight3DAdd,
  createLight3DRemove,
  createNote3DAdd,
  createNote3DRemove,
  createToken3DAdd,
  createToken3DMove,
  createToken3DRemove,
  face3DString,
  getTokenFootprintCellsAtY3D,
  is3DMapType,
  isImplicitDefaultFloor3D,
  isValidFaceChannel3D,
  isValidTokenAnchorForSize3D,
  netObjectCount3D,
  normalizeMapOptions3D,
  tokenAnchors3DEqual,
  trackChanges3D,
} from '@wallandshadow/shared';
import { Observable, ReplaySubject, type Subscription } from 'rxjs';
import { take } from 'rxjs/operators';
import type * as THREE from 'three';
import { v7 as uuidv7 } from 'uuid';

import { NEUTRAL_GREY_COLOUR_INDEX } from '../featureColour';
import {
  DEFAULT_DISPLAY_SETTINGS_3D,
  type DisplaySettings3D,
} from './displaySettings3d';
import { resolveOriginResetTarget } from '../originCycle';
import type {
  Drawing3DLosMode,
  Drawing3DMarqueeRect,
  Drawing3DNoteInput,
  Drawing3DPreviewState,
  Drawing3DSnapshot,
  Drawing3DTokenInput,
  Drawing3DViewerInput,
  ProjectedNote3D,
  ProjectedTokenOverlay3D,
} from './drawing3d';
import {
  type WorldPoint3D,
  cellCenterToWorld,
  getToken3DEyeWorldPosition,
  tokenAnchor3DToWorldBase,
} from './grid3d';
import {
  ENABLE_UPPER_LEDGE_FLOOR_VISIBILITY,
  isFloorSurfaceVisibleToAnyViewer,
} from './gridDda3d';
import { MAX_VIEWERS } from './materials3d';
import type { OccupancyGrid3D } from './occupancyGrid3d';
import { snapWorldPointToTokenAnchor } from './picking3d';
import type { GridType3D } from './types';

export type EditMode3D =
  | 'select'
  | 'token'
  | 'characterToken'
  | 'notes'
  | 'wall'
  | 'floor'
  | 'light';

export type VisionMode3D = 'all' | 'groupVision';

export type CameraMode3D = 'diablo-persp' | 'top-down';

export interface Map3DStateSnapshot {
  readonly objectCount: number;
  readonly activeY: number;
  readonly cameraMode: CameraMode3D;
  readonly zoom: number;
  readonly seeEverything: boolean;
  readonly visionMode: VisionMode3D;
  readonly groupVisionColours: ReadonlySet<number>;
  readonly selectedTokenIds: readonly string[];
  readonly tokens: IToken3D[];
  readonly selectableTokenIds: ReadonlySet<string>;
  readonly hasAnyVisibleSource: boolean;
}

export interface ICameraController3DLike {
  readonly target: { readonly x: number; readonly y: number; readonly z: number };
  readonly zoom: number;
  readonly mode: string;
  readonly activeCamera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  panOnXZ(deltaScreenX: number, deltaScreenY: number): void;
  orbitBy(deltaYawDeg: number, deltaPitchDeg: number): void;
  zoomBy(deltaFactor: number): void;
}

export interface IDrawing3DLike {
  readonly cameraController: ICameraController3DLike;
  readonly occupancyGrid: OccupancyGrid3D | null;
  syncScene(snapshot: Drawing3DSnapshot): void;
  syncPreview?(
    hoverPreview: Drawing3DPreviewState | null,
    dragPreview: Drawing3DPreviewState | null,
    marqueeRect: Drawing3DMarqueeRect | null
  ): void;
  setCameraMode(mode: CameraMode3D): void;
  resetView(target?: WorldPoint3D): void;
  focusTarget?(target: WorldPoint3D, activeY?: number): void;
  flashTokenError?(tokenId: string): void;
  setActiveY(y: number): void;
  onOverlaysUpdate(
    cb: (
      tokens: readonly ProjectedTokenOverlay3D[],
      notes: readonly ProjectedNote3D[]
    ) => void
  ): void;
  getViewportRect(): DOMRect | null;
  applyDisplaySettings?(settings: DisplaySettings3D): void;
  warmupAndRenderFirstFrame?(): Promise<void>;
}

export interface Map3DStateMachineOptions {
  readonly map: IAdventureIdentified<IMap>;
  readonly uid: string;
  readonly sendChanges: (
    adventureId: string,
    mapId: string,
    changes: Change3D[]
  ) => Promise<void>;
  readonly userPolicy?: IUserPolicy;
  readonly drawing?: IDrawing3DLike;
  readonly displaySettings?: DisplaySettings3D;
  readonly spriteManager?: ISpriteManager;
  readonly resolveImageUrl?: (path: string) => Promise<string>;
  readonly onError?: (message: string, err: unknown) => void;
  readonly onOverlaysUpdate?: (
    tokens: readonly ProjectedTokenOverlay3D[],
    notes: readonly ProjectedNote3D[]
  ) => void;
}

function normalizeZero(n: number): number {
  return n === 0 ? 0 : n;
}

function normalizeLightAnchor3D(anchor: LightAnchor3D): LightAnchor3D {
  return {
    face: {
      x: normalizeZero(Math.trunc(anchor.face.x)),
      y: normalizeZero(Math.trunc(anchor.face.y)),
      z: normalizeZero(Math.trunc(anchor.face.z)),
      face: anchor.face.face,
    },
    side: anchor.side,
  };
}

function setsEqual<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const x of a) {
    if (!b.has(x)) return false;
  }
  return true;
}

function parseTokenSize3D(size: ITokenProperties['size']): TokenSize3D {
  if (size.startsWith('2')) return 2;
  if (size.startsWith('3')) return 3;
  if (size.startsWith('4')) return 4;
  return 1;
}

function toTokenPropertiesFrom3D(
  token: IToken3D,
  resolvedSprites: readonly ISprite[]
): ITokenProperties {
  const sizeStr: ITokenProperties['size'] =
    token.size === 2 ? '2' : token.size === 3 ? '3' : token.size === 4 ? '4' : '1';
  return {
    id: token.id,
    colour: token.colour,
    players: [...token.players],
    size: sizeStr,
    text: token.text,
    note: token.note,
    noteVisibleToPlayers: token.noteVisibleToPlayers,
    characterId: token.characterId,
    sprites: resolvedSprites.map((s) => ({ ...s })),
    outline: false,
  };
}

// Mirrors 2D `groupVision.ts` colour derivation without unsafe casts across
// 2D `IToken` vs 3D `IToken3D`. Colour `-1` never participates in group vision.
function derivePlayerGroupVisionColours3D(
  allTokens: readonly IToken3D[],
  uid: string,
  myCharacterIds: ReadonlySet<string>
): ReadonlySet<number> {
  const colours = new Set<number>();
  for (const t of allTokens) {
    if (t.colour === -1) continue;
    const ownsByPlayer = t.players.includes(uid);
    const ownsByCharacter = t.characterId !== '' && myCharacterIds.has(t.characterId);
    if (ownsByPlayer || ownsByCharacter) {
      colours.add(t.colour);
    }
  }
  return colours;
}

interface LosSelectionResult {
  readonly losMode: Drawing3DLosMode;
  readonly sourceTokens: readonly IToken3D[];
  readonly hasAnyVisibleSource: boolean;
}

function chooseLoSSources3D(params: {
  uid: string;
  seeEverything: boolean;
  enableGroupVision: boolean;
  visionMode: VisionMode3D;
  groupVisionColours: ReadonlySet<number>;
  myCharacterIds: ReadonlySet<string>;
  allTokens: readonly IToken3D[];
  selectedTokenIds: ReadonlySet<string>;
  dragInProgress: boolean;
}): LosSelectionResult {
  const groupVisionActive = params.seeEverything
    ? params.visionMode === 'groupVision'
    : params.enableGroupVision;
  const selected = params.allTokens.filter((t) => params.selectedTokenIds.has(t.id));

  if (selected.length > 0) {
    let sourceTokens: readonly IToken3D[] = selected;
    if (groupVisionActive && params.dragInProgress) {
      const selectedColours = new Set<number>();
      for (const t of selected) {
        if (t.colour !== -1) selectedColours.add(t.colour);
      }
      if (selectedColours.size > 0) {
        sourceTokens = params.allTokens.filter((t) => selectedColours.has(t.colour));
      }
    }
    const losMode: Drawing3DLosMode =
      params.seeEverything && params.visionMode !== 'groupVision' ? 'dim' : 'los';
    return {
      losMode,
      sourceTokens,
      hasAnyVisibleSource: sourceTokens.length > 0,
    };
  }

  if (params.seeEverything) {
    if (params.visionMode === 'groupVision') {
      const sourceTokens = params.allTokens.filter((t) =>
        params.groupVisionColours.has(t.colour)
      );
      return {
        losMode: 'los',
        sourceTokens,
        hasAnyVisibleSource: sourceTokens.length > 0,
      };
    }
    return {
      losMode: 'all',
      sourceTokens: [],
      hasAnyVisibleSource: true,
    };
  }

  if (params.enableGroupVision) {
    const myColours = derivePlayerGroupVisionColours3D(
      params.allTokens,
      params.uid,
      params.myCharacterIds
    );
    const sourceTokens = params.allTokens.filter((t) => myColours.has(t.colour));
    return {
      losMode: 'los',
      sourceTokens,
      hasAnyVisibleSource: sourceTokens.length > 0,
    };
  }

  const sourceTokens = params.allTokens.filter((t) => t.players.includes(params.uid));
  return {
    losMode: 'los',
    sourceTokens,
    hasAnyVisibleSource: sourceTokens.length > 0,
  };
}

const DEFAULT_CAMERA_ZOOM = 16;

/**
 * Headless state machine for 3D maps (`square3d` / `hex3d`).
 * Owns change tracking, server sync submission, character/sprite reconciliation,
 * LoS viewer selection (capped at `MAX_VIEWERS`), semantic move gating, and
 * `Drawing3D` snapshot pushes. Strictly isolated from `src/models/three/`.
 */
export class Map3DStateMachine {
  private readonly _sendChanges: (
    adventureId: string,
    mapId: string,
    changes: Change3D[]
  ) => Promise<void>;
  private readonly _uid: string;
  private readonly _gridType: MapType3D;
  private readonly _spriteManager: ISpriteManager | undefined;
  private readonly _resolveImageUrl: ((path: string) => Promise<string>) | undefined;
  private readonly _onError: ((message: string, err: unknown) => void) | undefined;
  private readonly _stateSubj = new ReplaySubject<Map3DStateSnapshot>(1);

  private _map: IAdventureIdentified<IMap>;
  private _options3d: IMapOptions3D;
  private _userPolicy: IUserPolicy | undefined;
  private _tracker: SimpleChangeTracker3D;
  private _drawing: IDrawing3DLike | null = null;
  private _displaySettings: DisplaySettings3D;

  private _characterById = new Map<string, ICharacter>();
  private _myCharacterIds: ReadonlySet<string> = new Set();

  private _spriteUrlCache = new Map<string, string>();
  private _spriteUrlInFlight = new Set<string>();
  private _spriteSubs = new Set<Subscription>();

  private _activeY = 0;
  private _cameraMode: CameraMode3D = 'diablo-persp';
  private _visionMode: VisionMode3D = 'all';
  private _groupVisionColours: ReadonlySet<number> = new Set([0]);
  private _showLightXray = false;
  private _selectedTokenIds: string[] = [];
  private _lastOriginTokenId: string | undefined;
  private _dragInProgress = false;

  private _hoverPreview: Drawing3DPreviewState | null = null;
  private _dragPreview: Drawing3DPreviewState | null = null;
  private _marqueeRect: Drawing3DMarqueeRect | null = null;

  private _overlaysCallback:
    | ((
        tokens: readonly ProjectedTokenOverlay3D[],
        notes: readonly ProjectedNote3D[]
      ) => void)
    | null = null;
  private _projectedTokens: readonly ProjectedTokenOverlay3D[] = [];
  private _projectedNotes: readonly ProjectedNote3D[] = [];
  private _lastPushedViewerKey = '';

  private _snapshot: Map3DStateSnapshot;
  private _isDisposed = false;
  private _batchDepth = 0;
  private _batchDirty = false;

  constructor(options: Map3DStateMachineOptions) {
    if (!is3DMapType(options.map.record.ty)) {
      throw new RangeError(
        `Map3DStateMachine requires a 3D map type, received: ${String(options.map.record.ty)}`
      );
    }

    this._map = options.map;
    this._uid = options.uid;
    this._gridType = options.map.record.ty;
    this._options3d = normalizeMapOptions3D(options.map.record.options3d);
    this._sendChanges = options.sendChanges;
    this._userPolicy = options.userPolicy;
    this._spriteManager = options.spriteManager;
    this._resolveImageUrl = options.resolveImageUrl;
    this._onError = options.onError;
    this._displaySettings = {
      ...(options.displaySettings ?? DEFAULT_DISPLAY_SETTINGS_3D),
    };
    this._overlaysCallback = options.onOverlaysUpdate ?? null;

    this._tracker = new SimpleChangeTracker3D(
      this._gridType,
      this._options3d,
      this._userPolicy
    );

    this._snapshot = this._buildStateSnapshot();
    this._stateSubj.next(this._snapshot);

    if (options.drawing) {
      this.setDrawing(options.drawing);
    }
  }

  get state$(): Observable<Map3DStateSnapshot> {
    return this._stateSubj;
  }

  get map(): IAdventureIdentified<IMap> {
    return this._map;
  }

  get gridType(): GridType3D {
    return this._gridType;
  }

  get options3d(): IMapOptions3D {
    return this._options3d;
  }

  get seeEverything(): boolean {
    return this._uid === this._map.record.owner || this._map.record.ffa === true;
  }

  get activeY(): number {
    return this._activeY;
  }

  get cameraMode(): CameraMode3D {
    return this._cameraMode;
  }

  get displaySettings(): DisplaySettings3D {
    return this._displaySettings;
  }

  get selectedTokenIds(): readonly string[] {
    return this._selectedTokenIds;
  }

  get projectedTokens(): readonly ProjectedTokenOverlay3D[] {
    return this._projectedTokens;
  }

  get projectedNotes(): readonly ProjectedNote3D[] {
    return this._projectedNotes;
  }

  get snapshot(): Map3DStateSnapshot {
    return this._snapshot;
  }

  setDrawing(drawing: IDrawing3DLike | null): void {
    this._drawing = drawing;
    this._lastPushedViewerKey = '';
    if (drawing) {
      drawing.onOverlaysUpdate((tokens, notes) => {
        if (this._isDisposed) return;
        this._projectedTokens = tokens;
        this._projectedNotes = notes;
        this._overlaysCallback?.(tokens, notes);
      });
      drawing.applyDisplaySettings?.(this._displaySettings);
      this._pushDrawingSnapshot();
    }
    this._emitState();
  }

  setDisplaySettings(settings: DisplaySettings3D): void {
    this._displaySettings = { ...settings };
    this._drawing?.applyDisplaySettings?.(this._displaySettings);
  }

  setUserPolicy(policy: IUserPolicy | undefined): void {
    this._userPolicy = policy;
    this._tracker.setUserPolicy(policy);
  }

  setMap(map: IAdventureIdentified<IMap>): void {
    if (map.record.ty !== this._gridType) {
      throw new RangeError(
        `Incompatible 3D map types: ${map.record.ty} and ${this._gridType}`
      );
    }
    const nextOptions = normalizeMapOptions3D(map.record.options3d);
    const optionsChanged = nextOptions.defaultFloor !== this._options3d.defaultFloor;
    this._map = map;
    this._options3d = nextOptions;
    if (optionsChanged) {
      this._tracker = new SimpleChangeTracker3D(
        this._gridType,
        this._options3d,
        this._userPolicy,
        this._tracker.faces.clone(),
        this._tracker.tokens.clone(),
        this._tracker.notes.clone(),
        this._tracker.lights.clone()
      );
    }
    this._pruneSelection();
    this._emitStateAndSync();
  }

  onOverlaysUpdate(
    cb: (
      tokens: readonly ProjectedTokenOverlay3D[],
      notes: readonly ProjectedNote3D[]
    ) => void
  ): void {
    this._overlaysCallback = cb;
    if (this._projectedTokens.length > 0 || this._projectedNotes.length > 0) {
      cb(this._projectedTokens, this._projectedNotes);
    }
  }

  getActiveCamera(): THREE.PerspectiveCamera | THREE.OrthographicCamera | null {
    return this._drawing?.cameraController.activeCamera ?? null;
  }

  getCameraTarget(): WorldPoint3D {
    if (this._drawing) {
      const t = this._drawing.cameraController.target;
      return { x: t.x, y: t.y, z: t.z };
    }
    return { x: 0, y: this._activeY + 0.5, z: 0 };
  }

  getCameraPosition(): WorldPoint3D {
    const cam = this.getActiveCamera();
    if (cam) {
      return { x: cam.position.x, y: cam.position.y, z: cam.position.z };
    }
    return { x: 0, y: this._activeY + 12, z: 12 };
  }

  getViewportRect(): DOMRect | null {
    return this._drawing?.getViewportRect() ?? null;
  }

  getOccupancyGrid(): OccupancyGrid3D | null {
    return this._drawing?.occupancyGrid ?? null;
  }

  getFacesDictionary() {
    return this._tracker.faces;
  }

  getTokenById(id: string): IToken3D | undefined {
    return this._tracker.tokens.ofId(id);
  }

  getTokensAtCell(cell: GridCoord3D): IToken3D[] {
    const token = this._tracker.tokens.at(cell);
    return token ? [token] : [];
  }

  getSelectedTokens(): IToken3D[] {
    const out: IToken3D[] = [];
    for (const id of this._selectedTokenIds) {
      const tok = this._tracker.tokens.ofId(id);
      if (tok) out.push(tok);
    }
    return out;
  }

  getNoteAtCell(cell: GridCoord3D): IAnnotation3D | undefined {
    return this._tracker.notes.get(cell);
  }

  getLights(): readonly ILight3D[] {
    return Array.from(this._tracker.lights);
  }

  getLight(anchor: LightAnchor3D): ILight3D | undefined {
    return this._tracker.getLight(normalizeLightAnchor3D(anchor));
  }

  setShowLightXray(show: boolean): void {
    if (this._showLightXray === show) {
      return;
    }
    this._showLightXray = show;
    this._pushDrawingSnapshot();
  }

  placeLight(
    anchor: LightAnchor3D,
    colour: number,
    radius: number = DEFAULT_LIGHT_RADIUS_3D
  ): void {
    const nextColour = Math.trunc(colour);
    if (!this.seeEverything || nextColour < 0) {
      return;
    }
    const pos = normalizeLightAnchor3D(anchor);
    const candidate: Change3D[] = [
      createLight3DAdd({ position: pos, colour: nextColour, radius }),
    ];
    const scratch = this._cloneTracker();
    if (!trackChanges3D(this._map.record, scratch, candidate, this._uid)) {
      console.warn('Rejected 3D light placement change:', pos, { colour: nextColour, radius });
      return;
    }
    void this.submitChanges(candidate);
  }

  updateLight(anchor: LightAnchor3D, colour: number, radius: number): void {
    const nextColour = Math.trunc(colour);
    if (!this.seeEverything || nextColour < 0) {
      return;
    }
    const pos = normalizeLightAnchor3D(anchor);
    const existing = this._tracker.getLight(pos);
    if (!existing) {
      return;
    }
    if (existing.colour === nextColour && existing.radius === radius) {
      return;
    }
    const candidate: Change3D[] = [
      createLight3DRemove(pos),
      createLight3DAdd({ position: pos, colour: nextColour, radius }),
    ];
    const scratch = this._cloneTracker();
    if (!trackChanges3D(this._map.record, scratch, candidate, this._uid)) {
      console.warn('Rejected 3D light update change:', pos, { colour: nextColour, radius });
      return;
    }
    void this.submitChanges(candidate);
  }

  removeLight(anchor: LightAnchor3D): void {
    if (!this.seeEverything) {
      return;
    }
    const pos = normalizeLightAnchor3D(anchor);
    if (!this._tracker.getLight(pos)) {
      return;
    }
    const candidate: Change3D[] = [createLight3DRemove(pos)];
    const scratch = this._cloneTracker();
    if (!trackChanges3D(this._map.record, scratch, candidate, this._uid)) {
      console.warn('Rejected 3D light removal change:', pos);
      return;
    }
    void this.submitChanges(candidate);
  }

  hasTokenInteriorFace(face: GridFace3D): boolean {
    return this._tracker.tokens.hasInteriorFace(face);
  }

  isLosStrict(): boolean {
    return this._computeLosSelection().losMode === 'los';
  }

  beginBatch(): void {
    this._batchDepth += 1;
  }

  endBatch(): void {
    if (this._batchDepth <= 0) {
      this._batchDepth = 0;
      return;
    }
    this._batchDepth -= 1;
    if (this._batchDepth > 0) {
      return;
    }
    if (this._batchDirty) {
      this._batchDirty = false;
      if (!this._isDisposed) {
        this._pruneSelection();
        this._resolveSpritesForCurrentTokens();
        this._emitStateAndSync();
      }
    }
  }

  applyIncomingChanges(chs: Changes3D): boolean {
    const prevPolicy = this._userPolicy;
    const isBase = !chs.incremental;
    const effectiveUser = isBase
      ? (chs.user.length > 0 ? chs.user : this._map.record.owner)
      : chs.user;

    // Server-originated changes (both base and incremental) must never be rejected
    // by the viewing client's own userPolicy tier cap; local caps live in submitChanges().
    this._tracker.setUserPolicy(undefined);

    let ok: boolean;
    try {
      ok = trackChanges3D(this._map.record, this._tracker, chs.chs, effectiveUser);
    } finally {
      this._tracker.setUserPolicy(prevPolicy);
    }

    if (!ok) {
      return false;
    }

    if (this._batchDepth > 0) {
      this._batchDirty = true;
      return true;
    }

    this._pruneSelection();
    this._resolveSpritesForCurrentTokens();
    this._emitStateAndSync();
    return true;
  }

  clearTracker(): void {
    this._tracker.clear();
    this._selectedTokenIds = [];
    this._lastOriginTokenId = undefined;
    this._dragInProgress = false;
    if (this._batchDepth > 0) {
      this._batchDirty = true;
      return;
    }
    this._emitStateAndSync();
  }

  setPlayers(players: readonly IPlayer[]): void {
    const charMap = new Map<string, ICharacter>();
    const myIds = new Set<string>();

    for (const p of players) {
      for (const c of p.characters) {
        if (c.id.length === 0) continue;
        charMap.set(c.id, c);
        if (p.playerId === this._uid) {
          myIds.add(c.id);
        }
      }
    }

    this._characterById = charMap;
    this._myCharacterIds = myIds;
    this._resolveSpritesForCurrentTokens();
    this._emitStateAndSync();
  }

  setVisionMode(mode: VisionMode3D, colours: ReadonlySet<number>): void {
    const nextColours = new Set(colours);
    if (
      mode === this._visionMode &&
      setsEqual(nextColours, this._groupVisionColours)
    ) {
      return;
    }
    this._visionMode = mode;
    this._groupVisionColours = nextColours;
    this._emitStateAndSync();
  }

  setActiveY(y: number): void {
    const nextY = normalizeZero(Math.trunc(y));
    if (nextY === this._activeY) {
      return;
    }
    this._activeY = nextY;
    this._drawing?.setActiveY(nextY);
    this._emitStateAndSync();
  }

  stepActiveY(delta: number): void {
    this.setActiveY(this._activeY + Math.trunc(delta));
  }

  setCameraMode(mode: CameraMode3D): void {
    this._cameraMode = mode;
    this._drawing?.setCameraMode(mode);
    this._emitState();
  }

  panCamera(deltaScreenX: number, deltaScreenY: number): void {
    this._drawing?.cameraController.panOnXZ(deltaScreenX, deltaScreenY);
    this._syncViewersIfChanged();
  }

  orbitCamera(deltaYawDeg: number, deltaPitchDeg: number): void {
    const effectivePitchDelta = this._cameraMode === 'top-down' ? 0 : deltaPitchDeg;
    this._drawing?.cameraController.orbitBy(deltaYawDeg, effectivePitchDelta);
  }

  zoomCamera(deltaFactor: number): void {
    this._drawing?.cameraController.zoomBy(deltaFactor);
    this._emitState();
  }

  resetView(tokenId?: string): void {
    const allTokens = this._getAllTokens();
    const fallbackCandidates =
      this.seeEverything && this._visionMode === 'groupVision'
        ? this._computeLosSelection().sourceTokens
        : [];
    const { token: chosenToken, nextOriginTokenId } = resolveOriginResetTarget({
      uid: this._uid,
      seeEverything: this.seeEverything,
      allTokens,
      fallbackCandidates,
      explicitTokenId: tokenId,
      lastOriginTokenId: this._lastOriginTokenId,
    });
    this._lastOriginTokenId = nextOriginTokenId;

    let target: WorldPoint3D;
    let nextActiveY: number;
    let selectionChanged = false;
    if (chosenToken !== undefined) {
      nextActiveY = normalizeZero(Math.trunc(chosenToken.anchor.y));
      const base = tokenAnchor3DToWorldBase(
        this._gridType,
        chosenToken.anchor,
        chosenToken.size
      );
      target = { x: base.x, y: base.y + 0.5, z: base.z };
      // If the player has a different token selected, move selection onto the
      // newly centred assigned token so LoS follows the camera instead of
      // leaving the destination room dark.
      if (
        !this.seeEverything &&
        this._selectedTokenIds.length > 0 &&
        !this._selectedTokenIds.includes(chosenToken.id) &&
        chosenToken.players.includes(this._uid)
      ) {
        this._selectedTokenIds = [chosenToken.id];
        selectionChanged = true;
      }
    } else {
      nextActiveY = 0;
      target = cellCenterToWorld(this._gridType, { x: 0, y: 0, z: 0 });
    }
    const activeYChanged = nextActiveY !== this._activeY;
    if (activeYChanged) {
      this._activeY = nextActiveY;
      this._drawing?.setActiveY(nextActiveY);
    }
    this._drawing?.resetView(target);
    if (activeYChanged || selectionChanged) {
      this._pushDrawingSnapshot();
    } else {
      this._syncViewersIfChanged();
    }
    this._emitState();
  }

  targetCell(cell: GridCoord3D): void {
    const nextY = normalizeZero(Math.trunc(cell.y));
    const activeYChanged = nextY !== this._activeY;
    if (activeYChanged) {
      this._activeY = nextY;
      this._drawing?.setActiveY(nextY);
    }
    const target = cellCenterToWorld(this._gridType, {
      x: normalizeZero(Math.trunc(cell.x)),
      y: nextY,
      z: normalizeZero(Math.trunc(cell.z)),
    });
    this._drawing?.resetView(target);
    if (activeYChanged) {
      this._pushDrawingSnapshot();
    } else {
      this._syncViewersIfChanged();
    }
    this._emitState();
  }

  /**
   * Centers the camera on a token anchor and sets `activeY` to `anchor.y` without
   * resetting the user's current zoom, yaw, or pitch.
   */
  focusTokenAnchor(anchor: TokenAnchor3D, size: TokenSize3D): void {
    const nextY = normalizeZero(Math.trunc(anchor.y));
    const activeYChanged = nextY !== this._activeY;
    this._activeY = nextY;
    const base = tokenAnchor3DToWorldBase(this._gridType, anchor, size);
    const target: WorldPoint3D = { x: base.x, y: base.y + 0.5, z: base.z };
    if (this._drawing?.focusTarget) {
      this._drawing.focusTarget(target, nextY);
    } else if (activeYChanged) {
      this._drawing?.setActiveY(nextY);
    }
    if (activeYChanged) {
      this._pushDrawingSnapshot();
    } else {
      this._syncViewersIfChanged();
    }
    this._emitState();
  }

  /**
   * Flashes a brief red error highlight on a token (e.g. when a player clicks a token
   * they do not have permission to select).
   */
  flashTokenError(tokenId: string): void {
    this._drawing?.flashTokenError?.(tokenId);
  }

  selectTokens(ids: readonly string[]): void {
    const selectable = this._getSelectableTokenIds();
    const next: string[] = [];
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id) || !selectable.has(id)) continue;
      seen.add(id);
      next.push(id);
    }
    if (
      next.length === this._selectedTokenIds.length &&
      next.every((id, i) => id === this._selectedTokenIds[i])
    ) {
      return;
    }
    this._selectedTokenIds = next;
    this._emitStateAndSync();
  }

  clearSelection(): void {
    if (this._selectedTokenIds.length === 0 && !this._dragInProgress) {
      return;
    }
    this._selectedTokenIds = [];
    this._dragInProgress = false;
    this._emitStateAndSync();
  }

  setDragInProgress(active: boolean): void {
    if (this._dragInProgress === active) {
      return;
    }
    this._dragInProgress = active;
    this._pushDrawingSnapshot();
  }

  setPreviewState(
    hoverPreview: Drawing3DPreviewState | null,
    dragPreview: Drawing3DPreviewState | null,
    marqueeRect: Drawing3DMarqueeRect | null
  ): void {
    this._hoverPreview = hoverPreview;
    this._dragPreview = dragPreview;
    this._marqueeRect = marqueeRect;
    if (!this._drawing || this._isDisposed) {
      return;
    }
    if (this._drawing.syncPreview) {
      this._drawing.syncPreview(hoverPreview, dragPreview, marqueeRect);
    } else {
      this._pushDrawingSnapshot();
    }
  }

  async submitChanges(chs: Change3D[]): Promise<void> {
    if (chs.length === 0) {
      return;
    }
    if (this._userPolicy !== undefined) {
      const expectedCount = this._tracker.objectCount + netObjectCount3D(chs);
      if (expectedCount > this._userPolicy.objects) {
        const err = new Error('Object limit reached for this map.');
        console.warn(err.message);
        this._onError?.('Too many objects: object limit reached for this map.', err);
        return;
      }
      if (expectedCount > this._userPolicy.objectsWarning) {
        console.warn(
          `Approaching object limit for map ${this._map.id}: ${expectedCount}/${this._userPolicy.objects}`
        );
      }
    }
    try {
      await this._sendChanges(this._map.adventureId, this._map.id, chs);
    } catch (err) {
      console.error(`Error adding ${chs.length} 3D changes to map ${this._map.id}`, err);
      this._onError?.('Failed to save 3D map changes.', err);
    }
  }

  buildWallChanges(faces: readonly GridFace3D[], colour: number): Change3D[] {
    if (!this.seeEverything || faces.length === 0) {
      return [];
    }
    const scratch = this._cloneTracker();
    const out: Change3D[] = [];
    const seen = new Set<string>();

    for (const rawFace of faces) {
      const face: GridFace3D = {
        x: normalizeZero(Math.trunc(rawFace.x)),
        y: normalizeZero(Math.trunc(rawFace.y)),
        z: normalizeZero(Math.trunc(rawFace.z)),
        face: rawFace.face,
      };
      if (face.face === 'floor' || !isValidFaceChannel3D(this._gridType, face.face)) continue;
      const key = face3DString(face);
      if (seen.has(key)) continue;
      seen.add(key);

      const existing = scratch.getFace(face);
      let candidate: Change3D[];
      if (colour < 0) {
        if (!existing) continue;
        const lightRemovals = scratch
          .getLightsOnFace(face)
          .map((l) => createLight3DRemove(l.position));
        candidate = [...lightRemovals, createFace3DRemove(face)];
      } else {
        if (existing?.kind === 'solid' && existing.colour === colour) continue;
        if (scratch.tokens.hasInteriorFace(face)) continue;
        candidate = existing
          ? [createFace3DRemove(face), createFace3DAdd({ position: face, colour, kind: 'solid' })]
          : [createFace3DAdd({ position: face, colour, kind: 'solid' })];
      }

      if (trackChanges3D(this._map.record, scratch, candidate, this._uid)) {
        out.push(...candidate);
      }
    }

    return out;
  }

  buildFloorChanges(cells: readonly GridCoord3D[], colour: number): Change3D[] {
    if (!this.seeEverything || cells.length === 0) {
      return [];
    }
    const scratch = this._cloneTracker();
    const out: Change3D[] = [];
    const seen = new Set<string>();

    for (const rawCell of cells) {
      const face: GridFace3D = {
        x: normalizeZero(Math.trunc(rawCell.x)),
        y: normalizeZero(Math.trunc(rawCell.y)),
        z: normalizeZero(Math.trunc(rawCell.z)),
        face: 'floor',
      };
      const key = coord3DString(face);
      if (seen.has(key)) continue;
      seen.add(key);

      const existing = scratch.getFace(face);
      const isDefaultY0 = isImplicitDefaultFloor3D(face, this._options3d);
      let candidate: Change3D[];

      if (colour < 0) {
        if (isDefaultY0) {
          if (existing?.kind === 'absent') continue;
          const lightRemovals = scratch
            .getLightsOnFace(face)
            .map((l) => createLight3DRemove(l.position));
          candidate =
            existing?.kind === 'solid'
              ? [
                  ...lightRemovals,
                  createFace3DRemove(face),
                  createFace3DAdd({ position: face, colour: 0, kind: 'absent' }),
                ]
              : [
                  ...lightRemovals,
                  createFace3DAdd({ position: face, colour: 0, kind: 'absent' }),
                ];
        } else {
          if (!existing) continue;
          const lightRemovals = scratch
            .getLightsOnFace(face)
            .map((l) => createLight3DRemove(l.position));
          candidate = [...lightRemovals, createFace3DRemove(face)];
        }
      } else if (isDefaultY0 && colour === NEUTRAL_GREY_COLOUR_INDEX) {
        if (existing === undefined) continue;
        candidate = [createFace3DRemove(face)];
      } else {
        if (existing?.kind === 'solid' && existing.colour === colour) continue;
        candidate = existing
          ? [
              createFace3DRemove(face),
              createFace3DAdd({ position: face, colour, kind: 'solid' }),
            ]
          : [createFace3DAdd({ position: face, colour, kind: 'solid' })];
      }

      if (trackChanges3D(this._map.record, scratch, candidate, this._uid)) {
        out.push(...candidate);
      }
    }

    return out;
  }

  buildTokenSaveChanges(
    anchor: TokenAnchor3D,
    props: ITokenProperties,
    existing?: IToken3D
  ): Change3D[] {
    if (!this.seeEverything) {
      return [];
    }
    const targetExisting =
      existing ?? (props.id.length > 0 ? this._tracker.tokens.ofId(props.id) : undefined);
    const nextSize = parseTokenSize3D(props.size);
    const nextId = props.id.length > 0 ? props.id : (targetExisting?.id ?? uuidv7());

    const baseWorld = tokenAnchor3DToWorldBase(
      this._gridType,
      anchor,
      anchor.kind === 'cell' ? 1 : 2
    );
    const nextAnchor = isValidTokenAnchorForSize3D(this._gridType, nextSize, anchor)
      ? anchor
      : snapWorldPointToTokenAnchor(this._gridType, baseWorld, anchor.y, nextSize);

    const nextToken: IToken3D = {
      id: nextId,
      anchor: nextAnchor,
      colour: props.colour,
      players: [...props.players],
      size: nextSize,
      text: props.text,
      note: props.note,
      noteVisibleToPlayers: props.noteVisibleToPlayers,
      characterId: props.characterId,
      sprites: props.sprites.map((s) => ({ ...s })),
      modelId: targetExisting?.modelId ?? '',
      flags: targetExisting ? [...targetExisting.flags] : [],
    };

    // Emit tokenRemove BEFORE tokenAdd when replacing/resizing an existing token.
    const candidate: Change3D[] = targetExisting
      ? [
          createToken3DRemove(targetExisting.anchor, targetExisting.id),
          createToken3DAdd(nextToken),
        ]
      : [createToken3DAdd(nextToken)];

    const scratch = this._cloneTracker();
    if (!trackChanges3D(this._map.record, scratch, candidate, this._uid)) {
      return [];
    }
    return candidate;
  }

  buildTokenMoveChanges(
    moves: readonly { token: IToken3D; newAnchor: TokenAnchor3D }[]
  ): { changes: Change3D[]; rejectedReason?: string } {
    if (moves.length === 0) {
      return { changes: [] };
    }

    const activeMoves = moves.filter(
      (m) => !tokenAnchors3DEqual(m.token.anchor, m.newAnchor)
    );
    if (activeMoves.length === 0) {
      return { changes: [] };
    }

    for (const m of activeMoves) {
      if (!this.seeEverything && !m.token.players.includes(this._uid)) {
        return {
          changes: [],
          rejectedReason: 'You do not have permission to move this token.',
        };
      }
      if (!isValidTokenAnchorForSize3D(this._gridType, m.token.size, m.newAnchor)) {
        return {
          changes: [],
          rejectedReason: 'Invalid destination anchor for token size.',
        };
      }
    }

    if (!this.seeEverything) {
      const eyes = this.getActiveViewerEyes();
      if (eyes.length === 0) {
        return {
          changes: [],
          rejectedReason: 'No visible line-of-sight source.',
        };
      }
      const occupancy = this.getOccupancyGrid();
      if (occupancy === null) {
        return {
          changes: [],
          rejectedReason: 'Line-of-sight occupancy grid is not ready.',
        };
      }
      for (const m of activeMoves) {
        if (!this._isAnchorVisibleToViewers(occupancy, eyes, m.newAnchor, m.token.size)) {
          return {
            changes: [],
            rejectedReason: 'Destination is outside line of sight.',
          };
        }
      }
    }

    const changes: Change3D[] = activeMoves.map((m) =>
      createToken3DMove(m.token.anchor, m.newAnchor, m.token.id)
    );
    const scratch = this._cloneTracker();
    if (!trackChanges3D(this._map.record, scratch, changes, this._uid)) {
      return {
        changes: [],
        rejectedReason: 'Blocked by wall, token, or missing floor support.',
      };
    }

    return { changes };
  }

  buildNoteChanges(
    position: GridCoord3D,
    id: string,
    colour: number,
    text: string,
    visibleToPlayers: boolean
  ): Change3D[] {
    if (!this.seeEverything) {
      return [];
    }
    const pos: GridCoord3D = {
      x: normalizeZero(Math.trunc(position.x)),
      y: normalizeZero(Math.trunc(position.y)),
      z: normalizeZero(Math.trunc(position.z)),
    };
    const out: Change3D[] = [];
    if (this._tracker.notes.get(pos) !== undefined) {
      out.push(createNote3DRemove(pos));
    }
    if (id.length > 0 && colour >= 0 && text.length > 0) {
      out.push(
        createNote3DAdd({
          id,
          position: pos,
          colour,
          text,
          visibleToPlayers,
        })
      );
    }
    return out;
  }

  jogSelection(dx: number, dz: number): Change3D[] | undefined {
    const selected = this.getSelectedTokens();
    if (selected.length === 0) {
      return undefined;
    }
    const stepX = Math.trunc(dx);
    const stepZ = Math.trunc(dz);
    const moves = selected.map((token) => ({
      token,
      newAnchor: {
        ...token.anchor,
        x: normalizeZero(token.anchor.x + stepX),
        z: normalizeZero(token.anchor.z + stepZ),
      },
    }));
    const res = this.buildTokenMoveChanges(moves);
    return res.changes.length > 0 ? res.changes : undefined;
  }

  getActiveViewerEyes(): WorldPoint3D[] {
    return this._selectActiveViewerTokens().map((t) =>
      getToken3DEyeWorldPosition(this._gridType, t.anchor, t.size)
    );
  }

  canPlayerMoveTokenTo(token: IToken3D, newAnchor: TokenAnchor3D): boolean {
    if (!this.seeEverything && !token.players.includes(this._uid)) {
      return false;
    }
    if (!isValidTokenAnchorForSize3D(this._gridType, token.size, newAnchor)) {
      return false;
    }

    const scratch = this._cloneTracker();
    const moveOk = trackChanges3D(
      this._map.record,
      scratch,
      [createToken3DMove(token.anchor, newAnchor, token.id)],
      this._uid
    );
    if (!moveOk) {
      return false;
    }

    if (this.seeEverything) {
      return true;
    }

    const eyes = this.getActiveViewerEyes();
    const occupancy = this.getOccupancyGrid();
    if (eyes.length === 0 || occupancy === null) {
      return false;
    }

    return this._isAnchorVisibleToViewers(occupancy, eyes, newAnchor, token.size);
  }

  dispose(): void {
    if (this._isDisposed) {
      return;
    }
    this._isDisposed = true;
    for (const sub of this._spriteSubs) {
      sub.unsubscribe();
    }
    this._spriteSubs.clear();
    this._stateSubj.complete();
    this._drawing = null;
    this._overlaysCallback = null;
  }

  private _isAnchorVisibleToViewers(
    occupancy: OccupancyGrid3D,
    eyes: readonly WorldPoint3D[],
    anchor: TokenAnchor3D,
    size: TokenSize3D
  ): boolean {
    const baseCells = getTokenFootprintCellsAtY3D(
      this._gridType,
      anchor,
      size,
      anchor.y
    );
    return baseCells.some((cell) =>
      isFloorSurfaceVisibleToAnyViewer(
        occupancy,
        eyes,
        cell,
        ENABLE_UPPER_LEDGE_FLOOR_VISIBILITY
      )
    );
  }

  private _cloneTracker(): SimpleChangeTracker3D {
    return new SimpleChangeTracker3D(
      this._gridType,
      this._options3d,
      undefined,
      this._tracker.faces.clone(),
      this._tracker.tokens.clone(),
      this._tracker.notes.clone(),
      this._tracker.lights.clone()
    );
  }

  private _getAllTokens(): IToken3D[] {
    return Array.from(this._tracker.tokens);
  }

  private _getSelectableTokenIds(): Set<string> {
    const selectable = new Set<string>();
    const all = this.seeEverything;
    for (const tok of this._tracker.tokens) {
      if (all || tok.players.includes(this._uid)) {
        selectable.add(tok.id);
      }
    }
    return selectable;
  }

  private _pruneSelection(): void {
    const selectable = this._getSelectableTokenIds();
    this._selectedTokenIds = this._selectedTokenIds.filter((id) => selectable.has(id));
  }

  private _computeLosSelection(): LosSelectionResult {
    return chooseLoSSources3D({
      uid: this._uid,
      seeEverything: this.seeEverything,
      enableGroupVision: this._map.record.enableGroupVision === true,
      visionMode: this._visionMode,
      groupVisionColours: this._groupVisionColours,
      myCharacterIds: this._myCharacterIds,
      allTokens: this._getAllTokens(),
      selectedTokenIds: new Set(this._selectedTokenIds),
      dragInProgress: this._dragInProgress,
    });
  }

  private _selectActiveViewerTokens(): IToken3D[] {
    const los = this._computeLosSelection();
    if (los.sourceTokens.length === 0) {
      return [];
    }

    const selectedSet = new Set(this._selectedTokenIds);
    const camTarget = this.getCameraTarget();

    const deduped = new Map<string, IToken3D>();
    for (const t of los.sourceTokens) {
      if (!deduped.has(t.id)) deduped.set(t.id, t);
    }

    const distSqToTarget = (tok: IToken3D): number => {
      const eye = getToken3DEyeWorldPosition(this._gridType, tok.anchor, tok.size);
      const dx = eye.x - camTarget.x;
      const dy = eye.y - camTarget.y;
      const dz = eye.z - camTarget.z;
      return dx * dx + dy * dy + dz * dz;
    };

    const byProximity = (a: IToken3D, b: IToken3D): number => {
      const diff = distSqToTarget(a) - distSqToTarget(b);
      if (Math.abs(diff) > 1e-9) return diff;
      return a.id.localeCompare(b.id);
    };

    const selected: IToken3D[] = [];
    const others: IToken3D[] = [];
    for (const t of deduped.values()) {
      if (selectedSet.has(t.id)) {
        selected.push(t);
      } else {
        others.push(t);
      }
    }

    selected.sort(byProximity);
    others.sort(byProximity);
    return [...selected, ...others].slice(0, MAX_VIEWERS);
  }

  private _resolveTokenSprites(token: IToken3D): readonly ISprite[] {
    const char = token.characterId !== '' ? this._characterById.get(token.characterId) : undefined;
    return char && char.sprites.length > 0 ? char.sprites : token.sprites;
  }

  private _resolveTokenSprite(token: IToken3D): ISprite | undefined {
    const sprites = this._resolveTokenSprites(token);
    return sprites.length > 0 ? sprites[0] : undefined;
  }

  private _resolveSpritesForCurrentTokens(): void {
    const manager = this._spriteManager;
    const resolveUrl = this._resolveImageUrl;
    if (!manager || !resolveUrl || this._isDisposed) {
      return;
    }

    for (const token of this._tracker.tokens) {
      const resolvedSprites = this._resolveTokenSprites(token);
      const sprite = resolvedSprites.length > 0 ? resolvedSprites[0] : undefined;
      if (!sprite || sprite.source.length === 0) continue;
      if (this._spriteUrlCache.has(sprite.source) || this._spriteUrlInFlight.has(sprite.source)) {
        continue;
      }
      this._spriteUrlInFlight.add(sprite.source);
      const sourceKey = sprite.source;
      let emitted = false;
      const sub = manager
        .lookupToken(toTokenPropertiesFrom3D(token, resolvedSprites))
        .pipe(take(1))
        .subscribe({
          next: (entry) => {
            emitted = true;
            if (!entry || this._isDisposed) {
              this._spriteUrlInFlight.delete(sourceKey);
              return;
            }
            resolveUrl(entry.path)
              .then((url) => {
                this._spriteUrlInFlight.delete(sourceKey);
                if (this._isDisposed) return;
                this._spriteUrlCache.set(sourceKey, url);
                this._pushDrawingSnapshot();
              })
              .catch((err: unknown) => {
                this._spriteUrlInFlight.delete(sourceKey);
                console.warn(`Failed to resolve 3D token sprite URL for ${entry.path}:`, err);
              });
          },
          error: (err: unknown) => {
            this._spriteUrlInFlight.delete(sourceKey);
            console.warn(`Failed to lookup 3D token sprite ${sourceKey}:`, err);
          },
          complete: () => {
            if (!emitted) {
              this._spriteUrlInFlight.delete(sourceKey);
            }
          },
        });
      sub.add(() => {
        this._spriteSubs.delete(sub);
      });
      this._spriteSubs.add(sub);
    }
  }

  private _buildStateSnapshot(): Map3DStateSnapshot {
    const allTokens = this._getAllTokens();
    const selectableTokenIds = this._getSelectableTokenIds();
    const los = this._computeLosSelection();
    return {
      objectCount: this._tracker.objectCount,
      activeY: this._activeY,
      cameraMode: this._cameraMode,
      zoom: this._drawing?.cameraController.zoom ?? DEFAULT_CAMERA_ZOOM,
      seeEverything: this.seeEverything,
      visionMode: this._visionMode,
      groupVisionColours: new Set(this._groupVisionColours),
      selectedTokenIds: [...this._selectedTokenIds],
      tokens: allTokens,
      selectableTokenIds,
      hasAnyVisibleSource: los.hasAnyVisibleSource,
    };
  }

  private _activeViewerKey(viewers: readonly IToken3D[]): string {
    return viewers.map((t) => t.id).join('\0');
  }

  private _syncViewersIfChanged(): void {
    if (!this._drawing || this._isDisposed) {
      return;
    }
    const nextKey = this._activeViewerKey(this._selectActiveViewerTokens());
    if (nextKey !== this._lastPushedViewerKey) {
      this._pushDrawingSnapshot();
    }
  }

  private _pushDrawingSnapshot(): void {
    const drawing = this._drawing;
    if (!drawing || this._isDisposed) {
      return;
    }

    const los = this._computeLosSelection();
    const activeViewers = this._selectActiveViewerTokens();
    this._lastPushedViewerKey = this._activeViewerKey(activeViewers);
    const viewerSet = new Set(activeViewers.map((t) => t.id));
    const selectable = this._getSelectableTokenIds();
    const strictLos = los.losMode === 'los';

    const viewers: Drawing3DViewerInput[] = activeViewers.map((t) => ({
      anchor: t.anchor,
      size: t.size,
    }));

    const tokens: Drawing3DTokenInput[] = this._getAllTokens().map((tok) => {
      const char =
        tok.characterId !== '' ? this._characterById.get(tok.characterId) : undefined;
      const sprite = this._resolveTokenSprite(tok);
      const spriteUrl = sprite ? this._spriteUrlCache.get(sprite.source) : undefined;
      const text = char && char.text.length > 0 ? char.text : tok.text;
      const name = char && char.name.length > 0 ? char.name : tok.text;
      const showNote = !strictLos || tok.noteVisibleToPlayers;

      return {
        id: tok.id,
        anchor: tok.anchor,
        size: tok.size,
        colour: tok.colour,
        text,
        name,
        note: showNote ? tok.note : '',
        noteVisibleToPlayers: tok.noteVisibleToPlayers,
        spriteUrl,
        selectable: selectable.has(tok.id),
        owned: !this.seeEverything && tok.players.includes(this._uid),
        isViewer: viewerSet.has(tok.id),
        modelId: tok.modelId || undefined,
      };
    });

    const notes: Drawing3DNoteInput[] = [];
    for (const note of this._tracker.notes) {
      if (strictLos && !note.visibleToPlayers) continue;
      notes.push({
        id: note.id,
        position: note.position,
        text: note.text,
        colour: note.colour,
        visibleToPlayers: note.visibleToPlayers,
      });
    }

    const snapshot: Drawing3DSnapshot = {
      gridType: this._gridType,
      options3d: this._options3d,
      faces: Array.from(this._tracker.faces),
      lights: Array.from(this._tracker.lights),
      showLightXray:
        this._showLightXray &&
        this.seeEverything &&
        this._visionMode !== 'groupVision',
      tokens,
      notes,
      activeY: this._activeY,
      viewers,
      losMode: los.losMode,
      showActiveYGrid: this.seeEverything,
      selectedTokenIds: [...this._selectedTokenIds],
      hoverPreview: this._hoverPreview,
      dragPreview: this._dragPreview,
      marqueeRect: this._marqueeRect,
    };

    drawing.syncScene(snapshot);
  }

  private _emitState(): void {
    if (this._isDisposed) {
      return;
    }
    this._snapshot = this._buildStateSnapshot();
    this._stateSubj.next(this._snapshot);
  }

  private _emitStateAndSync(): void {
    this._pushDrawingSnapshot();
    this._emitState();
  }
}
