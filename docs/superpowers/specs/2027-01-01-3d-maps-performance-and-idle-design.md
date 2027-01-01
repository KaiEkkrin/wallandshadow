# 3D Maps Performance, Hitch Elimination & Idle GPU Reduction Design

- **Date:** 2027-01-01
- **Status:** Draft (pending review)
- **Tracks:** GitHub Issues `#479` (3D map freezes/hitches) and `#480` (idle 3D framerate / GPU reduction)
- **Builds on:** [docs/architecture/3d-maps.md](../../architecture/3d-maps.md), [docs/superpowers/specs/2026-12-28-3d-maps-vertical-slice-design.md](./2026-12-28-3d-maps-vertical-slice-design.md), [docs/superpowers/specs/2026-12-31-3d-maps-placed-lights-design.md](./2026-12-31-3d-maps-placed-lights-design.md)

---

## 1. Intent & Why

3D maps currently suffer from noticeable UI freezes ("hitches") even on fast desktop hardware during:
1. Initial map load,
2. Panning across the map,
3. Adding or removing placed lights, and
4. Selecting a different token on a map that has lights.

Simultaneously, 3D maps render continuously at full display refresh rate (60–144 FPS) even when the scene is completely static. Because Wall & Shadow is commonly tiled alongside video calls and other applications, burning GPU cycles redrawing identical frames wastes power and degrades other apps.

Root-cause analysis of the 3D stack (`was-web/src/models/three3d/`) revealed that these hitches are not primarily caused by unavoidable computation or "cold" retired shaders, but by concrete architectural traps:
- **Shader recompilation storms (`LightsNode`):** Toggling `THREE.PointLight.visible` mutates `LightsNode.customCacheKey()`, synchronously recompiling every `MeshPhysicalNodeMaterial` in the scene whenever light count changes.
- **Uber-shader & per-colour material bloat:** Production `Drawing3D` shares the full `/dev/3d-sandbox` shader (`materials3d.ts`, compiling 4 art styles × 3 LoS methods × 4 soft modes × both square & hex DDA × 5 stipple modes) and allocates one separate `MeshPhysicalNodeMaterial` per distinct token hex colour.
- **Token-selection mesh churn:** `selectedTokenIds` is included in `tokenMeshSig`, so clicking a token destroys and recreates every `THREE.Mesh` in `tokenGroup` (forcing fresh `WebGPURenderer` `RenderObject`/binding setup) and lazily compiles/bakes the octahedral atlas on the first `'all' → 'dim'` transition.
- **Panning teardowns:** Every **6 cells** (`DEFAULT_FLOOR_HALF_SPAN_XZ=36` vs `margin=30`), default-floor recentering increments `_geometryVersion` (even though `_defaultFloorMesh.castShadow === false`), forcing all active `PointLight`s to re-render 6-face shadow cubemaps in one frame. Every **28 cells**, occupancy recentering calls `_disposeSceneBindings()`, destroying and recreating all materials, shaders, lights, shadow maps, bakers, and the FSR 1 pipeline.
- **Dense O(bbox) geometry scans & un-gated startup:** `buildNonOverlappingGeometry()` scans the full `[minX..maxX] × [minY..maxY] × [minZ..maxZ]` bounding box 6 times per wall/floor edit, and `Map3D.tsx` hides `<Throbber />` before map changes arrive or pipelines compile.
- **Unconditional render loop:** `Drawing3D._startLoop()` runs `requestAnimationFrame` continuously rather than rendering on demand like 2D `DrawingOrtho`.

