import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  is3DMapType,
  isRecord,
  isValidMapType,
  mapExportFileName,
  MapType,
  normalizeMapOptions3D,
} from '@wallandshadow/shared';
import type { IMap } from '@wallandshadow/shared';
import { authMiddleware, type AuthVariables } from '../auth/middleware.js';
import { db } from '../db/connection.js';
import { adventures, maps as mapsTable } from '../db/schema.js';
import { and, eq, isNull } from 'drizzle-orm';
import {
  createMap,
  cloneMap,
  exportMap,
  importMap,
  consolidateMapChanges,
  deleteMap,
  updateMap,
  addMapChanges,
  assertAdventureMember,
} from '../services/extensions.js';


export const mapRoutes = new Hono<{ Variables: AuthVariables }>();

mapRoutes.use('/*', authMiddleware);

// ── List maps in an adventure ────────────────────────────────────────────────

mapRoutes.get('/adventures/:id/maps', async (c) => {
  const uid = c.get('uid');
  const adventureId = c.req.param('id');

  await assertAdventureMember(db, uid, adventureId);

  const rows = await db
    .select({
      id: mapsTable.id,
      name: mapsTable.name,
      description: mapsTable.description,
      ty: mapsTable.ty,
      ffa: mapsTable.ffa,
      enableGroupVision: mapsTable.enableGroupVision,
      imagePath: mapsTable.imagePath,
      options3d: mapsTable.options3d,
    })
    .from(mapsTable)
    .where(and(eq(mapsTable.adventureId, adventureId), isNull(mapsTable.deletedAt)));

  return c.json(rows.map(({ options3d, ...r }) => ({
    adventureId,
    ...r,
    ...(is3DMapType(r.ty) ? { options3d: normalizeMapOptions3D(options3d) } : {}),
  })));
});

// ── Get one map ──────────────────────────────────────────────────────────────

mapRoutes.get('/adventures/:id/maps/:mapId', async (c) => {
  const uid = c.get('uid');
  const adventureId = c.req.param('id');
  const mapId = c.req.param('mapId');

  await assertAdventureMember(db, uid, adventureId);

  const [row] = await db
    .select({
      id: mapsTable.id,
      name: mapsTable.name,
      description: mapsTable.description,
      ty: mapsTable.ty,
      ffa: mapsTable.ffa,
      enableGroupVision: mapsTable.enableGroupVision,
      imagePath: mapsTable.imagePath,
      options3d: mapsTable.options3d,
    })
    .from(mapsTable)
    .where(and(
      eq(mapsTable.id, mapId),
      eq(mapsTable.adventureId, adventureId),
      isNull(mapsTable.deletedAt),
    ))
    .limit(1);

  if (!row) {
    return c.json({ error: 'Map not found' }, 404);
  }

  const { options3d, ...rest } = row;
  return c.json({
    adventureId,
    ...rest,
    ...(is3DMapType(rest.ty) ? { options3d: normalizeMapOptions3D(options3d) } : {}),
  });
});

// ── Create map ───────────────────────────────────────────────────────────────

mapRoutes.post('/adventures/:id/maps', async (c) => {
  const uid = c.get('uid');
  const adventureId = c.req.param('id');
  const body = await c.req.json<{
    name?: string;
    description?: string;
    ty?: unknown;
    ffa?: boolean;
    enableGroupVision?: boolean;
    options3d?: unknown;
  }>();
  const { name, description, ty, ffa, enableGroupVision, options3d } = body;
  if (!name || !ty) {
    return c.json({ error: 'name and ty are required' }, 400);
  }
  if (!isValidMapType(ty)) {
    return c.json({ error: 'Invalid map type' }, 400);
  }
  const id = await createMap(
    db, uid, adventureId, name, description ?? '', ty,
    ffa ?? false, enableGroupVision ?? false, options3d,
  );
  return c.json({ id }, 201);
});

// ── Update map ───────────────────────────────────────────────────────────────

mapRoutes.patch('/adventures/:id/maps/:mapId', async (c) => {
  const uid = c.get('uid');
  const adventureId = c.req.param('id');
  const mapId = c.req.param('mapId');
  const body = await c.req.json<{
    name?: string;
    description?: string;
    imagePath?: string;
    ffa?: boolean;
    enableGroupVision?: boolean;
    options3d?: unknown;
  }>();
  const fields: {
    name?: string; description?: string; imagePath?: string;
    ffa?: boolean; enableGroupVision?: boolean; options3d?: unknown;
  } = {};
  if (body.name !== undefined) fields.name = body.name;
  if (body.description !== undefined) fields.description = body.description;
  if (body.imagePath !== undefined) fields.imagePath = body.imagePath;
  if (body.ffa !== undefined) fields.ffa = body.ffa;
  if (body.enableGroupVision !== undefined) fields.enableGroupVision = body.enableGroupVision;
  if (body.options3d !== undefined) fields.options3d = body.options3d;
  await updateMap(db, uid, adventureId, mapId, fields);
  return c.body(null, 204);
});

