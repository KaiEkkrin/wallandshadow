# Map Import and Export Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let an adventure owner export a map as a JSON file and import it into any adventure they own, on any deployment, with the server validating and scrubbing the import.

**Architecture:** All format, stripping, validation and layered-replay logic is pure code in `packages/shared` (`mapTransfer.ts`, `change2dValidation.ts`) so it is unit-testable without a database. The Hono server adds thin `GET …/export` and `POST …/import` routes whose services consolidate (export) or persist the prepared result in one transaction (import). The web client adds an Export button per map card and an Import button + modal beside "New map".

**Tech Stack:** TypeScript, Vitest, Hono, Drizzle/PostgreSQL, React + react-bootstrap, Playwright.

**Spec:** `docs/superpowers/specs/2027-01-01-map-import-export-design.md`

## Global Constraints

- Branch: `feature/489-map-import-export` (PR targets `main`).
- File format constants: `format: "wallandshadow-map"`, `version: 1`.
- Download filename: `<sanitised map name>.was-map.json`.
- Export and import are **adventure-owner only**; non-owners get `not-found` (matches clone).
- Import rejects the whole file (`invalid-argument`, HTTP 400) for: non-object, wrong `format`, unknown `version`, invalid `map` metadata, `chs` not an array, or `chs.length > getUserPolicy(level).objects`.
- Individual invalid items are **skipped and counted**, never fatal.
- Only add changes are accepted from a file; removes/moves are skipped.
- Strip rules (export AND import): drop tokens with `characterId !== ""`; on remaining tokens set `players: []`, `sprites: []`, `characterId: ""`; drop 2D `ChangeCategory.Image` changes; never carry `imagePath`. 3D `modelId`/`flags` are kept.
- Replay layers — 3D: `absent` faces → solid faces → tokens → notes → lights. 2D: walls, areas, player areas → tokens (incl. outline tokens) → notes. Within a layer keep file order; each item applied as its own one-element batch.
- Map name: non-empty, ≤ 30 chars; description ≤ 300 chars (the `MapEditorModal` limits).
- Import route body limit: 16 MB.
- Errors: server via `throwApiError`; client logs with `logError` and surfaces to the user.
- No `any`; avoid `as` casts — use the `ValidationResult<T>` / type-guard style already in `change3d.ts`.

## Review Focus

- A 3D file listing tokens *before* the floors they stand on must import every token (order independence) — pinned in Task 3.
- A file exported by a higher-tier account with more items than the importer's cap is rejected whole with a clear message, not partially imported — pinned in Task 5.
- Importing when the adventure is already at its map cap returns `permission-denied` and creates nothing (no orphan map or base row) — pinned in Task 5.
- A round trip (export → import) of a map with a character token, a player-assigned token, a sprite token and a placed image yields a map with no character token, no players, no sprites, no images, and everything else intact — pinned in Task 5.
- Malformed JSON chosen in the import modal (not parseable / not our format) shows an inline error and never calls the API — pinned in Task 7.

---

### Task 1: Shared file format and export stripping

**Files:**
- Create: `was-web/packages/shared/src/data/mapTransfer.ts`
- Create: `was-web/packages/shared/src/data/mapTransfer.test.ts`
- Modify: `was-web/packages/shared/src/index.ts` (export the new module)

**Interfaces:**
- Produces:
  - `export const MAP_EXPORT_FORMAT = 'wallandshadow-map' as const;`
  - `export const MAP_EXPORT_VERSION = 1 as const;`
  - `export const MAX_MAP_NAME_LENGTH = 30; export const MAX_MAP_DESCRIPTION_LENGTH = 300;`
  - `export interface IMapExportMetadata { name: string; description: string; ty: MapType; ffa: boolean; enableGroupVision: boolean; options3d?: IMapOptions3D }`
  - `export interface IMapExportFile { format: typeof MAP_EXPORT_FORMAT; version: typeof MAP_EXPORT_VERSION; exportedAt: string; map: IMapExportMetadata; chs: Change[] | Change3D[] }`
  - `export function stripChangesForExport(chs: Change[]): { chs: Change[]; dropped: number }`
  - `export function stripChanges3DForExport(chs: Change3D[]): { chs: Change3D[]; dropped: number }`
  - `export function mapExportFileName(name: string): string`

