import { describe, test, expect } from 'vitest';
import {
  MapType,
  MapType3D,
  IMap,
  IMapOptions3D,
  defaultMapOptions3D,
} from './map';
import { IUserPolicy, basicUser } from './policy';
import { FeatureDictionary3D, IFace3D, IToken3D, TokenAnchor3D, TokenSize3D } from './feature3d';
import { face3DString, GridFace3D } from './coord3d';
import {
  CHANGES_3D_VERSION,
  MAX_CHANGES_3D_BATCH,
  Change3D,
  createFace3DAdd,
  createFace3DRemove,
  createNote3DAdd,
  createNote3DRemove,
  createToken3DAdd,
  createToken3DMove,
  createToken3DRemove,
  validateChange3D,
  validateChanges3D,
  validateChanges3DArray,
} from './change3d';
import {
  SimpleChangeTracker3D,
  netObjectCount3D,
  trackChanges3D,
} from './changeTracking3d';

function makeMap(
  ty: MapType3D,
  opts?: { ffa?: boolean; owner?: string; options3d?: IMapOptions3D },
): IMap {
  return {
    adventureName: 'Test Adventure',
    name: 'Test 3D Map',
    description: '',
    owner: opts?.owner ?? 'owner-1',
    ty,
    ffa: opts?.ffa ?? false,
    enableGroupVision: false,
    imagePath: '',
    options3d: opts?.options3d ?? { ...defaultMapOptions3D },
  };
}

function makeToken(
  id: string,
  size: TokenSize3D,
  anchor: TokenAnchor3D,
  overrides?: Partial<IToken3D>,
): IToken3D {
  return {
    id,
    anchor,
    colour: 1,
    players: ['player-1'],
    size,
    text: 'T1',
    note: '',
    noteVisibleToPlayers: false,
    characterId: '',
    sprites: [],
    modelId: 'pawn',
    flags: [],
    ...overrides,
  };
}

describe('Change3D boundary validation', () => {
  test('accepts valid changes and strips unknown fields', () => {
    const raw = [
      {
        kind: 'faceAdd',
        extra: 'strip-me',
        feature: {
          position: { x: 1, y: 0, z: 2, face: 'f0', junk: 99 },
          colour: 3,
          kind: 'solid',
        },
      },
      {
        kind: 'faceAdd',
        feature: {
          position: { x: 0, y: 0, z: 0, face: 'floor' },
          colour: 0,
          kind: 'absent',
        },
      },
      {
        kind: 'tokenAdd',
        feature: {
          ...makeToken('tok-1', 2, { kind: 'vertex', x: 0, y: 0, z: 0, v: 1 }),
          unknownField: true,
        },
      },
      {
        kind: 'noteAdd',
        feature: {
          id: 'note-1',
          position: { x: 1, y: 2, z: -3 },
          colour: 2,
          text: 'Trapdoor here',
          visibleToPlayers: true,
        },
      },
    ];

    const res = validateChanges3DArray(MapType.Hex3D, raw);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value).toHaveLength(4);
      expect('extra' in res.value[0]).toBe(false);
    }
  });

  test('rejects invalid 3D payloads cleanly', () => {
    // f2 invalid on square3d
    expect(validateChange3D(MapType.Square3D, createFace3DAdd({
      position: { x: 0, y: 0, z: 0, face: 'f2' },
      colour: 0,
      kind: 'solid',
    })).ok).toBe(false);

    // v=1 invalid on square3d
    expect(validateChange3D(MapType.Square3D, createToken3DAdd(
      makeToken('t', 2, { kind: 'vertex', x: 0, y: 0, z: 0, v: 1 }),
    )).ok).toBe(false);

    // Mismatched size vs anchor kind
    expect(validateChange3D(MapType.Square3D, createToken3DAdd(
      makeToken('t', 2, { kind: 'cell', x: 0, y: 0, z: 0 }),
    )).ok).toBe(false);

    // absent override on non-y=0 or vertical face
    expect(validateChange3D(MapType.Square3D, createFace3DAdd({
      position: { x: 0, y: 1, z: 0, face: 'floor' },
      colour: 0,
      kind: 'absent',
    })).ok).toBe(false);
    expect(validateChange3D(MapType.Square3D, createFace3DAdd({
      position: { x: 0, y: 0, z: 0, face: 'f0' },
      colour: 0,
      kind: 'absent',
    })).ok).toBe(false);

    // Non-integer coordinates
    expect(validateChange3D(MapType.Square3D, createNote3DRemove({ x: 1.5, y: 0, z: 0 })).ok).toBe(false);

    // TokenMove changing anchor kind
    expect(validateChange3D(MapType.Square3D, {
      kind: 'tokenMove',
      tokenId: 't1',
      oldAnchor: { kind: 'cell', x: 0, y: 0, z: 0 },
      newAnchor: { kind: 'vertex', x: 0, y: 0, z: 0, v: 0 },
    }).ok).toBe(false);

    // Wrong envelope version
    expect(validateChanges3D(MapType.Square3D, {
      v: 99,
      chs: [],
      incremental: true,
      resync: false,
      user: 'u1',
    }).ok).toBe(false);

    // Valid envelope
    expect(validateChanges3D(MapType.Square3D, {
      v: CHANGES_3D_VERSION,
      chs: [],
      incremental: true,
      resync: false,
      user: 'u1',
    }).ok).toBe(true);

    // Huge unsafe float colour rejected
    expect(validateChange3D(MapType.Square3D, createFace3DAdd({
      position: { x: 0, y: 0, z: 0, face: 'f0' },
      colour: 1e300,
      kind: 'solid',
    })).ok).toBe(false);

    // -0 normalized to +0
    const negZeroRes = validateChange3D(MapType.Square3D, createNote3DRemove({ x: -0, y: -0, z: -0 }));
    expect(negZeroRes.ok).toBe(true);
    if (negZeroRes.ok && negZeroRes.value.kind === 'noteRemove') {
      expect(Object.is(negZeroRes.value.position.x, 0)).toBe(true);
      expect(Object.is(negZeroRes.value.position.y, 0)).toBe(true);
      expect(Object.is(negZeroRes.value.position.z, 0)).toBe(true);
    }

    // Batch length cap enforced when maxLength is supplied
    const overBatch = Array.from({ length: 3 }, () => createNote3DRemove({ x: 0, y: 0, z: 0 }));
    expect(validateChanges3DArray(MapType.Square3D, overBatch, 2).ok).toBe(false);
    expect(validateChanges3DArray(MapType.Square3D, overBatch, MAX_CHANGES_3D_BATCH).ok).toBe(true);
  });
});

