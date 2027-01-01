import { describe, test, expect } from 'vitest';
import { v7 as uuidv7 } from 'uuid';
import {
  CHANGES_3D_VERSION,
  ChangeCategory,
  ChangeType,
  MAP_EXPORT_FORMAT,
  MAP_EXPORT_VERSION,
  MapType,
  basicUser,
  createFace3DAdd,
  createToken3DAdd,
  type Change,
  type Change3D,
  type Changes3D,
  type IMap,
  type IMapExportFile,
} from '@wallandshadow/shared';
import { eq } from 'drizzle-orm';
import { createApp } from '../app.js';
import { db, pool } from '../db/connection.js';
import { mapChanges, maps } from '../db/schema.js';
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

  test('returns 429 when consolidation advisory lock is held by another session', async () => {
    const owner = await registerUser(app);
    const adventureId = await createAdventure(owner.token);
    const mapId = await createMap(owner.token, adventureId, { name: 'Locked Map' });
    await postMapChanges(app, owner.token, adventureId, mapId, [createAddWall1()]);

    const lockClient = await pool.connect();
    let lockHeld = false;
    let destroyClient = false;
    let unlockError: unknown;
    try {
      await lockClient.query('SELECT pg_advisory_lock(hashtext($1))', [mapId]);
      lockHeld = true;
      const contendedRes = await apiGet(
        app,
        `/api/adventures/${adventureId}/maps/${mapId}/export`,
        owner.token,
      );
      expect(contendedRes.status).toBe(429);
    } finally {
      if (lockHeld) {
        try {
          await lockClient.query('SELECT pg_advisory_unlock(hashtext($1))', [mapId]);
        } catch (err) {
          destroyClient = true;
          unlockError = err;
        }
      }
      lockClient.release(destroyClient);
    }
    if (unlockError !== undefined) {
      throw unlockError;
    }

    const res = await apiGet(
      app,
      `/api/adventures/${adventureId}/maps/${mapId}/export`,
      owner.token,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as IMapExportFile;
    const chs = body.chs as Change[];
    expect(chs.some(ch => ch.cat === ChangeCategory.Wall && ch.ty === ChangeType.Add)).toBe(true);
  });
});

function makeEmptyExport(overrides: Partial<IMapExportFile> = {}): IMapExportFile {
  return {
    format: MAP_EXPORT_FORMAT,
    version: MAP_EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
    map: {
      name: 'Imported Map',
      description: 'Imported description',
      ty: MapType.Square,
      ffa: false,
      enableGroupVision: false,
    },
    chs: [],
    ...overrides,
  };
}

