# 3D Maps First Playable Vertical Slice (`#444`–`#450`) — Design

- **Date:** 2026-12-28
- **Status:** Approved (2026-12-28)
- **Version Bump:** Major version bump with this PR — `was-web` `2.1.0 → 3.0.0`, `@wallandshadow/shared` `1.1.0 → 2.0.0`, `@wallandshadow/server` `1.1.0 → 2.0.0` (plus lockfile update)
- **Epic:** [GitHub #440 — Vision for 3D maps](https://github.com/KaiEkkrin/wallandshadow/issues/440)
- **Issues Covered:** `#444`, `#445`, `#446`, `#447`, `#448`, `#449`, `#450` (Phase 1 + Phase 2)
- **Builds On:** `#442` ([3D Maps ADR](../../architecture/3d-maps.md), `was-web/src/models/three3d/`), `#443` (`@wallandshadow/shared` 3D coordinates/changes/tracker, server DB/WS/consolidation)

---

## 1. Intent & Why

Ship the first end-to-end playable, editable **3D Maps** vertical slice onto the test server so the author can build real multi-level 3D maps (`square3d` and `hex3d`), place walls, floors, notes, tokens, and character tokens, and verify semantic 3D Line-of-Sight (LoS) and player movement restrictions live across clients.

Because Phase 0 (`#442` and `#443`) already implemented the native 3D storage format, server WebSocket/consolidation pipeline, SAT-proven disjoint half-slab geometry builder, 3D occupancy texture, cached octahedral Grid-DDA PCSS shader with 100% CPU/GPU parity, camera controller, and `.glb` `AnchorSphere` token loader, pulling Phase 2's multi-level verticality (`#449`, `#450`) into this first vertical slice lets the very first test-server deploy validate *true 3D maps* (balconies, pits, multi-story rooms, vertical LoS through holes, foreground stippling) rather than a tilted 2D map.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
1. **Create & open 3D maps:** `3D Square` (`square3d`) and `3D Hex` (`hex3d`) selectable in `MapEditorModal` with a creation-only `Default floor at Y=0` toggle (`options3d.defaultFloor`, default `true`), clearly labelled in adventure map lists.
2. **Isolated `Map3D` runtime & capability gate:** Route `/adventure/:adventureId/map/:mapId` dispatches on `is3DMapType(map.ty)` to a lazy-loaded `Map3D` page shell with shared navigation/status chrome and a clear unsupported-environment screen for Safari or browsers/GPUs lacking WebGPU and WebGL2.
3. **Production 3D renderer & tabbed cogwheel settings:** Render live synced 3D maps with Tabletop Diorama shading, Luminous Rim edit highlights, disjoint half-slab geometry, infinite `Y=0` default floor (respecting explicit holes), Diablo Persp + Top-Down cameras, foreground Bayer stippling, and a tabbed settings cogwheel modal (`Map settings` owner-only in DB; `3D Display` per-user in `localStorage` for all users, defaulting to **FSR 1**).
4. **Multi-level 3D editing & notes:** Active `Y`-plane stepping (`PageUp`/`PageDown` + HUD `-1`/`+1`), vertical wall painting/erasing with a height brush (`1..N`), horizontal floor & `Y=0` hole painting/erasing with an area brush (`1×1`, `2×2`, `3×3`… on square; radial rings on hex), palette colour selection + eraser, and 2D-style cell-pinned and token-attached **notes** projected from 3D.
5. **Tokens, character tokens & floor support:** Regular and character tokens rendered via `token-pawn.glb` + screen-space circular `AnchorSphere` portrait cutouts (sizes `1–4`, cell-anchored for `1, 3`, vertex-anchored for `2, 4`, no handedness), with stipple-aware direct visible-floor picking for placement/movement, wall/ceiling collision checks, and **any-cell floor support** enforced on all tokens in shared + server validation.
6. **Full 3D semantic LoS & move gating:** Cached `512×512` Octahedral Grid-DDA PCSS + `2×2` silhouette tie-breaker wired to selected tokens and group vision (owner/FFA See All ↔ LoS toggle), hiding out-of-LoS enemy tokens and notes and blocking player moves into darkened cells with 100% CPU/GPU parity across `Y` levels.

### Non-Goals (Deferred to Later Issues)
- Placed coloured light sources, sconce models, and 3-mode lighting radio (`#451`, `#452`, `#462`, `#463`) — shadow map size UI stays deferred until placed lights exist.
- 3D scribble mode (`#453`).
- Multi-form glTF token library beyond the single prototype `token-pawn.glb` (`#454`).
- Token status flags including `flying`, `blind`, `stuck` (`#455`).
- Stylized wall/floor texture library (`#456`).
- 3D floor decals/symbols (`#457`).
- Hardware-RT / enhanced lighting tier (`#458`) and optional 3D analytic hermetic connectivity checks (`#459`).
- 2D painted areas, map images, room tool, and 2D-to-3D map conversion (explicitly non-features in `#440`).
- `Diablo Ortho` and `Free` camera modes in production (explicitly dropped in `#442` ADR; retained only in `/dev/3d-sandbox`).

### Anti-Goals (Failure Conditions)
- **Zero regression to 2D maps** and zero `three/webgpu` bloat added to the 2D route bundle.
- **Zero GPU-to-CPU readbacks on the interactive hot path:** Do not copy the 2D renderer's naive texture-readback patterns (e.g. reading GPU textures for cursor picking or LoS queries) that stall the GPU pipeline. All 3D picking, stipple-skip filtering, and semantic LoS/move checks run analytically on the CPU using shared exact math (`grid3d.ts`, `gridDda3d.ts`, `picking3d.ts`) — zero synchronous or async `readPixels` calls during gameplay.
- **Zero CPU/GPU semantic LoS divergence:** a player must never be able to move into a darkened cell or be blocked from moving into a visibly lit cell on either WebGPU or WebGL2.
- **Zero out-of-LoS leaks:** enemy tokens, token portraits, and hidden notes outside semantic LoS must never render on screen.
- **No GPU resource leaks** on unmount, map switch, backend fallback, or renderer resize.
- **No bypassing the change tracker:** all persistent map mutations go through `Map3DStateMachine` → `live.sendMapChange` WebSocket frames.

---

## 3. Constraints

- **Browser & GPU floor:** Desktop Chromium on Windows and Linux down to RX 570 / Vega APU class GPUs. Primary backend is Three.js `0.188+` `WebGPURenderer` + TSL (`three/webgpu`, `three/tsl`) with automatic WebGL2 fallback. Safari and browsers lacking WebGPU/WebGL2 show an explicit unsupported-browser screen and log a warning.
- **Codebase isolation:** All 3D rendering code lives under `was-web/src/models/three3d/` and 3D UI under `was-web/src/components/map3d/` (plus top-level `Map3D.tsx`), with **zero imports** from `was-web/src/models/three/`.
- **TSL & WebGPU invariants:** Follow every rule in [docs/architecture/3d-maps.md](../../architecture/3d-maps.md#9-implementation-gotchas--hard-won-lessons-threejs-r188-webgpu--tsl) (`.level(float(0.0))` in non-uniform TSL loops, outer loop var materialization, RenderTarget V-flip `1.0 - uv().y`, dedicated `InstancedBufferAttribute` instead of `instanceColor` abuse, shared `DDA_ORIGIN_BIAS`, async readback teardown fencing).
- **CI smoke test:** `npm run test:smoke` must remain dependency-free (no DB/API server) and green against `was-web/build/`.

---

## 4. Approaches Considered

All approaches share the same architectural backbone locked in by `#442` and `#443`: isolated lazy-loaded `Map3D` shell, extracting the shared `WebGPURenderer` / FSR 1 / octahedral-atlas core out of `sandboxEngine.ts` so `/dev/3d-sandbox` and production share one engine, reusing existing React modals/annotations, extending `ILiveData` for typed 3D changes, and adding `any-cell` floor support to `SimpleChangeTracker3D`.

1. **Approach A — 3-PR Phase 1 + Phase 2 Vertical Slice (`#444`–`#450` split into Shell/Viewer → Editing/Tokens/Notes → Semantic LoS):**
   - *Trade-offs:* Smaller reviewable PRs keeping `main` green at each step, but requires maintaining clean intermediate view-only/pre-LoS seams and re-stacking across PRs during manual playtest tuning.
2. **Approach B — Single End-to-End Phase 1 + Phase 2 PR (`#444`–`#450` together) *(Chosen)*:**
   - *Trade-offs:* Larger single PR (~4k–6k LOC), but eliminates multi-PR re-stacking overhead during the expected iterative manual playtesting pass on picking, camera feel, and LoS on the test server. Delivers one complete, directly playtestable vertical slice closing `#444`–`#450`.
3. **Approach C — Strict `Y=0` Phase 1 First (`#444`–`#448`), Multi-Level Phase 2 Second (`#449`–`#450`):**
   - *Trade-offs:* Smaller initial surface, but fails to test the headline 3D verticality on the first test-server deploy and forces immediate rework of picking, toolbar controls, and `SimpleChangeTracker3D`.

**Selected:** **Approach B** (user decision).

---

## 5. Detailed Design

### 5.1 Shared & Server Changes (`@wallandshadow/shared`, `was-web/server/`)

#### Floor-Support Enforcement (`SimpleChangeTracker3D`)
- **Rule (user decision):** Every 3D token must have floor support on **at least one** cell of its base footprint at elevation `anchor.y`:
  - Size `1` (1 cell): that cell's bottom floor face `{ x, y, z, face: 'floor' }` must be solid (`isFaceSolid`).
  - Sizes `2, 3, 4`: at least one cell `c` in `getTokenFootprintCellsAtY3D(ty, anchor, size, anchor.y)` must have `{ x: c.x, y: c.y, z: c.z, face: 'floor' }` solid (`isFaceSolid`, which accounts for `options.defaultFloor` at `y = 0` and explicit `'absent'` holes).
- **Who it applies to (user decision):** Enforced on **all** tokens (owners, FFA, and players alike) in `SimpleChangeTracker3D.tokenAdd(...)`. Matching Wall & Shadow's existing 2D and Phase 0 architecture (`was-web/server/src/services/extensions.ts`, `maps3d.test.ts`), WS `mapChange` and REST `POST /changes` keep fast stateless schema validation (`validateChanges3DArray`), while stateful `SimpleChangeTracker3D` validation (permissions, clipping, floor support, policy caps) runs on receiving clients and during server `consolidateMapChanges` (dropping invalid batches and emitting `resync: true`). The `flying` token flag (`#455`) will cleanly relax this single check later.
- **Removing floors under existing tokens (`faceRemove` / `faceAdd` of `'absent'` hole):**
  - *(Author's call)*: Removing a floor face (or punching an `'absent'` hole at `Y=0`) is rejected if doing so would leave any standing token with **zero** supported base-footprint cells. This keeps persisted map state invariant across consolidation/replay so replaying faces-first in `getConsolidated()` can never fail `tokenAdd()`.
  - Add a shared helper `hasTokenFloorSupport3D(ty, faces, options, anchor, size)` in `packages/shared/src/data/tokenGeometry3d.ts` (or `changeTracking3d.ts`) used by both `tokenAdd`, `faceAdd('absent')`, `faceRemove`, and client placement/move previews.
  - Update any existing Phase 0 unit/server tests in `changeTracking3d.test.ts` / server 3D tests that placed floating `y != 0` tokens without first placing a floor beneath them.

#### Typed 3D WebSocket / Live Data Surface (`ILiveData`)
- Currently `honoWebSocket.ts` already deserialises `Changes3D` via `isChanges3D(c)`, and the server already accepts `Change3D[]` on the `mapChange` WS frame, but `ILiveData` (`packages/shared/src/services/liveData.ts`) and `HonoLiveData` (`was-web/src/services/honoLiveData.ts`) type `sendMapChange` and `watchMapChanges` strictly to 2D `Change[]` / `Changes`.
- Extend `ILiveData` with explicit 3D methods (or typed overloads — *(author's call: explicit `sendMapChange3D` and `watchMapChanges3D` alongside the 2D methods so 2D and 3D callers never need runtime union narrowing or casts)*):
  - `sendMapChange3D(adventureId: string, mapId: string, changes: Change3D[]): Promise<void>`
  - `watchMapChanges3D(mapId: string, onChange: (chs: Changes3D) => void, onError: (e: Error) => void, onReset?: () => void): () => void`
- Add a thin `watchChanges3DAndConsolidate` helper (or genericize `watchChangesAndConsolidate<TChanges extends { incremental: boolean; resync: boolean }>`) in `was-web/src/models/mapChangeConsolidator.ts` so 3D maps inherit identical automatic periodic consolidation and resync-on-conflict behaviour.

### 5.2 Map Creation, Cards, Routing & Capability Gating

#### Map Creation (`MapEditorModal.tsx`) & Adventure Display (`MapCards.tsx`)
- Add `MapType.Square3D` (`3D Square`) and `MapType.Hex3D` (`3D Hex`) to the map type `<select>` in `MapEditorModal.tsx` with human-readable labels (`Hex`, `Square`, `3D Hex`, `3D Square`).
- When creating a new map and `is3DMapType(ty)` is true, show a checkbox: **`Default floor at Y=0`** (default `checked = true`), persisted via `options3d: { defaultFloor }` on `api.createMap(...)` (verify `honoApi.ts` passes `options3d` through on `createMap`!). When editing an existing 3D map, show `Default floor at Y=0` disabled/read-only (matching the server's immutability rule in `extensions.ts:1201`).
- Format map type badges cleanly in `MapCards.tsx` (`Hex map`, `Square map`, `3D Hex map`, `3D Square map`).

#### Route Dispatch & Lazy Loading
- Keep `/adventure/:adventureId/map/:mapId` as the single map URL.
- Split map loading into a lightweight dispatcher at the route boundary:
  - Watch the `IMap` metadata first (before constructing any 2D `MapStateMachine` or loading `three/webgpu`).
  - If `!is3DMapType(map.ty)`: render the existing 2D `MapContextProvider` + `Map` completely untouched.
  - If `is3DMapType(map.ty)`: render `<Suspense fallback={<Throbber />}><LazyMap3DPage ... /></Suspense>` which dynamically imports `Map3DPage` (containing `Map3DContextProvider` + `Map3D` + `three/webgpu`). This guarantees 2D maps pay zero bundle/parse cost for `three/webgpu` and `tsl`.
- Preserve `markMapRecent`, `useDocumentTitle`, `Navigation` breadcrumb (with `adventureName | mapName (objectCount/policyLimit)`), `NetworkStatusBadge`, and `Status` / `ToastCollection` parity.

#### Browser & GPU Capability Gate
- Before initializing `Drawing3D`, run a lightweight capability check (`src/models/three3d/capability3d.ts`):
  1. Detect Safari (WebKit without Chromium/Firefox, per `#440` ADR) → explicitly unsupported.
  2. Probe `navigator.gpu?.requestAdapter()` (WebGPU) and, if unavailable, probe offscreen `canvas.getContext('webgl2')` (automatic WebGL2 fallback).
  3. If neither is available, or if `renderer.init()` throws, display a clean, user-friendly unsupported-environment card inside the map shell (with navigation back to the adventure and details on supported browsers: desktop Chromium on Windows/Linux with WebGPU or WebGL2) and log via `console.warn` / `logError` — never a blank screen or uncaught crash.

### 5.3 Tabbed Cogwheel Modal & Local 3D Display Settings

- **Access rules (user decision):**
  - On 3D maps, the cogwheel button in the left toolbar is visible to **all users** (owners, FFA editors, and regular players).
  - Opening it shows a tabbed `Map3DSettingsModal`:
    - **`Map settings` tab** — rendered **only for the adventure/map owner** (matching server `assertAdventureOwner` on `PATCH /api/adventures/:id/maps/:mapId`). Reuses the existing map-metadata form (`name`, `description`, `ffa`, `enableGroupVision`, read-only `ty` & `defaultFloor`) and saves to PostgreSQL via `api.updateMap(...)` (performing pre-consolidate when toggling `ffa` from `true` to `false`, matching 2D `MapUi.mapEditorSave`).
    - **`3D Display` tab** — rendered for **all users** (default active tab for non-owners; second tab for owners). Persists immediately to `localStorage` (not DB) and updates `Drawing3D` live without reloading the map.
- **`3D Display` settings schema (`localStorage`, user decisions confirmed against `#442` ADR):**
  - **Render Scale:** `'native'` (`Native HiDPI`) | `'100'` (`100% (1×)`, **default**) | `'75'` (`75%`) | `'50'` (`50%`)
  - **Upscaler:** `'fsr1'` (`FSR 1 (EASU+RCAS)`, **default**) | `'bilinear'` (`Bilinear (Fast)`)
  - **Foreground Stippling Mode:** `'corridor'` (`Corridor (+50%)`, **default**) | `'y-slice'` (`Y-Slice`) | `'off'` (`Off`)
  - **Stipple Corridor Width:** continuous slider (e.g. `0.5×` to `2.0×`, **default `1.0×`**, scaling the ADR's `smoothstep(1.72, 3.98, radialDist)` radius via a new `uStippleWidth` uniform in `materials3d.ts`; disabled/hidden when mode is not `'corridor'`).
  - *(Note: Shadow map size `512px`/`256px` is omitted from the UI until Phase 3 adds placed lights, though the storage schema can stay cleanly extensible.)*

### 5.4 Shared 3D Rendering Engine & `Drawing3D` Architecture

#### Extracting the Core from `sandboxEngine.ts`
- Currently [sandboxEngine.ts](file:///workspaces/wallandshadow/was-web/src/models/three3d/sandboxEngine.ts) mixes reusable WebGPU/TSL engine mechanics with sandbox-only preset/benchmark/parity-probe code.
- Extract the shared rendering core into clean modules under `was-web/src/models/three3d/` used by **both** `Drawing3D` (production) and `Sandbox3DEngine` (`/dev/3d-sandbox`):
  - `rendererCore3d.ts`: `WebGPURenderer` init (inspecting `adapter.limits` for `requiredLimits`, automatic WebGL2 fallback), `RenderPipeline` + `FSR1Node` (`denoise = true`) / bilinear scaling, resize, and `_rendererGen`-fenced `dispose()`.
  - `octahedralBaker3d.ts`: `2048×1024` (4×2 × `512×512`) RGBA8 octahedral hit-distance atlas render target + bake pass (baked only when observer positions or wall/floor occupancy change; `0.00 ms` on camera orbit/pan/zoom).
  - Existing modules reused directly: `grid3d.ts`, `geometryBuilder3d.ts`, `occupancyGrid3d.ts`, `gridDda3d.ts`, `octahedral3d.ts`, `materials3d.ts` (extended with `uStippleWidth` uniform and edit-highlight material support), `camera3d.ts`, `tokenLoader3d.ts`.

#### Dynamic Map Bounds, Sliding Occupancy Window & Infinite `Y=0` Floor
- Live 3D maps remain unbounded integer grids (`GridCoord3D`) in storage, while the GPU uses a **sliding occupancy window** (user decision) so `OccupancyGrid3D`'s dense 2D `DataTexture` (`sizeX × (sizeY * sizeZ)`) never blows past WebGPU/WebGL2 `maxTextureDimension2D` or VRAM limits on large or sparse maps:
  - Center the active occupancy window around active viewers and the camera target with generous horizontal/vertical padding (e.g. `±64` cells XZ × sufficient `Y` span covering all nearby levels around the camera/viewers) so zooming out and panning smoothly re-centers the window without exposing hard grid bounds.
  - Keep `OccupancyGrid3D` + `octahedral3d.ts` (`OCT_MAX_DIST = 64.0`) + `materials3d.ts` directly reusable with a **64-cell max LoS sight range**: align CPU (`gridDda3d.ts`) and GPU (`materials3d.ts`) DDA step limits and treat distances beyond `64` cells (or step exhaustion) as **dark / out-of-LoS** (fixing Phase 0's latent bug where step exhaustion returned `visible = true` and could see through distant walls). *(Note: this 64-cell cap is strictly a technical GPU/atlas range ceiling — gameplay short-range circular vision belongs with `#462` later.)*
  - When `options3d.defaultFloor` is `true`, render the `Y=0` implicit floor across a generous render window around the camera target (excluding any cells with explicit `kind: 'absent'` holes) so the ground plane scrolls seamlessly as the user pans/zooms out, while `OccupancyGrid3D` returns `solid` for out-of-window `y === 0` queries when `defaultFloor` is enabled.
  - Keep a crisp, subtle grid overlay on floors (especially on the active `Y` plane) so cell boundaries and vertices read cleanly in Tabletop Diorama style without clutter.
- **Map palette colours:** Map the existing Wall & Shadow palette indices (`colour: number` from `featureColour.ts`) onto wall/floor faces and token tints, reusing the same `ColourSelection` palette (plus `-1` eraser for walls/floors).

### 5.5 Camera, Navigation & Foreground Stippling

- **Production camera modes (per `#442` ADR):**
  1. **`diablo-persp` (default):** `32°` FOV, `50°` pitch, rotatable yaw (`35°` default) and clamped pitch (`28°`–`72°`).
  2. **`top-down`:** `89.2°` pitch, rotatable yaw.
  - Switching camera modes resets camera framing cleanly to that mode's defaults while preserving the current target cell.
- **Mouse & keyboard bindings (matched to 2D [mapUi.ts](file:///workspaces/wallandshadow/was-web/src/models/mapUi.ts) — user decision):**
  - **LMB drag** on empty space in Select mode → **Pan** across the X-Z plane relative to camera yaw.
  - **Ctrl+LMB drag** (plus **Middle-mouse drag** as a non-conflicting convenience alias) → **Rotate** (yaw + clamped pitch in Diablo Persp; yaw in Top-Down).
  - **Shift+LMB drag** in Select mode → **Box multi-select** tokens (projecting token screen rects against the drag marquee, matching 2D).
  - **RMB** → **Context menu** (never hijacked for orbit/pan).
  - **Scroll wheel** (and toolbar `+`/`-` buttons) → **Zoom** (`CameraController3D.zoomBy`).
  - **Arrow keys** → Jog selected token(s) on the X-Z plane if tokens are selected (respecting collision, floor support, and semantic LoS), else smooth-pan camera (matching 2D).
  - **`PageUp` / `PageDown`** (and HUD `-1` / `+1` Y-plane buttons) → Step the active `Y` level up/down by `1`, moving `camera.target.y` and the active editing plane grid along with it.
  - **`O`** / toolbar **Reset to origin** → Recenter target on `(0, 0, 0)` and reset camera yaw/pitch/zoom; **Reset view** restores default yaw/pitch/zoom around the current target; **Target to token** (from player/token info list or context menu, matching 2D `resetView(tokenId)`) centers the camera target on that token's 3D position and sets active `Y` to `token.anchor.y`.
  - **Edit mode hotkeys (matching 2D where applicable):** `S` Select, `T` Token, `C` Character Token, `N` Notes, `W` Walls, `F` Floors, `Escape` cancel drag / return to Select, `Delete` delete selected tokens.
- **Foreground stippling:**
  - `uTargetPos` tracks the camera's look-at target (snapped/centered on the active `Y` plane) so intervening foreground walls, floors above `targetY`, and tokens in the camera-to-target corridor stipple out cleanly using 4×4 ordered Bayer dithering (`corridor` mode with `uStippleWidth`, or `y-slice` above `targetY + 0.95`, or `off`).
  - Strictly visual: never alters occupancy, LoS visibility, or move legality.

### 5.6 3D Picking & Multi-Level Editing

Two distinct picking strategies match user intent:

1. **Building mode picking (Walls, Floors/Holes, Notes) — Active `Y`-Plane Locked:**
   - Intersect the pointer ray with the horizontal plane `Y = activeY` (plus optional subtle active-`Y` reference grid so empty space at `Y != 0` is easy to aim at).
   - **Wall tool (`W`):**
     - Snap the plane intersection to the nearest cell edge (`GridFace3D` with `'f0' | 'f1'` on `square3d`, or `'f0' | 'f1' | 'f2'` on `hex3d`) at `y = activeY`.
     - **Wall height brush (`1..N`, default `1`, e.g. `1..6`):** Toolbar stepper + keyboard shortcuts (`[`/`]` or `+`/`-` when in Wall mode) set how many vertical storeys (`activeY .. activeY + height - 1`) are painted or erased in one click/drag.
     - Click or drag along edges to place walls in `selectedColour` (or erase when `selectedColour === -1` / eraser selected). Show a **Luminous Rim** hover/drag preview mesh before commit.
     - Reject any wall face that slices through an existing token's interior footprint (preview turns invalid/muted; server enforces identically).
   - **Floor tool (`F`):**
     - Snap the plane intersection to the cell `(x, activeY, z)`.
     - **Floor brush size (`1..N`, default `1`, e.g. `1..5`):**
       - On `square3d`: `1×1`, `2×2`, `3×3`, `4×4`, `5×5` square footprint centered/anchored on the hovered cell (plus Shift-drag rectangle fill as an optional convenience, matching 2D Area drag).
       - On `hex3d`: concentric hex rings — radius `0` (1 hex), radius `1` (7 hexes), radius `2` (19 hexes), etc.
     - On `activeY === 0` when `options3d.defaultFloor === true`:
       - Eraser (`selectedColour === -1`) places explicit `{ kind: 'absent' }` floor holes; painting a solid colour removes holes (or paints a coloured solid floor over `Y=0` so builders can tint ground-floor rooms!).
     - On `activeY !== 0` (or `defaultFloor === false`): painting places `{ kind: 'solid' }` floor faces; eraser removes them.
     - Reject erasing/holing any floor face that would strand an existing token with zero floor support, and reject placing a floor that slices horizontally through the interior of a tall (`size >= 2`) token.
   - **Notes tool (`N`):**
     - Click on the active `Y` plane cell (or right-click → Add/Edit note) to open `NoteEditorModal` for cell `{ x, activeY, z }`.

2. **Token selection, placement & drag-move picking — Stipple-Aware Direct Visible-Floor Picking (user decision):**
   - **Token hit-testing:** Raycast against rendered visible (in-LoS) token meshes/bounding volumes (ignoring stippled-out foreground tokens whose center falls inside the active stipple zone) AND check circular screen-space `AnchorSphere` hit areas so clicking a token's portrait always selects it reliably.
   - **Token placement & drag destination:**
     - Raycast against all rendered **solid, visible (in-LoS) floor faces** across *all* `Y` levels, **filtering out** any floor face currently stippled out by the active foreground occluder (evaluating the exact same CPU mirror of the corridor / `y-slice` stipple predicate used in `materials3d.ts`, so what you can see through you can click through!).
     - Take the nearest surviving floor hit `(hx, hy, hz)` → candidate cell/vertex anchor at elevation `y = hy` (snapping to cell center for sizes `1, 3`, or nearest canonical vertex `v` for sizes `2, 4`).
     - If no visible floor is hit (e.g. aiming off an edge on a `defaultFloor: false` map), fall back to intersecting the active `Y` plane.
     - Show a clear Luminous Rim ghost preview at the candidate anchor (valid vs. rejected visual cue when blocked by walls/ceilings, missing floor support, occupied cell, or out-of-LoS darkness).
     - Note for iterative tuning: keep the CPU stipple-skip predicate and raycast priority cleanly isolated in a single module (`picking3d.ts`) so thresholds can be tuned quickly during test-server playtesting.

### 5.7 Tokens, Character Tokens, `AnchorSphere` Portraits & Notes

- **3D token rendering:**
  - Load `token-pawn.glb` once via `tokenLoader3d.ts`, cache its normalized geometry and `AnchorSphere` bounding sphere, and render one tinted 3D piece per visible `IToken3D` scaled by `size` (`1..4`, occupying `size` vertical cells `y .. y + size - 1`).
  - Place cell-anchored tokens (`size 1, 3`) at cell world center and vertex-anchored tokens (`size 2, 4`) at the exact world position of canonical vertex `(x, y, z, v)` (`square3d` corner `(x, y, z)`; `hex3d` sublattice A `v=0` or sublattice B `v=1` — note `grid3d.ts` must be updated to accept `TokenAnchor3D` including `v` rather than sandbox's `v`-less `GridCoord3D`!).
  - Each frame, project every in-LoS token's `AnchorSphere` world center and screen-space radius to a DOM overlay layer rendering the circular portrait cutout from the token's sprite (`spriteManager` / `resolveImageUrl`), or a crisp circular text monogram badge using `token.text` and `token.colour` when the token has no sprite.
- **Token & Character Token CRUD:**
  - Reuse `TokenEditorModal` (add optional `hideOutline?: boolean` prop so 3D maps hide the 2D-only `outline` checkbox), `CharacterTokenEditorModal`, and `TokenDeletionModal`.
  - Use `createTokenSizes(map.ty)` (which already returns `['1', '2', '3', '4']` for `square3d` and `hex3d`) and map between `ITokenProperties` (modal interface) and `IToken3D` (persisted 3D token, preserving `modelId` and `flags`).
  - Support character synchronization on character tokens (resolving character name, sprites, and owner players from `AdventureContext.players`, matching 2D `MapStateMachine` + `spriteManager`).
  - Token drag-move supports both single-token drag and Shift-selected multi-token group drag (emitting batched `Token3DMove` changes).
- **Notes (`MapAnnotations` + `NoteEditorModal`):**
  - Project each visible cell note `{ x, y, z }` (anchored at cell center `(cx, y + 0.5, cz)`) and each visible token's `note` (anchored above the token's `AnchorSphere`) into screen-space NDC `[-1, 1]` each frame when camera or notes change.
  - Gate visibility identically to 2D + 3D LoS:
    - Cell notes: hidden from non-owners/non-FFA if `!visibleToPlayers`, and hidden in LoS mode if the note's cell is outside semantic LoS.
    - Token notes: hidden if the host token is outside semantic LoS or `!noteVisibleToPlayers` for players.
  - Pass projected `IPositionedAnnotation[]` straight into the existing [MapAnnotations.tsx](file:///workspaces/wallandshadow/was-web/src/components/MapAnnotations.tsx) component with the existing toolbar visibility dropdown (`None`, `Map notes only`, `Token notes only`, `All`) and suppress during active camera drags for performance.
- **Context Menu (`Map3DContextMenu`):**
  - Right-click opens a 3D context menu at the cursor with context-sensitive actions: `Edit token <text>` (for picked token), `Add token`, `Add character token`, `Add/Edit note`, `Target camera here`, `Paint walls`, `Paint floors` (no 2D-only `Add image`, `Flip token`, `Paint areas`, `Paint rooms`).

### 5.8 Full 3D Semantic LoS, Group Vision & Move Gating

- **Visibility modes & viewer selection (matching 2D — user decision):**
  - **Builder / `Show whole map` mode** (default for map owner and FFA users):
    - When **no token is selected**: full Tabletop Diorama lighting with zero umbra; all tokens and notes visible.
    - When **one or more tokens are selected**: evaluate LoS from the selected token(s) and **softly dim out-of-LoS areas to ~25% luminance** (via a new `uLosDimFloor` uniform in `materials3d.ts`), while keeping **all tokens and notes visible and interactive** for the GM — matching 2D's owner token-selection UX.
  - **`Group vision` mode** (toolbar toggle for owner/FFA with the 2D group-vision colour picker):
    - Sets `uLosDimFloor = 0.0` (true pitch-black player-eye preview) using the selected group-vision colour set (or currently selected token(s)), and **culls out-of-LoS enemy tokens and hidden notes** so the GM sees exactly what players see.
  - **Player mode** (always active for non-owner players on non-FFA maps, `uLosDimFloor = 0.0`):
    - If the player has selected one or more selectable tokens → emit LoS from those selected tokens.
    - If no token is selected and `map.enableGroupVision` is true → emit LoS from all tokens matching the user's assigned token/character colours, reusing the exact colour-matching semantics of `src/models/groupVision.ts`.
    - If no selectable tokens exist for a player → show the existing `"No tokens available"` toast and dark viewport (matching 2D `Map.tsx`).
  - **Observer eye position:** Reuse `grid3d.ts`'s existing `getTokenEyeWorldPosition` (`anchor.y + Math.max(0.55, s - 0.35)` → `+0.65`, `+1.65`, `+2.65`, `+3.65` for sizes `1..4`, updated to accept `TokenAnchor3D` with vertex `v`). This keeps head-height eyes above integer `Y` planes (allowing tall creatures to see over low parapets) and preserves 100% compatibility with `/dev/3d-sandbox` and `three3dDda.test.ts`.
  - **>8 simultaneous viewers edge case (`*(author's call)*`):** The `2048×1024` octahedral atlas holds `MAX_VIEWERS = 8` observers. If a map has >8 active group-vision tokens simultaneously, prioritize the 8 closest to the camera target (always prioritizing explicitly selected tokens first) and evaluate the exact same active-viewer list on CPU so CPU move legality and GPU visibility stay 100% identical.
- **Elevated balcony / upper-ledge floor visibility (user decision):**
  - When a lower-level viewer (`eye.y < floor.y`) looks up at an open upper-level balcony, the balcony's top floor surface (`n = +Y`) is geometrically back-facing to `eye`. Under **Option A (chosen)**, upward-facing floor tops evaluate LoS against the open cell directly above them (still blocked by sealed walls/ceilings, so closed upper rooms remain pitch black), lighting up open visible ledges so ground-level players can both see the ledge surface and drag tokens directly onto it with 100% visual-to-movement parity.
  - **Signposted toggle for later A/B testing (user decision):** Gate this upper-ledge floor visibility cleanly behind a single clearly named constant/flag (e.g. `ENABLE_UPPER_LEDGE_FLOOR_VISIBILITY = true`) shared across shader evaluation (`materials3d.ts`) and CPU picking/LoS (`picking3d.ts`, `gridDda3d.ts`) so flipping it to `false` lets us test strict geometric face-visibility (Option B) easily.
- **GPU rendering & CPU parity:**
  - Bake the `2048×1024` octahedral hit-distance atlas whenever active viewer positions or face occupancy change (`0.00 ms` during camera orbit/pan/zoom).
  - Run `octahedral-pcss` + `2×2` silhouette tie-breaker in `materials3d.ts` (mode `los-only`, zero placed lights in this slice), aligned with the 64-cell max LoS sight range so step exhaustion / out-of-range always yields `0.0` (dark) on both CPU and GPU.
  - **Entity culling:** In Player mode and Owner/FFA `Group vision` preview mode, hide any non-owned enemy token whose occupied cells are not visible via CPU `isCellVisibleToAnyViewer` (`gridDda3d.ts` with identical `DDA_ORIGIN_BIAS`), hide its DOM `AnchorSphere` portrait, and hide out-of-LoS notes.
  - **Semantic move restriction:** When a non-owner player (on a non-FFA map) drags or jogs a token to candidate `newAnchor`:
    - Require at least one base-footprint cell — and for size `1` the exact cell — to be CPU-visible to the active viewer set via `isCellVisibleToAnyViewer` (matching the floor-support intuition so a large token isn't blocked from stepping into a lit doorway frame). *(Author's call.)*
    - Rejected moves display an invalid preview during drag and are rejected cleanly with feedback on drop.

### 5.9 Map Info Panel & Player Presence
- Reuse `MapInfo` / `MapInfoCard` / `PlayerInfoList` in the top-right chrome so players and GMs can see online presence, adventure characters, and click a token/player to **Target to token** (`resetView(tokenId)`), matching 2D `Map.tsx`.

---

## 6. Verification Strategy

1. **Shared unit tests (`npm run test:shared`):**
   - `any-cell` floor-support rules for sizes `1..4` on both `square3d` and `hex3d`, `defaultFloor: true` vs `false`, `Y=0` explicit `'absent'` holes, rejecting floor removal / hole creation that strands a token, and consolidation replay invariants.
2. **Server integration tests (`npm run test:server`):**
   - Creating `square3d`/`hex3d` maps with `defaultFloor` on/off, verifying consolidation rejects unfloored token placements and stranding floor removals (triggering `resync: true`), and full consolidation round-trips against real PostgreSQL.
3. **Client unit tests (`npm test`):**
   - `picking3d.ts` (ray-plane snapping for square/hex edges & cells, wall height & floor area brush enumeration, stipple-aware direct-floor hit filtering), `displaySettings3d.ts` (`localStorage` defaults incl. FSR 1 + validation), `Map3DStateMachine` optimistic apply/rollback + semantic LoS move gating + group vision viewer selection, and `vertex`-anchored `TokenAnchor3D` world transforms in `grid3d.ts`.
4. **Build, lint, typecheck & smoke (`npm run typecheck && npm run lint && npm run build && npm run test:smoke`):**
   - Confirm 2D smoke test passes and `three/webgpu` is split into an async chunk.
5. **Automated GPU & E2E verification (`npm run test:3d-gpu` + Playwright E2E against live Hono+Vite dev servers):**
   - `/dev/3d-sandbox` GPU suite stays 100% green after `rendererCore3d` / `octahedralBaker3d` extraction (zero WGSL/GLSL errors, 100% CPU/GPU parity on WebGPU & WebGL2).
   - E2E flow: create 3D Square & 3D Hex maps → toggle `3D Display` settings → paint multi-level walls & floors + punch a `Y=0` hole → place regular + character tokens + notes → verify live sync across two contexts → switch to player view → verify semantic LoS hides occluded enemy token/note and blocks moving into darkened cells → verify unsupported-browser fallback screen when WebGPU & WebGL2 are unavailable.
6. **Manual test-server playtesting:** Deploy the branch to the test server and iterate on picking/camera ergonomics as needed before merging — specifically including a stress check of **zooming out + panning down** to try to defeat the sliding occupancy / infinite-floor window and verify no hard bounds appear on screen.

---

## 7. Left to the Builder

- Exact decomposition of `rendererCore3d.ts` / `octahedralBaker3d.ts` / `Drawing3D` vs `Sandbox3DEngine` (as long as both share the renderer/octahedral pipeline and `/dev/3d-sandbox` stays green).
- Exact visual styling of the active-`Y` reference grid, hover/drag Luminous Rim ghost meshes, invalid-placement red/amber tint, and selection ring.
- Exact `localStorage` key name and debounce interval for saving `3D Display` settings.
- Exact brush-size/height toolbar UI controls and secondary keyboard shortcuts (e.g. `[`/`]` or `1`–`5`) alongside the toolbar steppers.
- Exact chunking/caching strategy for rebuilding instanced geometry and expanding dynamic occupancy bounds cleanly as maps grow.
