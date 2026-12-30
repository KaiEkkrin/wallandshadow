# 3D Maps First Playable Vertical Slice (`#444`–`#450`) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver the first end-to-end playable, multi-level editable 3D Maps vertical slice (`square3d` and `hex3d`, closing `#444`–`#450`) in one cohesive PR with a major version bump (`was-web` `3.0.0`, `@wallandshadow/shared` `2.0.0`, `@wallandshadow/server` `2.0.0`), ready to deploy to the test server for manual playtesting.

**Architecture:** Dispatch `/adventure/:adventureId/map/:mapId` on `is3DMapType(map.ty)` to a lazy-loaded `Map3D` route completely isolated from the 2D `MapStateMachine` / `src/models/three/` stack (keeping `three/webgpu` out of the 2D bundle). Extract the reusable `WebGPURenderer` + `FSR1Node` + cached `512×512` Octahedral Grid-DDA atlas pipeline out of `sandboxEngine.ts` into shared `three3d/` core modules, build 100%-CPU analytical picking (`picking3d.ts`, zero GPU readbacks), a sliding occupancy window with 64-cell max LoS range, `Map3DStateMachine` + `Map3DUi` matching 2D input bindings, and a tabbed cogwheel settings modal (`Map settings` owner-only in DB; `3D Display` per-user in `localStorage` with FSR 1 default).

**Tech Stack:** React 19, TypeScript (strict), Three.js `0.188+` (`three/webgpu`, `three/tsl`, `FSR1Node`), Vite, RxJS, React-Bootstrap, Hono + PostgreSQL + Drizzle ORM, Vitest, Playwright.

**Spec:** [docs/superpowers/specs/2026-12-28-3d-maps-vertical-slice-design.md](../specs/2026-12-28-3d-maps-vertical-slice-design.md)

## Global Constraints

- **Major version bump:** `was-web` `2.1.0 → 3.0.0`, `@wallandshadow/shared` `1.1.0 → 2.0.0`, `@wallandshadow/server` `1.1.0 → 2.0.0`, and synced `was-web/package-lock.json`.
- **Zero 2D regression & bundle isolation:** Zero imports from `was-web/src/models/three/` inside `three3d/` or `components/map3d/`; `three/webgpu` and `three/tsl` must be code-split into the lazy `Map3D` chunk and never bundled into the 2D `Map` chunk.
- **Zero GPU-to-CPU readbacks on the interactive hot path:** No `readPixels` / `readRenderTargetPixelsAsync` during gameplay; all picking, stipple-skip filtering, and semantic LoS/move checks run analytically on CPU with shared `DDA_ORIGIN_BIAS = (0.0017, 0.0011, 0.0023)`.
- **Browser & GPU floor:** Desktop Chromium (Windows/Linux) down to RX 570 / Vega APU via `WebGPURenderer` + automatic WebGL2 fallback; Safari and browsers lacking WebGPU+WebGL2 show an explicit unsupported-environment view and log a warning.
- **TSL & WebGPU invariants:** Follow `docs/architecture/3d-maps.md` §9 (`.level(float(0.0))` in non-uniform TSL loops, outer loop var materialization, RenderTarget V-flip `1.0 - uv().y`, dedicated `InstancedBufferAttribute`, `_rendererGen`-fenced `dispose()`, single-owner GPU disposal).
- **All map mutations via WebSocket:** Submit all persistent edits through `Map3DStateMachine` → `live.sendMapChange3D(...)`; stateful validation runs on clients and during server `consolidateMapChanges`.
- **Type safety & error handling:** No `any` or unsafe casts; log all errors via `logError` / `console.warn` and surface failures to users.
- **CI smoke test:** `npm run test:smoke` remains dependency-free (no DB/API server) and green against `was-web/build/`.

## Review Focus

1. **Stranding floor removal beneath standing tokens:** Deleting a floor or punching a `Y=0` hole must fail when it leaves a standing token with zero supported base cells, yet succeed when a size `2–4` token retains at least one other supported base cell → pinned in **Task 1**.
2. **Large/sparse coordinates & >64-cell sightlines:** Placing features at distant coordinates (e.g. `(500, 0, 500)`) or 200 cells apart must slide the occupancy window cleanly without exceeding WebGPU/WebGL2 `maxTextureDimension2D`, and rays beyond 64 cells (or exhausting DDA steps) must resolve to `visible: false` (dark) identically on CPU and GPU → pinned in **Task 4** and **Task 6**.
3. **StrictMode unmount / map-switch race during async `WebGPURenderer.init()`:** Unmounting or switching maps while `renderer.init()` is in flight must fence teardown cleanly via `_rendererGen` without `AbortError` or leaked GPU resources → pinned in **Task 5**.
4. **Corrupted or unavailable `localStorage` for `3D Display` settings:** Invalid JSON, unknown enum values, `NaN` corridor width, or throwing `Storage` calls must fall back cleanly to defaults (`renderScale: '100'`, `upscaler: 'fsr1'`, `stippleMode: 'corridor'`, `stippleCorridorWidth: 1.0`) → pinned in **Task 3**.
5. **Player with zero assigned tokens / non-owner cogwheel access:** A player with zero selectable tokens must see pitch-black LoS with zero leaked enemy tokens/notes and the `"No tokens available"` toast, while still being able to open the cogwheel modal to access `3D Display` (and NOT `Map settings`) → pinned in **Task 8** and **Task 10**.

---

## File Map Overview

| Area | Files Created / Modified | Responsibility |
| --- | --- | --- |
| Versions & Shared | `was-web/package.json`, `packages/shared/package.json`, `server/package.json`, `packages/shared/src/data/tokenGeometry3d.ts`, `changeTracking3d.ts`, `services/liveData.ts` | Major version bump, `any-cell` floor support & stranding-removal guard, typed `ILiveData` 3D methods |
| Client Services | `src/services/honoWebSocket.ts`, `honoLiveData.ts`, `src/models/mapChangeConsolidator.ts` | Typed 3D WS send/watch + generic consolidation/resync loop |
| Creation & Settings | `src/components/MapEditorModal.tsx`, `MapCards.tsx`, `TokenEditorModal.tsx`, `src/models/three3d/displaySettings3d.ts`, `capability3d.ts`, `src/components/map3d/Map3DSettingsModal.tsx`, `Unsupported3DBrowser.tsx` | 3D map creation + `defaultFloor`, map type formatting, localStorage 3D display settings (FSR 1 default), capability gate, tabbed cogwheel modal |
| Shared 3D Engine | `src/models/three3d/grid3d.ts`, `gridDda3d.ts`, `materials3d.ts`, `rendererCore3d.ts`, `octahedralBaker3d.ts`, `slidingWindow3d.ts`, `sandboxEngine.ts` | `TokenAnchor3D` vertex `v` math, 64-cell LoS parity & `ENABLE_UPPER_LEDGE_FLOOR_VISIBILITY`, `uStippleWidth` & `uLosDimFloor`, extracted WebGPU/FSR1/atlas core, sliding occupancy window |
| Production 3D Engine | `src/models/three3d/drawing3d.ts`, `picking3d.ts`, `map3dStateMachine.ts`, `map3dUi.ts` | Production renderer, 100%-CPU analytical picking & stipple-aware floor raycast, 3D state machine + LoS move gating, 2D-matched mouse/key UI controller |
| 3D Page & UI | `src/components/map3d/Map3DControls.tsx`, `Map3DContextMenu.tsx`, `Map3DTokenOverlays.tsx`, `Map3D.css`, `src/Map3D.tsx`, `src/MapRoute.tsx`, `src/components/MapContextProvider.tsx`, `src/App.tsx` | Lazy-loaded `Map3D` page, toolbar, context menu, `AnchorSphere` portrait layer, route dispatch |
| Tests | `packages/shared/src/data/changeTracking3d.test.ts`, `tokenGeometry3d.test.ts`, `server/src/__tests__/maps3d.test.ts`, `unit/three3dDda.test.ts`, `unit/displaySettings3d.test.ts`, `unit/slidingWindow3d.test.ts`, `unit/picking3d.test.ts`, `unit/map3dStateMachine.test.ts`, `e2e/tests/map3d.spec.ts` | Full unit, server integration, GPU sandbox, smoke, and Playwright E2E coverage |

