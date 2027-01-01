import {
  Change,
  ChangeCategory,
  ChangeType,
  Changes,
  Change3D,
  Changes3D,
  CHANGES_3D_VERSION,
  MAX_CHANGES_3D_BATCH,
  SimpleChangeTracker3D,
  createChangeTracker2D,
  trackChanges,
  trackChanges3D,
  validateChanges3D,
  validateChanges3DArray,
  ITokenDictionary,
  IMap,
  IMapOptions3D,
  MapType,
  MapType3D,
  defaultMapOptions3D,
  is3DMapType,
  isChanges3D,
  isValidMapType,
  MAP_EXPORT_FORMAT,
  MAP_EXPORT_VERSION,
  MAX_MAP_DESCRIPTION_LENGTH,
  MAX_MAP_NAME_LENGTH,
  IMapExportFile,
  prepareMapImport,
  stripChangesForExport,
  stripChanges3DForExport,
  isBoundedString,
  isNonEmptyString,
  normalizeMapOptions3D,
  validateMapOptions3D,
  validateMapOptions3DPatch,
  getUserPolicy,
  IInviteExpiryPolicy,
  defaultInviteExpiryPolicy,
  createChangesConverter,
  createTokenAdd,
  createTokenRemove,
  createToken3DAdd,
  createToken3DRemove,
  IUserPolicy,
  UserLevel,
  ICharacter,
  IStorage,
  ILogger,
  getSpritePathFromId,
} from '@wallandshadow/shared';
import { throwApiError } from '../errors.js';
import { logger as serverLogger } from './logger.js';
import { Db, DbTransaction } from '../db/connection.js';
import {
  notifyMapChange,
  notifyAdventuresUser,
  notifyAdventuresUsers,
  notifyAdventurePlayers,
  notifyAdventureDetail,
  notifyAdventureSpritesheets,
  notifySafe,
} from '../ws/notify.js';
import {
  adventures,
  adventurePlayers,
  maps,
  mapChanges,
  mapImages,
  images,
  invites,
  spritesheets,
  users,
} from '../db/schema.js';
import { eq, and, count, sql, inArray, gt, or, isNull } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import dayjs from 'dayjs';

// Matches a canonical UUID (any version) so malformed keys fail with 400
// instead of raising a Postgres 22P02 syntax error (500).
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ─── Shared query helpers ────────────────────────────────────────────────────

function buildMapChangeTracker(m: IMap, ownerPolicy: IUserPolicy | undefined) {
  if (is3DMapType(m.ty)) {
    throwApiError('internal', `Expected 2D map type, got ${m.ty}`);
  }
  return createChangeTracker2D(m.ty, ownerPolicy);
}

async function reconcileTokenSprites(
  tx: Pick<Db, 'select'>,
  mapId: string,
  consolidated: Change[],
): Promise<Change[]> {
  const sheetRows = await tx.select({ sprites: spritesheets.sprites })
    .from(spritesheets)
    .innerJoin(maps, eq(maps.adventureId, spritesheets.adventureId))
    .where(and(eq(maps.id, mapId), isNull(spritesheets.supersededBy)));
  const validSpritePaths = new Set(
    sheetRows.flatMap(r => (r.sprites as string[]).filter(p => p !== '')),
  );
  return consolidated.map(ch => {
    if (ch.cat !== ChangeCategory.Token || ch.ty !== ChangeType.Add) return ch;
    const filteredSprites = ch.feature.sprites.filter(s => validSpritePaths.has(s.source));
    if (filteredSprites.length === ch.feature.sprites.length) return ch;
    return { ...ch, feature: { ...ch.feature, sprites: filteredSprites } };
  });
}

async function reconcileTokenSprites3D(
  tx: Pick<Db, 'select'>,
  mapId: string,
  consolidated: Change3D[],
): Promise<Change3D[]> {
  const sheetRows = await tx.select({ sprites: spritesheets.sprites })
    .from(spritesheets)
    .innerJoin(maps, eq(maps.adventureId, spritesheets.adventureId))
    .where(and(eq(maps.id, mapId), isNull(spritesheets.supersededBy)));
  const validSpritePaths = new Set(
    sheetRows.flatMap(r => (r.sprites as string[]).filter(p => p !== '')),
  );
  return consolidated.map(ch => {
    if (ch.kind !== 'tokenAdd') return ch;
    const filteredSprites = ch.feature.sprites.filter(s => validSpritePaths.has(s.source));
    if (filteredSprites.length === ch.feature.sprites.length) return ch;
    return { ...ch, feature: { ...ch.feature, sprites: filteredSprites } };
  });
}

/** Fetch base and incremental map changes in parallel. */
export async function fetchMapChanges(db: Db, mapId: string) {
  const [baseRows, incrementalRows] = await Promise.all([
    db.select({ id: mapChanges.id, seq: mapChanges.seq, changes: mapChanges.changes })
      .from(mapChanges)
      .where(and(eq(mapChanges.mapId, mapId), eq(mapChanges.isBase, true)))
      .limit(1),
    db.select({ id: mapChanges.id, seq: mapChanges.seq, changes: mapChanges.changes })
      .from(mapChanges)
      .where(and(eq(mapChanges.mapId, mapId), eq(mapChanges.isBase, false)))
      .orderBy(mapChanges.seq),
  ]);
  return { baseRow: baseRows[0] as { id: string; seq: bigint; changes: unknown } | undefined, incrementalRows };
}

// ─── Map images junction ─────────────────────────────────────────────────────

// The map_images junction materialises "which images are placed on which map"
// so that the image download permission check can authorise adventure members
// without scanning map_changes JSONB at request time.

function extractImagePaths(chs: Change[]): string[] {
  const paths = new Set<string>();
  for (const ch of chs) {
    if (ch.cat === ChangeCategory.Image && ch.ty === ChangeType.Add) {
      const path = ch.feature.image.path;
      if (path) paths.add(path);
    }
  }
  return Array.from(paths);
}

// Accept both the top-level Db and a transaction scope.
type DbOrTx = Pick<Db, 'insert' | 'delete'>;
type MapChangesTx = Pick<Db, 'insert' | 'delete' | 'select' | 'execute'>;

async function syncMapImagesFromChanges(
  tx: DbOrTx,
  mapId: string,
  chs: Change[],
): Promise<void> {
  const paths = extractImagePaths(chs);
  if (paths.length === 0) return;
  await tx.insert(mapImages)
    .values(paths.map(path => ({ mapId, path })))
    .onConflictDoNothing();
}

async function replaceMapImages(
  tx: DbOrTx,
  mapId: string,
  chs: Change[],
): Promise<void> {
  await tx.delete(mapImages).where(eq(mapImages.mapId, mapId));
  const paths = extractImagePaths(chs);
  if (paths.length === 0) return;
  await tx.insert(mapImages).values(paths.map(path => ({ mapId, path })));
}

// ─── Shared auth helper ───────────────────────────────────────────────────────

export async function assertAdventureMember(db: Db, uid: string, adventureId: string): Promise<void> {
  // A soft-deleted adventure is treated as non-existent: this single filter
  // gates every adventure-scoped read (routes + WS subscribe scopes).
  const [row] = await db.select({ ownerId: adventures.ownerId })
    .from(adventures)
    .where(and(eq(adventures.id, adventureId), isNull(adventures.deletedAt)))
    .limit(1);

  if (!row) {
    throwApiError('not-found', 'Adventure not found');
  }
  if (row.ownerId === uid) return;

  const [playerRow] = await db.select({ allowed: adventurePlayers.allowed })
    .from(adventurePlayers)
    .where(and(
      eq(adventurePlayers.adventureId, adventureId),
      eq(adventurePlayers.userId, uid),
      eq(adventurePlayers.allowed, true),
    ))
    .limit(1);

  if (!playerRow) {
    // Return 404 to avoid leaking whether the adventure exists (RFC 9110 §15.5.4)
    throwApiError('not-found', 'Adventure not found');
  }
}

export async function assertAdventureOwner(db: Db, uid: string, adventureId: string): Promise<void> {
  const [row] = await db.select({ ownerId: adventures.ownerId })
    .from(adventures)
    .where(and(eq(adventures.id, adventureId), isNull(adventures.deletedAt)))
    .limit(1);

  if (!row) {
    throwApiError('not-found', 'Adventure not found');
  }
  if (row.ownerId === uid) return;

  // Check if user is at least a member — members get 403 (they know it exists),
  // non-members get 404 to avoid leaking existence
  const [playerRow] = await db.select({ allowed: adventurePlayers.allowed })
    .from(adventurePlayers)
    .where(and(
      eq(adventurePlayers.adventureId, adventureId),
      eq(adventurePlayers.userId, uid),
      eq(adventurePlayers.allowed, true),
    ))
    .limit(1);

  if (playerRow) {
    throwApiError('permission-denied', 'Only the adventure owner can perform this action');
  }
  throwApiError('not-found', 'Adventure not found');
}

