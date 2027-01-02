import { describe, test, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'http';
import { WebSocketServer } from 'ws';
import { v7 as uuidv7 } from 'uuid';
import {
  CHANGES_3D_VERSION,
  DEFAULT_LIGHT_RADIUS_3D,
  MAP_EXPORT_FORMAT,
  MAP_EXPORT_VERSION,
  MAX_CHANGES_3D_BATCH,
  MapType,
  createFace3DAdd,
  createFace3DRemove,
  createLight3DAdd,
  createLight3DRemove,
  createToken3DAdd,
  createToken3DMove,
  type Change3D,
  type Changes,
  type Changes3D,
  type ILight3D,
  type IMapOptions3D,
  type IToken3D,
  type MapType3D,
} from '@wallandshadow/shared';
import { createApp } from '../app.js';
import { db } from '../db/connection.js';
import { mapChanges } from '../db/schema.js';
import { and, eq } from 'drizzle-orm';
import { RoomManager, type Rooms } from '../ws/rooms.js';
import { createUpgradeHandler } from '../ws/handler.js';
import { startNotifyListener } from '../ws/notify.js';
import {
  TINY_PNG,
  apiDelete,
  apiGet,
  apiPatch,
  apiPost,
  apiUploadImage,
  countMapChanges,
  createAddToken1,
  createAddWall1,
  getBaseChange,
  postMapChanges,
  registerHigherUser,
  registerUser,
} from './helpers.js';
import {
  connectWs,
  createAdventure,
  joinAdventure,
  send,
  waitForFrame,
} from './wsTestHelpers.js';

const app = createApp();

let server: Server;
let wss: WebSocketServer;
let rooms: Rooms;
let port: number;
let stopNotify: (() => Promise<void>) | undefined;

beforeAll(async () => {
  rooms = {
    mapRooms: new RoomManager(),
    adventureRooms: new RoomManager(),
    userRooms: new RoomManager(),
  };
  wss = new WebSocketServer({ noServer: true });

  server = createServer(async (req, res) => {
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === 'string') headers[k] = v;
    }
    const bodyChunks: Uint8Array[] = [];
    await new Promise<void>((resolve) => {
      req.on('data', (c: Uint8Array) => bodyChunks.push(c));
      req.on('end', () => resolve());
    });
    const bodyBuffer = Buffer.concat(bodyChunks);

    const request = new Request(`http://localhost${req.url}`, {
      method: req.method,
      headers,
      body: ['GET', 'HEAD'].includes(req.method ?? '') ? undefined : new Uint8Array(bodyBuffer),
    });

    const response = await app.fetch(request);
    res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
    const resBody = await response.arrayBuffer();
    res.end(Buffer.from(resBody));
  });

  server.on('upgrade', createUpgradeHandler(wss, rooms));

  await new Promise<void>((resolve) => {
    server.listen(0, () => {
      const addr = server.address();
      port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve();
    });
  });

  const dbUrl = process.env.DATABASE_URL ?? 'postgresql://was:wasdev@localhost:5432/wallandshadow_test';
  const listener = await startNotifyListener(dbUrl, rooms);
  stopNotify = listener.stop;
});