This design covers an **initial PR** that eliminates all of these architectural root causes, introduces time-sliced GPU shadow baking and on-demand (0 FPS when static) rendering, and pre-warms pipelines cleanly behind `<Throbber />`. After playtesting on both a fast desktop and a slow integrated-GPU laptop, we can separately decide whether explicit async pending-state UI (e.g., placeholder pending light spheres or Web Worker task queues) is still warranted.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
1. **Zero shader recompilations after initial load:** Adding/removing/editing lights, selecting/moving tokens, painting/erasing walls or floors, panning across sliding-window boundaries, and changing display settings (`shadowMapSize`, `stippleMode`, `stippleCorridorWidth`) must never trigger a WGSL/GLSL pipeline recompile.
2. **Lean, decoupled production TSL material suite (`materials3dProd.ts`):** Separate production `Drawing3D` from the sandbox uber-shader (`materials3d.ts`). Specialize shaders at creation time for the map's `gridType` (`square3d` *or* `hex3d`), Diorama-only art style, production stipple modes (`off`, `corridor`, `y-slice`), and a single shared instanced token material (`instanceColor`).
3. **Cached Octahedral Light Atlas (`lightAtlasBaker3d.ts`) replacing hardware `PointLight` cubemaps:** Bake up to 16 placed lights into a single 4×4 RGBA8 octahedral hit-distance atlas directly from `uOccTex` using the same analytical Grid-DDA baker observer LoS already uses, with per-tile dirty baking, spatial invalidation (only lights whose radius overlaps edited faces re-bake), and frame-budgeted time-sliced baking. Evaluate lights in a dynamic TSL loop (`i < uLightCount` with `dist < radius` early-out) with direct Lambert + GGX PBR shading and soft IGN-rotated PCF shadows.
4. **Per-viewer dirty-tracked Octahedral LoS Atlas:** Only re-bake the specific observer tile(s) whose eye position changed or whose occupancy window mutated, rather than redrawing all 8 tiles.
5. **Zero-teardown sliding windows on pan:** Update `OccupancyGrid3D` in place (or swap `TextureNode.value` when vertical span expands) without disposing materials, bakers, or the FSR 1 pipeline. Default-floor recentering never invalidates lights or shadows.
6. **Sparse geometry builder (`geometryBuilder3d.ts`):** Refactor `buildNonOverlappingGeometry()` from dense O(bounding-box volume) scans to sparse O(placed faces) traversal, producing identical disjoint panel/edge/corner output.
7. **Non-destructive instanced token rendering:** Merge each token archetype's geometries into one `BufferGeometry` and render via one `InstancedMesh` per active archetype using a single shared token material; decouple token selection rings from token mesh rebuilds.
8. **Clean initial load gate:** Keep `<Throbber />` up until renderer init, base map snapshot sync, `renderer.compileAsync()`, and initial LoS/light atlas bakes finish, and defer redundant diagnostics probing.
9. **On-demand 0-FPS idle rendering (`#480`):** Replace the continuous `requestAnimationFrame` loop with a dirty-flag demand scheduler so static 3D maps schedule zero frames and consume 0% GPU/CPU when idle, while staying immediately responsive on the next input.

### Non-Goals
- **Async pending-edit UI:** Placeholder pending light spheres, Web Worker geometry/bake queues, and predictive pan lookahead are explicitly deferred from this PR pending laptop playtesting.
- **Updating `/dev/3d-sandbox`:** `sandboxEngine.ts` and `materials3d.ts` remain untouched (sandbox preset maps are replicated as real maps in the local dev database for like-for-like comparison, and the sandbox will be removed later).
- **Server / data-model changes:** `ILight3D`, `Change3D`, `SimpleChangeTracker3D`, WebSocket sync, and semantic LoS rules remain unchanged.
- **Distant-light clustering (`#463`) or pitch-darkness mode (`#462`).**

### Anti-Goals (Must Never Happen)
- **Out-of-LoS light or fixture leakage:** In strict `'los'` mode (`uLosDimFloor === 0`), out-of-LoS pixels must remain strictly `rgb(0, 0, 0)` with zero diffuse/specular/fixture bleed.
- **Visual degradation of placed lights:** Replacing hardware cubemaps with the Octahedral Light Atlas must preserve smooth soft shadows, natural doorway light bleed, calibrated perceptual brightness across all 7 light colours, and PBR specular highlights on walls, floors, and tokens — with zero back-wall light leaks or shadow-acne striping.
- **Missed redraws while idle:** Window resizes, tab visibility returns, WebSocket edits from other players, sprite URL resolution, hover preview changes, error-flash ring fade-outs, and pending time-sliced light bakes must always wake the render loop cleanly.
- **WebGL2 fallback regressions:** Every shader construct (`.level(float(0))`, `.toVar()`, tile-quad rendering with `autoClear = false`) must compile and render identically on both WebGPU and WebGL2.

---

## 3. Constraints

