import * as THREE from 'three';
import {
  DEFAULT_LIGHT_RADIUS_3D,
  type GridCoord3D,
  type GridFace3D,
  type IAnnotation3D,
  type ILight3D,
  type IToken3D,
  type ITokenProperties,
  type LightAnchor3D,
  type TokenAnchor3D,
  type TokenSize3D,
  coord3DString,
  createToken3DRemove,
  face3DString,
  tokenAnchors3DEqual,
} from '@wallandshadow/shared';

import type {
  Drawing3DMarqueeRect,
  Drawing3DPreviewFloor,
  Drawing3DPreviewState,
  Drawing3DPreviewToken,
  Drawing3DPreviewWall,
} from './drawing3d';
import { worldToCellCoord } from './grid3d';
import { type EditMode3D, Map3DStateMachine } from './map3dStateMachine';
import {
  enumerateFloorBrushCells,
  enumerateFloorRectCells,
  enumerateWallBrushFaces,
  pickActivePlanePoint,
  pickDirectFloorDestination,
  pickLightAtScreenPoint,
  pickLightPlacementAnchor,
  pickTokenAtScreenPoint,
  pickTokenHitAtScreenPoint,
  pickTokensInScreenRect,
  snapWallDragFaces,
  snapWorldPointToWallFace,
  type TokenPickHit3D,
} from './picking3d';

export interface Map3DUiState {
  editMode: EditMode3D;
  activeY: number;
  selectedColour: number;
  wallHeight: number;
  floorBrushSize: number;

  showContextMenu: boolean;
  contextMenuX: number;
  contextMenuY: number;
  contextMenuTokens: IToken3D[];
  contextMenuCell: GridCoord3D | undefined;
  contextMenuNote: IAnnotation3D | undefined;
  contextMenuLight: ILight3D | undefined;
  contextMenuLightAnchor: LightAnchor3D | undefined;

  showSettingsModal: boolean;
  showTokenEditor: boolean;
  showCharacterTokenEditor: boolean;
  showNoteEditor: boolean;
  showLightEditor: boolean;
  showTokenDeletion: boolean;

  tokenToEdit: IToken3D | undefined;
  tokenToEditAnchor: TokenAnchor3D | undefined;
  noteToEdit: IAnnotation3D | undefined;
  noteToEditCell: GridCoord3D | undefined;
  lightToEdit: ILight3D | undefined;
  lightToAddAnchor: LightAnchor3D | undefined;
  tokensToDelete: IToken3D[];

  isDraggingView: boolean;
}

export interface PointerEventLike {
  readonly clientX: number;
  readonly clientY: number;
  readonly button: number;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey?: boolean;
  preventDefault?: () => void;
  stopPropagation?: () => void;
}

export interface WheelEventLike {
  readonly deltaY: number;
  preventDefault?: () => void;
}

export interface KeyEventLike {
  readonly key: string;
  readonly repeat?: boolean;
  readonly shiftKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly altKey?: boolean;
  preventDefault?: () => void;
}

export interface Map3DUiOptions {
  readonly stateMachine: Map3DStateMachine;
  readonly setState: (state: Map3DUiState) => void;
  readonly onError?: (message: string, err?: unknown) => void;
}

type DragKind =
  | 'none'
  | 'pan'
  | 'rotate'
  | 'marquee'
  | 'tokenMove'
  | 'wall'
  | 'floor'
  | 'placeToken'
  | 'placeNote';

export const MIN_WALL_HEIGHT = 1;
export const MAX_WALL_HEIGHT = 6;
export const MIN_FLOOR_BRUSH_SIZE = 1;
export const MAX_FLOOR_BRUSH_SIZE = 5;

const ROTATE_YAW_DEG_PER_PX = 0.35;
const ROTATE_PITCH_DEG_PER_PX = 0.25;
const ARROW_PAN_PX = 48;
const WHEEL_ZOOM_SENSITIVITY = 0.001;
const TOKEN_DRAG_THRESHOLD_PX = 5;

function allowsEraserColour(mode: EditMode3D): boolean {
  return mode === 'wall' || mode === 'floor' || mode === 'light';
}

export function createDefaultMap3DUiState(activeY = 0): Map3DUiState {
  return {
    editMode: 'select',
    activeY,
    selectedColour: 0,
    wallHeight: 1,
    floorBrushSize: 1,

    showContextMenu: false,
    contextMenuX: 0,
    contextMenuY: 0,
    contextMenuTokens: [],
    contextMenuCell: undefined,
    contextMenuNote: undefined,
    contextMenuLight: undefined,
    contextMenuLightAnchor: undefined,

    showSettingsModal: false,
    showTokenEditor: false,
    showCharacterTokenEditor: false,
    showNoteEditor: false,
    showLightEditor: false,
    showTokenDeletion: false,

    tokenToEdit: undefined,
    tokenToEditAnchor: undefined,
    noteToEdit: undefined,
    noteToEditCell: undefined,
    lightToEdit: undefined,
    lightToAddAnchor: undefined,
    tokensToDelete: [],

    isDraggingView: false,
  };
}

const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'reset',
  'submit',
]);

export function isEditable3DEventTarget(target: unknown): boolean {
  if (target === null || typeof target !== 'object') {
    return false;
  }
  if ('isContentEditable' in target && target.isContentEditable === true) {
    return true;
  }
  if (!('tagName' in target) || typeof target.tagName !== 'string') {
    return false;
  }
  const tag = target.tagName.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  if (tag === 'INPUT') {
    const rawType =
      'getAttribute' in target && typeof target.getAttribute === 'function'
        ? target.getAttribute('type')
        : null;
    const inputType = typeof rawType === 'string' ? rawType.toLowerCase() : 'text';
    return !NON_TEXT_INPUT_TYPES.has(inputType);
  }
  return false;
}

export function isAny3DEditorOpen(state: Map3DUiState): boolean {
  return (
    state.showSettingsModal ||
    state.showTokenEditor ||
    state.showCharacterTokenEditor ||
    state.showNoteEditor ||
    state.showLightEditor ||
    state.showTokenDeletion
  );
}

/**
 * Imperative UI controller for 3D maps mirroring 2D's `MapUi` rationale:
 * keeps pointer/keyboard state transitions and change-submission side effects
 * outside React reducers so actions are dispatched exactly once.
 */
export class Map3DUi {
  private readonly _sm: Map3DStateMachine;
  private readonly _setState: (state: Map3DUiState) => void;
  private readonly _onError: ((message: string, err?: unknown) => void) | undefined;

