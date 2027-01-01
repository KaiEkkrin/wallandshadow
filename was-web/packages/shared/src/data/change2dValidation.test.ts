import { describe, expect, test } from 'vitest';
import {
  ChangeCategory,
  ChangeType,
  createAreaAdd,
  createAreaRemove,
  createImageAdd,
  createImageRemove,
  createNoteAdd,
  createNoteRemove,
  createPlayerAreaAdd,
  createPlayerAreaRemove,
  createTokenAdd,
  createTokenMove,
  createTokenRemove,
  createWallAdd,
  createWallRemove,
  defaultChange,
} from './change';
import { validateChange } from './change2dValidation';
import { IToken } from './feature';
import { MapType, MapType2D } from './map';
import {
  MAX_COLOUR,
  MAX_COORD_ABS,
  MAX_ID_LENGTH,
  MAX_NOTE_LENGTH,
  MAX_PLAYERS,
  MAX_SPRITES,
} from './validation';

function makeValidToken(overrides?: Partial<IToken>): IToken {
  return {
    id: 'tok-1',
    position: { x: 1, y: -2 },
    colour: 3,
    players: ['user-1'],
    size: '1',
    text: 'ABC',
    note: 'A note',
    noteVisibleToPlayers: true,
    characterId: '',
    sprites: [{ source: 'images/u/1', geometry: '1x1' }],
    outline: false,
    ...overrides,
  };
}

