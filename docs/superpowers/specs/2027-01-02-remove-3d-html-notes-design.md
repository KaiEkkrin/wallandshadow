# Remove HTML Notes from 3D Maps (#496) — Design

**Issue:** [#496](https://github.com/KaiEkkrin/wallandshadow/issues/496) (Part of #440, Phase 4 — Minimum Viable Adventure)
**Date:** 2027-01-02
**Size:** Small change

## Intent & Why

Remove HTML-over-the-canvas map notes and token notes from 3D maps (`square3d`, `hex3d`), making HTML notes a 2D-map-only feature. On 3D maps, floating HTML popovers behave awkwardly in 3D perspective and easily swallow canvas clicks. Token annotations are superseded by visible 3D token flags (#455), and map location labels will be superseded by a future 3D Signpost feature (Phase 6).

## Goals

- Remove all 3D map-note and token-note UI, shortcuts, overlays, projection, and change emission.
- Preserve backwards-compatible loading, replay, consolidation, export, and import for existing saved 3D maps (and `.was-map.json` exports) that already contain legacy `noteAdd` / `noteRemove` changes or `token.note` / `token.noteVisibleToPlayers` fields.
- Keep 2D map notes and 2D token notes completely unchanged.

## Non-Goals

- Implementing 3D token flags (#455) or 3D Signposts (Phase 6).
- Modifying 2D map note or 2D token note behaviour, types, or UI.
- Running a destructive database migration over `map_changes` (existing maps are naturally cleaned up on next consolidation).

## Anti-Goals

- Breaking existing saved 3D maps when opened in the browser, consolidated, exported, or imported.
- Allowing stale clients to continue persisting new `noteAdd` / `noteRemove` changes on 3D maps.
- Accidentally hiding or clearing notes on 2D maps.

## Constraints

- Persisted 3D rows in PostgreSQL stream directly over WebSocket to the browser (`HonoWebSocket.decode`) *without* passing through `validateChanges3D`, so runtime replay in `trackChanges3D` must also tolerate legacy `noteAdd` / `noteRemove` items directly.
- Server consolidation (`consolidateMapChanges` in `was-web/server/src/services/extensions.ts`) returns `validateChanges3D(ty, baseRow.changes)` directly when `incrementalRows.length === 0`, which is also used by `exportMap`.
- Live incoming WS/REST writes validate via `validateChanges3DArray`, and `.was-map.json` imports validate via `validateChange3D`.
- Follow `AGENTS.md` strict TypeScript rules (no `any`, avoid `as` casts, use type guards + discriminated unions).

## Approaches Considered

1. **Clean removal + boundary tolerance (Selected):**
   - Remove `IAnnotation3D`, `Note3DAdd`, `Note3DRemove`, `SimpleChangeTracker3D.notes`, and `IToken3D.note` / `noteVisibleToPlayers` from the 3D domain model.
   - `validateToken3D` stops requiring and silently drops legacy `note` / `noteVisibleToPlayers`.
   - `validateChanges3D` (persisted DB reads) silently filters out legacy `noteAdd` / `noteRemove` items.
   - `validateChange3D` / `validateChanges3DArray` (live writes & `.was-map.json` import) rejects `noteAdd` / `noteRemove` — stopping new dead writes while letting `prepareMapImport` cleanly count legacy exported notes as `skipped`.
   - `trackChanges3D` ignores raw runtime `noteAdd` / `noteRemove` objects as silent no-ops (no `objectCount` change, no failure).
   - **Why selected:** Eliminates dead note types from `Change3D` / `IToken3D` and stops new dead note writes while preserving 100% compatibility across live WS replay, consolidation, export, and import.
2. **Keep deprecated `Note3DAdd` / `Note3DRemove` in `Change3D` as no-op variants (Rejected):**
   - Leaves dead note types across the 3D union indefinitely and still allows stale clients to persist new note rows to PostgreSQL.

## Decided Design

- **Shared (`@wallandshadow/shared`):**
  - Remove `IAnnotation3D` / `createAnnotation3DDictionary` and `IToken3D.note` / `noteVisibleToPlayers` (`feature3d.ts`).
  - Remove `Note3DAdd`, `Note3DRemove`, `createNote3DAdd`, `createNote3DRemove`, `validateAnnotation3D`; add `isLegacyNoteChange3D(raw: unknown): boolean`; strip legacy note changes in `validateChanges3D` and ignore legacy token note fields in `validateToken3D` (`change3d.ts`).
  - Remove `notes` tracking from `IChangeTracker3D` / `SimpleChangeTracker3D`; ignore `isLegacyNoteChange3D` items in `trackChanges3D` and `netObjectCount3D` (`changeTracking3d.ts`).
  - Remove `noteAdd` / `noteRemove` handling from `prepare3DImport` (`mapTransfer.ts`) so legacy exported notes are counted in `skipped`.
- **3D Rendering & Controllers:**
  - Remove `ProjectedNote3D`, `Drawing3DNoteInput`, `Drawing3DSnapshot.notes`, `Drawing3DTokenInput.note` / `noteVisibleToPlayers`, and all note projection from `drawing3d.ts`; narrow `onOverlaysUpdate` to `(tokens: readonly ProjectedTokenOverlay3D[]) => void`.
  - Remove `'notes'` from `EditMode3D`, remove note getters/builders/projection state from `map3dStateMachine.ts`, and stop populating token note fields in `buildTokenSaveChanges`.
  - Remove `notes` edit mode, `N` shortcut, `placeNote` drag, and note editor/context-menu state & methods from `map3dUi.ts`.
- **3D UI & Shared Token Modals:**
  - Add `hideNote?: boolean` (default `false`, mirroring `hideOutline`) to `TokenEditorModal.tsx` and `CharacterTokenEditorModal.tsx`; pass `hideNote={true}` from `Map3D.tsx`.
  - Remove `notes` mode button and the "Notes visibility" dropdown (`#map3d-notes-filter`) from `Map3DControls.tsx`.
  - Remove Add/Edit note menu item and `note` / `editNote` props from `Map3DContextMenu.tsx`.
  - Remove `MapAnnotations`, `NoteEditorModal`, annotation state, and note converters from `Map3D.tsx`.
  - Remove 3D note references from `PlayerHelp.tsx` while keeping 2D help unchanged.

## Left to the Builder

- Exact test fixture updates across shared, client unit, server integration, and Playwright E2E suites.
