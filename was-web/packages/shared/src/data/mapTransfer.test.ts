import { describe, test, expect } from 'vitest';
import {
  Change,
  createImageAdd,
  createNoteAdd,
  createTokenAdd,
  createWallAdd,
} from './change';
import {
  Change3D,
  createFace3DAdd,
  createLight3DAdd,
  createNote3DAdd,
  createToken3DAdd,
} from './change3d';
import { IToken } from './feature';
import { IToken3D } from './feature3d';
import {
  MAP_EXPORT_FORMAT,
  MAP_EXPORT_VERSION,
  MAX_MAP_DESCRIPTION_LENGTH,
  MAX_MAP_NAME_LENGTH,
  mapExportFileName,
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
      note: 'Hero',
      noteVisibleToPlayers: true,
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
      note: 'Guard tower',
      noteVisibleToPlayers: false,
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
    const note = createNote3DAdd({
      id: 'note3d-1',
      position: { x: 1, y: 0, z: 1 },
      colour: 3,
      text: 'Lever',
      visibleToPlayers: true,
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
      note,
      light,
    ];

    const result = stripChanges3DForExport(input);

    expect(result.dropped).toBe(1);
    expect(result.chs).toHaveLength(4);
    expect(result.chs[0]).toEqual(face);
    expect(result.chs[2]).toEqual(note);
    expect(result.chs[3]).toEqual(light);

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