// ─── S3 cleanup helpers ──────────────────────────────────────────────────────

// Best-effort batch delete of S3 objects after a successful DB delete. Failures
// are logged at warning level and never thrown — an orphaned S3 object is
// preferable to rolling back a committed DB delete. Note that the DB rows that
// named these paths are already gone by this point, so a failure here is not
// automatically recoverable: the warning log is the only surviving record of
// the leak. For high-stakes lifecycle events (account erasure, ban) use
// auditedDeleteS3 instead, which logs orphans at Error level with re-runnable
// markers.
async function bestEffortDeleteS3(
  storage: IStorage,
  logger: ILogger,
  paths: string[],
  context: string,
): Promise<void> {
  try {
    const { failed } = await storage.deleteMany(paths);
    for (const f of failed) {
      logger.logWarning(`Failed to delete S3 object ${f.path} during ${context}: ${f.message}`);
    }
  } catch (e) {
    logger.logWarning(`S3 batch delete threw during ${context} (paths: ${paths.length})`, e);
  }
}

// S3 cleanup for lifecycle events that must not leave orphans (account
// deletion, account ban). Failures log at Error level with a re-runnable
// ORPHANED_S3_OBJECT marker so an operator can recover by re-running the
// deletion (S3 DELETE is idempotent for missing keys). Never throws: the DB
// rows are already committed.
async function auditedDeleteS3(
  storage: IStorage,
  logger: ILogger,
  paths: string[],
  context: string,
  uid: string,
): Promise<void> {
  if (paths.length === 0) {
    return;
  }
  try {
    const { failed } = await storage.deleteMany(paths);
    for (const f of failed) {
      logger.logError(
        `ORPHANED_S3_OBJECT context=${context} uid=${uid} path=${f.path} — ${f.message}`,
      );
    }
  } catch (e) {
    for (const path of paths) {
      logger.logError(`ORPHANED_S3_OBJECT context=${context} uid=${uid} path=${path}`);
    }
    logger.logError(
      `S3 batch delete threw during ${context} for uid ${uid} ` +
      `(${paths.length} path(s) potentially orphaned)`,
      e,
    );
  }
}

// Quarantine S3 objects: copy each source to its destination, then delete
// the sources. Used by banUser. Per-object copy failures are logged as
// orphan markers and the source is left in place (not deleted) so re-running
// the ban can pick them up. Delete failures of successfully-copied sources
// duplicate the object — still logged as orphans with a distinct phase, but
// not data loss. Never throws.
export async function auditedQuarantineS3(
  storage: IStorage,
  logger: ILogger,
  pairs: Array<{ src: string; dst: string }>,
  context: string,
  uid: string,
): Promise<void> {
  if (pairs.length === 0) {
    return;
  }
  // allSettled so one copy failure doesn't abort the others. Failed copies
  // are dropped from the delete batch — we never delete a source whose copy
  // didn't succeed.
  const copyResults = await Promise.allSettled(
    pairs.map(p => storage.copy(p.src, p.dst)),
  );
  const sourcesToDelete: string[] = [];
  for (let i = 0; i < pairs.length; i++) {
    const r = copyResults[i];
    const p = pairs[i];
    if (r.status === 'fulfilled') {
      sourcesToDelete.push(p.src);
    } else {
      const msg = r.reason instanceof Error ? r.reason.message : String(r.reason);
      logger.logError(
        `ORPHANED_S3_OBJECT context=${context}-copy uid=${uid} path=${p.src} dst=${p.dst} — ${msg}`,
      );
    }
  }
  await auditedDeleteS3(storage, logger, sourcesToDelete, `${context}-delete`, uid);
}

// ─── Adventure ───────────────────────────────────────────────────────────────

export async function createAdventure(
  db: Db,
  uid: string,
  name: string,
  description: string,
): Promise<string> {
  const id = uuidv7();

  await db.transaction(async (tx) => {
    const [user] = await tx.select({ name: users.name, level: users.level })
      .from(users).where(eq(users.id, uid)).limit(1);
    if (!user) {
      throwApiError('permission-denied', 'No profile available');
    }

    const [{ adventureCount }] = await tx
      .select({ adventureCount: count() })
      .from(adventures)
      .where(and(eq(adventures.ownerId, uid), isNull(adventures.deletedAt)));

    const policy = getUserPolicy(user.level as UserLevel);
    if (Number(adventureCount) >= policy.adventures) {
      throwApiError('permission-denied', 'You already have the maximum number of adventures.');
    }

    await tx.insert(adventures).values({ id, name, description, ownerId: uid, imagePath: '' });
    await tx.insert(adventurePlayers).values({
      adventureId: id,
      userId: uid,
      playerName: user.name,
      allowed: true,
      characters: [],
    });
  });

  await notifySafe(notifyAdventuresUser(uid));
  return id;
}

export async function deleteAdventure(
  db: Db,
  storage: IStorage,
  logger: ILogger,
  uid: string,
  adventureId: string,
): Promise<void> {
  const [adventure] = await db.select({ ownerId: adventures.ownerId })
    .from(adventures).where(eq(adventures.id, adventureId)).limit(1);

  if (!adventure) {
    throwApiError('not-found', 'Adventure not found');
  }
  if (adventure.ownerId !== uid) {
    throwApiError('not-found', 'Adventure not found');
  }

  // Capture members + spritesheet ids now: CASCADE wipes the rows, so we need
  // their identities before the delete to notify members and clean up the
  // spritesheet PNGs in S3.
  const [memberRows, sheetRows] = await Promise.all([
    db.select({ userId: adventurePlayers.userId })
      .from(adventurePlayers)
      .where(eq(adventurePlayers.adventureId, adventureId)),
    db.select({ id: spritesheets.id })
      .from(spritesheets)
      .where(eq(spritesheets.adventureId, adventureId)),
  ]);

  // CASCADE handles maps, map_changes, adventure_players, spritesheets, invites
  await db.delete(adventures).where(eq(adventures.id, adventureId));

  await bestEffortDeleteS3(
    storage,
    logger,
    sheetRows.map(r => getSpritePathFromId(r.id)),
    'adventure delete',
  );

  await notifySafe(notifyAdventuresUsers(memberRows.map(r => r.userId)));
}

// ─── User account deletion ───────────────────────────────────────────────────

// Shared by deleteUser and banUser. Removes every reference to `uid` that
// other users' content holds: the user's player rows, their invites, any
// imagePath / map_images / spritesheet entry that points at one of their
// images, and the userId on map_changes (NULLed to preserve history while
// dropping the FK). Returns the set of adventure ids whose spritesheets were
// modified, so the caller can fire spritesheet notifications. Must run
// inside a transaction.
//
// Note: when this runs from banUser, the target's own adventures are
// merely soft-deleted (still present), so the spec-mandated scrub also
// touches them. Their imagePath columns reset to '' and their map_images
// rows are deleted. This is consistent: the underlying S3 objects are
// quarantined, so leaving stale paths in place would point at moved blobs.
export async function scrubUserFootprint(
  tx: DbTransaction,
  uid: string,
  imagePaths: string[],
): Promise<Set<string>> {
  await tx.delete(adventurePlayers).where(eq(adventurePlayers.userId, uid));
  await tx.delete(invites).where(eq(invites.ownerId, uid));

  const affectedSheetAdventureIds = new Set<string>();
  if (imagePaths.length > 0) {
    await tx.update(adventures).set({ imagePath: '' })
      .where(inArray(adventures.imagePath, imagePaths));
    await tx.update(maps).set({ imagePath: '' })
      .where(inArray(maps.imagePath, imagePaths));
    await tx.delete(mapImages).where(inArray(mapImages.path, imagePaths));

    // One indexed lookup for every sheet referencing any of the user's
    // images, rather than a containment query per path. Each `@>` clause is
    // served by the GIN index on `spritesheets.sprites`; the planner
    // BitmapOr's them.
    const pathSet = new Set(imagePaths);
    const sheetRowsToScrub = await tx.select({
      id: spritesheets.id,
      adventureId: spritesheets.adventureId,
      sprites: spritesheets.sprites,
      freeSpaces: spritesheets.freeSpaces,
    })
      .from(spritesheets)
      .where(or(...imagePaths.map(p =>
        sql`${spritesheets.sprites} @> ${JSON.stringify([p])}::jsonb`)));

    for (const row of sheetRowsToScrub) {
      const sprites = row.sprites as string[];
      let freed = 0;
      const newSprites = sprites.map(s => {
        if (pathSet.has(s)) { freed += 1; return ''; }
        return s;
      });
      if (freed === 0) continue;
      await tx.update(spritesheets)
        .set({ sprites: newSprites as unknown as object, freeSpaces: row.freeSpaces + freed })
        .where(eq(spritesheets.id, row.id));
      affectedSheetAdventureIds.add(row.adventureId);
    }
  }

  await tx.update(mapChanges).set({ userId: null }).where(eq(mapChanges.userId, uid));
  return affectedSheetAdventureIds;
}

