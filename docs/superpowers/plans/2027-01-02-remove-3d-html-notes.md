# Remove HTML Notes from 3D Maps (#496) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove HTML map notes and token notes from 3D maps (UI, rendering, state, and domain model) while keeping existing saved 3D maps backwards-compatible and 2D maps completely unchanged.

**Architecture:** Strip `IAnnotation3D`, `Note3DAdd`, `Note3DRemove`, and `IToken3D.note` / `noteVisibleToPlayers` from `@wallandshadow/shared` while tolerating legacy persisted data at both the `validateChanges3D` boundary and `trackChanges3D` runtime replay. Remove all 3D note projection, state, toolbar/context-menu controls, and help entries on the client, and hide token note inputs on 3D maps via an opt-in `hideNote?: boolean` prop on the shared token editor modals.

**Tech Stack:** TypeScript (strict), React 19, Three.js, Vitest, Hono + PostgreSQL + Drizzle, Playwright.

**Spec:** `docs/superpowers/specs/2027-01-02-remove-3d-html-notes-design.md`

## Global Constraints

- 2D map notes and 2D token notes must remain completely unchanged.
- Existing saved 3D maps containing legacy `noteAdd` / `noteRemove` changes or `token.note` / `noteVisibleToPlayers` fields must load, replay, consolidate, export, and import cleanly without errors.
- New live 3D `noteAdd` / `noteRemove` writes must be rejected at REST/WS validation boundaries and never emitted by the 3D client.
- No `any` or unnecessary `as` casts; use `unknown` + type guards and exhaustive `switch` with `never` default (`AGENTS.md`).
- Leave the pre-existing unstaged edit to `.agents/skills/3d-roadmap/SKILL.md` untouched and unstaged.

## Review Focus

1. **Unconsolidated legacy 3D rows streamed straight over WebSocket to clients:** Raw `map_changes` JSONB rows bypass `validateChanges3D` in `HonoWebSocket.decode` and enter `trackChanges3D` directly; batches containing legacy `noteAdd` / `noteRemove` (alone or mixed with valid changes, and regardless of `user` permissions) must silently no-op without aborting or affecting `objectCount`. (Pinned in Task 1 & Task 2)
2. **Legacy 3D maps with zero incremental rows exported or consolidated:** `consolidateMapChanges` returns `validateChanges3D(ty, baseRow.changes)` directly when `incrementalRows.length === 0`; `validateChanges3D` must strip legacy `noteAdd` / `noteRemove` and `token.note` / `noteVisibleToPlayers` so neither consolidation nor `GET /export` leaks dead note data. (Pinned in Task 1 & Task 4)
3. **Legacy 3D `.was-map.json` exports imported via `prepareMapImport`:** Exports containing legacy `noteAdd` items and `token.note` / `noteVisibleToPlayers` must import all faces/tokens/lights cleanly, strip legacy token note fields, and count legacy `noteAdd` items in `skipped`. (Pinned in Task 1 & Task 4)
4. **Live incoming `noteAdd` / `noteRemove` from a stale client over REST or WS:** Must be rejected (`validateChange3D` / `validateChanges3DArray` returns `ok: false`, REST returns 400, WS returns `mapChangeAck.error`). (Pinned in Task 1 & Task 4)
5. **Editing a 3D token while keeping 2D token notes intact:** `TokenEditorModal` and `CharacterTokenEditorModal` hide note inputs and emit `note: ''` / `noteVisibleToPlayers: false` when `hideNote={true}`, while 2D maps omit `hideNote` and keep full note editing. (Pinned in Task 3 & Task 4)

---

### Task 1: Shared 3D Schema, Boundary Validation, Replay, and Map Transfer

**Files:**
- Modify: `was-web/packages/shared/src/data/feature3d.ts`
- Modify: `was-web/packages/shared/src/data/change3d.ts`
- Modify: `was-web/packages/shared/src/data/changeTracking3d.ts`
- Modify: `was-web/packages/shared/src/data/mapTransfer.ts`
- Test: `was-web/packages/shared/src/data/changeTracking3d.test.ts`
- Test: `was-web/packages/shared/src/data/mapTransfer.test.ts`