  private readonly _scratchRaycaster = new THREE.Raycaster();
  private readonly _scratchNdc = new THREE.Vector2();

  private _state: Map3DUiState;
  private _lastPaintColour = 0;
  private _dragKind: DragKind = 'none';
  private _lastClientX = 0;
  private _lastClientY = 0;
  private _pointerOnCanvas = false;
  private _lastHoverClientX = 0;
  private _lastHoverClientY = 0;
  private _shiftHeld = false;

  private _marqueeStartX = 0;
  private _marqueeStartY = 0;

  private _dragTokenId: string | null = null;
  private _dragTokenAnchor: TokenAnchor3D | null = null;
  private _dragTokenSize: TokenSize3D = 1;
  private _dragStartClientX = 0;
  private _dragStartClientY = 0;
  private _tokenDragActivated = false;
  private _lastTokenPreviewDest: TokenAnchor3D | null = null;

  private _wallDragFaces: GridFace3D[] = [];
  private _wallDragFaceKeys = new Set<string>();
  private _lastWallDragFace: GridFace3D | null = null;

  private _floorDragRect = false;
  private _floorDragStartCell: GridCoord3D | null = null;
  private _floorDragCells: GridCoord3D[] = [];
  private _floorDragCellKeys = new Set<string>();

  constructor(options: Map3DUiOptions) {
    this._sm = options.stateMachine;
    this._setState = options.setState;
    this._onError = options.onError;
    this._state = createDefaultMap3DUiState(this._sm.activeY);
  }

  getState(): Map3DUiState {
    return this._state;
  }

  mouseDown(e: PointerEventLike): void {
    if (isAny3DEditorOpen(this._state)) {
      if (this._state.showContextMenu) {
        this._changeState({ ...this._state, showContextMenu: false });
      }
      return;
    }

    // RMB exclusively opens the context menu and never starts pan/rotate/drag.
    if (e.button === 2) {
      return;
    }

    this._lastClientX = e.clientX;
    this._lastClientY = e.clientY;
    this._pointerOnCanvas = true;
    this._lastHoverClientX = e.clientX;
    this._lastHoverClientY = e.clientY;
    this._shiftHeld = e.shiftKey;

    // Middle-mouse drag OR Ctrl+LMB drag rotates view.
    if (e.button === 1 || (e.button === 0 && e.ctrlKey)) {
      e.preventDefault?.();
      this._dragKind = 'rotate';
      this._changeState({
        ...this._state,
        showContextMenu: false,
        isDraggingView: true,
      });
      return;
    }

    if (e.button !== 0) {
      return;
    }

    const baseState: Map3DUiState = { ...this._state, showContextMenu: false };
    const picked = this._buildRay(e.clientX, e.clientY);

    switch (this._state.editMode) {
      case 'select': {
        if (e.shiftKey && picked) {
          this._dragKind = 'marquee';
          this._marqueeStartX = picked.screenX;
          this._marqueeStartY = picked.screenY;
          this._sm.clearSelection();
          this._sm.setPreviewState(null, null, {
            x: picked.screenX,
            y: picked.screenY,
            width: 0,
            height: 0,
          });
          this._changeState({ ...baseState, isDraggingView: false });
          return;
        }

        if (picked) {
          const hit = this._pickTokenHit(picked);
          if (hit) {
            if (!hit.selectable) {
              // Unselectable token: show brief red error highlight and do NOT pan camera.
              this._sm.flashTokenError(hit.token.id);
              this._changeState({ ...baseState, isDraggingView: false });
              return;
            }
            if (!this._sm.selectedTokenIds.includes(hit.token.id)) {
              this._sm.selectTokens([hit.token.id]);
            }
            this._dragKind = 'tokenMove';
            this._dragTokenId = hit.token.id;
            this._dragTokenAnchor = hit.token.anchor;
            this._dragTokenSize = hit.token.size;
            this._dragStartClientX = e.clientX;
            this._dragStartClientY = e.clientY;
            this._tokenDragActivated = false;
            this._lastTokenPreviewDest = null;
            this._changeState({ ...baseState, isDraggingView: false });
            return;
          }
          if (this._sm.seeEverything) {
            const light = this._pickLight(picked, false);
            if (light) {
              this.openLightEditor(light);
              return;
            }
          }
        }

        // LMB on empty space pans the camera.
        this._dragKind = 'pan';
        this._sm.clearSelection();
        this._changeState({ ...baseState, isDraggingView: true });
        return;
      }

      case 'wall': {
        if (!this._sm.seeEverything || !picked) {
          this._changeState(baseState);
          return;
        }
        const planeHit = pickActivePlanePoint(picked.ray, this._sm.activeY);
        if (!planeHit) {
          this._changeState(baseState);
          return;
        }
        this._dragKind = 'wall';
        this._wallDragFaces = [];
        this._wallDragFaceKeys.clear();
        const face = snapWorldPointToWallFace(this._sm.gridType, planeHit, this._sm.activeY);
        this._lastWallDragFace = face;
        this._accumulateWallBrush(face);
        this._sm.setPreviewState(null, this._buildWallPreview(this._wallDragFaces), null);
        this._changeState(baseState);
        return;
      }

      case 'floor': {
        if (!this._sm.seeEverything || !picked) {
          this._changeState(baseState);
          return;
        }
        const planeHit = pickActivePlanePoint(picked.ray, this._sm.activeY);
        if (!planeHit) {
          this._changeState(baseState);
          return;
        }
        const cell = worldToCellCoord(this._sm.gridType, planeHit.x, this._sm.activeY, planeHit.z);
        this._dragKind = 'floor';
        this._floorDragRect = e.shiftKey;
        this._floorDragStartCell = cell;
        this._floorDragCells = [];
        this._floorDragCellKeys.clear();
        if (e.shiftKey) {
          this._floorDragCells = [cell];
        } else {
          this._accumulateFloorBrush(cell);
        }
        this._sm.setPreviewState(null, this._buildFloorPreview(this._floorDragCells), null);
        this._changeState(baseState);
        return;
      }

      case 'token':
      case 'characterToken':
        if (this._sm.seeEverything) {
          this._dragKind = 'placeToken';
        }
        this._changeState(baseState);
        return;

      case 'notes':
        if (this._sm.seeEverything) {
          this._dragKind = 'placeNote';
        }
        this._changeState(baseState);
        return;

      case 'light': {
        if (!this._sm.seeEverything || !picked) {
          this._changeState(baseState);
          return;
        }
        const isEraser = this._state.selectedColour < 0;
        const existingLight = this._pickLight(picked, this._allowOccludedLightPick());
        if (existingLight && (isEraser || !e.shiftKey)) {
          if (isEraser) {
            this._sm.removeLight(existingLight.position);
            this._changeState(baseState);
            this._refreshHoverPreviewAtLastPointer();
            return;
          }
          this.openLightEditor(existingLight);
          return;
        }
        if (!isEraser) {
          const placement = this._pickLightPlacement(picked.ray, e.shiftKey);
          if (placement) {
            const occupied = this._sm.getLight(placement.anchor);
            if (occupied) {
              this.openLightEditor(occupied);
              return;
            }
            this._sm.placeLight(
              placement.anchor,
              this._state.selectedColour,
              DEFAULT_LIGHT_RADIUS_3D
            );
          }
        }
        this._changeState(baseState);
        return;
      }

      default: {
        const exhaustive: never = this._state.editMode;
        return exhaustive;
      }
    }
  }

