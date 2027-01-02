import { describe, test, expect } from 'vitest';
import {
  Change,
  ChangeCategory,
  createImageAdd,
  createNoteAdd,
  createTokenAdd,
  createTokenMove,
  createWallAdd,
  createWallRemove,
} from './change';
import {
  Change3D,
  createFace3DAdd,
  createLight3DAdd,
  createToken3DAdd,
} from './change3d';
import { IToken } from './feature';
import { IToken3D } from './feature3d';
import { MapType } from './map';
import { basicUser } from './policy';
import {
  MAP_EXPORT_FORMAT,
  MAP_EXPORT_VERSION,
  MAX_MAP_DESCRIPTION_LENGTH,
  MAX_MAP_NAME_LENGTH,
  mapExportFileName,
  prepareMapImport,
  stripChanges3DForExport,
  stripChangesForExport,
} from './mapTransfer';

describe('mapTransfer constants', () => {
  test('exports expected format constants and length limits', () => {
    expect(MAP_EXPORT_FORMAT).toBe('wallandshadow-map');
    expect(MAP_EXPORT_VERSION).toBe(1);
    expect(MAX_MAP_NAME_LENGTH).toBe(30);
    expect(MAX_MAP_DESCRIPTION_LENGTH).toBe(300);
  });
});

describe('stripChangesForExport', () => {
  test('drops character tokens and images, clears players/sprites without mutating input', () => {
    const charToken: IToken = {
      id: 'tok-char',
      position: { x: 0, y: 0 },
      colour: 1,
      players: ['u1'],
      size: '1',
      text: 'PC',
      note: 'Hero',
      noteVisibleToPlayers: true,
      characterId: 'c1',
      sprites: [{ source: 'images/u/char', geometry: '1x1' }],
      outline: false,
    };
    const npcToken: IToken = {
      id: 'tok-npc',
      position: { x: 2, y: 3 },
      colour: 4,
      players: ['u1'],
      size: '2',
      text: 'Gob',
      note: 'Sneaky',
      noteVisibleToPlayers: false,
      characterId: '',
      sprites: [{ source: 'images/u/1', geometry: '1x1' }],
      outline: true,
    };
    const wall = createWallAdd({ position: { x: 0, y: 0, edge: 0 }, colour: 2 });
    const img = createImageAdd({
      id: 'img-1',
      image: { name: 'bg.png', path: 'images/u/bg' },
      rotation: '0',
      start: { anchorType: 'pixel', x: 0, y: 0 },
      end: { anchorType: 'pixel', x: 100, y: 100 },
    });
    const note = createNoteAdd({
      id: 'note-1',
      position: { x: 1, y: 1 },
      colour: 3,
      text: 'Trap',
      visibleToPlayers: false,
    });

    const input: Change[] = [
      wall,
      createTokenAdd(charToken),
      createTokenAdd(npcToken),
      img,
      note,
    ];

    const result = stripChangesForExport(input);

    expect(result.dropped).toBe(2);
    expect(result.chs).toHaveLength(3);
    expect(result.chs[0]).toEqual(wall);
    expect(result.chs[2]).toEqual(note);

    const survivingTokenChange = result.chs[1];
    expect(survivingTokenChange).toEqual({
      ...createTokenAdd(npcToken),
      feature: {
        ...npcToken,
        players: [],
        sprites: [],
      },
    });

    // Input objects must not be mutated
    expect(npcToken.players).toEqual(['u1']);
    expect(npcToken.sprites).toEqual([{ source: 'images/u/1', geometry: '1x1' }]);
    expect(input).toHaveLength(5);
  });
});

describe('stripChanges3DForExport', () => {
  test('drops character tokens, clears players/sprites, keeps modelId/flags without mutating input', () => {
    const charToken: IToken3D = {
      id: 'tok3d-char',
      anchor: { kind: 'cell', x: 0, y: 0, z: 0 },
      colour: 1,
      players: ['u1'],
      size: 1,
      text: 'PC',
      characterId: 'c1',
      sprites: [{ source: 'images/u/char', geometry: '1x1' }],
      modelId: 'knight',
      flags: ['hero'],
    };
    const monsterToken: IToken3D = {
      id: 'tok3d-mon',
      anchor: { kind: 'cell', x: 1, y: 0, z: 2 },
      colour: 5,
      players: ['u2'],
      size: 1,
      text: 'Twr',
      characterId: '',
      sprites: [{ source: 'images/u/1', geometry: '1x1' }],
      modelId: 'tower',
      flags: ['x'],
    };
    const face = createFace3DAdd({
      position: { x: 0, y: 0, z: 0, face: 'f0' },
      colour: 2,
      kind: 'solid',
    });
    const light = createLight3DAdd({
      position: { face: { x: 0, y: 0, z: 0, face: 'f0' }, side: 1 },
      colour: 0xffaa00,
      radius: 8,
    });

    const input: Change3D[] = [
      face,
      createToken3DAdd(charToken),
      createToken3DAdd(monsterToken),
      light,
    ];

    const result = stripChanges3DForExport(input);

    expect(result.dropped).toBe(1);
    expect(result.chs).toHaveLength(3);
    expect(result.chs[0]).toEqual(face);
    expect(result.chs[2]).toEqual(light);

    expect(result.chs[1]).toEqual({
      ...createToken3DAdd(monsterToken),
      feature: {
        ...monsterToken,
        players: [],
        sprites: [],
        modelId: 'tower',
        flags: ['x'],
      },
    });

    // Input objects must not be mutated
    expect(monsterToken.players).toEqual(['u2']);
    expect(monsterToken.sprites).toEqual([{ source: 'images/u/1', geometry: '1x1' }]);
  });
});