- **Isolated 3D stack (with minimal client-only snapshot hook):** All 3D rendering and UI changes stay within `was-web/src/models/three3d/`, `was-web/src/components/map3d/`, and `was-web/src/Map3D.tsx` (zero imports from 2D `src/models/three/`). One tiny, backwards-compatible client-only addition is permitted on the shared watch interface (`ILiveData.watchMapChanges3D` in `@wallandshadow/shared`, `HonoLiveData.watchMapChanges3D`, and `watchChanges3DAndConsolidate`) to signal `onSnapshotStart` / `onSnapshotComplete` around a WebSocket `snapshot` frame replay — zero server or wire-protocol changes.
- **Three.js r188 `WebGPURenderer` + TSL:** Must work on Chromium WebGPU and WebGL2 fallback (Windows & Linux).
- **Zero GPU-to-CPU readbacks** in production `Drawing3D`.
- **Strict GPU resource disposal:** Every `BufferGeometry`, `Material`, `Texture`, `RenderTarget`, and `InstancedMesh` must be cleanly disposed on unmount/replacement.
- **Target hardware:** Must feel smooth on both high-end desktop GPUs and older integrated laptop APUs (Vega / RX 570 class).

---

## 4. Approaches Considered

### Approach 1 — Targeted Lifecycle Fixes (Keep Hardware `PointLight` Cubemaps & Shared Shader) *(Rejected)*
Keep Three.js `PointLight` cubemaps and `materials3d.ts`. Eliminate light-add/remove recompiles by keeping all `K` pool `PointLight`s permanently `visible = true` (`intensity = 0` when inactive), plus in-place occupancy recentering, token reuse, spatial + time-sliced shadow baking, and 0-FPS idle rendering.
- **Trade-offs:** Smallest diff and zero visual divergence from Phase 3 cubemaps. However, keeping all `K` (8–16) `PointLight`s `visible = true` forces every pixel to evaluate all `K` cubemap shadow lookups every frame even on a 1-light map (penalizing integrated laptop GPUs), retains the bloated sandbox uber-shader in production, keeps WebGL2's 8-light texture-unit cap, and still executes 6 full-scene geometry passes per dirty light.

