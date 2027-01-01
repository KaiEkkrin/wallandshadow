import { describe, test, expect } from 'vitest';
import { v7 as uuidv7 } from 'uuid';
import {
  ChangeCategory,
  ChangeType,
  MAP_EXPORT_FORMAT,
  MAP_EXPORT_VERSION,
  MapType,
  createFace3DAdd,
  createToken3DAdd,
  type Change,
  type Change3D,
  type IMapExportFile,
} from '@wallandshadow/shared';
import { createApp } from '../app.js';
import {
  apiGet,
  apiPatch,
  apiPost,
  createAddImage,
  createAddToken1,
  createAddWall1,
  getBaseChange,
  postMapChanges,
  registerUser,
} from './helpers.js';

const app = createApp();

async function createAdventure(token: string, name = 'Transfer Adventure'): Promise<string> {
  const res = await apiPost(app, '/api/adventures', { name, description: '' }, token);
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

async function createMap(
  token: string,
  adventureId: string,
  opts: {
    name?: string;
    description?: string;
    ty?: MapType;
    ffa?: boolean;
    enableGroupVision?: boolean;
    options3d?: unknown;
  } = {},
): Promise<string> {
  const res = await apiPost(app, `/api/adventures/${adventureId}/maps`, {
    name: opts.name ?? 'Test Map',
    description: opts.description ?? '',
    ty: opts.ty ?? MapType.Square,
    ffa: opts.ffa ?? false,
    enableGroupVision: opts.enableGroupVision ?? false,
    ...(opts.options3d !== undefined ? { options3d: opts.options3d } : {}),
  }, token);
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

describe('GET /api/adventures/:id/maps/:mapId/export', () => {
  test('owner exports a 2D map with stripped images, players, sprites, and character tokens', async () => {
    const owner = await registerUser(app);
    const adventureId = await createAdventure(owner.token);
    const mapId = await createMap(owner.token, adventureId, {
      name: 'Tavern: Floor 1!',
      description: 'Cozy tavern',
      ty: MapType.Square,
      ffa: true,
      enableGroupVision: false,
    });

    // Give the map an imagePath to ensure it is never leaked in the export
    const patchRes = await apiPatch(app, `/api/adventures/${adventureId}/maps/${mapId}`, {
      imagePath: `images/${owner.uid}/bg.png`,
    }, owner.token);
    expect(patchRes.status).toBe(204);

    const charToken: Change = {
      ty: ChangeType.Add,
      cat: ChangeCategory.Token,
      feature: {
        position: { x: 2, y: 2 },
        colour: 2,
        id: 'char-tok-1',
        players: [owner.uid],
        size: '1',
        text: 'PC',
        note: '',
        noteVisibleToPlayers: false,
        characterId: 'char-1',
        sprites: [],
        outline: true,
      },
    };

    const tokenWithSprite = createAddToken1(owner.uid);
    tokenWithSprite.feature.sprites = [{ source: `images/${owner.uid}/sheet.png`, geometry: '4x4' }];

    await postMapChanges(app, owner.token, adventureId, mapId, [
      createAddWall1(),
      tokenWithSprite,
      charToken,
      createAddImage(`images/${owner.uid}/placed.png`),
    ]);

    const res = await apiGet(app, `/api/adventures/${adventureId}/maps/${mapId}/export`, owner.token);
    expect(res.status).toBe(200);

    const disposition = res.headers.get('Content-Disposition');
    expect(disposition).toBe('attachment; filename="Tavern Floor 1.was-map.json"');

    const body = (await res.json()) as IMapExportFile;
    expect(body.format).toBe(MAP_EXPORT_FORMAT);
    expect(body.version).toBe(MAP_EXPORT_VERSION);
    expect(Number.isNaN(Date.parse(body.exportedAt))).toBe(false);

    expect(body.map).toEqual({
      name: 'Tavern: Floor 1!',
      description: 'Cozy tavern',
      ty: MapType.Square,
      ffa: true,
      enableGroupVision: false,
    });
    expect('imagePath' in body.map).toBe(false);
    expect('options3d' in body.map).toBe(false);

    const chs = body.chs as Change[];
    expect(chs.some(ch => ch.cat === ChangeCategory.Image)).toBe(false);
    expect(chs.some(ch => ch.cat === ChangeCategory.Wall && ch.ty === ChangeType.Add)).toBe(true);

    const tokens = chs.filter(ch => ch.cat === ChangeCategory.Token && ch.ty === ChangeType.Add);
    expect(tokens).toHaveLength(1);
    expect(tokens[0].feature.id).toBe('token1');
    expect(tokens[0].feature.players).toEqual([]);
    expect(tokens[0].feature.sprites).toEqual([]);
  });

  test('owner exports an empty 2D map', async () => {
    const owner = await registerUser(app);
    const adventureId = await createAdventure(owner.token);
    const mapId = await createMap(owner.token, adventureId, { name: 'Empty' });

    const res = await apiGet(app, `/api/adventures/${adventureId}/maps/${mapId}/export`, owner.token);
    expect(res.status).toBe(200);
    const body = (await res.json()) as IMapExportFile;
    expect(body.format).toBe(MAP_EXPORT_FORMAT);
    expect(body.version).toBe(MAP_EXPORT_VERSION);
    expect(body.chs).toEqual([]);
  });

  test('owner exports a 3D map with options3d, faces, and stripped tokens', async () => {
    const owner = await registerUser(app);
    const adventureId = await createAdventure(owner.token);
    const mapId = await createMap(owner.token, adventureId, {
      name: 'Sky Citadel',
      description: '3D floating keep',
      ty: MapType.Square3D,
      options3d: { defaultFloor: false },
    });

    const batch: Change3D[] = [
      createFace3DAdd({ position: { x: 0, y: 0, z: 0, face: 'floor' }, colour: 1, kind: 'solid' }),
      createFace3DAdd({ position: { x: 0, y: 0, z: 0, face: 'f0' }, colour: 2, kind: 'solid' }),
      createToken3DAdd({
        id: 'tok-3d-1',
        anchor: { kind: 'cell', x: 0, y: 0, z: 0 },
        size: 1,
        colour: 3,
        text: 'Guard',
        note: '',
        noteVisibleToPlayers: true,
        characterId: '',
        players: [owner.uid],
        sprites: [{ source: `images/${owner.uid}/sheet.png`, geometry: '4x4' }],
        modelId: 'sentinel',
        flags: ['flying'],
      }),
    ];

    const changeRes = await apiPost(app, `/api/adventures/${adventureId}/maps/${mapId}/changes`, {
      chs: batch,
    }, owner.token);
    expect(changeRes.status).toBe(201);

    const res = await apiGet(app, `/api/adventures/${adventureId}/maps/${mapId}/export`, owner.token);
    expect(res.status).toBe(200);

    const disposition = res.headers.get('Content-Disposition');
    expect(disposition).toBe('attachment; filename="Sky Citadel.was-map.json"');

    const body = (await res.json()) as IMapExportFile;
    expect(body.format).toBe(MAP_EXPORT_FORMAT);
    expect(body.version).toBe(MAP_EXPORT_VERSION);
    expect(body.map).toEqual({
      name: 'Sky Citadel',
      description: '3D floating keep',
      ty: MapType.Square3D,
      ffa: false,
      enableGroupVision: false,
      options3d: { defaultFloor: false },
    });

    const chs = body.chs as Change3D[];
    const faces = chs.filter(ch => ch.kind === 'faceAdd');
    const tokens = chs.filter(ch => ch.kind === 'tokenAdd');
    expect(faces).toHaveLength(2);
    expect(tokens).toHaveLength(1);
    expect(tokens[0].feature.players).toEqual([]);
    expect(tokens[0].feature.sprites).toEqual([]);
    expect(tokens[0].feature.modelId).toBe('sentinel');
    expect(tokens[0].feature.flags).toEqual(['flying']);
  });

  test('non-owner member gets 404 and does not consolidate source map', async () => {
    const owner = await registerUser(app);
    const adventureId = await createAdventure(owner.token);
    const mapId = await createMap(owner.token, adventureId, { name: 'Secret Map' });
    await postMapChanges(app, owner.token, adventureId, mapId, [createAddToken1(owner.uid)]);

    const inviteRes = await apiPost(app, `/api/adventures/${adventureId}/invites`, {}, owner.token);
    expect(inviteRes.status).toBe(200);
    const { inviteId } = (await inviteRes.json()) as { inviteId: string };

    const member = await registerUser(app);
    const joinRes = await apiPost(app, `/api/invites/${inviteId}/join`, {}, member.token);
    expect(joinRes.status).toBe(200);

    const baseBefore = await getBaseChange(mapId);

    const res = await apiGet(app, `/api/adventures/${adventureId}/maps/${mapId}/export`, member.token);
    expect(res.status).toBe(404);

    const baseAfter = await getBaseChange(mapId);
    expect(baseAfter).toEqual(baseBefore);
  });

  test('unknown map gets 404', async () => {
    const owner = await registerUser(app);
    const adventureId = await createAdventure(owner.token);

    const missingRes = await apiGet(
      app,
      `/api/adventures/${adventureId}/maps/${uuidv7()}/export`,
      owner.token,
    );
    expect(missingRes.status).toBe(404);

    const badUuidRes = await apiGet(
      app,
      `/api/adventures/${adventureId}/maps/not-a-uuid/export`,
      owner.token,
    );
    expect(badUuidRes.status).toBe(404);
  });

  test('unauthenticated request gets 401', async () => {
    const owner = await registerUser(app);
    const adventureId = await createAdventure(owner.token);
    const mapId = await createMap(owner.token, adventureId);

    const res = await app.request(`/api/adventures/${adventureId}/maps/${mapId}/export`, {
      method: 'GET',
    });
    expect(res.status).toBe(401);
  });
});