afterAll(async () => {
  if (stopNotify) await stopNotify();
  wss.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function getBaseChange3D(mapId: string): Promise<Changes3D | undefined> {
  const rows = await db.select({ changes: mapChanges.changes })
    .from(mapChanges)
    .where(and(eq(mapChanges.mapId, mapId), eq(mapChanges.isBase, true)))
    .limit(1);
  return rows[0]?.changes as Changes3D | undefined;
}

function makeToken3D(
  id: string,
  playerUid: string,
  overrides?: Partial<IToken3D>,
): IToken3D {
  return {
    id,
    anchor: { kind: 'cell', x: 0, y: 0, z: 0 },
    colour: 1,
    players: [playerUid],
    size: 1,
    text: 'T1',
    characterId: '',
    sprites: [],
    modelId: 'pawn',
    flags: [],
    ...overrides,
  };
}

describe('3D Maps server integration (square3d & hex3d)', () => {
  test('creates, reads, updates, and validates options3d for square3d and hex3d without regressing 2D', async () => {
    const owner = await registerUser(app, '3D Owner');
    const advId = await createAdventure(app, owner.token, '3D Adventure');

    // Invalid map type rejected with 400
    const badTy = await apiPost(app, `/api/adventures/${advId}/maps`, {
      name: 'Bad', ty: 'voxel',
    }, owner.token);
    expect(badTy.status).toBe(400);

    // Passing options3d on a 2D map rejected with 400
    const bad2dOpts = await apiPost(app, `/api/adventures/${advId}/maps`, {
      name: 'Bad 2D', ty: MapType.Square, options3d: { defaultFloor: false },
    }, owner.token);
    expect(bad2dOpts.status).toBe(400);

    // Invalid options3d payload on a 3D map rejected with 400
    const bad3dOpts = await apiPost(app, `/api/adventures/${advId}/maps`, {
      name: 'Bad 3D', ty: MapType.Square3D, options3d: { defaultFloor: 'yes' },
    }, owner.token);
    expect(bad3dOpts.status).toBe(400);

    // Create square3d with default options3d (defaultFloor defaults to true)
    const sqRes = await apiPost(app, `/api/adventures/${advId}/maps`, {
      name: 'Square 3D', description: 'Cube dungeon', ty: MapType.Square3D,
    }, owner.token);
    expect(sqRes.status).toBe(201);
    const { id: sqId } = (await sqRes.json()) as { id: string };

    // Create hex3d with defaultFloor: false
    const hexRes = await apiPost(app, `/api/adventures/${advId}/maps`, {
      name: 'Hex 3D', description: 'Floating hexes', ty: MapType.Hex3D,
      options3d: { defaultFloor: false },
    }, owner.token);
    expect(hexRes.status).toBe(201);
    const { id: hexId } = (await hexRes.json()) as { id: string };

    // Create a 2D map in the same adventure to verify zero regression
    const sq2dRes = await apiPost(app, `/api/adventures/${advId}/maps`, {
      name: 'Classic 2D', ty: MapType.Square,
    }, owner.token);
    expect(sq2dRes.status).toBe(201);
    const { id: sq2dId } = (await sq2dRes.json()) as { id: string };

    // GET single maps
    const sqGet = (await (await apiGet(app, `/api/adventures/${advId}/maps/${sqId}`, owner.token)).json()) as {
      ty: string; options3d?: IMapOptions3D;
    };
    expect(sqGet.ty).toBe(MapType.Square3D);
    expect(sqGet.options3d).toEqual({ defaultFloor: true });

    const hexGet = (await (await apiGet(app, `/api/adventures/${advId}/maps/${hexId}`, owner.token)).json()) as {
      ty: string; options3d?: IMapOptions3D;
    };
    expect(hexGet.ty).toBe(MapType.Hex3D);
    expect(hexGet.options3d).toEqual({ defaultFloor: false });

    const sq2dGet = (await (await apiGet(app, `/api/adventures/${advId}/maps/${sq2dId}`, owner.token)).json()) as {
      ty: string; options3d?: IMapOptions3D;
    };
    expect(sq2dGet.ty).toBe(MapType.Square);
    expect(sq2dGet.options3d).toBeUndefined();

    // Flipping defaultFloor after map creation is rejected with 400 (immutable)
    const flipDefaultFloor = await apiPatch(app, `/api/adventures/${advId}/maps/${sqId}`, {
      options3d: { defaultFloor: false },
    }, owner.token);
    expect(flipDefaultFloor.status).toBe(400);

    // Renaming + same-value defaultFloor / empty options3d patch succeeds; 2D options3d rejected
    const patch3d = await apiPatch(app, `/api/adventures/${advId}/maps/${sqId}`, {
      name: 'Square 3D Renamed',
      options3d: { defaultFloor: true },
    }, owner.token);
    expect(patch3d.status).toBe(204);

    const sqAfter = (await (await apiGet(app, `/api/adventures/${advId}/maps/${sqId}`, owner.token)).json()) as {
      name: string; options3d?: IMapOptions3D;
    };
    expect(sqAfter.name).toBe('Square 3D Renamed');
    expect(sqAfter.options3d).toEqual({ defaultFloor: true });

    const patch2dOpts = await apiPatch(app, `/api/adventures/${advId}/maps/${sq2dId}`, {
      options3d: { defaultFloor: true },
    }, owner.token);
    expect(patch2dOpts.status).toBe(400);

    // GET list includes options3d for 3D maps
    const list = (await (await apiGet(app, `/api/adventures/${advId}/maps`, owner.token)).json()) as Array<{
      id: string; ty: string; options3d?: IMapOptions3D;
    }>;
    expect(list.find(m => m.id === sqId)?.options3d).toEqual({ defaultFloor: true });
    expect(list.find(m => m.id === hexId)?.options3d).toEqual({ defaultFloor: false });
    expect(list.find(m => m.id === sq2dId)?.options3d).toBeUndefined();
  });

  test.each<MapType3D>([MapType.Square3D, MapType.Hex3D])(
    'REST + WS changes, validation, consolidation, and cloning work end-to-end for %s',
    async (ty) => {
      const owner = await registerUser(app, `Owner ${ty}`);
      const player = await registerUser(app, `Player ${ty}`);
      const advId = await createAdventure(app, owner.token, `Adv ${ty}`);
      await joinAdventure(app, owner.token, player.token, advId);

      const createRes = await apiPost(app, `/api/adventures/${advId}/maps`, {
        name: `Map ${ty}`, ty, options3d: { defaultFloor: true },
      }, owner.token);
      expect(createRes.status).toBe(201);
      const { id: mapId } = (await createRes.json()) as { id: string };

      // 1. REST boundary validation rejects malformed 3D changes
      const badRest = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/changes`, {
        chs: [{ kind: 'bogusChange' }],
      }, owner.token);
      expect(badRest.status).toBe(400);

      if (ty === MapType.Square3D) {
        const badFace = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/changes`, {
          chs: [createFace3DAdd({ position: { x: 0, y: 0, z: 0, face: 'f2' }, colour: 0, kind: 'solid' })],
        }, owner.token);
        expect(badFace.status).toBe(400);

        const badVertex = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/changes`, {
          chs: [createToken3DAdd(makeToken3D('bad-v', player.uid, {
            size: 2, anchor: { kind: 'vertex', x: 0, y: 0, z: 0, v: 1 },
          }))],
        }, owner.token);
        expect(badVertex.status).toBe(400);
      }

      // 2. Connect two WS clients and subscribe to mapChanges
      const wsOwner = await connectWs(port, owner.token);
      const wsPlayer = await connectWs(port, player.token);
      try {
        const snapOwnerPromise = waitForFrame(wsOwner, f => f.type === 'snapshot' && f.subId === 1);
        const snapPlayerPromise = waitForFrame(wsPlayer, f => f.type === 'snapshot' && f.subId === 1);
        send(wsOwner, { type: 'subscribe', subId: 1, scope: 'mapChanges', id: mapId });
        send(wsPlayer, { type: 'subscribe', subId: 1, scope: 'mapChanges', id: mapId });
        const [snapOwner, snapPlayer] = await Promise.all([snapOwnerPromise, snapPlayerPromise]);
        expect((snapOwner.data as { changes: unknown[] }).changes).toEqual([]);
        expect((snapPlayer.data as { changes: unknown[] }).changes).toEqual([]);

        // Invalid WS mapChange returns an error ack
        const errAckPromise = waitForFrame(wsOwner, f => f.type === 'mapChangeAck' && f.ackId === 100);
        send(wsOwner, {
          type: 'mapChange',
          ackId: 100,
          adventureId: advId,
          mapId,
          chs: [{
            kind: 'faceAdd',
            feature: { position: { x: 0, y: 2, z: 0, face: 'floor' }, colour: 0, kind: 'absent' },
          }],
        });
        const errAck = await errAckPromise;
        expect(errAck.error).toBeDefined();

        // Owner sends valid walls, a Y=0 floor hole, and a token over WS
        const wallFace = ty === MapType.Hex3D ? 'f2' as const : 'f0' as const;
        const tokAnchor = ty === MapType.Hex3D
          ? { kind: 'vertex' as const, x: 2, y: 0, z: 2, v: 1 }
          : { kind: 'vertex' as const, x: 2, y: 0, z: 2, v: 0 };
        const movedAnchor = ty === MapType.Hex3D
          ? { kind: 'vertex' as const, x: 3, y: 0, z: 2, v: 0 }
          : { kind: 'vertex' as const, x: 3, y: 0, z: 2, v: 0 };

        const batch1: Change3D[] = [
          createFace3DAdd({ position: { x: 0, y: 0, z: 0, face: wallFace }, colour: 2, kind: 'solid' }),
          createFace3DAdd({ position: { x: 5, y: 0, z: 5, face: 'floor' }, colour: 0, kind: 'absent' }),
          createToken3DAdd(makeToken3D('hero-1', player.uid, {
            size: 2,
            anchor: tokAnchor,
            modelId: 'sentinel',
            flags: ['flying'],
          })),
        ];

        const playerBroadcastPromise = waitForFrame(
          wsPlayer,
          f => f.type === 'roomUpdate' && f.scope === 'mapChanges',
        );
        const okAckPromise = waitForFrame(wsOwner, f => f.type === 'mapChangeAck' && f.ackId === 101);
        send(wsOwner, {
          type: 'mapChange',
          ackId: 101,
          adventureId: advId,
          mapId,
          chs: batch1,
          idempotencyKey: uuidv7(),
        });
        const okAck = await okAckPromise;
        expect(okAck.error).toBeUndefined();
        expect(okAck.id).toBeTruthy();

        const broadcast = await playerBroadcastPromise;
        const broadcastDoc = (broadcast.data as { changes: Changes3D }).changes;
        expect(broadcastDoc.v).toBe(CHANGES_3D_VERSION);
        expect(broadcastDoc.chs).toHaveLength(3);

        // Player moves their assigned token via REST POST /changes
        const moveRes = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/changes`, {
          chs: [createToken3DMove(tokAnchor, movedAnchor, 'hero-1')],
        }, player.token);
        expect(moveRes.status).toBe(201);

        // Player tries an unauthorised wall removal -> accepted into log, rejected during consolidation -> resync: true
        const unauthRes = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/changes`, {
          chs: [createFace3DRemove({ x: 0, y: 0, z: 0, face: wallFace })],
        }, player.token);
        expect(unauthRes.status).toBe(201);

        // Consolidate
        const consRes = await apiPost(
          app,
          `/api/adventures/${advId}/maps/${mapId}/consolidate`,
          { resync: false },
          owner.token,
        );
        expect(consRes.status).toBe(204);
        expect(await countMapChanges(mapId)).toBe(1);

        const base = await getBaseChange3D(mapId);
        expect(base).toBeDefined();
        expect(base!.v).toBe(CHANGES_3D_VERSION);
        expect(base!.incremental).toBe(false);
        expect(base!.resync).toBe(true);
        expect(base!.user).toBe(owner.uid);

        // Wall survived unauthorised removal, Y=0 hole preserved, token is at movedAnchor
        const faceAdds = base!.chs.filter(c => c.kind === 'faceAdd');
        const tokenAdds = base!.chs.filter(c => c.kind === 'tokenAdd');
        expect(faceAdds).toHaveLength(2);
        expect(tokenAdds).toHaveLength(1);
        if (tokenAdds[0]?.kind === 'tokenAdd') {
          expect(tokenAdds[0].feature.anchor).toEqual(movedAnchor);
          expect(tokenAdds[0].feature.modelId).toBe('sentinel');
          expect(tokenAdds[0].feature.flags).toEqual(['flying']);
        }

        // Clone preserves ty, options3d, and consolidated Changes3D base
        const cloneRes = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/clone`, {
          name: `Cloned ${ty}`,
          description: 'Copy',
        }, owner.token);
        expect(cloneRes.status).toBe(201);
        const { id: cloneId } = (await cloneRes.json()) as { id: string };

        const cloneGet = (await (await apiGet(app, `/api/adventures/${advId}/maps/${cloneId}`, owner.token)).json()) as {
          ty: string; options3d?: IMapOptions3D;
        };
        expect(cloneGet.ty).toBe(ty);
        expect(cloneGet.options3d).toEqual({ defaultFloor: true });

        const cloneBase = await getBaseChange3D(cloneId);
        expect(cloneBase).toBeDefined();
        expect(cloneBase!.v).toBe(CHANGES_3D_VERSION);
        expect(cloneBase!.chs).toEqual(base!.chs);
      } finally {
        wsOwner.close();
        wsPlayer.close();
      }
    },
  );

  test('deleting an image scrubs token sprite references on 3D maps and consolidates cleanly', async () => {
    const owner = await registerHigherUser(app, '3D Sprite Owner');
    const advId = await createAdventure(app, owner.token, '3D Sprite Adv');

    const imgRes = await apiUploadImage(app, owner.token, TINY_PNG, 'hero.png', 'image/png', 'Hero');
    expect(imgRes.status).toBe(201);
    const { path: imgPath } = (await imgRes.json()) as { path: string };

    // Add sprite to adventure spritesheet
    const sheetRes = await apiPost(app, `/api/adventures/${advId}/spritesheets`, {
      geometry: '4x4',
      sources: [imgPath],
    }, owner.token);
    expect(sheetRes.status).toBe(200);

    const mapRes = await apiPost(app, `/api/adventures/${advId}/maps`, {
      name: '3D With Sprites', ty: MapType.Square3D,
    }, owner.token);
    const { id: mapId } = (await mapRes.json()) as { id: string };

    const addRes = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/changes`, {
      chs: [createToken3DAdd(makeToken3D('sprited-tok', owner.uid, {
        sprites: [{ source: imgPath, geometry: '4x4' }],
      }))],
    }, owner.token);
    expect(addRes.status).toBe(201);

    // Deleting the image must scrub the sprite reference from the 3D map
    const relPath = imgPath.replace(/^images\//, '');
    const delRes = await apiDelete(app, `/api/images/${relPath}`, owner.token);
    expect(delRes.status).toBe(204);

    // Consolidate and verify the token survives with sprites cleared
    const consRes = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/consolidate`, {
      resync: false,
    }, owner.token);
    expect(consRes.status).toBe(204);

    const base = await getBaseChange3D(mapId);
    expect(base?.chs).toHaveLength(1);
    const ch = base?.chs[0];
    expect(ch?.kind).toBe('tokenAdd');
    if (ch?.kind === 'tokenAdd') {
      expect(ch.feature.id).toBe('sprited-tok');
      expect(ch.feature.sprites).toEqual([]);
    }
  });

  test('2D map changes, consolidation, and cloning remain completely unaffected alongside 3D maps', async () => {
    const owner = await registerUser(app, '2D Regression Owner');
    const advId = await createAdventure(app, owner.token, 'Mixed Adv');

    const m2dRes = await apiPost(app, `/api/adventures/${advId}/maps`, {
      name: 'Classic Square', ty: MapType.Square,
    }, owner.token);
    const { id: m2dId } = (await m2dRes.json()) as { id: string };

    await postMapChanges(app, owner.token, advId, m2dId, [createAddWall1(), createAddToken1(owner.uid)]);

    const consRes = await apiPost(app, `/api/adventures/${advId}/maps/${m2dId}/consolidate`, {
      resync: false,
    }, owner.token);
    expect(consRes.status).toBe(204);

    const base2d: Changes | undefined = await getBaseChange(m2dId);
    expect(base2d).toBeDefined();
    expect('v' in (base2d as Record<string, unknown>)).toBe(false);
    expect(base2d!.chs).toHaveLength(2);
  });

  test('rejects oversized batches and malformed idempotencyKey with 400, and aborts consolidation on corrupt baseRow without wiping data', async () => {
    const owner = await registerUser(app, '3D Guard Owner');
    const advId = await createAdventure(app, owner.token, '3D Guard Adv');

    const mapRes = await apiPost(app, `/api/adventures/${advId}/maps`, {
      name: 'Guarded 3D', ty: MapType.Square3D,
    }, owner.token);
    const { id: mapId } = (await mapRes.json()) as { id: string };

    // Malformed idempotencyKey returns 400 instead of 500
    const badKeyRes = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/changes`, {
      chs: [createFace3DRemove({ x: 0, y: 0, z: 0, face: 'f0' })],
      idempotencyKey: 'not-a-uuid',
    }, owner.token);
    expect(badKeyRes.status).toBe(400);

    // Oversized chs array returns 400
    const hugeBatch = Array.from({ length: MAX_CHANGES_3D_BATCH + 1 }, () =>
      createFace3DRemove({ x: 0, y: 0, z: 0, face: 'f0' }),
    );
    const hugeRes = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/changes`, {
      chs: hugeBatch,
    }, owner.token);
    expect(hugeRes.status).toBe(400);

    // Corrupt / future-version baseRow causes consolidation to abort (500)
    // and preserve both the baseRow and the incremental row intact!
    const corruptBase = { v: 99, chs: [], incremental: false, resync: false, user: owner.uid };
    await db.insert(mapChanges).values({
      id: uuidv7(),
      mapId,
      changes: corruptBase as unknown as object,
      isBase: true,
      resync: false,
      userId: owner.uid,
    });
    const incRes = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/changes`, {
      chs: [createFace3DAdd({ position: { x: 0, y: 0, z: 0, face: 'f0' }, colour: 1, kind: 'solid' })],
    }, owner.token);
    expect(incRes.status).toBe(201);

    const consRes = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/consolidate`, {
      resync: false,
    }, owner.token);
    expect(consRes.status).toBe(500);

    // Neither the base row nor the incremental row was wiped
    expect(await countMapChanges(mapId)).toBe(2);
    const preservedBase = await getBaseChange3D(mapId);
    expect(preservedBase).toEqual(corruptBase);
  });

  test('consolidation drops unfloored token placements and stranding floor removals with resync: true', async () => {
    const owner = await registerUser(app, '3D Support Owner');
    const advId = await createAdventure(app, owner.token, '3D Support Adv');

    // Case 1: defaultFloor=true map — valid y=0 token, valid y=1 floored size-2 token,
    // invalid mid-air y=1 token, invalid stranding y=0 hole, invalid stranding last y=1 floor removal
    const mapRes = await apiPost(app, `/api/adventures/${advId}/maps`, {
      name: 'Support Default Floor', ty: MapType.Square3D, options3d: { defaultFloor: true },
    }, owner.token);
    expect(mapRes.status).toBe(201);
    const { id: mapId } = (await mapRes.json()) as { id: string };

    // Valid setup: standing token at y=0, and size-2 token at y=1 supported by two floors
    const fA = { x: 4, y: 1, z: 4, face: 'floor' as const };
    const fB = { x: 5, y: 1, z: 5, face: 'floor' as const };
    const validRes = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/changes`, {
      chs: [
        createToken3DAdd(makeToken3D('ground-tok', owner.uid, {
          anchor: { kind: 'cell', x: 0, y: 0, z: 0 },
        })),
        createFace3DAdd({ position: fA, colour: 1, kind: 'solid' }),
        createFace3DAdd({ position: fB, colour: 1, kind: 'solid' }),
        createToken3DAdd(makeToken3D('balcony-tok', owner.uid, {
          size: 2,
          anchor: { kind: 'vertex', x: 5, y: 1, z: 5, v: 0 },
        })),
      ],
    }, owner.token);
    expect(validRes.status).toBe(201);

    // Invalid unfloored y=1 token placement (accepted by stateless schema validation, dropped at consolidation)
    const airTokRes = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/changes`, {
      chs: [createToken3DAdd(makeToken3D('air-tok', owner.uid, {
        anchor: { kind: 'cell', x: 2, y: 1, z: 2 },
      }))],
    }, owner.token);
    expect(airTokRes.status).toBe(201);

    // Invalid hole under ground-tok (would strand it at y=0)
    const holeRes = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/changes`, {
      chs: [createFace3DAdd({ position: { x: 0, y: 0, z: 0, face: 'floor' }, colour: 0, kind: 'absent' })],
    }, owner.token);
    expect(holeRes.status).toBe(201);

    // Valid removal of one of two supporting floors under balcony-tok
    const removeOneRes = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/changes`, {
      chs: [createFace3DRemove(fA)],
    }, owner.token);
    expect(removeOneRes.status).toBe(201);

    // Invalid removal of the LAST supporting floor under balcony-tok
    const removeLastRes = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/changes`, {
      chs: [createFace3DRemove(fB)],
    }, owner.token);
    expect(removeLastRes.status).toBe(201);

    const consRes = await apiPost(
      app,
      `/api/adventures/${advId}/maps/${mapId}/consolidate`,
      { resync: false },
      owner.token,
    );
    expect(consRes.status).toBe(204);

    const base = await getBaseChange3D(mapId);
    expect(base).toBeDefined();
    expect(base!.resync).toBe(true);

    const tokenIds = base!.chs
      .filter(c => c.kind === 'tokenAdd')
      .map(c => c.feature.id)
      .sort();
    expect(tokenIds).toEqual(['balcony-tok', 'ground-tok']);

    const faceAdds = base!.chs.filter(c => c.kind === 'faceAdd');
    expect(faceAdds).toHaveLength(1);
    if (faceAdds[0]?.kind === 'faceAdd') {
      expect(faceAdds[0].feature.position).toEqual(fB);
      expect(faceAdds[0].feature.kind).toBe('solid');
    }

    // Case 2: defaultFloor=false map — unfloored y=0 token dropped with resync: true
    const openMapRes = await apiPost(app, `/api/adventures/${advId}/maps`, {
      name: 'Support Open Floor', ty: MapType.Hex3D, options3d: { defaultFloor: false },
    }, owner.token);
    expect(openMapRes.status).toBe(201);
    const { id: openMapId } = (await openMapRes.json()) as { id: string };

    const openBadRes = await apiPost(app, `/api/adventures/${advId}/maps/${openMapId}/changes`, {
      chs: [createToken3DAdd(makeToken3D('void-tok', owner.uid, {
        anchor: { kind: 'cell', x: 0, y: 0, z: 0 },
      }))],
    }, owner.token);
    expect(openBadRes.status).toBe(201);

    const openConsRes = await apiPost(
      app,
      `/api/adventures/${advId}/maps/${openMapId}/consolidate`,
      { resync: false },
      owner.token,
    );
    expect(openConsRes.status).toBe(204);

    const openBase = await getBaseChange3D(openMapId);
    expect(openBase).toBeDefined();
    expect(openBase!.resync).toBe(true);
    expect(openBase!.chs).toEqual([]);
  });
});

describe('3D placed lights', () => {
  test.each<MapType3D>([MapType.Square3D, MapType.Hex3D])(
    'persists, consolidates (faces before lights), and clones lights on wall, floor, and Y=0 defaultFloor for %s',
    async (ty) => {
      const owner = await registerUser(app, `Light Owner ${ty}`);
      const advId = await createAdventure(app, owner.token, `Light Adv ${ty}`);

      const mapRes = await apiPost(app, `/api/adventures/${advId}/maps`, {
        name: `Lights ${ty}`, ty, options3d: { defaultFloor: true },
      }, owner.token);
      expect(mapRes.status).toBe(201);
      const { id: mapId } = (await mapRes.json()) as { id: string };

      const wallFace = ty === MapType.Hex3D ? 'f2' as const : 'f0' as const;
      const wallPos = { x: 0, y: 0, z: 0, face: wallFace };
      const upperFloorPos = { x: 1, y: 1, z: 1, face: 'floor' as const };
      const y0FloorPos = { x: 2, y: 0, z: 2, face: 'floor' as const };

      const wallLight: ILight3D = {
        position: { face: wallPos, side: -1 },
        colour: 0,
        radius: DEFAULT_LIGHT_RADIUS_3D,
      };
      const floorLight: ILight3D = {
        position: { face: upperFloorPos, side: 1 },
        colour: 2,
        radius: 12,
      };
      const y0Light: ILight3D = {
        position: { face: y0FloorPos, side: 1 },
        colour: 6,
        radius: 6,
      };

      const wsOwner = await connectWs(port, owner.token);
      const wsReader = await connectWs(port, owner.token);
      try {
        const initSnapPromise = waitForFrame(wsOwner, f => f.type === 'snapshot' && f.subId === 1);
        send(wsOwner, { type: 'subscribe', subId: 1, scope: 'mapChanges', id: mapId });
        await initSnapPromise;

        // Include lightAdd before its host faceAdd to verify order-independent replay
        const ackPromise = waitForFrame(wsOwner, f => f.type === 'mapChangeAck' && f.ackId === 201);
        send(wsOwner, {
          type: 'mapChange',
          ackId: 201,
          adventureId: advId,
          mapId,
          chs: [
            createLight3DAdd(wallLight),
            createFace3DAdd({ position: wallPos, colour: 1, kind: 'solid' }),
            createFace3DAdd({ position: upperFloorPos, colour: 3, kind: 'solid' }),
            createLight3DAdd(floorLight),
            createLight3DAdd(y0Light),
          ],
          idempotencyKey: uuidv7(),
        });
        const ack = await ackPromise;
        expect(ack.error).toBeUndefined();

        const consRes = await apiPost(
          app,
          `/api/adventures/${advId}/maps/${mapId}/consolidate`,
          { resync: false },
          owner.token,
        );
        expect(consRes.status).toBe(204);
        expect(await countMapChanges(mapId)).toBe(1);

        const base = await getBaseChange3D(mapId);
        expect(base).toBeDefined();
        expect(base!.v).toBe(CHANGES_3D_VERSION);
        expect(base!.resync).toBe(false);

        const faceIndices = base!.chs
          .map((c, idx) => (c.kind === 'faceAdd' ? idx : -1))
          .filter(idx => idx >= 0);
        const lightIndices = base!.chs
          .map((c, idx) => (c.kind === 'lightAdd' ? idx : -1))
          .filter(idx => idx >= 0);
        expect(faceIndices).toHaveLength(2);
        expect(lightIndices).toHaveLength(3);
        expect(Math.max(...faceIndices)).toBeLessThan(Math.min(...lightIndices));

        const lightFeatures = base!.chs
          .filter((c): c is Extract<Change3D, { kind: 'lightAdd' }> => c.kind === 'lightAdd')
          .map(c => c.feature);
        expect(lightFeatures).toEqual(expect.arrayContaining([wallLight, floorLight, y0Light]));

        // Re-reading consolidated changes via WS snapshot returns faces before lights
        const rereadPromise = waitForFrame(wsReader, f => f.type === 'snapshot' && f.subId === 2);
        send(wsReader, { type: 'subscribe', subId: 2, scope: 'mapChanges', id: mapId });
        const reread = await rereadPromise;
        const rereadDocs = (reread.data as { changes: Changes3D[] }).changes;
        expect(rereadDocs).toHaveLength(1);
        expect(rereadDocs[0].chs).toEqual(base!.chs);

        // Clone preserves consolidated lights identically
        const cloneRes = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/clone`, {
          name: `Cloned Lights ${ty}`,
          description: 'Light copy',
        }, owner.token);
        expect(cloneRes.status).toBe(201);
        const { id: cloneId } = (await cloneRes.json()) as { id: string };

        const cloneBase = await getBaseChange3D(cloneId);
        expect(cloneBase).toBeDefined();
        expect(cloneBase!.v).toBe(CHANGES_3D_VERSION);
        expect(cloneBase!.chs).toEqual(base!.chs);
      } finally {
        wsOwner.close();
        wsReader.close();
      }
    },
  );

  test.each<MapType3D>([MapType.Square3D, MapType.Hex3D])(
    'rejects orphaned lights on faceRemove or Y=0 absent hole and allows atomic [lightRemove, faceRemove] for %s',
    async (ty) => {
      const owner = await registerUser(app, `Orphan Owner ${ty}`);
      const advId = await createAdventure(app, owner.token, `Orphan Adv ${ty}`);

      const mapRes = await apiPost(app, `/api/adventures/${advId}/maps`, {
        name: `Orphan ${ty}`, ty, options3d: { defaultFloor: true },
      }, owner.token);
      expect(mapRes.status).toBe(201);
      const { id: mapId } = (await mapRes.json()) as { id: string };

      const wallFace = ty === MapType.Hex3D ? 'f2' as const : 'f0' as const;
      const wallPos = { x: 0, y: 0, z: 0, face: wallFace };
      const upperFloorPos = { x: 1, y: 1, z: 1, face: 'floor' as const };
      const y0FloorPos = { x: 2, y: 0, z: 2, face: 'floor' as const };

      const wallLightPos = { face: wallPos, side: 1 as const };
      const upperFloorLightPos = { face: upperFloorPos, side: -1 as const };
      const y0LightPos = { face: y0FloorPos, side: 1 as const };

      const seedRes = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/changes`, {
        chs: [
          createFace3DAdd({ position: wallPos, colour: 1, kind: 'solid' }),
          createFace3DAdd({ position: upperFloorPos, colour: 2, kind: 'solid' }),
          createLight3DAdd({ position: wallLightPos, colour: 1, radius: 8 }),
          createLight3DAdd({ position: upperFloorLightPos, colour: 2, radius: 8 }),
          createLight3DAdd({ position: y0LightPos, colour: 6, radius: 8 }),
        ],
      }, owner.token);
      expect(seedRes.status).toBe(201);

      const initConsRes = await apiPost(
        app,
        `/api/adventures/${advId}/maps/${mapId}/consolidate`,
        { resync: false },
        owner.token,
      );
      expect(initConsRes.status).toBe(204);

      // Removing host faces or punching a Y=0 hole WITHOUT lightRemove must fail apply on consolidation
      const orphanWallRes = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/changes`, {
        chs: [createFace3DRemove(wallPos)],
      }, owner.token);
      expect(orphanWallRes.status).toBe(201);

      const orphanFloorRes = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/changes`, {
        chs: [createFace3DRemove(upperFloorPos)],
      }, owner.token);
      expect(orphanFloorRes.status).toBe(201);

      const orphanHoleRes = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/changes`, {
        chs: [createFace3DAdd({ position: y0FloorPos, colour: 0, kind: 'absent' })],
      }, owner.token);
      expect(orphanHoleRes.status).toBe(201);

      const orphanConsRes = await apiPost(
        app,
        `/api/adventures/${advId}/maps/${mapId}/consolidate`,
        { resync: false },
        owner.token,
      );
      expect(orphanConsRes.status).toBe(204);

      const intactBase = await getBaseChange3D(mapId);
      expect(intactBase).toBeDefined();
      expect(intactBase!.resync).toBe(true);
      expect(intactBase!.chs.filter(c => c.kind === 'faceAdd')).toHaveLength(2);
      expect(intactBase!.chs.filter(c => c.kind === 'lightAdd')).toHaveLength(3);

      // Atomic [lightRemove, faceRemove] (in either order) and [lightRemove, absent hole] succeed
      const cascadeWallRes = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/changes`, {
        chs: [createLight3DRemove(wallLightPos), createFace3DRemove(wallPos)],
      }, owner.token);
      expect(cascadeWallRes.status).toBe(201);

      const cascadeFloorRes = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/changes`, {
        chs: [createFace3DRemove(upperFloorPos), createLight3DRemove(upperFloorLightPos)],
      }, owner.token);
      expect(cascadeFloorRes.status).toBe(201);

      const cascadeHoleRes = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/changes`, {
        chs: [
          createLight3DRemove(y0LightPos),
          createFace3DAdd({ position: y0FloorPos, colour: 0, kind: 'absent' }),
        ],
      }, owner.token);
      expect(cascadeHoleRes.status).toBe(201);

      const cascadeConsRes = await apiPost(
        app,
        `/api/adventures/${advId}/maps/${mapId}/consolidate`,
        { resync: false },
        owner.token,
      );
      expect(cascadeConsRes.status).toBe(204);

      const afterBase = await getBaseChange3D(mapId);
      expect(afterBase).toBeDefined();
      expect(afterBase!.resync).toBe(false);
      expect(afterBase!.chs.filter(c => c.kind === 'lightAdd')).toEqual([]);
      expect(afterBase!.chs.filter(c => c.kind === 'faceAdd')).toEqual([
        createFace3DAdd({ position: y0FloorPos, colour: 0, kind: 'absent' }),
      ]);
    },
  );

  test.each<MapType3D>([MapType.Square3D, MapType.Hex3D])(
    'rejects invalid light payloads with 400 and denies non-owner light edits on non-FFA %s maps',
    async (ty) => {
      const owner = await registerUser(app, `Auth Owner ${ty}`);
      const player = await registerUser(app, `Auth Player ${ty}`);
      const outsider = await registerUser(app, `Auth Outsider ${ty}`);
      const advId = await createAdventure(app, owner.token, `Auth Adv ${ty}`);
      await joinAdventure(app, owner.token, player.token, advId);

      const mapRes = await apiPost(app, `/api/adventures/${advId}/maps`, {
        name: `Auth ${ty}`, ty, ffa: false, options3d: { defaultFloor: true },
      }, owner.token);
      expect(mapRes.status).toBe(201);
      const { id: mapId } = (await mapRes.json()) as { id: string };

      const floorFace = { x: 0, y: 0, z: 0, face: 'floor' as const };

      // Invalid light payloads rejected with 400 at REST boundary
      for (const badCh of [
        { kind: 'lightAdd', feature: { position: { face: floorFace, side: 0 }, colour: 1, radius: 8 } },
        { kind: 'lightAdd', feature: { position: { face: floorFace, side: 1 }, colour: 1, radius: 100 } },
        { kind: 'lightAdd', feature: { position: { face: floorFace, side: 1 }, colour: 1, radius: 0 } },
        { kind: 'lightRemove', position: { face: floorFace, side: 0 } },
      ]) {
        const res = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/changes`, {
          chs: [badCh],
        }, owner.token);
        expect(res.status).toBe(400);
      }

      if (ty === MapType.Square3D) {
        const badChannelRes = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/changes`, {
          chs: [{
            kind: 'lightAdd',
            feature: { position: { face: { x: 0, y: 0, z: 0, face: 'f2' }, side: 1 }, colour: 1, radius: 8 },
          }],
        }, owner.token);
        expect(badChannelRes.status).toBe(400);
      }

      // Invalid WS light payload receives an error ack
      const wsOwner = await connectWs(port, owner.token);
      try {
        const errAckPromise = waitForFrame(wsOwner, f => f.type === 'mapChangeAck' && f.ackId === 301);
        send(wsOwner, {
          type: 'mapChange',
          ackId: 301,
          adventureId: advId,
          mapId,
          chs: [{
            kind: 'lightAdd',
            feature: { position: { face: floorFace, side: 0 }, colour: 1, radius: 8 },
          }],
        });
        const errAck = await errAckPromise;
        expect(errAck.error).toBeDefined();
      } finally {
        wsOwner.close();
      }

      // Owner seeds a light on the Y=0 defaultFloor
      const ownerLight: ILight3D = {
        position: { face: floorFace, side: 1 },
        colour: 6,
        radius: 8,
      };
      const seedRes = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/changes`, {
        chs: [createLight3DAdd(ownerLight)],
      }, owner.token);
      expect(seedRes.status).toBe(201);

      const seedCons = await apiPost(
        app,
        `/api/adventures/${advId}/maps/${mapId}/consolidate`,
        { resync: false },
        owner.token,
      );
      expect(seedCons.status).toBe(204);

      // Non-member cannot submit lightAdd or lightRemove (404)
      const outsiderAdd = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/changes`, {
        chs: [createLight3DAdd({
          position: { face: { x: 1, y: 0, z: 1, face: 'floor' }, side: 1 },
          colour: 1,
          radius: 8,
        })],
      }, outsider.token);
      expect(outsiderAdd.status).toBe(404);

      const outsiderRem = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/changes`, {
        chs: [createLight3DRemove(ownerLight.position)],
      }, outsider.token);
      expect(outsiderRem.status).toBe(404);

      // Non-owner player on non-FFA map: lightAdd and lightRemove fail apply at consolidation
      const playerAdd = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/changes`, {
        chs: [createLight3DAdd({
          position: { face: { x: 1, y: 0, z: 1, face: 'floor' }, side: 1 },
          colour: 1,
          radius: 8,
        })],
      }, player.token);
      expect(playerAdd.status).toBe(201);

      const playerRem = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/changes`, {
        chs: [createLight3DRemove(ownerLight.position)],
      }, player.token);
      expect(playerRem.status).toBe(201);

      const consRes = await apiPost(
        app,
        `/api/adventures/${advId}/maps/${mapId}/consolidate`,
        { resync: false },
        owner.token,
      );
      expect(consRes.status).toBe(204);

      const base = await getBaseChange3D(mapId);
      expect(base).toBeDefined();
      expect(base!.resync).toBe(true);
      expect(base!.chs).toEqual([createLight3DAdd(ownerLight)]);
    },
  );

  test('rejects new live 3D note changes and cleanly consolidates, exports, and imports legacy 3D maps containing note changes and token note fields', async () => {
    const owner = await registerUser(app, 'Legacy Notes Owner');
    const advId = await createAdventure(app, owner.token, 'Legacy Notes Adv');
    const mapRes = await apiPost(app, `/api/adventures/${advId}/maps`, {
      name: 'Legacy 3D Map', ty: MapType.Square3D, options3d: { defaultFloor: true },
    }, owner.token);
    expect(mapRes.status).toBe(201);
    const { id: mapId } = (await mapRes.json()) as { id: string };

    const legacyNoteAdd = {
      kind: 'noteAdd',
      feature: {
        id: 'legacy-note-1',
        position: { x: 0, y: 0, z: 0 },
        colour: 1,
        text: 'Old note',
        visibleToPlayers: true,
      },
    };
    const legacyNoteRemove = {
      kind: 'noteRemove',
      position: { x: 0, y: 0, z: 0 },
    };

    // 1. Live REST and WS writes reject noteAdd / noteRemove
    const restNoteAdd = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/changes`, {
      chs: [legacyNoteAdd],
    }, owner.token);
    expect(restNoteAdd.status).toBe(400);

    const restNoteRemove = await apiPost(app, `/api/adventures/${advId}/maps/${mapId}/changes`, {
      chs: [legacyNoteRemove],
    }, owner.token);
    expect(restNoteRemove.status).toBe(400);

    const wsOwner = await connectWs(port, owner.token);
    try {
      const ackPromise = waitForFrame(wsOwner, f => f.type === 'mapChangeAck' && f.ackId === 901);
      send(wsOwner, {
        type: 'mapChange',
        ackId: 901,
        adventureId: advId,
        mapId,
        chs: [legacyNoteAdd],
      });
      const ack = await ackPromise;
      expect(ack.error).toBeDefined();
    } finally {
      wsOwner.close();
    }

    // 2. Directly insert a legacy base row with a faceAdd, noteAdd, and token carrying note fields
    const face1 = createFace3DAdd({ position: { x: 0, y: 0, z: 0, face: 'f0' }, colour: 2, kind: 'solid' });
    const face2 = createFace3DAdd({ position: { x: 1, y: 0, z: 0, face: 'f0' }, colour: 3, kind: 'solid' });
    const legacyTokenAdd = {
      kind: 'tokenAdd',
      feature: {
        ...makeToken3D('legacy-tok', owner.uid),
        note: 'Old token note',
        noteVisibleToPlayers: true,
      },
    };
    const legacyBase = {
      v: CHANGES_3D_VERSION,
      chs: [face1, legacyNoteAdd, legacyTokenAdd],
      incremental: false,
      resync: false,
      user: owner.uid,
    };
    await db.insert(mapChanges).values({
      id: uuidv7(),
      mapId,
      changes: legacyBase as unknown as object,
      isBase: true,
      resync: false,
      userId: owner.uid,
    });

    // 3. GET /export BEFORE any incremental rows exist (incrementalRows.length === 0 path)
    const exportRes = await apiGet(app, `/api/adventures/${advId}/maps/${mapId}/export`, owner.token);
    expect(exportRes.status).toBe(200);
    const exported = (await exportRes.json()) as { chs: Array<Record<string, unknown>> };
    expect(exported.chs).toHaveLength(2);
    expect(exported.chs.some(c => c.kind === 'noteAdd' || c.kind === 'noteRemove')).toBe(false);
    const exportedToken = exported.chs.find(c => c.kind === 'tokenAdd');
    expect(exportedToken).toBeDefined();
    const exportedTokenFeature = exportedToken?.feature as Record<string, unknown>;
    expect('note' in exportedTokenFeature).toBe(false);
    expect('noteVisibleToPlayers' in exportedTokenFeature).toBe(false);

    // 4. Insert a legacy incremental row with noteRemove + face2, then consolidate
    const legacyInc = {
      v: CHANGES_3D_VERSION,
      chs: [legacyNoteRemove, face2],
      incremental: true,
      resync: false,
      user: owner.uid,
    };
    await db.insert(mapChanges).values({
      id: uuidv7(),
      mapId,
      changes: legacyInc as unknown as object,
      isBase: false,
      resync: false,
      userId: owner.uid,
    });

    const consRes = await apiPost(
      app,
      `/api/adventures/${advId}/maps/${mapId}/consolidate`,
      { resync: false },
      owner.token,
    );
    expect(consRes.status).toBe(204);

    const consolidatedBase = await getBaseChange3D(mapId);
    expect(consolidatedBase).toBeDefined();
    expect(consolidatedBase!.chs.filter(c => c.kind === 'faceAdd')).toHaveLength(2);
    const consTokens = consolidatedBase!.chs.filter(c => c.kind === 'tokenAdd');
    expect(consTokens).toHaveLength(1);
    expect('note' in consTokens[0].feature).toBe(false);
    expect('noteVisibleToPlayers' in consTokens[0].feature).toBe(false);
    expect(
      consolidatedBase!.chs.some(c => (c as { kind: string }).kind === 'noteAdd' || (c as { kind: string }).kind === 'noteRemove'),
    ).toBe(false);

    // 5. POST /import with a legacy .was-map.json skips legacy noteAdd and strips token note fields
    const importRes = await apiPost(app, `/api/adventures/${advId}/maps/import`, {
      file: {
        format: MAP_EXPORT_FORMAT,
        version: MAP_EXPORT_VERSION,
        exportedAt: '2027-01-01T00:00:00.000Z',
        map: {
          name: 'Imported Legacy 3D',
          description: 'Contains legacy note',
          ty: MapType.Square3D,
          ffa: false,
          enableGroupVision: false,
          options3d: { defaultFloor: true },
        },
        chs: [face1, legacyNoteAdd, legacyTokenAdd],
      },
    }, owner.token);
    expect(importRes.status).toBe(201);
    const imported = (await importRes.json()) as { id: string; skipped: number };
    expect(imported.skipped).toBe(1);

    const importedBase = await getBaseChange3D(imported.id);
    expect(importedBase).toBeDefined();
    expect(importedBase!.chs).toHaveLength(2);
    expect(importedBase!.chs.filter(c => c.kind === 'faceAdd')).toHaveLength(1);
    const impToken = importedBase!.chs.find(c => c.kind === 'tokenAdd');
    expect(impToken).toBeDefined();
    if (impToken?.kind === 'tokenAdd') {
      expect('note' in impToken.feature).toBe(false);
      expect('noteVisibleToPlayers' in impToken.feature).toBe(false);
    }
  });
});