describe('mapExportFileName', () => {
  test('sanitises special characters and collapses whitespace', () => {
    expect(mapExportFileName('Goblin caves: level 1/2')).toBe(
      'Goblin caves level 12.was-map.json',
    );
  });

  test('falls back to map when name is blank or has only stripped characters', () => {
    expect(mapExportFileName('   ')).toBe('map.was-map.json');
    expect(mapExportFileName(':::/???')).toBe('map.was-map.json');
  });

  test('preserves allowed characters [A-Za-z0-9 _.-]', () => {
    expect(mapExportFileName('Level_1-A.v2')).toBe('Level_1-A.v2.was-map.json');
  });
});

function makeValidFile(overrides: Record<string, unknown> = {}, mapOverrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    format: MAP_EXPORT_FORMAT,
    version: MAP_EXPORT_VERSION,
    exportedAt: '2027-01-01T00:00:00.000Z',
    map: {
      name: 'Imported Map',
      description: 'Test description',
      ty: MapType.Hex,
      ffa: true,
      enableGroupVision: false,
      ...mapOverrides,
    },
    chs: [],
    ...overrides,
  };
}

function makeToken2D(overrides: Partial<IToken> = {}): IToken {
  return {
    id: 'tok-1',
    position: { x: 0, y: 0 },
    colour: 1,
    players: [],
    size: '1',
    text: 'T',
    note: '',
    noteVisibleToPlayers: false,
    characterId: '',
    sprites: [],
    outline: false,
    ...overrides,
  };
}

function makeToken3D(overrides: Partial<IToken3D> = {}): IToken3D {
  return {
    id: 'tok3d-1',
    anchor: { kind: 'cell', x: 0, y: 0, z: 0 },
    colour: 1,
    players: [],
    size: 1,
    text: 'T',
    characterId: '',
    sprites: [],
    modelId: '',
    flags: [],
    ...overrides,
  };
}