  mouseMove(e: PointerEventLike): void {
    if (isAny3DEditorOpen(this._state)) {
      return;
    }

    const dx = e.clientX - this._lastClientX;
    const dy = e.clientY - this._lastClientY;
    this._lastClientX = e.clientX;
    this._lastClientY = e.clientY;
    this._pointerOnCanvas = true;
    this._lastHoverClientX = e.clientX;
    this._lastHoverClientY = e.clientY;
    this._shiftHeld = e.shiftKey;

    if (this._dragKind === 'pan') {
      this._sm.panCamera(dx, dy);
      return;
    }

    if (this._dragKind === 'rotate') {
      this._sm.orbitCamera(
        -dx * ROTATE_YAW_DEG_PER_PX,
        dy * ROTATE_PITCH_DEG_PER_PX
      );
      return;
    }

    const picked = this._buildRay(e.clientX, e.clientY);
    if (!picked) {
      return;
    }

    if (this._dragKind === 'marquee') {
      const rect: Drawing3DMarqueeRect = {
        x: this._marqueeStartX,
        y: this._marqueeStartY,
        width: picked.screenX - this._marqueeStartX,
        height: picked.screenY - this._marqueeStartY,
      };
      const ids = pickTokensInScreenRect(this._sm.projectedTokens, rect);
      this._sm.selectTokens(ids);
      this._sm.setPreviewState(null, null, rect);
      return;
    }

    if (this._dragKind === 'tokenMove') {
      if (!this._tokenDragActivated) {
        const moveDist = Math.hypot(
          e.clientX - this._dragStartClientX,
          e.clientY - this._dragStartClientY
        );
        if (moveDist < TOKEN_DRAG_THRESHOLD_PX) {
          return;
        }
        this._tokenDragActivated = true;
        this._sm.setDragInProgress(true);
      }

      const dest = this._pickDirectFloor(picked.ray, this._dragTokenSize);
      this._lastTokenPreviewDest = dest;
      if (!dest || !this._dragTokenAnchor) {
        this._sm.setPreviewState(null, null, null);
        return;
      }
      const moves = this._buildMovesForDestination(dest);
      const res = this._sm.buildTokenMoveChanges(moves);
      const isNoOp = moves.every((m) =>
        tokenAnchors3DEqual(m.token.anchor, m.newAnchor)
      );
      const valid = isNoOp || res.changes.length > 0;
      const tokens: Drawing3DPreviewToken[] = moves.map((m) => ({
        anchor: m.newAnchor,
        size: m.token.size,
        colour: m.token.colour,
        valid,
      }));
      this._sm.setPreviewState(null, { tokens }, null);
      return;
    }

    if (this._dragKind === 'wall') {
      const planeHit = pickActivePlanePoint(picked.ray, this._sm.activeY);
      if (!planeHit) return;
      if (this._lastWallDragFace) {
        const nextFaces = snapWallDragFaces(
          this._sm.gridType,
          planeHit,
          this._sm.activeY,
          this._lastWallDragFace
        );
        for (const face of nextFaces) {
          this._accumulateWallBrush(face);
          this._lastWallDragFace = face;
        }
      } else {
        const face = snapWorldPointToWallFace(this._sm.gridType, planeHit, this._sm.activeY);
        this._lastWallDragFace = face;
        this._accumulateWallBrush(face);
      }
      this._sm.setPreviewState(null, this._buildWallPreview(this._wallDragFaces), null);
      return;
    }

    if (this._dragKind === 'floor') {
      const planeHit = pickActivePlanePoint(picked.ray, this._sm.activeY);
      if (!planeHit) return;
      const cell = worldToCellCoord(this._sm.gridType, planeHit.x, this._sm.activeY, planeHit.z);
      if (this._floorDragRect && this._floorDragStartCell) {
        this._floorDragCells = enumerateFloorRectCells(
          this._sm.gridType,
          this._floorDragStartCell,
          cell
        );
      } else {
        this._accumulateFloorBrush(cell);
      }
      this._sm.setPreviewState(null, this._buildFloorPreview(this._floorDragCells), null);
      return;
    }

    // Hover previews when idle in editing modes.
    if (this._dragKind === 'none' && this._sm.seeEverything) {
      this._updateHoverPreview(picked, e.shiftKey);
    }
  }