### Approach 2 — Lean Production Pipeline + Cached Octahedral Light Atlas *(Selected)*
Split a lean, `gridType`-specialized Diorama-only TSL material suite out of `materials3d.ts` and replace hardware `THREE.PointLight` cubemaps with a single 16-tile RGBA8 Octahedral Light Atlas baked directly from `uOccTex` via analytical Grid-DDA (matching observer LoS), with per-tile dirty baking, spatial invalidation, time-sliced bake budgets, and direct TSL Lambert + GGX PBR + soft IGN-rotated PCF shading. Combine with sparse geometry generation, instanced tokens, zero-teardown sliding windows, `compileAsync()` pre-warming behind `<Throbber />`, and on-demand 0-FPS idle rendering.
- **Trade-offs:** Larger refactor within `models/three3d/` and requires visual verification (`3d-visual-verify`) to match/exceed Phase 3 lighting aesthetics. In exchange: zero shader recompiles ever after load, dynamic per-pixel early-out (`0` lights = `0` light cost, `1` light = only pixels inside that light's radius), 1 single texture binding for all 16 lights (lifting the WebGL2 8-light cap and cutting VRAM), O(1) light baking regardless of wall count, zero shadow bias/acne tuning, and automatic light shadowing through `Y=0` floor holes.

### Approach 3 — Lean Production Pipeline + Bucketed Hardware `PointLight`s *(Rejected)*
Same lean production refactor as Approach 2, but retains hardware `PointLight` cubemaps with bucketed light-count tiers (e.g., `0`, `4`, `8`, `16`) to avoid evaluating 16 lights on sparse maps.
- **Trade-offs:** Preserves Three.js's built-in cubemap PCF shadows, but still multiplies shader variants (slower startup if pre-compiled or stalls when crossing bucket boundaries), still pays 6 scene geometry passes per dirty light, and retains WebGL2's 8-light cap.

---

## 5. Detailed Design

### 5.1 Lean Production TSL Material Suite (`was-web/src/models/three3d/materials3dProd.ts`)

Create a dedicated production shader module used exclusively by `Drawing3D` (leaving `materials3d.ts` intact for `/dev/3d-sandbox`):

- **Compile-time specialization (`gridType: GridType3D`):**
  - `createProductionMaterialBundle(gridType, uniforms)` constructs ONLY the `square3d` 3-slab DDA *or* the `hex3d` 4-slab DDA (never both in the same shader).
  - Omits all unused sandbox branches: no Toon / Luminous / Clay styles (Diorama only), no `dda-1x`/`5x`/`9x` direct soft-LoS modes, no `cubemap-shadows` or `grid-dda` placed-light branches, no `corridor-50` or `depth-plane` stipple modes, and no parity-readback material.
  - Uses `MeshBasicNodeMaterial` for all surface materials (`wallMaterial`, `floorMaterial`, `wallJointMaterial`, `floorJointMaterial`, `tokenMaterial`) — zero `MeshPhysicalNodeMaterial` / `LightsNode` overhead.
  - All 5 surface materials read base colour from `instanceColor` (including `tokenMaterial`, eliminating `_tokenMaterialCache` completely!).
- **Swappable `TextureNode` references (zero recompiles on resize/setting change):**
  - Expose `occTexNode = texture(grid.getTexture())`, `octAtlasTexNode = texture(octAtlasTex)`, and `lightAtlasTexNode = texture(lightAtlasTex)` on `ProductionShaderUniforms`.
  - When `OccupancyGrid3D` changes texture dimensions (e.g., vertical Y-span growth) or the user toggles `shadowMapSize` (`512 ↔ 256`), update `texNode.value = nextTexture` and the tile-size uniform (`uLightAtlasTileSize`) in place — **no material disposal, no shader recompile**.
- **Direct TSL Placed-Light PBR & Soft Shadows:**
  - Uniforms: `uLightCount` (`0..16`), `uLightPos[16]` (`vec3`), `uLightColorRadius[16]` (`vec4(r, g, b, radius)`), `uLightAtlasTileSize` (`256` or `512`), `uLightingMode` (`0..3`), `uLosDimFloor` (`0.0` or `0.25`).
  - **Mode mapping** (unchanged semantics):
    - `uLightingMode = 0` (`all`, 0 lights): bright Tabletop Diorama.
    - `uLightingMode = 1` (`all`, ≥1 light): cool dim penumbra (`stylized * vec3(0.19, 0.23, 0.32)`) + placed lights everywhere.
    - `uLightingMode = 2` (`los`/`dim`, 0 lights): bright Tabletop Diorama × `effectiveVis` (`mix(uLosDimFloor, 1.0, losVis)`).
    - `uLightingMode = 3` (`los`/`dim`, ≥1 light): `penumbra * effectiveVis + placedLightContrib * losVis`. Notice that in strict `'los'` (`uLosDimFloor === 0`), out-of-LoS pixels (`losVis === 0`) produce exact `vec3(0.0)` with zero diffuse or specular bleed; in owner `'dim'` (`uLosDimFloor === 0.25`), out-of-LoS areas stay dimly readable at `0.25 * penumbra` with zero placed-light pools.
  - **Per-light evaluation inside `Loop(MAX_LIGHTS)`:**
    1. `If(i.greaterThanEqual(lCount), Break())`.
    2. Compute `toLight = lPos - samplePos` (`samplePos = positionWorld + n * 0.025`), `lDist = length(toLight)`, `cutoff = radius * LIGHT_DISTANCE_SCALE` (`1.4`).
    3. Early-out: `If(lDist.lessThan(cutoff), ...)` — fragments outside a light's sphere do **zero** atlas texture fetches and zero BRDF math!
    4. Back-face early-out: `lDir = toLight / max(lDist, 1e-4)`, `ndl = dot(n, lDir)`. Skip shadow lookup when `ndl <= 0.0`!
    5. **Soft octahedral shadow sampling:** Sample `uLightOctAtlasTex` tile `i` (4×4 atlas) using an **8-tap IGN-rotated Vogel disk** around `-lDir` (from light to fragment) in the tangent plane perpendicular to `lDir`, with physical angular penumbra radius `ang = clamp(LIGHT_SOFT_RADIUS / max(lDist, 0.5), 0.012, 0.09)` (where `LIGHT_SOFT_RADIUS ≈ 0.09`, tuned visually against the replicated sandbox maps). Compare each tap's decoded hit distance against `lDist - shadowBias` (with planar depth extrapolation along `n`, identical to `probeOctRing`, so grazing walls/floors never self-shadow!). Every texture fetch uses `.level(float(0))`.
    6. **Calibrated attenuation & GGX PBR BRDF:**
       - Distance attenuation matching Three.js's physically-based cutoff curve (`pow(clamp(1 - (d/cutoff)^4, 0, 1), 2) / (d^decay + 1)` scaled to match Phase 3's `LIGHT_POINT_INTENSITY = 22`, `LIGHT_DECAY = 1.4` perceptual brightness).
       - Diffuse (`stylizedAlbedo / PI` × `ndl`) + Schlick-Fresnel GGX specular (`roughness = isToken ? 0.42 : 0.78`, `metalness = isToken ? 0.14 : 0.04`, `F0 = mix(0.04, albedo, metalness)`).
       - Accumulate `lightCol * atten * shadowVis * (diffuse + specular)`.