// ── Clone map ────────────────────────────────────────────────────────────────

mapRoutes.post('/adventures/:id/maps/:mapId/clone', async (c) => {
  const uid = c.get('uid');
  const adventureId = c.req.param('id');
  const mapId = c.req.param('mapId');
  const body = await c.req.json<{ name?: string; description?: string }>();
  const { name, description } = body;
  if (!name) {
    return c.json({ error: 'name is required' }, 400);
  }

  await assertAdventureMember(db, uid, adventureId);

  const id = await cloneMap(db, uid, adventureId, mapId, name, description ?? '');
  return c.json({ id }, 201);
});

// ── Export map ───────────────────────────────────────────────────────────────

mapRoutes.get('/adventures/:id/maps/:mapId/export', async (c) => {
  const uid = c.get('uid');
  const adventureId = c.req.param('id');
  const mapId = c.req.param('mapId');
  const exported = await exportMap(db, uid, adventureId, mapId);
  c.header('Content-Disposition', `attachment; filename="${mapExportFileName(exported.map.name)}"`);
  return c.json(exported);
});

// ── Import map ───────────────────────────────────────────────────────────────

mapRoutes.post(
  '/adventures/:id/maps/import',
  bodyLimit({
    maxSize: 16 * 1024 * 1024,
    onError: (c) => c.json({ error: 'Import file exceeds 16 MB limit' }, 413),
  }),
  async (c) => {
    const uid = c.get('uid');
    const adventureId = c.req.param('id');
    const rawBody: unknown = await c.req.json().catch(() => null);
    if (!isRecord(rawBody)) {
      return c.json({ error: 'Request body must be a JSON object' }, 400);
    }
    if (rawBody.name !== undefined && typeof rawBody.name !== 'string') {
      return c.json({ error: 'name must be a string' }, 400);
    }
    if (rawBody.description !== undefined && typeof rawBody.description !== 'string') {
      return c.json({ error: 'description must be a string' }, 400);
    }
    const result = await importMap(
      db,
      uid,
      adventureId,
      rawBody.file,
      rawBody.name,
      rawBody.description,
    );
    return c.json(result, 201);
  },
);

// ── Add incremental map changes ──────────────────────────────────────────────

mapRoutes.post('/adventures/:id/maps/:mapId/changes', async (c) => {
  const uid = c.get('uid');
  const adventureId = c.req.param('id');
  const mapId = c.req.param('mapId');
  const body = await c.req.json<{ chs?: unknown[]; idempotencyKey?: string }>();
  if (!Array.isArray(body.chs)) {
    return c.json({ error: 'chs array is required' }, 400);
  }
  const { id, seq } = await addMapChanges(db, uid, adventureId, mapId, body.chs, body.idempotencyKey);
  return c.json({ id, seq }, 201);
});

// ── Consolidate map changes ──────────────────────────────────────────────────

mapRoutes.post('/adventures/:id/maps/:mapId/consolidate', async (c) => {
  const uid = c.get('uid');
  const adventureId = c.req.param('id');
  const mapId = c.req.param('mapId');
  const body = await c.req.json<{ resync?: boolean }>().catch(() => ({}));
  const resync = (body as { resync?: boolean }).resync ?? false;

  await assertAdventureMember(db, uid, adventureId);

  const [row] = await db.select({
    name: mapsTable.name,
    description: mapsTable.description,
    ty: mapsTable.ty,
    ffa: mapsTable.ffa,
    enableGroupVision: mapsTable.enableGroupVision,
    imagePath: mapsTable.imagePath,
    options3d: mapsTable.options3d,
    adventureName: adventures.name,
    ownerId: adventures.ownerId,
  })
    .from(mapsTable)
    .innerJoin(adventures, eq(mapsTable.adventureId, adventures.id))
    .where(and(
      eq(mapsTable.id, mapId),
      eq(mapsTable.adventureId, adventureId),
      isNull(mapsTable.deletedAt),
      isNull(adventures.deletedAt),
    ))
    .limit(1);

  if (!row) {
    return c.json({ error: 'Map not found' }, 404);
  }

  const mapRecord: IMap = {
    adventureName: row.adventureName,
    name: row.name,
    description: row.description,
    ty: row.ty as MapType,
    ffa: row.ffa,
    enableGroupVision: row.enableGroupVision,
    imagePath: row.imagePath,
    owner: row.ownerId,
    ...(is3DMapType(row.ty) ? { options3d: normalizeMapOptions3D(row.options3d) } : {}),
  };

  await consolidateMapChanges(db, uid, adventureId, mapId, mapRecord, resync);
  return c.body(null, 204);
});

// ── Delete map ───────────────────────────────────────────────────────────────

mapRoutes.delete('/adventures/:id/maps/:mapId', async (c) => {
  const uid = c.get('uid');
  const adventureId = c.req.param('id');
  const mapId = c.req.param('mapId');
  await deleteMap(db, uid, adventureId, mapId);
  return c.body(null, 204);
});