**Interfaces:**
- Produces in `feature3d.ts`:
  - `IToken3D` without `note` or `noteVisibleToPlayers` (retains `id`, `anchor`, `colour`, `players`, `size`, `text`, `characterId`, `sprites`, `modelId`, `flags`).
  - Removes `IAnnotation3D` and `createAnnotation3DDictionary`.
- Produces in `change3d.ts`:
  - `Change3D` union without `Note3DAdd | Note3DRemove`.
  - Removes `Note3DAdd`, `Note3DRemove`, `createNote3DAdd`, `createNote3DRemove`.
  - `export function isLegacyNoteChange3D(raw: unknown): boolean` — returns `true` iff `isRecord(raw) && (raw.kind === 'noteAdd' || raw.kind === 'noteRemove')`.
  - `validateToken3D` no longer requires and silently drops `note` / `noteVisibleToPlayers`.
  - `validateChange3D` and `validateChanges3DArray` reject `noteAdd` / `noteRemove`.
  - `validateChanges3D` strips any `chs` item where `isLegacyNoteChange3D(item)` is `true` while validating remaining items and preserving `chs[i]` error indices.
- Produces in `changeTracking3d.ts`:
  - `IChangeTracker3D` without `noteAdd` / `noteRemove`.
  - `SimpleChangeTracker3D` without `notes` getter/field/methods, constructor signature: `(ty: MapType3D, options?: IMapOptions3D, userPolicy?: IUserPolicy, faces?: IFeatureDictionary3D<GridFace3D, IFace3D>, tokens?: ITokenDictionary3D, lights?: IFeatureDictionary3D<LightAnchor3D, ILight3D>)`.
  - `trackChanges3D` silently skips any item matching `isLegacyNoteChange3D(ch)` (independent of `user` permissions, without modifying `objectCount` or aborting the batch).
  - `netObjectCount3D` ignores any item matching `isLegacyNoteChange3D(ch)` and has no `noteAdd` / `noteRemove` cases.
- Produces in `mapTransfer.ts`:
  - `prepare3DImport` counts legacy `noteAdd` / `noteRemove` items in `skipped` and imports legacy tokens with `note` / `noteVisibleToPlayers` stripped.

- [ ] **Step 1: Write failing tests in `changeTracking3d.test.ts` and `mapTransfer.test.ts`**

In `was-web/packages/shared/src/data/changeTracking3d.test.ts`:
- Update `makeToken` to omit `note` and `noteVisibleToPlayers`.
- Update existing validation, permission, and rollback tests to replace `noteAdd` / `noteRemove` fixtures with valid face/light changes (e.g., `createFace3DRemove` for coordinate, `-0` normalization, and batch-length checks; `createLight3DAdd` or second `faceAdd` for permission and policy cap rollback tests).
- Add a dedicated `describe('legacy 3D note backwards compatibility')` block asserting:
  1. `validateChange3D` and `validateChanges3DArray` reject `{ kind: 'noteAdd', ... }` and `{ kind: 'noteRemove', ... }` (`ok: false`).
  2. `validateToken3D` (via `validateChange3D` on `tokenAdd`) accepts tokens WITHOUT `note` / `noteVisibleToPlayers`, AND accepts legacy tokens WITH `note: 'Old'`, `noteVisibleToPlayers: true` while stripping both fields from `res.value.feature` (`'note' in res.value.feature === false`, `'noteVisibleToPlayers' in res.value.feature === false`).
  3. `validateChanges3D` accepts a persisted envelope containing legacy `noteAdd`, `noteRemove`, a legacy `tokenAdd` (with `note`/`noteVisibleToPlayers`), and a `faceAdd`, returning only the `faceAdd` and stripped `tokenAdd` in `res.value.chs`, while still rejecting genuinely invalid items (e.g. `{ kind: 'bogus' }`).
  4. `trackChanges3D` replays an array containing raw legacy `{ kind: 'noteAdd', ... }` and `{ kind: 'noteRemove', ... }` (passed via `unknown as Change3D[]` simulating raw WS JSONB) both alone and alongside a valid `faceAdd` (even when `user` is a non-owner on a non-FFA map for a legacy-note-only batch), returning `true`, leaving `tracker.objectCount` unchanged for the legacy notes, and omitting them from `tracker.getConsolidated()`.