export async function deleteUser(
  db: Db,
  storage: IStorage,
  logger: ILogger,
  uid: string,
): Promise<void> {
  // Pre-transaction snapshots: we need recipient ids and S3 paths after the
  // rows are gone, so capture them before the DELETE runs. Spritesheets are
  // captured so we can clean up their PNGs after CASCADE wipes the rows when
  // the user's adventures are deleted.
  const [imageRows, sheetRows, coMemberRows, otherAdventureRows] = await Promise.all([
    db.select({ path: images.path })
      .from(images).where(eq(images.userId, uid)),
    db.select({ id: spritesheets.id })
      .from(spritesheets)
      .innerJoin(adventures, eq(adventures.id, spritesheets.adventureId))
      .where(eq(adventures.ownerId, uid)),
    db.select({ userId: adventurePlayers.userId })
      .from(adventurePlayers)
      .innerJoin(adventures, eq(adventures.id, adventurePlayers.adventureId))
      .where(eq(adventures.ownerId, uid)),
    db.select({ adventureId: adventurePlayers.adventureId })
      .from(adventurePlayers).where(eq(adventurePlayers.userId, uid)),
  ]);
  const imagePaths = imageRows.map(r => r.path);
  const sheetPaths = sheetRows.map(r => getSpritePathFromId(r.id));
  const coMemberIds = Array.from(new Set(coMemberRows.map(r => r.userId)));
  const otherAdventureIds = otherAdventureRows.map(r => r.adventureId);

  const affectedSheetAdventureIds = await db.transaction(async (tx) => {
    await tx.delete(adventures).where(eq(adventures.ownerId, uid));
    const affected = await scrubUserFootprint(tx, uid, imagePaths);
    await tx.delete(users).where(eq(users.id, uid));
    return affected;
  });

  await auditedDeleteS3(storage, logger, [...imagePaths, ...sheetPaths], 'user-delete', uid);

  await notifySafe(
    notifyAdventuresUsers(coMemberIds),
    ...otherAdventureIds.map(id => notifyAdventurePlayers(id)),
    ...Array.from(affectedSheetAdventureIds).map(id => notifyAdventureSpritesheets(id)),
  );
}

// ─── Maps ────────────────────────────────────────────────────────────────────

export async function createMap(
  db: Db,
  uid: string,
  adventureId: string,
  name: string,
  description: string,
  ty: MapType,
  ffa: boolean,
  enableGroupVision: boolean,
  options3d?: unknown,
): Promise<string> {
  if (!isValidMapType(ty)) {
    throwApiError('invalid-argument', 'Invalid map type');
  }

  let validatedOptions3d: IMapOptions3D | null = null;
  if (is3DMapType(ty)) {
    if (options3d === undefined || options3d === null) {
      validatedOptions3d = { ...defaultMapOptions3D };
    } else {
      const parsed = validateMapOptions3D(options3d);
      if (parsed === null) {
        throwApiError('invalid-argument', 'Invalid options3d');
      }
      validatedOptions3d = parsed;
    }
  } else if (options3d !== undefined && options3d !== null) {
    throwApiError('invalid-argument', 'options3d is only valid for 3D maps');
  }

  const id = uuidv7();

  await db.transaction(async (tx) => {
    const [adventure] = await tx.select({ ownerId: adventures.ownerId })
      .from(adventures)
      .where(and(eq(adventures.id, adventureId), isNull(adventures.deletedAt)))
      .limit(1);
    if (!adventure) {
      throwApiError('not-found', 'Adventure not found');
    }
    if (adventure.ownerId !== uid) {
      throwApiError('not-found', 'Adventure not found');
    }

    const [user] = await tx.select({ level: users.level })
      .from(users).where(eq(users.id, uid)).limit(1);
    if (!user) {
      throwApiError('permission-denied', 'No profile available');
    }

    const [{ mapCount }] = await tx
      .select({ mapCount: count() })
      .from(maps)
      .where(and(eq(maps.adventureId, adventureId), isNull(maps.deletedAt)));

    const policy = getUserPolicy(user.level as UserLevel);
    if (Number(mapCount) >= policy.maps) {
      throwApiError('permission-denied', 'You already have the maximum number of maps in this adventure.');
    }

    await tx.insert(maps).values({
      id,
      adventureId,
      name,
      description,
      ty,
      ffa,
      enableGroupVision,
      imagePath: '',
      options3d: validatedOptions3d,
    });
  });

  await notifySafe(notifyAdventureDetail(adventureId));
  return id;
}

export async function cloneMap(
  db: Db,
  uid: string,
  adventureId: string,
  mapId: string,
  name: string,
  description: string,
): Promise<string> {
  const [mapResult, adventureResult] = await Promise.all([
    db.select().from(maps)
      .where(and(
        eq(maps.id, mapId),
        eq(maps.adventureId, adventureId),
        isNull(maps.deletedAt),
      )).limit(1),
    db.select({ name: adventures.name, ownerId: adventures.ownerId })
      .from(adventures)
      .where(and(eq(adventures.id, adventureId), isNull(adventures.deletedAt)))
      .limit(1),
  ]);

  const [existingMap] = mapResult;
  if (!existingMap) {
    throwApiError('not-found', 'Existing map not found.');
  }

  const [adventure] = adventureResult;
  if (!adventure) {
    throwApiError('not-found', 'Adventure not found');
  }
  // Authorise BEFORE any side-effecting work. The route's assertAdventureMember
  // gate lets non-owner members in; consolidateMapChanges writes a base row and
  // broadcasts NOTIFY, so the owner check must precede it.
  if (adventure.ownerId !== uid) {
    throwApiError('not-found', 'Adventure not found');
  }

  const is3D = is3DMapType(existingMap.ty);
  const clonedOptions3d: IMapOptions3D | null = is3D
    ? normalizeMapOptions3D(existingMap.options3d)
    : null;

  const mapRecord: IMap = {
    adventureName: adventure.name,
    name: existingMap.name,
    description: existingMap.description,
    ty: existingMap.ty as MapType,
    ffa: existingMap.ffa,
    enableGroupVision: existingMap.enableGroupVision,
    imagePath: existingMap.imagePath,
    owner: adventure.ownerId,
    ...(clonedOptions3d ? { options3d: clonedOptions3d } : {}),
  };

  // Consolidate the source map to get a clean base state
  const baseChange = await consolidateMapChanges(db, uid, adventureId, mapId, mapRecord, false);

  const id = uuidv7();

  await db.transaction(async (tx) => {
    const [user] = await tx.select({ level: users.level })
      .from(users).where(eq(users.id, uid)).limit(1);
    if (!user) {
      throwApiError('permission-denied', 'No profile available');
    }

    if (adventure.ownerId !== uid) {
      throwApiError('not-found', 'Adventure not found');
    }

    const [{ mapCount }] = await tx
      .select({ mapCount: count() })
      .from(maps)
      .where(and(eq(maps.adventureId, adventureId), isNull(maps.deletedAt)));

    const policy = getUserPolicy(user.level as UserLevel);
    if (Number(mapCount) >= policy.maps) {
      throwApiError('permission-denied', 'You already have the maximum number of maps in this adventure.');
    }

    await tx.insert(maps).values({
      id,
      adventureId,
      name,
      description,
      ty: existingMap.ty,
      ffa: existingMap.ffa,
      enableGroupVision: existingMap.enableGroupVision,
      imagePath: existingMap.imagePath,
      options3d: clonedOptions3d,
    });

    // Copy the consolidated base state to the new map
    if (baseChange !== undefined) {
      await tx.insert(mapChanges).values({
        id: uuidv7(),
        mapId: id,
        changes: baseChange as unknown as object,
        isBase: true,
        resync: baseChange.resync ?? false,
        userId: uid,
      });
      if (!is3D) {
        await syncMapImagesFromChanges(tx, id, (baseChange as Changes).chs);
      }
    }
  });

  await notifySafe(notifyAdventureDetail(adventureId));
  return id;
}