describe('prepareMapImport', () => {
  test('rejects whole file for malformed envelope, metadata, or oversized chs', () => {
    const smallPolicy = { ...basicUser, objects: 2 };
    const wall = createWallAdd({ position: { x: 0, y: 0, edge: 0 }, colour: 1 });

    const cases: { label: string; input: unknown }[] = [
      { label: 'null', input: null },
      { label: 'wrong format', input: makeValidFile({ format: 'other' }) },
      { label: 'unknown version', input: makeValidFile({ version: 2 }) },
      { label: 'invalid map type', input: makeValidFile({}, { ty: 'octagon' }) },
      { label: 'options3d on hex', input: makeValidFile({}, { ty: MapType.Hex, options3d: { defaultFloor: true } }) },
      { label: 'options3d null on hex', input: makeValidFile({}, { ty: MapType.Hex, options3d: null }) },
      { label: 'invalid options3d on square3d', input: makeValidFile({}, { ty: MapType.Square3D, options3d: { defaultFloor: 'yes' } }) },
      { label: 'empty name', input: makeValidFile({}, { name: '' }) },
      { label: 'name of 31 chars', input: makeValidFile({}, { name: 'a'.repeat(MAX_MAP_NAME_LENGTH + 1) }) },
      { label: 'description over max', input: makeValidFile({}, { description: 'd'.repeat(MAX_MAP_DESCRIPTION_LENGTH + 1) }) },
      { label: 'non-boolean ffa', input: makeValidFile({}, { ffa: 'yes' }) },
      { label: 'non-boolean enableGroupVision', input: makeValidFile({}, { enableGroupVision: 1 }) },
      { label: 'chs not an array', input: makeValidFile({ chs: {} }) },
      { label: 'chs longer than policy.objects', input: makeValidFile({ chs: [wall, wall, wall] }) },
    ];

    for (const { label, input } of cases) {
      const result = prepareMapImport(input, smallPolicy, 'owner-1');
      expect(result.ok, label).toBe(false);
    }
  });

  test('defaults omitted options3d on 3D maps to defaultMapOptions3D', () => {
    const file = makeValidFile({}, { ty: MapType.Square3D });
    const result = prepareMapImport(file, basicUser, 'owner-1');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.kind).toBe('3d');
    expect(result.value.map.options3d).toEqual({ defaultFloor: true });
    expect(result.value.skipped).toBe(0);
    expect(result.value.chs).toEqual([]);
  });

  test('3D tokens declared before their floors all import', () => {
    const token = makeToken3D({ id: 'elevated', anchor: { kind: 'cell', x: 0, y: 1, z: 0 } });
    const floor = createFace3DAdd({
      position: { x: 0, y: 1, z: 0, face: 'floor' },
      colour: 2,
      kind: 'solid',
    });
    const file = makeValidFile(
      { chs: [createToken3DAdd(token), floor] },
      { ty: MapType.Square3D, options3d: { defaultFloor: false } },
    );

    const result = prepareMapImport(file, basicUser, 'owner-1');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.kind).toBe('3d');
    if (result.value.kind !== '3d') return;
    expect(result.value.skipped).toBe(0);
    expect(result.value.chs.some(ch => ch.kind === 'tokenAdd' && ch.feature.id === 'elevated')).toBe(true);
  });

  test('3D flying token with no floor is skipped', () => {
    const token = makeToken3D({ id: 'flying', anchor: { kind: 'cell', x: 0, y: 1, z: 0 } });
    const file = makeValidFile(
      { chs: [createToken3DAdd(token)] },
      { ty: MapType.Square3D, options3d: { defaultFloor: false } },
    );

    const result = prepareMapImport(file, basicUser, 'owner-1');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.skipped).toBe(1);
    expect(result.value.chs).toEqual([]);
  });

  test('3D light before its host face imports', () => {
    const hostFace = { x: 0, y: 0, z: 0, face: 'f0' as const };
    const light = createLight3DAdd({
      position: { face: hostFace, side: 1 },
      colour: 0xffaa00,
      radius: 6,
    });
    const wall = createFace3DAdd({ position: hostFace, colour: 4, kind: 'solid' });
    const file = makeValidFile(
      { chs: [light, wall] },
      { ty: MapType.Square3D, options3d: { defaultFloor: false } },
    );

    const result = prepareMapImport(file, basicUser, 'owner-1');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.kind).toBe('3d');
    if (result.value.kind !== '3d') return;
    expect(result.value.skipped).toBe(0);
    expect(result.value.chs.some(ch => ch.kind === 'lightAdd')).toBe(true);
  });

  test('2D wall beats token regardless of order', () => {
    // Hex size '2 (left)' at (0,0) has fill edge (0,0,0)
    const largeToken = makeToken2D({ id: 'big', position: { x: 0, y: 0 }, size: '2 (left)' });
    const wall = createWallAdd({ position: { x: 0, y: 0, edge: 0 }, colour: 3 });
    const file = makeValidFile(
      { chs: [createTokenAdd(largeToken), wall] },
      { ty: MapType.Hex },
    );

    const result = prepareMapImport(file, basicUser, 'owner-1');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.kind).toBe('2d');
    if (result.value.kind !== '2d') return;
    expect(result.value.skipped).toBe(1);
    expect(result.value.chs).toEqual([wall]);
  });

  test('2D overlapping tokens: first in file wins', () => {
    const tokenA = makeToken2D({ id: 'a', position: { x: 2, y: 3 } });
    const tokenB = makeToken2D({ id: 'b', position: { x: 2, y: 3 } });
    const file = makeValidFile(
      { chs: [createTokenAdd(tokenA), createTokenAdd(tokenB)] },
      { ty: MapType.Hex },
    );

    const result = prepareMapImport(file, basicUser, 'owner-1');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.kind).toBe('2d');
    if (result.value.kind !== '2d') return;
    expect(result.value.skipped).toBe(1);
    const tokenAdds = result.value.chs.filter(
      ch => ch.cat === ChangeCategory.Token && ch.ty === 1,
    );
    expect(tokenAdds).toHaveLength(1);
    expect(tokenAdds[0]).toEqual(createTokenAdd(tokenA));
  });

  test('removes, moves, and invalid items are skipped and counted', () => {
    const wallAdd = createWallAdd({ position: { x: 0, y: 0, edge: 0 }, colour: 2 });
    const wallRemove = createWallRemove({ x: 0, y: 0, edge: 0 });
    const tokenMove = createTokenMove({ x: 0, y: 0 }, { x: 1, y: 0 }, 'tok-1');
    const file = makeValidFile(
      { chs: [wallAdd, wallRemove, tokenMove, { cat: 99 }] },
      { ty: MapType.Hex },
    );

    const result = prepareMapImport(file, basicUser, 'owner-1');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.kind).toBe('2d');
    if (result.value.kind !== '2d') return;
    expect(result.value.skipped).toBe(3);
    expect(result.value.chs).toEqual([wallAdd]);
  });

  test('strips character tokens, players, sprites, and 2D images on import', () => {
    const charToken = makeToken2D({ id: 'pc', characterId: 'char-1', players: ['u1'] });
    const npcToken = makeToken2D({
      id: 'npc',
      position: { x: 1, y: 0 },
      players: ['u1'],
      sprites: [{ source: 'images/u/s1', geometry: '1x1' }],
    });
    const img = createImageAdd({
      id: 'img-1',
      image: { name: 'bg.png', path: 'images/u/bg' },
      rotation: '0',
      start: { anchorType: 'pixel', x: 0, y: 0 },
      end: { anchorType: 'pixel', x: 100, y: 100 },
    });
    const file2d = makeValidFile(
      { chs: [createTokenAdd(charToken), createTokenAdd(npcToken), img] },
      { ty: MapType.Hex },
    );

    const res2d = prepareMapImport(file2d, basicUser, 'owner-1');
    expect(res2d.ok).toBe(true);
    if (!res2d.ok) return;
    expect(res2d.value.kind).toBe('2d');
    if (res2d.value.kind !== '2d') return;
    expect(res2d.value.skipped).toBe(2);
    expect(res2d.value.chs).toEqual([
      createTokenAdd({ ...npcToken, players: [], sprites: [], characterId: '' }),
    ]);

    const charToken3d = makeToken3D({ id: 'pc3', characterId: 'char-1', players: ['u1'] });
    const monToken3d = makeToken3D({
      id: 'mon3',
      anchor: { kind: 'cell', x: 1, y: 0, z: 0 },
      players: ['u2'],
      sprites: [{ source: 'images/u/s2', geometry: '1x1' }],
      modelId: 'goblin',
      flags: ['elite'],
    });
    const file3d = makeValidFile(
      { chs: [createToken3DAdd(charToken3d), createToken3DAdd(monToken3d)] },
      { ty: MapType.Square3D, options3d: { defaultFloor: true } },
    );

    const res3d = prepareMapImport(file3d, basicUser, 'owner-1');
    expect(res3d.ok).toBe(true);
    if (!res3d.ok) return;
    expect(res3d.value.kind).toBe('3d');
    if (res3d.value.kind !== '3d') return;
    expect(res3d.value.skipped).toBe(1);
    expect(res3d.value.chs).toEqual([
      createToken3DAdd({
        ...monToken3d,
        players: [],
        sprites: [],
        characterId: '',
        modelId: 'goblin',
        flags: ['elite'],
      }),
    ]);
  });

  test('3D import skips legacy noteAdd entries and strips legacy token note fields', () => {
    const face = createFace3DAdd({
      position: { x: 0, y: 0, z: 0, face: 'f0' },
      colour: 2,
      kind: 'solid',
    });
    const legacyNote = {
      kind: 'noteAdd',
      feature: {
        id: 'note-legacy',
        position: { x: 1, y: 0, z: 1 },
        colour: 3,
        text: 'Old note',
        visibleToPlayers: true,
      },
    };
    const legacyToken = {
      kind: 'tokenAdd',
      feature: {
        ...makeToken3D({ id: 'tok-legacy', anchor: { kind: 'cell', x: 1, y: 0, z: 0 } }),
        note: 'Legacy',
        noteVisibleToPlayers: true,
      },
    };
    const file = makeValidFile(
      { chs: [face, legacyNote, legacyToken] },
      { ty: MapType.Square3D, options3d: { defaultFloor: true } },
    );

    const result = prepareMapImport(file, basicUser, 'owner-1');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.kind).toBe('3d');
    if (result.value.kind !== '3d') return;
    expect(result.value.skipped).toBe(1);
    expect(result.value.chs).toHaveLength(2);
    expect(result.value.chs[0]).toEqual(face);
    expect(result.value.chs[1].kind).toBe('tokenAdd');
    if (result.value.chs[1].kind === 'tokenAdd') {
      expect('note' in result.value.chs[1].feature).toBe(false);
      expect('noteVisibleToPlayers' in result.value.chs[1].feature).toBe(false);
    }
  });
});