In `was-web/packages/shared/src/data/mapTransfer.test.ts`:
- Remove `createNote3DAdd` import and `note` / `noteVisibleToPlayers` from 3D token fixtures (`stripChanges3DForExport`, `makeToken3D`). Keep all 2D note & token note tests untouched.
- Add test `'3D import skips legacy noteAdd entries and strips legacy token note fields'` in `describe('prepareMapImport')`: passes a `square3d` file containing a `faceAdd`, a raw legacy `noteAdd`, and a raw `tokenAdd` carrying `note: 'Legacy'` and `noteVisibleToPlayers: true`; asserts `result.ok === true`, `result.value.skipped === 1`, `result.value.chs` contains only the `faceAdd` and `tokenAdd`, and `'note' in tokenAdd.feature === false` and `'noteVisibleToPlayers' in tokenAdd.feature === false`.

- [ ] **Step 2: Run shared tests to verify they fail**

Run: `cd was-web && npm run test:shared`
Expected: FAIL (type/assertion failures on `IToken3D`, `validateChange3D`, `validateChanges3D`, `trackChanges3D`, and `prepareMapImport`).

- [ ] **Step 3: Implement shared schema, validation, tracker, and transfer changes**

- `was-web/packages/shared/src/data/feature3d.ts`:
  - Remove `note` and `noteVisibleToPlayers` from `IToken3D`.
  - Delete `IAnnotation3D` and `createAnnotation3DDictionary`.
  - Remove unused `GridCoord3D` / `coord3DString` imports.
- `was-web/packages/shared/src/data/change3d.ts`:
  - Delete `Note3DAdd`, `Note3DRemove`, `createNote3DAdd`, `createNote3DRemove`, `validateAnnotation3D`, and remove `Note3DAdd | Note3DRemove` from `Change3D` and `validateChange3D`.
  - Remove unused `IAnnotation3D`, `MAX_NOTE_LENGTH` imports.
  - Export `isLegacyNoteChange3D(raw: unknown): boolean`: `return isRecord(raw) && (raw.kind === 'noteAdd' || raw.kind === 'noteRemove');`.
  - In `validateToken3D`: delete the `raw.note` and `raw.noteVisibleToPlayers` checks and omit them from the returned `IToken3D`.
  - In `validateChanges3D`: check `Array.isArray(raw.chs)` directly, iterate with index `i`, `if (isLegacyNoteChange3D(raw.chs[i])) continue;`, validate non-legacy items with `validateChange3D(ty, raw.chs[i])`, returning `{ ok: false, error: \`chs[${i}]: ${res.error}\` }` on error.
- `was-web/packages/shared/src/data/changeTracking3d.ts`:
  - Remove `noteAdd` / `noteRemove` from `IChangeTracker3D` and `SimpleChangeTracker3D`; remove `_notes` field, `notes` getter, and the `notes` constructor parameter (keeping `lights` as the 6th parameter); update `objectCount`, `clear()`, `getConsolidated()`, and comments.
  - In `netObjectCount3D`: guard `if (isLegacyNoteChange3D(ch)) continue;` before the `switch (ch.kind)` and remove `noteAdd` / `noteRemove` cases.
  - In `trackChanges3D`: filter `ordered` via `Array.from(chs).filter((ch) => !isLegacyNoteChange3D(ch))` and remove `noteAdd` / `noteRemove` cases, `trackNote3DAdd`, `trackNote3DRemove`, and unused imports.
- `was-web/packages/shared/src/data/mapTransfer.ts`:
  - Remove `noteAdd` / `noteRemove` cases and the `notes` array from `prepare3DImport`.

- [ ] **Step 4: Run shared tests to verify they pass**

Run: `cd was-web && npm run test:shared`
Expected: PASS (all shared unit tests pass).

