import { describe, test, expect } from 'vitest';
import {
  MapType,
  MapType3D,
  IMap,
  IMapOptions3D,
  defaultMapOptions3D,
} from './map';
import { IUserPolicy, basicUser } from './policy';
import {
  DEFAULT_LIGHT_RADIUS_3D,
  FeatureDictionary3D,
  IFace3D,
  ILight3D,
  IToken3D,
  LightAnchor3D,
  MAX_LIGHT_RADIUS_3D,
  MIN_LIGHT_RADIUS_3D,
  TokenAnchor3D,
  TokenSize3D,
  lightAnchor3DString,
  lightAnchors3DEqual,
} from './feature3d';
import { face3DString, GridFace3D } from './coord3d';
import {
  CHANGES_3D_VERSION,
  MAX_CHANGES_3D_BATCH,
  Change3D,
  createFace3DAdd,
  createFace3DRemove,
  createLight3DAdd,
  createLight3DRemove,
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
import { getTokenBaseFloorFaces3D } from './tokenGeometry3d';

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
    ];

    const res = validateChanges3DArray(MapType.Hex3D, raw);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value).toHaveLength(3);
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
    expect(validateChange3D(MapType.Square3D, createFace3DRemove({ x: 1.5, y: 0, z: 0, face: 'f0' })).ok).toBe(false);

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
    const negZeroRes = validateChange3D(MapType.Square3D, createFace3DRemove({ x: -0, y: -0, z: -0, face: 'f0' }));
    expect(negZeroRes.ok).toBe(true);
    if (negZeroRes.ok && negZeroRes.value.kind === 'faceRemove') {
      expect(Object.is(negZeroRes.value.position.x, 0)).toBe(true);
      expect(Object.is(negZeroRes.value.position.y, 0)).toBe(true);
      expect(Object.is(negZeroRes.value.position.z, 0)).toBe(true);
    }

    // Batch length cap enforced when maxLength is supplied
    const overBatch = Array.from({ length: 3 }, () => createFace3DRemove({ x: 0, y: 0, z: 0, face: 'f0' }));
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

    // Punch explicit 'absent' holes in the 4 Y=0 floor cells covering the 2x2 footprint,
    // plus an explicit floor at y=-1 so the tall token has floor support.
    const holes: Change3D[] = [
      createFace3DAdd({ position: { x: -1, y: 0, z: -1, face: 'floor' }, colour: 0, kind: 'absent' }),
      createFace3DAdd({ position: { x: 0, y: 0, z: -1, face: 'floor' }, colour: 0, kind: 'absent' }),
      createFace3DAdd({ position: { x: -1, y: 0, z: 0, face: 'floor' }, colour: 0, kind: 'absent' }),
      createFace3DAdd({ position: { x: 0, y: 0, z: 0, face: 'floor' }, colour: 0, kind: 'absent' }),
    ];
    const pitFloor = createFace3DAdd({ position: { x: 0, y: -1, z: 0, face: 'floor' }, colour: 1, kind: 'solid' });
    expect(trackChanges3D(map, tracker, [...holes, pitFloor, createToken3DAdd(tallToken)], map.owner)).toBe(true);
    expect(tracker.objectCount).toBe(6);
    expect(tracker.isFaceSolid({ x: 0, y: 0, z: 0, face: 'floor' })).toBe(false);

    // Refilling one of those Y=0 holes while the tall token stands through it must be REJECTED
    expect(trackChanges3D(map, tracker, [
      createFace3DRemove({ x: 0, y: 0, z: 0, face: 'floor' }),
    ], map.owner)).toBe(false);
    expect(tracker.isFaceSolid({ x: 0, y: 0, z: 0, face: 'floor' })).toBe(false);

    // Consolidation emits faces (including holes and pit floor) BEFORE tokens so replaying into a fresh tracker succeeds
    const consolidated = tracker.getConsolidated();
    const fresh = new SimpleChangeTracker3D(MapType.Square3D, map.options3d, basicUser);
    expect(trackChanges3D(map, fresh, consolidated, map.owner)).toBe(true);
    expect(fresh.objectCount).toBe(6);
    expect(fresh.tokens.ofId('tall')).toEqual(tallToken);
    expect(fresh.isFaceSolid({ x: 0, y: 0, z: 0, face: 'floor' })).toBe(false);

    // Removing the token first allows refilling the hole, restoring the implicit Y=0 floor
    expect(trackChanges3D(map, tracker, [
      createToken3DRemove(tallToken.anchor, tallToken.id),
      createFace3DRemove({ x: 0, y: 0, z: 0, face: 'floor' }),
    ], map.owner)).toBe(true);
    expect(tracker.isFaceSolid({ x: 0, y: 0, z: 0, face: 'floor' })).toBe(true);
    expect(tracker.objectCount).toBe(4);
  });

  test('defaultFloor=false rejects absent hole overrides and leaves Y=0 open', () => {
    const map = makeMap(MapType.Hex3D, { options3d: { defaultFloor: false } });
    const tracker = new SimpleChangeTracker3D(MapType.Hex3D, map.options3d, basicUser);

    expect(tracker.isFaceSolid({ x: 0, y: 0, z: 0, face: 'floor' })).toBe(false);
    expect(trackChanges3D(map, tracker, [
      createFace3DAdd({ position: { x: 0, y: 0, z: 0, face: 'floor' }, colour: 0, kind: 'absent' }),
    ], map.owner)).toBe(false);

    // A tall token at y=-1 needs floor support at y=-1, then fits freely through open y=0
    const tallHex = makeToken('hex-tall', 2, { kind: 'vertex', x: 0, y: -1, z: 0, v: 1 });
    expect(trackChanges3D(map, tracker, [createToken3DAdd(tallHex)], map.owner)).toBe(false);
    expect(trackChanges3D(map, tracker, [
      createFace3DAdd({ position: { x: 0, y: -1, z: 0, face: 'floor' }, colour: 1, kind: 'solid' }),
      createToken3DAdd(tallHex),
    ], map.owner)).toBe(true);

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
    const wall2 = createFace3DAdd({ position: { x: 2, y: 0, z: 0, face: 'f0' }, colour: 0, kind: 'solid' });

    // Non-owner cannot add walls or tokens on non-FFA map
    expect(trackChanges3D(map, tracker, [wall], 'player-1')).toBe(false);
    expect(trackChanges3D(map, tracker, [wall2], 'player-1')).toBe(false);
    expect(trackChanges3D(map, tracker, [createToken3DAdd(p1Token)], 'player-1')).toBe(false);

    // Owner can add all of them
    expect(trackChanges3D(map, tracker, [wall, wall2, createToken3DAdd(p1Token)], 'gm')).toBe(true);

    // Assigned player can move their own token, other player cannot
    expect(trackChanges3D(map, tracker, [
      createToken3DMove({ kind: 'cell', x: 0, y: 0, z: 0 }, { kind: 'cell', x: 1, y: 0, z: 0 }, 'p1'),
    ], 'player-2')).toBe(false);
    expect(trackChanges3D(map, tracker, [
      createToken3DMove({ kind: 'cell', x: 0, y: 0, z: 0 }, { kind: 'cell', x: 1, y: 0, z: 0 }, 'p1'),
    ], 'player-1')).toBe(true);

    // Player cannot remove their token or owner's wall on non-FFA map
    expect(trackChanges3D(map, tracker, [
      createToken3DRemove({ kind: 'cell', x: 1, y: 0, z: 0 }, 'p1'),
    ], 'player-1')).toBe(false);
    expect(trackChanges3D(map, tracker, [
      createFace3DRemove({ x: 2, y: 0, z: 0, face: 'f0' }),
    ], 'player-1')).toBe(false);

    // On FFA map, non-owner has full edit permissions
    const ffaMap = makeMap(MapType.Square3D, { ffa: true, owner: 'gm' });
    expect(trackChanges3D(ffaMap, tracker, [
      createFace3DRemove({ x: 2, y: 0, z: 0, face: 'f0' }),
    ], 'player-2')).toBe(true);
  });

  test('enforces policy object cap and rolls back entire failed batches cleanly', () => {
    const map = makeMap(MapType.Square3D);
    const tightPolicy: IUserPolicy = { ...basicUser, objects: 2 };
    const tracker = new SimpleChangeTracker3D(MapType.Square3D, map.options3d, tightPolicy);

    const w1 = createFace3DAdd({ position: { x: 0, y: 0, z: 0, face: 'f0' }, colour: 0, kind: 'solid' });
    const w2 = createFace3DAdd({ position: { x: 0, y: 2, z: 0, face: 'floor' }, colour: 1, kind: 'solid' });
    const t1 = createToken3DAdd(makeToken('t1', 1, { kind: 'cell', x: 3, y: 0, z: 3 }));

    // Batch of 3 exceeds policy limit of 2 -> full rollback
    expect(trackChanges3D(map, tracker, [w1, w2, t1], map.owner)).toBe(false);
    expect(tracker.objectCount).toBe(0);
    expect(tracker.faces.size).toBe(0);
    expect(tracker.tokens.size).toBe(0);

    // Batch of 2 succeeds
    expect(trackChanges3D(map, tracker, [w1, w2], map.owner)).toBe(true);
    expect(tracker.objectCount).toBe(2);

    // Atomic swap (remove 1 + add 1) stays within cap of 2
    expect(trackChanges3D(map, tracker, [
      createFace3DRemove({ x: 0, y: 0, z: 0, face: 'f0' }),
      t1,
    ], map.owner)).toBe(true);
    expect(tracker.objectCount).toBe(2);
    expect(tracker.tokens.ofId('t1')?.id).toBe('t1');

    // Batch that removes w2 in Phase 1 then fails in Phase 2 (duplicate token id) restores w2
    const dupToken = createToken3DAdd(makeToken('t1', 1, { kind: 'cell', x: 4, y: 0, z: 4 }));
    expect(trackChanges3D(map, tracker, [
      createFace3DRemove({ x: 0, y: 2, z: 0, face: 'floor' }),
      dupToken,
    ], map.owner)).toBe(false);
    expect(tracker.getFace({ x: 0, y: 2, z: 0, face: 'floor' })?.colour).toBe(1);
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

    // Order-independent add: place pit floor first (solid), and list tokenAdd BEFORE absent holes
    const pitFloor = createFace3DAdd({ position: { x: 0, y: -1, z: 0, face: 'floor' }, colour: 1, kind: 'solid' });
    expect(trackChanges3D(map, tracker, [pitFloor, createToken3DAdd(tallToken), ...holes], map.owner)).toBe(true);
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

  test('enforces any-cell floor support for size-1 tokens across y=0, y=1, and absent holes', () => {
    const mapDefault = makeMap(MapType.Square3D, { options3d: { defaultFloor: true } });
    const trackerDefault = new SimpleChangeTracker3D(MapType.Square3D, mapDefault.options3d, basicUser);

    // Size 1 at y=0 succeeds when defaultFloor=true
    const t0 = makeToken('t0', 1, { kind: 'cell', x: 1, y: 0, z: 1 });
    expect(trackChanges3D(mapDefault, trackerDefault, [createToken3DAdd(t0)], mapDefault.owner)).toBe(true);

    // Size 1 at y=0 fails when an 'absent' hole sits at (x, 0, z)
    expect(trackChanges3D(mapDefault, trackerDefault, [
      createFace3DAdd({ position: { x: 2, y: 0, z: 2, face: 'floor' }, colour: 0, kind: 'absent' }),
      createToken3DAdd(makeToken('t-hole', 1, { kind: 'cell', x: 2, y: 0, z: 2 })),
    ], mapDefault.owner)).toBe(false);

    // Size 1 at y=1 fails without a floor, succeeds after placing solid floor at y=1
    const t1 = makeToken('t1', 1, { kind: 'cell', x: 3, y: 1, z: 3 });
    expect(trackChanges3D(mapDefault, trackerDefault, [createToken3DAdd(t1)], mapDefault.owner)).toBe(false);
    expect(trackChanges3D(mapDefault, trackerDefault, [
      createFace3DAdd({ position: { x: 3, y: 1, z: 3, face: 'floor' }, colour: 2, kind: 'solid' }),
    ], mapDefault.owner)).toBe(true);
    expect(trackChanges3D(mapDefault, trackerDefault, [createToken3DAdd(t1)], mapDefault.owner)).toBe(true);

    // defaultFloor=false rejects size 1 at y=0 without explicit floor
    const mapOpen = makeMap(MapType.Square3D, { options3d: { defaultFloor: false } });
    const trackerOpen = new SimpleChangeTracker3D(MapType.Square3D, mapOpen.options3d, basicUser);
    expect(trackChanges3D(mapOpen, trackerOpen, [createToken3DAdd(t0)], mapOpen.owner)).toBe(false);
    expect(trackChanges3D(mapOpen, trackerOpen, [
      createFace3DAdd({ position: { x: 1, y: 0, z: 1, face: 'floor' }, colour: 1, kind: 'solid' }),
      createToken3DAdd(t0),
    ], mapOpen.owner)).toBe(true);
  });

  test.each<{ ty: MapType3D; size: TokenSize3D; anchor: TokenAnchor3D }>([
    { ty: MapType.Square3D, size: 2, anchor: { kind: 'vertex', x: 0, y: 1, z: 0, v: 0 } },
    { ty: MapType.Square3D, size: 3, anchor: { kind: 'cell', x: 0, y: 1, z: 0 } },
    { ty: MapType.Square3D, size: 4, anchor: { kind: 'vertex', x: 0, y: 1, z: 0, v: 0 } },
    { ty: MapType.Hex3D, size: 2, anchor: { kind: 'vertex', x: 0, y: 1, z: 0, v: 0 } },
    { ty: MapType.Hex3D, size: 3, anchor: { kind: 'cell', x: 0, y: 1, z: 0 } },
    { ty: MapType.Hex3D, size: 4, anchor: { kind: 'vertex', x: 0, y: 1, z: 0, v: 1 } },
  ])('enforces any-cell floor support for $ty size $size (both owner and non-owner)', ({ ty, size, anchor }) => {
    const ffaMap = makeMap(ty, { ffa: true, owner: 'gm', options3d: { defaultFloor: false } });
    const tracker = new SimpleChangeTracker3D(ty, ffaMap.options3d, basicUser);
    const token = makeToken(`tok-${size}`, size, anchor);
    const baseFaces = getTokenBaseFloorFaces3D(ty, anchor, size);

    // Zero base cells supported -> rejected for BOTH owner and non-owner
    expect(tracker.hasTokenFloorSupport(anchor, size)).toBe(false);
    expect(trackChanges3D(ffaMap, tracker, [createToken3DAdd(token)], 'gm')).toBe(false);
    expect(trackChanges3D(ffaMap, tracker, [createToken3DAdd(token)], 'player-1')).toBe(false);

    // Add a single solid floor under the last footprint cell -> allowed for owner
    const singleFloor = baseFaces[baseFaces.length - 1];
    expect(trackChanges3D(ffaMap, tracker, [
      createFace3DAdd({ position: singleFloor, colour: 1, kind: 'solid' }),
    ], 'gm')).toBe(true);
    expect(tracker.hasTokenFloorSupport(anchor, size)).toBe(true);
    expect(trackChanges3D(ffaMap, tracker, [createToken3DAdd(token)], 'gm')).toBe(true);

    // Non-owner also blocked when placing/moving onto zero supported cells
    const emptyAnchor: TokenAnchor3D = anchor.kind === 'cell'
      ? { kind: 'cell', x: 20, y: 1, z: 20 }
      : { kind: 'vertex', x: 20, y: 1, z: 20, v: anchor.v };
    expect(trackChanges3D(ffaMap, tracker, [
      createToken3DMove(anchor, emptyAnchor, token.id),
    ], 'player-1')).toBe(false);
    // Token stayed at its original anchor after failed move
    expect(tracker.tokens.ofId(token.id)?.anchor).toEqual(anchor);

    const nonOwnerToken = makeToken(`tok-p-${size}`, size, emptyAnchor);
    expect(trackChanges3D(ffaMap, tracker, [createToken3DAdd(nonOwnerToken)], 'player-1')).toBe(false);
  });

  test('rejects floor removal or absent hole overrides that would strand a standing token', () => {
    const map = makeMap(MapType.Square3D, { options3d: { defaultFloor: true } });
    const tracker = new SimpleChangeTracker3D(MapType.Square3D, map.options3d, basicUser);

    // Size-1 token on explicit y=1 floor cannot have its floor removed
    const f1: GridFace3D = { x: 5, y: 1, z: 5, face: 'floor' };
    const t1 = makeToken('stand-1', 1, { kind: 'cell', x: 5, y: 1, z: 5 });
    expect(trackChanges3D(map, tracker, [
      createFace3DAdd({ position: f1, colour: 1, kind: 'solid' }),
      createToken3DAdd(t1),
    ], map.owner)).toBe(true);
    expect(trackChanges3D(map, tracker, [createFace3DRemove(f1)], map.owner)).toBe(false);
    expect(tracker.isFaceSolid(f1)).toBe(true);

    // Size-2 token on two explicit y=1 floors allows removing one, rejects removing the last
    const anchor2: TokenAnchor3D = { kind: 'vertex', x: 0, y: 1, z: 0, v: 0 };
    const t2 = makeToken('stand-2', 2, anchor2);
    const fA: GridFace3D = { x: -1, y: 1, z: -1, face: 'floor' };
    const fB: GridFace3D = { x: 0, y: 1, z: 0, face: 'floor' };
    expect(trackChanges3D(map, tracker, [
      createFace3DAdd({ position: fA, colour: 1, kind: 'solid' }),
      createFace3DAdd({ position: fB, colour: 1, kind: 'solid' }),
      createToken3DAdd(t2),
    ], map.owner)).toBe(true);
    expect(trackChanges3D(map, tracker, [createFace3DRemove(fA)], map.owner)).toBe(true);
    expect(tracker.isFaceSolid(fA)).toBe(false);
    expect(trackChanges3D(map, tracker, [createFace3DRemove(fB)], map.owner)).toBe(false);
    expect(tracker.isFaceSolid(fB)).toBe(true);

    // Size-1 token on y=0 with defaultFloor=true blocks punching an 'absent' hole beneath it
    const y0Cell: GridFace3D = { x: 10, y: 0, z: 10, face: 'floor' };
    const t0 = makeToken('stand-y0', 1, { kind: 'cell', x: 10, y: 0, z: 10 });
    expect(trackChanges3D(map, tracker, [
      createFace3DAdd({ position: y0Cell, colour: 2, kind: 'solid' }),
      createToken3DAdd(t0),
    ], map.owner)).toBe(true);
    // Removing an explicit solid override at y=0 IS allowed because defaultFloor=true keeps y=0 solid
    expect(trackChanges3D(map, tracker, [createFace3DRemove(y0Cell)], map.owner)).toBe(true);
    expect(tracker.isFaceSolid(y0Cell)).toBe(true);
    // Punching an 'absent' hole directly under stand-y0 is rejected
    expect(trackChanges3D(map, tracker, [
      createFace3DAdd({ position: y0Cell, colour: 0, kind: 'absent' }),
    ], map.owner)).toBe(false);
    expect(tracker.isFaceSolid(y0Cell)).toBe(true);

    // Size-2 token on y=0 with defaultFloor=true allows punching holes under 3 of 4 base cells,
    // then rejects punching the 4th (last remaining supported) base cell
    const anchorY0: TokenAnchor3D = { kind: 'vertex', x: 20, y: 0, z: 20, v: 0 };
    const t2Y0 = makeToken('stand-2-y0', 2, anchorY0);
    const y0Base = getTokenBaseFloorFaces3D(MapType.Square3D, anchorY0, 2);
    expect(trackChanges3D(map, tracker, [createToken3DAdd(t2Y0)], map.owner)).toBe(true);
    for (const f of y0Base.slice(0, -1)) {
      expect(trackChanges3D(map, tracker, [
        createFace3DAdd({ position: f, colour: 0, kind: 'absent' }),
      ], map.owner)).toBe(true);
    }
    expect(trackChanges3D(map, tracker, [
      createFace3DAdd({ position: y0Base[y0Base.length - 1], colour: 0, kind: 'absent' }),
    ], map.owner)).toBe(false);
    expect(tracker.isFaceSolid(y0Base[y0Base.length - 1])).toBe(true);
  });
});