function toUserLevel(level: string): UserLevel {
  if (level === UserLevel.Higher) return UserLevel.Higher;
  if (level === UserLevel.Admin) return UserLevel.Admin;
  if (level !== UserLevel.Basic) {
    serverLogger.logWarning(`Unknown user level "${level}"; falling back to basic`);
  }
  return UserLevel.Basic;
}

export async function exportMap(
  db: Db,
  uid: string,
  adventureId: string,
  mapId: string,
): Promise<IMapExportFile> {
  if (!UUID_RE.test(adventureId) || !UUID_RE.test(mapId)) {
    throwApiError('not-found', 'Map not found');
  }

  const [mapResult, adventureResult] = await Promise.all([
    db.select().from(maps)
      .where(and(
        eq(maps.id, mapId),
        eq(maps.adventureId, adventureId),
        isNull(maps.deletedAt),
      )).limit(1),
    db.select({ name: adventures.name, ownerId: adventures.ownerId })
      .from(adventures)
      .where(and(eq(adventures.id, adventureId), isNull(adventures.deletedAt)))
      .limit(1),
  ]);

  const [existingMap] = mapResult;
  if (!existingMap) {
    throwApiError('not-found', 'Map not found');
  }

  const [adventure] = adventureResult;
  // Authorise BEFORE consolidating: consolidateMapChanges writes a base row and
  // broadcasts NOTIFY, so the owner check must precede it.
  if (!adventure || adventure.ownerId !== uid) {
    throwApiError('not-found', 'Adventure not found');
  }

  if (!isValidMapType(existingMap.ty)) {
    serverLogger.logError(`Map ${mapId} has invalid map type "${existingMap.ty}"`);
    throwApiError('internal', 'Invalid map type');
  }

  const is3D = is3DMapType(existingMap.ty);
  const options3d: IMapOptions3D | undefined = is3D
    ? normalizeMapOptions3D(existingMap.options3d)
    : undefined;

  const mapRecord: IMap = {
    adventureName: adventure.name,
    name: existingMap.name,
    description: existingMap.description,
    ty: existingMap.ty,
    ffa: existingMap.ffa,
    enableGroupVision: existingMap.enableGroupVision,
    imagePath: existingMap.imagePath,
    owner: adventure.ownerId,
    ...(options3d ? { options3d } : {}),
  };

  const baseChange = await consolidateMapChanges(db, uid, adventureId, mapId, mapRecord, false, undefined, true);

  let chs: Change[] | Change3D[];
  if (baseChange === undefined) {
    chs = [];
  } else if (isChanges3D(baseChange)) {
    chs = stripChanges3DForExport(baseChange.chs).chs;
  } else {
    chs = stripChangesForExport(baseChange.chs).chs;
  }

  return {
    format: MAP_EXPORT_FORMAT,
    version: MAP_EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
    map: {
      name: existingMap.name,
      description: existingMap.description,
      ty: existingMap.ty,
      ffa: existingMap.ffa,
      enableGroupVision: existingMap.enableGroupVision,
      ...(options3d ? { options3d } : {}),
    },
    chs,
  };
}

export async function importMap(
  db: Db,
  uid: string,
  adventureId: string,
  file: unknown,
  name: string | undefined,
  description: string | undefined,
): Promise<{ id: string; skipped: number }> {
  if (!UUID_RE.test(adventureId)) {
    throwApiError('not-found', 'Adventure not found');
  }

  const [adventure] = await db.select({ ownerId: adventures.ownerId })
    .from(adventures)
    .where(and(eq(adventures.id, adventureId), isNull(adventures.deletedAt)))
    .limit(1);
  if (!adventure || adventure.ownerId !== uid) {
    throwApiError('not-found', 'Adventure not found');
  }

  const [user] = await db.select({ level: users.level })
    .from(users)
    .where(eq(users.id, uid))
    .limit(1);
  if (!user) {
    throwApiError('permission-denied', 'No profile available');
  }

  const policy = getUserPolicy(toUserLevel(user.level));
  const prepared = prepareMapImport(file, policy, uid);
  if (!prepared.ok) {
    throwApiError('invalid-argument', prepared.error);
  }

  const imported = prepared.value;
  const finalName = name !== undefined ? name : imported.map.name;
  const finalDescription = description !== undefined ? description : imported.map.description;

  if (!isNonEmptyString(finalName, MAX_MAP_NAME_LENGTH)) {
    throwApiError('invalid-argument', `Map name must be a non-empty string of at most ${MAX_MAP_NAME_LENGTH} characters`);
  }
  if (!isBoundedString(finalDescription, MAX_MAP_DESCRIPTION_LENGTH)) {
    throwApiError('invalid-argument', `Map description must be a string of at most ${MAX_MAP_DESCRIPTION_LENGTH} characters`);
  }

  const id = uuidv7();
  const options3d: IMapOptions3D | null = imported.kind === '3d'
    ? (imported.map.options3d ?? { ...defaultMapOptions3D })
    : null;

  await db.transaction(async (tx) => {
    const [txAdventure] = await tx.select({ ownerId: adventures.ownerId })
      .from(adventures)
      .where(and(eq(adventures.id, adventureId), isNull(adventures.deletedAt)))
      .limit(1);
    if (!txAdventure || txAdventure.ownerId !== uid) {
      throwApiError('not-found', 'Adventure not found');
    }

    const [txUser] = await tx.select({ level: users.level })
      .from(users)
      .where(eq(users.id, uid))
      .limit(1);
    if (!txUser) {
      throwApiError('permission-denied', 'No profile available');
    }

    const [{ mapCount }] = await tx
      .select({ mapCount: count() })
      .from(maps)
      .where(and(eq(maps.adventureId, adventureId), isNull(maps.deletedAt)));

    const txPolicy = getUserPolicy(toUserLevel(txUser.level));
    if (imported.chs.length > txPolicy.objects) {
      throwApiError('invalid-argument', `Map exceeds object limit (${txPolicy.objects})`);
    }
    if (Number(mapCount) >= txPolicy.maps) {
      throwApiError('permission-denied', 'You already have the maximum number of maps in this adventure.');
    }

    await tx.insert(maps).values({
      id,
      adventureId,
      name: finalName,
      description: finalDescription,
      ty: imported.map.ty,
      ffa: imported.map.ffa,
      enableGroupVision: imported.map.enableGroupVision,
      imagePath: '',
      options3d,
    });

    if (imported.kind === '3d') {
      const baseChange: Changes3D = {
        v: CHANGES_3D_VERSION,
        chs: imported.chs,
        incremental: false,
        resync: false,
        user: uid,
      };
      await tx.insert(mapChanges).values({
        id: uuidv7(),
        mapId: id,
        changes: baseChange,
        isBase: true,
        resync: false,
        userId: uid,
      });
    } else {
      const baseChange: Changes = {
        chs: imported.chs,
        incremental: false,
        resync: false,
        user: uid,
      };
      await tx.insert(mapChanges).values({
        id: uuidv7(),
        mapId: id,
        changes: baseChange,
        isBase: true,
        resync: false,
        userId: uid,
      });
      await syncMapImagesFromChanges(tx, id, imported.chs);
    }
  });

  await notifySafe(notifyAdventureDetail(adventureId));
  return { id, skipped: imported.skipped };
}

// ─── Consolidation ───────────────────────────────────────────────────────────

interface ConsolidateResult {
  baseChange: Changes | Changes3D | undefined;
  isNew: boolean;
  lockContended?: boolean;
}