- [ ] **Step 5: Commit**

```bash
git add was-web/packages/shared/src/data/feature3d.ts \
  was-web/packages/shared/src/data/change3d.ts \
  was-web/packages/shared/src/data/changeTracking3d.ts \
  was-web/packages/shared/src/data/mapTransfer.ts \
  was-web/packages/shared/src/data/changeTracking3d.test.ts \
  was-web/packages/shared/src/data/mapTransfer.test.ts
git commit -m "refactor(shared): remove 3D notes from schema with legacy replay compatibility (#496)"
```

---

### Task 2: 3D Renderer, State Machine, and UI Controller

**Files:**
- Modify: `was-web/src/models/three3d/drawing3d.ts`
- Modify: `was-web/src/models/three3d/map3dStateMachine.ts`
- Modify: `was-web/src/models/three3d/map3dUi.ts`
- Test: `was-web/unit/map3dStateMachine.test.ts`
- Test: `was-web/unit/picking3d.test.ts`
- Test: `was-web/unit/honoLiveData3d.test.ts`

**Interfaces:**
- Consumes from Task 1:
  - Updated `IToken3D` (no `note` / `noteVisibleToPlayers`), `Change3D` (no `Note3DAdd` / `Note3DRemove`), `SimpleChangeTracker3D` 6-arg constructor `(ty, options?, userPolicy?, faces?, tokens?, lights?)`, and `trackChanges3D` legacy-note no-op replay.
- Produces in `drawing3d.ts`:
  - Removes `ProjectedNote3D`, `Drawing3DNoteInput`, `Drawing3DSnapshot.notes`, `Drawing3DTokenInput.note`, `Drawing3DTokenInput.noteVisibleToPlayers`.
  - `Drawing3D.onOverlaysUpdate(cb: (tokens: readonly ProjectedTokenOverlay3D[]) => void): void`.
- Produces in `map3dStateMachine.ts`:
  - `EditMode3D = 'select' | 'token' | 'characterToken' | 'wall' | 'floor' | 'light'`.
  - `IDrawing3DLike.onOverlaysUpdate`, `Map3DStateMachineOptions.onOverlaysUpdate`, `Map3DStateMachine.onOverlaysUpdate` take `(tokens: readonly ProjectedTokenOverlay3D[]) => void`.
  - Removes `projectedNotes`, `getNoteAtCell`, `buildNoteChanges`.
- Produces in `map3dUi.ts`:
  - `Map3DUiState` without `contextMenuNote`, `showNoteEditor`, `noteToEdit`, `noteToEditCell`.
  - Removes `editNote`, `saveNote`, `deleteNote`, `N` edit-mode hotkey, `'notes'` mode handling.

- [ ] **Step 1: Update and add failing unit tests in `map3dStateMachine.test.ts`, `picking3d.test.ts`, and `honoLiveData3d.test.ts`**

- In `was-web/unit/map3dStateMachine.test.ts`:
  - Remove `createNote3DAdd` and `ProjectedNote3D` imports; remove `note` / `noteVisibleToPlayers` from `makeToken`.
  - Narrow `FakeDrawingHandle.emitOverlays(tokens: readonly ProjectedTokenOverlay3D[]): void` and `overlaysCb` to single-argument `(tokens) => void`.
  - Remove the `buildNoteChanges` assertions and note assertions from LoS / zero-token tests.
  - Replace `ui.keyUp({ key: 'n' }, true); expect(getState().editMode).toBe('notes');` with a test asserting `ui.keyUp({ key: 'n' }, true)` leaves `editMode` unchanged (`'select'`).
  - Add test `'applyIncomingChanges silently ignores legacy persisted noteAdd/noteRemove and strips token note fields from emitted changes'`: feeds a raw legacy `Changes3D` payload (containing `noteAdd`, `noteRemove`, and a `tokenAdd` with extra legacy `note`/`noteVisibleToPlayers`) into `sm.applyIncomingChanges(...)`, asserts it returns `true`, `sm.snapshot.objectCount === 1`, `sm.snapshot.tokens` has the token, and `sm.buildTokenSaveChanges(...)` emits a `tokenAdd` whose `feature` has neither `note` nor `noteVisibleToPlayers`.