function makeLight(
  face: GridFace3D,
  side: 1 | -1 = 1,
  colour = 0xFFCC66,
  radius = DEFAULT_LIGHT_RADIUS_3D,
): ILight3D {
  return {
    position: { face, side },
    colour,
    radius,
  };
}

describe('3D placed lights', () => {
  test('light helpers and validateChange3D accept valid lights and reject invalid payloads', () => {
    const sqWall: GridFace3D = { x: 1, y: 0, z: 2, face: 'f0' };
    const hexF2: GridFace3D = { x: 0, y: 1, z: -1, face: 'f2' };

    expect(lightAnchor3DString({ face: sqWall, side: 1 })).toBe('1,0,2:f0:+');
    expect(lightAnchor3DString({ face: sqWall, side: -1 })).toBe('1,0,2:f0:-');
    expect(lightAnchors3DEqual({ face: sqWall, side: 1 }, { face: { ...sqWall }, side: 1 })).toBe(true);
    expect(lightAnchors3DEqual({ face: sqWall, side: 1 }, { face: sqWall, side: -1 })).toBe(false);
    expect(lightAnchors3DEqual({ face: sqWall, side: 1 }, undefined)).toBe(false);

    // Valid lightAdd / lightRemove on square3d and hex3d (including f2 on hex3d)
    const addSq = validateChange3D(MapType.Square3D, {
      ...createLight3DAdd(makeLight(sqWall, 1, 0xFFAA00, MIN_LIGHT_RADIUS_3D)),
      extra: 'strip-me',
    });
    expect(addSq.ok).toBe(true);
    if (addSq.ok) {
      expect('extra' in addSq.value).toBe(false);
    }
    expect(validateChange3D(MapType.Square3D, createLight3DRemove({ face: sqWall, side: -1 })).ok).toBe(true);
    expect(validateChange3D(MapType.Hex3D, createLight3DAdd(makeLight(hexF2, -1, 0, MAX_LIGHT_RADIUS_3D))).ok).toBe(true);
    expect(validateChange3D(MapType.Hex3D, createLight3DRemove({ face: hexF2, side: 1 })).ok).toBe(true);

    // Invalid side
    expect(validateChange3D(MapType.Square3D, {
      kind: 'lightAdd',
      feature: { position: { face: sqWall, side: 0 }, colour: 0xFFFFFF, radius: 8 },
    }).ok).toBe(false);
    expect(validateChange3D(MapType.Square3D, {
      kind: 'lightAdd',
      feature: { position: { face: sqWall, side: 2 }, colour: 0xFFFFFF, radius: 8 },
    }).ok).toBe(false);
    expect(validateChange3D(MapType.Square3D, {
      kind: 'lightRemove',
      position: { face: sqWall, side: 0 },
    }).ok).toBe(false);

    // Invalid radius
    for (const badRadius of [0, 33, NaN, Infinity, -Infinity]) {
      expect(validateChange3D(MapType.Square3D, createLight3DAdd(makeLight(sqWall, 1, 0xFFFFFF, badRadius))).ok).toBe(false);
    }

    // Negative colour
    expect(validateChange3D(MapType.Square3D, createLight3DAdd(makeLight(sqWall, 1, -1, 8))).ok).toBe(false);

    // Invalid face channel (f2 on square3d)
    expect(validateChange3D(MapType.Square3D, createLight3DAdd(makeLight(hexF2, 1, 0xFFFFFF, 8))).ok).toBe(false);
    expect(validateChange3D(MapType.Square3D, createLight3DRemove({ face: hexF2, side: 1 })).ok).toBe(false);

    // -0 normalized to +0 in light anchor coordinates
    const negZero = validateChange3D(MapType.Square3D, createLight3DRemove({
      face: { x: -0, y: -0, z: -0, face: 'floor' },
      side: 1,
    }));
    expect(negZero.ok).toBe(true);
    if (negZero.ok && negZero.value.kind === 'lightRemove') {
      expect(Object.is(negZero.value.position.face.x, 0)).toBe(true);
      expect(Object.is(negZero.value.position.face.y, 0)).toBe(true);
      expect(Object.is(negZero.value.position.face.z, 0)).toBe(true);
    }
  });

  test('supports both sides of a solid wall/floor and implicit Y=0 defaultFloor rules', () => {
    const mapDefault = makeMap(MapType.Square3D, { options3d: { defaultFloor: true } });
    const tracker = new SimpleChangeTracker3D(MapType.Square3D, mapDefault.options3d, basicUser);

    const wall: GridFace3D = { x: 2, y: 0, z: 0, face: 'f0' };
    const y0Floor: GridFace3D = { x: 3, y: 0, z: 4, face: 'floor' };
    const holeFloor: GridFace3D = { x: 5, y: 0, z: 5, face: 'floor' };

    const lightPos = makeLight(wall, 1, 0xFF8800, 10);
    const lightNeg = makeLight(wall, -1, 0x4488FF, 6);
    const floorLight = makeLight(y0Floor, 1, 0xFFEEAA, 8);

    // Solid wall accepts lights on both +1 and -1 sides
    expect(trackChanges3D(mapDefault, tracker, [
      createFace3DAdd({ position: wall, colour: 0, kind: 'solid' }),
      createLight3DAdd(lightPos),
      createLight3DAdd(lightNeg),
    ], mapDefault.owner)).toBe(true);

    expect(tracker.getLight(lightPos.position)).toEqual(lightPos);
    expect(tracker.getLight(lightNeg.position)).toEqual(lightNeg);
    expect(tracker.getLightsOnFace(wall)).toEqual([lightPos, lightNeg]);

    // Implicit Y=0 defaultFloor accepts lights when defaultFloor === true (both sides)
    const floorLightNeg = makeLight(y0Floor, -1, 0x223344, 5);
    expect(trackChanges3D(mapDefault, tracker, [
      createLight3DAdd(floorLight),
      createLight3DAdd(floorLightNeg),
    ], mapDefault.owner)).toBe(true);
    expect(tracker.getLightsOnFace(y0Floor)).toEqual([floorLight, floorLightNeg]);

    // Absent Y=0 cell rejects lights
    expect(trackChanges3D(mapDefault, tracker, [
      createFace3DAdd({ position: holeFloor, colour: 0, kind: 'absent' }),
    ], mapDefault.owner)).toBe(true);
    expect(trackChanges3D(mapDefault, tracker, [
      createLight3DAdd(makeLight(holeFloor, 1)),
    ], mapDefault.owner)).toBe(false);

    // defaultFloor === false rejects lights on unset Y=0 floor
    const mapOpen = makeMap(MapType.Square3D, { options3d: { defaultFloor: false } });
    const openTracker = new SimpleChangeTracker3D(MapType.Square3D, mapOpen.options3d, basicUser);
    expect(trackChanges3D(mapOpen, openTracker, [
      createLight3DAdd(floorLight),
    ], mapOpen.owner)).toBe(false);
    expect(openTracker.lights.size).toBe(0);
  });

  test('adding a wall and attaching a light in the same batch succeeds in either order', () => {
    const map = makeMap(MapType.Hex3D, { options3d: { defaultFloor: false } });
    const wall: GridFace3D = { x: 0, y: 1, z: 0, face: 'f2' };
    const faceAdd = createFace3DAdd({ position: wall, colour: 0x333333, kind: 'solid' });
    const light = makeLight(wall, 1, 0xFFCC88, 12);
    const lightAdd = createLight3DAdd(light);

    const trackerA = new SimpleChangeTracker3D(MapType.Hex3D, map.options3d, basicUser);
    expect(trackChanges3D(map, trackerA, [lightAdd, faceAdd], map.owner)).toBe(true);
    expect(trackerA.getFace(wall)?.kind).toBe('solid');
    expect(trackerA.getLight(light.position)).toEqual(light);

    const trackerB = new SimpleChangeTracker3D(MapType.Hex3D, map.options3d, basicUser);
    expect(trackChanges3D(map, trackerB, [faceAdd, lightAdd], map.owner)).toBe(true);
    expect(trackerB.getFace(wall)?.kind).toBe('solid');
    expect(trackerB.getLight(light.position)).toEqual(light);
  });

  test('repainting a wall or floor with an attached light succeeds and preserves the light', () => {
    const map = makeMap(MapType.Square3D, { options3d: { defaultFloor: false } });
    const tracker = new SimpleChangeTracker3D(MapType.Square3D, map.options3d, basicUser);

    const wall: GridFace3D = { x: 1, y: 0, z: 0, face: 'f1' };
    const floor: GridFace3D = { x: 1, y: 1, z: 0, face: 'floor' };
    const wallLight = makeLight(wall, 1, 0xFFAA44, 9);
    const floorLight = makeLight(floor, -1, 0x88CCFF, 7);

    expect(trackChanges3D(map, tracker, [
      createFace3DAdd({ position: wall, colour: 0x111111, kind: 'solid' }),
      createFace3DAdd({ position: floor, colour: 0x222222, kind: 'solid' }),
      createLight3DAdd(wallLight),
      createLight3DAdd(floorLight),
    ], map.owner)).toBe(true);

    // Repaint wall and floor in a single batch
    expect(trackChanges3D(map, tracker, [
      createFace3DRemove(wall),
      createFace3DAdd({ position: wall, colour: 0x999999, kind: 'solid' }),
      createFace3DRemove(floor),
      createFace3DAdd({ position: floor, colour: 0xAAAAAA, kind: 'solid' }),
    ], map.owner)).toBe(true);

    expect(tracker.getFace(wall)?.colour).toBe(0x999999);
    expect(tracker.getFace(floor)?.colour).toBe(0xAAAAAA);
    expect(tracker.getLight(wallLight.position)).toEqual(wallLight);
    expect(tracker.getLight(floorLight.position)).toEqual(floorLight);
  });

  test('removing a host face or opening a Y=0 hole with attached lights fails atomically unless lights are also removed', () => {
    const map = makeMap(MapType.Square3D, { options3d: { defaultFloor: true } });
    const tracker = new SimpleChangeTracker3D(MapType.Square3D, map.options3d, basicUser);

    const wall: GridFace3D = { x: 0, y: 0, z: 0, face: 'f0' };
    const wallLightPos = makeLight(wall, 1, 0xFFAA00, 8);
    const wallLightNeg = makeLight(wall, -1, 0x00AAFF, 6);
    const y0Floor: GridFace3D = { x: 4, y: 0, z: 4, face: 'floor' };
    const y0Light = makeLight(y0Floor, 1, 0xFFFFFF, 10);

    expect(trackChanges3D(map, tracker, [
      createFace3DAdd({ position: wall, colour: 0x444444, kind: 'solid' }),
      createLight3DAdd(wallLightPos),
      createLight3DAdd(wallLightNeg),
      createFace3DAdd({ position: y0Floor, colour: 0x555555, kind: 'solid' }),
      createLight3DAdd(y0Light),
    ], map.owner)).toBe(true);

    const countBefore = tracker.objectCount;

    // Removing host wall without removing its lights fails and rolls back
    expect(trackChanges3D(map, tracker, [createFace3DRemove(wall)], map.owner)).toBe(false);
    expect(tracker.getFace(wall)?.colour).toBe(0x444444);
    expect(tracker.getLightsOnFace(wall)).toEqual([wallLightPos, wallLightNeg]);
    expect(tracker.objectCount).toBe(countBefore);

    // Removing only one of two lights while removing the wall fails and rolls back both
    expect(trackChanges3D(map, tracker, [
      createFace3DRemove(wall),
      createLight3DRemove(wallLightPos.position),
    ], map.owner)).toBe(false);
    expect(tracker.getFace(wall)?.colour).toBe(0x444444);
    expect(tracker.getLightsOnFace(wall)).toEqual([wallLightPos, wallLightNeg]);
    expect(tracker.objectCount).toBe(countBefore);

    // Adding an absent hole on Y=0 with an attached light fails and rolls back (including explicit face removal)
    expect(trackChanges3D(map, tracker, [
      createFace3DRemove(y0Floor),
      createFace3DAdd({ position: y0Floor, colour: 0, kind: 'absent' }),
    ], map.owner)).toBe(false);
    expect(tracker.getFace(y0Floor)).toEqual({ position: y0Floor, colour: 0x555555, kind: 'solid' });
    expect(tracker.getLight(y0Light.position)).toEqual(y0Light);
    expect(tracker.objectCount).toBe(countBefore);

    // Removing both lights and host wall succeeds in either order
    expect(trackChanges3D(map, tracker, [
      createFace3DRemove(wall),
      createLight3DRemove(wallLightPos.position),
      createLight3DRemove(wallLightNeg.position),
    ], map.owner)).toBe(true);
    expect(tracker.getFace(wall)).toBeUndefined();
    expect(tracker.getLightsOnFace(wall)).toEqual([]);

    const wall2: GridFace3D = { x: 2, y: 0, z: 2, face: 'f1' };
    const wall2Light = makeLight(wall2, 1);
    expect(trackChanges3D(map, tracker, [
      createFace3DAdd({ position: wall2, colour: 0, kind: 'solid' }),
      createLight3DAdd(wall2Light),
    ], map.owner)).toBe(true);
    expect(trackChanges3D(map, tracker, [
      createLight3DRemove(wall2Light.position),
      createFace3DRemove(wall2),
    ], map.owner)).toBe(true);
    expect(tracker.getFace(wall2)).toBeUndefined();
    expect(tracker.getLight(wall2Light.position)).toBeUndefined();

    // Removing Y=0 light and opening absent hole in same batch succeeds
    expect(trackChanges3D(map, tracker, [
      createFace3DRemove(y0Floor),
      createFace3DAdd({ position: y0Floor, colour: 0, kind: 'absent' }),
      createLight3DRemove(y0Light.position),
    ], map.owner)).toBe(true);
    expect(tracker.isFaceSolid(y0Floor)).toBe(false);
    expect(tracker.getLight(y0Light.position)).toBeUndefined();
  });

  test('enforces permissions, objectCount / policy caps, and netObjectCount3D for lights', () => {
    const map = makeMap(MapType.Square3D, { ffa: false, owner: 'gm', options3d: { defaultFloor: true } });
    const policy: IUserPolicy = { ...basicUser, objects: 2 };
    const tracker = new SimpleChangeTracker3D(MapType.Square3D, map.options3d, policy);

    const floorA: GridFace3D = { x: 0, y: 0, z: 0, face: 'floor' };
    const floorB: GridFace3D = { x: 1, y: 0, z: 0, face: 'floor' };
    const floorC: GridFace3D = { x: 2, y: 0, z: 0, face: 'floor' };
    const lA = makeLight(floorA, 1);
    const lB = makeLight(floorB, 1);
    const lC = makeLight(floorC, 1);

    // Non-owner cannot add on non-FFA map
    expect(trackChanges3D(map, tracker, [createLight3DAdd(lA)], 'player-1')).toBe(false);
    expect(tracker.objectCount).toBe(0);

    // Owner adds 2 lights (reaches cap)
    expect(trackChanges3D(map, tracker, [createLight3DAdd(lA), createLight3DAdd(lB)], 'gm')).toBe(true);
    expect(tracker.objectCount).toBe(2);

    // 3rd light exceeds policy cap
    expect(trackChanges3D(map, tracker, [createLight3DAdd(lC)], 'gm')).toBe(false);
    expect(tracker.objectCount).toBe(2);

    // Non-owner cannot remove on non-FFA map
    expect(trackChanges3D(map, tracker, [createLight3DRemove(lA.position)], 'player-1')).toBe(false);
    expect(tracker.objectCount).toBe(2);

    expect(netObjectCount3D([
      createLight3DAdd(lA),
      createLight3DAdd(lB),
      createLight3DRemove(lA.position),
    ])).toBe(1);
    expect(netObjectCount3D([createLight3DRemove(lB.position)])).toBe(-1);

    // Pre-populated lights dictionary seeds objectCount
    const seededLights = new FeatureDictionary3D<LightAnchor3D, ILight3D>(lightAnchor3DString);
    seededLights.add(lA);
    const seededTracker = new SimpleChangeTracker3D(
      MapType.Square3D,
      map.options3d,
      policy,
      undefined,
      undefined,
      seededLights,
    );
    expect(seededTracker.objectCount).toBe(1);
    expect(seededTracker.getLight(lA.position)).toEqual(lA);
  });

  test('getConsolidated emits faces before lights and replays cleanly into a fresh tracker', () => {
    const map = makeMap(MapType.Hex3D, { options3d: { defaultFloor: false } });
    const tracker = new SimpleChangeTracker3D(MapType.Hex3D, map.options3d, basicUser);

    const wall: GridFace3D = { x: 1, y: 0, z: -1, face: 'f2' };
    const floor: GridFace3D = { x: 0, y: 0, z: 0, face: 'floor' };
    const light1 = makeLight(wall, 1, 0xFF9933, 10);
    const light2 = makeLight(floor, 1, 0x99CCFF, 6);

    expect(trackChanges3D(map, tracker, [
      createFace3DAdd({ position: wall, colour: 0x333333, kind: 'solid' }),
      createFace3DAdd({ position: floor, colour: 0x444444, kind: 'solid' }),
      createLight3DAdd(light1),
      createLight3DAdd(light2),
    ], map.owner)).toBe(true);

    const consolidated = tracker.getConsolidated();
    const firstLightIdx = consolidated.findIndex(c => c.kind === 'lightAdd');
    const lastFaceIdx = consolidated.map(c => c.kind).lastIndexOf('faceAdd');
    expect(lastFaceIdx).toBeGreaterThanOrEqual(0);
    expect(firstLightIdx).toBeGreaterThan(lastFaceIdx);

    const fresh = new SimpleChangeTracker3D(MapType.Hex3D, map.options3d, basicUser);
    expect(trackChanges3D(map, fresh, consolidated, map.owner)).toBe(true);
    expect(fresh.objectCount).toBe(tracker.objectCount);
    expect(fresh.getFace(wall)).toEqual(tracker.getFace(wall));
    expect(fresh.getFace(floor)).toEqual(tracker.getFace(floor));
    expect(fresh.getLight(light1.position)).toEqual(light1);
    expect(fresh.getLight(light2.position)).toEqual(light2);

    fresh.clear();
    expect(fresh.lights.size).toBe(0);
    expect(fresh.objectCount).toBe(0);
  });
});

