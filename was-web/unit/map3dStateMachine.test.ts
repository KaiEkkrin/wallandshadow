import * as THREE from 'three';
import { EMPTY, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import {
  CHANGES_3D_VERSION,
  DEFAULT_LIGHT_RADIUS_3D,
  MapType,
  createFace3DAdd,
  createFace3DRemove,
  createLight3DAdd,
  createLight3DRemove,
  createToken3DAdd,
  type Change3D,
  type Changes3D,
  type IAdventureIdentified,
  type IFace3D,
  type ILight3D,
  type IMap,
  type IPlayer,
  type ISpriteManager,
  type IToken3D,
  type ITokenProperties,
  type IUserPolicy,
  type LightAnchor3D,
  type TokenAnchor3D,
  type TokenSize3D,
} from '@wallandshadow/shared';

import { NEUTRAL_GREY_COLOUR_INDEX } from '../src/models/featureColour';
import { CameraController3D } from '../src/models/three3d/camera3d';
import { DEFAULT_DISPLAY_SETTINGS_3D, type DisplaySettings3D } from '../src/models/three3d/displaySettings3d';
import {
  filterVisibleTokensForLos3D,
  resolveSceneBackgroundHex3D,
  type Drawing3DMarqueeRect,
  type Drawing3DPreviewState,
  type Drawing3DSnapshot,
  type Drawing3DTokenInput,
  type ProjectedTokenOverlay3D,
} from '../src/models/three3d/drawing3d';
import {
  cellCenterToWorld,
  getLight3DWorldPosition,
  getToken3DEyeWorldPosition,
  type WorldPoint3D,
} from '../src/models/three3d/grid3d';
import { ENABLE_UPPER_LEDGE_FLOOR_VISIBILITY } from '../src/models/three3d/gridDda3d';
import { OccupancyGrid3D } from '../src/models/three3d/occupancyGrid3d';
import type { FacePlacement3D } from '../src/models/three3d/types';
import {
  Map3DStateMachine,
  type CameraMode3D,
  type IDrawing3DLike,
  type Map3DStateSnapshot,
} from '../src/models/three3d/map3dStateMachine';
import {
  Map3DUi,
  type Map3DUiState,
  isEditable3DEventTarget,
} from '../src/models/three3d/map3dUi';

function makeMap(overrides: Partial<IMap> = {}): IAdventureIdentified<IMap> {
  return {
    adventureId: 'adv-1',
    id: 'map-1',
    record: {
      adventureName: 'Adv',
      name: 'Crypt 3D',
      description: '',
      owner: 'owner-1',
      ty: MapType.Square3D,
      ffa: false,
      enableGroupVision: false,
      imagePath: '',
      options3d: { defaultFloor: true },
      ...overrides,
    },
  };
}

function makeToken(
  id: string,
  anchor: TokenAnchor3D,
  overrides: Partial<IToken3D> = {}
): IToken3D {
  return {
    id,
    anchor,
    colour: 0,
    players: [],
    size: 1,
    text: id.slice(0, 3).toUpperCase(),
    characterId: '',
    sprites: [],
    modelId: '',
    flags: [],
    ...overrides,
  };
}

function makeTokenProps(id: string, overrides: Partial<ITokenProperties> = {}): ITokenProperties {
  return {
    id,
    colour: 1,
    players: [],
    size: '1',
    text: 'TOK',
    note: '',
    noteVisibleToPlayers: false,
    characterId: '',
    sprites: [],
    outline: false,
    ...overrides,
  };
}

function makeBaseChanges(chs: Change3D[], user = 'owner-1'): Changes3D {
  return {
    v: CHANGES_3D_VERSION,
    chs,
    incremental: false,
    resync: false,
    user,
  };
}

function facesToPlacements(faces: readonly IFace3D[]): FacePlacement3D[] {
  return faces.map((f) => ({
    coord: { x: f.position.x, y: f.position.y, z: f.position.z },
    channel: f.position.face,
    occupancy: f.kind === 'solid' ? 1 : 0,
    colourIndex: f.colour,
  }));
}

interface FakeDrawingHandle {
  readonly drawing: IDrawing3DLike;
  readonly cameraController: CameraController3D;
  lastSnapshot: Drawing3DSnapshot | null;
  snapshots: Drawing3DSnapshot[];
  previewCalls: Array<{
    hoverPreview: Drawing3DPreviewState | null;
    dragPreview: Drawing3DPreviewState | null;
    marqueeRect: Drawing3DMarqueeRect | null;
  }>;
  focusTargetCalls: Array<{ target: { x: number; y: number; z: number }; activeY?: number }>;
  errorFlashes: string[];
  setOccupancyGrid(grid: OccupancyGrid3D | null): void;
  emitOverlays(tokens: readonly ProjectedTokenOverlay3D[]): void;
  dispose(): void;
}

function createFakeDrawing(opts: {
  syncOccupancy?: boolean;
  occupancy?: OccupancyGrid3D | null;
  viewportRect?: DOMRect;
} = {}): FakeDrawingHandle {
  const cameraController = new CameraController3D(16 / 9);
  cameraController.applyConfig({
    mode: 'diablo-persp',
    fov: 32,
    pitchDeg: 50,
    yawDeg: 35,
    zoom: 16,
    target: { x: 0.5, y: 0.5, z: 0.5 },
  });

  const syncOccupancy = opts.syncOccupancy ?? true;
  let occupancy: OccupancyGrid3D | null = opts.occupancy ?? null;
  let ownsOccupancy = false;
  let overlaysCb:
    | ((tokens: readonly ProjectedTokenOverlay3D[]) => void)
    | null = null;
  const viewportRect =
    opts.viewportRect ??
    ({
      left: 0,
      top: 0,
      right: 800,
      bottom: 600,
      width: 800,
      height: 600,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);

  const handle: FakeDrawingHandle = {
    cameraController,
    lastSnapshot: null,
    snapshots: [],
    previewCalls: [],
    focusTargetCalls: [],
    errorFlashes: [],
    setOccupancyGrid(grid) {
      if (ownsOccupancy && occupancy) occupancy.dispose();
      occupancy = grid;
      ownsOccupancy = false;
    },
    emitOverlays(tokens) {
      overlaysCb?.(tokens);
    },
    dispose() {
      if (ownsOccupancy && occupancy) {
        occupancy.dispose();
        occupancy = null;
      }
    },
    drawing: {
      cameraController,
      get occupancyGrid() {
        return occupancy;
      },
      syncScene(snapshot) {
        handle.lastSnapshot = snapshot;
        handle.snapshots.push(snapshot);
        if (syncOccupancy) {
          if (ownsOccupancy && occupancy) {
            occupancy.dispose();
          }
          occupancy = new OccupancyGrid3D(
            snapshot.gridType,
            snapshot.options3d.defaultFloor,
            { x: -16, y: -2, z: -16 },
            { x: 16, y: 5, z: 16 },
            facesToPlacements(snapshot.faces)
          );
          ownsOccupancy = true;
        }
      },
      syncPreview(hoverPreview, dragPreview, marqueeRect) {
        handle.previewCalls.push({ hoverPreview, dragPreview, marqueeRect });
        if (handle.lastSnapshot) {
          handle.lastSnapshot = {
            ...handle.lastSnapshot,
            hoverPreview,
            dragPreview,
            marqueeRect,
          };
        }
      },
      setCameraMode(mode: CameraMode3D) {
        cameraController.applyConfig({
          mode,
          fov: 32,
          pitchDeg: mode === 'top-down' ? 89 : 50,
          yawDeg: cameraController.yawDeg,
          zoom: cameraController.zoom,
        });
      },
      resetView(target?: WorldPoint3D) {
        cameraController.applyConfig({
          mode: cameraController.mode === 'top-down' ? 'top-down' : 'diablo-persp',
          fov: 32,
          pitchDeg: cameraController.mode === 'top-down' ? 89 : 50,
          yawDeg: 35,
          zoom: 16,
          target: target ?? { x: 0.5, y: 0.5, z: 0.5 },
        });
      },
      focusTarget(target: WorldPoint3D, activeY?: number) {
        handle.focusTargetCalls.push({ target, activeY });
        cameraController.setTarget(target.x, target.y, target.z);
      },
      flashTokenError(tokenId: string) {
        handle.errorFlashes.push(tokenId);
      },
      setActiveY(y: number) {
        const t = cameraController.target;
        cameraController.setTarget(t.x, Math.trunc(y) + 0.5, t.z);
      },
      onOverlaysUpdate(cb) {
        overlaysCb = cb;
      },
      getViewportRect() {
        return viewportRect;
      },
      applyDisplaySettings(_settings: DisplaySettings3D) {
        return;
      },
    },
  };
  return handle;
}

function projectTokenToOverlay(
  cam: THREE.Camera,
  rect: DOMRect,
  gridType: 'square3d' | 'hex3d',
  tok: IToken3D,
  selectable = true,
  selected = false
): ProjectedTokenOverlay3D {
  const world = cellCenterToWorld(gridType, tok.anchor);
  const ndc = new THREE.Vector3(world.x, tok.anchor.y + 0.5, world.z).project(cam);
  return {
    id: tok.id,
    name: tok.text,
    text: tok.text,
    colour: tok.colour,
    screenX: (ndc.x * 0.5 + 0.5) * rect.width,
    screenY: (-ndc.y * 0.5 + 0.5) * rect.height,
    radiusPx: 24,
    visible: true,
    selectable,
    selected,
  };
}

function projectWorldToClient(
  cam: THREE.Camera,
  rect: DOMRect,
  world: WorldPoint3D
): { clientX: number; clientY: number } {
  const ndc = new THREE.Vector3(world.x, world.y, world.z).project(cam);
  return {
    clientX: rect.left + (ndc.x * 0.5 + 0.5) * rect.width,
    clientY: rect.top + (-ndc.y * 0.5 + 0.5) * rect.height,
  };
}

describe('Map3DStateMachine — wall & floor builders', () => {
  it('buildWallChanges places stacks, erases (-1), recolours, and skips walls slicing through token interiors', () => {
    const fake = createFakeDrawing();
    const sm = new Map3DStateMachine({
      map: makeMap(),
      uid: 'owner-1',
      sendChanges: vi.fn().mockResolvedValue(undefined),
      drawing: fake.drawing,
    });

    // Place a size-2 square token at vertex (0, 0, 0) covering cells [-1..0] x [0..1] x [-1..0].
    // Interior wall {x:0,y:0,z:0,face:'f0'} slices through it; exterior wall {x:2,y:0,z:0,face:'f0'} does not.
    const ok = sm.applyIncomingChanges(
      makeBaseChanges([
        createToken3DAdd(
          makeToken('big', { kind: 'vertex', x: 0, y: 0, z: 0, v: 0 }, { size: 2 })
        ),
        createFace3DAdd({ position: { x: 4, y: 0, z: 0, face: 'f0' }, colour: 2, kind: 'solid' }),
      ])
    );
    expect(ok).toBe(true);

    // Build wall stack with interior face mixed in
    const addChanges = sm.buildWallChanges(
      [
        { x: 0, y: 0, z: 0, face: 'f0' }, // interior -> MUST be skipped
        { x: 2, y: 0, z: 0, face: 'f0' }, // valid
        { x: 2, y: 1, z: 0, face: 'f0' }, // valid
        { x: 2, y: 0, z: 0, face: 'f0' }, // duplicate -> deduped
        { x: 4, y: 0, z: 0, face: 'f0' }, // existing colour 2 -> same colour 2 no-op
      ],
      2
    );
    expect(addChanges).toEqual([
      { kind: 'faceAdd', feature: { position: { x: 2, y: 0, z: 0, face: 'f0' }, colour: 2, kind: 'solid' } },
      { kind: 'faceAdd', feature: { position: { x: 2, y: 1, z: 0, face: 'f0' }, colour: 2, kind: 'solid' } },
    ]);

    // Recolour existing wall at (4,0,0):f0 emits faceRemove before faceAdd
    const recolourChanges = sm.buildWallChanges([{ x: 4, y: 0, z: 0, face: 'f0' }], 5);
    expect(recolourChanges).toEqual([
      { kind: 'faceRemove', position: { x: 4, y: 0, z: 0, face: 'f0' } },
      { kind: 'faceAdd', feature: { position: { x: 4, y: 0, z: 0, face: 'f0' }, colour: 5, kind: 'solid' } },
    ]);

    // Erase existing wall with colour === -1
    const eraseChanges = sm.buildWallChanges(
      [
        { x: 4, y: 0, z: 0, face: 'f0' },
        { x: 9, y: 0, z: 9, face: 'f0' }, // missing -> skipped
      ],
      -1
    );
    expect(eraseChanges).toEqual([
      { kind: 'faceRemove', position: { x: 4, y: 0, z: 0, face: 'f0' } },
    ]);

    sm.dispose();
    fake.dispose();
  });

  it('buildFloorChanges handles Y=0 defaultFloor holes, filling/tinting, Y=1 solid floors, and refuses to strand tokens', () => {
    const fake = createFakeDrawing();
    const sm = new Map3DStateMachine({
      map: makeMap({ options3d: { defaultFloor: true } }),
      uid: 'owner-1',
      sendChanges: vi.fn().mockResolvedValue(undefined),
      drawing: fake.drawing,
    });

    sm.applyIncomingChanges(
      makeBaseChanges([
        // Explicit hole at (1, 0, 0)
        createFace3DAdd({ position: { x: 1, y: 0, z: 0, face: 'floor' }, colour: 0, kind: 'absent' }),
        // Explicit Y=1 balcony at (3, 1, 0) with a standing token
        createFace3DAdd({ position: { x: 3, y: 1, z: 0, face: 'floor' }, colour: 3, kind: 'solid' }),
        createToken3DAdd(makeToken('balcony', { kind: 'cell', x: 3, y: 1, z: 0 })),
        // Standing token on default Y=0 floor at (0, 0, 0)
        createToken3DAdd(makeToken('ground', { kind: 'cell', x: 0, y: 0, z: 0 })),
        // Support floor at Y=-1 beneath hole at (2, 0, 0)
        createFace3DAdd({ position: { x: 2, y: -1, z: 0, face: 'floor' }, colour: 0, kind: 'solid' }),
        createFace3DAdd({ position: { x: 2, y: 0, z: 0, face: 'floor' }, colour: 0, kind: 'absent' }),
      ])
    );

    // At Y=0 with defaultFloor: true, colour === -1 emits { kind: 'absent' } on open cells,
    // and skips (0,0,0) because removing it would strand 'ground'.
    const holeChanges = sm.buildFloorChanges(
      [
        { x: 0, y: 0, z: 0 }, // strands 'ground' -> skip
        { x: 5, y: 0, z: 0 }, // valid hole
        { x: 1, y: 0, z: 0 }, // already absent -> skip
      ],
      -1
    );
    expect(holeChanges).toEqual([
      { kind: 'faceAdd', feature: { position: { x: 5, y: 0, z: 0, face: 'floor' }, colour: 0, kind: 'absent' } },
    ]);

    // Non-negative colour on a Y=0 hole removes the hole and adds a solid coloured floor
    const fillHoleChanges = sm.buildFloorChanges([{ x: 1, y: 0, z: 0 }], 4);
    expect(fillHoleChanges).toEqual([
      { kind: 'faceRemove', position: { x: 1, y: 0, z: 0, face: 'floor' } },
      { kind: 'faceAdd', feature: { position: { x: 1, y: 0, z: 0, face: 'floor' }, colour: 4, kind: 'solid' } },
    ]);

    // At Y=1: place solid floor at (4,1,0); refuse to erase (3,1,0) because 'balcony' stands on it
    const y1Place = sm.buildFloorChanges([{ x: 4, y: 1, z: 0 }], 2);
    expect(y1Place).toEqual([
      { kind: 'faceAdd', feature: { position: { x: 4, y: 1, z: 0, face: 'floor' }, colour: 2, kind: 'solid' } },
    ]);

    const y1Erase = sm.buildFloorChanges([{ x: 3, y: 1, z: 0 }], -1);
    expect(y1Erase).toEqual([]);

    // Non-stranding Y=1 floor can be erased
    sm.applyIncomingChanges({
      v: CHANGES_3D_VERSION,
      chs: y1Place,
      incremental: true,
      resync: false,
      user: 'owner-1',
    });
    expect(sm.buildFloorChanges([{ x: 4, y: 1, z: 0 }], -1)).toEqual([
      { kind: 'faceRemove', position: { x: 4, y: 1, z: 0, face: 'floor' } },
    ]);

    sm.dispose();
    fake.dispose();
  });

  it('buildTokenSaveChanges emits tokenRemove BEFORE tokenAdd when resizing/replacing an existing token', () => {
    const fake = createFakeDrawing();
    const sm = new Map3DStateMachine({
      map: makeMap(),
      uid: 'owner-1',
      sendChanges: vi.fn().mockResolvedValue(undefined),
      drawing: fake.drawing,
    });

    const existing = makeToken('t1', { kind: 'cell', x: 0, y: 0, z: 0 }, { size: 1, modelId: 'tower', flags: ['boss'] });
    sm.applyIncomingChanges(makeBaseChanges([createToken3DAdd(existing)]));

    const saveChanges = sm.buildTokenSaveChanges(
      existing.anchor,
      makeTokenProps('t1', { size: '2', text: 'BIG', colour: 3 }),
      existing
    );
    expect(saveChanges).toHaveLength(2);
    expect(saveChanges[0].kind).toBe('tokenRemove');
    expect(saveChanges[1].kind).toBe('tokenAdd');
    if (saveChanges[1].kind === 'tokenAdd') {
      expect(saveChanges[1].feature.size).toBe(2);
      expect(saveChanges[1].feature.anchor.kind).toBe('vertex');
      expect(saveChanges[1].feature.modelId).toBe('tower');
      expect(saveChanges[1].feature.flags).toEqual(['boss']);
    }

    // Applying the emitted changes succeeds cleanly
    expect(
      sm.applyIncomingChanges({
        v: CHANGES_3D_VERSION,
        chs: saveChanges,
        incremental: true,
        resync: false,
        user: 'owner-1',
      })
    ).toBe(true);

    // Replacing a size-2 vertex token using a cell anchor (e.g., from floor click) does not throw
    const updatedExisting = sm.getTokenById('t1')!;
    const cellAnchorEdit = sm.buildTokenSaveChanges(
      { kind: 'cell', x: 0, y: 0, z: 0 },
      makeTokenProps('t1', { size: '1', text: 'SML', colour: 2 }),
      updatedExisting
    );
    expect(cellAnchorEdit.map((c) => c.kind)).toEqual(['tokenRemove', 'tokenAdd']);

    // Resizing where interior wall clips returns []
    sm.applyIncomingChanges({
      v: CHANGES_3D_VERSION,
      chs: [createFace3DAdd({ position: { x: 0, y: 0, z: 0, face: 'f0' }, colour: 0, kind: 'solid' })],
      incremental: true,
      resync: false,
      user: 'owner-1',
    });
    expect(
      sm.buildTokenSaveChanges(
        { kind: 'vertex', x: 0, y: 0, z: 0, v: 0 },
        makeTokenProps('t1', { size: '2', text: 'BIG', colour: 2 }),
        updatedExisting
      )
    ).toEqual([]);

    sm.dispose();
    fake.dispose();
  });

  it('applyIncomingChanges silently ignores legacy persisted noteAdd/noteRemove and strips token note fields from emitted changes', () => {
    const fake = createFakeDrawing();
    const sm = new Map3DStateMachine({
      map: makeMap(),
      uid: 'owner-1',
      sendChanges: vi.fn().mockResolvedValue(undefined),
      drawing: fake.drawing,
    });

    const legacyPayload = {
      v: CHANGES_3D_VERSION,
      chs: [
        {
          kind: 'noteAdd',
          feature: { id: 'n1', position: { x: 0, y: 0, z: 0 }, colour: 1, text: 'Legacy', visibleToPlayers: true },
        },
        {
          kind: 'tokenAdd',
          feature: {
            ...makeToken('legacy-tok', { kind: 'cell', x: 0, y: 0, z: 0 }),
            note: 'Old token note',
            noteVisibleToPlayers: true,
          },
        },
        {
          kind: 'noteRemove',
          position: { x: 0, y: 0, z: 0 },
        },
      ],
      incremental: false,
      resync: false,
      user: 'owner-1',
    } as unknown as Changes3D;

    expect(sm.applyIncomingChanges(legacyPayload)).toBe(true);
    expect(sm.snapshot.objectCount).toBe(1);
    expect(sm.snapshot.tokens.map((t) => t.id)).toEqual(['legacy-tok']);

    const saved = sm.buildTokenSaveChanges(
      { kind: 'cell', x: 0, y: 0, z: 0 },
      makeTokenProps('legacy-tok', { text: 'UPD', note: 'Should not persist', noteVisibleToPlayers: true }),
      sm.getTokenById('legacy-tok')
    );
    const added = saved.find((c) => c.kind === 'tokenAdd');
    expect(added).toBeDefined();
    if (added && added.kind === 'tokenAdd') {
      expect('note' in added.feature).toBe(false);
      expect('noteVisibleToPlayers' in added.feature).toBe(false);
    }

    sm.dispose();
    fake.dispose();
  });
});

describe('Map3DStateMachine — LoS move gating & permissions', () => {
  it('rejects out-of-LoS moves for players, accepts lit cells & visible Y=1 balconies, and fails closed when occupancy is null', () => {
    const fake = createFakeDrawing();
    const hero = makeToken('hero', { kind: 'cell', x: 0, y: 0, z: 0 }, { players: ['player-1'], colour: 0 });
    const baseFaces: IFace3D[] = [
      // Wall sealing off (2, 0, 0) behind X=1
      { position: { x: 1, y: 0, z: 0, face: 'f0' }, colour: 1, kind: 'solid' },
      { position: { x: 2, y: 0, z: 0, face: 'f0' }, colour: 1, kind: 'solid' },
      { position: { x: 1, y: 0, z: 0, face: 'f1' }, colour: 1, kind: 'solid' },
      { position: { x: 1, y: 0, z: 1, face: 'f1' }, colour: 1, kind: 'solid' },
      // Open Y=1 balcony at (0, 1, 2) visible from hero at (0, 0, 0)
      { position: { x: 0, y: 1, z: 2, face: 'floor' }, colour: 2, kind: 'solid' },
      // Sealed Y=1 room at (-2, 1, 2)
      { position: { x: -2, y: 1, z: 2, face: 'floor' }, colour: 2, kind: 'solid' },
      { position: { x: -2, y: 1, z: 2, face: 'f0' }, colour: 2, kind: 'solid' },
      { position: { x: -1, y: 1, z: 2, face: 'f0' }, colour: 2, kind: 'solid' },
      { position: { x: -2, y: 1, z: 2, face: 'f1' }, colour: 2, kind: 'solid' },
      { position: { x: -2, y: 1, z: 3, face: 'f1' }, colour: 2, kind: 'solid' },
    ];

    const playerSm = new Map3DStateMachine({
      map: makeMap({ ffa: false }),
      uid: 'player-1',
      sendChanges: vi.fn().mockResolvedValue(undefined),
      drawing: fake.drawing,
    });
    playerSm.applyIncomingChanges(
      makeBaseChanges([...baseFaces.map(createFace3DAdd), createToken3DAdd(hero)])
    );

    // Visibly lit cell on Y=0 allowed
    expect(playerSm.canPlayerMoveTokenTo(hero, { kind: 'cell', x: 0, y: 0, z: 1 })).toBe(true);
    expect(
      playerSm.buildTokenMoveChanges([{ token: hero, newAnchor: { kind: 'cell', x: 0, y: 0, z: 1 } }]).changes
    ).toEqual([
      {
        kind: 'tokenMove',
        tokenId: 'hero',
        oldAnchor: { kind: 'cell', x: 0, y: 0, z: 0 },
        newAnchor: { kind: 'cell', x: 0, y: 0, z: 1 },
      },
    ]);

    // Darkened sealed room at (1, 0, 0) rejected
    expect(playerSm.canPlayerMoveTokenTo(hero, { kind: 'cell', x: 1, y: 0, z: 0 })).toBe(false);
    const blocked = playerSm.buildTokenMoveChanges([
      { token: hero, newAnchor: { kind: 'cell', x: 1, y: 0, z: 0 } },
    ]);
    expect(blocked.changes).toEqual([]);
    expect(blocked.rejectedReason).toBeTruthy();

    // Open visible Y=1 balcony follows ENABLE_UPPER_LEDGE_FLOOR_VISIBILITY
    expect(playerSm.canPlayerMoveTokenTo(hero, { kind: 'cell', x: 0, y: 1, z: 2 })).toBe(
      ENABLE_UPPER_LEDGE_FLOOR_VISIBILITY
    );
    // Sealed Y=1 room is always rejected
    expect(playerSm.canPlayerMoveTokenTo(hero, { kind: 'cell', x: -2, y: 1, z: 2 })).toBe(false);

    // Fail closed when occupancy grid is null
    const nullOccFake = createFakeDrawing({ syncOccupancy: false, occupancy: null });
    playerSm.setDrawing(nullOccFake.drawing);
    expect(playerSm.canPlayerMoveTokenTo(hero, { kind: 'cell', x: 0, y: 0, z: 1 })).toBe(false);

    playerSm.dispose();
    nullOccFake.dispose();
    fake.dispose();
  });

  it('allows map owner in Show whole map to move into unlit rooms while enforcing collision & floor support', () => {
    const fake = createFakeDrawing();
    const tok = makeToken('m1', { kind: 'cell', x: 0, y: 0, z: 0 });
    const sm = new Map3DStateMachine({
      map: makeMap(),
      uid: 'owner-1',
      sendChanges: vi.fn().mockResolvedValue(undefined),
      drawing: fake.drawing,
    });
    sm.applyIncomingChanges(
      makeBaseChanges([
        // Sealed room at (3, 0, 0)
        createFace3DAdd({ position: { x: 3, y: 0, z: 0, face: 'f0' }, colour: 0, kind: 'solid' }),
        createFace3DAdd({ position: { x: 4, y: 0, z: 0, face: 'f0' }, colour: 0, kind: 'solid' }),
        createFace3DAdd({ position: { x: 3, y: 0, z: 0, face: 'f1' }, colour: 0, kind: 'solid' }),
        createFace3DAdd({ position: { x: 3, y: 0, z: 1, face: 'f1' }, colour: 0, kind: 'solid' }),
        // Hole at (0, 0, 3) with no floor support
        createFace3DAdd({ position: { x: 0, y: 0, z: 3, face: 'floor' }, colour: 0, kind: 'absent' }),
        // Token occupying (0, 0, 1)
        createToken3DAdd(makeToken('blocker', { kind: 'cell', x: 0, y: 0, z: 1 })),
        createToken3DAdd(tok),
      ])
    );

    // Unlit sealed room IS allowed for owner
    expect(sm.canPlayerMoveTokenTo(tok, { kind: 'cell', x: 3, y: 0, z: 0 })).toBe(true);
    // Occupied cell rejected
    expect(sm.canPlayerMoveTokenTo(tok, { kind: 'cell', x: 0, y: 0, z: 1 })).toBe(false);
    // Hole with zero floor support rejected
    expect(sm.canPlayerMoveTokenTo(tok, { kind: 'cell', x: 0, y: 0, z: 3 })).toBe(false);
    // Mid-air Y=2 with no floor rejected
    expect(sm.canPlayerMoveTokenTo(tok, { kind: 'cell', x: 0, y: 2, z: 0 })).toBe(false);

    sm.dispose();
    fake.dispose();
  });

  it('enforces any-cell visibility & floor support for sizes 2–4', () => {
    const fake = createFakeDrawing();
    const sm = new Map3DStateMachine({
      map: makeMap({ ffa: false }),
      uid: 'player-1',
      sendChanges: vi.fn().mockResolvedValue(undefined),
      drawing: fake.drawing,
    });

    // Size-2 token anchored at vertex (0,0,0) occupies cells (-1,-1), (0,-1), (-1,0), (0,0) at Y=0..1.
    // Put a wall blocking only (-1,0,0) & (-1,0,-1) behind X=0? Wait: keep interior open,
    // test destination vertex (4,0,0) where 3 of 4 base cells are holes and 1 cell is lit & supported.
    const big = makeToken('big', { kind: 'vertex', x: 0, y: 0, z: 0, v: 0 }, { size: 2 as TokenSize3D, players: ['player-1'] });
    sm.applyIncomingChanges(
      makeBaseChanges([
        // At destination vertex (4, 0, 0), base cells are (3,-1), (4,-1), (3,0), (4,0).
        // Remove floor under 3 of them; leave only (3, 0, 0) solid.
        createFace3DAdd({ position: { x: 3, y: 0, z: -1, face: 'floor' }, colour: 0, kind: 'absent' }),
        createFace3DAdd({ position: { x: 4, y: 0, z: -1, face: 'floor' }, colour: 0, kind: 'absent' }),
        createFace3DAdd({ position: { x: 4, y: 0, z: 0, face: 'floor' }, colour: 0, kind: 'absent' }),
        // Wall blocking (3, 0, -1), (4, 0, -1), (4, 0, 0) is unnecessary; place a wall blocking (4,0,0) only from viewer side
        // Actually add an interior wall check? Wait: interior wall would reject clipping. Put a wall blocking X=4 for z=0..1 at y=0? No, keep interior open.
        // Instead place a wall at X=3 from z=-2..-1 leaving (3,0,0) lit!
        createToken3DAdd(big),
      ])
    );

    // 1 of 4 base cells supported & visible -> ALLOWED
    expect(sm.canPlayerMoveTokenTo(big, { kind: 'vertex', x: 4, y: 0, z: 0, v: 0 })).toBe(true);

    // Remove the 4th base floor cell -> 0 of 4 supported -> REJECTED
    sm.applyIncomingChanges({
      v: CHANGES_3D_VERSION,
      chs: [createFace3DAdd({ position: { x: 3, y: 0, z: 0, face: 'floor' }, colour: 0, kind: 'absent' })],
      incremental: true,
      resync: false,
      user: 'owner-1',
    });
    expect(sm.canPlayerMoveTokenTo(big, { kind: 'vertex', x: 4, y: 0, z: 0, v: 0 })).toBe(false);

    // Test partial LoS for size 2: destination (5, 0, 2) where 3 cells are walled behind a pillar?
    // Even simpler: wall at X=2, z=0..1 hides (3,0,0) & (3,0,1) while leaving (2,0,0).. no, use X=3 with z=0 only!
    // At vertex (4,0,2), cells are (3,1), (4,1), (3,2), (4,2). Wall at X=3,z=1 and Z=1,x=3 doesn't slice interior of (4,0,2).
    const sm2 = new Map3DStateMachine({
      map: makeMap({ ffa: false }),
      uid: 'player-1',
      sendChanges: vi.fn().mockResolvedValue(undefined),
      drawing: fake.drawing,
    });
    sm2.applyIncomingChanges(
      makeBaseChanges([
        createToken3DAdd(big),
        // Exterior faces blocking sight from (0,0,0) into (3,0,1), (4,0,1), (4,0,2), while leaving (3,0,2) open!
        // Use a diagonal screen at X=3, z=1 and Z=1, x=4 — actually easier: put a vertical wall on (4,0,1):f0? No, interior!
        // Put a wall at X=2, z=1 and X=2, z=0? Viewer is at (0,0,0) so eye is at (0, 1.65, 0).
        // Put walls across Z=2 for x=3,4 at y=0,1? Wait, we want at least 1 cell visible:
        // Put an L-wall covering the viewer's sight to (4,0,1) & (3,0,1) at Y=0..1 on the OUTSIDE of (4,0,2):
        createFace3DAdd({ position: { x: 3, y: 0, z: 1, face: 'f0' }, colour: 0, kind: 'solid' }),
        createFace3DAdd({ position: { x: 3, y: 1, z: 1, face: 'f0' }, colour: 0, kind: 'solid' }),
        createFace3DAdd({ position: { x: 3, y: 0, z: 1, face: 'f1' }, colour: 0, kind: 'solid' }),
        createFace3DAdd({ position: { x: 3, y: 1, z: 1, face: 'f1' }, colour: 0, kind: 'solid' }),
        createFace3DAdd({ position: { x: 4, y: 0, z: 1, face: 'f1' }, colour: 0, kind: 'solid' }),
        createFace3DAdd({ position: { x: 4, y: 1, z: 1, face: 'f1' }, colour: 0, kind: 'solid' }),
        // Wait: (3,0,2) is still visible around the corner past (3,0,1)!
      ])
    );
    expect(sm2.canPlayerMoveTokenTo(big, { kind: 'vertex', x: 4, y: 0, z: 2, v: 0 })).toBe(true);

    // Put a complete wall across X=2 (y=0,1) from z=-2..4 so ALL 4 base cells are hidden -> REJECTED
    sm2.applyIncomingChanges({
      v: CHANGES_3D_VERSION,
      chs: [-2, -1, 0, 1, 2, 3, 4].flatMap((z) => [
        createFace3DAdd({ position: { x: 2, y: 0, z, face: 'f0' }, colour: 0, kind: 'solid' }),
        createFace3DAdd({ position: { x: 2, y: 1, z, face: 'f0' }, colour: 0, kind: 'solid' }),
      ]),
      incremental: true,
      resync: false,
      user: 'owner-1',
    });
    expect(sm2.canPlayerMoveTokenTo(big, { kind: 'vertex', x: 4, y: 0, z: 2, v: 0 })).toBe(false);

    sm.dispose();
    sm2.dispose();
    fake.dispose();
  });
});

describe('Map3DStateMachine — owner dimming, group vision, zero-source player & viewer cap', () => {
  it('switches cleanly between owner all, owner dim, and owner groupVision culling', () => {
    const fake = createFakeDrawing();
    const sm = new Map3DStateMachine({
      map: makeMap({ enableGroupVision: true }),
      uid: 'owner-1',
      sendChanges: vi.fn().mockResolvedValue(undefined),
      drawing: fake.drawing,
    });

    const hero = makeToken('hero', { kind: 'cell', x: 0, y: 0, z: 0 }, { colour: 0 });
    const enemy = makeToken('enemy', { kind: 'cell', x: 4, y: 0, z: 0 }, { colour: 2 });
    sm.applyIncomingChanges(
      makeBaseChanges([
        createToken3DAdd(hero),
        createToken3DAdd(enemy),
      ])
    );

    // 1. Owner in Show whole map + no token selected -> losMode 'all', all tokens present
    expect(fake.lastSnapshot?.losMode).toBe('all');
    expect(fake.lastSnapshot?.viewers).toEqual([]);
    expect(fake.lastSnapshot?.tokens).toHaveLength(2);
    expect(sm.snapshot.hasAnyVisibleSource).toBe(true);

    // 2. Owner in Show whole map + token selected -> losMode 'dim', all tokens remain visible
    sm.selectTokens(['hero']);
    expect(fake.lastSnapshot?.losMode).toBe('dim');
    expect(fake.lastSnapshot?.viewers).toHaveLength(1);
    expect(fake.lastSnapshot?.tokens).toHaveLength(2);

    // 3. Owner in Group vision -> losMode 'los' (true player-eye preview!)
    sm.clearSelection();
    sm.setVisionMode('groupVision', new Set([0]));
    expect(fake.lastSnapshot?.losMode).toBe('los');
    expect(fake.lastSnapshot?.viewers).toHaveLength(1);

    // 4. Owner in Group vision with no matching colours -> empty viewer list & hasAnyVisibleSource === false
    sm.setVisionMode('groupVision', new Set([9]));
    expect(fake.lastSnapshot?.losMode).toBe('los');
    expect(fake.lastSnapshot?.viewers).toEqual([]);
    expect(sm.snapshot.hasAnyVisibleSource).toBe(false);

    // 5. Group vision drag expansion: selecting 'hero' (colour 0) widens to same-colour ally while dragging
    const ally = makeToken('ally', { kind: 'cell', x: 1, y: 0, z: 0 }, { colour: 0 });
    sm.applyIncomingChanges({
      v: CHANGES_3D_VERSION,
      chs: [createToken3DAdd(ally)],
      incremental: true,
      resync: false,
      user: 'owner-1',
    });
    sm.selectTokens(['hero']);
    expect(fake.lastSnapshot?.viewers).toHaveLength(1);
    sm.setDragInProgress(true);
    expect(fake.lastSnapshot?.viewers).toHaveLength(2);
    sm.setDragInProgress(false);
    expect(fake.lastSnapshot?.viewers).toHaveLength(1);

    sm.dispose();
    fake.dispose();
  });

  it('handles player with zero assigned tokens (Review Focus #5)', () => {
    const fake = createFakeDrawing();
    const sm = new Map3DStateMachine({
      map: makeMap({ ffa: false, enableGroupVision: false }),
      uid: 'player-zero',
      sendChanges: vi.fn().mockResolvedValue(undefined),
      drawing: fake.drawing,
    });
    const enemy = makeToken('enemy', { kind: 'cell', x: 0, y: 0, z: 0 }, { players: ['other'] });
    sm.applyIncomingChanges(
      makeBaseChanges([
        createToken3DAdd(enemy),
      ])
    );

    expect(sm.snapshot.seeEverything).toBe(false);
    expect(sm.snapshot.selectableTokenIds.size).toBe(0);
    expect(sm.snapshot.hasAnyVisibleSource).toBe(false);
    expect(sm.getActiveViewerEyes()).toEqual([]);
    expect(fake.lastSnapshot?.losMode).toBe('los');
    expect(fake.lastSnapshot?.viewers).toEqual([]);
    expect(sm.canPlayerMoveTokenTo(enemy, { kind: 'cell', x: 1, y: 0, z: 0 })).toBe(false);

    sm.dispose();
    fake.dispose();
  });

  it('prioritizes selected tokens first and caps active viewers at 8 closest to camera target', () => {
    const fake = createFakeDrawing();
    fake.cameraController.setTarget(0.5, 0.5, 0.5);

    const sm = new Map3DStateMachine({
      map: makeMap({ enableGroupVision: true }),
      uid: 'owner-1',
      sendChanges: vi.fn().mockResolvedValue(undefined),
      drawing: fake.drawing,
    });

    // Add 12 tokens at increasing X distance from origin (0..11)
    const tokens = Array.from({ length: 12 }, (_, i) =>
      makeToken(`t${i}`, { kind: 'cell', x: i * 2, y: 0, z: 0 }, { colour: 0 })
    );
    sm.applyIncomingChanges(makeBaseChanges(tokens.map(createToken3DAdd)));
    sm.setVisionMode('groupVision', new Set([0]));

    // Without selection: closest 8 (t0..t7)
    const eyesNoSel = sm.getActiveViewerEyes();
    expect(eyesNoSel).toHaveLength(8);
    expect(eyesNoSel.map((e) => e.x)).toEqual([0.5, 2.5, 4.5, 6.5, 8.5, 10.5, 12.5, 14.5]);

    // Select the farthest two tokens (t10, t11) and enable dragInProgress so group vision expands
    sm.selectTokens(['t10', 't11']);
    sm.setDragInProgress(true);
    const eyesWithSel = sm.getActiveViewerEyes();
    expect(eyesWithSel).toHaveLength(8);
    // Selected tokens t10, t11 MUST take the first 2 slots, then closest 6 (t0..t5)
    expect(eyesWithSel[0]).toEqual(getToken3DEyeWorldPosition('square3d', tokens[10].anchor, 1));
    expect(eyesWithSel[1]).toEqual(getToken3DEyeWorldPosition('square3d', tokens[11].anchor, 1));
    expect(eyesWithSel.slice(2).map((e) => e.x)).toEqual([0.5, 2.5, 4.5, 6.5, 8.5, 10.5]);

    sm.dispose();
    fake.dispose();
  });

  it('reconciles character info from setPlayers, derives group vision colours by characterId, and enforces userPolicy object cap', async () => {
    const sendChanges = vi.fn().mockResolvedValue(undefined);
    const onError = vi.fn();
    const policy: IUserPolicy = {
      adventures: 1,
      images: 0,
      maps: 1,
      players: 4,
      objects: 2,
      objectsWarning: 1,
    };
    const fake = createFakeDrawing();
    const sm = new Map3DStateMachine({
      map: makeMap({ ffa: false, enableGroupVision: true }),
      uid: 'player-1',
      userPolicy: policy,
      sendChanges,
      drawing: fake.drawing,
      onError,
    });

    const players: IPlayer[] = [
      {
        id: 'adv-1',
        name: 'Adv',
        description: '',
        owner: 'owner-1',
        ownerName: 'GM',
        imagePath: '',
        playerId: 'player-1',
        playerName: 'Alice',
        allowed: true,
        characters: [{ id: 'char-1', name: 'Aria', text: 'ARI', sprites: [] }],
      },
    ];
    sm.setPlayers(players);

    // Base change with 2 objects (at cap) succeeds even with characterId ownership
    const hero = makeToken('h1', { kind: 'cell', x: 0, y: 0, z: 0 }, { characterId: 'char-1', colour: 3, text: 'OLD' });
    const ally = makeToken('a1', { kind: 'cell', x: 5, y: 0, z: 0 }, { colour: 3, text: 'ALY' });
    expect(sm.applyIncomingChanges(makeBaseChanges([createToken3DAdd(hero), createToken3DAdd(ally)]))).toBe(true);

    // Character text/name reconciled
    const heroInput = fake.lastSnapshot?.tokens.find((t) => t.id === 'h1');
    expect(heroInput?.text).toBe('ARI');
    expect(heroInput?.name).toBe('Aria');
    // Group vision picks both colour-3 tokens via char-1 ownership
    expect(fake.lastSnapshot?.viewers).toHaveLength(2);

    // Object cap prevents adding a 3rd object via submitChanges
    await sm.submitChanges([createFace3DAdd({ position: { x: 1, y: 0, z: 1, face: 'f0' }, colour: 0, kind: 'solid' })]);
    expect(sendChanges).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);

    // Incoming server incrementals from a higher-tier owner MUST still apply beyond the viewer's cap (2)
    expect(
      sm.applyIncomingChanges({
        v: CHANGES_3D_VERSION,
        chs: [createFace3DAdd({ position: { x: 1, y: 0, z: 1, face: 'f0' }, colour: 0, kind: 'solid' })],
        incremental: true,
        resync: false,
        user: 'owner-1',
      })
    ).toBe(true);
    expect(sm.snapshot.objectCount).toBe(3);

    sm.dispose();
    fake.dispose();
  });

  it('pushes updated top-8 viewer snapshots on panCamera() and resetView() when >8 viewers exist', () => {
    const fake = createFakeDrawing();
    fake.cameraController.applyConfig({
      mode: 'diablo-persp',
      fov: 32,
      pitchDeg: 50,
      yawDeg: 0,
      zoom: 16,
      target: { x: 0.5, y: 0.5, z: 0.5 },
    });

    const sm = new Map3DStateMachine({
      map: makeMap({ enableGroupVision: true }),
      uid: 'owner-1',
      sendChanges: vi.fn().mockResolvedValue(undefined),
      drawing: fake.drawing,
    });

    const tokens = Array.from({ length: 12 }, (_, i) =>
      makeToken(`t${i}`, { kind: 'cell', x: i * 2, y: 0, z: 0 }, { colour: 0 })
    );
    sm.applyIncomingChanges(makeBaseChanges(tokens.map(createToken3DAdd)));
    sm.setVisionMode('groupVision', new Set([0]));
    const snapsBeforePan = fake.snapshots.length;
    expect(fake.lastSnapshot?.viewers.map((v) => v.anchor.x)).toEqual([0, 2, 4, 6, 8, 10, 12, 14]);

    // Pan strongly along +X so camera target shifts toward t11 (x=22)
    sm.panCamera(-800, 0);
    expect(fake.snapshots.length).toBeGreaterThan(snapsBeforePan);
    const pannedViewerXs = fake.lastSnapshot?.viewers.map((v) => v.anchor.x) ?? [];
    expect(pannedViewerXs).toContain(22);
    expect(pannedViewerXs).not.toContain(0);
    expect(fake.lastSnapshot?.viewers.map((v) => getToken3DEyeWorldPosition('square3d', v.anchor, v.size))).toEqual(
      sm.getActiveViewerEyes()
    );

    // resetView() snaps camera target back and refreshes GPU viewer snapshot to match CPU eyes
    const snapsBeforeReset = fake.snapshots.length;
    sm.resetView('t0');
    expect(fake.snapshots.length).toBeGreaterThan(snapsBeforeReset);
    expect(fake.lastSnapshot?.viewers.map((v) => v.anchor.x)).toEqual([0, 2, 4, 6, 8, 10, 12, 14]);
    expect(fake.lastSnapshot?.viewers.map((v) => getToken3DEyeWorldPosition('square3d', v.anchor, v.size))).toEqual(
      sm.getActiveViewerEyes()
    );

    sm.dispose();
    fake.dispose();
  });

  it('resolves character portrait URLs from ICharacter.sprites and clears in-flight entry on empty completion', async () => {
    const fake = createFakeDrawing();
    let shouldEmitEmpty = true;
    const lookupToken = vi.fn((props: ITokenProperties) => {
      if (shouldEmitEmpty) {
        return EMPTY;
      }
      expect(props.sprites).toEqual([{ source: 'hero-sprite', geometry: 'square' }]);
      return of({
        sheet: { sprites: ['hero-sprite'], supersededBy: '', free: true, geometry: 'square' },
        path: 'sprites/sheet-1.png',
        position: 0,
        character: undefined,
      });
    });
    const spriteManager: ISpriteManager = {
      adventureId: 'adv-1',
      lookupCharacter: () => EMPTY,
      lookupSprite: () => EMPTY,
      lookupToken: lookupToken as unknown as ISpriteManager['lookupToken'],
      dispose: () => undefined,
    };
    const resolveImageUrl = vi.fn().mockResolvedValue('https://cdn.example/sheet-1.png');

    const sm = new Map3DStateMachine({
      map: makeMap(),
      uid: 'owner-1',
      sendChanges: vi.fn().mockResolvedValue(undefined),
      drawing: fake.drawing,
      spriteManager,
      resolveImageUrl,
    });

    sm.setPlayers([
      {
        id: 'adv-1',
        name: 'Adv',
        description: '',
        owner: 'owner-1',
        ownerName: 'GM',
        imagePath: '',
        playerId: 'player-1',
        playerName: 'Alice',
        allowed: true,
        characters: [
          {
            id: 'char-hero',
            name: 'Aria',
            text: 'ARI',
            sprites: [{ source: 'hero-sprite', geometry: 'square' }],
          },
        ],
      },
    ]);

    // First lookup completes EMPTY -> must NOT strand _spriteUrlInFlight
    sm.applyIncomingChanges(
      makeBaseChanges([
        createToken3DAdd(
          makeToken('h1', { kind: 'cell', x: 0, y: 0, z: 0 }, { characterId: 'char-hero', sprites: [] })
        ),
      ])
    );
    expect(lookupToken).toHaveBeenCalledTimes(1);
    expect(resolveImageUrl).not.toHaveBeenCalled();

    // Second pass after spritesheet arrives succeeds using ICharacter.sprites
    shouldEmitEmpty = false;
    sm.setPlayers([
      {
        id: 'adv-1',
        name: 'Adv',
        description: '',
        owner: 'owner-1',
        ownerName: 'GM',
        imagePath: '',
        playerId: 'player-1',
        playerName: 'Alice',
        allowed: true,
        characters: [
          {
            id: 'char-hero',
            name: 'Aria',
            text: 'ARI',
            sprites: [{ source: 'hero-sprite', geometry: 'square' }],
          },
        ],
      },
    ]);
    await Promise.resolve();
    await Promise.resolve();
    expect(lookupToken).toHaveBeenCalledTimes(2);
    expect(resolveImageUrl).toHaveBeenCalledWith('sprites/sheet-1.png');
    expect(fake.lastSnapshot?.tokens.find((t) => t.id === 'h1')?.spriteUrl).toBe(
      'https://cdn.example/sheet-1.png'
    );

    sm.dispose();
    fake.dispose();
  });

  it('emits state$ snapshots and clears tracker state cleanly on clearTracker()', () => {
    const fake = createFakeDrawing();
    const sm = new Map3DStateMachine({
      map: makeMap(),
      uid: 'owner-1',
      sendChanges: vi.fn().mockResolvedValue(undefined),
      drawing: fake.drawing,
    });
    const snapshots: Map3DStateSnapshot[] = [];
    const sub = sm.state$.subscribe((s) => snapshots.push(s));

    sm.applyIncomingChanges(makeBaseChanges([createToken3DAdd(makeToken('t1', { kind: 'cell', x: 0, y: 0, z: 0 }))]));
    sm.selectTokens(['t1']);
    expect(snapshots.at(-1)?.objectCount).toBe(1);
    expect(snapshots.at(-1)?.selectedTokenIds).toEqual(['t1']);

    sm.clearTracker();
    expect(snapshots.at(-1)?.objectCount).toBe(0);
    expect(snapshots.at(-1)?.selectedTokenIds).toEqual([]);

    sub.unsubscribe();
    sm.dispose();
    fake.dispose();
  });
});

describe('Map3DUi — 2D-matched mouse & keyboard bindings', () => {
  function setupUi(opts: { owner?: boolean; cameraMode?: CameraMode3D } = {}) {
    const fake = createFakeDrawing();
    const sendChanges = vi.fn().mockResolvedValue(undefined);
    const sm = new Map3DStateMachine({
      map: makeMap(),
      uid: opts.owner === false ? 'player-1' : 'owner-1',
      sendChanges,
      drawing: fake.drawing,
    });
    if (opts.cameraMode) {
      sm.setCameraMode(opts.cameraMode);
    }

    let uiState!: Map3DUiState;
    const ui = new Map3DUi({
      stateMachine: sm,
      setState: (s) => {
        uiState = s;
      },
      onError: vi.fn(),
    });
    uiState = ui.getState();

    return {
      fake,
      sm,
      ui,
      sendChanges,
      getState: () => uiState,
    };
  }

  it('pans on LMB drag over empty space, rotates on Ctrl+LMB and Middle-mouse, and never pans/rotates on RMB', () => {
    const { fake, ui, getState, sm } = setupUi();
    const initialTarget = fake.cameraController.target.clone();
    const initialYaw = fake.cameraController.yawDeg;
    const initialPitch = fake.cameraController.pitchDeg;

    // 1. LMB drag on empty space -> Pan
    ui.mouseDown({ clientX: 400, clientY: 300, button: 0, shiftKey: false, ctrlKey: false });
    expect(getState().isDraggingView).toBe(true);
    ui.mouseMove({ clientX: 460, clientY: 330, button: 0, shiftKey: false, ctrlKey: false });
    expect(fake.cameraController.target.distanceTo(initialTarget)).toBeGreaterThan(0.1);
    ui.mouseUp({ clientX: 460, clientY: 330, button: 0, shiftKey: false, ctrlKey: false });
    expect(getState().isDraggingView).toBe(false);

    // 2. Ctrl+LMB drag -> Rotate (yaw + pitch in diablo-persp)
    const afterPanTarget = fake.cameraController.target.clone();
    ui.mouseDown({ clientX: 400, clientY: 300, button: 0, shiftKey: false, ctrlKey: true });
    expect(getState().isDraggingView).toBe(true);
    ui.mouseMove({ clientX: 450, clientY: 340, button: 0, shiftKey: false, ctrlKey: true });
    expect(fake.cameraController.yawDeg).not.toBeCloseTo(initialYaw, 3);
    expect(fake.cameraController.pitchDeg).not.toBeCloseTo(initialPitch, 3);
    expect(fake.cameraController.target.distanceTo(afterPanTarget)).toBeCloseTo(0, 6);
    ui.mouseUp({ clientX: 450, clientY: 340, button: 0, shiftKey: false, ctrlKey: true });

    // 3. Middle-mouse drag (button 1) -> Rotate
    const yawBeforeMid = fake.cameraController.yawDeg;
    ui.mouseDown({ clientX: 400, clientY: 300, button: 1, shiftKey: false, ctrlKey: false });
    expect(getState().isDraggingView).toBe(true);
    ui.mouseMove({ clientX: 340, clientY: 300, button: 1, shiftKey: false, ctrlKey: false });
    expect(fake.cameraController.yawDeg).not.toBeCloseTo(yawBeforeMid, 3);
    ui.mouseUp({ clientX: 340, clientY: 300, button: 1, shiftKey: false, ctrlKey: false });
    expect(getState().isDraggingView).toBe(false);

    // 4. RMB (button 2) NEVER starts pan/rotate; contextMenu opens menu
    const yawBeforeRmb = fake.cameraController.yawDeg;
    const targetBeforeRmb = fake.cameraController.target.clone();
    ui.mouseDown({ clientX: 400, clientY: 300, button: 2, shiftKey: false, ctrlKey: false });
    expect(getState().isDraggingView).toBe(false);
    ui.mouseMove({ clientX: 480, clientY: 360, button: 2, shiftKey: false, ctrlKey: false });
    expect(fake.cameraController.yawDeg).toBeCloseTo(yawBeforeRmb, 6);
    expect(fake.cameraController.target.distanceTo(targetBeforeRmb)).toBeCloseTo(0, 6);
    ui.contextMenu({ clientX: 400, clientY: 300, button: 2, shiftKey: false, ctrlKey: false });
    expect(getState().showContextMenu).toBe(true);
    expect(getState().isDraggingView).toBe(false);

    // 5. Top-down mode rotates yaw only (pitch stays fixed)
    sm.setCameraMode('top-down');
    const topPitch = fake.cameraController.pitchDeg;
    const topYaw = fake.cameraController.yawDeg;
    ui.mouseDown({ clientX: 400, clientY: 300, button: 1, shiftKey: false, ctrlKey: false });
    ui.mouseMove({ clientX: 460, clientY: 380, button: 1, shiftKey: false, ctrlKey: false });
    expect(fake.cameraController.yawDeg).not.toBeCloseTo(topYaw, 3);
    expect(fake.cameraController.pitchDeg).toBeCloseTo(topPitch, 6);
    ui.mouseUp({ clientX: 460, clientY: 380, button: 1, shiftKey: false, ctrlKey: false });

    sm.dispose();
    fake.dispose();
  });

  it('supports Shift+LMB marquee box multi-select, scroll zoom, PageUp/PageDown activeY, hotkeys, Delete & Arrow jog/pan', async () => {
    const { fake, sm, ui, getState, sendChanges } = setupUi();
    const rect = fake.drawing.getViewportRect()!;
    const t1 = makeToken('t1', { kind: 'cell', x: 0, y: 0, z: 0 });
    const t2 = makeToken('t2', { kind: 'cell', x: 1, y: 0, z: 0 });
    sm.applyIncomingChanges(makeBaseChanges([createToken3DAdd(t1), createToken3DAdd(t2)]));

    const ov1 = projectTokenToOverlay(fake.cameraController.activeCamera, rect, 'square3d', t1);
    const ov2 = projectTokenToOverlay(fake.cameraController.activeCamera, rect, 'square3d', t2);
    fake.emitOverlays([ov1, ov2]);

    // Shift+LMB drag creates marquee rect and selects both tokens
    const minX = Math.min(ov1.screenX, ov2.screenX) - 20;
    const minY = Math.min(ov1.screenY, ov2.screenY) - 20;
    const maxX = Math.max(ov1.screenX, ov2.screenX) + 20;
    const maxY = Math.max(ov1.screenY, ov2.screenY) + 20;
    ui.mouseDown({ clientX: minX, clientY: minY, button: 0, shiftKey: true, ctrlKey: false });
    expect(getState().isDraggingView).toBe(false);
    ui.mouseMove({ clientX: maxX, clientY: maxY, button: 0, shiftKey: true, ctrlKey: false });
    expect(fake.lastSnapshot?.marqueeRect).toBeTruthy();
    expect(sm.snapshot.selectedTokenIds.sort()).toEqual(['t1', 't2']);
    ui.mouseUp({ clientX: maxX, clientY: maxY, button: 0, shiftKey: true, ctrlKey: false });
    expect(fake.lastSnapshot?.marqueeRect).toBeNull();

    // Delete opens token deletion modal for selected tokens
    ui.keyUp({ key: 'Delete' }, true);
    expect(getState().showTokenDeletion).toBe(true);
    expect(getState().tokensToDelete.map((t) => t.id).sort()).toEqual(['t1', 't2']);
    ui.modalClose();

    // PageUp / PageDown step activeY
    ui.keyDown({ key: 'PageUp' });
    expect(getState().activeY).toBe(1);
    expect(sm.snapshot.activeY).toBe(1);
    ui.keyDown({ key: 'PageDown' });
    expect(getState().activeY).toBe(0);
    expect(sm.snapshot.activeY).toBe(0);

    // Edit mode hotkeys
    ui.keyUp({ key: 'w' }, true);
    expect(getState().editMode).toBe('wall');
    ui.keyUp({ key: 'f' }, true);
    expect(getState().editMode).toBe('floor');
    ui.keyUp({ key: 't' }, true);
    expect(getState().editMode).toBe('token');
    ui.keyUp({ key: 'c' }, true);
    expect(getState().editMode).toBe('characterToken');
    ui.keyUp({ key: 's' }, true);
    expect(getState().editMode).toBe('select');
    // 'n' no longer switches to a notes mode on 3D maps
    ui.keyUp({ key: 'n' }, true);
    expect(getState().editMode).toBe('select');
    // Non-owner cannot enter wall mode
    ui.keyUp({ key: 'w' }, false);
    expect(getState().editMode).toBe('select');

    // Scroll wheel zooms camera
    const zoomBefore = fake.cameraController.zoom;
    ui.wheel({ deltaY: 120 });
    expect(fake.cameraController.zoom).toBeGreaterThan(zoomBefore);

    // Arrow key jogs selected token on X-Z: ArrowRight into t2 at (1,0,0) is blocked; ArrowLeft moves to (-1,0,0)
    sm.selectTokens(['t1']);
    sendChanges.mockClear();
    ui.keyDown({ key: 'ArrowRight' });
    expect(sendChanges).not.toHaveBeenCalled();
    ui.keyDown({ key: 'ArrowLeft' });
    expect(sendChanges).toHaveBeenCalledWith('adv-1', 'map-1', [
      {
        kind: 'tokenMove',
        tokenId: 't1',
        oldAnchor: { kind: 'cell', x: 0, y: 0, z: 0 },
        newAnchor: { kind: 'cell', x: -1, y: 0, z: 0 },
      },
    ]);

    // Escape clears selection
    ui.keyDown({ key: 'Escape' });
    expect(sm.snapshot.selectedTokenIds).toEqual([]);

    // Arrow key with no selection pans camera
    const targetBeforeArrow = fake.cameraController.target.clone();
    ui.keyDown({ key: 'ArrowRight' });
    expect(fake.cameraController.target.distanceTo(targetBeforeArrow)).toBeGreaterThan(0.01);

    // 'O' resets view
    ui.keyUp({ key: 'O' }, true);
    expect(fake.cameraController.zoom).toBeCloseTo(16, 4);

    // Direct token drag moves token on mouseUp
    const startClient = projectWorldToClient(fake.cameraController.activeCamera, rect, { x: 0.5, y: 0.5, z: 0.5 });
    const destClient = projectWorldToClient(fake.cameraController.activeCamera, rect, { x: 0.5, y: 0.04, z: 2.5 });
    fake.emitOverlays([
      projectTokenToOverlay(fake.cameraController.activeCamera, rect, 'square3d', t1),
    ]);
    sendChanges.mockClear();
    ui.mouseDown({ clientX: startClient.clientX, clientY: startClient.clientY, button: 0, shiftKey: false, ctrlKey: false });
    expect(getState().isDraggingView).toBe(false);
    ui.mouseMove({ clientX: destClient.clientX, clientY: destClient.clientY, button: 0, shiftKey: false, ctrlKey: false });
    expect(fake.lastSnapshot?.dragPreview?.tokens).toHaveLength(1);
    ui.mouseUp({ clientX: destClient.clientX, clientY: destClient.clientY, button: 0, shiftKey: false, ctrlKey: false });
    expect(sendChanges).toHaveBeenCalledTimes(1);
    await Promise.resolve();

    sm.dispose();
    fake.dispose();
  });

  it('commits drag-and-drop onto a group-vision ally-lit cell on mouseUp and guards modifier hotkeys / modal contextMenu', async () => {
    const fake = createFakeDrawing();
    const sendChanges = vi.fn().mockResolvedValue(undefined);
    const onError = vi.fn();
    const sm = new Map3DStateMachine({
      map: makeMap({ ffa: false, enableGroupVision: true }),
      uid: 'player-1',
      sendChanges,
      drawing: fake.drawing,
      onError,
    });
    let uiState!: Map3DUiState;
    const ui = new Map3DUi({
      stateMachine: sm,
      setState: (s) => {
        uiState = s;
      },
      onError,
    });
    uiState = ui.getState();

    const hero = makeToken('hero', { kind: 'cell', x: 0, y: 0, z: 0 }, { players: ['player-1'], colour: 0 });
    const ally = makeToken('ally', { kind: 'cell', x: 5, y: 0, z: 0 }, { players: ['player-2'], colour: 0 });
    const wallFaces = [-6, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6].flatMap((z) => [
      createFace3DAdd({ position: { x: 2, y: 0, z, face: 'f0' }, colour: 1, kind: 'solid' }),
      createFace3DAdd({ position: { x: 2, y: 1, z, face: 'f0' }, colour: 1, kind: 'solid' }),
    ]);
    sm.applyIncomingChanges(
      makeBaseChanges([...wallFaces, createToken3DAdd(hero), createToken3DAdd(ally)])
    );

    // Center camera between hero (x=0) and ally-lit cell (x=4)
    fake.cameraController.setTarget(2.5, 0.5, 0.5);
    const rect = fake.drawing.getViewportRect()!;
    fake.emitOverlays([
      projectTokenToOverlay(fake.cameraController.activeCamera, rect, 'square3d', hero, true, false),
    ]);

    // Stationary selected hero cannot see (4, 0, 0) behind the wall at X=2
    sm.selectTokens(['hero']);
    expect(sm.canPlayerMoveTokenTo(hero, { kind: 'cell', x: 4, y: 0, z: 0 })).toBe(false);

    // Drag hero to (4, 0, 0) which IS lit by same-colour ally at (5, 0, 0) during dragInProgress
    const startClient = projectWorldToClient(fake.cameraController.activeCamera, rect, { x: 0.5, y: 0.5, z: 0.5 });
    const destClient = projectWorldToClient(fake.cameraController.activeCamera, rect, { x: 4.5, y: 0.04, z: 0.5 });
    ui.mouseDown({ clientX: startClient.clientX, clientY: startClient.clientY, button: 0, shiftKey: false, ctrlKey: false });
    ui.mouseMove({ clientX: destClient.clientX, clientY: destClient.clientY, button: 0, shiftKey: false, ctrlKey: false });
    expect(fake.lastSnapshot?.dragPreview?.tokens?.[0]?.valid).toBe(true);
    ui.mouseUp({ clientX: destClient.clientX, clientY: destClient.clientY, button: 0, shiftKey: false, ctrlKey: false });
    expect(sendChanges).toHaveBeenCalledWith('adv-1', 'map-1', [
      {
        kind: 'tokenMove',
        tokenId: 'hero',
        oldAnchor: { kind: 'cell', x: 0, y: 0, z: 0 },
        newAnchor: { kind: 'cell', x: 4, y: 0, z: 0 },
      },
    ]);
    expect(onError).not.toHaveBeenCalled();

    // Modifier combos ignore single-letter edit-mode hotkeys
    ui.keyUp({ key: 'w', ctrlKey: true }, true);
    expect(uiState.editMode).toBe('select');
    ui.keyUp({ key: 'f', metaKey: true }, true);
    expect(uiState.editMode).toBe('select');
    ui.keyUp({ key: 't', altKey: true }, true);
    expect(uiState.editMode).toBe('select');

    // contextMenu is ignored when an editor modal is open
    ui.openSettingsModal();
    expect(uiState.showSettingsModal).toBe(true);
    ui.contextMenu({ clientX: 200, clientY: 200, button: 2, shiftKey: false, ctrlKey: false });
    expect(uiState.showContextMenu).toBe(false);

    await Promise.resolve();
    sm.dispose();
    fake.dispose();
  });

  it('cancelDrag() clears isDraggingView, dragInProgress, and drag previews mid-pan and mid-tokenMove without clearing selection', () => {
    const fake = createFakeDrawing();
    const sm = new Map3DStateMachine({
      map: makeMap({ enableGroupVision: true }),
      uid: 'player-1',
      sendChanges: vi.fn().mockResolvedValue(undefined),
      drawing: fake.drawing,
    });
    let uiState!: Map3DUiState;
    const ui = new Map3DUi({
      stateMachine: sm,
      setState: (s) => {
        uiState = s;
      },
      onError: vi.fn(),
    });
    uiState = ui.getState();

    // Mid-pan cancel stops dragging and prevents subsequent mouseMove from panning
    ui.mouseDown({ clientX: 400, clientY: 300, button: 0, shiftKey: false, ctrlKey: false });
    expect(uiState.isDraggingView).toBe(true);
    ui.cancelDrag();
    expect(uiState.isDraggingView).toBe(false);
    const targetAfterCancel = fake.cameraController.target.clone();
    ui.mouseMove({ clientX: 520, clientY: 380, button: 0, shiftKey: false, ctrlKey: false });
    expect(fake.cameraController.target.distanceTo(targetAfterCancel)).toBeCloseTo(0, 6);

    // Mid-tokenMove cancel clears dragInProgress and dragPreview while preserving selection & editMode
    const hero = makeToken('hero', { kind: 'cell', x: 0, y: 0, z: 0 }, { players: ['player-1'], colour: 0 });
    const ally = makeToken('ally', { kind: 'cell', x: 5, y: 0, z: 0 }, { players: ['player-2'], colour: 0 });
    const wallFaces = [-6, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6].flatMap((z) => [
      createFace3DAdd({ position: { x: 2, y: 0, z, face: 'f0' }, colour: 1, kind: 'solid' }),
      createFace3DAdd({ position: { x: 2, y: 1, z, face: 'f0' }, colour: 1, kind: 'solid' }),
    ]);
    sm.applyIncomingChanges(
      makeBaseChanges([...wallFaces, createToken3DAdd(hero), createToken3DAdd(ally)])
    );
    fake.cameraController.setTarget(2.5, 0.5, 0.5);
    const rect = fake.drawing.getViewportRect()!;
    fake.emitOverlays([
      projectTokenToOverlay(fake.cameraController.activeCamera, rect, 'square3d', hero, true, false),
    ]);
    sm.selectTokens(['hero']);
    const startClient = projectWorldToClient(fake.cameraController.activeCamera, rect, { x: 0.5, y: 0.5, z: 0.5 });
    const destClient = projectWorldToClient(fake.cameraController.activeCamera, rect, { x: 4.5, y: 0.04, z: 0.5 });
    ui.mouseDown({ clientX: startClient.clientX, clientY: startClient.clientY, button: 0, shiftKey: false, ctrlKey: false });
    ui.mouseMove({ clientX: destClient.clientX, clientY: destClient.clientY, button: 0, shiftKey: false, ctrlKey: false });
    expect(fake.lastSnapshot?.dragPreview?.tokens?.length).toBe(1);
    expect(fake.lastSnapshot?.viewers.length).toBe(2);

    ui.cancelDrag();
    expect(uiState.isDraggingView).toBe(false);
    expect(uiState.editMode).toBe('select');
    expect(sm.selectedTokenIds).toEqual(['hero']);
    expect(fake.lastSnapshot?.dragPreview).toBeNull();
    expect(fake.lastSnapshot?.viewers.length).toBe(1);

    // targetCell() updates activeY, moves target, and emits state
    sm.targetCell({ x: 3, y: 2, z: -1 });
    expect(sm.activeY).toBe(2);
    expect(fake.cameraController.target.x).toBeCloseTo(3.5, 5);
    expect(fake.cameraController.target.y).toBeCloseTo(2.5, 5);
    expect(fake.cameraController.target.z).toBeCloseTo(-0.5, 5);

    sm.dispose();
    fake.dispose();
  });

  it('filterVisibleTokensForLos3D checks all occupied cells for multi-cell enemies, omits culled enemies, and fails closed', () => {
    // Wall sits at x = 3.0 (cell 3's f0 face), spanning z in [-2, 2) and y in [0, 3)
    const placements: FacePlacement3D[] = [];
    for (let z = -2; z <= 1; z++) {
      for (let y = 0; y <= 2; y++) {
        placements.push({ coord: { x: 3, y, z }, channel: 'f0', occupancy: 1, colourIndex: 1 });
      }
    }
    const grid = new OccupancyGrid3D(
      'square3d',
      true,
      { x: -4, y: -1, z: -4 },
      { x: 8, y: 4, z: 8 },
      placements
    );
    try {
      const viewerEye = getToken3DEyeWorldPosition(
        'square3d',
        { kind: 'cell', x: 0, y: 0, z: 0 },
        1
      );
      const viewer: Drawing3DTokenInput = {
        id: 'hero',
        anchor: { kind: 'cell', x: 0, y: 0, z: 0 },
        size: 1,
        colour: 0,
        text: 'H',
        isViewer: true,
      };
      const ownedHidden: Drawing3DTokenInput = {
        id: 'pet',
        anchor: { kind: 'cell', x: 5, y: 0, z: 0 },
        size: 1,
        colour: 0,
        text: 'P',
        owned: true,
      };
      // Size-2 enemy anchored at vertex (5,0,1) occupies x in [4,5], y in [0,1], z in [0,1] -> completely behind wall
      const hiddenBig: Drawing3DTokenInput = {
        id: 'hidden-ogre',
        anchor: { kind: 'vertex', x: 5, y: 0, z: 1, v: 0 },
        size: 2,
        colour: 2,
        text: 'HO',
      };
      // Size-2 enemy anchored at vertex (4,0,2) occupies x in [3,4], y in [0,1], z in [1,2]:
      // anchor world center (4, y, 2) is occluded by the wall at x=3, z<2, while cell (3,0,2) peeks around z=2!
      const peekingBig: Drawing3DTokenInput = {
        id: 'peeking-ogre',
        anchor: { kind: 'vertex', x: 4, y: 0, z: 2, v: 0 },
        size: 2,
        colour: 2,
        text: 'PO',
      };
      const tokens = [viewer, ownedHidden, hiddenBig, peekingBig];

      const strictResult = filterVisibleTokensForLos3D({
        gridType: 'square3d',
        tokens,
        losMode: 'los',
        occupancyGrid: grid,
        viewerEyes: [viewerEye],
      });
      expect(strictResult.map((t) => t.id)).toEqual(['hero', 'pet', 'peeking-ogre']);

      // Fails closed when zero viewer eyes or null occupancy grid exist, keeping only viewer/owned tokens
      expect(
        filterVisibleTokensForLos3D({
          gridType: 'square3d',
          tokens,
          losMode: 'los',
          occupancyGrid: grid,
          viewerEyes: [],
        }).map((t) => t.id)
      ).toEqual(['hero', 'pet']);
      expect(
        filterVisibleTokensForLos3D({
          gridType: 'square3d',
          tokens,
          losMode: 'los',
          occupancyGrid: null,
          viewerEyes: [viewerEye],
        }).map((t) => t.id)
      ).toEqual(['hero', 'pet']);

      // Non-strict modes ('dim' and 'all') keep all tokens
      expect(
        filterVisibleTokensForLos3D({
          gridType: 'square3d',
          tokens,
          losMode: 'dim',
          occupancyGrid: grid,
          viewerEyes: [],
        }).map((t) => t.id)
      ).toEqual(['hero', 'pet', 'hidden-ogre', 'peeking-ogre']);
      expect(
        filterVisibleTokensForLos3D({
          gridType: 'square3d',
          tokens,
          losMode: 'all',
          occupancyGrid: null,
          viewerEyes: [],
        }).map((t) => t.id)
      ).toEqual(['hero', 'pet', 'hidden-ogre', 'peeking-ogre']);
    } finally {
      grid.dispose();
    }
  });

  it('setPreviewState uses fast syncPreview path without invoking full syncScene', () => {
    const fake = createFakeDrawing();
    const sm = new Map3DStateMachine({
      map: makeMap(),
      uid: 'owner-1',
      sendChanges: vi.fn().mockResolvedValue(undefined),
      drawing: fake.drawing,
    });
    const syncCountBefore = fake.snapshots.length;
    const hover: Drawing3DPreviewState = {
      floors: [{ x: 1, y: 0, z: 2 }],
      colour: 3,
    };
    const marquee: Drawing3DMarqueeRect = { left: 10, top: 20, width: 100, height: 80 };

    sm.setPreviewState(hover, null, marquee);
    expect(fake.snapshots.length).toBe(syncCountBefore);
    expect(fake.previewCalls).toEqual([{ hoverPreview: hover, dragPreview: null, marqueeRect: marquee }]);

    sm.setPreviewState(null, null, null);
    expect(fake.snapshots.length).toBe(syncCountBefore);
    expect(fake.previewCalls).toHaveLength(2);

    sm.dispose();
    fake.dispose();
  });

  it('resetView updates activeY to token.anchor.y (or 0 when resetting to origin), rejects floor in buildWallChanges, and guards delete/PageUp', () => {
    const sendChanges = vi.fn().mockResolvedValue(undefined);
    const fake = createFakeDrawing();
    const sm = new Map3DStateMachine({
      map: makeMap({ ffa: true }),
      uid: 'owner-1',
      sendChanges,
      drawing: fake.drawing,
    });
    const upperTok = makeToken('upper', { kind: 'cell', x: 2, y: 2, z: -1 }, { players: ['owner-1'] });
    sm.applyIncomingChanges(
      makeBaseChanges([
        createFace3DAdd({ position: { x: 2, y: 2, z: -1, face: 'floor' }, colour: 0, kind: 'solid' }),
        createToken3DAdd(upperTok),
      ])
    );

    sm.setActiveY(0);
    expect(sm.activeY).toBe(0);
    sm.resetView('upper');
    expect(sm.activeY).toBe(2);
    expect(sm.snapshot.activeY).toBe(2);
    expect(fake.lastSnapshot?.activeY).toBe(2);
    expect(fake.cameraController.target.y).toBeCloseTo(2.5, 5);

    // Resetting with no token as owner (non-viewer lock) restores activeY = 0
    sm.resetView();
    expect(sm.activeY).toBe(0);
    expect(sm.snapshot.activeY).toBe(0);
    expect(fake.lastSnapshot?.activeY).toBe(0);

    // buildWallChanges rejects 'floor' faces
    const floorWallChanges = sm.buildWallChanges(
      [
        { x: 0, y: 0, z: 0, face: 'floor' },
        { x: 0, y: 0, z: 0, face: 'f0' },
      ],
      1
    );
    expect(floorWallChanges).toHaveLength(1);
    expect(floorWallChanges[0]).toMatchObject({
      kind: 'faceAdd',
      feature: { position: { face: 'f0' } },
    });

    // PageUp/PageDown ignored while dragging, and non-owner cannot delete tokens
    const playerFake = createFakeDrawing();
    const playerSend = vi.fn().mockResolvedValue(undefined);
    const playerSm = new Map3DStateMachine({
      map: makeMap({ ffa: false }),
      uid: 'player-1',
      sendChanges: playerSend,
      drawing: playerFake.drawing,
    });
    const enemy = makeToken('enemy', { kind: 'cell', x: 4, y: 0, z: 0 }, { players: ['other'] });
    const mine = makeToken('mine', { kind: 'cell', x: 0, y: 0, z: 0 }, { players: ['player-1'] });
    playerSm.applyIncomingChanges(makeBaseChanges([createToken3DAdd(enemy), createToken3DAdd(mine)]));
    const snapTokens = playerFake.lastSnapshot?.tokens ?? [];
    expect(snapTokens.find((t) => t.id === 'mine')?.owned).toBe(true);
    expect(snapTokens.find((t) => t.id === 'enemy')?.owned).toBe(false);
    expect(snapTokens.find((t) => t.id === 'enemy')?.selectable).toBe(false);

    let uiState!: Map3DUiState;
    const ui = new Map3DUi({
      stateMachine: playerSm,
      setState: (s) => {
        uiState = s;
      },
      onError: vi.fn(),
    });
    uiState = ui.getState();

    // Start view pan drag -> PageUp / PageDown should be ignored
    ui.mouseDown({ clientX: 400, clientY: 300, button: 0, shiftKey: false, ctrlKey: false });
    expect(uiState.isDraggingView).toBe(true);
    ui.keyDown({ key: 'PageUp' }, false);
    ui.keyDown({ key: 'PageDown' }, false);
    expect(playerSm.activeY).toBe(0);
    expect(uiState.activeY).toBe(0);
    ui.cancelDrag();

    // deleteToken & confirmTokenDeletion are no-ops for non-owners
    playerSm.selectTokens(['mine']);
    ui.editToken(mine);
    ui.deleteToken();
    expect(playerSend).not.toHaveBeenCalled();

    ui.keyUp({ key: 'Delete' }, true);
    expect(uiState.showTokenDeletion).toBe(true);
    ui.confirmTokenDeletion();
    expect(playerSend).not.toHaveBeenCalled();
    expect(uiState.showTokenDeletion).toBe(false);

    playerSm.dispose();
    playerFake.dispose();
    sm.dispose();
    fake.dispose();
  });

  it('hides active-Y wireframe grid for non-owner/non-FFA players and enables it for owners & FFA', () => {
    const ownerFake = createFakeDrawing();
    const ownerSm = new Map3DStateMachine({
      map: makeMap({ ffa: false }),
      uid: 'owner-1',
      sendChanges: vi.fn().mockResolvedValue(undefined),
      drawing: ownerFake.drawing,
    });
    ownerSm.applyIncomingChanges(makeBaseChanges([]));
    expect(ownerFake.lastSnapshot?.showActiveYGrid).toBe(true);

    const playerFake = createFakeDrawing();
    const playerSm = new Map3DStateMachine({
      map: makeMap({ ffa: false }),
      uid: 'player-1',
      sendChanges: vi.fn().mockResolvedValue(undefined),
      drawing: playerFake.drawing,
    });
    playerSm.applyIncomingChanges(makeBaseChanges([]));
    expect(playerFake.lastSnapshot?.showActiveYGrid).toBe(false);

    const ffaFake = createFakeDrawing();
    const ffaSm = new Map3DStateMachine({
      map: makeMap({ ffa: true }),
      uid: 'player-1',
      sendChanges: vi.fn().mockResolvedValue(undefined),
      drawing: ffaFake.drawing,
    });
    ffaSm.applyIncomingChanges(makeBaseChanges([]));
    expect(ffaFake.lastSnapshot?.showActiveYGrid).toBe(true);

    ownerSm.dispose();
    ownerFake.dispose();
    playerSm.dispose();
    playerFake.dispose();
    ffaSm.dispose();
    ffaFake.dispose();
  });

  it('flashes red error instead of panning when clicking an unselectable token, and selects without moving on a short click', () => {
    const fake = createFakeDrawing();
    const sendChanges = vi.fn().mockResolvedValue(undefined);
    const sm = new Map3DStateMachine({
      map: makeMap({ ffa: false }),
      uid: 'player-1',
      sendChanges,
      drawing: fake.drawing,
    });
    const mine = makeToken('mine', { kind: 'cell', x: 0, y: 0, z: 0 }, { players: ['player-1'] });
    const enemy = makeToken('enemy', { kind: 'cell', x: 2, y: 0, z: 0 }, { players: ['owner-1'] });
    sm.applyIncomingChanges(makeBaseChanges([createToken3DAdd(mine), createToken3DAdd(enemy)]));

    fake.emitOverlays([
      {
        id: 'mine',
        name: 'mine',
        text: 'M',
        colour: 0,
        screenX: 400,
        screenY: 300,
        radiusPx: 22,
        visible: true,
        selectable: true,
        selected: false,
      },
      {
        id: 'enemy',
        name: 'enemy',
        text: 'E',
        colour: 1,
        screenX: 520,
        screenY: 300,
        radiusPx: 22,
        visible: true,
        selectable: false,
        selected: false,
      },
    ]);

    let uiState!: Map3DUiState;
    const ui = new Map3DUi({
      stateMachine: sm,
      setState: (s) => {
        uiState = s;
      },
      onError: vi.fn(),
    });
    uiState = ui.getState();

    // Clicking unselectable enemy flashes error and does NOT start camera pan
    const startTarget = { ...fake.cameraController.target };
    ui.mouseDown({ clientX: 520, clientY: 300, button: 0, shiftKey: false, ctrlKey: false });
    expect(fake.errorFlashes).toEqual(['enemy']);
    expect(uiState.isDraggingView).toBe(false);
    ui.mouseMove({ clientX: 560, clientY: 320, button: 0, shiftKey: false, ctrlKey: false });
    expect(fake.cameraController.target.x).toBeCloseTo(startTarget.x, 5);
    expect(fake.cameraController.target.z).toBeCloseTo(startTarget.z, 5);
    ui.mouseUp({ clientX: 560, clientY: 320, button: 0, shiftKey: false, ctrlKey: false });

    // Short click (<5px tremor) on selectable token selects it WITHOUT moving or calling sendChanges
    ui.mouseDown({ clientX: 400, clientY: 300, button: 0, shiftKey: false, ctrlKey: false });
    ui.mouseMove({ clientX: 402, clientY: 301, button: 0, shiftKey: false, ctrlKey: false });
    ui.mouseUp({ clientX: 402, clientY: 301, button: 0, shiftKey: false, ctrlKey: false });
    expect(sm.selectedTokenIds).toEqual(['mine']);
    expect(sendChanges).not.toHaveBeenCalled();

    sm.dispose();
    fake.dispose();
  });

  it('centers camera and updates activeY on token drop while preserving user zoom & yaw', () => {
    const fake = createFakeDrawing();
    const sendChanges = vi.fn().mockResolvedValue(undefined);
    const sm = new Map3DStateMachine({
      map: makeMap({ ffa: false }),
      uid: 'owner-1',
      sendChanges,
      drawing: fake.drawing,
    });
    const tok = makeToken('hero', { kind: 'cell', x: 0, y: 0, z: 0 }, { players: ['owner-1'] });
    // Place balcony at (-2, 1, 0) behind target so it is un-stippled from yaw = 75° (+X/+Z camera)
    sm.applyIncomingChanges(
      makeBaseChanges([
        createFace3DAdd({ position: { x: -2, y: 1, z: 0, face: 'floor' }, colour: 0, kind: 'solid' }),
        createToken3DAdd(tok),
      ])
    );

    // Customize user zoom & yaw before moving token
    fake.cameraController.applyConfig({
      mode: 'diablo-persp',
      fov: 32,
      pitchDeg: 48,
      yawDeg: 75,
      zoom: 22,
      target: { x: 0.5, y: 0.5, z: 0.5 },
    });

    const project = (x: number, y: number, z: number) => {
      const v = new THREE.Vector3(x, y, z).project(fake.cameraController.activeCamera);
      return { x: (v.x * 0.5 + 0.5) * 800, y: (-v.y * 0.5 + 0.5) * 600 };
    };
    const startPx = project(0.5, 0.65, 0.5);
    const balconyPx = project(-1.5, 1.04, 0.5);

    fake.emitOverlays([
      {
        id: 'hero',
        name: 'hero',
        text: 'H',
        colour: 0,
        screenX: startPx.x,
        screenY: startPx.y,
        radiusPx: 22,
        visible: true,
        selectable: true,
        selected: false,
      },
    ]);

    let uiState!: Map3DUiState;
    const ui = new Map3DUi({
      stateMachine: sm,
      setState: (s) => {
        uiState = s;
      },
      onError: vi.fn(),
    });
    uiState = ui.getState();

    ui.mouseDown({ clientX: startPx.x, clientY: startPx.y, button: 0, shiftKey: false, ctrlKey: false });
    ui.mouseMove({ clientX: balconyPx.x, clientY: balconyPx.y, button: 0, shiftKey: false, ctrlKey: false });
    ui.mouseUp({ clientX: balconyPx.x, clientY: balconyPx.y, button: 0, shiftKey: false, ctrlKey: false });

    expect(sendChanges).toHaveBeenCalledTimes(1);
    expect(sm.activeY).toBe(1);
    expect(uiState.activeY).toBe(1);
    expect(fake.focusTargetCalls).toEqual([{ target: { x: -1.5, y: 1.5, z: 0.5 }, activeY: 1 }]);
    expect(fake.cameraController.zoom).toBe(22);
    expect(fake.cameraController.yawDeg).toBe(75);

    sm.dispose();
    fake.dispose();
  });

  it('keeps wall hover preview robust across toolbar leave/enter, colour/height/Y updates, and drag release', () => {
    const fake = createFakeDrawing();
    const sendChanges = vi.fn().mockResolvedValue(undefined);
    const sm = new Map3DStateMachine({
      map: makeMap({ ffa: false }),
      uid: 'owner-1',
      sendChanges,
      drawing: fake.drawing,
    });

    let uiState!: Map3DUiState;
    const ui = new Map3DUi({
      stateMachine: sm,
      setState: (s) => {
        uiState = s;
      },
      onError: vi.fn(),
    });
    uiState = ui.getState();

    // Pointer already on canvas before switching to wall mode via hotkey -> highlight appears immediately
    ui.mouseMove({ clientX: 400, clientY: 300, button: 0, shiftKey: false, ctrlKey: false });
    ui.setEditMode('wall');
    expect(uiState.editMode).toBe('wall');
    expect(fake.lastSnapshot?.hoverPreview?.walls).toHaveLength(1);
    expect(fake.lastSnapshot?.hoverPreview?.walls?.[0].colour).toBe(0);

    // Changing colour and wall height immediately refreshes the hover preview
    ui.setSelectedColour(3);
    expect(fake.lastSnapshot?.hoverPreview?.walls?.[0].colour).toBe(3);
    ui.setWallHeight(3);
    expect(fake.lastSnapshot?.hoverPreview?.walls).toHaveLength(3);

    // Stepping activeY refreshes the preview on the new Y plane
    ui.keyDown({ key: 'PageUp' });
    expect(fake.lastSnapshot?.hoverPreview?.walls?.map((w) => w.face.y)).toEqual([1, 2, 3]);

    // Leaving canvas (e.g. hovering toolbar or outside browser viewport) clears stale hover,
    // and changing colour while off-canvas + re-entering immediately restores it with new colour
    ui.mouseLeave();
    expect(fake.lastSnapshot?.hoverPreview).toBeNull();
    ui.setSelectedColour(5);
    expect(fake.lastSnapshot?.hoverPreview).toBeNull();
    ui.mouseEnter({ clientX: 410, clientY: 305, button: 0, shiftKey: false, ctrlKey: false });
    expect(fake.lastSnapshot?.hoverPreview?.walls).toHaveLength(3);
    expect(fake.lastSnapshot?.hoverPreview?.walls?.[0].colour).toBe(5);

    // Finishing a wall drag keeps the hover highlight active immediately on mouseUp
    ui.mouseDown({ clientX: 410, clientY: 305, button: 0, shiftKey: false, ctrlKey: false });
    ui.mouseUp({ clientX: 410, clientY: 305, button: 0, shiftKey: false, ctrlKey: false });
    expect(fake.lastSnapshot?.dragPreview).toBeNull();
    expect(fake.lastSnapshot?.hoverPreview?.walls).toHaveLength(3);

    // Switching back to select mode clears the hover highlight
    ui.setEditMode('select');
    expect(fake.lastSnapshot?.hoverPreview).toBeNull();

    sm.dispose();
    fake.dispose();
  });

  it('uses pitch-black scene background in strict LoS mode so hidden floor holes never leak', () => {
    expect(resolveSceneBackgroundHex3D('los')).toBe('#000000');
    expect(resolveSceneBackgroundHex3D('all')).toBe('#0c101a');
    expect(resolveSceneBackgroundHex3D('dim')).toBe('#0c101a');
  });

  it('supports left-hand 3D editing keybindings (Q/E, Z/X, [/], 1-6, D/`, V) and prevents eraser colour fallthrough', () => {
    const fake = createFakeDrawing();
    const sm = new Map3DStateMachine({
      map: makeMap({ ffa: false }),
      uid: 'owner-1',
      sendChanges: vi.fn().mockResolvedValue(undefined),
      drawing: fake.drawing,
    });
    let uiState!: Map3DUiState;
    const ui = new Map3DUi({
      stateMachine: sm,
      setState: (s) => {
        uiState = s;
      },
      onError: vi.fn(),
    });
    uiState = ui.getState();

    // Q / E step activeY down / up; Ctrl-modified keys are ignored
    ui.keyDown({ key: 'e' });
    expect(uiState.activeY).toBe(1);
    ui.keyDown({ key: 'q' });
    expect(uiState.activeY).toBe(0);
    ui.keyDown({ key: 'e', ctrlKey: true });
    expect(uiState.activeY).toBe(0);

    // V toggles Diablo Persp <-> Top-Down (ignoring key repeat)
    expect(sm.cameraMode).toBe('diablo-persp');
    ui.keyDown({ key: 'v' });
    expect(sm.cameraMode).toBe('top-down');
    ui.keyDown({ key: 'v', repeat: true });
    expect(sm.cameraMode).toBe('top-down');
    ui.keyDown({ key: 'v' });
    expect(sm.cameraMode).toBe('diablo-persp');

    // Wall mode: Z/X, [/], 1-6 clamp height to 1..6
    ui.mouseMove({ clientX: 400, clientY: 300, button: 0, shiftKey: false, ctrlKey: false });
    ui.setEditMode('wall');
    ui.keyDown({ key: 'x' });
    expect(uiState.wallHeight).toBe(2);
    ui.keyDown({ key: ']' });
    expect(uiState.wallHeight).toBe(3);
    ui.keyDown({ key: '6' });
    expect(uiState.wallHeight).toBe(6);
    ui.keyDown({ key: 'x' });
    expect(uiState.wallHeight).toBe(6);
    ui.keyDown({ key: 'z' });
    expect(uiState.wallHeight).toBe(5);
    ui.keyDown({ key: '[' });
    expect(uiState.wallHeight).toBe(4);
    ui.keyDown({ key: '1' });
    expect(uiState.wallHeight).toBe(1);
    ui.keyDown({ key: 'z' });
    expect(uiState.wallHeight).toBe(1);

    // Eraser toggle (D / `) defaults last paint colour to 0 and toggles cleanly
    expect(uiState.selectedColour).toBe(0);
    ui.keyDown({ key: 'd' });
    expect(uiState.selectedColour).toBe(-1);
    ui.keyDown({ key: 'd', repeat: true });
    expect(uiState.selectedColour).toBe(-1);
    ui.keyDown({ key: '`' });
    expect(uiState.selectedColour).toBe(0);

    // Selecting a custom colour, toggling eraser, then switching to token mode restores last paint colour (never -1!)
    ui.setSelectedColour(4);
    ui.keyDown({ key: 'd' });
    expect(uiState.selectedColour).toBe(-1);
    ui.setEditMode('token');
    expect(uiState.selectedColour).toBe(4);
    // Directly attempting to set -1 outside wall/floor mode is also rejected
    ui.setSelectedColour(-1);
    expect(uiState.selectedColour).toBe(4);

    // Floor mode: shares Z/X, [/], 1-5 (clamped to 1..5; 6 ignored) and Escape exits eraser safely
    ui.setEditMode('floor');
    ui.keyDown({ key: 'x' });
    expect(uiState.floorBrushSize).toBe(2);
    ui.keyDown({ key: '5' });
    expect(uiState.floorBrushSize).toBe(5);
    ui.keyDown({ key: '6' });
    expect(uiState.floorBrushSize).toBe(5);
    ui.keyDown({ key: '[' });
    expect(uiState.floorBrushSize).toBe(4);
    ui.keyDown({ key: 'd' });
    expect(uiState.selectedColour).toBe(-1);
    ui.keyDown({ key: 'Escape' });
    expect(uiState.editMode).toBe('select');
    expect(uiState.selectedColour).toBe(4);

    sm.dispose();
    fake.dispose();
  });

  it('does not treat toolbar radio/checkbox ToggleButton inputs as editable text targets', () => {
    const makeEl = (tagName: string, typeAttr: string | null = null, editable = false) => ({
      tagName,
      isContentEditable: editable,
      getAttribute: (name: string) => (name === 'type' ? typeAttr : null),
    });

    expect(isEditable3DEventTarget(makeEl('INPUT', 'radio'))).toBe(false);
    expect(isEditable3DEventTarget(makeEl('INPUT', 'checkbox'))).toBe(false);
    expect(isEditable3DEventTarget(makeEl('BUTTON'))).toBe(false);
    expect(isEditable3DEventTarget(makeEl('INPUT', 'text'))).toBe(true);
    expect(isEditable3DEventTarget(makeEl('INPUT', null))).toBe(true);
    expect(isEditable3DEventTarget(makeEl('INPUT', 'number'))).toBe(true);
    expect(isEditable3DEventTarget(makeEl('TEXTAREA'))).toBe(true);
    expect(isEditable3DEventTarget(makeEl('SELECT'))).toBe(true);
    expect(isEditable3DEventTarget(makeEl('DIV', null, true))).toBe(true);
  });
});

describe('3D placed lights & neutral grey Y=0 floor restore', () => {
  function makeLight(anchor: LightAnchor3D, colour = 2, radius = DEFAULT_LIGHT_RADIUS_3D): ILight3D {
    return { position: anchor, colour, radius };
  }

  function createEchoingSm(options: {
    map?: IAdventureIdentified<IMap>;
    uid?: string;
    fake?: FakeDrawingHandle;
  } = {}) {
    const fake = options.fake ?? createFakeDrawing();
    const uid = options.uid ?? 'owner-1';
    const submitted: Change3D[][] = [];
    let sm!: Map3DStateMachine;
    const sendChanges = vi.fn(async (_advId: string, _mapId: string, chs: Change3D[]) => {
      submitted.push(chs);
      sm.applyIncomingChanges({
        v: CHANGES_3D_VERSION,
        chs,
        incremental: true,
        resync: false,
        user: uid,
      });
    });
    sm = new Map3DStateMachine({
      map: options.map ?? makeMap({ options3d: { defaultFloor: true } }),
      uid,
      sendChanges,
      drawing: fake.drawing,
    });
    return { sm, fake, sendChanges, submitted };
  }

  it('placeLight, updateLight, and removeLight submit exact Change3D batches and sync Drawing3DSnapshot.lights', async () => {
    const { sm, fake, sendChanges, submitted } = createEchoingSm({
      map: makeMap({ options3d: { defaultFloor: true } }),
    });
    const wallFace = { x: 2, y: 0, z: 0, face: 'f0' as const };
    const anchor: LightAnchor3D = { face: wallFace, side: 1 };

    sm.applyIncomingChanges(
      makeBaseChanges([createFace3DAdd({ position: wallFace, colour: 1, kind: 'solid' })])
    );
    expect(sm.getLights()).toEqual([]);
    expect(fake.lastSnapshot?.lights).toEqual([]);

    // Default radius = DEFAULT_LIGHT_RADIUS_3D (8)
    sm.placeLight(anchor, 3);
    await Promise.resolve();
    expect(submitted[0]).toEqual([createLight3DAdd({ position: anchor, colour: 3, radius: DEFAULT_LIGHT_RADIUS_3D })]);
    expect(sm.getLight(anchor)).toEqual({ position: anchor, colour: 3, radius: DEFAULT_LIGHT_RADIUS_3D });
    expect(sm.getLights()).toEqual([{ position: anchor, colour: 3, radius: DEFAULT_LIGHT_RADIUS_3D }]);
    expect(fake.lastSnapshot?.lights).toEqual([{ position: anchor, colour: 3, radius: DEFAULT_LIGHT_RADIUS_3D }]);

    // Unchanged updateLight is a no-op
    sm.updateLight(anchor, 3, DEFAULT_LIGHT_RADIUS_3D);
    await Promise.resolve();
    expect(sendChanges).toHaveBeenCalledTimes(1);

    // Changed updateLight submits atomic [lightRemove, lightAdd]
    sm.updateLight(anchor, 5, 14);
    await Promise.resolve();
    expect(submitted[1]).toEqual([
      createLight3DRemove(anchor),
      createLight3DAdd({ position: anchor, colour: 5, radius: 14 }),
    ]);
    expect(sm.getLight(anchor)).toEqual({ position: anchor, colour: 5, radius: 14 });
    expect(fake.lastSnapshot?.lights).toEqual([{ position: anchor, colour: 5, radius: 14 }]);

    // setMap changing options3d preserves placed lights
    sm.setMap(makeMap({ options3d: { defaultFloor: false } }));
    expect(sm.getLight(anchor)).toEqual({ position: anchor, colour: 5, radius: 14 });
    sm.setMap(makeMap({ options3d: { defaultFloor: true } }));

    // removeLight submits [lightRemove] and clears snapshot
    sm.removeLight(anchor);
    await Promise.resolve();
    expect(submitted[2]).toEqual([createLight3DRemove(anchor)]);
    expect(sm.getLight(anchor)).toBeUndefined();
    expect(sm.getLights()).toEqual([]);
    expect(fake.lastSnapshot?.lights).toEqual([]);

    // Non-owner cannot place lights
    const player = createEchoingSm({
      map: makeMap({ ffa: false, options3d: { defaultFloor: true } }),
      uid: 'player-1',
    });
    player.sm.applyIncomingChanges(
      makeBaseChanges([createFace3DAdd({ position: wallFace, colour: 1, kind: 'solid' })])
    );
    player.sm.placeLight(anchor, 2);
    await Promise.resolve();
    expect(player.sendChanges).not.toHaveBeenCalled();

    player.sm.dispose();
    player.fake.dispose();
    sm.dispose();
    fake.dispose();
  });

  it('repainting a wall or floor that hosts lights preserves attached lights without emitting lightRemove (Review Focus #1)', () => {
    const fake = createFakeDrawing();
    const sm = new Map3DStateMachine({
      map: makeMap({ options3d: { defaultFloor: true } }),
      uid: 'owner-1',
      sendChanges: vi.fn().mockResolvedValue(undefined),
      drawing: fake.drawing,
    });
    const wallFace = { x: 2, y: 0, z: 0, face: 'f0' as const };
    const floorFace = { x: 1, y: 0, z: 0, face: 'floor' as const };
    const wallLightA = makeLight({ face: wallFace, side: 1 }, 1, 8);
    const wallLightB = makeLight({ face: wallFace, side: -1 }, 4, 12);
    const floorLight = makeLight({ face: floorFace, side: 1 }, 6, 10);

    sm.applyIncomingChanges(
      makeBaseChanges([
        createFace3DAdd({ position: wallFace, colour: 1, kind: 'solid' }),
        createFace3DAdd({ position: floorFace, colour: 2, kind: 'solid' }),
        createLight3DAdd(wallLightA),
        createLight3DAdd(wallLightB),
        createLight3DAdd(floorLight),
      ])
    );

    const wallRepaint = sm.buildWallChanges([wallFace], 4);
    expect(wallRepaint).toEqual([
      createFace3DRemove(wallFace),
      createFace3DAdd({ position: wallFace, colour: 4, kind: 'solid' }),
    ]);

    const floorRepaint = sm.buildFloorChanges([{ x: 1, y: 0, z: 0 }], 5);
    expect(floorRepaint).toEqual([
      createFace3DRemove(floorFace),
      createFace3DAdd({ position: floorFace, colour: 5, kind: 'solid' }),
    ]);

    // Restoring Y=0 coloured floor to implicit default via NEUTRAL_GREY_COLOUR_INDEX also keeps floor light intact
    const floorRestore = sm.buildFloorChanges([{ x: 1, y: 0, z: 0 }], NEUTRAL_GREY_COLOUR_INDEX);
    expect(floorRestore).toEqual([createFace3DRemove(floorFace)]);

    sm.applyIncomingChanges({
      v: CHANGES_3D_VERSION,
      chs: [...wallRepaint, ...floorRestore],
      incremental: true,
      resync: false,
      user: 'owner-1',
    });
    expect(sm.getLights()).toHaveLength(3);

    sm.dispose();
    fake.dispose();
  });

  it('erasing walls, Y=1 floors, or punching Y=0 holes prepends lightRemove for all attached lights atomically', () => {
    const fake = createFakeDrawing();
    const sm = new Map3DStateMachine({
      map: makeMap({ options3d: { defaultFloor: true } }),
      uid: 'owner-1',
      sendChanges: vi.fn().mockResolvedValue(undefined),
      drawing: fake.drawing,
    });
    const wallFace = { x: 2, y: 0, z: 0, face: 'f0' as const };
    const y0Floor = { x: 1, y: 0, z: 0, face: 'floor' as const };
    const y0Tinted = { x: 3, y: 0, z: 0, face: 'floor' as const };
    const y0Stranded = { x: 4, y: 0, z: 0, face: 'floor' as const };
    const y1Floor = { x: 1, y: 1, z: 0, face: 'floor' as const };

    sm.applyIncomingChanges(
      makeBaseChanges([
        createFace3DAdd({ position: wallFace, colour: 1, kind: 'solid' }),
        createFace3DAdd({ position: y0Tinted, colour: 2, kind: 'solid' }),
        createFace3DAdd({ position: y1Floor, colour: 3, kind: 'solid' }),
        createToken3DAdd(makeToken('guard', { kind: 'cell', x: 4, y: 0, z: 0 })),
        createLight3DAdd(makeLight({ face: wallFace, side: 1 }, 0, 8)),
        createLight3DAdd(makeLight({ face: wallFace, side: -1 }, 2, 6)),
        createLight3DAdd(makeLight({ face: y0Floor, side: 1 }, 3, 8)),
        createLight3DAdd(makeLight({ face: y0Tinted, side: 1 }, 4, 8)),
        createLight3DAdd(makeLight({ face: y0Stranded, side: 1 }, 5, 8)),
        createLight3DAdd(makeLight({ face: y1Floor, side: 1 }, 1, 8)),
        createLight3DAdd(makeLight({ face: y1Floor, side: -1 }, 6, 8)),
      ])
    );

    const wallErase = sm.buildWallChanges([wallFace], -1);
    expect(wallErase).toEqual([
      createLight3DRemove({ face: wallFace, side: 1 }),
      createLight3DRemove({ face: wallFace, side: -1 }),
      createFace3DRemove(wallFace),
    ]);

    const y0Hole = sm.buildFloorChanges([{ x: 1, y: 0, z: 0 }], -1);
    expect(y0Hole).toEqual([
      createLight3DRemove({ face: y0Floor, side: 1 }),
      createFace3DAdd({ position: y0Floor, colour: 0, kind: 'absent' }),
    ]);

    const y0TintedHole = sm.buildFloorChanges([{ x: 3, y: 0, z: 0 }], -1);
    expect(y0TintedHole).toEqual([
      createLight3DRemove({ face: y0Tinted, side: 1 }),
      createFace3DRemove(y0Tinted),
      createFace3DAdd({ position: y0Tinted, colour: 0, kind: 'absent' }),
    ]);

    const y1Erase = sm.buildFloorChanges([{ x: 1, y: 1, z: 0 }], -1);
    expect(y1Erase).toEqual([
      createLight3DRemove({ face: y1Floor, side: 1 }),
      createLight3DRemove({ face: y1Floor, side: -1 }),
      createFace3DRemove(y1Floor),
    ]);

    // Stranding a token rejects the whole floor erase including lightRemove
    expect(sm.buildFloorChanges([{ x: 4, y: 0, z: 0 }], -1)).toEqual([]);

    expect(
      sm.applyIncomingChanges({
        v: CHANGES_3D_VERSION,
        chs: [...wallErase, ...y0Hole, ...y0TintedHole, ...y1Erase],
        incremental: true,
        resync: false,
        user: 'owner-1',
      })
    ).toBe(true);
    // Only the light on y0Stranded remains (zero orphaned lights)
    expect(sm.getLights()).toEqual([makeLight({ face: y0Stranded, side: 1 }, 5, 8)]);

    sm.dispose();
    fake.dispose();
  });

  it('painting NEUTRAL_GREY_COLOUR_INDEX (6) restores Y=0 default floor on defaultFloor:true and paints solid elsewhere', () => {
    const fakeDefault = createFakeDrawing();
    const smDefault = new Map3DStateMachine({
      map: makeMap({ options3d: { defaultFloor: true } }),
      uid: 'owner-1',
      sendChanges: vi.fn().mockResolvedValue(undefined),
      drawing: fakeDefault.drawing,
    });
    const holeFace = { x: 1, y: 0, z: 0, face: 'floor' as const };
    const tintedFace = { x: 2, y: 0, z: 0, face: 'floor' as const };

    smDefault.applyIncomingChanges(
      makeBaseChanges([
        createFace3DAdd({ position: holeFace, colour: 0, kind: 'absent' }),
        createFace3DAdd({ position: tintedFace, colour: 4, kind: 'solid' }),
      ])
    );

    expect(NEUTRAL_GREY_COLOUR_INDEX).toBe(6);
    // Y=0 hole -> faceRemove restores default floor
    expect(smDefault.buildFloorChanges([{ x: 1, y: 0, z: 0 }], NEUTRAL_GREY_COLOUR_INDEX)).toEqual([
      createFace3DRemove(holeFace),
    ]);
    // Y=0 coloured tile -> faceRemove restores default floor
    expect(smDefault.buildFloorChanges([{ x: 2, y: 0, z: 0 }], NEUTRAL_GREY_COLOUR_INDEX)).toEqual([
      createFace3DRemove(tintedFace),
    ]);
    // Already implicit default Y=0 -> no-op
    expect(smDefault.buildFloorChanges([{ x: 5, y: 0, z: 0 }], NEUTRAL_GREY_COLOUR_INDEX)).toEqual([]);
    // Y=1 -> emits solid colour 6 tile
    expect(smDefault.buildFloorChanges([{ x: 1, y: 1, z: 0 }], NEUTRAL_GREY_COLOUR_INDEX)).toEqual([
      createFace3DAdd({
        position: { x: 1, y: 1, z: 0, face: 'floor' },
        colour: NEUTRAL_GREY_COLOUR_INDEX,
        kind: 'solid',
      }),
    ]);

    // On defaultFloor: false, Y=0 emits solid colour 6 tile
    const fakeNoDefault = createFakeDrawing();
    const smNoDefault = new Map3DStateMachine({
      map: makeMap({ options3d: { defaultFloor: false } }),
      uid: 'owner-1',
      sendChanges: vi.fn().mockResolvedValue(undefined),
      drawing: fakeNoDefault.drawing,
    });
    expect(smNoDefault.buildFloorChanges([{ x: 0, y: 0, z: 0 }], NEUTRAL_GREY_COLOUR_INDEX)).toEqual([
      createFace3DAdd({
        position: { x: 0, y: 0, z: 0, face: 'floor' },
        colour: NEUTRAL_GREY_COLOUR_INDEX,
        kind: 'solid',
      }),
    ]);

    smDefault.dispose();
    fakeDefault.dispose();
    smNoDefault.dispose();
    fakeNoDefault.dispose();
  });

  it('showLightXray is true only when seeEverything && editMode === light && visionMode !== groupVision (Review Focus #4)', () => {
    const owner = createEchoingSm({ map: makeMap({ ffa: false, options3d: { defaultFloor: true } }), uid: 'owner-1' });
    let ownerUiState!: Map3DUiState;
    const ownerUi = new Map3DUi({
      stateMachine: owner.sm,
      setState: (s) => {
        ownerUiState = s;
      },
    });
    ownerUiState = ownerUi.getState();

    expect(owner.fake.lastSnapshot?.showLightXray).toBe(false);

    // Owner enters 'light' mode -> true
    ownerUi.keyDown({ key: 'L' });
    expect(ownerUiState.editMode).toBe('light');
    expect(owner.fake.lastSnapshot?.showLightXray).toBe(true);

    // Switching into owner Group Vision mode -> strictly false
    owner.sm.setVisionMode('groupVision', new Set([0]));
    expect(owner.fake.lastSnapshot?.showLightXray).toBe(false);

    // Switching back to Show whole map while still in 'light' mode -> true
    owner.sm.setVisionMode('all', new Set([0]));
    expect(owner.fake.lastSnapshot?.showLightXray).toBe(true);

    // Switching away via setEditMode -> false
    ownerUi.setEditMode('wall');
    expect(owner.fake.lastSnapshot?.showLightXray).toBe(false);

    // Escape from 'light' mode -> false
    ownerUi.keyDown({ key: 'l' });
    expect(owner.fake.lastSnapshot?.showLightXray).toBe(true);
    ownerUi.keyDown({ key: 'Escape' });
    expect(ownerUiState.editMode).toBe('select');
    expect(owner.fake.lastSnapshot?.showLightXray).toBe(false);

    // Non-owner player: strictly false even if setShowLightXray(true) is called directly
    const player = createEchoingSm({ map: makeMap({ ffa: false, options3d: { defaultFloor: true } }), uid: 'player-1' });
    const playerUi = new Map3DUi({
      stateMachine: player.sm,
      setState: vi.fn(),
    });
    playerUi.keyDown({ key: 'L' });
    expect(playerUi.getState().editMode).toBe('select');
    expect(player.fake.lastSnapshot?.showLightXray).toBe(false);
    player.sm.setShowLightXray(true);
    expect(player.fake.lastSnapshot?.showLightXray).toBe(false);

    player.sm.dispose();
    player.fake.dispose();
    owner.sm.dispose();
    owner.fake.dispose();
  });

  it('Map3DUi light tool handles L hotkey, Shift live side flip, placement, edit modal, eraser, contextMenuLight, and select mode', async () => {
    const { sm, fake, submitted } = createEchoingSm({
      map: makeMap({ ffa: false, options3d: { defaultFloor: true } }),
      uid: 'owner-1',
    });
    // Place camera at a clear view of a solid floor at (0,0,0) and vertical wall at (0,0,0):f0 (x=0)
    fake.cameraController.applyConfig({
      mode: 'diablo-persp',
      fov: 32,
      pitchDeg: 45,
      yawDeg: 45,
      zoom: 12,
      target: { x: 0.5, y: 0.5, z: 0.5 },
    });
    const rect = fake.drawing.getViewportRect()!;
    const cam = fake.cameraController.activeCamera;

    const wallFace = { x: 0, y: 0, z: 0, face: 'f0' as const };
    sm.applyIncomingChanges(
      makeBaseChanges([createFace3DAdd({ position: wallFace, colour: 1, kind: 'solid' })])
    );

    let uiState!: Map3DUiState;
    const ui = new Map3DUi({
      stateMachine: sm,
      setState: (s) => {
        uiState = s;
      },
    });
    uiState = ui.getState();

    // Enter light mode with L and hover the front side of wall (0,0,0):f0
    const wallPx = projectWorldToClient(cam, rect, { x: 0, y: 0.5, z: 0.5 });
    ui.keyDown({ key: 'L' });
    expect(uiState.editMode).toBe('light');

    ui.setSelectedColour(3);
    ui.mouseMove({ clientX: wallPx.clientX, clientY: wallPx.clientY, button: 0, shiftKey: false, ctrlKey: false });
    const unflippedPreview = fake.lastSnapshot?.hoverPreview?.lights?.[0];
    expect(unflippedPreview).toBeDefined();
    expect(unflippedPreview?.anchor).toEqual({ face: wallFace, side: 1 });
    expect(unflippedPreview?.colour).toBe(3);

    // Pressing Shift immediately flips preview side; releasing Shift flips it back
    ui.keyDown({ key: 'Shift', shiftKey: true });
    expect(fake.lastSnapshot?.hoverPreview?.lights?.[0].anchor).toEqual({ face: wallFace, side: -1 });
    ui.keyUp({ key: 'Shift', shiftKey: false }, true);
    expect(fake.lastSnapshot?.hoverPreview?.lights?.[0].anchor).toEqual({ face: wallFace, side: 1 });

    // Click empty wall face -> places light with DEFAULT_LIGHT_RADIUS_3D (8)
    ui.mouseDown({ clientX: wallPx.clientX, clientY: wallPx.clientY, button: 0, shiftKey: false, ctrlKey: false });
    ui.mouseUp({ clientX: wallPx.clientX, clientY: wallPx.clientY, button: 0, shiftKey: false, ctrlKey: false });
    await Promise.resolve();
    const expectedAnchor: LightAnchor3D = { face: wallFace, side: 1 };
    expect(submitted[0]).toEqual([
      createLight3DAdd({ position: expectedAnchor, colour: 3, radius: DEFAULT_LIGHT_RADIUS_3D }),
    ]);

    // Click existing light in 'light' mode -> opens LightEditor3D with lightToEdit
    const lightWorld = getLight3DWorldPosition('square3d', expectedAnchor);
    const lightPx = projectWorldToClient(cam, rect, lightWorld);
    ui.mouseDown({ clientX: lightPx.clientX, clientY: lightPx.clientY, button: 0, shiftKey: false, ctrlKey: false });
    ui.mouseUp({ clientX: lightPx.clientX, clientY: lightPx.clientY, button: 0, shiftKey: false, ctrlKey: false });
    expect(uiState.showLightEditor).toBe(true);
    expect(uiState.lightToEdit).toEqual({ position: expectedAnchor, colour: 3, radius: DEFAULT_LIGHT_RADIUS_3D });

    // saveLightEdit updates the light and closes the editor while staying in 'light' mode
    ui.saveLightEdit(5, 16);
    await Promise.resolve();
    expect(uiState.showLightEditor).toBe(false);
    expect(uiState.lightToEdit).toBeUndefined();
    expect(uiState.editMode).toBe('light');
    expect(sm.getLight(expectedAnchor)).toEqual({ position: expectedAnchor, colour: 5, radius: 16 });

    // Right-click on existing light sets contextMenuLight
    ui.contextMenu({ clientX: lightPx.clientX, clientY: lightPx.clientY, button: 2, shiftKey: false, ctrlKey: false });
    expect(uiState.showContextMenu).toBe(true);
    expect(uiState.contextMenuLight).toEqual({ position: expectedAnchor, colour: 5, radius: 16 });

    // Switching to 'select' mode and clicking the light opens LightEditor3D for owner
    ui.setEditMode('select');
    ui.mouseDown({ clientX: lightPx.clientX, clientY: lightPx.clientY, button: 0, shiftKey: false, ctrlKey: false });
    ui.mouseUp({ clientX: lightPx.clientX, clientY: lightPx.clientY, button: 0, shiftKey: false, ctrlKey: false });
    expect(uiState.showLightEditor).toBe(true);
    expect(uiState.lightToEdit).toEqual({ position: expectedAnchor, colour: 5, radius: 16 });

    // deleteLightEdit removes the light and closes editor
    ui.deleteLightEdit();
    await Promise.resolve();
    expect(uiState.showLightEditor).toBe(false);
    expect(sm.getLight(expectedAnchor)).toBeUndefined();

    // Eraser in 'light' mode deletes existing light immediately on click, and eraser does not leak to 'select'
    sm.placeLight(expectedAnchor, 2, 9);
    await Promise.resolve();
    ui.setEditMode('light');
    ui.setSelectedColour(-1);
    expect(uiState.selectedColour).toBe(-1);
    ui.mouseDown({ clientX: lightPx.clientX, clientY: lightPx.clientY, button: 0, shiftKey: false, ctrlKey: false });
    await Promise.resolve();
    expect(sm.getLight(expectedAnchor)).toBeUndefined();
    expect(uiState.showLightEditor).toBe(false);
    ui.setEditMode('select');
    expect(uiState.selectedColour).toBeGreaterThanOrEqual(0);

    // Non-owner clicking an existing light in 'select' mode does NOT open LightEditor3D or populate contextMenuLight
    const player = createEchoingSm({
      map: makeMap({ ffa: false, options3d: { defaultFloor: true } }),
      uid: 'player-1',
    });
    player.fake.cameraController.applyConfig({
      mode: 'diablo-persp',
      fov: 32,
      pitchDeg: 45,
      yawDeg: 45,
      zoom: 12,
      target: { x: 0.5, y: 0.5, z: 0.5 },
    });
    player.sm.applyIncomingChanges(
      makeBaseChanges([
        createFace3DAdd({ position: wallFace, colour: 1, kind: 'solid' }),
        createLight3DAdd({ position: expectedAnchor, colour: 2, radius: 8 }),
      ])
    );
    let playerUiState!: Map3DUiState;
    const playerUi = new Map3DUi({
      stateMachine: player.sm,
      setState: (s) => {
        playerUiState = s;
      },
    });
    playerUiState = playerUi.getState();
    const pLightPx = projectWorldToClient(
      player.fake.cameraController.activeCamera,
      player.fake.drawing.getViewportRect()!,
      lightWorld
    );
    playerUi.mouseDown({ clientX: pLightPx.clientX, clientY: pLightPx.clientY, button: 0, shiftKey: false, ctrlKey: false });
    expect(playerUiState.showLightEditor).toBe(false);
    expect(playerUiState.lightToEdit).toBeUndefined();
    playerUi.contextMenu({ clientX: pLightPx.clientX, clientY: pLightPx.clientY, button: 2, shiftKey: false, ctrlKey: false });
    expect(playerUiState.contextMenuLight).toBeUndefined();

    player.sm.dispose();
    player.fake.dispose();
    sm.dispose();
    fake.dispose();
  });

  it('allows Shift-hover/Shift-click to target opposite wall side past a near-side light and opens editor on occupied anchors', async () => {
    const { sm, fake, submitted } = createEchoingSm({
      map: makeMap({ ffa: false, options3d: { defaultFloor: true } }),
      uid: 'owner-1',
    });
    fake.cameraController.applyConfig({
      mode: 'diablo-persp',
      fov: 32,
      pitchDeg: 45,
      yawDeg: 45,
      zoom: 12,
      target: { x: 0.5, y: 0.5, z: 0.5 },
    });
    const rect = fake.drawing.getViewportRect()!;
    const cam = fake.cameraController.activeCamera;
    const wallFace = { x: 0, y: 0, z: 0, face: 'f0' as const };
    const nearAnchor: LightAnchor3D = { face: wallFace, side: 1 };
    const farAnchor: LightAnchor3D = { face: wallFace, side: -1 };

    sm.applyIncomingChanges(
      makeBaseChanges([
        createFace3DAdd({ position: wallFace, colour: 1, kind: 'solid' }),
        createLight3DAdd({ position: nearAnchor, colour: 2, radius: DEFAULT_LIGHT_RADIUS_3D }),
      ])
    );

    let uiState!: Map3DUiState;
    const ui = new Map3DUi({
      stateMachine: sm,
      setState: (s) => {
        uiState = s;
      },
    });
    uiState = ui.getState();
    ui.setEditMode('light');
    ui.setSelectedColour(4);

    const nearLightPx = projectWorldToClient(
      cam,
      rect,
      getLight3DWorldPosition('square3d', nearAnchor)
    );

    // Without Shift, hovering the near-side light highlights the existing light
    ui.mouseMove({ clientX: nearLightPx.clientX, clientY: nearLightPx.clientY, button: 0, shiftKey: false, ctrlKey: false });
    expect(fake.lastSnapshot?.hoverPreview?.lights?.[0]).toEqual({
      anchor: nearAnchor,
      colour: 2,
      valid: true,
    });

    // Holding Shift bypasses the near-side light and previews placement on the opposite side
    ui.keyDown({ key: 'Shift', shiftKey: true });
    expect(fake.lastSnapshot?.hoverPreview?.lights?.[0]).toEqual({
      anchor: farAnchor,
      colour: 4,
      valid: true,
    });

    // Shift-clicking places the light on the opposite side instead of opening the near light editor
    ui.mouseDown({ clientX: nearLightPx.clientX, clientY: nearLightPx.clientY, button: 0, shiftKey: true, ctrlKey: false });
    await Promise.resolve();
    expect(uiState.showLightEditor).toBe(false);
    expect(submitted).toEqual([
      [createLight3DAdd({ position: farAnchor, colour: 4, radius: DEFAULT_LIGHT_RADIUS_3D })],
    ]);

    // Now that the opposite side is occupied, Shift-hover marks it invalid and Shift-click opens its editor
    ui.mouseMove({ clientX: nearLightPx.clientX, clientY: nearLightPx.clientY, button: 0, shiftKey: true, ctrlKey: false });
    expect(fake.lastSnapshot?.hoverPreview?.lights?.[0]).toEqual({
      anchor: farAnchor,
      colour: 4,
      valid: false,
    });
    ui.mouseDown({ clientX: nearLightPx.clientX, clientY: nearLightPx.clientY, button: 0, shiftKey: true, ctrlKey: false });
    await Promise.resolve();
    expect(uiState.showLightEditor).toBe(true);
    expect(uiState.lightToEdit).toEqual({ position: farAnchor, colour: 4, radius: DEFAULT_LIGHT_RADIUS_3D });
    expect(submitted).toHaveLength(1);
    ui.closeLightEditor();

    // Clicking the occupied wall surface outside both pick spheres also opens the editor for that anchor
    ui.keyUp({ key: 'Shift', shiftKey: false }, true);
    const wallCornerPx = projectWorldToClient(cam, rect, { x: 0, y: 0.95, z: 0.1 });
    ui.mouseDown({ clientX: wallCornerPx.clientX, clientY: wallCornerPx.clientY, button: 0, shiftKey: false, ctrlKey: false });
    await Promise.resolve();
    expect(uiState.showLightEditor).toBe(true);
    expect(uiState.lightToEdit).toEqual({ position: nearAnchor, colour: 2, radius: DEFAULT_LIGHT_RADIUS_3D });
    expect(submitted).toHaveLength(1);

    sm.dispose();
    fake.dispose();
  });

  it('gates occluded light picking out of Group Vision mode and scopes brush keys away from light mode', async () => {
    const { sm, fake } = createEchoingSm({
      map: makeMap({ ffa: false, options3d: { defaultFloor: true } }),
      uid: 'owner-1',
    });
    fake.cameraController.applyConfig({
      mode: 'diablo-persp',
      fov: 32,
      pitchDeg: 45,
      yawDeg: 45,
      zoom: 12,
      target: { x: 0.5, y: 0.5, z: 0.5 },
    });
    const rect = fake.drawing.getViewportRect()!;
    const cam = fake.cameraController.activeCamera;
    const wallFace = { x: 0, y: 0, z: 0, face: 'f0' as const };
    const occludedAnchor: LightAnchor3D = { face: wallFace, side: -1 };
    const nearAnchor: LightAnchor3D = { face: wallFace, side: 1 };

    sm.applyIncomingChanges(
      makeBaseChanges([
        createFace3DAdd({ position: wallFace, colour: 1, kind: 'solid' }),
        createLight3DAdd({ position: occludedAnchor, colour: 5, radius: 10 }),
      ])
    );

    let uiState!: Map3DUiState;
    const ui = new Map3DUi({
      stateMachine: sm,
      setState: (s) => {
        uiState = s;
      },
    });
    uiState = ui.getState();
    ui.setEditMode('light');
    ui.setSelectedColour(3);

    const occludedPx = projectWorldToClient(
      cam,
      rect,
      getLight3DWorldPosition('square3d', occludedAnchor)
    );

    // Outside Group Vision in 'light' mode, occluded light is interactive via X-ray
    ui.mouseMove({ clientX: occludedPx.clientX, clientY: occludedPx.clientY, button: 0, shiftKey: false, ctrlKey: false });
    expect(fake.lastSnapshot?.hoverPreview?.lights?.[0].anchor).toEqual(occludedAnchor);
    ui.contextMenu({ clientX: occludedPx.clientX, clientY: occludedPx.clientY, button: 2, shiftKey: false, ctrlKey: false });
    expect(uiState.contextMenuLight?.position).toEqual(occludedAnchor);

    // Entering Group Vision clamps allowOccluded off for hover, click, erase, and context menu
    sm.setVisionMode('groupVision', new Set([0]));
    expect(sm.isLosStrict()).toBe(true);

    ui.mouseMove({ clientX: occludedPx.clientX, clientY: occludedPx.clientY, button: 0, shiftKey: false, ctrlKey: false });
    expect(fake.lastSnapshot?.hoverPreview?.lights?.[0].anchor).toEqual(nearAnchor);

    ui.contextMenu({ clientX: occludedPx.clientX, clientY: occludedPx.clientY, button: 2, shiftKey: false, ctrlKey: false });
    expect(uiState.contextMenuLight).toBeUndefined();

    // Eraser click does not delete the occluded light
    ui.setSelectedColour(-1);
    ui.mouseDown({ clientX: occludedPx.clientX, clientY: occludedPx.clientY, button: 0, shiftKey: false, ctrlKey: false });
    await Promise.resolve();
    expect(sm.getLight(occludedAnchor)).toBeDefined();

    // Brush-size shortcuts (x/]/z/[) are not swallowed in 'light' mode
    for (const key of ['x', ']', 'z', '[']) {
      const preventDefault = vi.fn();
      ui.keyDown({ key, preventDefault });
      expect(preventDefault).not.toHaveBeenCalled();
    }
    expect(uiState.wallHeight).toBe(1);
    expect(uiState.floorBrushSize).toBe(1);

    sm.dispose();
    fake.dispose();
  });

  it('contextMenu exposes Add light anchor on solid faces and saves a new light via addLight + saveLightEdit (#476)', async () => {
    const { sm, fake, submitted } = createEchoingSm({
      map: makeMap({ ffa: false, options3d: { defaultFloor: true } }),
      uid: 'owner-1',
    });
    fake.cameraController.applyConfig({
      mode: 'diablo-persp',
      fov: 32,
      pitchDeg: 45,
      yawDeg: 45,
      zoom: 12,
      target: { x: 0.5, y: 0.5, z: 0.5 },
    });
    const rect = fake.drawing.getViewportRect()!;
    const cam = fake.cameraController.activeCamera;

    let uiState!: Map3DUiState;
    const ui = new Map3DUi({
      stateMachine: sm,
      setState: (s) => {
        uiState = s;
      },
    });
    uiState = ui.getState();

    // Right-click on the Y=0 default floor at (0, 0, 0)
    const floorPx = projectWorldToClient(cam, rect, { x: 0.5, y: 0, z: 0.5 });
    ui.contextMenu({ clientX: floorPx.clientX, clientY: floorPx.clientY, button: 2, shiftKey: false, ctrlKey: false });
    expect(uiState.showContextMenu).toBe(true);
    expect(uiState.contextMenuLight).toBeUndefined();
    expect(uiState.contextMenuLightAnchor).toEqual({
      face: { x: 0, y: 0, z: 0, face: 'floor' },
      side: 1,
    });

    // Clicking "Add light" opens LightEditor3D for a new light and saves it at that anchor
    ui.addLight();
    expect(uiState.showContextMenu).toBe(false);
    expect(uiState.showLightEditor).toBe(true);
    expect(uiState.lightToEdit).toBeUndefined();

    ui.saveLightEdit(4, 12);
    await Promise.resolve();
    expect(uiState.showLightEditor).toBe(false);
    expect(submitted).toEqual([
      [
        createLight3DAdd({
          position: { face: { x: 0, y: 0, z: 0, face: 'floor' }, side: 1 },
          colour: 4,
          radius: 12,
        }),
      ],
    ]);

    // Right-clicking the same floor cell now resolves the existing light (Edit light, not Add light)
    ui.contextMenu({ clientX: floorPx.clientX, clientY: floorPx.clientY, button: 2, shiftKey: false, ctrlKey: false });
    expect(uiState.contextMenuLight).toEqual({
      position: { face: { x: 0, y: 0, z: 0, face: 'floor' }, side: 1 },
      colour: 4,
      radius: 12,
    });
    expect(uiState.contextMenuLightAnchor).toBeUndefined();

    // When defaultFloor is disabled and there is no solid face under the cursor, neither Add nor Edit light is offered
    sm.setMap(makeMap({ ffa: false, options3d: { defaultFloor: false } }));
    const emptyFloorPx = projectWorldToClient(cam, rect, { x: 2.5, y: 0, z: 2.5 });
    ui.contextMenu({ clientX: emptyFloorPx.clientX, clientY: emptyFloorPx.clientY, button: 2, shiftKey: false, ctrlKey: false });
    expect(uiState.contextMenuLight).toBeUndefined();
    expect(uiState.contextMenuLightAnchor).toBeUndefined();

    sm.dispose();
    fake.dispose();
  });

  it('resetView cycles through all assigned tokens for a player across Y levels and updates selection when active (#478)', () => {
    const fake = createFakeDrawing();
    const sm = new Map3DStateMachine({
      map: makeMap({ ffa: false, options3d: { defaultFloor: true } }),
      uid: 'player-1',
      sendChanges: vi.fn().mockResolvedValue(undefined),
      drawing: fake.drawing,
    });
    const tokA = makeToken('tok-a', { kind: 'cell', x: 1, y: 0, z: 1 }, { players: ['player-1'] });
    const tokB = makeToken('tok-b', { kind: 'cell', x: 12, y: 2, z: -5 }, { players: ['player-1'] });
    const tokC = makeToken('tok-c', { kind: 'cell', x: -8, y: 0, z: 7 }, { players: ['player-1'] });
    const other = makeToken('tok-other', { kind: 'cell', x: 4, y: 0, z: 4 }, { players: ['player-2'] });

    sm.applyIncomingChanges(
      makeBaseChanges([
        createFace3DAdd({ position: { x: 12, y: 2, z: -5, face: 'floor' }, colour: 0, kind: 'solid' }),
        createToken3DAdd(tokC),
        createToken3DAdd(other),
        createToken3DAdd(tokA),
        createToken3DAdd(tokB),
      ])
    );

    // Clicking Origin repeatedly cycles tok-a -> tok-b -> tok-c -> tok-a
    sm.resetView();
    expect(fake.cameraController.target.x).toBeCloseTo(1.5, 5);
    expect(fake.cameraController.target.z).toBeCloseTo(1.5, 5);
    expect(sm.activeY).toBe(0);
    expect(sm.selectedTokenIds).toEqual([]);

    sm.resetView();
    expect(fake.cameraController.target.x).toBeCloseTo(12.5, 5);
    expect(fake.cameraController.target.y).toBeCloseTo(2.5, 5);
    expect(fake.cameraController.target.z).toBeCloseTo(-4.5, 5);
    expect(sm.activeY).toBe(2);

    sm.resetView();
    expect(fake.cameraController.target.x).toBeCloseTo(-7.5, 5);
    expect(fake.cameraController.target.z).toBeCloseTo(7.5, 5);
    expect(sm.activeY).toBe(0);

    // Wraps back to tok-a
    sm.resetView();
    expect(fake.cameraController.target.x).toBeCloseTo(1.5, 5);
    expect(fake.cameraController.target.z).toBeCloseTo(1.5, 5);

    // If player currently has tok-a selected, cycling to tok-b switches selection to tok-b so LoS follows
    sm.selectTokens(['tok-a']);
    expect(sm.selectedTokenIds).toEqual(['tok-a']);
    sm.resetView();
    expect(fake.cameraController.target.x).toBeCloseTo(12.5, 5);
    expect(sm.activeY).toBe(2);
    expect(sm.selectedTokenIds).toEqual(['tok-b']);

    // Explicit resetView('tok-a') centres on tok-a and advances the cycle from tok-a to tok-b on next Origin press
    sm.resetView('tok-a');
    expect(fake.cameraController.target.x).toBeCloseTo(1.5, 5);
    expect(sm.selectedTokenIds).toEqual(['tok-a']);
    sm.resetView();
    expect(fake.cameraController.target.x).toBeCloseTo(12.5, 5);

    // Player with zero assigned tokens resets to map origin (0, 0, 0)
    const noTokFake = createFakeDrawing();
    const noTokSm = new Map3DStateMachine({
      map: makeMap({ ffa: false, options3d: { defaultFloor: true } }),
      uid: 'player-no-tokens',
      sendChanges: vi.fn().mockResolvedValue(undefined),
      drawing: noTokFake.drawing,
    });
    noTokSm.applyIncomingChanges(makeBaseChanges([createToken3DAdd(other)]));
    noTokSm.setActiveY(3);
    noTokSm.resetView();
    expect(noTokSm.activeY).toBe(0);
    expect(noTokFake.cameraController.target.x).toBeCloseTo(0.5, 5);
    expect(noTokFake.cameraController.target.y).toBeCloseTo(0.5, 5);
    expect(noTokFake.cameraController.target.z).toBeCloseTo(0.5, 5);

    noTokSm.dispose();
    noTokFake.dispose();
    sm.dispose();
    fake.dispose();
  });
});

describe('Map3DStateMachine — beginBatch / endBatch', () => {
  it('replaying 10 incremental Changes3D envelopes inside a batch invokes drawing.syncScene() once on endBatch()', () => {
    const fake = createFakeDrawing();
    const sm = new Map3DStateMachine({
      map: makeMap(),
      uid: 'owner-1',
      sendChanges: vi.fn().mockResolvedValue(undefined),
      drawing: fake.drawing,
    });

    // Clear initial constructor/setDrawing snapshot and record subsequent state$ emissions
    fake.snapshots.length = 0;
    const emitted: Map3DStateSnapshot[] = [];
    const sub = sm.state$.subscribe((s) => emitted.push(s));
    emitted.length = 0; // discard ReplaySubject initial replay

    sm.beginBatch();
    for (let i = 0; i < 10; i++) {
      const inc: Changes3D = {
        v: CHANGES_3D_VERSION,
        chs: [
          createFace3DAdd({
            position: { x: i, y: 0, z: 0, face: 'f0' },
            colour: 1,
            kind: 'solid',
          }),
        ],
        incremental: true,
        resync: false,
        user: 'owner-1',
      };
      expect(sm.applyIncomingChanges(inc)).toBe(true);
    }

    // Still inside batch: zero syncScene calls and zero intermediate state$ emissions
    expect(fake.snapshots).toHaveLength(0);
    expect(emitted).toHaveLength(0);

    sm.endBatch();

    expect(fake.snapshots).toHaveLength(1);
    expect(fake.lastSnapshot?.faces).toHaveLength(10);
    expect(emitted).toHaveLength(1);
    expect(emitted[0].objectCount).toBe(10);

    sub.unsubscribe();
    sm.dispose();
    fake.dispose();
  });

  it('calling beginBatch/endBatch on an empty map retains clean state without extra sync', () => {
    const fake = createFakeDrawing();
    const sm = new Map3DStateMachine({
      map: makeMap(),
      uid: 'owner-1',
      sendChanges: vi.fn().mockResolvedValue(undefined),
      drawing: fake.drawing,
    });

    // Constructor already emitted empty state and pushed initial snapshot once
    expect(fake.snapshots).toHaveLength(1);
    fake.snapshots.length = 0;

    sm.beginBatch();
    sm.endBatch();

    expect(sm.snapshot.objectCount).toBe(0);
    expect(sm.snapshot.tokens).toEqual([]);
    expect(fake.lastSnapshot?.faces).toEqual([]);
    expect(fake.snapshots).toHaveLength(0);

    // Subsequent changes outside a batch still sync immediately
    const ok = sm.applyIncomingChanges({
      v: CHANGES_3D_VERSION,
      chs: [createToken3DAdd(makeToken('t1', { kind: 'cell', x: 0, y: 0, z: 0 }))],
      incremental: true,
      resync: false,
      user: 'owner-1',
    });
    expect(ok).toBe(true);
    expect(fake.snapshots).toHaveLength(1);
    expect(fake.lastSnapshot?.tokens).toHaveLength(1);

    sm.dispose();
    fake.dispose();
  });

  it('clearTracker() mid-batch defers sync and pushes clean post-reset state on endBatch() even with 0 rows', () => {
    const fake = createFakeDrawing();
    const sm = new Map3DStateMachine({
      map: makeMap(),
      uid: 'owner-1',
      sendChanges: vi.fn().mockResolvedValue(undefined),
      drawing: fake.drawing,
    });

    sm.applyIncomingChanges(
      makeBaseChanges([
        createFace3DAdd({ position: { x: 1, y: 0, z: 0, face: 'f0' }, colour: 2, kind: 'solid' }),
        createToken3DAdd(makeToken('t1', { kind: 'cell', x: 0, y: 0, z: 0 })),
      ])
    );
    expect(sm.snapshot.objectCount).toBe(2);
    fake.snapshots.length = 0;

    sm.beginBatch();
    sm.clearTracker();
    // Must not push intermediate blank scene before endBatch()
    expect(fake.snapshots).toHaveLength(0);
    sm.endBatch();

    expect(fake.snapshots).toHaveLength(1);
    expect(fake.lastSnapshot?.faces).toEqual([]);
    expect(fake.lastSnapshot?.tokens).toEqual([]);
    expect(sm.snapshot.objectCount).toBe(0);

    sm.dispose();
    fake.dispose();
  });

  it('nested beginBatch/endBatch only pushes once when outermost batch finishes', () => {
    const fake = createFakeDrawing();
    const sm = new Map3DStateMachine({
      map: makeMap(),
      uid: 'owner-1',
      sendChanges: vi.fn().mockResolvedValue(undefined),
      drawing: fake.drawing,
    });
    fake.snapshots.length = 0;

    sm.beginBatch();
    sm.beginBatch();
    sm.applyIncomingChanges({
      v: CHANGES_3D_VERSION,
      chs: [createToken3DAdd(makeToken('t1', { kind: 'cell', x: 0, y: 0, z: 0 }))],
      incremental: true,
      resync: false,
      user: 'owner-1',
    });
    sm.endBatch();
    expect(fake.snapshots).toHaveLength(0);

    sm.endBatch();
    expect(fake.snapshots).toHaveLength(1);
    expect(fake.lastSnapshot?.tokens).toHaveLength(1);

    // Extra unbalanced endBatch() is a safe no-op
    sm.endBatch();
    expect(fake.snapshots).toHaveLength(1);

    sm.dispose();
    fake.dispose();
  });
});