  mouseUp(e: PointerEventLike): void {
    this._shiftHeld = e.shiftKey;
    const prevDrag = this._dragKind;
    this._dragKind = 'none';

    if (prevDrag === 'pan' || prevDrag === 'rotate') {
      this._lastHoverClientX = e.clientX;
      this._lastHoverClientY = e.clientY;
      this._changeState({ ...this._state, isDraggingView: false });
      this._refreshHoverPreviewAtLastPointer();
      return;
    }

    if (prevDrag === 'marquee') {
      this._sm.setPreviewState(null, null, null);
      this._changeState({ ...this._state, isDraggingView: false });
      return;
    }

    if (prevDrag === 'tokenMove') {
      const wasDragActivated = this._tokenDragActivated;
      const movedPastThreshold =
        wasDragActivated ||
        Math.hypot(
          e.clientX - this._dragStartClientX,
          e.clientY - this._dragStartClientY
        ) >= TOKEN_DRAG_THRESHOLD_PX;
      const primaryTokenId = this._dragTokenId;
      let moveResult: { changes: ReturnType<Map3DStateMachine['buildTokenMoveChanges']>['changes']; rejectedReason?: string } | null = null;
      let primaryMove: { token: IToken3D; newAnchor: TokenAnchor3D } | undefined;

      if (movedPastThreshold) {
        const picked = this._buildRay(e.clientX, e.clientY);
        const dest = picked
          ? this._pickDirectFloor(picked.ray, this._dragTokenSize)
          : this._lastTokenPreviewDest;
        const moves = dest ? this._buildMovesForDestination(dest) : [];
        // Validate while dragInProgress is still true so group-vision ally-lit drops match preview.
        moveResult = moves.length > 0 ? this._sm.buildTokenMoveChanges(moves) : null;
        primaryMove =
          moves.find((m) => m.token.id === primaryTokenId) ?? moves[0];
      }

      this._dragTokenId = null;
      this._dragTokenAnchor = null;
      this._tokenDragActivated = false;
      this._lastTokenPreviewDest = null;
      if (wasDragActivated) {
        this._sm.setDragInProgress(false);
        this._sm.setPreviewState(null, null, null);
      }

      if (moveResult !== null) {
        if (moveResult.changes.length > 0) {
          void this._sm.submitChanges(moveResult.changes);
          // Always pan the view to center on the moved token and match its Y-plane so
          // moving a token down a hole or onto a ledge never loses it behind a floor.
          if (primaryMove) {
            this._sm.focusTokenAnchor(primaryMove.newAnchor, primaryMove.token.size);
          }
        } else if (moveResult.rejectedReason) {
          this._onError?.(moveResult.rejectedReason);
        }
      }
      this._changeState({
        ...this._state,
        activeY: this._sm.activeY,
        isDraggingView: false,
      });
      return;
    }

    if (prevDrag === 'wall') {
      const faces = [...this._wallDragFaces];
      this._wallDragFaces = [];
      this._wallDragFaceKeys.clear();
      this._lastWallDragFace = null;
      this._lastHoverClientX = e.clientX;
      this._lastHoverClientY = e.clientY;
      this._sm.setPreviewState(null, null, null);
      const chs = this._sm.buildWallChanges(faces, this._state.selectedColour);
      if (chs.length > 0) {
        void this._sm.submitChanges(chs);
      }
      this._changeState({ ...this._state, isDraggingView: false });
      this._refreshHoverPreviewAtLastPointer();
      return;
    }

    if (prevDrag === 'floor') {
      const cells = [...this._floorDragCells];
      this._floorDragCells = [];
      this._floorDragCellKeys.clear();
      this._floorDragStartCell = null;
      this._floorDragRect = false;
      this._lastHoverClientX = e.clientX;
      this._lastHoverClientY = e.clientY;
      this._sm.setPreviewState(null, null, null);
      const chs = this._sm.buildFloorChanges(cells, this._state.selectedColour);
      if (chs.length > 0) {
        void this._sm.submitChanges(chs);
      }
      this._changeState({ ...this._state, isDraggingView: false });
      this._refreshHoverPreviewAtLastPointer();
      return;
    }

    if (prevDrag === 'placeToken') {
      const picked = this._buildRay(e.clientX, e.clientY);
      if (!picked) return;
      const existing = this._pickToken(picked);
      const anchor = existing?.anchor ?? this._pickDirectFloor(picked.ray, 1);
      if (!anchor) return;
      const asCharacter =
        existing && existing.characterId.length > 0
          ? true
          : !existing && this._state.editMode === 'characterToken';
      this._changeState({
        ...this._state,
        showTokenEditor: !asCharacter,
        showCharacterTokenEditor: asCharacter,
        tokenToEdit: existing,
        tokenToEditAnchor: anchor,
      });
      return;
    }

    if (prevDrag === 'placeNote') {
      const picked = this._buildRay(e.clientX, e.clientY);
      if (!picked) return;
      const planeHit = pickActivePlanePoint(picked.ray, this._sm.activeY);
      if (!planeHit) return;
      const cell = worldToCellCoord(this._sm.gridType, planeHit.x, this._sm.activeY, planeHit.z);
      this._changeState({
        ...this._state,
        showNoteEditor: true,
        noteToEdit: this._sm.getNoteAtCell(cell),
        noteToEditCell: cell,
      });
    }
  }

  wheel(e: WheelEventLike): void {
    if (isAny3DEditorOpen(this._state)) {
      return;
    }
    e.preventDefault?.();
    const factor = Math.exp(e.deltaY * WHEEL_ZOOM_SENSITIVITY);
    this._sm.zoomCamera(factor);
    this._refreshHoverPreviewAtLastPointer();
  }

  mouseEnter(e: PointerEventLike): void {
    this._pointerOnCanvas = true;
    this._lastClientX = e.clientX;
    this._lastClientY = e.clientY;
    this._lastHoverClientX = e.clientX;
    this._lastHoverClientY = e.clientY;
    this._shiftHeld = e.shiftKey;
    this._refreshHoverPreviewAtLastPointer();
  }

  mouseLeave(): void {
    this._pointerOnCanvas = false;
    if (this._dragKind === 'none') {
      this._sm.setPreviewState(null, null, null);
    }
  }

  contextMenu(e: PointerEventLike): void {
    e.preventDefault?.();
    if (isAny3DEditorOpen(this._state)) {
      return;
    }
    this._cancelActiveDrag();

    const picked = this._buildRay(e.clientX, e.clientY);
    let cell: GridCoord3D | undefined;
    const tokenMap = new Map<string, IToken3D>();

    if (picked) {
      const hitTok = this._pickToken(picked);
      if (hitTok) {
        tokenMap.set(hitTok.id, hitTok);
      }
      const floorAnchor = this._pickDirectFloor(picked.ray, 1);
      if (floorAnchor) {
        cell = { x: floorAnchor.x, y: floorAnchor.y, z: floorAnchor.z };
      } else {
        const planeHit = pickActivePlanePoint(picked.ray, this._sm.activeY);
        if (planeHit) {
          cell = worldToCellCoord(this._sm.gridType, planeHit.x, this._sm.activeY, planeHit.z);
        }
      }
      if (cell) {
        for (const t of this._sm.getTokensAtCell(cell)) {
          tokenMap.set(t.id, t);
        }
      }
    }

    let contextMenuLight =
      picked && this._sm.seeEverything
        ? this._pickLight(
            picked,
            this._state.editMode === 'light' && this._allowOccludedLightPick()
          )
        : undefined;
    let contextMenuLightAnchor: LightAnchor3D | undefined;
    if (!contextMenuLight && picked && this._sm.seeEverything) {
      const placement = this._pickLightPlacement(picked.ray, e.shiftKey);
      if (placement) {
        const existingAtPlacement = this._sm.getLight(placement.anchor);
        if (existingAtPlacement) {
          contextMenuLight = existingAtPlacement;
        } else {
          contextMenuLightAnchor = placement.anchor;
        }
      }
    }

    this._changeState({
      ...this._state,
      isDraggingView: false,
      showContextMenu: true,
      contextMenuX: e.clientX,
      contextMenuY: e.clientY,
      contextMenuTokens: Array.from(tokenMap.values()),
      contextMenuCell: cell,
      contextMenuNote: cell ? this._sm.getNoteAtCell(cell) : undefined,
      contextMenuLight,
      contextMenuLightAnchor,
    });
  }

