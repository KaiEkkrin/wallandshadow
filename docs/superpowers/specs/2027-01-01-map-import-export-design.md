# Map import and export — design

Issue: [#489](https://github.com/KaiEkkrin/wallandshadow/issues/489)

## Intent

Let an adventure owner export a map as a downloadable file and import it into
another adventure — including on a different deployment. The motivating case
is moving test maps from a dev database onto test.wallandshadow.com; more
generally it's a portable, inspectable copy of a map that cloning (same
adventure-owner, same deployment) can't provide.

## Goals

- Export any map (2D hex/square, 3D hex/square) the caller owns as a single
  JSON file.
- Import that file into any adventure the caller owns, on any deployment,
  creating a new map.
- The imported map is something that could have been built by hand in Wall &
  Shadow: the server validates and scrubs everything, trusting nothing in the
  file.
- Import is order-independent: the order of items in the file never decides
  whether an item is accepted (only genuine conflicts do).

## Non-goals

- **Images.** Placed map images, token sprites, and the map thumbnail
  (`imagePath`) are not exported. Packing image bytes is deliberately out of
  scope; the format's version field leaves room to add it later.
- Adventure-bound data: character tokens, token player assignments.
- Round-tripping change history — export is a consolidated snapshot.
- Merging an import into an existing map. Import always creates a new map.

## Anti-goals

- A half-imported map left behind after a failure. Import is one transaction.
- A file that brings in state the UI could never produce (flying tokens,
  walls through tokens, out-of-range values, oversized strings).
- Silently dropping content. Skipped items are counted and reported.

## Constraints

- Server is Hono + Drizzle; map content lives as `map_changes` rows, with a
  consolidated base row (`isBase: true`) — see `cloneMap` and
  `consolidateMapChanges` in `server/src/services/extensions.ts`.
- 2D incoming changes are **not validated today** (`addMapChanges` casts
  `chs as Change[]`). 3D changes are validated by `validateChange3D` /
  `validateChanges3DArray` in `packages/shared/src/data/change3d.ts`.
- Game rules (floor support, clipping, lights on solid faces, token overlap,
  object caps) live in the shared change trackers:
  `packages/shared/src/data/changeTracking.ts` (`SimpleChangeTracker`) and
  `changeTracking3d.ts` (`SimpleChangeTracker3D`).
- Per-user policy (`getUserPolicy`, `packages/shared/src/data/policy.ts`) caps
  maps per adventure and objects per map.
- Project rules: validate at the route boundary, thin handlers, business logic
  in `server/src/services/`, structured errors via `throwApiError`, log all
  errors.

## Approaches considered

**A. Server does both sides (chosen).** `GET …/export` consolidates and
strips on the server; `POST …/import` validates, replays through the shared
change tracker, and writes the new map plus its base change in one
transaction. Nothing from the browser is trusted; import is atomic; works from
curl/scripts for bulk dev→test moves. Cost: more server work, notably a new 2D
validator.

**B. Browser does both sides.** Export from the already-loaded map state;
import by creating an empty map and sending contents as live map changes.
Rejected: 2D changes stay unvalidated so the scrub promise fails for 2D;
large maps go up in many batches; a mid-way failure leaves a half-imported
map; violates "don't trust client data".

A hybrid (server export, browser import) was dropped: it inherits all of B's
import problems.

## Design

### File format

Plain JSON, UTF-8. Suggested download name: `<map name>.was-map.json`
(sanitised for filesystems).

```jsonc
{
  "format": "wallandshadow-map",
  "version": 1,
  "exportedAt": "2027-01-01T18:00:00.000Z",
  "map": {
    "name": "Goblin caves",
    "description": "…",
    "ty": "hex3d",                 // MapType
    "ffa": false,
    "enableGroupVision": false,
    "options3d": { "defaultFloor": true }   // 3D only; omitted for 2D
  },
  "chs": [ /* Change[] for 2D, Change3D[] for 3D — adds only */ ]
}
```

- `chs` uses the existing wire shapes (`Change` in `change.ts`,
  `Change3D` in `change3d.ts`), so no new serialisation code is needed.
- No deployment-specific identifiers (adventure id, owner uid, map id) appear
  in the file.

### Export

`GET /api/adventures/:id/maps/:mapId/export`

- Caller must be the adventure **owner** (same as clone). Non-owners get
  `not-found`, matching clone's behaviour.
- Consolidate via the existing `consolidateMapChanges` path (as `cloneMap`
  does), then strip:
  - **Character tokens** (`characterId !== ""`): removed entirely.
  - **All tokens**: `players` → `[]`, `sprites` → `[]`, `characterId` → `""`.
    A sprite token becomes a plain token keeping colour, text, size, note.
  - **2D placed images** (`ChangeCategory.Image`): removed.
  - `imagePath` is not included.
- Returns the JSON document with `Content-Disposition: attachment` and the
  suggested filename.

### Import

`POST /api/adventures/:id/maps/import`

Request body: `{ name?: string, description?: string, file: <export document> }`.
`name`/`description` override the file's values when supplied (the UI
pre-fills them from the file).

Response `201`: `{ id: string, skipped: number }`.

Steps:

1. **Authorise**: caller must own the adventure.
2. **Reject the whole file** (`invalid-argument`) if it is badly broken:
   - not an object / `format` mismatch / unknown `version`;
   - invalid `map` metadata: `ty` fails `isValidMapType`; `options3d`
     fails `validateMapOptions3D`, or is present on a 2D map; name /
     description fail the same bounds as create-map;
   - `chs` not an array, or longer than the importer's per-map object cap
     (`getUserPolicy(level).objects`).