describe.each<MapType2D>([MapType.Hex, MapType.Square])(
  'validateChange (%s)',
  (ty) => {
    test('round-trips valid add, move, remove, and no-op changes while stripping extra fields', () => {
      const validCases: Array<{ input: unknown; expected: ReturnType<typeof createWallAdd> | ReturnType<typeof createWallRemove> | ReturnType<typeof createAreaAdd> | ReturnType<typeof createAreaRemove> | ReturnType<typeof createPlayerAreaAdd> | ReturnType<typeof createPlayerAreaRemove> | ReturnType<typeof createTokenAdd> | ReturnType<typeof createTokenMove> | ReturnType<typeof createTokenRemove> | ReturnType<typeof createNoteAdd> | ReturnType<typeof createNoteRemove> | ReturnType<typeof createImageAdd> | ReturnType<typeof createImageRemove> | typeof defaultChange }> = [
        {
          input: {
            ty: ChangeType.Add,
            cat: ChangeCategory.Wall,
            feature: { position: { x: 2, y: -3, edge: 1, evil: 1 }, colour: 4, evil: 1 },
            evil: 1,
          },
          expected: createWallAdd({ position: { x: 2, y: -3, edge: 1 }, colour: 4 }),
        },
        {
          input: {
            ty: ChangeType.Remove,
            cat: ChangeCategory.Wall,
            position: { x: 0, y: 1, edge: 0, evil: 1 },
            evil: 1,
          },
          expected: createWallRemove({ x: 0, y: 1, edge: 0 }),
        },
        {
          input: {
            ty: ChangeType.Add,
            cat: ChangeCategory.Area,
            feature: { position: { x: -5, y: 6, evil: 1 }, colour: 2, stripe: 1, evil: 1 },
            evil: 1,
          },
          expected: createAreaAdd({ position: { x: -5, y: 6 }, colour: 2, stripe: 1 }),
        },
        {
          input: {
            ty: ChangeType.Remove,
            cat: ChangeCategory.Area,
            position: { x: -5, y: 6, evil: 1 },
            evil: 1,
          },
          expected: createAreaRemove({ x: -5, y: 6 }),
        },
        {
          input: {
            ty: ChangeType.Add,
            cat: ChangeCategory.PlayerArea,
            feature: { position: { x: 4, y: 4, evil: 1 }, colour: 0, stripe: 7, evil: 1 },
            evil: 1,
          },
          expected: createPlayerAreaAdd({ position: { x: 4, y: 4 }, colour: 0, stripe: 7 }),
        },
        {
          input: {
            ty: ChangeType.Remove,
            cat: ChangeCategory.PlayerArea,
            position: { x: 4, y: 4, evil: 1 },
            evil: 1,
          },
          expected: createPlayerAreaRemove({ x: 4, y: 4 }),
        },
        {
          input: {
            ty: ChangeType.Add,
            cat: ChangeCategory.Token,
            feature: {
              ...makeValidToken(),
              position: { x: 1, y: -2, evil: 1 },
              sprites: [{ source: 'images/u/1', geometry: '1x1', evil: 1 }],
              evil: 1,
            },
            evil: 1,
          },
          expected: createTokenAdd(makeValidToken()),
        },
        {
          input: {
            ty: ChangeType.Move,
            cat: ChangeCategory.Token,
            oldPosition: { x: 0, y: 0, evil: 1 },
            newPosition: { x: 3, y: 4, evil: 1 },
            tokenId: 'tok-1',
            evil: 1,
          },
          expected: createTokenMove({ x: 0, y: 0 }, { x: 3, y: 4 }, 'tok-1'),
        },
        {
          input: {
            ty: ChangeType.Remove,
            cat: ChangeCategory.Token,
            position: { x: 3, y: 4, evil: 1 },
            tokenId: 'tok-1',
            evil: 1,
          },
          expected: createTokenRemove({ x: 3, y: 4 }, 'tok-1'),
        },
        {
          input: {
            ty: ChangeType.Add,
            cat: ChangeCategory.Note,
            feature: {
              id: 'note-1',
              position: { x: 7, y: -8, evil: 1 },
              colour: 5,
              text: 'Trap!',
              visibleToPlayers: false,
              evil: 1,
            },
            evil: 1,
          },
          expected: createNoteAdd({
            id: 'note-1',
            position: { x: 7, y: -8 },
            colour: 5,
            text: 'Trap!',
            visibleToPlayers: false,
          }),
        },
        {
          input: {
            ty: ChangeType.Remove,
            cat: ChangeCategory.Note,
            position: { x: 7, y: -8, evil: 1 },
            evil: 1,
          },
          expected: createNoteRemove({ x: 7, y: -8 }),
        },
        {
          input: {
            ty: ChangeType.Add,
            cat: ChangeCategory.Image,
            feature: {
              id: 'img-1',
              image: { name: 'bg.png', path: 'images/u/bg', evil: 1 },
              rotation: '90',
              start: { anchorType: 'vertex', position: { x: 1, y: 2, vertex: 0, evil: 1 }, evil: 1 },
              end: { anchorType: 'pixel', x: 10.5, y: -20.25, evil: 1 },
              evil: 1,
            },
            evil: 1,
          },
          expected: createImageAdd({
            id: 'img-1',
            image: { name: 'bg.png', path: 'images/u/bg' },
            rotation: '90',
            start: { anchorType: 'vertex', position: { x: 1, y: 2, vertex: 0 } },
            end: { anchorType: 'pixel', x: 10.5, y: -20.25 },
          }),
        },
        {
          input: {
            ty: ChangeType.Add,
            cat: ChangeCategory.Image,
            feature: {
              id: 'img-2',
              image: { name: 'overlay.png', path: 'images/u/ov' },
              rotation: '270',
              start: { anchorType: 'none', evil: 1 },
              end: { anchorType: 'none' },
            },
          },
          expected: createImageAdd({
            id: 'img-2',
            image: { name: 'overlay.png', path: 'images/u/ov' },
            rotation: '270',
            start: { anchorType: 'none' },
            end: { anchorType: 'none' },
          }),
        },
        {
          input: {
            ...createImageRemove('img-1'),
            evil: 1,
          },
          expected: createImageRemove('img-1'),
        },
        {
          input: { ...defaultChange, evil: 1 },
          expected: defaultChange,
        },
      ];

      for (const { input, expected } of validCases) {
        const res = validateChange(ty, input);
        expect(res.ok).toBe(true);
        if (res.ok) {
          expect(res.value).toEqual(expected);
          expect('evil' in res.value).toBe(false);
        }
      }
    });

    test('normalizes -0 coordinates and channels to +0', () => {
      const wallRes = validateChange(ty, createWallRemove({ x: -0, y: -0, edge: -0 }));
      expect(wallRes.ok).toBe(true);
      if (wallRes.ok && wallRes.value.cat === ChangeCategory.Wall && wallRes.value.ty === ChangeType.Remove) {
        expect(Object.is(wallRes.value.position.x, 0)).toBe(true);
        expect(Object.is(wallRes.value.position.y, 0)).toBe(true);
        expect(Object.is(wallRes.value.position.edge, 0)).toBe(true);
      }

      const imgRes = validateChange(
        ty,
        createImageAdd({
          id: 'img-neg0',
          image: { name: 'a', path: 'b' },
          rotation: '0',
          start: { anchorType: 'vertex', position: { x: -0, y: -0, vertex: -0 } },
          end: { anchorType: 'pixel', x: -0, y: -0 },
        }),
      );
      expect(imgRes.ok).toBe(true);
      if (imgRes.ok && imgRes.value.cat === ChangeCategory.Image && imgRes.value.ty === ChangeType.Add) {
        if (imgRes.value.feature.start.anchorType === 'vertex') {
          expect(Object.is(imgRes.value.feature.start.position.vertex, 0)).toBe(true);
        }
        if (imgRes.value.feature.end.anchorType === 'pixel') {
          expect(Object.is(imgRes.value.feature.end.x, 0)).toBe(true);
          expect(Object.is(imgRes.value.feature.end.y, 0)).toBe(true);
        }
      }
    });

    test('rejects non-objects, arrays, and unknown cat/ty combinations', () => {
      const invalidTopLevel: unknown[] = [
        null,
        undefined,
        42,
        'wall',
        [],
        [createAreaRemove({ x: 0, y: 0 })],
        { ty: ChangeType.Add, cat: 99 },
        { ty: 99, cat: ChangeCategory.Area },
        { ty: ChangeType.Move, cat: ChangeCategory.Wall, position: { x: 0, y: 0, edge: 0 } },
        { ty: ChangeType.Remove, cat: ChangeCategory.Undefined },
      ];

      for (const raw of invalidTopLevel) {
        expect(validateChange(ty, raw).ok).toBe(false);
      }
    });

    test('rejects invalid coordinates, colours, and stripes', () => {
      expect(validateChange(ty, createAreaRemove({ x: 1.5, y: 0 })).ok).toBe(false);
      expect(validateChange(ty, createAreaRemove({ x: MAX_COORD_ABS + 1, y: 0 })).ok).toBe(false);
      expect(validateChange(ty, createAreaRemove({ x: 2_000_000, y: 0 })).ok).toBe(false);
      expect(validateChange(ty, createAreaRemove({ x: 0, y: NaN })).ok).toBe(false);
      expect(validateChange(ty, createWallAdd({ position: { x: 0, y: 0, edge: 0 }, colour: -1 })).ok).toBe(false);
      expect(validateChange(ty, createWallAdd({ position: { x: 0, y: 0, edge: 0 }, colour: MAX_COLOUR + 1 })).ok).toBe(false);
      expect(validateChange(ty, createAreaAdd({ position: { x: 0, y: 0 }, colour: 0, stripe: -1 })).ok).toBe(false);
      expect(validateChange(ty, createAreaAdd({ position: { x: 0, y: 0 }, colour: 0, stripe: MAX_COLOUR + 1 })).ok).toBe(false);
    });

    test('rejects invalid token fields', () => {
      const badTokens: unknown[] = [
        { ...makeValidToken(), id: '' },
        { ...makeValidToken(), id: 'a'.repeat(MAX_ID_LENGTH + 1) },
        { ...makeValidToken(), text: 'ABCD' },
        { ...makeValidToken(), note: 'n'.repeat(MAX_NOTE_LENGTH + 1) },
        { ...makeValidToken(), noteVisibleToPlayers: 'yes' },
        { ...makeValidToken(), outline: 'no' },
        { ...makeValidToken(), characterId: 'c'.repeat(MAX_ID_LENGTH + 1) },
        { ...makeValidToken(), size: '5' },
        { ...makeValidToken(), players: 'user-1' },
        { ...makeValidToken(), players: [''] },
        { ...makeValidToken(), players: Array.from({ length: MAX_PLAYERS + 1 }, (_, i) => `u-${i}`) },
        { ...makeValidToken(), sprites: 'bad' },
        {
          ...makeValidToken(),
          sprites: Array.from({ length: MAX_SPRITES + 1 }, () => ({ source: 's', geometry: '1x1' })),
        },
        { ...makeValidToken(), sprites: [{ source: 123, geometry: '1x1' }] },
      ];

      for (const bad of badTokens) {
        expect(validateChange(ty, { ty: ChangeType.Add, cat: ChangeCategory.Token, feature: bad }).ok).toBe(false);
      }

      expect(validateChange(ty, createTokenMove({ x: 0, y: 0 }, { x: 1, y: 1 }, '')).ok).toBe(false);
      expect(validateChange(ty, createTokenRemove({ x: 0, y: 0 }, '')).ok).toBe(false);
    });

    test('rejects invalid notes and images', () => {
      expect(
        validateChange(ty, {
          ty: ChangeType.Add,
          cat: ChangeCategory.Note,
          feature: {
            id: '',
            position: { x: 0, y: 0 },
            colour: 0,
            text: 'hi',
            visibleToPlayers: true,
          },
        }).ok,
      ).toBe(false);

      expect(
        validateChange(ty, {
          ty: ChangeType.Add,
          cat: ChangeCategory.Note,
          feature: {
            id: 'n1',
            position: { x: 0, y: 0 },
            colour: 0,
            text: 'hi',
            visibleToPlayers: 'yes',
          },
        }).ok,
      ).toBe(false);

      expect(
        validateChange(ty, {
          ty: ChangeType.Add,
          cat: ChangeCategory.Image,
          feature: {
            id: 'img-1',
            image: { name: 'a', path: 'b' },
            rotation: '45',
            start: { anchorType: 'none' },
            end: { anchorType: 'none' },
          },
        }).ok,
      ).toBe(false);

      expect(
        validateChange(ty, {
          ty: ChangeType.Add,
          cat: ChangeCategory.Image,
          feature: {
            id: 'img-1',
            image: { name: 'a', path: 'b' },
            rotation: '0',
            start: { anchorType: 'pixel', x: NaN, y: 0 },
            end: { anchorType: 'none' },
          },
        }).ok,
      ).toBe(false);

      expect(validateChange(ty, createImageRemove('')).ok).toBe(false);
    });
  },
);