  keyDown(e: KeyEventLike): void {
    if (e.key === 'Escape') {
      this._cancelActiveDrag();
      this._sm.clearSelection();
      const safeColour = this._state.selectedColour < 0 ? this._lastPaintColour : this._state.selectedColour;
      this._changeState({
        ...this._state,
        editMode: 'select',
        selectedColour: safeColour,
        showContextMenu: false,
        isDraggingView: false,
      });
      return;
    }

    if (isAny3DEditorOpen(this._state)) {
      return;
    }

    if (e.key === 'Shift') {
      this._shiftHeld = true;
      if (this._dragKind === 'none' && this._state.editMode === 'light' && !e.repeat) {
        this._refreshHoverPreviewAtLastPointer();
      }
      return;
    }

    const hasModifier = Boolean(e.ctrlKey || e.metaKey || e.altKey);

    if (e.key === 'PageUp' || (!hasModifier && (e.key === 'e' || e.key === 'E'))) {
      if (this._dragKind !== 'none') return;
      e.preventDefault?.();
      this.stepActiveY(1);
      return;
    }

    if (e.key === 'PageDown' || (!hasModifier && (e.key === 'q' || e.key === 'Q'))) {
      if (this._dragKind !== 'none') return;
      e.preventDefault?.();
      this.stepActiveY(-1);
      return;
    }

    if (!hasModifier && this._dragKind === 'none') {
      const lower = e.key.toLowerCase();

      if (lower === 'v') {
        if (!e.repeat) {
          this._sm.setCameraMode(
            this._sm.cameraMode === 'top-down' ? 'diablo-persp' : 'top-down'
          );
          this._refreshHoverPreviewAtLastPointer();
        }
        return;
      }

      if (lower === 'l' && this._sm.seeEverything) {
        if (!e.repeat) {
          e.preventDefault?.();
          this.setEditMode('light');
        }
        return;
      }

      if (this._sm.seeEverything && allowsEraserColour(this._state.editMode)) {
        if (this._state.editMode === 'wall' || this._state.editMode === 'floor') {
          if (lower === 'x' || e.key === ']') {
            e.preventDefault?.();
            this.stepBrushSize(1);
            return;
          }
          if (lower === 'z' || e.key === '[') {
            e.preventDefault?.();
            this.stepBrushSize(-1);
            return;
          }
        }
        if (lower === 'd' || e.key === '`') {
          if (!e.repeat) {
            e.preventDefault?.();
            this.toggleEraser();
          }
          return;
        }
        if (e.key >= '1' && e.key <= '6') {
          const n = Number(e.key);
          if (this._state.editMode === 'wall') {
            e.preventDefault?.();
            this.setWallHeight(n);
            return;
          }
          if (this._state.editMode === 'floor' && n <= MAX_FLOOR_BRUSH_SIZE) {
            e.preventDefault?.();
            this.setFloorBrushSize(n);
            return;
          }
        }
      }
    }

    let dx = 0;
    let dz = 0;
    if (e.key === 'ArrowLeft') dx = -1;
    else if (e.key === 'ArrowRight') dx = 1;
    else if (e.key === 'ArrowUp') dz = -1;
    else if (e.key === 'ArrowDown') dz = 1;

    if (dx !== 0 || dz !== 0) {
      e.preventDefault?.();
      if (this._sm.selectedTokenIds.length > 0) {
        if (!e.repeat) {
          const chs = this._sm.jogSelection(dx, dz);
          if (chs && chs.length > 0) {
            void this._sm.submitChanges(chs);
          }
        }
      } else {
        this._sm.panCamera(-dx * ARROW_PAN_PX, -dz * ARROW_PAN_PX);
      }
    }
  }

  keyUp(e: KeyEventLike, canDoAnything: boolean): void {
    if (e.key === 'Shift') {
      this._shiftHeld = false;
      if (
        !isAny3DEditorOpen(this._state) &&
        this._dragKind === 'none' &&
        this._state.editMode === 'light'
      ) {
        this._refreshHoverPreviewAtLastPointer();
      }
      return;
    }

    if (e.key === 'Escape' || isAny3DEditorOpen(this._state) || this._dragKind !== 'none') {
      return;
    }

    if (e.key === 'Delete') {
      const selected = this._sm.getSelectedTokens();
      if (canDoAnything && selected.length > 0) {
        this._changeState({
          ...this._state,
          showTokenDeletion: true,
          tokensToDelete: selected,
        });
      }
      return;
    }

    if (e.ctrlKey || e.metaKey || e.altKey) {
      return;
    }

    const lower = e.key.toLowerCase();
    if (lower === 'o') {
      this._sm.resetView();
    } else if (lower === 's') {
      this.setEditMode('select');
    } else if (lower === 't' && canDoAnything) {
      this.setEditMode('token');
    } else if (lower === 'c' && canDoAnything) {
      this.setEditMode('characterToken');
    } else if (lower === 'n' && canDoAnything) {
      this.setEditMode('notes');
    } else if (lower === 'w' && canDoAnything) {
      this.setEditMode('wall');
    } else if (lower === 'f' && canDoAnything) {
      this.setEditMode('floor');
    }
  }

  setEditMode(editMode: EditMode3D): void {
    if (editMode === this._state.editMode) {
      this._sm.setShowLightXray(editMode === 'light');
      this._refreshHoverPreviewAtLastPointer();
      return;
    }
    this._cancelActiveDrag();
    if (editMode !== 'select') {
      this._sm.clearSelection();
    }
    // Never let the negative "erase" colour fall through into non-paint modes (tokens/notes/select).
    const nextColour =
      !allowsEraserColour(editMode) && this._state.selectedColour < 0
        ? this._lastPaintColour
        : this._state.selectedColour;
    this._changeState({ ...this._state, editMode, selectedColour: nextColour });
    this._refreshHoverPreviewAtLastPointer();
  }