3. **Shape-check each item** independently. Items that fail are *skipped*
   (counted), not fatal:
   - 3D: reuse `validateChange3D(ty, raw)`.
   - 2D: **new** `validateChange(ty, raw)` in `packages/shared` mirroring the
     3D validator's style — bounded integer coords, valid edge/vertex
     channels for the grid type, non-negative bounded colours, valid token
     sizes for the map type (`createTokenSizes`), bounded strings (token text
     ≤ 3 chars, notes), booleans are booleans, unknown fields stripped.
   - Only **add** items are accepted; removes/moves are skipped.
4. **Re-apply the export strips** (character tokens dropped; players/sprites/
   characterId cleared; 2D images dropped). Dropped character tokens and
   images count as skipped. A hand-written file can't smuggle them in.
5. **Replay in fixed layer order, one item at a time**, through a fresh
   tracker as the owner, with the importer's user policy set. Each item is
   applied as its own single-change batch (`trackChanges` /
   `trackChanges3D` with a one-element array), so a failure skips that item
   only.
   - 3D layers: `absent` floor holes → solid faces → tokens → notes → lights.
   - 2D layers: walls, areas, player areas → tokens → notes.
   - Within a layer, file order is kept; the first of two conflicting items
     wins. Across layers the earlier layer wins: a token that clips a wall
     (2D) or face (3D) is the one skipped, whatever the file order.
   - 3D token `modelId` and `flags` are kept as validated by
     `validateChange3D` — the same values the live WebSocket path accepts.
6. **Persist in one transaction**: check map-count cap (as `createMap`),
   insert the `maps` row, insert one base `map_changes` row with
   `tracker.getConsolidated()` (`isBase: true`, `incremental: false`), and
   for 2D call `syncMapImagesFromChanges` (a no-op since images are
   stripped, kept for consistency with clone). Then
   `notifyAdventureDetail(adventureId)`.

#### Why layered replay is order-independent

Dependencies between kinds of items point one way only:

- 3D: tokens depend on faces (floor support, clipping); lights depend on
  faces (solid host); faces depend on tokens only to refuse slicing an
  *already placed* token — with no tokens placed yet, faces depend on
  nothing; notes depend on nothing. Tokens never *enable* other tokens; they
  can only exclude each other (overlap).
- 2D: areas, player areas and notes are independent. Walls and tokens
  exclude each other (`SimpleChangeTracker.tokenAdd` refuses a token whose
  fill edges hold a wall; `wallAdd` refuses a wall on a token's fill edge),
  and tokens exclude each other. Placing walls first means a wall/token clash
  always resolves in the wall's favour, independent of file order.

So every item is checked against layers that are already complete; nothing
later in the file could have made it valid. Within a layer items can only
exclude each other — a real conflict, settled by file order. This mirrors
the phase ordering `trackChanges3D` already uses for live batches, and
`getConsolidated()` already emits snapshots in layer order; the importer
re-sorts only to protect against hand-edited files.

### Client

- `IApi` (`packages/shared/src/services/api.ts`) gains `exportMap(adventureId,
  mapId)` returning the document, and `importMap(adventureId, file, name,
  description)` returning `{ id, skipped }`; implemented in
  `src/services/honoApi.ts` / `honoApiClient.ts`.
- **Export button** on each map card next to "Clone map" in
  `src/components/MapCards.tsx`, shown under the same condition as the clone
  button. Clicking downloads the file (Blob + temporary `<a download>`).
- **Import button** next to "New map" in `MapCards.tsx`, shown under the
  same condition. Opens a `MapImportModal` (modelled on `MapCloneModal`):
  file picker → client parses JSON just enough to pre-fill name and
  description and show the map type → "Import map". On success, navigate to
  the new map (as clone does); if `skipped > 0`, show a toast
  "Imported; N items skipped". On failure, show the API error inline and log
  via `logError`.

## Calls made by the designer (approved in conversation)

- Sprite tokens are kept as plain tokens rather than deleted.
- Map thumbnail (`imagePath`) is not exported.
- Both 2D and 3D maps are supported.
- Plain JSON with a format version.
- Server validates and scrubs everything.
- Broken files are rejected whole; individual invalid items are skipped and
  counted.
- Export is owner-only.
- First item in file order wins a genuine conflict *within a layer*.
- Across layers, structure beats tokens: a token clashing with a wall/face is
  skipped regardless of file order (keeps import order-independent; only
  matters for hand-edited files, since real exports can't contain such a
  clash).
- 3D token `modelId` / `flags` are kept, bounded by the existing 3D validator.
- Token ids are kept from the file (as clone does).
- A file with more items than the importer's object cap is rejected whole,
  even if it came from a higher-tier account.

## Left to the builder

- Exact bounds constants for the 2D validator (reuse 3D helpers/constants
  where they fit, e.g. `isSafeIntCoord`, `MAX_NOTE_LENGTH`).
- Request body size limit for the import route (must comfortably fit a
  max-object map).
- Whether the skipped count is also broken down by reason in the response
  (nice to have; a single number is sufficient).
- Filename sanitisation details.
- Test layout: server integration tests for export stripping, import
  round-trip (2D and 3D), reject-whole-file cases, skipped-item cases
  (including out-of-order 3D file with tokens before floors, and overlapping
  tokens), auth failures and map-cap; unit tests for the 2D validator; an e2e
  test for the export → import flow.