- **Fixture & X-Ray Materials:**
  - `lightFixtureMaterial` stays in the production bundle (strictly gates fixture visibility by `computeMultiViewerSoftLos` in `'los'` mode, unchanged from Phase 3).
  - `lightXrayMaterial` and `previewMaterial` are created once at startup and included in `compileAsync()`.

---

### 5.2 Per-Tile Selective Octahedral Baking (`octahedralBaker3d.ts` & `lightAtlasBaker3d.ts`)

Both the **Observer LoS Atlas** (4×2 = 8 tiles × 512px = `2048×1024` RGBA8) and the **Placed Light Atlas** (4×4 = 16 tiles × `tileSize` = `1024×1024` at 256px or `2048×2048` at 512px RGBA8) share the same **tile-selective quad baker** pattern:

- **How tile-selective baking works (WebGPU + WebGL2 portable):**
  - The offscreen `RenderTarget` uses `NearestFilter`, `RGBAFormat`, `UnsignedByteType`, `depthBuffer: false`, `stencilBuffer: false`, `generateMipmaps: false`, `NoColorSpace`.
  - Instead of a single fullscreen quad that overwrites all tiles (or scissor rects with backend-dependent Y-origin flips), the baker renders **one small quad per dirty tile** placed at that tile's exact NDC rectangle `[-1, 1]²` in an orthographic `[-1, 1]` bake scene, with `renderer.autoClear = false`!
  - Because `PlaneGeometry` `uv()` spans `[0, 1]²` per tile quad directly, each dirty tile maps `localU = uv().x`, `localV = 1.0 - uv().y` (or uniform tile-index attribute `tileIdx`), eliminating atlas-index division errors and ensuring **only dirty tiles' pixels are shaded**.
  - On first creation (or resize), all active tiles are baked; `autoClear = false` preserves all untouched tiles on subsequent incremental bakes (verified on both WebGPU and WebGL2 during implementation; if a backend quirk is ever detected, a full-atlas fallback flag can be toggled cleanly).
  - Shared `OCT_MAX_DIST = 64.0` 16-bit RGBA8 `(hi, lo)` encoding yields `~0.001` world-unit depth precision across all lights (`max radius = 32`, `max cutoff = 44.8 < 64.0`).

- **Observer LoS Atlas incremental dirty tracking:**
  - Track each viewer slot `i ∈ [0..7]`'s last baked `(eyeX, eyeY, eyeZ, occVersion)`.
  - Only mark tile `i` dirty when viewer `i` moved (`> 1e-5`), newly activated, or `occVersion` incremented.
  - Bake all dirty viewer tiles immediately on the next rendered frame (moving 1 token bakes only 1 tile = 262k pixels instead of 2M pixels, keeping semantic LoS strictly 0 frames stale).

- **Placed Light Atlas sticky slots, spatial invalidation & time-sliced baking:**
  - Retain the sticky slot allocator (`assignActiveLightsToPool3D`, generalized for `LightAtlasSlotState3D` without `THREE.PointLight` objects!) so active lights keep their tile index `0..15` across frames and camera pans.
  - **Device cap lifted:** Because the light atlas uses **1 texture + 1 sampler** for all 16 lights, both WebGPU and WebGL2 support the full `MAX_LIGHTS = 16` shadow-casting lights! (Remove the 8-light WebGL2 cap in production.)
  - **Spatial invalidation on face edits:** When `_diffUpdateOccupancyFaces` detects changed faces, compute the bounding box `[dirtyMinX..dirtyMaxX, dirtyMinY..dirtyMaxY, dirtyMinZ..dirtyMaxZ]` of mutated face coordinates (padded by `1.0` world unit). Mark a light slot dirty **only** if its sphere `(pos, radius * LIGHT_DISTANCE_SCALE)` intersects that dirty AABB! Editing a wall on one side of a large dungeon triggers **0 light bakes** for distant lights.
  - **Time-sliced bake budget:**
    - Per-frame budget: **`2` tiles/frame** when `shadowMapSize === 512`, **`4` tiles/frame** when `shadowMapSize === 256` (configurable constants).
    - **Priority order:**
      1. **Unbaked / newly placed lights** (`hasEverBaked === false` or slot anchor changed) — always baked first so placing a single light renders with full shadows on the very next frame!
      2. **Geometry-invalidated existing lights** sorted by distance from `cameraController.target` (closest visible lights settle first; stale tiles keep showing their previous shadow map for 1–3 frames rather than popping dark or stalling the UI!).
    - While the dirty-light queue is non-empty, the demand-driven render loop schedules the next `requestAnimationFrame` automatically until the queue drains to zero.
  - **Resizing `shadowMapSize` (`512 ↔ 256`):** Recreate ONLY the light atlas `RenderTarget`, assign `uniforms.lightAtlasTexNode.value = newTex`, update `uLightAtlasTileSize`, and mark all active light slots dirty (time-sliced) — zero shader recompilation!