describe('legacy 3D note backwards compatibility', () => {
  test('validateChange3D and validateChanges3DArray reject noteAdd and noteRemove', () => {
    const legacyNoteAdd = {
      kind: 'noteAdd',
      feature: {
        id: 'note-1',
        position: { x: 1, y: 0, z: 2 },
        colour: 1,
        text: 'Old note',
        visibleToPlayers: true,
      },
    };
    const legacyNoteRemove = {
      kind: 'noteRemove',
      position: { x: 1, y: 0, z: 2 },
    };

    expect(validateChange3D(MapType.Square3D, legacyNoteAdd).ok).toBe(false);
    expect(validateChange3D(MapType.Square3D, legacyNoteRemove).ok).toBe(false);
    expect(validateChanges3DArray(MapType.Square3D, [legacyNoteAdd]).ok).toBe(false);
    expect(validateChanges3DArray(MapType.Square3D, [legacyNoteRemove]).ok).toBe(false);
  });

  test('validateChange3D accepts tokens without note fields and strips legacy note fields', () => {
    const cleanToken = makeToken('clean-1', 1, { kind: 'cell', x: 0, y: 0, z: 0 });
    const cleanRes = validateChange3D(MapType.Square3D, createToken3DAdd(cleanToken));
    expect(cleanRes.ok).toBe(true);
    if (cleanRes.ok && cleanRes.value.kind === 'tokenAdd') {
      expect('note' in cleanRes.value.feature).toBe(false);
      expect('noteVisibleToPlayers' in cleanRes.value.feature).toBe(false);
    }

    const legacyToken = {
      ...cleanToken,
      id: 'legacy-1',
      note: 'Old',
      noteVisibleToPlayers: true,
    };
    const legacyRes = validateChange3D(MapType.Square3D, { kind: 'tokenAdd', feature: legacyToken });
    expect(legacyRes.ok).toBe(true);
    if (legacyRes.ok && legacyRes.value.kind === 'tokenAdd') {
      expect('note' in legacyRes.value.feature).toBe(false);
      expect('noteVisibleToPlayers' in legacyRes.value.feature).toBe(false);
    }
  });

  test('validateChanges3D strips legacy noteAdd/noteRemove and token note fields while still rejecting bogus items', () => {
    const face = createFace3DAdd({ position: { x: 0, y: 0, z: 0, face: 'f0' }, colour: 2, kind: 'solid' });
    const legacyNoteAdd = {
      kind: 'noteAdd',
      feature: { id: 'n1', position: { x: 0, y: 0, z: 0 }, colour: 1, text: 'Legacy', visibleToPlayers: true },
    };
    const legacyNoteRemove = {
      kind: 'noteRemove',
      position: { x: 0, y: 0, z: 0 },
    };
    const legacyTokenAdd = {
      kind: 'tokenAdd',
      feature: {
        ...makeToken('tok-legacy', 1, { kind: 'cell', x: 1, y: 0, z: 0 }),
        note: 'Old token note',
        noteVisibleToPlayers: true,
      },
    };

    const res = validateChanges3D(MapType.Square3D, {
      v: CHANGES_3D_VERSION,
      chs: [legacyNoteAdd, face, legacyNoteRemove, legacyTokenAdd],
      incremental: false,
      resync: false,
      user: 'owner-1',
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.chs).toHaveLength(2);
      expect(res.value.chs[0]).toEqual(face);
      expect(res.value.chs[1].kind).toBe('tokenAdd');
      if (res.value.chs[1].kind === 'tokenAdd') {
        expect('note' in res.value.chs[1].feature).toBe(false);
        expect('noteVisibleToPlayers' in res.value.chs[1].feature).toBe(false);
      }
    }

    const badRes = validateChanges3D(MapType.Square3D, {
      v: CHANGES_3D_VERSION,
      chs: [legacyNoteAdd, { kind: 'bogus' }],
      incremental: true,
      resync: false,
      user: 'owner-1',
    });
    expect(badRes.ok).toBe(false);
    if (!badRes.ok) {
      expect(badRes.error).toContain('chs[1]:');
    }
  });

  test('trackChanges3D and netObjectCount3D silently ignore raw legacy note changes regardless of permissions', () => {
    const map = makeMap(MapType.Square3D, { ffa: false, owner: 'gm' });
    const tracker = new SimpleChangeTracker3D(MapType.Square3D, map.options3d, basicUser);

    const legacyNoteAdd = {
      kind: 'noteAdd',
      feature: { id: 'n1', position: { x: 0, y: 0, z: 0 }, colour: 1, text: 'Legacy', visibleToPlayers: false },
    };
    const legacyNoteRemove = {
      kind: 'noteRemove',
      position: { x: 0, y: 0, z: 0 },
    };
    const face = createFace3DAdd({ position: { x: 0, y: 0, z: 0, face: 'f0' }, colour: 2, kind: 'solid' });

    // Non-owner legacy-note-only batch succeeds silently as a no-op
    expect(trackChanges3D(
      map,
      tracker,
      [legacyNoteAdd, legacyNoteRemove] as unknown as Change3D[],
      'player-1',
    )).toBe(true);
    expect(tracker.objectCount).toBe(0);

    // Mixed batch with owner applies only the faceAdd
    expect(trackChanges3D(
      map,
      tracker,
      [legacyNoteAdd, face, legacyNoteRemove] as unknown as Change3D[],
      'gm',
    )).toBe(true);
    expect(tracker.objectCount).toBe(1);
    expect(tracker.getConsolidated()).toEqual([face]);

    expect(netObjectCount3D([legacyNoteAdd, face, legacyNoteRemove] as unknown as Change3D[])).toBe(1);
  });
});