  setSelectedColour(colour: number): void {
    const normalized = Math.trunc(colour);
    if (normalized < 0 && !allowsEraserColour(this._state.editMode)) {
      // Guard against negative colour leaking into token/note/select modes.
      const fallback = this._lastPaintColour;
      if (this._state.selectedColour !== fallback) {
        this._changeState({ ...this._state, selectedColour: fallback });
        this._refreshHoverPreviewAtLastPointer();
      }
      return;
    }
    if (normalized >= 0) {
      this._lastPaintColour = normalized;
    }
    if (normalized === this._state.selectedColour) return;
    this._changeState({ ...this._state, selectedColour: normalized });
    this._refreshHoverPreviewAtLastPointer();
  }

  toggleEraser(): void {
    if (!allowsEraserColour(this._state.editMode)) {
      return;
    }
    if (this._state.selectedColour < 0) {
      this.setSelectedColour(this._lastPaintColour);
    } else {
      this._lastPaintColour = this._state.selectedColour;
      this.setSelectedColour(-1);
    }
  }

  setWallHeight(height: number): void {
    const next = Math.max(MIN_WALL_HEIGHT, Math.min(MAX_WALL_HEIGHT, Math.trunc(height)));
    if (next === this._state.wallHeight) return;
    this._changeState({ ...this._state, wallHeight: next });
    this._refreshHoverPreviewAtLastPointer();
  }

  setFloorBrushSize(size: number): void {
    const next = Math.max(MIN_FLOOR_BRUSH_SIZE, Math.min(MAX_FLOOR_BRUSH_SIZE, Math.trunc(size)));
    if (next === this._state.floorBrushSize) return;
    this._changeState({ ...this._state, floorBrushSize: next });
    this._refreshHoverPreviewAtLastPointer();
  }

  stepBrushSize(delta: number): void {
    if (this._state.editMode === 'wall') {
      this.setWallHeight(this._state.wallHeight + delta);
    } else if (this._state.editMode === 'floor') {
      this.setFloorBrushSize(this._state.floorBrushSize + delta);
    }
  }

  setActiveY(y: number): void {
    this._sm.setActiveY(y);
    if (this._state.activeY !== this._sm.activeY) {
      this._changeState({ ...this._state, activeY: this._sm.activeY });
    }
    this._refreshHoverPreviewAtLastPointer();
  }

  stepActiveY(delta: number): void {
    this._sm.stepActiveY(delta);
    if (this._state.activeY !== this._sm.activeY) {
      this._changeState({ ...this._state, activeY: this._sm.activeY });
    }
    this._refreshHoverPreviewAtLastPointer();
  }

  hideContextMenu(): void {
    if (!this._state.showContextMenu) return;
    this._changeState({ ...this._state, showContextMenu: false });
  }

  cancelDrag(): void {
    this._cancelActiveDrag();
    if (this._state.isDraggingView) {
      this._changeState({ ...this._state, isDraggingView: false });
    }
  }

  openSettingsModal(): void {
    this._changeState({ ...this._state, showSettingsModal: true, showContextMenu: false });
  }

  editToken(tokenId?: string, defaultToCharacter = false): void {
    const existing = tokenId ? this._sm.getTokenById(tokenId) : undefined;
    const cell = this._state.contextMenuCell ?? { x: 0, y: this._sm.activeY, z: 0 };
    const anchor: TokenAnchor3D =
      existing?.anchor ?? { kind: 'cell', x: cell.x, y: cell.y, z: cell.z };
    const asCharacter =
      existing && existing.characterId.length > 0 ? true : !existing && defaultToCharacter;
    this._changeState({
      ...this._state,
      showContextMenu: false,
      showTokenEditor: !asCharacter,
      showCharacterTokenEditor: asCharacter,
      tokenToEdit: existing,
      tokenToEditAnchor: anchor,
    });
  }

  editNote(): void {
    const cell = this._state.contextMenuCell ?? { x: 0, y: this._sm.activeY, z: 0 };
    this._changeState({
      ...this._state,
      showContextMenu: false,
      showNoteEditor: true,
      noteToEdit: this._sm.getNoteAtCell(cell),
      noteToEditCell: cell,
    });
  }

  saveToken(props: ITokenProperties): void {
    const anchor = this._state.tokenToEditAnchor;
    if (anchor) {
      const chs = this._sm.buildTokenSaveChanges(anchor, props, this._state.tokenToEdit);
      if (chs.length > 0) {
        void this._sm.submitChanges(chs);
      } else {
        this._onError?.('Cannot place or resize token here.');
      }
    }
    this.modalClose();
  }

  deleteToken(): void {
    const tok = this._state.tokenToEdit;
    if (tok && this._sm.seeEverything) {
      void this._sm.submitChanges([createToken3DRemove(tok.anchor, tok.id)]);
      this._sm.clearSelection();
    }
    this.modalClose();
  }

  confirmTokenDeletion(): void {
    if (!this._state.showTokenDeletion) return;
    if (this._sm.seeEverything) {
      const chs = this._state.tokensToDelete.map((t) =>
        createToken3DRemove(t.anchor, t.id)
      );
      if (chs.length > 0) {
        void this._sm.submitChanges(chs);
        this._sm.clearSelection();
      }
    }
    this.modalClose();
  }

  saveNote(id: string, colour: number, text: string, visibleToPlayers: boolean): void {
    const cell = this._state.noteToEditCell;
    if (cell) {
      const chs = this._sm.buildNoteChanges(cell, id, colour, text, visibleToPlayers);
      if (chs.length > 0) {
        void this._sm.submitChanges(chs);
      }
    }
    this.modalClose();
  }

  deleteNote(): void {
    const cell = this._state.noteToEditCell;
    if (cell) {
      const chs = this._sm.buildNoteChanges(cell, '', -1, '', false);
      if (chs.length > 0) {
        void this._sm.submitChanges(chs);
      }
    }
    this.modalClose();
  }

  addLight(): void {
    const anchor = this._state.contextMenuLightAnchor;
    if (!this._sm.seeEverything || !anchor) {
      return;
    }
    this._cancelActiveDrag();
    this._changeState({
      ...this._state,
      showContextMenu: false,
      showLightEditor: true,
      lightToEdit: undefined,
      lightToAddAnchor: anchor,
    });
  }