---

### 5.3 Zero-Teardown Sliding Windows & Occupancy Updates

- **Occupancy window recentering (every ~28 cells of panning):**
  - Add `OccupancyGrid3D.resetInPlace(boundsMin, boundsMax, faces)` for when `(sizeX, sizeY, sizeZ)` matches the existing allocation: zeros `_data`, repopulates `Y=0` default floor if enabled, applies `faces`, sets `_texture.needsUpdate = true`, and updates `minX/minY/minZ` in place!
  - If vertical span `(sizeY)` changed so the texture dimensions differ, allocate a new `OccupancyGrid3D`, swap `uniforms.occTexNode.value = nextGrid.getTexture()`, and dispose the old `OccupancyGrid3D` — **still zero shader recompilation**!
  - Update `uGridMin` and `uGridSize` uniforms, increment `_occVersion`, mark active viewer tiles dirty (baked immediately), and queue active light tiles dirty (time-sliced).
  - **Remove `_disposeSceneBindings()` from the recenter path!** Materials, bakers, token instanced meshes, and the FSR 1 `RenderPipeline` live for the entire `Drawing3D` session (for a given `gridType`) and are only disposed in `Drawing3D.dispose()` (or if `gridType` ever changes).
- **Default-floor window recentering:**
  - Adjust `DEFAULT_FLOOR_RECENTER_MARGIN_XZ` from `30` to `24` (`DEFAULT_FLOOR_HALF_SPAN_XZ` stays `36`), cutting recenter frequency in half (every **12 cells** instead of every 6) while keeping 24 cells of margin around the camera.
  - Default-floor recentering updates ONLY `_defaultFloorMesh` and `_defaultFloorSkirtMesh` matrices — it **never** increments `_occVersion` or invalidates any light or LoS tiles!

---

### 5.4 Sparse Non-Overlapping Geometry Builder (`was-web/src/models/three3d/geometryBuilder3d.ts`)

Refactor `buildNonOverlappingGeometry()` to eliminate dense `[minX..maxX] × [minY..maxY] × [minZ..maxZ]` volume scans:
- Accept `explicitFaces` directly (with an internal lookup map `Map<number, FaceData>` or integer-packed keys instead of string allocations, plus optional fallback wrapper if `/dev/3d-sandbox` passes an `OccupancyGrid3D` — keep the existing exported function signature compatible so `sandboxEngine.ts` and existing unit tests keep working!).
- **Sparse traversal:**
  1. Iterate ONLY over `explicitFaces` (skipping `occupancy === 0`) to populate floor panels, wall panels, and compact integer/coord lookup tables.
  2. For each placed wall or floor face, insert its directly incident edge coordinates (vertical edges, horizontal X/Z or hex edges) and 3D corner vertex coordinates into deduplicated candidate sets.
  3. Run the exact existing `emitSplitBoxJoint` / `emitSplitHexTriJoint` logic ONLY on those candidate edges and vertices.
- **Complexity:** Drops from `O(spanX × spanY × spanZ)` (~150k+ loop iterations + string allocations on widely spaced maps) to `O(|explicitFaces|)` (a few hundred iterations on typical edits), and eliminates allocating a temporary `visualGrid = new OccupancyGrid3D(...)` on every wall/floor edit.
- **Parity guarantee:** Unit-test bit-for-bit set equivalence against the reference dense algorithm on all 5 sandbox scenes (square and hex, multi-level, with Y-level colour isolation).