- [ ] **Step 1: Write failing tests** in `mapTransfer.test.ts`:
  - `stripChangesForExport drops character tokens and images, clears players/sprites`: input = [WallAdd, TokenAdd{characterId:'c1'}, TokenAdd{players:['u1'], sprites:[{source:'images/u/1',geometry:'1x1'}], characterId:''}, ImageAdd, NoteAdd]; expect `dropped === 2`, output length 3, the surviving token has `players: []`, `sprites: []`, `characterId: ''`, colour/text/size/note unchanged; input objects not mutated.
  - `stripChanges3DForExport drops character tokens, clears players/sprites, keeps modelId/flags`: token with `modelId:'tower', flags:['x']` keeps both.
  - `mapExportFileName sanitises`: `mapExportFileName('Goblin caves: level 1/2')` → `'Goblin caves level 12.was-map.json'`; `mapExportFileName('   ')` → `'map.was-map.json'`. (Rule: remove characters outside `[A-Za-z0-9 _.-]`, collapse whitespace, trim, fall back to `map`.)

- [ ] **Step 2: Run** `cd was-web && npm run test:shared -- mapTransfer` — expected FAIL (module not found).
- [ ] **Step 3: Implement** the above in `mapTransfer.ts`; export from `index.ts`.
- [ ] **Step 4: Run** `npm run test:shared -- mapTransfer` — expected PASS.
- [ ] **Step 5: Commit** `feat(shared): map export file format and stripping (#489)`

### Task 2: 2D change validator

**Files:**
- Create: `was-web/packages/shared/src/data/validation.ts` (move the private helpers out of `change3d.ts`: `ValidationResult`, `isRecord`, `isSafeIntCoord`, `normalizeZero`, `isNonNegativeColour`, `isNonEmptyString`, `isBoundedString`, and constants `MAX_COORD_ABS`, `MAX_COLOUR`, `MAX_ID_LENGTH`, `MAX_NOTE_LENGTH`, `MAX_PLAYERS`, `MAX_SPRITES`)
- Modify: `was-web/packages/shared/src/data/change3d.ts` (import from `validation.ts`; keep re-exporting `ValidationResult`)
- Create: `was-web/packages/shared/src/data/change2dValidation.ts`
- Create: `was-web/packages/shared/src/data/change2dValidation.test.ts`
- Modify: `was-web/packages/shared/src/index.ts`

**Interfaces:**
- Produces: `export function validateChange(ty: MapType2D, raw: unknown): ValidationResult<Change>` — returns a fresh object with unknown fields stripped. It accepts every 2D change shape (adds, removes, moves) so it could later guard the live path too; the import pipeline filters to adds itself (Task 3).

Rules (copy into the implementation):
- `GridCoord`: `x`, `y` pass `isSafeIntCoord`.
- `GridEdge`: coord + `edge` integer; Hex `0..2`, Square `0..1` (confirm against `getTokenGeometry` in `tokenGeometry.ts`).
- Colour: `isNonNegativeColour`. `StripedArea.stripe`: `isNonNegativeColour`.
- Token: `id` non-empty ≤ `MAX_ID_LENGTH`; `size` in `createTokenSizes(ty)`; `text` ≤ 3 chars; `note` ≤ `MAX_NOTE_LENGTH`; `noteVisibleToPlayers` boolean; `characterId` ≤ `MAX_ID_LENGTH`; `players` array ≤ `MAX_PLAYERS` of non-empty ids; `sprites` array ≤ `MAX_SPRITES` of `{source, geometry}` bounded strings; `outline` boolean.
- Note (`IAnnotation`): `id` non-empty; `text` ≤ `MAX_NOTE_LENGTH`; `visibleToPlayers` boolean; `colour`.
- Image (`IMapImage`): validated for shape (id, `image.{name,path}` bounded, `rotation` in `"0"|"90"|"180"|"270"`, anchors) — import strips them anyway.
- Unknown `cat`/`ty` combos → `{ ok: false }`.

- [ ] **Step 1: Write failing tests** (`describe.each` over `MapType.Hex`, `MapType.Square`):
  - valid WallAdd/AreaAdd/PlayerAreaAdd/TokenAdd/NoteAdd round-trip `ok: true` and drop an extra field `{ evil: 1 }`;
  - rejects: `x: 1.5`, `x: 2_000_000`, `edge: 3` (hex) / `edge: 2` (square), `colour: -1`, token `text: 'ABCD'`, token `size: '2 (left)'` on Square, `noteVisibleToPlayers: 'yes'`, `cat: 99`, `null`, arrays.