async function tryConsolidateMapChanges3D(
  db: Db,
  uid: string,
  mapId: string,
  m: IMap,
  ty: MapType3D,
  resync: boolean,
): Promise<ConsolidateResult> {
  const txResult = await db.transaction(async (tx): Promise<ConsolidateResult & { notifyInfo?: { id: string; seq: string } }> => {
    const lockRows = await tx.execute(
      sql`SELECT pg_try_advisory_xact_lock(hashtext(${mapId})) AS acquired`,
    );
    const acquired = (lockRows.rows[0] as { acquired: boolean }).acquired;
    if (!acquired) return { baseChange: undefined, isNew: false, lockContended: true };

    // Read options3d inside the locked transaction so consolidation always uses
    // the authoritative committed map options.
    const [freshMapRow] = await tx.select({ options3d: maps.options3d })
      .from(maps)
      .where(eq(maps.id, mapId))
      .limit(1);
    const options3d = normalizeMapOptions3D(freshMapRow?.options3d ?? m.options3d);
    const mapForReplay: IMap = { ...m, options3d };

    const baseRows = await tx.select({ id: mapChanges.id, seq: mapChanges.seq, changes: mapChanges.changes })
      .from(mapChanges)
      .where(and(eq(mapChanges.mapId, mapId), eq(mapChanges.isBase, true)))
      .limit(1);
    const baseRow = baseRows[0];
    let baseChange: Changes3D | undefined;
    let isResync = resync;

    if (baseRow) {
      const parsedBase = validateChanges3D(ty, baseRow.changes);
      if (!parsedBase.ok) {
        serverLogger.logError(
          `Aborting 3D consolidation for map ${mapId}: invalid persisted base row (${parsedBase.error})`,
        );
        throwApiError('internal', 'Corrupted or unsupported 3D map base state');
      }
      baseChange = parsedBase.value;
    }

    const incrementalRows = await tx.select({ id: mapChanges.id, changes: mapChanges.changes })
      .from(mapChanges)
      .where(and(eq(mapChanges.mapId, mapId), eq(mapChanges.isBase, false)))
      .orderBy(mapChanges.seq)
      .limit(499);

    if (incrementalRows.length === 0) {
      return { baseChange, isNew: false };
    }

    const [user] = await tx.select({ level: users.level })
      .from(users).where(eq(users.id, m.owner)).limit(1);
    const ownerPolicy = getUserPolicy((user?.level ?? 'basic') as UserLevel);

    // Load the already-persisted base state BEFORE attaching ownerPolicy so a
    // subsequent tier demotion never rolls back existing objects and wipes the map.
    const tracker = new SimpleChangeTracker3D(ty, options3d, undefined);

    if (baseChange !== undefined) {
      const baseOk = trackChanges3D(mapForReplay, tracker, baseChange.chs, baseChange.user);
      if (!baseOk) {
        serverLogger.logError(
          `Aborting 3D consolidation for map ${mapId}: failed to replay persisted base state`,
        );
        throwApiError('internal', 'Failed to replay 3D map base state');
      }
    }

    tracker.setUserPolicy(ownerPolicy);

    for (const row of incrementalRows) {
      const parsed = validateChanges3D(ty, row.changes);
      if (!parsed.ok) {
        serverLogger.logWarning(
          `Skipping invalid 3D incremental change row ${row.id} on map ${mapId}: ${parsed.error}`,
        );
        isResync = true;
        continue;
      }
      const success = trackChanges3D(mapForReplay, tracker, parsed.value.chs, parsed.value.user);
      if (success === false) {
        isResync = true;
      }
    }

    const consolidated: Change3D[] = tracker.getConsolidated();
    const hasTokenSprites = consolidated.some(
      ch => ch.kind === 'tokenAdd' && ch.feature.sprites.length > 0,
    );
    const reconciled: Change3D[] = hasTokenSprites
      ? await reconcileTokenSprites3D(tx, mapId, consolidated)
      : consolidated;

    const newBaseChange: Changes3D = {
      v: CHANGES_3D_VERSION,
      chs: reconciled,
      incremental: false,
      user: m.owner,
      resync: isResync,
    };

    let returning: { id: string; seq: bigint }[];
    if (baseRow) {
      returning = await tx.update(mapChanges)
        .set({ changes: newBaseChange as unknown as object, resync: isResync, userId: uid })
        .where(eq(mapChanges.id, baseRow.id))
        .returning({ id: mapChanges.id, seq: mapChanges.seq });
    } else {
      returning = await tx.insert(mapChanges).values({
        id: uuidv7(),
        mapId,
        changes: newBaseChange as unknown as object,
        isBase: true,
        resync: isResync,
        userId: uid,
      }).returning({ id: mapChanges.id, seq: mapChanges.seq });
    }

    const returnedRow = returning[0];
    if (!returnedRow) throwApiError('internal', 'Failed to write consolidated base change');

    const ids = incrementalRows.map(r => r.id);
    await tx.delete(mapChanges).where(inArray(mapChanges.id, ids));

    return { baseChange: newBaseChange, isNew: true, notifyInfo: { id: returnedRow.id, seq: returnedRow.seq.toString() } };
  });

  const { notifyInfo, baseChange, isNew, lockContended } = txResult;
  if (notifyInfo) {
    await notifySafe(notifyMapChange(mapId, notifyInfo.id, notifyInfo.seq));
  }

  return { baseChange, isNew, lockContended };
}

async function tryConsolidateMapChanges(
  db: Db,
  uid: string,
  mapId: string,
  m: IMap,
  resync: boolean,
  syncChanges?: (tokenDict: ITokenDictionary) => void,
): Promise<ConsolidateResult> {
  if (is3DMapType(m.ty)) {
    return tryConsolidateMapChanges3D(db, uid, mapId, m, m.ty, resync);
  }
  const converter = createChangesConverter();

  // All reads and writes happen inside a single transaction. The exclusive
  // advisory lock (acquired first, released on commit) prevents concurrent
  // writes from getting a seq lower than the new base's seq, which would
  // strand those incrementals on connected clients.
  const txResult = await db.transaction(async (tx): Promise<ConsolidateResult & { notifyInfo?: { id: string; seq: string } }> => {
    const lockRows = await tx.execute(
      sql`SELECT pg_try_advisory_xact_lock(hashtext(${mapId})) AS acquired`,
    );
    const acquired = (lockRows.rows[0] as { acquired: boolean }).acquired;
    if (!acquired) return { baseChange: undefined, isNew: false, lockContended: true };

    const baseRows = await tx.select({ id: mapChanges.id, seq: mapChanges.seq, changes: mapChanges.changes })
      .from(mapChanges)
      .where(and(eq(mapChanges.mapId, mapId), eq(mapChanges.isBase, true)))
      .limit(1);
    const baseRow = baseRows[0];
    const baseChange: Changes | undefined = baseRow
      ? converter.convert(baseRow.changes as Record<string, unknown>)
      : undefined;

    // Fetch up to 499 incremental changes ordered by seq
    const incrementalRows = await tx.select({ id: mapChanges.id, changes: mapChanges.changes })
      .from(mapChanges)
      .where(and(eq(mapChanges.mapId, mapId), eq(mapChanges.isBase, false)))
      .orderBy(mapChanges.seq)
      .limit(499);

    if (incrementalRows.length === 0) {
      return { baseChange, isNew: false };
    }

    const [user] = await tx.select({ level: users.level })
      .from(users).where(eq(users.id, m.owner)).limit(1);
    const ownerPolicy = getUserPolicy((user?.level ?? 'basic') as UserLevel);

    const { tracker, tokens: tokenDict } = buildMapChangeTracker(m, ownerPolicy);

    if (baseChange !== undefined) {
      trackChanges(m, tracker, baseChange.chs, baseChange.user);
    }

    let isResync = resync;
    for (const row of incrementalRows) {
      const ch = converter.convert(row.changes as Record<string, unknown>);
      const success = trackChanges(m, tracker, ch.chs, ch.user);
      if (success === false) {
        isResync = true;
      }
    }

    syncChanges?.(tokenDict);
    const consolidated: Change[] = tracker.getConsolidated();

    // Belt-and-braces against the `scrubMapSpriteReferences` race: a concurrent
    // TokenMove between the scrub's read and write can leave a token still
    // referencing a sprite path that's been removed from every spritesheet.
    // Skip the work entirely when no consolidated token carries any sprites.
    const hasTokenSprites = consolidated.some(
      ch => ch.cat === ChangeCategory.Token && ch.ty === ChangeType.Add && ch.feature.sprites.length > 0,
    );
    const reconciled: Change[] = hasTokenSprites
      ? await reconcileTokenSprites(tx, mapId, consolidated)
      : consolidated;

    // Use the adventure owner as the consolidated-state author — the base change
    // contains all users' changes merged together, and trackChanges enforces
    // ownership (e.g. only the owner can edit areas). Using the consolidator's UID
    // would cause trackChange to reject owner-only operations when a player triggers
    // consolidation.
    const newBaseChange: Changes = {
      chs: reconciled,
      incremental: false,
      user: m.owner,
      resync: isResync,
    };

    let returning: { id: string; seq: bigint }[];
    if (baseRow) {
      returning = await tx.update(mapChanges)
        .set({ changes: newBaseChange as unknown as object, resync: isResync, userId: uid })
        .where(eq(mapChanges.id, baseRow.id))
        .returning({ id: mapChanges.id, seq: mapChanges.seq });
    } else {
      // First consolidation: fresh UUID, not the map ID.
      returning = await tx.insert(mapChanges).values({
        id: uuidv7(),
        mapId,
        changes: newBaseChange as unknown as object,
        isBase: true,
        resync: isResync,
        userId: uid,
      }).returning({ id: mapChanges.id, seq: mapChanges.seq });
    }

    const returnedRow = returning[0];
    if (!returnedRow) throwApiError('internal', 'Failed to write consolidated base change');

    // Delete the processed incremental rows
    const ids = incrementalRows.map(r => r.id);
    await tx.delete(mapChanges).where(inArray(mapChanges.id, ids));

    // Rebuild the map_images junction to match the new consolidated base.
    // Images that were added but then removed between consolidations drop
    // out here, which revokes access for non-owners.
    await replaceMapImages(tx, mapId, consolidated);

    return { baseChange: newBaseChange, isNew: true, notifyInfo: { id: returnedRow.id, seq: returnedRow.seq.toString() } };
  });

  const { notifyInfo, baseChange, isNew, lockContended } = txResult;
  if (notifyInfo) {
    await notifySafe(notifyMapChange(mapId, notifyInfo.id, notifyInfo.seq));
  }

  return { baseChange, isNew, lockContended };
}