  openLightEditor(light: ILight3D): void {
    if (!this._sm.seeEverything) {
      return;
    }
    this._cancelActiveDrag();
    this._changeState({
      ...this._state,
      showContextMenu: false,
      showLightEditor: true,
      lightToEdit: light,
      lightToAddAnchor: undefined,
    });
  }

  closeLightEditor(): void {
    this._changeState({
      ...this._state,
      showLightEditor: false,
      lightToEdit: undefined,
      lightToAddAnchor: undefined,
    });
    this._refreshHoverPreviewAtLastPointer();
  }

  saveLightEdit(colour: number, radius: number): void {
    const light = this._state.lightToEdit;
    if (light) {
      this._sm.updateLight(light.position, colour, radius);
    } else if (this._state.lightToAddAnchor) {
      this._sm.placeLight(this._state.lightToAddAnchor, colour, radius);
    }
    this.closeLightEditor();
  }

  deleteLightEdit(): void {
    const light = this._state.lightToEdit;
    if (light) {
      this._sm.removeLight(light.position);
    }
    this.closeLightEditor();
  }

  modalClose(): void {
    const safeColour =
      this._state.selectedColour < 0 ? this._lastPaintColour : this._state.selectedColour;
    this._changeState({
      ...this._state,
      showSettingsModal: false,
      showTokenEditor: false,
      showCharacterTokenEditor: false,
      showNoteEditor: false,
      showLightEditor: false,
      showTokenDeletion: false,
      tokenToEdit: undefined,
      tokenToEditAnchor: undefined,
      noteToEdit: undefined,
      noteToEditCell: undefined,
      lightToEdit: undefined,
      lightToAddAnchor: undefined,
      tokensToDelete: [],
      editMode: 'select',
      selectedColour: safeColour,
    });
  }

  private _changeState(next: Map3DUiState): void {
    const modeChanged = next.editMode !== this._state.editMode;
    this._state = next;
    if (modeChanged) {
      this._sm.setShowLightXray(next.editMode === 'light');
    }
    this._setState(next);
  }

  private _cancelActiveDrag(): void {
    const wasTokenDragActive = this._dragKind === 'tokenMove' && this._tokenDragActivated;
    this._dragKind = 'none';
    this._dragTokenId = null;
    this._dragTokenAnchor = null;
    this._tokenDragActivated = false;
    this._lastTokenPreviewDest = null;
    this._wallDragFaces = [];
    this._wallDragFaceKeys.clear();
    this._lastWallDragFace = null;
    this._floorDragCells = [];
    this._floorDragCellKeys.clear();
    this._floorDragStartCell = null;
    this._floorDragRect = false;
    if (wasTokenDragActive) {
      this._sm.setDragInProgress(false);
    }
    this._sm.setPreviewState(null, null, null);
  }

  private _buildRay(
    clientX: number,
    clientY: number
  ): { ray: THREE.Ray; screenX: number; screenY: number } | null {
    const rect = this._sm.getViewportRect();
    const cam = this._sm.getActiveCamera();
    if (!rect || !cam || rect.width <= 0 || rect.height <= 0) {
      return null;
    }
    const screenX = clientX - rect.left;
    const screenY = clientY - rect.top;
    this._scratchNdc.set(
      (screenX / rect.width) * 2 - 1,
      -(screenY / rect.height) * 2 + 1
    );
    this._scratchRaycaster.setFromCamera(this._scratchNdc, cam);
    return {
      ray: this._scratchRaycaster.ray.clone(),
      screenX,
      screenY,
    };
  }

  private _pickToken(picked: {
    ray: THREE.Ray;
    screenX: number;
    screenY: number;
  }): IToken3D | undefined {
    const settings = this._sm.displaySettings;
    return pickTokenAtScreenPoint({
      ray: picked.ray,
      screenX: picked.screenX,
      screenY: picked.screenY,
      cameraPos: this._sm.getCameraPosition(),
      targetPos: this._sm.getCameraTarget(),
      stippleMode: settings.stippleMode,
      corridorWidth: settings.stippleCorridorWidth,
      tokens: this._sm.snapshot.tokens,
      gridType: this._sm.gridType,
      overlays: this._sm.projectedTokens,
    });
  }

  private _pickTokenHit(picked: {
    ray: THREE.Ray;
    screenX: number;
    screenY: number;
  }): TokenPickHit3D | undefined {
    const settings = this._sm.displaySettings;
    return pickTokenHitAtScreenPoint({
      ray: picked.ray,
      screenX: picked.screenX,
      screenY: picked.screenY,
      cameraPos: this._sm.getCameraPosition(),
      targetPos: this._sm.getCameraTarget(),
      stippleMode: settings.stippleMode,
      corridorWidth: settings.stippleCorridorWidth,
      tokens: this._sm.snapshot.tokens,
      gridType: this._sm.gridType,
      overlays: this._sm.projectedTokens,
    });
  }

  private _allowOccludedLightPick(): boolean {
    return (
      !this._sm.isLosStrict() && this._sm.snapshot.visionMode !== 'groupVision'
    );
  }

  private _pickLight(
    picked: { ray: THREE.Ray; screenX: number; screenY: number },
    allowOccluded: boolean
  ): ILight3D | undefined {
    const settings = this._sm.displaySettings;
    return pickLightAtScreenPoint({
      ray: picked.ray,
      cameraPos: this._sm.getCameraPosition(),
      targetPos: this._sm.getCameraTarget(),
      gridType: this._sm.gridType,
      lights: this._sm.getLights(),
      faces: this._sm.getFacesDictionary(),
      options: this._sm.options3d,
      stippleMode: settings.stippleMode,
      corridorWidth: settings.stippleCorridorWidth,
      allowOccluded,
    });
  }

  private _pickLightPlacement(
    ray: THREE.Ray,
    flipSide: boolean
  ): { anchor: LightAnchor3D } | null {
    const settings = this._sm.displaySettings;
    return pickLightPlacementAnchor({
      ray,
      cameraPos: this._sm.getCameraPosition(),
      targetPos: this._sm.getCameraTarget(),
      gridType: this._sm.gridType,
      faces: this._sm.getFacesDictionary(),
      options: this._sm.options3d,
      stippleMode: settings.stippleMode,
      corridorWidth: settings.stippleCorridorWidth,
      flipSide,
    });
  }