describe('SimpleChangeTracker3D', () => {
  test('default Y=0 floor is implicitly solid and supports explicit hole overrides + tall token pass-through', () => {
    const map = makeMap(MapType.Square3D, { options3d: { defaultFloor: true } });
    const tracker = new SimpleChangeTracker3D(MapType.Square3D, map.options3d, basicUser);

    // Implicit Y=0 floor is solid everywhere, does not count toward objectCount
    expect(tracker.objectCount).toBe(0);
    expect(tracker.isFaceSolid({ x: 5, y: 0, z: -3, face: 'floor' })).toBe(true);
    expect(tracker.isFaceSolid({ x: 5, y: 1, z: -3, face: 'floor' })).toBe(false);

    // Size-2 token anchored at y=-1 spans y=-1 and y=0, so the implicit Y=0 floor slices through it!
    const tallToken = makeToken('tall', 2, { kind: 'vertex', x: 0, y: -1, z: 0, v: 0 });
    expect(trackChanges3D(map, tracker, [createToken3DAdd(tallToken)], map.owner)).toBe(false);
    expect(tracker.objectCount).toBe(0);

    // Punch explicit 'absent' holes in the 4 Y=0 floor cells covering the 2x2 footprint
    const holes: Change3D[] = [
      createFace3DAdd({ position: { x: -1, y: 0, z: -1, face: 'floor' }, colour: 0, kind: 'absent' }),
      createFace3DAdd({ position: { x: 0, y: 0, z: -1, face: 'floor' }, colour: 0, kind: 'absent' }),
      createFace3DAdd({ position: { x: -1, y: 0, z: 0, face: 'floor' }, colour: 0, kind: 'absent' }),
      createFace3DAdd({ position: { x: 0, y: 0, z: 0, face: 'floor' }, colour: 0, kind: 'absent' }),
    ];
    expect(trackChanges3D(map, tracker, [...holes, createToken3DAdd(tallToken)], map.owner)).toBe(true);
    expect(tracker.objectCount).toBe(5);
    expect(tracker.isFaceSolid({ x: 0, y: 0, z: 0, face: 'floor' })).toBe(false);

    // Refilling one of those Y=0 holes while the tall token stands through it must be REJECTED
    expect(trackChanges3D(map, tracker, [
      createFace3DRemove({ x: 0, y: 0, z: 0, face: 'floor' }),
    ], map.owner)).toBe(false);
    expect(tracker.isFaceSolid({ x: 0, y: 0, z: 0, face: 'floor' })).toBe(false);

    // Consolidation emits faces (including holes) BEFORE tokens so replaying into a fresh tracker succeeds
    const consolidated = tracker.getConsolidated();
    const fresh = new SimpleChangeTracker3D(MapType.Square3D, map.options3d, basicUser);
    expect(trackChanges3D(map, fresh, consolidated, map.owner)).toBe(true);
    expect(fresh.objectCount).toBe(5);
    expect(fresh.tokens.ofId('tall')).toEqual(tallToken);
    expect(fresh.isFaceSolid({ x: 0, y: 0, z: 0, face: 'floor' })).toBe(false);

    // Removing the token first allows refilling the hole, restoring the implicit Y=0 floor
    expect(trackChanges3D(map, tracker, [
      createToken3DRemove(tallToken.anchor, tallToken.id),
      createFace3DRemove({ x: 0, y: 0, z: 0, face: 'floor' }),
    ], map.owner)).toBe(true);
    expect(tracker.isFaceSolid({ x: 0, y: 0, z: 0, face: 'floor' })).toBe(true);
    expect(tracker.objectCount).toBe(3);
  });

  test('defaultFloor=false rejects absent hole overrides and leaves Y=0 open', () => {
    const map = makeMap(MapType.Hex3D, { options3d: { defaultFloor: false } });
    const tracker = new SimpleChangeTracker3D(MapType.Hex3D, map.options3d, basicUser);

    expect(tracker.isFaceSolid({ x: 0, y: 0, z: 0, face: 'floor' })).toBe(false);
    expect(trackChanges3D(map, tracker, [
      createFace3DAdd({ position: { x: 0, y: 0, z: 0, face: 'floor' }, colour: 0, kind: 'absent' }),
    ], map.owner)).toBe(false);

    // A tall token at y=-1 fits freely when there is no Y=0 default floor
    const tallHex = makeToken('hex-tall', 2, { kind: 'vertex', x: 0, y: -1, z: 0, v: 1 });
    expect(trackChanges3D(map, tracker, [createToken3DAdd(tallHex)], map.owner)).toBe(true);

    // Placing an explicit solid floor at y=0 through that token is rejected
    expect(trackChanges3D(map, tracker, [
      createFace3DAdd({ position: { x: 0, y: 0, z: 0, face: 'floor' }, colour: 1, kind: 'solid' }),
    ], map.owner)).toBe(false);
  });

  test('prevents vertical wall/token clipping and supports overlapping multi-cell token moves', () => {
    const map = makeMap(MapType.Hex3D);
    const tracker = new SimpleChangeTracker3D(MapType.Hex3D, map.options3d, basicUser);

    const t = makeToken('big-hex', 2, { kind: 'vertex', x: 0, y: 0, z: 0, v: 0 });
    expect(trackChanges3D(map, tracker, [createToken3DAdd(t)], map.owner)).toBe(true);

    // Interior vertical wall on upper layer (y=1) of size-2 hex token is rejected
    expect(trackChanges3D(map, tracker, [
      createFace3DAdd({ position: { x: 0, y: 1, z: 0, face: 'f0' }, colour: 2, kind: 'solid' }),
    ], map.owner)).toBe(false);

    // Another token cannot overlap the upper layer (y=1) occupied by the size-2 token
    const upperOverlap = makeToken('small', 1, { kind: 'cell', x: 1, y: 1, z: 0 });
    expect(trackChanges3D(map, tracker, [createToken3DAdd(upperOverlap)], map.owner)).toBe(false);

    // Stepping to an adjacent vertex (overlapping footprint with old position) succeeds atomically
    expect(trackChanges3D(map, tracker, [
      createToken3DMove(
        { kind: 'vertex', x: 0, y: 0, z: 0, v: 0 },
        { kind: 'vertex', x: 0, y: 0, z: 0, v: 1 },
        'big-hex',
      ),
    ], 'player-1')).toBe(true);
    expect(tracker.tokens.ofId('big-hex')?.anchor).toEqual({ kind: 'vertex', x: 0, y: 0, z: 0, v: 1 });
  });

  test('enforces owner / FFA / player-token permissions identically to 2D', () => {
    const map = makeMap(MapType.Square3D, { ffa: false, owner: 'gm' });
    const tracker = new SimpleChangeTracker3D(MapType.Square3D, map.options3d, basicUser);

    const p1Token = makeToken('p1', 1, { kind: 'cell', x: 0, y: 0, z: 0 }, { players: ['player-1'] });
    const wall = createFace3DAdd({ position: { x: 1, y: 0, z: 0, face: 'f0' }, colour: 0, kind: 'solid' });
    const note = createNote3DAdd({
      id: 'n1', position: { x: 0, y: 0, z: 0 }, colour: 0, text: 'Secret', visibleToPlayers: false,
    });

    // Non-owner cannot add walls, notes, or tokens on non-FFA map
    expect(trackChanges3D(map, tracker, [wall], 'player-1')).toBe(false);
    expect(trackChanges3D(map, tracker, [note], 'player-1')).toBe(false);
    expect(trackChanges3D(map, tracker, [createToken3DAdd(p1Token)], 'player-1')).toBe(false);

    // Owner can add all of them
    expect(trackChanges3D(map, tracker, [wall, note, createToken3DAdd(p1Token)], 'gm')).toBe(true);

    // Assigned player can move their own token, other player cannot
    expect(trackChanges3D(map, tracker, [
      createToken3DMove({ kind: 'cell', x: 0, y: 0, z: 0 }, { kind: 'cell', x: 1, y: 0, z: 0 }, 'p1'),
    ], 'player-2')).toBe(false);
    expect(trackChanges3D(map, tracker, [
      createToken3DMove({ kind: 'cell', x: 0, y: 0, z: 0 }, { kind: 'cell', x: 1, y: 0, z: 0 }, 'p1'),
    ], 'player-1')).toBe(true);

    // Player cannot remove their token or owner's note on non-FFA map
    expect(trackChanges3D(map, tracker, [
      createToken3DRemove({ kind: 'cell', x: 1, y: 0, z: 0 }, 'p1'),
    ], 'player-1')).toBe(false);
    expect(trackChanges3D(map, tracker, [
      createNote3DRemove({ x: 0, y: 0, z: 0 }),
    ], 'player-1')).toBe(false);

    // On FFA map, non-owner has full edit permissions
    const ffaMap = makeMap(MapType.Square3D, { ffa: true, owner: 'gm' });
    expect(trackChanges3D(ffaMap, tracker, [
      createNote3DRemove({ x: 0, y: 0, z: 0 }),
    ], 'player-2')).toBe(true);
  });

  test('enforces policy object cap and rolls back entire failed batches cleanly', () => {
    const map = makeMap(MapType.Square3D);
    const tightPolicy: IUserPolicy = { ...basicUser, objects: 2 };
    const tracker = new SimpleChangeTracker3D(MapType.Square3D, map.options3d, tightPolicy);

    const w1 = createFace3DAdd({ position: { x: 0, y: 0, z: 0, face: 'f0' }, colour: 0, kind: 'solid' });
    const n1 = createNote3DAdd({
      id: 'n1', position: { x: 0, y: 2, z: 0 }, colour: 1, text: 'Upper balcony', visibleToPlayers: true,
    });
    const t1 = createToken3DAdd(makeToken('t1', 1, { kind: 'cell', x: 3, y: 0, z: 3 }, {
      note: 'Token note',
      noteVisibleToPlayers: true,
    }));

    // Batch of 3 exceeds policy limit of 2 -> full rollback
    expect(trackChanges3D(map, tracker, [w1, n1, t1], map.owner)).toBe(false);
    expect(tracker.objectCount).toBe(0);
    expect(tracker.faces.size).toBe(0);
    expect(tracker.notes.size).toBe(0);
    expect(tracker.tokens.size).toBe(0);

    // Batch of 2 succeeds
    expect(trackChanges3D(map, tracker, [w1, n1], map.owner)).toBe(true);
    expect(tracker.objectCount).toBe(2);

    // Atomic swap (remove 1 + add 1) stays within cap of 2
    expect(trackChanges3D(map, tracker, [
      createFace3DRemove({ x: 0, y: 0, z: 0, face: 'f0' }),
      t1,
    ], map.owner)).toBe(true);
    expect(tracker.objectCount).toBe(2);
    expect(tracker.tokens.ofId('t1')?.note).toBe('Token note');

    // Batch that removes n1 in Phase 1 then fails in Phase 2 (duplicate token id) restores n1
    const dupToken = createToken3DAdd(makeToken('t1', 1, { kind: 'cell', x: 4, y: 0, z: 4 }));
    expect(trackChanges3D(map, tracker, [
      createNote3DRemove({ x: 0, y: 2, z: 0 }),
      dupToken,
    ], map.owner)).toBe(false);
    expect(tracker.notes.get({ x: 0, y: 2, z: 0 })?.text).toBe('Upper balcony');
    expect(tracker.objectCount).toBe(2);

    expect(netObjectCount3D([w1, createFace3DRemove({ x: 0, y: 0, z: 0, face: 'f0' }), createToken3DMove(
      { kind: 'cell', x: 0, y: 0, z: 0 },
      { kind: 'cell', x: 1, y: 0, z: 0 },
      't1',
    )])).toBe(0);
  });

  test('absent Y=0 hole batches are order-independent and roll back cleanly on failure', () => {
    const map = makeMap(MapType.Square3D, { options3d: { defaultFloor: true } });
    const tracker = new SimpleChangeTracker3D(MapType.Square3D, map.options3d, basicUser);

    const tallToken = makeToken('tall', 2, { kind: 'vertex', x: 0, y: -1, z: 0, v: 0 });
    const holes: Change3D[] = [
      createFace3DAdd({ position: { x: -1, y: 0, z: -1, face: 'floor' }, colour: 0, kind: 'absent' }),
      createFace3DAdd({ position: { x: 0, y: 0, z: -1, face: 'floor' }, colour: 0, kind: 'absent' }),
      createFace3DAdd({ position: { x: -1, y: 0, z: 0, face: 'floor' }, colour: 0, kind: 'absent' }),
      createFace3DAdd({ position: { x: 0, y: 0, z: 0, face: 'floor' }, colour: 0, kind: 'absent' }),
    ];

    // Order-independent add: tokenAdd listed BEFORE absent holes still succeeds
    expect(trackChanges3D(map, tracker, [createToken3DAdd(tallToken), ...holes], map.owner)).toBe(true);
    expect(tracker.tokens.ofId('tall')).toEqual(tallToken);

    // Failed move out of pit + hole refill rolls back BOTH hole refill and token lift cleanly
    // Place a blocking wall at destination (x=5, y=0, z=5) so Phase 2b fails
    const blocker = createFace3DAdd({ position: { x: 5, y: 0, z: 5, face: 'f0' }, colour: 1, kind: 'solid' });
    expect(trackChanges3D(map, tracker, [blocker], map.owner)).toBe(true);
    expect(trackChanges3D(map, tracker, [
      createFace3DRemove({ x: 0, y: 0, z: 0, face: 'floor' }),
      createToken3DMove(tallToken.anchor, { kind: 'vertex', x: 5, y: -1, z: 5, v: 0 }, 'tall'),
    ], map.owner)).toBe(false);
    // Hole and tall token are both intact
    expect(tracker.isFaceSolid({ x: 0, y: 0, z: 0, face: 'floor' })).toBe(false);
    expect(tracker.tokens.ofId('tall')?.anchor).toEqual(tallToken.anchor);

    // Order-independent remove: hole refill listed BEFORE tokenRemove still succeeds
    expect(trackChanges3D(map, tracker, [
      createFace3DRemove({ x: 0, y: 0, z: 0, face: 'floor' }),
      createToken3DRemove(tallToken.anchor, tallToken.id),
    ], map.owner)).toBe(true);
    expect(tracker.isFaceSolid({ x: 0, y: 0, z: 0, face: 'floor' })).toBe(true);
    expect(tracker.tokens.size).toBe(0);
  });

  test('pre-populated dictionaries seed objectCount and setUserPolicy preserves existing base objects', () => {
    const map = makeMap(MapType.Square3D);
    const faces = new FeatureDictionary3D<GridFace3D, IFace3D>(face3DString);
    faces.add({ position: { x: 0, y: 0, z: 0, face: 'f0' }, colour: 0, kind: 'solid' });
    faces.add({ position: { x: 1, y: 0, z: 0, face: 'f0' }, colour: 0, kind: 'solid' });
    faces.add({ position: { x: 2, y: 0, z: 0, face: 'f0' }, colour: 0, kind: 'solid' });

    const tracker = new SimpleChangeTracker3D(MapType.Square3D, map.options3d, undefined, faces);
    expect(tracker.objectCount).toBe(3);

    // Simulate owner tier demotion to cap of 2: existing 3 objects remain intact,
    // while new additions are rejected until count drops below cap.
    tracker.setUserPolicy({ ...basicUser, objects: 2 });
    expect(trackChanges3D(map, tracker, [
      createFace3DAdd({ position: { x: 3, y: 0, z: 0, face: 'f0' }, colour: 0, kind: 'solid' }),
    ], map.owner)).toBe(false);
    expect(tracker.objectCount).toBe(3);

    // Removing objects brings count down without going negative
    expect(trackChanges3D(map, tracker, [
      createFace3DRemove({ x: 0, y: 0, z: 0, face: 'f0' }),
      createFace3DRemove({ x: 1, y: 0, z: 0, face: 'f0' }),
    ], map.owner)).toBe(true);
    expect(tracker.objectCount).toBe(1);
  });
});