export async function consolidateMapChanges(
  db: Db,
  uid: string,
  adventureId: string,
  mapId: string,
  m: IMap,
  resync: boolean,
  syncChanges?: (tokenDict: ITokenDictionary) => void,
  throwOnLockContention = false,
): Promise<Changes | Changes3D | undefined> {
  const maxIterations = 20;
  for (let i = 0; i < maxIterations; ++i) {
    const result = await tryConsolidateMapChanges(db, uid, mapId, m, resync, syncChanges);
    if (result.lockContended) {
      if (throwOnLockContention) {
        throwApiError('resource-exhausted', 'Map is currently being consolidated; please try again');
      }
      return undefined;
    }
    if (!result.isNew) {
      return result.baseChange;
    }
  }
  throwApiError('resource-exhausted', `Map ${mapId} consolidation did not converge after ${maxIterations} iterations`);
}

export async function deleteMap(db: Db, uid: string, adventureId: string, mapId: string): Promise<void> {
  const [adventure] = await db.select({ ownerId: adventures.ownerId })
    .from(adventures)
    .where(and(eq(adventures.id, adventureId), isNull(adventures.deletedAt)))
    .limit(1);
  if (!adventure) {
    throwApiError('not-found', 'Adventure not found');
  }
  if (adventure.ownerId !== uid) {
    throwApiError('not-found', 'Adventure not found');
  }

  // A soft-deleted map is gone for every purpose except admin views — refuse
  // the delete explicitly so the caller doesn't get a silent 204 + spurious
  // notifyAdventureDetail.
  const [mapRow] = await db.select({ id: maps.id })
    .from(maps)
    .where(and(eq(maps.id, mapId), eq(maps.adventureId, adventureId), isNull(maps.deletedAt)))
    .limit(1);
  if (!mapRow) {
    throwApiError('not-found', 'Map not found');
  }

  // CASCADE handles map_changes and map_images. No S3 cleanup here: every
  // image referenced by a map (background, placed images, token sprites) is a
  // user-owned object in the images table that survives the map and is only
  // collected when the user is deleted.
  await db.delete(maps).where(and(
    eq(maps.id, mapId),
    eq(maps.adventureId, adventureId),
    isNull(maps.deletedAt),
  ));

  await notifySafe(notifyAdventureDetail(adventureId));
}

// ─── Invites ─────────────────────────────────────────────────────────────────

export async function inviteToAdventure(
  db: Db,
  uid: string,
  adventureId: string,
  policy: IInviteExpiryPolicy = defaultInviteExpiryPolicy,
): Promise<string> {
  const [adventure] = await db.select({ ownerId: adventures.ownerId })
    .from(adventures)
    .where(and(eq(adventures.id, adventureId), isNull(adventures.deletedAt)))
    .limit(1);
  if (!adventure) {
    throwApiError('not-found', 'Adventure not found');
  }
  if (adventure.ownerId !== uid) {
    throwApiError('not-found', 'Adventure not found');
  }

  // Return a valid existing invite if one exists and is within the recreate window
  const recreateCutoff = dayjs().subtract(policy.recreate, policy.timeUnit as dayjs.ManipulateType).toDate();
  const existingInvites = await db.select({ id: invites.id, createdAt: invites.createdAt })
    .from(invites)
    .where(and(eq(invites.adventureId, adventureId), gt(invites.expiresAt, new Date())))
    .orderBy(sql`${invites.createdAt} DESC`)
    .limit(1);

  if (existingInvites.length > 0) {
    const inv = existingInvites[0];
    if (inv.createdAt >= recreateCutoff) {
      return inv.id;
    }
  }

  // Create a new invite
  const id = uuidv7();
  const now = dayjs();
  await db.insert(invites).values({
    id,
    adventureId,
    ownerId: uid,
    expiresAt: now.add(policy.expiry, policy.timeUnit as dayjs.ManipulateType).toDate(),
    deleteAt: now.add(policy.deletion, policy.timeUnit as dayjs.ManipulateType).toDate(),
  });

  return id;
}

// ─── Adventure updates ────────────────────────────────────────────────────────

export async function updateAdventure(
  db: Db,
  uid: string,
  adventureId: string,
  fields: { name?: string; description?: string; imagePath?: string },
): Promise<void> {
  await assertAdventureOwner(db, uid, adventureId);
  if (Object.keys(fields).length === 0) return;
  await db.update(adventures)
    .set(fields)
    .where(eq(adventures.id, adventureId));

  const memberRows = await db.select({ userId: adventurePlayers.userId })
    .from(adventurePlayers)
    .where(eq(adventurePlayers.adventureId, adventureId));
  await notifySafe(
    notifyAdventuresUsers(memberRows.map(r => r.userId)),
    notifyAdventurePlayers(adventureId),
    notifyAdventureDetail(adventureId),
  );
}

export async function updateMap(
  db: Db,
  uid: string,
  adventureId: string,
  mapId: string,
  fields: {
    name?: string;
    description?: string;
    imagePath?: string;
    ffa?: boolean;
    enableGroupVision?: boolean;
    options3d?: unknown;
  },
): Promise<void> {
  await assertAdventureOwner(db, uid, adventureId);
  // A soft-deleted map within a live adventure is gone for every purpose
  // except admin views — refuse the mutation explicitly so the caller doesn't
  // get a silent 204 + spurious NOTIFY.
  const [mapRow] = await db.select({
    id: maps.id,
    ty: maps.ty,
    options3d: maps.options3d,
  })
    .from(maps)
    .where(and(eq(maps.id, mapId), eq(maps.adventureId, adventureId), isNull(maps.deletedAt)))
    .limit(1);
  if (!mapRow) {
    throwApiError('not-found', 'Map not found');
  }

  const updateValues: {
    name?: string;
    description?: string;
    imagePath?: string;
    ffa?: boolean;
    enableGroupVision?: boolean;
    options3d?: IMapOptions3D;
  } = {};
  if (fields.name !== undefined) updateValues.name = fields.name;
  if (fields.description !== undefined) updateValues.description = fields.description;
  if (fields.imagePath !== undefined) updateValues.imagePath = fields.imagePath;
  if (fields.ffa !== undefined) updateValues.ffa = fields.ffa;
  if (fields.enableGroupVision !== undefined) updateValues.enableGroupVision = fields.enableGroupVision;

  if (fields.options3d !== undefined) {
    if (!is3DMapType(mapRow.ty)) {
      throwApiError('invalid-argument', 'options3d is only valid for 3D maps');
    }
    const patch = validateMapOptions3DPatch(fields.options3d);
    if (patch === null) {
      throwApiError('invalid-argument', 'Invalid options3d');
    }
    const current = normalizeMapOptions3D(mapRow.options3d);
    // `defaultFloor` defines whether Y=0 faces exist implicitly and whether
    // `absent` hole overrides are valid; flipping it post-creation would
    // invalidate persisted holes or straddling tall tokens.
    if (patch.defaultFloor !== undefined && patch.defaultFloor !== current.defaultFloor) {
      throwApiError('invalid-argument', 'defaultFloor cannot be changed after map creation');
    }
    const nextOptions: IMapOptions3D = { ...current, ...patch };
    if (Object.keys(patch).length > 0 && nextOptions.defaultFloor !== current.defaultFloor) {
      updateValues.options3d = nextOptions;
    }
  }

  if (Object.keys(updateValues).length === 0) return;
  await db.update(maps)
    .set(updateValues)
    .where(and(eq(maps.id, mapId), eq(maps.adventureId, adventureId), isNull(maps.deletedAt)));

  await notifySafe(notifyAdventureDetail(adventureId));
}