- In `was-web/unit/picking3d.test.ts`:
  - Remove `note` and `noteVisibleToPlayers` from `makeToken`.
- In `was-web/unit/honoLiveData3d.test.ts`:
  - Replace `{ kind: 'noteRemove', position: { x: 1, y: 0, z: 2 } }` in `sendMapChange3D` test with `{ kind: 'faceRemove', position: { x: 1, y: 0, z: 2, face: 'f0' } }`.

- [ ] **Step 2: Run client unit tests to verify they fail**

Run: `cd was-web && npx vitest --config ./unit/vitest.config.ts run unit/map3dStateMachine.test.ts unit/picking3d.test.ts unit/honoLiveData3d.test.ts`
Expected: FAIL (type/signature/assertion mismatches before updating `drawing3d.ts`, `map3dStateMachine.ts`, `map3dUi.ts`).

- [ ] **Step 3: Remove 3D note logic from `drawing3d.ts`, `map3dStateMachine.ts`, and `map3dUi.ts`**

- `was-web/src/models/three3d/drawing3d.ts`:
  - Remove `isPointVisibleToAnyViewer` import (keep `isCellVisibleToAnyViewer` and `cellCenterToWorld`).
  - Remove `ProjectedNote3D`, `Drawing3DNoteInput`, `noteOverlaysEqual`, `ActiveCellNoteRecord`, `SCRATCH_NOTE_POS`, `_lastNoteSignature`, `_noteRecords`, `_lastProjectedNotes`.
  - Remove `note` and `noteVisibleToPlayers` from `Drawing3DTokenInput`, and `notes` from `Drawing3DSnapshot`.
  - Change `OverlaysCallback` to `(tokens: readonly ProjectedTokenOverlay3D[]) => void`; update `onOverlaysUpdate` and `_projectOverlays` accordingly.
  - Rename `_rebuildTokensAndNotes` to `_rebuildTokens` and delete the note signature/record block (and `_lastNoteSignature = ''` in `dispose`).
  - In `_projectOverlays`: remove `cullByLos`, `hasLosContext`, `suppressNotes`, `projectedNotes`, the per-token note projection block, and the `_noteRecords` loop.
- `was-web/src/models/three3d/map3dStateMachine.ts`:
  - Remove `IAnnotation3D`, `createNote3DAdd`, `createNote3DRemove`, `Drawing3DNoteInput`, `ProjectedNote3D` imports.
  - Remove `'notes'` from `EditMode3D`.
  - Narrow `onOverlaysUpdate` signatures and `_overlaysCallback` to `(tokens: readonly ProjectedTokenOverlay3D[]) => void`; remove `_projectedNotes`, `projectedNotes`, `getNoteAtCell`, `buildNoteChanges`.
  - Update `SimpleChangeTracker3D` constructor calls in `setMap` and `_cloneTracker` to pass `this._tracker.lights.clone()` as the 6th argument (removing `this._tracker.notes.clone()`).
  - In `toTokenPropertiesFrom3D`: set `note: ''`, `noteVisibleToPlayers: false`.
  - In `buildTokenSaveChanges`: omit `note` and `noteVisibleToPlayers` from `nextToken`.
  - In `_pushDrawingSnapshot`: omit `note` / `noteVisibleToPlayers` from `Drawing3DTokenInput` items and omit `notes` from `Drawing3DSnapshot`.
- `was-web/src/models/three3d/map3dUi.ts`:
  - Remove `IAnnotation3D` import and `'placeNote'` from `DragKind`.
  - Remove `contextMenuNote`, `showNoteEditor`, `noteToEdit`, `noteToEditCell` from `Map3DUiState`, `createDefaultMap3DUiState`, `isAny3DEditorOpen`, `contextMenu`, and `modalClose`.
  - Remove `'notes'` case in `mouseDown`, `'placeNote'` branch in `mouseUp`, `lower === 'n'` branch in `keyUp`, `editNote`, `saveNote`, `deleteNote`, `this._state.editMode === 'notes'` in `_refreshHoverPreviewAtLastPointer`, and `case 'notes':` in `_updateHoverPreview`.