describe('POST /api/adventures/:id/maps/import', () => {
  test('round trip 2D strips character tokens, images, players, and sprites with skipped 0', async () => {
    const owner = await registerUser(app);
    const sourceAdvId = await createAdventure(owner.token, 'Source Adv');
    const targetAdvId = await createAdventure(owner.token, 'Target Adv');
    const sourceMapId = await createMap(owner.token, sourceAdvId, {
      name: 'Dungeon Level 1',
      description: 'Stone halls',
      ty: MapType.Square,
      ffa: true,
      enableGroupVision: true,
    });

    const patchRes = await apiPatch(app, `/api/adventures/${sourceAdvId}/maps/${sourceMapId}`, {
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

    const playerToken = createAddToken1(owner.uid);
    playerToken.feature.sprites = [{ source: `images/${owner.uid}/sheet.png`, geometry: '4x4' }];

    const spritelessToken: Change = {
      ty: ChangeType.Add,
      cat: ChangeCategory.Token,
      feature: {
        position: { x: 4, y: 1 },
        colour: 3,
        id: 'token-plain',
        players: [],
        size: '1',
        text: 'Box',
        note: '',
        noteVisibleToPlayers: false,
        characterId: '',
        sprites: [],
        outline: false,
      },
    };

    await postMapChanges(app, owner.token, sourceAdvId, sourceMapId, [
      createAddWall1(),
      playerToken,
      spritelessToken,
      charToken,
      createAddImage(`images/${owner.uid}/placed.png`),
    ]);

    const exportRes = await apiGet(app, `/api/adventures/${sourceAdvId}/maps/${sourceMapId}/export`, owner.token);
    expect(exportRes.status).toBe(200);
    const exported = (await exportRes.json()) as IMapExportFile;
    expect(exported.chs).toHaveLength(3);

    const importRes = await apiPost(app, `/api/adventures/${targetAdvId}/maps/import`, {
      file: exported,
    }, owner.token);
    expect(importRes.status).toBe(201);
    const imported = (await importRes.json()) as { id: string; skipped: number };
    expect(imported.skipped).toBe(0);
    expect(typeof imported.id).toBe('string');

    const mapRes = await apiGet(app, `/api/adventures/${targetAdvId}/maps/${imported.id}`, owner.token);
    expect(mapRes.status).toBe(200);
    const mapData = (await mapRes.json()) as IMap & { id: string; adventureId: string };
    expect(mapData).toMatchObject({
      id: imported.id,
      adventureId: targetAdvId,
      name: 'Dungeon Level 1',
      description: 'Stone halls',
      ty: MapType.Square,
      ffa: true,
      enableGroupVision: true,
      imagePath: '',
    });

    const base = await getBaseChange(imported.id);
    expect(base).toBeDefined();
    expect(base?.incremental).toBe(false);
    expect(base?.resync).toBe(false);
    expect(base?.user).toBe(owner.uid);

    const chs = base?.chs ?? [];
    expect(chs.some(ch => ch.cat === ChangeCategory.Image)).toBe(false);
    expect(chs.some(ch => ch.cat === ChangeCategory.Wall && ch.ty === ChangeType.Add)).toBe(true);

    const tokens = chs.filter(ch => ch.cat === ChangeCategory.Token && ch.ty === ChangeType.Add);
    expect(tokens).toHaveLength(2);
    expect(tokens.some(t => t.feature.id === 'char-tok-1')).toBe(false);
    const importedPlayerToken = tokens.find(t => t.feature.id === 'token1');
    expect(importedPlayerToken?.feature.players).toEqual([]);
    expect(importedPlayerToken?.feature.sprites).toEqual([]);
    expect(tokens.some(t => t.feature.id === 'token-plain')).toBe(true);
  });

  test('round trip 3D preserves options3d.defaultFloor false and strips character token', async () => {
    const owner = await registerUser(app);
    const sourceAdvId = await createAdventure(owner.token, 'Source 3D Adv');
    const targetAdvId = await createAdventure(owner.token, 'Target 3D Adv');
    const sourceMapId = await createMap(owner.token, sourceAdvId, {
      name: 'Sky Keep',
      description: 'Floating citadel',
      ty: MapType.Square3D,
      options3d: { defaultFloor: false },
    });

    const batch: Change3D[] = [
      createFace3DAdd({ position: { x: 0, y: 0, z: 0, face: 'floor' }, colour: 1, kind: 'solid' }),
      createFace3DAdd({ position: { x: 0, y: 0, z: 0, face: 'f0' }, colour: 2, kind: 'solid' }),
      createFace3DAdd({ position: { x: 1, y: 0, z: 0, face: 'floor' }, colour: 1, kind: 'solid' }),
      createToken3DAdd({
        id: 'tok-3d-npc',
        anchor: { kind: 'cell', x: 0, y: 0, z: 0 },
        size: 1,
        colour: 3,
        text: 'Sentinel',
        note: '',
        noteVisibleToPlayers: true,
        characterId: '',
        players: [owner.uid],
        sprites: [{ source: `images/${owner.uid}/sheet.png`, geometry: '4x4' }],
        modelId: 'sentinel',
        flags: ['flying'],
      }),
      createToken3DAdd({
        id: 'tok-3d-pc',
        anchor: { kind: 'cell', x: 1, y: 0, z: 0 },
        size: 1,
        colour: 4,
        text: 'Hero',
        note: '',
        noteVisibleToPlayers: true,
        characterId: 'char-3d-1',
        players: [owner.uid],
        sprites: [],
        modelId: 'hero',
        flags: [],
      }),
    ];

    const changeRes = await apiPost(app, `/api/adventures/${sourceAdvId}/maps/${sourceMapId}/changes`, {
      chs: batch,
    }, owner.token);
    expect(changeRes.status).toBe(201);

    const exportRes = await apiGet(app, `/api/adventures/${sourceAdvId}/maps/${sourceMapId}/export`, owner.token);
    expect(exportRes.status).toBe(200);
    const exported = (await exportRes.json()) as IMapExportFile;
    expect(exported.chs).toHaveLength(4);

    const importRes = await apiPost(app, `/api/adventures/${targetAdvId}/maps/import`, {
      file: exported,
    }, owner.token);
    expect(importRes.status).toBe(201);
    const imported = (await importRes.json()) as { id: string; skipped: number };
    expect(imported.skipped).toBe(0);

    const mapRes = await apiGet(app, `/api/adventures/${targetAdvId}/maps/${imported.id}`, owner.token);
    expect(mapRes.status).toBe(200);
    const mapData = (await mapRes.json()) as IMap & { id: string };
    expect(mapData.ty).toBe(MapType.Square3D);
    expect(mapData.imagePath).toBe('');
    expect(mapData.options3d).toEqual({ defaultFloor: false });

    const [baseRow] = await db.select({ changes: mapChanges.changes })
      .from(mapChanges)
      .where(eq(mapChanges.mapId, imported.id))
      .limit(1);
    expect(baseRow).toBeDefined();
    const base = baseRow.changes as Changes3D;
    expect(base.v).toBe(CHANGES_3D_VERSION);
    expect(base.incremental).toBe(false);
    expect(base.resync).toBe(false);
    expect(base.user).toBe(owner.uid);
    expect(base.chs.filter(ch => ch.kind === 'faceAdd')).toHaveLength(3);
    const tokens = base.chs.filter(ch => ch.kind === 'tokenAdd');
    expect(tokens).toHaveLength(1);
    expect(tokens[0].feature.id).toBe('tok-3d-npc');
    expect(tokens[0].feature.players).toEqual([]);
    expect(tokens[0].feature.sprites).toEqual([]);
    expect(tokens[0].feature.modelId).toBe('sentinel');
    expect(tokens[0].feature.flags).toEqual(['flying']);
  });

  test('cross-user import makes importing user the owner of the new map', async () => {
    const userA = await registerUser(app);
    const userB = await registerUser(app);
    const advA = await createAdventure(userA.token, 'Adv A');
    const advB = await createAdventure(userB.token, 'Adv B');
    const mapA = await createMap(userA.token, advA, { name: 'Shared Blueprint' });
    await postMapChanges(app, userA.token, advA, mapA, [createAddWall1()]);

    const exportRes = await apiGet(app, `/api/adventures/${advA}/maps/${mapA}/export`, userA.token);
    expect(exportRes.status).toBe(200);
    const exported = (await exportRes.json()) as IMapExportFile;

    const importRes = await apiPost(app, `/api/adventures/${advB}/maps/import`, {
      file: exported,
    }, userB.token);
    expect(importRes.status).toBe(201);
    const { id: newMapId, skipped } = (await importRes.json()) as { id: string; skipped: number };
    expect(skipped).toBe(0);

    const bGet = await apiGet(app, `/api/adventures/${advB}/maps/${newMapId}`, userB.token);
    expect(bGet.status).toBe(200);
    const aGet = await apiGet(app, `/api/adventures/${advB}/maps/${newMapId}`, userA.token);
    expect(aGet.status).toBe(404);

    const base = await getBaseChange(newMapId);
    expect(base?.user).toBe(userB.uid);

    const bExport = await apiGet(app, `/api/adventures/${advB}/maps/${newMapId}/export`, userB.token);
    expect(bExport.status).toBe(200);
  });

  test('name override applied and out-of-bounds overrides rejected with 400', async () => {
    const owner = await registerUser(app);
    const advId = await createAdventure(owner.token);
    const file = makeEmptyExport();

    const okRes = await apiPost(app, `/api/adventures/${advId}/maps/import`, {
      file,
      name: 'Renamed Map',
      description: 'Updated description',
    }, owner.token);
    expect(okRes.status).toBe(201);
    const { id } = (await okRes.json()) as { id: string; skipped: number };

    const mapRes = await apiGet(app, `/api/adventures/${advId}/maps/${id}`, owner.token);
    expect(mapRes.status).toBe(200);
    const mapData = (await mapRes.json()) as { name: string; description: string };
    expect(mapData.name).toBe('Renamed Map');
    expect(mapData.description).toBe('Updated description');

    const badNameRes = await apiPost(app, `/api/adventures/${advId}/maps/import`, {
      file,
      name: 'x'.repeat(31),
    }, owner.token);
    expect(badNameRes.status).toBe(400);

    const emptyNameRes = await apiPost(app, `/api/adventures/${advId}/maps/import`, {
      file,
      name: '',
    }, owner.token);
    expect(emptyNameRes.status).toBe(400);

    const nonStringNameRes = await apiPost(app, `/api/adventures/${advId}/maps/import`, {
      file,
      name: 123,
    }, owner.token);
    expect(nonStringNameRes.status).toBe(400);

    const badDescRes = await apiPost(app, `/api/adventures/${advId}/maps/import`, {
      file,
      description: 'd'.repeat(301),
    }, owner.token);
    expect(badDescRes.status).toBe(400);

    const mapRows = await db.select({ id: maps.id }).from(maps).where(eq(maps.adventureId, advId));
    expect(mapRows).toHaveLength(1);
  });

  test('whole-file rejection returns 400 and creates no map', async () => {
    const owner = await registerUser(app);
    const advId = await createAdventure(owner.token);

    const badFile = {
      ...makeEmptyExport(),
      version: 99,
    };

    const res = await apiPost(app, `/api/adventures/${advId}/maps/import`, {
      file: badFile,
    }, owner.token);
    expect(res.status).toBe(400);

    const mapRows = await db.select({ id: maps.id }).from(maps).where(eq(maps.adventureId, advId));
    expect(mapRows).toHaveLength(0);
  });

  test('over object cap returns 400', async () => {
    const owner = await registerUser(app);
    const advId = await createAdventure(owner.token);

    const tooManyWalls = Array.from({ length: basicUser.objects + 1 }, (_, i) => ({
      ty: ChangeType.Add,
      cat: ChangeCategory.Wall,
      feature: { position: { x: i, y: 0, edge: 0 }, colour: 0 },
    }));

    const res = await apiPost(app, `/api/adventures/${advId}/maps/import`, {
      file: { ...makeEmptyExport(), chs: tooManyWalls },
    }, owner.token);
    expect(res.status).toBe(400);

    const mapRows = await db.select({ id: maps.id }).from(maps).where(eq(maps.adventureId, advId));
    expect(mapRows).toHaveLength(0);
  });

  test('skipped items reported', async () => {
    const owner = await registerUser(app);
    const advId = await createAdventure(owner.token);

    const file = {
      ...makeEmptyExport(),
      chs: [createAddWall1(), { cat: 99 }],
    };

    const res = await apiPost(app, `/api/adventures/${advId}/maps/import`, { file }, owner.token);
    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string; skipped: number };
    expect(body.skipped).toBe(1);

    const base = await getBaseChange(body.id);
    expect(base?.chs).toHaveLength(1);
    expect(base?.chs[0].cat).toBe(ChangeCategory.Wall);
  });

  test('map cap returns permission-denied (403) and creates nothing', async () => {
    const owner = await registerUser(app);
    const advId = await createAdventure(owner.token);

    for (let i = 0; i < basicUser.maps; i++) {
      await createMap(owner.token, advId, { name: `Map ${i}` });
    }

    const res = await apiPost(app, `/api/adventures/${advId}/maps/import`, {
      file: makeEmptyExport({ chs: [createAddWall1()] }),
    }, owner.token);
    expect(res.status).toBe(403);

    const mapRows = await db.select({ id: maps.id }).from(maps).where(eq(maps.adventureId, advId));
    expect(mapRows).toHaveLength(basicUser.maps);

    const allChanges = await db.select({ mapId: mapChanges.mapId })
      .from(mapChanges)
      .innerJoin(maps, eq(mapChanges.mapId, maps.id))
      .where(eq(maps.adventureId, advId));
    expect(allChanges).toHaveLength(0);
  });

  test('non-owner member gets 404 and creates no map', async () => {
    const owner = await registerUser(app);
    const advId = await createAdventure(owner.token);

    const inviteRes = await apiPost(app, `/api/adventures/${advId}/invites`, {}, owner.token);
    expect(inviteRes.status).toBe(200);
    const { inviteId } = (await inviteRes.json()) as { inviteId: string };

    const member = await registerUser(app);
    const joinRes = await apiPost(app, `/api/invites/${inviteId}/join`, {}, member.token);
    expect(joinRes.status).toBe(200);

    const res = await apiPost(app, `/api/adventures/${advId}/maps/import`, {
      file: makeEmptyExport(),
    }, member.token);
    expect(res.status).toBe(404);

    const mapRows = await db.select({ id: maps.id }).from(maps).where(eq(maps.adventureId, advId));
    expect(mapRows).toHaveLength(0);
  });

  test('unauthenticated request gets 401', async () => {
    const owner = await registerUser(app);
    const advId = await createAdventure(owner.token);

    const res = await app.request(`/api/adventures/${advId}/maps/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ file: makeEmptyExport() }),
    });
    expect(res.status).toBe(401);
  });

  test('oversized body over 16 MB returns 413', async () => {
    const owner = await registerUser(app);
    const advId = await createAdventure(owner.token);

    const oversizedPayload = 'a'.repeat(16 * 1024 * 1024 + 1);
    const res = await app.request(`/api/adventures/${advId}/maps/import`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${owner.token}`,
      },
      body: oversizedPayload,
    });
    expect(res.status).toBe(413);
  });
});