describe('geometry-specific bounds', () => {
  test('hex accepts edge 0..2 and rejects edge 3; square accepts edge 0..1 and rejects edge 2', () => {
    expect(validateChange(MapType.Hex, createWallAdd({ position: { x: 0, y: 0, edge: 2 }, colour: 0 })).ok).toBe(true);
    expect(validateChange(MapType.Hex, createWallAdd({ position: { x: 0, y: 0, edge: 3 }, colour: 0 })).ok).toBe(false);
    expect(validateChange(MapType.Hex, createWallRemove({ x: 0, y: 0, edge: -1 })).ok).toBe(false);

    expect(validateChange(MapType.Square, createWallAdd({ position: { x: 0, y: 0, edge: 1 }, colour: 0 })).ok).toBe(true);
    expect(validateChange(MapType.Square, createWallAdd({ position: { x: 0, y: 0, edge: 2 }, colour: 0 })).ok).toBe(false);
    expect(validateChange(MapType.Square, createWallRemove({ x: 0, y: 0, edge: -1 })).ok).toBe(false);
  });

  test('hex accepts 2 (left) token size; square rejects it', () => {
    const hexTok = createTokenAdd(makeValidToken({ size: '2 (left)' }));
    expect(validateChange(MapType.Hex, hexTok).ok).toBe(true);
    expect(validateChange(MapType.Square, hexTok).ok).toBe(false);
  });

  test('hex accepts vertex 0..1 and rejects vertex 2; square accepts vertex 0 and rejects vertex 1', () => {
    const imgWithVertex = (vertex: number) =>
      createImageAdd({
        id: 'img-v',
        image: { name: 'a', path: 'b' },
        rotation: '0',
        start: { anchorType: 'vertex', position: { x: 0, y: 0, vertex } },
        end: { anchorType: 'none' },
      });

    expect(validateChange(MapType.Hex, imgWithVertex(1)).ok).toBe(true);
    expect(validateChange(MapType.Hex, imgWithVertex(2)).ok).toBe(false);
    expect(validateChange(MapType.Square, imgWithVertex(0)).ok).toBe(true);
    expect(validateChange(MapType.Square, imgWithVertex(1)).ok).toBe(false);
  });
});