- [ ] **Step 4: Run unit tests to verify they pass**

Run: `cd was-web && npx vitest --config ./unit/vitest.config.ts run unit/map3dStateMachine.test.ts unit/picking3d.test.ts unit/honoLiveData3d.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add was-web/src/models/three3d/drawing3d.ts \
  was-web/src/models/three3d/map3dStateMachine.ts \
  was-web/src/models/three3d/map3dUi.ts \
  was-web/unit/map3dStateMachine.test.ts \
  was-web/unit/picking3d.test.ts \
  was-web/unit/honoLiveData3d.test.ts
git commit -m "refactor(3d): remove HTML note projection, state, and edit mode from 3D models (#496)"
```

---

### Task 3: 3D React UI Components, Token Modals, and Help Text

**Files:**
- Modify: `was-web/src/components/TokenEditorModal.tsx`
- Modify: `was-web/src/components/CharacterTokenEditorModal.tsx`
- Modify: `was-web/src/components/map3d/Map3DControls.tsx`
- Modify: `was-web/src/components/map3d/Map3DContextMenu.tsx`
- Modify: `was-web/src/Map3D.tsx`
- Modify: `was-web/src/components/PlayerHelp.tsx`
- Test: `was-web/unit/components/map3dContextMenu.test.ts`

**Interfaces:**
- Consumes from Task 2:
  - Updated `EditMode3D`, `Map3DUiState`, `Map3DUi`, `Drawing3D`, `Map3DStateMachine.onOverlaysUpdate`.
- Produces:
  - `TokenEditorModal` prop `hideNote?: boolean` (defaults to `false`; hides note text + visibility checkbox and emits `note: ""`, `noteVisibleToPlayers: false` when `true`).
  - `CharacterTokenEditorModal` prop `hideNote?: boolean` (defaults to `false`; same behaviour).
  - `Map3DControls` without `setShowAnnotationFlags` prop, `notes` button, or `#map3d-notes-filter` dropdown.
  - `Map3DContextMenu` without `note` / `editNote` props or note menu item.

- [ ] **Step 1: Update and add failing UI component tests in `was-web/unit/components/map3dContextMenu.test.ts`**

- Update `makeMenuProps` to remove `note` and `editNote`.
- Add assertion in `Map3DContextMenu` tests: rendered HTML does NOT contain `'Add note'`, `'Edit note'`, or `'data-icon="map-marker"'`.
- Add a `describe('Map3DControls (#496)')` test rendering `Map3DControls` via `renderToStaticMarkup` (with `canDoAnything: true`, `gridType: MapType.Square3D`, `editMode: 'select'`) and asserting HTML does NOT contain `'map3d-mode-notes'`, `'map3d-notes-filter'`, `'Notes visibility'`, or `'data-icon="map-marker"'`.
- Add a `describe('PlayerHelp 3D vs 2D (#496)')` test rendering `PlayerHelp` via `renderToStaticMarkup`:
  - With `is3D: true, canDoAnything: true` and `is3D: true, canDoAnything: false`: asserts HTML does NOT contain `'note'` (case-insensitive) or `'data-icon="map-marker"'`.
  - With `is3D: false, canDoAnything: true` and `is3D: false, canDoAnything: false`: asserts 2D help STILL contains `'add or edit notes'` (for owner) and `'Double-click a note marker'` (both).

- [ ] **Step 2: Run component unit test to verify it fails**

Run: `cd was-web && npx vitest --config ./unit/vitest.config.ts run unit/components/map3dContextMenu.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement React UI and token modal changes**

- `was-web/src/components/TokenEditorModal.tsx`:
  - Add `hideNote?: boolean` to `ITokenEditorModalProps` (default `false`).
  - In `newToken`: pass `note: hideNote ? '' : note`, `noteVisibleToPlayers: hideNote ? false : noteVisibleToPlayers`.
  - In the `show` effect: set `note` to `hideNote ? '' : (token?.note ?? '')` and `noteVisibleToPlayers` to `hideNote ? false : (token?.noteVisibleToPlayers ?? false)`.
  - Wrap the `#tokenNoteText` and `"Note visible to players"` `Form.Group` blocks in `{!hideNote && (...)}`.