  private _pickDirectFloor(ray: THREE.Ray, size: TokenSize3D): TokenAnchor3D | null {
    const settings = this._sm.displaySettings;
    const viewerEyes = this._sm.seeEverything ? null : this._sm.getActiveViewerEyes();
    return pickDirectFloorDestination({
      ray,
      cameraPos: this._sm.getCameraPosition(),
      targetPos: this._sm.getCameraTarget(),
      activeY: this._sm.activeY,
      gridType: this._sm.gridType,
      size,
      faces: this._sm.getFacesDictionary(),
      options: this._sm.options3d,
      occupancy: this._sm.getOccupancyGrid(),
      viewerEyes,
      stippleMode: settings.stippleMode,
      corridorWidth: settings.stippleCorridorWidth,
    });
  }

  private _buildMovesForDestination(
    dest: TokenAnchor3D
  ): { token: IToken3D; newAnchor: TokenAnchor3D }[] {
    const base = this._dragTokenAnchor;
    if (!base) return [];
    const dx = dest.x - base.x;
    const dy = dest.y - base.y;
    const dz = dest.z - base.z;
    return this._sm.getSelectedTokens().map((token) => {
      if (token.id === this._dragTokenId && dest.kind === token.anchor.kind) {
        return { token, newAnchor: dest };
      }
      return {
        token,
        newAnchor: {
          ...token.anchor,
          x: token.anchor.x + dx,
          y: token.anchor.y + dy,
          z: token.anchor.z + dz,
        },
      };
    });
  }

  private _accumulateWallBrush(baseFace: GridFace3D): void {
    const stack = enumerateWallBrushFaces(baseFace, this._state.wallHeight);
    for (const face of stack) {
      const key = face3DString(face);
      if (this._wallDragFaceKeys.has(key)) continue;
      this._wallDragFaceKeys.add(key);
      this._wallDragFaces.push(face);
    }
  }

  private _accumulateFloorBrush(center: GridCoord3D): void {
    const cells = enumerateFloorBrushCells(
      this._sm.gridType,
      center,
      this._state.floorBrushSize
    );
    for (const cell of cells) {
      const key = coord3DString(cell);
      if (this._floorDragCellKeys.has(key)) continue;
      this._floorDragCellKeys.add(key);
      this._floorDragCells.push(cell);
    }
  }

  private _buildWallPreview(faces: readonly GridFace3D[]): Drawing3DPreviewState {
    const walls: Drawing3DPreviewWall[] = faces.map((face) => ({
      face,
      colour: this._state.selectedColour < 0 ? 0 : this._state.selectedColour,
      valid: this._state.selectedColour < 0 || !this._sm.hasTokenInteriorFace(face),
    }));
    return { walls };
  }

  private _buildFloorPreview(cells: readonly GridCoord3D[]): Drawing3DPreviewState {
    const floors: Drawing3DPreviewFloor[] = cells.map((coord) => ({
      coord,
      colour: this._state.selectedColour < 0 ? 0 : this._state.selectedColour,
      valid: true,
    }));
    return { floors };
  }

  private _refreshHoverPreviewAtLastPointer(): void {
    if (this._dragKind !== 'none') {
      return;
    }
    if (
      !this._pointerOnCanvas ||
      isAny3DEditorOpen(this._state) ||
      !this._sm.seeEverything ||
      this._state.editMode === 'select' ||
      this._state.editMode === 'notes'
    ) {
      this._sm.setPreviewState(null, null, null);
      return;
    }
    const picked = this._buildRay(this._lastHoverClientX, this._lastHoverClientY);
    if (!picked) {
      this._sm.setPreviewState(null, null, null);
      return;
    }
    this._updateHoverPreview(picked, this._shiftHeld);
  }

  private _updateHoverPreview(
    picked: { ray: THREE.Ray; screenX: number; screenY: number },
    flipSide = this._shiftHeld
  ): void {
    const { ray } = picked;
    switch (this._state.editMode) {
      case 'wall': {
        const hit = pickActivePlanePoint(ray, this._sm.activeY);
        if (!hit) {
          this._sm.setPreviewState(null, null, null);
          return;
        }
        const baseFace = snapWorldPointToWallFace(this._sm.gridType, hit, this._sm.activeY);
        const faces = enumerateWallBrushFaces(baseFace, this._state.wallHeight);
        this._sm.setPreviewState(this._buildWallPreview(faces), null, null);
        return;
      }
      case 'floor': {
        const hit = pickActivePlanePoint(ray, this._sm.activeY);
        if (!hit) {
          this._sm.setPreviewState(null, null, null);
          return;
        }
        const cell = worldToCellCoord(this._sm.gridType, hit.x, this._sm.activeY, hit.z);
        const cells = enumerateFloorBrushCells(
          this._sm.gridType,
          cell,
          this._state.floorBrushSize
        );
        this._sm.setPreviewState(this._buildFloorPreview(cells), null, null);
        return;
      }
      case 'token':
      case 'characterToken': {
        const anchor = this._pickDirectFloor(ray, 1);
        if (!anchor) {
          this._sm.setPreviewState(null, null, null);
          return;
        }
        this._sm.setPreviewState(
          {
            tokens: [
              {
                anchor,
                size: 1,
                colour: this._state.selectedColour < 0 ? 0 : this._state.selectedColour,
                valid: true,
              },
            ],
          },
          null,
          null
        );
        return;
      }
      case 'light': {
        const isEraser = this._state.selectedColour < 0;
        const existingLight = this._pickLight(picked, this._allowOccludedLightPick());
        if (existingLight && (isEraser || !flipSide)) {
          this._sm.setPreviewState(
            {
              lights: [
                {
                  anchor: existingLight.position,
                  colour: isEraser ? 0 : existingLight.colour,
                  valid: !isEraser,
                },
              ],
            },
            null,
            null
          );
          return;
        }
        if (isEraser) {
          this._sm.setPreviewState(null, null, null);
          return;
        }
        const placement = this._pickLightPlacement(ray, flipSide);
        if (!placement) {
          this._sm.setPreviewState(null, null, null);
          return;
        }
        const occupied = this._sm.getLight(placement.anchor) !== undefined;
        this._sm.setPreviewState(
          {
            lights: [
              {
                anchor: placement.anchor,
                colour: this._state.selectedColour,
                valid: !occupied,
              },
            ],
          },
          null,
          null
        );
        return;
      }
      case 'select':
      case 'notes':
        return;
      default: {
        const exhaustive: never = this._state.editMode;
        return exhaustive;
      }
    }
  }
}