- [ ] **Step 2: Run** `npm run test:shared -- change2dValidation` — FAIL.
- [ ] **Step 3: Implement** `validation.ts` move, then `validateChange`.
- [ ] **Step 4: Run** `npm run test:shared` (whole suite, to prove the `change3d.ts` refactor didn't regress) — PASS.
- [ ] **Step 5: Commit** `feat(shared): 2D map change validator (#489)`

### Task 3: Import preparation with layered replay

**Files:**
- Modify: `was-web/packages/shared/src/data/changeTracking.ts` — add `createChangeTracker2D` (moved from `server/src/services/extensions.ts:88-103` `buildMapChangeTracker`)
- Modify: `was-web/server/src/services/extensions.ts` — replace `buildMapChangeTracker` body with a call to `createChangeTracker2D`
- Modify: `was-web/packages/shared/src/data/mapTransfer.ts`
- Modify: `was-web/packages/shared/src/data/mapTransfer.test.ts`

**Interfaces:**
- Consumes: Task 1 strip functions and types; Task 2 `validateChange`; existing `validateChange3D`, `validateMapOptions3D`, `isValidMapType`, `trackChanges`, `trackChanges3D`, `SimpleChangeTracker3D`.
- Produces:
  - `export function createChangeTracker2D(ty: MapType2D, userPolicy: IUserPolicy | undefined): { tracker: SimpleChangeTracker; tokens: ITokenDictionary }`
  - `export type PreparedMapImport = { map: IMapExportMetadata; skipped: number } & ({ kind: '2d'; chs: Change[] } | { kind: '3d'; chs: Change3D[] })`
  - `export function prepareMapImport(raw: unknown, userPolicy: IUserPolicy, owner: string): ValidationResult<PreparedMapImport>` — `ok: false` only for whole-file rejections; `chs` is `tracker.getConsolidated()`.

Algorithm (the part the signature doesn't determine):
1. Whole-file checks (Global Constraints list). `options3d` present on 2D → reject; missing on 3D → `defaultMapOptions3D`.
2. For each raw item: validate (`validateChange` / `validateChange3D`); not ok → `skipped++`. Not an add → `skipped++`.
3. Apply strip function to the survivors; `skipped += dropped`.
4. Bucket survivors by layer (Global Constraints order), preserving file order.
5. Build a fresh tracker (2D: `createChangeTracker2D(ty, userPolicy)`; 3D: `new SimpleChangeTracker3D(ty, options3d, userPolicy)`); an `IMap` with `owner`, `ffa: false`. For each item in layer order call `trackChanges(map, tracker, [ch], owner)` / `trackChanges3D(...)`; `false` → `skipped++`.

- [ ] **Step 1: Write failing tests:**
  - `rejects whole file`: each of `null`, `{format:'other'}`, `version: 2`, `ty: 'octagon'`, `options3d` on `hex`, `name: ''`, name of 31 chars, `chs: {}`, `chs` longer than `policy.objects` → `ok: false`.
  - `3D tokens declared before their floors all import`: square3d, `defaultFloor: false`; `chs` = [token at y=1 anchored on cell (0,1,0), solid floor face under it at y=1]; expect `ok`, `skipped === 0`, consolidated contains the token.
  - `3D flying token with no floor is skipped`: same minus the floor → `skipped === 1`.
  - `3D light before its host face imports`.
  - `2D wall beats token regardless of order`: hex; token then a wall on one of its fill edges → token skipped, wall kept (`skipped === 1`).
  - `2D overlapping tokens: first in file wins`: two size-1 tokens at the same coord, ids `a`,`b` → only `a` survives.
  - `removes/moves and invalid items are skipped and counted`: [WallAdd, WallRemove, `{cat:99}`] → `skipped === 2`.
  - `strips character tokens and players on import`.
- [ ] **Step 2: Run** `npm run test:shared -- mapTransfer` — FAIL.
- [ ] **Step 3: Implement** `createChangeTracker2D` (update server call site) and `prepareMapImport`.
- [ ] **Step 4: Run** `npm run test:shared && npm run test:server` — PASS (server suite proves the tracker move is behaviour-neutral).
- [ ] **Step 5: Commit** `feat(shared): map import preparation with order-independent replay (#489)`

### Task 4: Server export endpoint

**Files:**
- Modify: `was-web/server/src/services/extensions.ts` — add `exportMap`
- Modify: `was-web/server/src/routes/maps.ts` — add route
- Create: `was-web/server/src/__tests__/mapTransfer.test.ts`

**Interfaces:**
- Consumes: `consolidateMapChanges`, Task 1 strip functions, `mapExportFileName`.
- Produces: `export async function exportMap(db: Db, uid: string, adventureId: string, mapId: string): Promise<IMapExportFile>`; route `GET /api/adventures/:id/maps/:mapId/export` → 200 JSON with `Content-Disposition: attachment; filename="<mapExportFileName(name)>"`.

Approach: mirror `cloneMap`'s load + owner check (before consolidating), consolidate, strip, assemble with `exportedAt: new Date().toISOString()`; `options3d` only for 3D (`normalizeMapOptions3D`).

- [ ] **Step 1: Write failing tests** (reuse `registerUser`, `apiPost`, `apiGet`, `postMapChanges`, `createAddToken1`, `createAddWall1`, `createAddImage` from `helpers.ts`):
  - `owner exports a 2D map`: wall + token with players + image → 200, `format`/`version` correct, no `ImageAdd`, token `players: []`, header contains `.was-map.json`.
  - `owner exports a 3D map`: `options3d` present, faces/tokens present.
  - `non-owner member gets 404`; `unknown map gets 404`; `unauthenticated gets 401`.
- [ ] **Step 2: Run** `npm run test:server -- mapTransfer` — FAIL.
- [ ] **Step 3: Implement** service + route.
- [ ] **Step 4: Run** same — PASS.
- [ ] **Step 5: Commit** `feat(server): map export endpoint (#489)`

### Task 5: Server import endpoint

**Files:**
- Modify: `was-web/server/src/services/extensions.ts` — add `importMap`
- Modify: `was-web/server/src/routes/maps.ts` — add route with `bodyLimit` (`hono/body-limit`, `maxSize: 16 * 1024 * 1024`)
- Modify: `was-web/server/src/__tests__/mapTransfer.test.ts`

**Interfaces:**
- Consumes: Task 3 `prepareMapImport`; existing map-cap check pattern from `createMap`; `syncMapImagesFromChanges`; `notifyAdventureDetail`.
- Produces: `export async function importMap(db: Db, uid: string, adventureId: string, file: unknown, name: string | undefined, description: string | undefined): Promise<{ id: string; skipped: number }>`; route `POST /api/adventures/:id/maps/import` body `{ file, name?, description? }` → 201 `{ id, skipped }`.

Approach: owner check; load user level → `getUserPolicy`; apply `name`/`description` overrides onto `file.map` only after `prepareMapImport` succeeds, then re-check their bounds; `prepareMapImport` failure → `throwApiError('invalid-argument', error)`. One transaction: map-cap check, insert `maps` row (`imagePath: ''`), insert base `map_changes` row (`isBase: true`, `resync: false`, `changes` = `{chs, incremental:false, resync:false, user:uid}` for 2D or `{v: CHANGES_3D_VERSION, …}` for 3D), 2D `syncMapImagesFromChanges`. Then `notifySafe(notifyAdventureDetail(adventureId))`.

- [ ] **Step 1: Write failing tests:**
  - `round trip 2D`: export (Task 4 setup incl. character token, player token, sprite-less token, image) → import into a second adventure owned by the same user → `GET` map + `getBaseChange` shows walls/tokens, no character token, no images, `skipped === 0` (export already stripped).
  - `round trip 3D` with `options3d.defaultFloor: false` preserved.
  - `cross-user import`: user B imports user A's export into B's adventure; B is owner of the new map.
  - `name override applied`.
  - `whole-file rejection returns 400 and creates no map` (bad `version`).
  - `over object cap returns 400`: Basic user, file with `objects + 1` walls.
  - `skipped items reported`: file with an extra `{cat: 99}` item → `skipped === 1`.
  - `map cap returns permission-denied (403) and creates nothing`.
  - `non-owner member 404`, `unauthenticated 401`.
- [ ] **Step 2: Run** `npm run test:server -- mapTransfer` — FAIL.
- [ ] **Step 3: Implement** service + route.
- [ ] **Step 4: Run** `npm run test:server && cd server && npm run lint` — PASS.
- [ ] **Step 5: Commit** `feat(server): map import endpoint (#489)`

### Task 6: Client API and Export button

**Files:**
- Modify: `was-web/packages/shared/src/services/api.ts` — `IApi`
- Modify: `was-web/src/services/honoApiClient.ts`, `was-web/src/services/honoApi.ts`
- Modify: `was-web/src/components/MapCards.tsx`, `was-web/src/components/MapCollection.tsx`
- Test: none new here — the export download is covered by the Task 7 e2e test.

**Interfaces:**
- Produces on `IApi`: `exportMap(adventureId: string, mapId: string): Promise<IMapExportFile>`; `importMap(adventureId: string, file: unknown, name: string, description: string): Promise<{ id: string; skipped: number }>`.
- `MapCards` prop: `exportMap: ((map: IMapSummary) => void) | undefined`, shown under the same condition as `cloneMap`; button uses `faDownload`, tooltip "Export map", key `export-<id>`.

Approach: `MapCollection.handleExportMapClick` calls `api.exportMap`, builds `new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' })`, triggers a temporary `<a download={mapExportFileName(file.map.name)}>`, revokes the object URL; on error `logError` + toast "Error exporting map".

- [ ] **Step 1: Implement** API methods and button.
- [ ] **Step 2: Run** `cd was-web && npm run lint && npm run build` — PASS.
- [ ] **Step 3: Commit** `feat(web): export map button (#489)`

### Task 7: Import button, modal and e2e

**Files:**
- Create: `was-web/src/components/MapImportModal.tsx`
- Modify: `was-web/src/components/MapCards.tsx` (`NewMapCard` gains an "Import map" button beside "New map"), `was-web/src/components/MapCollection.tsx`
- Modify: `was-web/e2e/map.test.ts`

**Interfaces:**
- Consumes: Task 6 `api.importMap`; Task 1 `MAP_EXPORT_FORMAT`, `MAX_MAP_NAME_LENGTH`, `MAX_MAP_DESCRIPTION_LENGTH`.
- Produces: `MapImportModal({ show, adventures, handleClose }: { show: boolean; adventures: IAdventureSummary[]; handleClose: () => void })` — `adventures` is `newMapAdventures` (owned); shows an adventure `<select>` like `MapEditorModal` when more than one.

Behaviour: file input (`accept=".json,application/json"`, id `mapImportFileInput`) → `FileReader`/`file.text()` → `JSON.parse`; if that throws or `format !== MAP_EXPORT_FORMAT`, show inline "That file isn't a Wall & Shadow map export." and disable Import. Otherwise pre-fill name (id `mapImportNameInput`, `maxLength` 30) / description (`maxLength` 300) and show the map type. "Import map" (→ "Importing..." while saving) calls `api.importMap`; success → `navigate('/adventure/<adv>/map/<id>', { replace: true })`, and if `skipped > 0` toast title "Map imported", message "`N` items were skipped because they weren't valid." Failure → inline error + `logError('Failed to import map', e)`.

- [ ] **Step 1: Write the failing e2e test** in `e2e/map.test.ts`, `test('export then import a map')`, with narrative comments:
  - create adventure + hex map, draw a wall (reuse existing helpers in that file);
  - go back to the adventure, click Export on the map card, capture the download (`page.waitForEvent('download')`), assert filename ends `.was-map.json`;
  - click "Import map", set the downloaded file on `#mapImportFileInput`, assert name pre-filled, change name to "Imported", click "Import map";
  - assert URL is a map page and the map title reads "Imported".
  - Second test `test('import rejects a non-map file')`: upload a JSON file `{"hello":1}` → inline error visible, Import button disabled.
- [ ] **Step 2: Run** (Hono + Vite dev servers running) `npm run test:e2e -- map.test.ts -g "import"` — FAIL.
- [ ] **Step 3: Implement** modal + button wiring.
- [ ] **Step 4: Run** `npm run test:e2e -- map.test.ts -g "import"`, then `npm run lint && npm run build && npm run test:smoke` — PASS.
- [ ] **Step 5: Commit** `feat(web): import map modal (#489)`