- `was-web/src/components/CharacterTokenEditorModal.tsx`:
  - Add `hideNote?: boolean` to `ICharacterTokenEditorModalProps` (default `false`).
  - Apply the identical `hideNote` gating for state reset, `doHandleSave`, and rendering of `#tokenNoteText` / `"Note visible to players"`.
- `was-web/src/components/map3d/Map3DControls.tsx`:
  - Remove `faMapMarker` and `ShowAnnotationFlags` imports, `setShowAnnotationFlags` prop, the `notes` `ModeButton3D`, and the `Notes visibility` `<Dropdown>` (`#map3d-notes-filter`).
- `was-web/src/components/map3d/Map3DContextMenu.tsx`:
  - Remove `faMapMarker` and `IAnnotation3D` imports, `note` and `editNote` props, `noteLabel`, `handleEditNote`, and the note `<Map3DContextMenuItem>`.
- `was-web/src/Map3D.tsx`:
  - Remove `IAnnotation`, `IAnnotation3D`, `IPositionedAnnotation`, `defaultGridCoord`, `MapAnnotations`, `ShowAnnotationFlags`, `NoteEditorModal`, `ProjectedNote3D` imports.
  - Delete `toAnnotation2D`, `toPositionedAnnotation`, `projectedNotes`, `showAnnotationFlags`, `customAnnotationFlags`, `cycleShowAnnotationFlags`, `annotations`, `noteToEditProps`, `<MapAnnotations ... />`, `<NoteEditorModal ... />`.
  - In `toTokenProperties`: set `note: ''`, `noteVisibleToPlayers: false`.
  - In `onOverlaysUpdate`: `(tokens) => { if (cancelled) return; setTokenOverlays(tokens); }`.
  - Pass `hideNote={true}` to `<TokenEditorModal>` and `<CharacterTokenEditorModal>`.
  - Remove `setShowAnnotationFlags` from `<Map3DControls>` and `note` / `editNote` from `<Map3DContextMenu>`.
  - Update the resize comment to `// Track viewport size for context-menu clamping.`
- `was-web/src/components/PlayerHelp.tsx`:
  - Remove the `Double-click a note marker...` line from `playerHelp3DBody`.
  - In `ownerHelp3D`: update `o1-3d` text to `'The context menu enables you to create and edit tokens and lights, target the camera at a cell, and switch paint modes.'`, delete `o5-3d`, and keep remaining `eventKey`s unique. Leave 2D `playerHelpBody` and `ownerHelp` untouched.

- [ ] **Step 4: Run client checks (unit tests, typecheck, lint, build, smoke)**

Run:
```bash
cd was-web && npm run typecheck && npm run lint && npm test && npm run build && npm run test:smoke
```
Expected: All commands exit 0 with zero errors.

- [ ] **Step 5: Commit**

```bash
git add was-web/src/components/TokenEditorModal.tsx \
  was-web/src/components/CharacterTokenEditorModal.tsx \
  was-web/src/components/map3d/Map3DControls.tsx \
  was-web/src/components/map3d/Map3DContextMenu.tsx \
  was-web/src/Map3D.tsx \
  was-web/src/components/PlayerHelp.tsx \
  was-web/unit/components/map3dContextMenu.test.ts
git commit -m "feat(3d): remove HTML notes UI, overlays, and token note inputs from 3D maps (#496)"
```

---

### Task 4: Server Integration Tests & Playwright E2E Updates

**Files:**
- Modify: `was-web/server/src/__tests__/maps3d.test.ts`
- Modify: `was-web/server/src/__tests__/mapTransfer.test.ts`
- Modify: `was-web/e2e/map3d.test.ts`

**Interfaces:**
- Consumes from Tasks 1–3:
  - Updated `@wallandshadow/shared` types & boundary validators, updated `Map3D` UI without `#map3d-mode-notes`, `#map3d-notes-filter`, or `#tokenNoteText`.

