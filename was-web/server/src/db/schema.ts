import {
  pgTable,
  uuid,
  text,
  boolean,
  bigint,
  integer,
  timestamp,
  jsonb,
  index,
  uniqueIndex,
  primaryKey,
  check,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type { IMapOptions3D } from '@wallandshadow/shared';

// Shorthand: timestamp with time zone
const tstz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const users = pgTable('users', {
  id: uuid('id').primaryKey(),
  providerSub: text('provider_sub'),                       // OIDC 'sub' claim — NULL for local users
  email: text('email'),                                     // Required for local users, cached for OIDC
  emailVerified: boolean('email_verified').notNull().default(false),
  name: text('name').notNull(),
  level: text('level').notNull().default('basic'),
  passwordHash: text('password_hash'),                      // Local auth only — NULL for OIDC users
  bannedAt: tstz('banned_at'),                              // Set when an admin bans the account — NULL for active accounts
  createdAt: tstz('created_at').notNull().defaultNow(),
}, (t) => [
  uniqueIndex('users_provider_sub_idx').on(t.providerSub).where(sql`provider_sub IS NOT NULL`),
  // Email uniqueness only for local accounts (provider_sub IS NULL).
  // OIDC users are identified by provider_sub; their email is a cached display field.
  uniqueIndex('users_email_local_idx').on(t.email).where(sql`email IS NOT NULL AND provider_sub IS NULL`),
  // Functional index backing the admin account search's case-insensitive
  // email lookup (`WHERE lower(email) = …`), across local and OIDC accounts.
  index('users_email_lower_idx').on(sql`lower(${t.email})`).where(sql`email IS NOT NULL`),
  check('users_identity_check', sql`provider_sub IS NOT NULL OR email IS NOT NULL`),
  check('users_level_check', sql`level IN ('basic', 'higher', 'admin')`),
]);

export const adventures = pgTable('adventures', {
  id: uuid('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  ownerId: uuid('owner_id').notNull().references(() => users.id),
  imagePath: text('image_path').notNull().default(''),
  deletedAt: tstz('deleted_at'),                            // Soft-delete marker (e.g. owner banned) — NULL for live rows
  createdAt: tstz('created_at').notNull().defaultNow(),
}, (t) => [
  // Full index — admin and cleanup paths need to find soft-deleted rows.
  index('adventures_owner_id_idx').on(t.ownerId),
  index('adventures_image_path_idx').on(t.imagePath).where(sql`image_path != ''`),
]);

export const adventurePlayers = pgTable('adventure_players', {
  adventureId: uuid('adventure_id').notNull().references(() => adventures.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id),
  playerName: text('player_name').notNull(),
  allowed: boolean('allowed').notNull().default(true),
  characters: jsonb('characters').notNull().default([]),
  joinedAt: tstz('joined_at').notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.adventureId, t.userId] }),
]);

export const maps = pgTable('maps', {
  id: uuid('id').primaryKey(),
  adventureId: uuid('adventure_id').notNull().references(() => adventures.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  ty: text('ty').notNull(),
  ffa: boolean('ffa').notNull().default(false),
  enableGroupVision: boolean('enable_group_vision').notNull().default(false),
  imagePath: text('image_path').notNull().default(''),
  options3d: jsonb('options_3d').$type<IMapOptions3D | null>(),
  deletedAt: tstz('deleted_at'),                            // Soft-delete marker (e.g. owner banned) — NULL for live rows
  createdAt: tstz('created_at').notNull().defaultNow(),
}, (t) => [
  // Full index — admin and cleanup paths need to find soft-deleted rows.
  index('maps_adventure_id_idx').on(t.adventureId),
  index('maps_image_path_idx').on(t.imagePath).where(sql`image_path != ''`),
]);

export const mapImages = pgTable('map_images', {
  mapId: uuid('map_id').notNull().references(() => maps.id, { onDelete: 'cascade' }),
  path: text('path').notNull(),
}, (t) => [
  primaryKey({ columns: [t.mapId, t.path] }),
  index('map_images_path_idx').on(t.path),
]);

export const mapChanges = pgTable('map_changes', {
  id: uuid('id').primaryKey(),
  mapId: uuid('map_id').notNull().references(() => maps.id, { onDelete: 'cascade' }),
  seq: bigint('seq', { mode: 'bigint' }).generatedAlwaysAsIdentity().notNull(),
  isBase: boolean('is_base').notNull().default(false),
  changes: jsonb('changes').notNull(),
  resync: boolean('resync').notNull().default(false),
  userId: uuid('user_id').references(() => users.id),
  idempotencyKey: uuid('idempotency_key'),
  createdAt: tstz('created_at').notNull().defaultNow(),
}, (t) => [
  index('map_changes_map_seq_idx').on(t.mapId, t.seq)
    .where(sql`is_base = false`),
  uniqueIndex('map_changes_base_idx').on(t.mapId)
    .where(sql`is_base = true`),
  uniqueIndex('map_changes_idempotency_key_idx').on(t.idempotencyKey)
    .where(sql`idempotency_key IS NOT NULL`),
  // Account deletion anonymises userId on every row this user authored;
  // without this partial index that's a sequential scan of map_changes.
  index('map_changes_user_id_idx').on(t.userId).where(sql`user_id IS NOT NULL`),
  check('map_changes_resync_check', sql`resync = false OR is_base = true`),
]);

export const images = pgTable('images', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  path: text('path').notNull(),
  deletedAt: tstz('deleted_at'),                            // Soft-delete marker (e.g. owner banned) — NULL for live rows
  createdAt: tstz('created_at').notNull().defaultNow(),
}, (t) => [
  // Full index — admin and cleanup paths need to find soft-deleted rows.
  index('images_user_id_idx').on(t.userId),
]);

export const spritesheets = pgTable('spritesheets', {
  id: uuid('id').primaryKey(),
  adventureId: uuid('adventure_id').notNull().references(() => adventures.id, { onDelete: 'cascade' }),
  sprites: jsonb('sprites').notNull(),
  geometry: text('geometry').notNull(),
  freeSpaces: integer('free_spaces').notNull(),
  // Self-reference: nullable uuid (no .references() to avoid circular constraint issues with drizzle)
  supersededBy: uuid('superseded_by'),
  refs: integer('refs').notNull().default(0),
  createdAt: tstz('created_at').notNull().defaultNow(),
}, (t) => [
  index('spritesheets_adventure_geometry_idx').on(t.adventureId, t.geometry),
  index('spritesheets_sprites_gin_idx').using('gin', t.sprites),
]);

export const invites = pgTable('invites', {
  id: uuid('id').primaryKey(),
  adventureId: uuid('adventure_id').notNull().references(() => adventures.id, { onDelete: 'cascade' }),
  ownerId: uuid('owner_id').notNull().references(() => users.id),
  expiresAt: tstz('expires_at').notNull(),
  deleteAt: tstz('delete_at').notNull(),
  createdAt: tstz('created_at').notNull().defaultNow(),
});

export const appConfig = pgTable('app_config', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
});