export async function updatePlayer(
  db: Db,
  uid: string,
  adventureId: string,
  playerId: string,
  fields: { allowed?: boolean; characters?: ICharacter[] },
): Promise<void> {
  if (Object.keys(fields).length === 0) return;

  // Players can update their own characters; only the owner can change `allowed`
  if (uid === playerId && fields.allowed === undefined) {
    await assertAdventureMember(db, uid, adventureId);
  } else {
    await assertAdventureOwner(db, uid, adventureId);
  }

  await db.update(adventurePlayers)
    .set(fields)
    .where(and(
      eq(adventurePlayers.adventureId, adventureId),
      eq(adventurePlayers.userId, playerId),
    ));

  await notifySafe(
    notifyAdventurePlayers(adventureId),
    notifyAdventuresUser(playerId),
  );
}

// FOR UPDATE on the adventurePlayers row serialises concurrent edits on
// the same player; without it, two concurrent character upserts both read
// the pre-change array and the second write loses one of the characters.
export async function upsertCharacter(
  db: Db,
  uid: string,
  adventureId: string,
  playerId: string,
  character: ICharacter,
): Promise<void> {
  // Players can edit their own characters; the owner can edit anyone's.
  if (uid === playerId) {
    await assertAdventureMember(db, uid, adventureId);
  } else {
    await assertAdventureOwner(db, uid, adventureId);
  }

  await db.transaction(async (tx) => {
    const [row] = await tx.select({ characters: adventurePlayers.characters })
      .from(adventurePlayers)
      .where(and(
        eq(adventurePlayers.adventureId, adventureId),
        eq(adventurePlayers.userId, playerId),
      ))
      .for('update')
      .limit(1);
    if (!row) {
      throwApiError('not-found', 'Player not found');
    }

    const existing = (row.characters as ICharacter[]) ?? [];
    const idx = existing.findIndex(c => c.id === character.id);
    const next = idx >= 0
      ? existing.map((c, i) => i === idx ? { ...c, ...character } : c)
      : [...existing, character];

    await tx.update(adventurePlayers)
      .set({ characters: next as unknown as object })
      .where(and(
        eq(adventurePlayers.adventureId, adventureId),
        eq(adventurePlayers.userId, playerId),
      ));
  });

  await notifySafe(
    notifyAdventurePlayers(adventureId),
    notifyAdventuresUser(playerId),
  );
}

// Same FOR-UPDATE pattern as upsertCharacter. No-op (still 204) when the
// character isn't present so DELETE is idempotent.
export async function removeCharacter(
  db: Db,
  uid: string,
  adventureId: string,
  playerId: string,
  characterId: string,
): Promise<void> {
  if (uid === playerId) {
    await assertAdventureMember(db, uid, adventureId);
  } else {
    await assertAdventureOwner(db, uid, adventureId);
  }

  const changed = await db.transaction(async (tx) => {
    const [row] = await tx.select({ characters: adventurePlayers.characters })
      .from(adventurePlayers)
      .where(and(
        eq(adventurePlayers.adventureId, adventureId),
        eq(adventurePlayers.userId, playerId),
      ))
      .for('update')
      .limit(1);
    if (!row) {
      throwApiError('not-found', 'Player not found');
    }

    const existing = (row.characters as ICharacter[]) ?? [];
    const next = existing.filter(c => c.id !== characterId);
    if (next.length === existing.length) return false;

    await tx.update(adventurePlayers)
      .set({ characters: next as unknown as object })
      .where(and(
        eq(adventurePlayers.adventureId, adventureId),
        eq(adventurePlayers.userId, playerId),
      ));
    return true;
  });

  if (!changed) return;

  await notifySafe(
    notifyAdventurePlayers(adventureId),
    notifyAdventuresUser(playerId),
  );
}

export async function leaveAdventure(db: Db, uid: string, adventureId: string): Promise<void> {
  const [row] = await db.select({ ownerId: adventures.ownerId })
    .from(adventures)
    .where(eq(adventures.id, adventureId))
    .limit(1);
  if (!row) {
    throwApiError('not-found', 'Adventure not found');
  }
  if (row.ownerId === uid) {
    throwApiError('permission-denied', 'The owner cannot leave their own adventure');
  }
  await db.delete(adventurePlayers)
    .where(and(
      eq(adventurePlayers.adventureId, adventureId),
      eq(adventurePlayers.userId, uid),
    ));

  await notifySafe(
    notifyAdventurePlayers(adventureId),
    notifyAdventuresUser(uid),
  );
}

// ─── Map changes ─────────────────────────────────────────────────────────────

/**
 * Inserts one incremental map-change row inside an existing transaction.
 * Callers — `addMapChanges` (the live WebSocket submission path) and
 * `scrubMapSpriteReferences` (image-deletion cleanup) — are responsible for
 * auth/map-existence checks and for firing notifyMapChange after commit (the
 * lock is shared so its ordering relative to consolidation's exclusive lock
 * is preserved, but commit must finish before clients are notified).
 */
export async function insertMapChangesInTx(
  tx: MapChangesTx,
  uid: string,
  mapId: string,
  chs: Change[],
  idempotencyKey?: string,
): Promise<{ id: string; seq: string }> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtext(${mapId}))`);

  const changesDoc: Changes = {
    chs,
    incremental: true,
    user: uid,
    resync: false,
  };

  const id = uuidv7();
  const values = {
    id,
    mapId,
    changes: changesDoc as unknown as object,
    isBase: false as const,
    resync: false as const,
    userId: uid,
    ...(idempotencyKey ? { idempotencyKey } : {}),
  };

  let returning: { id: string; seq: bigint }[] = await tx.insert(mapChanges)
    .values(values)
    .onConflictDoNothing()
    .returning({ id: mapChanges.id, seq: mapChanges.seq });

  if (returning.length === 0 && idempotencyKey) {
    // Duplicate submission: fetch the existing row by idempotency key.
    returning = await tx.select({ id: mapChanges.id, seq: mapChanges.seq })
      .from(mapChanges)
      .where(eq(mapChanges.idempotencyKey, idempotencyKey))
      .limit(1);
  }

  const row = returning[0];
  if (!row) throwApiError('internal', 'Failed to insert map change');

  // Record any new placed-image paths so other adventure members can
  // download them. Orphans are reconciled at consolidation time.
  await syncMapImagesFromChanges(tx, mapId, chs);

  return { id: row.id, seq: row.seq.toString() };
}

export async function insertMapChanges3DInTx(
  tx: MapChangesTx,
  uid: string,
  mapId: string,
  chs: Change3D[],
  idempotencyKey?: string,
): Promise<{ id: string; seq: string }> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtext(${mapId}))`);

  const changesDoc: Changes3D = {
    v: CHANGES_3D_VERSION,
    chs,
    incremental: true,
    user: uid,
    resync: false,
  };

  const id = uuidv7();
  const values = {
    id,
    mapId,
    changes: changesDoc as unknown as object,
    isBase: false as const,
    resync: false as const,
    userId: uid,
    ...(idempotencyKey ? { idempotencyKey } : {}),
  };

  let returning: { id: string; seq: bigint }[] = await tx.insert(mapChanges)
    .values(values)
    .onConflictDoNothing()
    .returning({ id: mapChanges.id, seq: mapChanges.seq });

  if (returning.length === 0 && idempotencyKey) {
    returning = await tx.select({ id: mapChanges.id, seq: mapChanges.seq })
      .from(mapChanges)
      .where(eq(mapChanges.idempotencyKey, idempotencyKey))
      .limit(1);
  }

  const row = returning[0];
  if (!row) throwApiError('internal', 'Failed to insert map change');

  return { id: row.id, seq: row.seq.toString() };
}