---

### Task 1: Feature Branch, Major Version Bump & Shared/Server Floor-Support Rules

**Files:**
- Modify: `was-web/package.json`, `was-web/packages/shared/package.json`, `was-web/server/package.json`, `was-web/package-lock.json`
- Modify: `was-web/packages/shared/src/data/tokenGeometry3d.ts`
- Modify: `was-web/packages/shared/src/data/changeTracking3d.ts`
- Modify: `was-web/packages/shared/src/index.ts` (verify new helpers are re-exported)
- Test: `was-web/packages/shared/src/data/tokenGeometry3d.test.ts`, `was-web/packages/shared/src/data/changeTracking3d.test.ts`, `was-web/server/src/__tests__/maps3d.test.ts`

**Interfaces:**
- Produces in `@wallandshadow/shared`:
  - `getTokenBaseFloorFaces3D(ty: MapType3D, anchor: TokenAnchor3D, size: TokenSize3D): GridFace3D[]`
  - `hasTokenFloorSupport3D(ty: MapType3D, faces: IFeatureDictionary3D<GridFace3D, IFace3D>, options: IMapOptions3D, anchor: TokenAnchor3D, size: TokenSize3D): boolean`
  - `SimpleChangeTracker3D.hasTokenFloorSupport(anchor: TokenAnchor3D, size: TokenSize3D): boolean`

- [ ] **Step 1: Create feature branch and commit spec + plan**

```bash
git checkout -b feat/3d-maps-vertical-slice
git add docs/superpowers/specs/2026-12-28-3d-maps-vertical-slice-design.md docs/superpowers/plans/2026-12-28-3d-maps-vertical-slice.md
git commit -m "docs: add 3D maps vertical slice design spec and plan (#440)"
```

- [ ] **Step 2: Apply major version bump across workspace packages**

Update versions:
- `was-web/package.json`: `"version": "3.0.0"`
- `was-web/packages/shared/package.json`: `"version": "2.0.0"`
- `was-web/server/package.json`: `"version": "2.0.0"`
Run `cd was-web && npm install --package-lock-only` to sync `package-lock.json`.

- [ ] **Step 3: Write failing shared unit tests for `any-cell` floor support & stranding floor removal**

In `was-web/packages/shared/src/data/tokenGeometry3d.test.ts` and `changeTracking3d.test.ts`, add tests covering:
- `getTokenBaseFloorFaces3D`: size 1 returns 1 floor face; square size 2 returns 4, size 3 returns 9, size 4 returns 16; hex size 2 returns 3, size 3 returns 7, size 4 returns 12 — all at `y = anchor.y` with `face: 'floor'`.
- `SimpleChangeTracker3D.tokenAdd`:
  - Size 1 at `y = 0` succeeds when `defaultFloor: true`, fails when `defaultFloor: false` and no explicit floor exists, fails when an `'absent'` hole sits at `(x, 0, z)`.
  - Size 1 at `y = 1` fails without a floor, succeeds after placing `{ x, y: 1, z, face: 'floor', kind: 'solid' }`.
  - Size 2–4 on `square3d` and `hex3d` succeeds when **any single** base-footprint cell has a solid floor (even with holes/empty air under other footprint cells), and fails when zero base cells have a solid floor.
  - Floor support is enforced for BOTH owner and non-owner users.
- **Review Focus #1 (stranding floor removal):**
  - `faceRemove` on an explicit `y = 1` floor fails if a size-1 token stands on it, or if it is the *last* remaining supported cell under a size-2 token; succeeds if a size-2 token still has another supported base cell.
  - `faceAdd({ kind: 'absent' })` at `y = 0` (`defaultFloor: true`) fails if it would strand a standing token with zero supported cells; succeeds if a size-2 token still has another supported base cell.

- [ ] **Step 4: Run shared tests to verify failure**

Run: `cd was-web && npm run test:shared`
Expected: FAIL (missing `getTokenBaseFloorFaces3D` / floor-support assertions fail).

- [ ] **Step 5: Implement floor-support helpers & `SimpleChangeTracker3D` guards**

- In `was-web/packages/shared/src/data/tokenGeometry3d.ts`:
  - Add `getTokenBaseFloorFaces3D(ty, anchor, size)` mapping `getTokenFootprintCellsAtY3D(ty, anchor, size, anchor.y)` to `{ x, y: anchor.y, z, face: 'floor' }`.
  - Add `hasTokenFloorSupport3D(ty, faces, options, anchor, size)` returning `true` iff at least one face in `getTokenBaseFloorFaces3D` satisfies `isFaceSolid3D(faces, face, options)`.