- [ ] **Step 1: Update server integration tests and add legacy-note backwards-compatibility integration test**

- In `was-web/server/src/__tests__/maps3d.test.ts`:
  - Remove `createNote3DAdd`, `createNote3DRemove` imports and `note` / `noteVisibleToPlayers` from `makeToken3D`.
  - In the end-to-end REST+WS+consolidation test: remove `createNote3DAdd` from `batch1` (assert `broadcastDoc.chs` has length 3, remove `noteAdds` check).
  - In the guard test: replace `createNote3DRemove({ x: 0, y: 0, z: 0 })` with `createFace3DRemove({ x: 0, y: 0, z: 0, face: 'f0' })`.
  - Add test `'rejects new live 3D note changes and cleanly consolidates, exports, and imports legacy 3D maps containing note changes and token note fields'`:
    1. Rejects REST `POST /changes` with `{ kind: 'noteAdd', ... }` and `{ kind: 'noteRemove', ... }` (status 400) and rejects WS `mapChange` with `{ kind: 'noteAdd', ... }` (`ack.error` defined).
    2. Inserts a legacy `isBase: true` row directly into `mapChanges` containing a `faceAdd`, a legacy `noteAdd`, and a legacy `tokenAdd` with `note: 'Old token note'` and `noteVisibleToPlayers: true`.
    3. Calls `GET /export` BEFORE any new incremental rows exist (tests the `incrementalRows.length === 0` path): expects status 200, exported `chs` has only the `faceAdd` and `tokenAdd` (no `noteAdd`), and `'note' in tokenAdd.feature === false` and `'noteVisibleToPlayers' in tokenAdd.feature === false`.
    4. Inserts a legacy incremental row directly into `mapChanges` containing a `noteRemove` and a second `faceAdd`, calls `POST /consolidate`: expects status 204, consolidated base row has 2 `faceAdd`s, 1 `tokenAdd` (without `note`/`noteVisibleToPlayers`), and 0 note changes.
    5. Calls `POST /import` with a legacy `.was-map.json` containing a `faceAdd`, a legacy `noteAdd`, and a legacy `tokenAdd` with `note`/`noteVisibleToPlayers`: expects status 201, `skipped === 1`, and the imported base row contains only the `faceAdd` and stripped `tokenAdd`.
- In `was-web/server/src/__tests__/mapTransfer.test.ts`:
  - Remove `note` and `noteVisibleToPlayers` from the 3D `createToken3DAdd(...)` fixtures (lines ~177, ~469, ~483). Leave all 2D fixtures untouched.

- [ ] **Step 2: Update Playwright E2E test in `was-web/e2e/map3d.test.ts`**

- Update the top comment and section 3 comment (remove "note").
- Replace the GM-only cell note placement block (lines 381–389) with terse narrative comments and assertions verifying:
  - `#map3d-mode-notes` and `#map3d-notes-filter` have count 0.
  - When opening the regular 3D token editor (`FOE`), `#tokenLabel` is visible and `#tokenNoteText` has count 0.
  - When opening the 3D character token editor (`HRO`), `.modal-title` (`Character token`) is visible and `#tokenNoteText` has count 0.
- Remove `hasGmNote` from the PostgreSQL poll check and remove `.popover-body` (`GM Secret`) assertions on `playerPage`.

- [ ] **Step 3: Run full server, shared, and client verification suite**

Run:
```bash
cd was-web && npm run test:shared && npm run test:server && (cd server && npm run lint && npm run build) && npm run typecheck && npm run lint && npm test && npm run build && npm run test:smoke
```
Expected: All suites and builds pass with exit code 0.

- [ ] **Step 4: Commit**

```bash
git add was-web/server/src/__tests__/maps3d.test.ts \
  was-web/server/src/__tests__/mapTransfer.test.ts \
  was-web/e2e/map3d.test.ts
git commit -m "test(3d): update 3D server/E2E tests and cover legacy note backwards compatibility (#496)"
```