export async function addMapChanges(
  db: Db,
  uid: string,
  adventureId: string,
  mapId: string,
  chs: unknown[],
  idempotencyKey?: string,
): Promise<{ id: string; seq: string }> {
  if (idempotencyKey !== undefined && (typeof idempotencyKey !== 'string' || !UUID_RE.test(idempotencyKey))) {
    throwApiError('invalid-argument', 'Invalid idempotencyKey');
  }

  await assertAdventureMember(db, uid, adventureId);

  const [mapRow] = await db.select({ id: maps.id, ty: maps.ty })
    .from(maps)
    .where(and(eq(maps.id, mapId), eq(maps.adventureId, adventureId), isNull(maps.deletedAt)))
    .limit(1);
  if (!mapRow) {
    throwApiError('not-found', 'Map not found');
  }

  if (is3DMapType(mapRow.ty)) {
    const validated = validateChanges3DArray(mapRow.ty, chs, MAX_CHANGES_3D_BATCH);
    if (!validated.ok) {
      throwApiError('invalid-argument', validated.error);
    }
    const result = await db.transaction(async (tx) =>
      insertMapChanges3DInTx(tx, uid, mapId, validated.value, idempotencyKey),
    );
    await notifySafe(notifyMapChange(mapId, result.id, result.seq));
    return result;
  }

  const result = await db.transaction(async (tx) =>
    insertMapChangesInTx(tx, uid, mapId, chs as Change[], idempotencyKey),
  );

  await notifySafe(notifyMapChange(mapId, result.id, result.seq));
  return result;
}

/**
 * The cleanup batch is attributed to the adventure owner so the change
 * tracker's permission checks accept it (a player not on this map may
 * have authored the original TokenAdd). Uses only the shared advisory
 * lock: a concurrent TokenMove between read and write may make the
 * cleanup batch fail to apply during the next consolidation — an accepted
 * race for what is otherwise an interactive operation.
 */
export async function scrubMapSpriteReferences(
  tx: MapChangesTx,
  mapId: string,
  spritePath: string,
): Promise<{ id: string; seq: string } | undefined> {
  const [row] = await tx.select({
    name: maps.name,
    description: maps.description,
    ty: maps.ty,
    ffa: maps.ffa,
    enableGroupVision: maps.enableGroupVision,
    imagePath: maps.imagePath,
    options3d: maps.options3d,
    adventureName: adventures.name,
    ownerId: adventures.ownerId,
  })
    .from(maps)
    .innerJoin(adventures, eq(adventures.id, maps.adventureId))
    .where(eq(maps.id, mapId))
    .limit(1);
  if (!row) return undefined;

  const is3D = is3DMapType(row.ty);
  const m: IMap = {
    adventureName: row.adventureName,
    name: row.name,
    description: row.description,
    owner: row.ownerId,
    ty: row.ty as MapType,
    ffa: row.ffa,
    enableGroupVision: row.enableGroupVision,
    imagePath: row.imagePath,
    ...(is3D ? { options3d: normalizeMapOptions3D(row.options3d) } : {}),
  };

  const [baseRow] = await tx.select({ changes: mapChanges.changes })
    .from(mapChanges)
    .where(and(eq(mapChanges.mapId, mapId), eq(mapChanges.isBase, true)))
    .limit(1);
  const incRows = await tx.select({ changes: mapChanges.changes })
    .from(mapChanges)
    .where(and(eq(mapChanges.mapId, mapId), eq(mapChanges.isBase, false)))
    .orderBy(mapChanges.seq);

  if (is3DMapType(row.ty)) {
    const tracker = new SimpleChangeTracker3D(row.ty, normalizeMapOptions3D(row.options3d), undefined);
    if (baseRow) {
      const parsedBase = validateChanges3D(row.ty, baseRow.changes);
      if (!parsedBase.ok) {
        serverLogger.logError(
          `Skipping 3D sprite scrub for map ${mapId}: invalid persisted base row (${parsedBase.error})`,
        );
        return undefined;
      }
      if (!trackChanges3D(m, tracker, parsedBase.value.chs, parsedBase.value.user)) {
        serverLogger.logError(
          `Skipping 3D sprite scrub for map ${mapId}: failed to replay persisted base state`,
        );
        return undefined;
      }
    }
    for (const r of incRows) {
      const parsed = validateChanges3D(row.ty, r.changes);
      if (!parsed.ok) {
        serverLogger.logWarning(
          `Skipping invalid 3D incremental row during sprite scrub for map ${mapId}: ${parsed.error}`,
        );
        continue;
      }
      trackChanges3D(m, tracker, parsed.value.chs, parsed.value.user);
    }

    const cleanupChs: Change3D[] = [];
    for (const ch of tracker.getConsolidated()) {
      if (ch.kind !== 'tokenAdd') continue;
      const token = ch.feature;
      if (!token.sprites.some(s => s.source === spritePath)) continue;
      cleanupChs.push(createToken3DRemove(token.anchor, token.id));
      cleanupChs.push(createToken3DAdd({
        ...token,
        sprites: token.sprites.filter(s => s.source !== spritePath),
      }));
    }

    if (cleanupChs.length === 0) return undefined;
    return insertMapChanges3DInTx(tx, row.ownerId, mapId, cleanupChs);
  }

  const { tracker } = buildMapChangeTracker(m, undefined);
  const converter = createChangesConverter();
  if (baseRow) {
    const baseChange = converter.convert(baseRow.changes as Record<string, unknown>);
    trackChanges(m, tracker, baseChange.chs, baseChange.user);
  }
  for (const r of incRows) {
    const ch = converter.convert(r.changes as Record<string, unknown>);
    trackChanges(m, tracker, ch.chs, ch.user);
  }

  const cleanupChs: Change[] = [];
  for (const ch of tracker.getConsolidated()) {
    if (ch.cat !== ChangeCategory.Token || ch.ty !== ChangeType.Add) continue;
    const token = ch.feature;
    if (!token.sprites.some(s => s.source === spritePath)) continue;
    cleanupChs.push(createTokenRemove(token.position, token.id));
    cleanupChs.push(createTokenAdd({
      ...token,
      sprites: token.sprites.filter(s => s.source !== spritePath),
    }));
  }

  if (cleanupChs.length === 0) return undefined;
  return insertMapChangesInTx(tx, row.ownerId, mapId, cleanupChs);
}

// ─── Invites ─────────────────────────────────────────────────────────────────

export async function joinAdventure(
  db: Db,
  uid: string,
  inviteId: string,
  _policy: IInviteExpiryPolicy = defaultInviteExpiryPolicy,
): Promise<string> {
  const [invite] = await db.select({ adventureId: invites.adventureId, expiresAt: invites.expiresAt })
    .from(invites).where(eq(invites.id, inviteId)).limit(1);
  if (!invite) {
    throwApiError('not-found', 'No such invite');
  }
  if (invite.expiresAt < new Date()) {
    throwApiError('deadline-exceeded', 'Invite has expired');
  }

  const adventureId = invite.adventureId;

  const joinedAdventureId = await db.transaction(async (tx) => {
    // FOR UPDATE serialises concurrent joins to this adventure: without it,
    // two joiners can both pass the cap check at READ COMMITTED and both insert.
    const [adventure] = await tx.select({ ownerId: adventures.ownerId, name: adventures.name })
      .from(adventures)
      .where(and(eq(adventures.id, adventureId), isNull(adventures.deletedAt)))
      .for('update')
      .limit(1);
    if (!adventure) {
      throwApiError('not-found', 'No such adventure');
    }

    const [ownerResult, countResult, joiningResult] = await Promise.all([
      tx.select({ level: users.level })
        .from(users).where(eq(users.id, adventure.ownerId)).limit(1),
      tx.select({ playerCount: count() })
        .from(adventurePlayers)
        .where(and(eq(adventurePlayers.adventureId, adventureId), eq(adventurePlayers.allowed, true))),
      tx.select({ name: users.name })
        .from(users).where(eq(users.id, uid)).limit(1),
    ]);

    const [ownerUser] = ownerResult;
    const ownerPolicy = getUserPolicy((ownerUser?.level ?? 'basic') as UserLevel);
    const [{ playerCount }] = countResult;
    if (Number(playerCount) >= ownerPolicy.players) {
      throwApiError('permission-denied', 'This adventure already has the maximum number of players');
    }

    const [joiningUser] = joiningResult;
    if (!joiningUser) {
      throwApiError('not-found', 'No profile for this user');
    }

    // Upsert player record
    await tx.insert(adventurePlayers)
      .values({
        adventureId,
        userId: uid,
        playerName: joiningUser.name,
        allowed: true,
        characters: [],
      })
      .onConflictDoUpdate({
        target: [adventurePlayers.adventureId, adventurePlayers.userId],
        set: { playerName: joiningUser.name, allowed: true },
      });

    return adventureId;
  });

  await notifySafe(
    notifyAdventurePlayers(joinedAdventureId),
    notifyAdventuresUser(uid),
  );

  return joinedAdventureId;
}