- In `was-web/packages/shared/src/data/changeTracking3d.ts`:
  - Add `hasTokenFloorSupport(anchor, size)` delegating to `hasTokenFloorSupport3D`.
  - In `tokenAdd(...)`: after interior-face collision check, reject (`return false`) if `!this.hasTokenFloorSupport(feature.anchor, feature.size)`.
  - Add helper `wouldRemovingFloorStrandAnyToken(position: GridFace3D): boolean` checking only when `position.face === 'floor'`: check if `this._tokens.at({ x: position.x, y: position.y, z: position.z })` exists and sits at `token.anchor.y === position.y`; if so, verify whether any *other* face in `getTokenBaseFloorFaces3D(this._ty, token.anchor, token.size)` (other than `position`) is solid.
  - Call `wouldRemovingFloorStrandAnyToken(feature.position)` inside `faceAdd` when `feature.kind === 'absent'`, and inside `faceRemove` when removing a `'solid'` floor (when `defaultFloor` doesn't leave `y=0` still solid beneath it!).
- Update any existing Phase 0 fixtures in `changeTracking3d.test.ts` and `server/src/__tests__/maps3d.test.ts` that placed `y != 0` tokens in mid-air without placing a floor first, and add server consolidation tests in `maps3d.test.ts` verifying consolidation drops unfloored token placements and stranding floor removals (emitting `resync: true`).

- [ ] **Step 6: Verify shared & server tests pass and commit**

Run: `cd was-web && npm run test:shared && npm run test:server`
Expected: PASS (all shared and server tests green).

```bash
git add was-web/package.json was-web/package-lock.json was-web/packages/shared/ was-web/server/
git commit -m "feat(3d): bump major versions and enforce any-cell token floor support (#450)"
```

---

### Task 2: Typed 3D WebSocket / Live Data Surface & Generic Consolidator

**Files:**
- Modify: `was-web/packages/shared/src/services/liveData.ts`
- Modify: `was-web/src/services/honoWebSocket.ts`
- Modify: `was-web/src/services/honoLiveData.ts`
- Modify: `was-web/src/models/mapChangeConsolidator.ts`
- Test: `was-web/unit/mapChangeConsolidator3d.test.ts`

**Interfaces:**
- Produces on `ILiveData` (`@wallandshadow/shared`):
  - `watchMapChanges3D(mapId: string, onNext: (changes: Changes3D) => void, onError?: (error: Error) => void, onSubscribed?: () => void): () => void`
  - `sendMapChange3D(adventureId: string, mapId: string, changes: Change3D[]): Promise<void>`
- Produces in `was-web/src/models/mapChangeConsolidator.ts`:
  - `watchChanges3DAndConsolidate(live, api, adventureId, mapId, onNext: (chs: Changes3D) => boolean, onReset: () => void, onError?: ..., resyncIntervalMillis?: number): (() => void) | undefined`

- [ ] **Step 1: Write failing unit tests for `watchChanges3DAndConsolidate`**

In `was-web/unit/mapChangeConsolidator3d.test.ts`:
- Test base `Changes3D` triggers `onReset()` then `onNext(chs)`.
- Test duplicate non-resync base `Changes3D` is skipped.
- Test failed incremental `onNext(chs) === false` triggers `api.consolidateMap(adventureId, mapId, true)`.
- Test fatal base failure throws `"Invalid base change -- map corrupt"`.

- [ ] **Step 2: Run test to verify failure**

Run: `cd was-web && npx vitest run unit/mapChangeConsolidator3d.test.ts`
Expected: FAIL (`watchChanges3DAndConsolidate` not exported).

- [ ] **Step 3: Implement `ILiveData` 3D methods, `HonoWebSocket`/`HonoLiveData`, and `watchChanges3DAndConsolidate`**

- Add `watchMapChanges3D` and `sendMapChange3D` to `ILiveData` (`packages/shared/src/services/liveData.ts`) and check any mock implementations of `ILiveData` in `was-web/unit/` so `npm run typecheck` stays green.
- In `honoWebSocket.ts`: widen internal `sendMapChange(adventureId, mapId, chs: Change[] | Change3D[])` (wire frame `{ type: 'mapChange', ackId, adventureId, mapId, chs, idempotencyKey }` is identical).
- In `honoLiveData.ts`: add `watchMapChanges3D` validating frames via `isChanges3D` (logging via `logError` on malformed frames) and `sendMapChange3D` delegating to `this.getSocket().sendMapChange`.
- In `mapChangeConsolidator.ts`: extract internal generic `watchChangesGeneric` shared by `watchChangesAndConsolidate` (2D, unchanged signature) and `watchChanges3DAndConsolidate` (3D).

- [ ] **Step 4: Run unit tests & typecheck and commit**

Run: `cd was-web && npx vitest run unit/mapChangeConsolidator3d.test.ts && npm run typecheck`
Expected: PASS.

```bash
git add was-web/packages/shared/src/services/liveData.ts was-web/src/services/ was-web/src/models/mapChangeConsolidator.ts was-web/unit/
git commit -m "feat(3d): add typed 3D live data methods and change consolidator (#444)"
```

---

### Task 3: 3D Map Creation UI, Display Settings Store, Capability Gate & Tabbed Cogwheel Modal

**Files:**
- Modify: `was-web/src/components/MapEditorModal.tsx`
- Modify: `was-web/src/components/MapCollection.tsx` (forward `options3d` on `api.createMap`)
- Modify: `was-web/src/components/MapCards.tsx`
- Create: `was-web/src/models/three3d/displaySettings3d.ts`
- Create: `was-web/src/models/three3d/capability3d.ts`
- Create: `was-web/src/components/map3d/Map3DSettingsModal.tsx`
- Create: `was-web/src/components/map3d/Unsupported3DBrowser.tsx`
- Test: `was-web/unit/displaySettings3d.test.ts`, `was-web/unit/capability3d.test.ts`

**Interfaces:**
- Produces in `displaySettings3d.ts`:
  - `DisplaySettings3D = { renderScale: RenderScaleMode; upscaler: UpscalerMode; stippleMode: 'corridor' | 'y-slice' | 'off'; stippleCorridorWidth: number }`
  - `DEFAULT_DISPLAY_SETTINGS_3D: DisplaySettings3D` (`renderScale: '100'`, `upscaler: 'fsr1'`, `stippleMode: 'corridor'`, `stippleCorridorWidth: 1.0`)
  - `loadDisplaySettings3D(storage?: Storage): DisplaySettings3D`
  - `saveDisplaySettings3D(settings: DisplaySettings3D, storage?: Storage): void`
- Produces in `capability3d.ts`:
  - `Capability3DResult = { supported: true; preferredBackend: 'webgpu' | 'webgl2' } | { supported: false; reason: 'safari' | 'no-gpu'; message: string }`
  - `detect3DCapability(env?: { userAgent?: string; hasWebGpu?: () => Promise<boolean>; hasWebGl2?: () => boolean }): Promise<Capability3DResult>`
- Produces in `Map3DSettingsModal.tsx`:
  - `<Map3DSettingsModal show isOwner map handleClose handleSaveMap displaySettings onChangeDisplaySettings />`

- [ ] **Step 1: Write failing unit tests for `displaySettings3d.ts` and `capability3d.ts`**

- In `was-web/unit/displaySettings3d.test.ts` (pins **Review Focus #4**):
  - Returns exact defaults (`renderScale: '100'`, `upscaler: 'fsr1'`, `stippleMode: 'corridor'`, `stippleCorridorWidth: 1.0`) when empty.
  - Round-trips valid settings through `saveDisplaySettings3D` / `loadDisplaySettings3D`.
  - Falls back cleanly on malformed JSON, unknown enum values, `NaN`/out-of-range `stippleCorridorWidth` (clamped to `[0.5, 2.0]`), and throwing `Storage.getItem`/`setItem` (logging warning, never throwing).
- In `was-web/unit/capability3d.test.ts`:
  - Safari desktop UA (`Version/18.0 Safari/605.1.15` without `Chrome`/`Chromium`) → `{ supported: false, reason: 'safari', ... }`.
  - Chrome UA with WebGPU available → `{ supported: true, preferredBackend: 'webgpu' }`.
  - Chrome UA without WebGPU but with WebGL2 → `{ supported: true, preferredBackend: 'webgl2' }`.
  - Chrome UA with neither WebGPU nor WebGL2 → `{ supported: false, reason: 'no-gpu', ... }`.

- [ ] **Step 2: Run tests to verify failure**

Run: `cd was-web && npx vitest run unit/displaySettings3d.test.ts unit/capability3d.test.ts`
Expected: FAIL (modules do not exist yet).

- [ ] **Step 3: Implement `displaySettings3d.ts`, `capability3d.ts`, `Unsupported3DBrowser.tsx`, `Map3DSettingsModal.tsx`, `MapEditorModal.tsx`, and `MapCards.tsx`**

- `displaySettings3d.ts`: implement exact schema, validation, clamping (`[0.5, 2.0]`), and try/catch around `localStorage` logging warnings via `console.warn`.
- `capability3d.ts`: Safari UA check (`Safari` present and none of `Chrome|Chromium|Edg|OPR|Firefox|CriOS|FxiOS`), then probe `navigator.gpu?.requestAdapter()`, else offscreen `<canvas>.getContext('webgl2')`.
- `Unsupported3DBrowser.tsx`: clean dark card inside map layout showing clear explanation (desktop Chromium on Windows/Linux with WebGPU or WebGL2 required) and `<Link>` back to the adventure.
- `MapEditorModal.tsx`:
  - Add `<option value={MapType.Hex}>Hex</option>`, `<option value={MapType.Square}>Square</option>`, `<option value={MapType.Hex3D}>3D Hex</option>`, `<option value={MapType.Square3D}>3D Square</option>`.
  - Add `defaultFloor` state (`true` for new maps, `map?.record.options3d?.defaultFloor ?? true` for existing).
  - Show `Default floor at Y=0` checkbox whenever `is3DMapType(ty)` (disabled when `map !== undefined` with muted helper text noting it can only be set at creation).
  - Pass `...(is3DMapType(ty) ? { options3d: { defaultFloor } } : {})` on `handleSave` for new maps.
  - Forward `options3d: updated.options3d` in `was-web/src/components/MapCollection.tsx:78` when calling `api.createMap(...)`.
- `MapCards.tsx`: format `MapType` labels cleanly (`Hex`, `Square`, `3D Hex`, `3D Square`) instead of raw `square3d map`.
- `Map3DSettingsModal.tsx`:
  - React-Bootstrap `<Modal>` with `<Tabs>`:
    - If `isOwner`: Tab 1 `Map settings` (`name`, `description`, read-only `ty` & `defaultFloor`, `ffa`, `enableGroupVision`, Save button calling `handleSaveMap`).
    - Always: Tab `3D Display` (default active tab when `!isOwner`), with live controls for Render Scale (`Native HiDPI`, `100% (1×)`, `75%`, `50%`), Upscaler (`FSR 1 (EASU+RCAS)`, `Bilinear (Fast)`), Foreground Stippling (`Corridor (+50%)`, `Y-Slice`, `Off`), and Stipple Corridor Width range slider (`0.5`–`2.0`, step `0.05`, enabled when `stippleMode === 'corridor'`).

- [ ] **Step 4: Run tests & typecheck and commit**

Run: `cd was-web && npx vitest run unit/displaySettings3d.test.ts unit/capability3d.test.ts && npm run typecheck && npm run lint`
Expected: PASS.

```bash
git add was-web/src/components/MapEditorModal.tsx was-web/src/components/MapCollection.tsx was-web/src/components/MapCards.tsx was-web/src/models/three3d/displaySettings3d.ts was-web/src/models/three3d/capability3d.ts was-web/src/components/map3d/ was-web/unit/displaySettings3d.test.ts was-web/unit/capability3d.test.ts
git commit -m "feat(3d): add 3D map creation, display settings store, capability gate & settings modal (#444)"
```

---

### Task 4: 3D Anchor Math, 64-Cell LoS Parity, `ENABLE_UPPER_LEDGE_FLOOR_VISIBILITY` & Shader Uniforms

**Files:**
- Modify: `was-web/src/models/three3d/grid3d.ts`
- Modify: `was-web/src/models/three3d/gridDda3d.ts`
- Modify: `was-web/src/models/three3d/materials3d.ts`
- Test: `was-web/unit/three3dDda.test.ts`

**Interfaces:**
- Produces in `grid3d.ts`:
  - `vertex3DToWorld(gridType: GridType3D, x: number, y: number, z: number, v: number): WorldPoint3D` (square `v=0` at `(x, y, z)`; hex `v=0` at cell center `+(0.5, 0, 1/(2√3))` [30° sublattice A], `v=1` at cell center `+(0, 0, 1/√3)` [90° sublattice B])
  - `tokenAnchor3DToWorldBase(gridType: GridType3D, anchor: TokenAnchor3D, size: TokenSize3D): WorldPoint3D`
  - `getToken3DEyeWorldPosition(gridType: GridType3D, anchor: TokenAnchor3D, size: TokenSize3D): WorldPoint3D` (reuses `anchor.y + Math.max(0.55, size - 0.35)`)
- Produces in `gridDda3d.ts`:
  - `ENABLE_UPPER_LEDGE_FLOOR_VISIBILITY = true` (signposted boolean constant)
  - `MAX_LOS_SIGHT_DIST = 64.0` (matches `OCT_MAX_DIST`)
  - `MAX_DDA_STEPS = 72` (matches GPU `Loop(72)`)
  - `isFloorSurfaceVisibleToAnyViewer(grid: OccupancyGrid3D, viewers: readonly WorldPoint3D[], cell: GridCoord3D, allowUpperLedge?: boolean): boolean`
- Produces in `materials3d.ts`:
  - Adds `uStippleWidth` (default `1.0`) and `uLosDimFloor` (`0.0` for pitch black, `0.25` for owner token-selection preview) to `SandboxShaderUniforms`.
  - Aligns GPU `traceDdaVisible` step exhaustion & `dist >= OCT_MAX_DIST` to return `float(0.0)` (dark).
  - Wires `ENABLE_UPPER_LEDGE_FLOOR_VISIBILITY` on upward-facing floor surfaces (`normalWorld.y > 0.5`): when enabled and `eye.y < positionWorld.y`, evaluates LoS at the open cell directly above `(positionWorld.x, floor(positionWorld.y + 0.1) + 0.5, positionWorld.z)` without normal early-out, so open visible balconies light up while sealed upper rooms remain dark.

- [ ] **Step 1: Write failing unit tests in `was-web/unit/three3dDda.test.ts`**

Add tests pinning:
- `vertex3DToWorld` & `tokenAnchor3DToWorldBase` on `hex3d` for `v = 0` vs `v = 1` (verifying each sits equidistant at circumradius `R = 1/√3` from its exact 3 shared hex centers from `HEX_SIZE_2_V0` / `HEX_SIZE_2_V1` in `@wallandshadow/shared`!).
- `getToken3DEyeWorldPosition` returns `anchor.y + 0.65 / 1.65 / 2.65 / 3.65` for sizes `1..4`.
- **Review Focus #2:** `traceRayDda3D` returns `visible: false` when `dist > MAX_LOS_SIGHT_DIST` (`64.0`) or when `maxSteps` (`72`) is exhausted (never seeing through distant walls).
- `isFloorSurfaceVisibleToAnyViewer`:
  - Viewer at `Y=0` (`eye.y = 0.65`) looking up at open `Y=1` balcony: returns `true` when `allowUpperLedge = true` (`ENABLE_UPPER_LEDGE_FLOOR_VISIBILITY`), returns `false` when `allowUpperLedge = false`.
  - Viewer at `Y=0` looking toward a *walled-off* `Y=1` room above: returns `false` even when `allowUpperLedge = true`.

- [ ] **Step 2: Run test to verify failure**

Run: `cd was-web && npx vitest run unit/three3dDda.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement updates in `grid3d.ts`, `gridDda3d.ts`, and `materials3d.ts`**

- Implement `vertex3DToWorld`, `tokenAnchor3DToWorldBase`, `getToken3DEyeWorldPosition` in `grid3d.ts` (preserving existing sandbox helpers for backwards compatibility).
- Update `traceRayDda3D` default `maxSteps = MAX_DDA_STEPS` (72), return `{ visible: false, steps: 0 }` when `dist > MAX_LOS_SIGHT_DIST`, and return `{ visible: false, steps: maxSteps }` on loop exhaustion (instead of `visible: true`).
- Export `ENABLE_UPPER_LEDGE_FLOOR_VISIBILITY = true` and `isFloorSurfaceVisibleToAnyViewer` in `gridDda3d.ts`.
- In `materials3d.ts`:
  - Add `uStippleWidth` (default `1.0`) scaling `smoothstep(float(1.72).mul(uStippleWidth), float(3.98).mul(uStippleWidth), radialDist)` in corridor stippling.
  - Add `uLosDimFloor` (default `0.0`) blending out-of-LoS brightness: `effectiveVis = mix(uLosDimFloor, float(1.0), losVis)` on Diorama `los-only` shading (preserving exact `rgb(0, 0, 0)` when `uLosDimFloor === 0.0`).
  - Align `traceDdaVisible` loop exhaustion and `dist >= OCT_MAX_DIST` to return `float(0.0)`.
  - In `sampleOctahedralViewerSoftLos` (and `traceDdaVisible`), clearly signpost `ENABLE_UPPER_LEDGE_FLOOR_VISIBILITY`: when enabled and `normalWorld.y > 0.5` and `eye.y < pos.y`, sample LoS at the open cell center just above the floor (`vec3(pos.x, floor(pos.y + 0.1) + 0.5, pos.z)`) with `useNormalCheck = 0.0` so open visible ledges light up while walls/ceilings enclosing an upper room still block LoS completely.

- [ ] **Step 4: Run unit tests & 3D GPU sandbox verification and commit**

Run: `cd was-web && npx vitest run unit/three3dDda.test.ts unit/three3dJoints.test.ts && npm run test:3d-gpu`
Expected: PASS (100% CPU/GPU parity across all sandbox scenes on both WebGPU and WebGL2).

```bash
git add was-web/src/models/three3d/grid3d.ts was-web/src/models/three3d/gridDda3d.ts was-web/src/models/three3d/materials3d.ts was-web/unit/three3dDda.test.ts
git commit -m "feat(3d): align hex vertex anchors, 64-cell LoS parity, upper-ledge toggle & shader uniforms (#448, #450)"
```

---

### Task 5: Extract Shared `RendererCore3D` & `OctahedralBaker3D` from `Sandbox3DEngine`

**Files:**
- Create: `was-web/src/models/three3d/rendererCore3d.ts`
- Create: `was-web/src/models/three3d/octahedralBaker3d.ts`
- Modify: `was-web/src/models/three3d/sandboxEngine.ts`
- Test: `was-web/unit/rendererCore3d.test.ts` + `npm run test:3d-gpu`

**Interfaces:**
- Produces in `rendererCore3d.ts`:
  - `RendererCore3D`:
    - `init(options: { backend: 'auto' | 'webgpu' | 'webgl2'; renderScale: RenderScaleMode; upscaler: UpscalerMode; scene: THREE.Scene; camera: THREE.Camera }): Promise<AdapterDiagnostics>`
    - `render(scene: THREE.Scene, camera: THREE.Camera): void`
    - `resize(scene: THREE.Scene, camera: THREE.Camera): { renderWidth: number; renderHeight: number; displayWidth: number; displayHeight: number }`
    - `setDisplayOptions(renderScale: RenderScaleMode, upscaler: UpscalerMode, scene: THREE.Scene, camera: THREE.Camera): void`
    - `readonly renderer: WebGPURenderer | null`
    - `readonly generation: number`
    - `dispose(): void` (idempotent, increments `_rendererGen`, fences pending init so React StrictMode double-mount never leaks or throws `AbortError`)
- Produces in `octahedralBaker3d.ts`:
  - `OctahedralBaker3D`:
    - `readonly texture: THREE.Texture`
    - `bake(renderer: WebGPURenderer, bakeMaterial: THREE.Material): void`
    - `dispose(): void`

- [ ] **Step 1: Write failing unit test for `RendererCore3D` async init/dispose fencing (Review Focus #3)**

In `was-web/unit/rendererCore3d.test.ts`:
- Test that calling `dispose()` while an async `init()` promise is still pending resolves cleanly without throwing, leaves `renderer === null`, and immediately disposes the late-resolving renderer instance.
- Test `computeRenderScaleFactor('native' | '100' | '75' | '50', devicePixelRatio)` returns exact pixel ratios (`Math.min(dpr, 2)`, `1`, `0.75`, `0.5`).

- [ ] **Step 2: Run test to verify failure**

Run: `cd was-web && npx vitest run unit/rendererCore3d.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `rendererCore3d.ts`, `octahedralBaker3d.ts`, and refactor `sandboxEngine.ts`**

- Extract WebGPU adapter inspection (`requiredLimits` up to 32 sampled textures/samplers), automatic WebGL2 fallback, `RenderPipeline` + `FSR1Node(scenePass.getTextureNode(), 0.25, true)` / bilinear switching, resize, and `_rendererGen`-fenced disposal into `rendererCore3d.ts`.
- Extract the `2048×1024` RGBA8 `RenderTarget`, fullscreen quad bake scene, and `bake()` pass into `octahedralBaker3d.ts`.
- Update `sandboxEngine.ts` to delegate renderer lifecycle and octahedral baking to `RendererCore3D` and `OctahedralBaker3D` without changing any `/dev/3d-sandbox` behaviour or benchmark hooks.

- [ ] **Step 4: Run unit tests + `test:3d-gpu` and commit**

Run: `cd was-web && npx vitest run unit/rendererCore3d.test.ts && npm run test:3d-gpu`
Expected: PASS (sandbox GPU suite 100% green on WebGPU and WebGL2).

```bash
git add was-web/src/models/three3d/rendererCore3d.ts was-web/src/models/three3d/octahedralBaker3d.ts was-web/src/models/three3d/sandboxEngine.ts was-web/unit/rendererCore3d.test.ts
git commit -m "refactor(3d): extract shared RendererCore3D and OctahedralBaker3D (#444, #445)"
```

---

### Task 6: Sliding Occupancy Window & Production `Drawing3D` Renderer

**Files:**
- Create: `was-web/src/models/three3d/slidingWindow3d.ts`
- Create: `was-web/src/models/three3d/drawing3d.ts`
- Test: `was-web/unit/slidingWindow3d.test.ts`

**Interfaces:**
- Produces in `slidingWindow3d.ts`:
  - `WindowBounds3D = { min: GridCoord3D; max: GridCoord3D }`
  - `computeSlidingOccupancyBounds(params: { cameraTarget: GridCoord3D; viewerCells: readonly GridCoord3D[]; faceCoords: Iterable<GridCoord3D>; defaultFloor: boolean; halfSpanXZ?: number; maxSpanY?: number }): WindowBounds3D`
  - `shouldRecenterWindow(current: WindowBounds3D, cameraTarget: GridCoord3D, marginXZ?: number): boolean`
  - `buildVisibleFacePlacements(faces: Iterable<IFace3D>, options: IMapOptions3D, windowBounds: WindowBounds3D, defaultFloorWindow: WindowBounds3D): FacePlacement3D[]`
- Produces in `drawing3d.ts`:
  - `ProjectedNote3D = { id: string; text: string; colour: number; visibleToPlayers: boolean; clientX: number; clientY: number }`
  - `ProjectedTokenOverlay3D = { id: string; name: string; text: string; colour: number; spriteUrl?: string; screenX: number; screenY: number; radiusPx: number; visible: boolean; selectable: boolean; selected: boolean }`
  - `Drawing3DSnapshot`: read-only state snapshot pushed from `Map3DStateMachine` (gridType, options3d, faces, tokens, notes, activeY, viewers, losMode `'all' | 'dim' | 'los'`, selectedTokenIds, hoverPreview, dragPreview, marqueeRect).
  - `Drawing3D`:
    - `init(container: HTMLElement, displaySettings: DisplaySettings3D): Promise<AdapterDiagnostics>`
    - `applyDisplaySettings(settings: DisplaySettings3D): void`
    - `syncScene(snapshot: Drawing3DSnapshot): void`
    - `readonly cameraController: CameraController3D`
    - `readonly occupancyGrid: OccupancyGrid3D | null`
    - `setCameraMode(mode: 'diablo-persp' | 'top-down'): void`
    - `resetView(target?: WorldPoint3D): void`
    - `setActiveY(y: number): void`
    - `onOverlaysUpdate(cb: (tokens: readonly ProjectedTokenOverlay3D[], notes: readonly ProjectedNote3D[]) => void): void`
    - `getViewportRect(): DOMRect | null`
    - `dispose(): void`

- [ ] **Step 1: Write failing unit tests for `slidingWindow3d.ts` (Review Focus #2)**

In `was-web/unit/slidingWindow3d.test.ts`:
- Window around `(0, 0, 0)` spans `[-64, 64]` XZ (at most `130` wide) and covers placed `Y` levels (including `0` when `defaultFloor: true`).
- Sparse distant features at `(0, 0, 0)` and `(500, 0, 500)` never blow up texture dimensions (`sizeX <= 256` and `sizeY * sizeZ <= 4096`, strictly below `8192`).
- Moving camera target to `(500, 0, 500)` triggers `shouldRecenterWindow === true` and re-centers bounds around `(500, 0, 500)`.
- `buildVisibleFacePlacements` populates `Y=0` implicit floor cells across `defaultFloorWindow`, omits explicit `{ kind: 'absent' }` holes, and preserves coloured explicit `Y=0` floor overlays.

- [ ] **Step 2: Run test to verify failure**

Run: `cd was-web && npx vitest run unit/slidingWindow3d.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `slidingWindow3d.ts` and `drawing3d.ts`**

- Implement `slidingWindow3d.ts`:
  - Sliding occupancy window centered on camera target (`±64` XZ, `Y` span clamped to `<= 32` levels covering camera `activeY`, `0`, and nearby faces/viewers) so `sizeY * sizeZ <= 4160 < 8192`.
  - Infinite `Y=0` default-floor visual window centered on camera target (generous `±36` XZ so full zoom-out + pan-down never exposes hard floor edges; recentered seamlessly as camera pans).
- Implement `drawing3d.ts`:
  - Composes `RendererCore3D`, `OctahedralBaker3D`, `CameraController3D` (`diablo-persp` `32°`/`50°` default + `top-down` `89.2°`), `OccupancyGrid3D`, `buildNonOverlappingGeometry`, `createSandboxMaterialBundle` (with `uStippleWidth`, `uLosDimFloor`, `ENABLE_UPPER_LEDGE_FLOOR_VISIBILITY`), and `loadGlbPawnTemplate` (`token-pawn.glb`).
  - Maps `featureColour.ts` palette indices (`hexColours`) onto wall/floor instances and token tints.
  - Renders a crisp subtle active-`Y` grid plane (`Y = activeY + 0.005`) around `camera.target` so building at any `Y != 0` is visually grounded.
  - Renders Luminous Rim hover/drag preview meshes (valid colour vs. red/amber invalid tint) for walls, floors, and token placement ghosts, plus selection rings under selected tokens.
  - Projects visible token `AnchorSphere` world centers/radii and visible cell/token note positions into screen/NDC coordinates inside the render loop (only emitting React overlay callbacks when values meaningfully change, suppressing notes during active drags, **zero GPU readbacks**).
  - Strictly disposes every `BufferGeometry`, `Material`, `InstancedMesh`, `OccupancyGrid3D`, `OctahedralBaker3D`, and `RendererCore3D` on `dispose()`.

- [ ] **Step 4: Run tests & typecheck and commit**

Run: `cd was-web && npx vitest run unit/slidingWindow3d.test.ts && npm run typecheck && npm run lint`
Expected: PASS.

```bash
git add was-web/src/models/three3d/slidingWindow3d.ts was-web/src/models/three3d/drawing3d.ts was-web/unit/slidingWindow3d.test.ts
git commit -m "feat(3d): add sliding occupancy window and production Drawing3D renderer (#445, #446)"
```

---

### Task 7: 100%-CPU Analytical 3D Picking (`picking3d.ts`)

**Files:**
- Create: `was-web/src/models/three3d/picking3d.ts`
- Test: `was-web/unit/picking3d.test.ts`

**Interfaces:**
- Produces in `picking3d.ts`:
  - `isPointStippledOut(point: WorldPoint3D, cameraPos: WorldPoint3D, targetPos: WorldPoint3D, stippleMode: 'corridor' | 'y-slice' | 'off', corridorWidth: number): boolean`
  - `pickActivePlanePoint(ray: THREE.Ray, activeY: number): WorldPoint3D | null`
  - `snapWorldPointToWallFace(gridType: GridType3D, world: WorldPoint3D, activeY: number): GridFace3D`
  - `snapWorldPointToTokenAnchor(gridType: GridType3D, world: WorldPoint3D, y: number, size: TokenSize3D): TokenAnchor3D`
  - `enumerateWallBrushFaces(baseFace: GridFace3D, height: number): GridFace3D[]`
  - `enumerateFloorBrushCells(gridType: GridType3D, center: GridCoord3D, brushSize: number): GridCoord3D[]`
  - `enumerateFloorRectCells(gridType: GridType3D, start: GridCoord3D, end: GridCoord3D): GridCoord3D[]`
  - `pickDirectFloorDestination(params: { ray: THREE.Ray; cameraPos: WorldPoint3D; targetPos: WorldPoint3D; activeY: number; gridType: GridType3D; size: TokenSize3D; faces: IFeatureDictionary3D<GridFace3D, IFace3D>; options: IMapOptions3D; occupancy: OccupancyGrid3D | null; viewerEyes: readonly WorldPoint3D[] | null; stippleMode: 'corridor' | 'y-slice' | 'off'; corridorWidth: number }): TokenAnchor3D | null`
  - `pickTokenAtScreenPoint(params: { ray: THREE.Ray; screenX: number; screenY: number; cameraPos: WorldPoint3D; targetPos: WorldPoint3D; stippleMode: 'corridor' | 'y-slice' | 'off'; corridorWidth: number; tokens: readonly IToken3D[]; gridType: GridType3D; overlays: readonly ProjectedTokenOverlay3D[] }): IToken3D | undefined`

- [ ] **Step 1: Write failing unit tests in `was-web/unit/picking3d.test.ts`**

Cover:
- `snapWorldPointToWallFace` for both `square3d` (closest `f0`/`f1` edge) and `hex3d` (all 6 edges canonicalizing to `f0`/`f1`/`f2`).
- `snapWorldPointToTokenAnchor`: sizes `1, 3` → `kind: 'cell'`; sizes `2, 4` on `square3d` → nearest integer corner `v: 0`; sizes `2, 4` on `hex3d` → nearest canonical `v: 0` or `v: 1` vertex.
- `enumerateWallBrushFaces`: height `3` at `y = 0` emits `y = 0, 1, 2`.
- `enumerateFloorBrushCells`: square brush sizes `1..5` emit `1, 4, 9, 16, 25` cells; hex brush sizes `1, 2, 3` emit `1, 7, 19` cells (concentric rings).
- `isPointStippledOut`: corridor mode skips foreground points between camera and target within scaled corridor radius while keeping `Y <= targetY` floor solid; `y-slice` skips points strictly above `targetY + 0.95`; `off` returns `false`.
- `pickDirectFloorDestination`:
  - Ray passing through a stippled-out `Y=2` roof hits the `Y=0` floor beneath it.
  - Ray aimed at an un-stippled visible `Y=1` balcony hits `Y=1` directly (even when `activeY === 0`!).
  - Ray aimed at an occluded/out-of-LoS upper floor ignores it when `viewerEyes` is non-null.
  - Falls back cleanly to `activeY` plane when clicking open void on a `defaultFloor: false` map.

- [ ] **Step 2: Run test to verify failure**

Run: `cd was-web && npx vitest run unit/picking3d.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `picking3d.ts`**

Pure analytical ray-plane + candidate-floor-slab intersection (iterating only horizontal `Y` planes present in the map/window in front-to-back ray `t` order, testing `isFaceSolid3D` at the intersected cell, `isPointStippledOut`, and `isFloorSurfaceVisibleToAnyViewer` — O(number of distinct `Y` levels), microseconds per mousemove, zero GPU readbacks!).

- [ ] **Step 4: Run tests & typecheck and commit**

Run: `cd was-web && npx vitest run unit/picking3d.test.ts && npm run typecheck && npm run lint`
Expected: PASS.

```bash
git add was-web/src/models/three3d/picking3d.ts was-web/unit/picking3d.test.ts
git commit -m "feat(3d): implement analytical CPU 3D picking, brushes & stipple-aware floor raycast (#447, #449, #450)"
```

---

### Task 8: `Map3DStateMachine` & `Map3DUi`

**Files:**
- Create: `was-web/src/models/three3d/map3dStateMachine.ts`
- Create: `was-web/src/models/three3d/map3dUi.ts`
- Test: `was-web/unit/map3dStateMachine.test.ts`

**Interfaces:**
- Produces in `map3dStateMachine.ts`:
  - `EditMode3D = 'select' | 'token' | 'characterToken' | 'notes' | 'wall' | 'floor'`
  - `VisionMode3D = 'all' | 'groupVision'`
  - `Map3DStateSnapshot`: `{ objectCount, activeY, cameraMode, zoom, seeEverything, visionMode, groupVisionColours, selectedTokenIds, tokens: IToken3D[], selectableTokenIds: ReadonlySet<string>, hasAnyVisibleSource: boolean }`
  - `Map3DStateMachine`:
    - `readonly state$: Observable<Map3DStateSnapshot>`
    - `applyIncomingChanges(chs: Changes3D): boolean`
    - `clearTracker(): void`
    - `setPlayers(players: readonly IPlayer[]): void`
    - `setVisionMode(mode: VisionMode3D, colours: ReadonlySet<number>): void`
    - `setActiveY(y: number): void`
    - `stepActiveY(delta: number): void`
    - `setCameraMode(mode: 'diablo-persp' | 'top-down'): void`
    - `resetView(tokenId?: string): void`
    - `submitChanges(chs: Change3D[]): Promise<void>`
    - `buildWallChanges(faces: readonly GridFace3D[], colour: number): Change3D[]`
    - `buildFloorChanges(cells: readonly GridCoord3D[], colour: number): Change3D[]`
    - `buildTokenSaveChanges(anchor: TokenAnchor3D, props: ITokenProperties, existing?: IToken3D): Change3D[]`
    - `buildTokenMoveChanges(moves: readonly { token: IToken3D; newAnchor: TokenAnchor3D }[]): { changes: Change3D[]; rejectedReason?: string }`
    - `buildNoteChanges(position: GridCoord3D, id: string, colour: number, text: string, visibleToPlayers: boolean): Change3D[]`
    - `jogSelection(dx: number, dz: number): Change3D[] | undefined`
    - `getActiveViewerEyes(): WorldPoint3D[]` (capped at `MAX_VIEWERS = 8`: selected tokens first, then closest to camera target)
    - `canPlayerMoveTokenTo(token: IToken3D, newAnchor: TokenAnchor3D): boolean` (collision + `any-cell` floor support + semantic LoS `any-cell` visibility when player)
    - `dispose(): void`
- Produces in `map3dUi.ts`:
  - `Map3DUiState`: `{ editMode, activeY, selectedColour, wallHeight, floorBrushSize, showContextMenu, contextMenuX, contextMenuY, contextMenuTokens, contextMenuCell, contextMenuNote, showSettingsModal, showTokenEditor, showCharacterTokenEditor, showNoteEditor, showTokenDeletion, tokenToEdit, tokenToEditAnchor, noteToEdit, noteToEditCell, tokensToDelete, isDraggingView }`
  - `Map3DUi`: handles `mouseDown` / `mouseMove` / `mouseUp` / `wheel` / `contextMenu` / `keyDown` / `keyUp` with exact 2D-matched bindings (LMB empty drag = Pan, Ctrl+LMB drag & Middle-drag = Rotate, Shift+LMB = box multi-select, RMB = context menu, `PgUp`/`PgDn` = Y step, `O` = origin, `S`/`T`/`C`/`N`/`W`/`F`/`Escape`/`Delete`, Arrow keys = jog or pan).

- [ ] **Step 1: Write failing unit tests in `was-web/unit/map3dStateMachine.test.ts`**

Cover:
- `buildWallChanges`: places walls with height brush; erases (`colour === -1`); skips walls slicing through an existing token's interior.
- `buildFloorChanges`: at `Y=0` with `defaultFloor: true`, `colour === -1` emits `{ kind: 'absent' }` holes while non-negative colour removes holes / tints floor; at `Y=1`, places/removes solid floors; skips stranding floor removals.
- `canPlayerMoveTokenTo` & `buildTokenMoveChanges`:
  - Rejects moves into darkened out-of-LoS cells for non-owner players, accepts visibly lit cells (including visible `Y=1` balconies when `ENABLE_UPPER_LEDGE_FLOOR_VISIBILITY` is true).
  - Accepts moves for map owners in `Show whole map` mode even into unlit rooms (while still enforcing collision + floor support!).
  - Enforces `any-cell` visibility & floor support for sizes `2–4`.
- **Owner dimming vs Group Vision culling:**
  - Owner in `Show whole map` with no token selected → `losMode === 'all'`, all enemy tokens visible.
  - Owner in `Show whole map` with a token selected → `losMode === 'dim'` (`uLosDimFloor = 0.25`), all enemy tokens & notes remain visible/interactive.
  - Owner in `Group vision` mode → `losMode === 'los'` (`uLosDimFloor = 0.0`), out-of-LoS enemy tokens & non-player notes culled.
- **Review Focus #5 (player with zero assigned tokens):**
  - `hasAnyVisibleSource === false`, `getActiveViewerEyes()` is empty, all enemy tokens & notes culled, player moves rejected.
- **>8 simultaneous viewers prioritization:**
  - Explicitly selected tokens take priority, remaining slots up to `8` pick closest to camera target.
- `Map3DUi` bindings: LMB empty drag starts pan; Ctrl+LMB & Middle-mouse start rotate; Shift+LMB starts marquee select; RMB opens context menu without starting pan/rotate; `PageUp`/`PageDown` steps `activeY`.

- [ ] **Step 2: Run test to verify failure**

Run: `cd was-web && npx vitest run unit/map3dStateMachine.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `map3dStateMachine.ts` and `map3dUi.ts`**

Implement clean separation: `Map3DStateMachine` owns tracker, sync, LoS, character reconciliation, and `Drawing3D` snapshot pushes; `Map3DUi` owns pointer/keyboard dispatch, brush state, and modal triggers (avoiding React reducer double-dispatch side effects, matching 2D's `MapUi` rationale).

- [ ] **Step 4: Run tests & typecheck and commit**

Run: `cd was-web && npx vitest run unit/map3dStateMachine.test.ts && npm run typecheck && npm run lint`
Expected: PASS.

```bash
git add was-web/src/models/three3d/map3dStateMachine.ts was-web/src/models/three3d/map3dUi.ts was-web/unit/map3dStateMachine.test.ts
git commit -m "feat(3d): implement Map3DStateMachine and Map3DUi with LoS move gating (#447, #448, #449, #450)"
```

---

### Task 9: `Map3D` UI Components, Route Dispatch & Token Modal Integration

**Files:**
- Modify: `was-web/src/components/TokenEditorModal.tsx` (add optional `hideOutline?: boolean`)
- Create: `was-web/src/components/map3d/Map3DControls.tsx`
- Create: `was-web/src/components/map3d/Map3DContextMenu.tsx`
- Create: `was-web/src/components/map3d/Map3DTokenOverlays.tsx`
- Create: `was-web/src/components/map3d/Map3D.css`
- Create: `was-web/src/Map3D.tsx`
- Create: `was-web/src/MapRoute.tsx`
- Modify: `was-web/src/components/MapContextProvider.tsx`
- Modify: `was-web/src/App.tsx`

**Interfaces:**
- `TokenEditorModal`: optional `hideOutline?: boolean` (defaults to `false`; 2D callers untouched).
- `MapContextProvider`: when `is3DMapType(m.record.ty)`, exposes `{ map: m, mapState: createDefaultState(), stateMachine: undefined }` without instantiating any 2D `MapStateMachine` or 2D `watchChangesAndConsolidate`.
- `MapRoute.tsx`: reads `map` from `MapContext`; shows `<Throbber />` while loading, renders lazy `<Map />` for 2D maps, and renders lazy `<Map3D map={map} />` for 3D maps (`three/webgpu` lives strictly inside the `Map3D` async chunk).

- [ ] **Step 1: Update `TokenEditorModal.tsx` with `hideOutline?: boolean`**

Hide the `Outline` checkbox form group when `hideOutline === true` and default `outline` to `false`.

- [ ] **Step 2: Build `Map3DControls.tsx`, `Map3DContextMenu.tsx`, `Map3DTokenOverlays.tsx`, and `Map3D.css`**

- `Map3DControls.tsx`:
  - Matches 2D's vertical left toolbar styling (`.Map-controls` / `.Map-control`):
    - Edit modes: `Select (S)`, and for owner/FFA: `Token (T)`, `Character Token (C)`, `Notes (N)`, `Wall (W)`, `Floor (F)`.
    - Contextual brush stepper when in `Wall` mode (`H: 1..6` `-`/`+`) or `Floor` mode (`Size: 1..5` `-`/`+`, displaying `1×1`..`5×5` on square or `R0`..`R4` on hex).
    - Camera & vertical controls: `Zoom+`, `Zoom-`, `Reset / Origin (O)`, `Camera mode toggle` (`Diablo Persp` ↔ `Top-Down`), `Y-plane stepper` (`-`, `Y=N`, `+`), `Notes visibility filter` dropdown (`None`, `Map notes`, `Token notes`, `All`).
    - `ColourSelection` (with negative eraser for owner/FFA).
    - Owner/FFA vision toggle: `Show whole map` ↔ `Group vision` (with colour picker dropdown matching 2D).
    - **Cogwheel button (`faCog`) visible to ALL users** (`Map3DSettingsModal`).
- `Map3DContextMenu.tsx`:
  - Positioned cleanly inside viewport bounds like `MapContextMenu.tsx`.
  - Shows `Edit token <text>` (for picked token), `Add token`, `Add character token`, `Add/Edit note`, `Target camera here`, `Paint walls`, `Paint floors` (no 2D-only image/flip/area/room items).
- `Map3DTokenOverlays.tsx`:
  - Renders screen-space circular cutouts (`border-radius: 50%`, `overflow: hidden`) over each visible token's projected `AnchorSphere` (`left`, `top`, `width/height = radiusPx * 2`): user sprite `<img>` (resolved via `spriteManager` / `resolveImageUrl`) or high-contrast monogram circle when no sprite exists, with subtle selection outline when selected and `pointer-events: none` (hit-tested cleanly via `picking3d.ts` so canvas drags/RMB always work smoothly!).

- [ ] **Step 3: Build `Map3D.tsx`, `MapRoute.tsx`, and wire `MapContextProvider.tsx` + `App.tsx`**

- `Map3D.tsx`:
  - Runs `detect3DCapability()` on mount; if unsupported (or `Drawing3D.init()` fails), logs warning/error and renders `<Unsupported3DBrowser />` inside `<Navigation>`.
  - Subscribes to `watchChanges3DAndConsolidate`, wires `Map3DStateMachine`, `Drawing3D`, `Map3DUi`, `DisplaySettings3D` (`localStorage`), `Map3DControls`, `Map3DContextMenu`, `Map3DTokenOverlays`, `Map3DSettingsModal`, `MapAnnotations`, `NoteEditorModal`, `TokenEditorModal` (`hideOutline`), `CharacterTokenEditorModal`, `TokenDeletionModal`, `MapInfo`, `Navigation`, `NetworkStatusBadge`, and `"No tokens available"` toast when `!hasAnyVisibleSource`.
  - Cleans up all listeners, subscriptions, `Drawing3D`, and `Map3DStateMachine` on unmount.
- Update `MapContextProvider.tsx` to branch on `is3DMapType(m.record.ty)` (skipping 2D `MapLifecycleManager.getStateMachine` for 3D maps while keeping `markMapRecent` and initial `consolidateMap`).
- Update `App.tsx` route `/adventure/:adventureId/map/:mapId` to render `<MapRoute />` which lazy-loads `./Map` (2D) or `./Map3D` (3D).

- [ ] **Step 4: Run build, typecheck, lint, unit tests, and verify bundle split**

Run:
```bash
cd was-web && npm run typecheck && npm run lint && npm test && npm run build && npm run test:smoke
```
Verify in `was-web/build/assets/` that the `Map-*.js` (2D) chunk does NOT import `three/webgpu` / `WebGPURenderer` (which lives only in the lazy `Map3D-*.js` chunk).

```bash
git add was-web/src/
git commit -m "feat(3d): add Map3D page, controls, overlays, context menu & lazy route dispatch (#444-#450)"
```

---

### Task 10: Playwright E2E Suite & Full Pre-PR Verification

**Files:**
- Create: `was-web/e2e/tests/map3d.spec.ts`

- [ ] **Step 1: Write Playwright E2E test `was-web/e2e/tests/map3d.spec.ts`**

Include terse step-by-step narrative comments (per `AGENTS.md` E2E convention) verifying:
1. Create a `3D Square` map (with `defaultFloor: true`) and a `3D Hex` map (with `defaultFloor: false`) from `MapEditorModal`; verify card labels show `3D Square map` / `3D Hex map`.
2. Open the `3D Square` map; open the cogwheel modal and verify owner sees both `Map settings` (with `Default floor at Y=0` disabled/read-only) and `3D Display` (with `FSR 1` selected by default); change Render Scale to `75%` and Upscaler to `Bilinear`, reload, and verify `localStorage` persistence.
3. Paint multi-level walls (height `2`), step to `Y=1` via `PageUp` / toolbar `+`, paint a `Y=1` balcony floor, punch a `Y=0` floor hole, add a cell note, place a regular token and a character token; verify live sync across a second authenticated browser context (player).
4. **Review Focus #5 & Semantic LoS:**
   - As the player before token assignment: verify `"No tokens available"` toast, cogwheel opens directly to `3D Display` (no `Map settings` tab), and enemy token / GM-only note are not rendered.
   - After GM assigns a player token: verify player sees visible area, hidden enemy token behind a wall stays culled, attempting to drag the player token into a darkened cell is rejected, and dragging to a visible cell / visible `Y=1` balcony succeeds and syncs back to GM.
5. Capability gate test: launch context with `navigator.gpu` removed and `HTMLCanvasElement.prototype.getContext` returning `null` for `webgl2` → verify `Unsupported3DBrowser` renders cleanly with zero uncaught page errors.

- [ ] **Step 2: Run full verification suite across client, shared, server, GPU sandbox, smoke & E2E**

Run from `was-web/`:
```bash
npm run typecheck && npm run lint && npm test && npm run test:shared && npm run build && npm run test:smoke
npm run test:server && (cd server && npm run lint && npm run build)
npm run test:3d-gpu
```
Start Hono API server + Vite dev server and run:
```bash
npx playwright test e2e/tests/map3d.spec.ts
```
Fix any reported failures until 100% green.

- [ ] **Step 3: Commit E2E tests**

```bash
git add was-web/e2e/tests/map3d.spec.ts
git commit -m "test(3d): add end-to-end Playwright suite for 3D maps vertical slice (#444-#450)"
```

- [ ] **Step 4: Final status check**

Verify `git status` is clean, all tests pass, and summarize the branch ready for test-server deployment & manual testing (including the reminder to test **zoom-out + pan-down** against the sliding occupancy / infinite-floor window and toggling `ENABLE_UPPER_LEDGE_FLOOR_VISIBILITY` if desired).