---

### 5.5 Non-Destructive Instanced Tokens & Decoupled Selection

- **Merged archetype geometries (`tokenLoader3d.ts`):**
  - Merge `bodyGeometries` for each `TokenModelKind` (`pawn-glb`, `sentinel`, `tower`, `behemoth`) into a single normalized `BufferGeometry` (using Three.js `mergeGeometries` after ensuring matching non-indexed `position`/`normal`/`uv` attributes) so each archetype renders in **1 draw call** via `InstancedMesh`.
- **Instanced token meshes (`drawing3d.ts`):**
  - Maintain up to 4 persistent `InstancedMesh`es (one per `TokenModelKind`, grown dynamically when token count exceeds capacity), all sharing **`materials.tokenMaterial`** (`instanceColor`).
  - **Decouple selection from token meshes:** Remove `isSelected` from `tokenMeshSig`. Selecting or deselecting a token updates ONLY `_selectionRingMesh` instance matrices (and `_tokenRecords[i].selected` for overlays) — zero token mesh disposal or recreation!
  - Pre-allocate `_selectionRingMesh` (count `0`, `visible = false`) during init so the very first token selection never compiles a new pipeline either.

---

### 5.6 Pre-Warmed Initial Load & Lazy Diagnostics

- **Lazy diagnostics (`rendererCore3d.ts`):**
  - Reuse the `GPUAdapter` already obtained in `_probeWebGpuLimits()` to read `adapter.info` and `maxTextureDimension2D` without calling `requestAdapter()` a second time.
  - Skip creating a throwaway WebGL2 probe canvas during WebGPU startup! Populate `webglRenderer` lazily (only if WebGL2 is the active backend or when `getDebugInfo()` is actually called).
- **Initial snapshot batching & exact completion signal (`honoLiveData.ts` + `mapChangeConsolidator.ts` + `map3dStateMachine.ts`):**
  - Newly created 3D maps have zero rows in `map_changes`, and unconsolidated maps (<100–450 edits) have only `incremental: true` rows — so `Map3D.tsx`'s current `!chs.incremental` check never triggers on empty or unconsolidated maps, and replaying 100+ incremental rows currently triggers 100+ synchronous `Drawing3D.syncScene()` rebuilds back-to-back!
  - Add optional `onSnapshotComplete?: () => void` (and `onSnapshotStart?: () => void`) callbacks to `ILiveData.watchMapChanges3D`, `HonoLiveData.watchMapChanges3D`, and `watchChanges3DAndConsolidate` (client-only, zero server/protocol changes).
  - Wrap `snapshot` frame replay in `Map3DStateMachine.beginBatch()` / `endBatch()` so all initial rows apply to `SimpleChangeTracker3D` first and push **one single `Drawing3DSnapshot`** when `onSnapshotComplete` fires — handling empty maps, unconsolidated incremental-only maps, and consolidated base+incremental maps identically with zero timer hacks.
  - **Offline / slow-WS behavior *(our call)*:** Keep `<Throbber />` visible until the initial WebSocket `snapshot` frame completes (never time out into a misleading blank default-floor map; `NetworkStatusBadge` in the nav bar remains visible to show connection/reconnect state).
- **Pre-compilation & initial loading gate (`drawing3d.ts` + `Map3D.tsx`):**
  - Keep `<Throbber />` displayed in `Map3D.tsx` until:
    1. `Drawing3D.init()` resolves,
    2. The initial WebSocket snapshot completes (`onSnapshotComplete` fires, syncing the single batched `Drawing3DSnapshot`), AND
    3. `Drawing3D.warmupAndRenderFirstFrame()` finishes:
       - Runs `await renderer.compileAsync(scene, camera)` with every production material represented (architecture meshes, token instanced mesh, fixture/X-ray meshes, preview meshes, selection ring, active grid, plus baker scenes and FSR 1 pipeline if active) so **all** WGSL/GLSL pipelines are compiled asynchronously while `<Throbber />` animates!
       - Bakes all initial active observer LoS tiles and initial active light atlas tiles (up to 16) before lifting `<Throbber />`, then renders frame 1 cleanly.

---

### 5.7 On-Demand Render Loop (0 FPS Idle, `#480`)

Replace `Drawing3D._startLoop()`'s unconditional `requestAnimationFrame` with a demand-driven scheduler:

- **Mechanism:**
  - Track `_needsRender = false` and `_rafId: number | null = null`.
  - `_requestRender()` sets `_needsRender = true` and, if `_rafId === null && !this._disposed && this._initialized`, schedules a single `requestAnimationFrame(() => this._tick())`.
  - `_tick()` clears `_rafId = null`, consumes `_needsRender = false`, runs `_renderSingleFrame()`, and **only** schedules another `requestAnimationFrame` if:
    1. `_needsRender` was set again during the frame, OR
    2. `_dirtyLightSlots.size > 0` (time-sliced light baking in progress), OR
    3. `_errorFlashTokenId !== null && performance.now() < _errorFlashExpiresAt` (error ring fade-out animation active).
- **All wake-up sources:**
  - `CameraController3D` gets an optional `onChange` callback invoked at the end of `updateCameraMatrices()` (covers `panOnXZ`, `orbitBy`, `zoomBy`, `setTarget`, `applyConfig`, `setAspect` automatically!).
  - `Drawing3D`: `syncScene()`, `syncPreview()`, `applyDisplaySettings()`, `setCameraMode()`, `resetView()`, `setActiveY()`, `focusTarget()`, `flashTokenError()`, `_handleResize()`.
  - Browser lifecycle: `document` `visibilitychange` (when `visibilityState === 'visible'`, call `_requestRender()` so returning to the tab refreshes cleanly) and canvas `webglcontextrestored` (when WebGL2 fallback recovers context, re-mark all atlases dirty and `_requestRender()`).
- **Overlay emissions while idle:** `_emitProjectedOverlaysIfChanged()` only runs when `_renderSingleFrame()` executes, so zero overlay projection CPU work happens while idle too!
- **Debug telemetry (`DebugInfo3D` + `Map3DDebugOverlay.tsx`):**
  - Add `renderState: 'active' | 'idle'`, `renderedFrames: number`, `pendingLightBakes: number`, and `lastFrameMs: number` so developers/users can verify 0-FPS idle and frame/bake times directly in the debug overlay.

---

## 6. Design Calls Made (For Review)

- **Time-sliced bake budgets:** `2` light tiles/frame at `512px` and `4` light tiles/frame at `256px`, with newly-added lights prioritized first and observer LoS tiles always baked immediately (0-frame LoS lag).
- **Default-floor recenter margin:** Relaxed from `30` to `24` (on the `±36` window) so recentering triggers every 12 cells instead of every 6 while still keeping a 24-cell buffer.
- **Idle FPS target:** Drops all the way to **0 FPS** (zero `requestAnimationFrame` callbacks) immediately once no input, fade animation, or pending light bake is active — matching 2D `DrawingOrtho`.
- **WebGL2 light cap:** Lifted from 8 to **16** shadow-casting lights in production since the Octahedral Light Atlas uses a single texture binding.
- **Initial snapshot batching & offline loading gate:** Add client-only `onSnapshotStart`/`onSnapshotComplete` hooks on `watchMapChanges3D` so empty/unconsolidated maps resolve cleanly without timer hacks, batch multi-row snapshot replays into a single `Drawing3D.syncScene()` push, and keep `<Throbber />` up if the WebSocket is still connecting (while `NetworkStatusBadge` stays visible).
- **Debug overlay telemetry:** Adding `renderState`, `renderedFrames`, `pendingLightBakes`, and `lastFrameMs` to `DebugInfo3D` so laptop vs desktop testing is directly measurable.

---

## 7. What's Left to the Builder

- Exact GGX specular intensity, distance-attenuation scale, and IGN Vogel-disk PCF angular radius constants in `materials3dProd.ts` (to be visually calibrated via Playwright `3d-visual-verify` screenshots comparing the replicated sandbox maps against Phase 3).
- Exact integer-key packing vs string-key strategy inside sparse `geometryBuilder3d.ts`, plus preserving backwards-compatible signatures for `sandboxEngine.ts`.
- Verifying `autoClear = false` + tile-quad NDC rendering on both Chromium WebGPU and WebGL2 (with a clean fallback path if needed).
- Exact `compileAsync()` dummy-scene/warmup sequencing so every production material & pipeline compiles during `<Throbber />` without flashing uninitialized geometry.
- Comprehensive Vitest unit tests (sparse vs dense geometry parity, light spatial invalidation & time-sliced bake queue, sticky slots, in-place occupancy recentering, demand-driven render loop wake/sleep) and Playwright GPU visual verification.
