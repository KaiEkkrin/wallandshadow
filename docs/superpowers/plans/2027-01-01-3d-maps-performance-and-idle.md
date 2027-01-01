# 3D Maps Performance, Hitch Elimination & Idle GPU Reduction Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate 3D map UI freezes on initial load, panning, light edits, and token selection (`#479`) and reduce idle GPU usage to 0 FPS when static (`#480`).

**Architecture:** Decouple production `Drawing3D` from the sandbox uber-shader into a lean `gridType`-specialized Diorama-only TSL material suite (`materials3dProd.ts`) backed by a 16-tile RGBA8 Octahedral Light Atlas (`lightAtlas3d.ts` + `lightAtlasBaker3d.ts`) instead of hardware `THREE.PointLight` cubemaps. Combine with sparse `O(faces)` geometry generation, merged instanced token rendering decoupled from selection, zero-teardown in-place occupancy recentering, batched initial WebSocket snapshot replay + `compileAsync()` pre-warming behind `<Throbber />`, and a demand-driven 0-FPS idle render loop.

**Tech Stack:** TypeScript (strict), React 19, Three.js r188 (`three/webgpu` + `three/tsl`), Vitest, Playwright (Chromium WebGPU + WebGL2).

**Spec:** [docs/superpowers/specs/2027-01-01-3d-maps-performance-and-idle-design.md](../specs/2027-01-01-3d-maps-performance-and-idle-design.md)

## Global Constraints

- Isolated 3D stack: all 3D rendering/UI stays in `was-web/src/models/three3d/`, `was-web/src/components/map3d/`, and `was-web/src/Map3D.tsx` (zero imports from 2D `src/models/three/`); only the client-only `onSnapshotStart`/`onSnapshotComplete` optional callbacks touch `@wallandshadow/shared` (`liveData.ts`), `honoLiveData.ts`, and `mapChangeConsolidator.ts` — zero server or wire-protocol changes.
- `/dev/3d-sandbox` (`sandboxEngine.ts`, `materials3d.ts`) remains untouched and compiling.
- Dual-backend WebGPU + WebGL2 compatibility in Chromium: every texture fetch inside non-uniform `If`/`Loop` uses `.level(float(0))`; loop-mutated variables use `.toVar()`.
- Zero GPU-to-CPU readbacks in production `Drawing3D`.
- Strict GPU resource disposal (`dispose()`) for all geometries, materials, textures, render targets, and instanced meshes.
- Hard semantic invariant: out-of-LoS pixels in strict `'los'` mode (`uLosDimFloor === 0`) remain exact `rgb(0, 0, 0)` with zero diffuse, specular, or light-fixture leakage.
- Avoid `any` and unsafe `as` casts; log all errors (`logError` / `console.warn`), never swallow failures silently.
- All unit test commands run from `was-web/` via `npx vitest run --config ./unit/vitest.config.ts <testFile>`.

## Review Focus

1. **Empty or unconsolidated 3D map on open** (0 rows or only `incremental: true` rows in `map_changes`): `onSnapshotComplete` must still fire and lift `<Throbber />` cleanly without hanging or triggering per-row rebuilds. *(Pinned in Task 6.)*
2. **Panning across sliding-window boundary when vertical span (`sizeY`) grows** (e.g., encountering a multi-story tower or selecting a size-4 token): `OccupancyGrid3D.resetInPlace()` returns `false`, triggering an in-place `occTexNode.value` texture swap with zero material/pipeline disposal and clean atlas re-bakes. *(Pinned in Tasks 2 and 7.)*
3. **Editing a wall near 1 light on a 16-light dungeon**: spatial AABB-vs-sphere invalidation dirties only lights whose radius overlaps the edited faces; distant lights keep cached tiles and incur 0 bakes. *(Pinned in Task 3.)*
4. **Toggling `shadowMapSize` (`512 ↔ 256`) or adding/removing lights (`0 → 1 → 16 → 0`)**: zero `THREE.PointLight`s, zero shader recompilations, old atlas `RenderTarget` cleanly disposed on resize, and newly placed lights always bake on the first frame. *(Pinned in Tasks 3, 4, and 7.)*
5. **Idle 0-FPS loop wake/sleep transitions**: static scene schedules zero `requestAnimationFrame` callbacks; camera moves, previews, WebSocket edits, resizes, `visibilitychange`, `webglcontextrestored`, error-flash fade, and pending light bakes each wake the loop and let it return cleanly to 0 FPS once settled. *(Pinned in Tasks 2 and 7.)*

---

## File Structure

- **Create:**
  - `was-web/src/models/three3d/lightAtlas3d.ts` — Pure 16-tile octahedral light atlas slot allocation, spatial invalidation, time-sliced bake queue, and NDC tile rect math.
  - `was-web/src/models/three3d/lightAtlasBaker3d.ts` — Reusable `TileSelectiveAtlasBaker3D` rendering only dirty tile quads into an RGBA8 `RenderTarget` (`autoClear = false`), supporting dynamic `tileSize` resize.
  - `was-web/src/models/three3d/materials3dProd.ts` — Lean, `gridType`-specialized Diorama-only production TSL material suite (direct GGX PBR + IGN-rotated octahedral PCF shadows, shared `instanceColor` token material, swappable `TextureNode`s, tile-selective LoS and light baker materials).
  - `was-web/unit/lightAtlas3d.test.ts` — Unit tests for `lightAtlas3d.ts`.
  - `was-web/unit/drawing3dLifecycle.test.ts` — Unit tests for in-place occupancy recentering, camera change hooks, and demand-driven render scheduling.
- **Modify:**
  - `was-web/src/models/three3d/geometryBuilder3d.ts` — Sparse `O(placed faces)` geometry builder preserving backwards-compatible `buildNonOverlappingGeometry()`.
  - `was-web/src/models/three3d/occupancyGrid3d.ts` — Add `resetInPlace(boundsMin, boundsMax, faces): boolean`.
  - `was-web/src/models/three3d/slidingWindow3d.ts` — Change `DEFAULT_FLOOR_RECENTER_MARGIN_XZ` from `30` to `24`.
  - `was-web/src/models/three3d/camera3d.ts` — Add `setOnChange(cb: (() => void) | null)`.
  - `was-web/src/models/three3d/tokenLoader3d.ts` — Add merged `mergedBodyGeometry: THREE.BufferGeometry` to `LoadedTokenTemplate`.
  - `was-web/src/models/three3d/rendererCore3d.ts` — Reuse `GPUAdapter` for diagnostics, defer WebGL2 probe canvas on WebGPU startup, add `compileAsync(scene, camera)` and `ensureWebGlDiagnostics()`.
  - `was-web/packages/shared/src/services/liveData.ts`, `was-web/src/services/honoLiveData.ts`, `was-web/src/models/mapChangeConsolidator.ts` — Optional `onSnapshotStart` / `onSnapshotComplete` on `watchMapChanges3D`.
  - `was-web/src/models/three3d/map3dStateMachine.ts` — `beginBatch()` / `endBatch()` and `IDrawing3DLike.warmupAndRenderFirstFrame?()`.
  - `was-web/src/models/three3d/drawing3d.ts` — Production pipeline switch, zero-teardown sliding windows, instanced tokens, demand-driven 0-FPS loop, `warmupAndRenderFirstFrame()`, extended `DebugInfo3D`.
  - `was-web/src/Map3D.tsx` & `was-web/src/components/map3d/Map3DDebugOverlay.tsx` — Initial load gate behind `<Throbber />`, snapshot batching, debug telemetry display.

---

### Task 1: Sparse Non-Overlapping Geometry Builder

**Files:**
- Modify: `was-web/src/models/three3d/geometryBuilder3d.ts`
- Test: `was-web/unit/three3dJoints.test.ts`

**Interfaces:**
- Consumes: `OccupancyGrid3D`, `FacePlacement3D`, `GridCoord3D`, `GridType3D`
- Produces:
  - `export function buildNonOverlappingGeometrySparse(gridType: GridType3D, explicitFaces: readonly FacePlacement3D[], options?: { readonly hexMaxFloorRadius?: number; readonly squareMaxFloorXZ?: { readonly x: number; readonly z: number } }): NonOverlappingMapGeometry`
  - Existing `export function buildNonOverlappingGeometry(grid: OccupancyGrid3D, boundsMax: GridCoord3D, explicitFaces: readonly FacePlacement3D[]): NonOverlappingMapGeometry` (kept intact for `sandboxEngine.ts` and existing tests; delegates to sparse internals when `defaultFloor === false`).

- [ ] **Step 1: Write failing parity and wide-span tests in `was-web/unit/three3dJoints.test.ts`**

Add tests comparing `buildNonOverlappingGeometrySparse` against `buildNonOverlappingGeometry` (sorted by rounded center/scale/yaw/colour) across:
- All 5 sandbox presets (`square-rooms`, `hex-citadel`, `occlusion-gauntlet`, `stress-square`, `stress-hex`) with `defaultFloor = false` explicit faces.
- A wide-span map with two walls at `(-60, 0, -60)` and `(60, 4, 60)` verifying exact panel/joint counts without allocating a `122 × 6 × 122` dense grid.

```ts
test('buildNonOverlappingGeometrySparse matches dense output on all sandbox scenes', () => {
  for (const id of SCENE_PRESET_IDS) {
    const def = buildSandboxScene(id);
    const solidFaces = def.faces.filter((f) => f.occupancy !== 0);
    const grid = new OccupancyGrid3D(def.gridType, false, def.boundsMin, def.boundsMax, solidFaces);
    const dense = buildNonOverlappingGeometry(grid, def.boundsMax, solidFaces);
    const sparse = buildNonOverlappingGeometrySparse(def.gridType, solidFaces, {
      hexMaxFloorRadius: Math.max(Math.abs(def.boundsMax.x) - 1, 5),
      squareMaxFloorXZ: { x: def.boundsMax.x, z: def.boundsMax.z },
    });
    expect(canonicalizeGeom(sparse)).toEqual(canonicalizeGeom(dense));
    grid.dispose();
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd was-web && npx vitest run --config ./unit/vitest.config.ts unit/three3dJoints.test.ts`
Expected: FAIL (`buildNonOverlappingGeometrySparse` is not exported).

- [ ] **Step 3: Implement `buildNonOverlappingGeometrySparse` in `was-web/src/models/three3d/geometryBuilder3d.ts`**

Implement sparse lookup maps (last-write-wins per `(x, y, z, channel)` skipping `occupancy === 0`), collect placed wall/floor panels directly from `explicitFaces`, build deduplicated candidate sets of incident edges and 3D vertices from each placed face:
- **Square3D incident elements:**
  - `f0` at `(x,y,z)` touches vertical edges `(x,y,z)` and `(x,y,z+1)`; horizontal Z-edges `(x,y,z)` and `(x,y+1,z)`; corners `(x,y,z)`, `(x,y,z+1)`, `(x,y+1,z)`, `(x,y+1,z+1)`.
  - `f1` at `(x,y,z)` touches vertical edges `(x,y,z)` and `(x+1,y,z)`; horizontal X-edges `(x,y,z)` and `(x,y+1,z)`; corners `(x,y,z)`, `(x+1,y,z)`, `(x,y+1,z)`, `(x+1,y+1,z)`.
  - `floor` at `(x,y,z)` touches horizontal X-edges `(x,y,z)` and `(x,y,z+1)`; horizontal Z-edges `(x,y,z)` and `(x+1,y,z)`; corners `(x,y,z)`, `(x+1,y,z)`, `(x,y,z+1)`, `(x+1,y,z+1)`.
- **Hex3D incident elements:**
  - Each vertical edge `(q,y,r,ch)` touches horizontal hex-edge beams at `(q,vy,r,ch)` for `vy ∈ {y, y+1}` and the 2 hex vertices `(V_A / V_B)` incident to `(q,r,ch)` for vertical post `ey = y` and 3D corners `vy ∈ {y, y+1}`.
  - Each rendered `floor` at `(q,y,r)` touches all 6 surrounding horizontal hex-edge beams at elevation `vy = y` and all 6 surrounding hex 3D corner nodes at `vy = y`.
- Reuse `emitSplitBoxJoint` / `emitSplitHexTriJoint` unchanged on those candidate sets. Keep `buildNonOverlappingGeometry` working identically for `sandboxEngine.ts` (including when `grid.defaultFloor === true`).

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd was-web && npx vitest run --config ./unit/vitest.config.ts unit/three3dJoints.test.ts`
Expected: PASS (all existing + new parity and wide-span tests pass).

- [ ] **Step 5: Commit**

```bash
git add was-web/src/models/three3d/geometryBuilder3d.ts was-web/unit/three3dJoints.test.ts
git commit -m "perf(3d): add sparse O(faces) non-overlapping geometry builder (#479)"
```

---

### Task 2: In-Place Occupancy Reset, Relaxed Default-Floor Margin & Camera Change Hook

**Files:**
- Modify: `was-web/src/models/three3d/occupancyGrid3d.ts`
- Modify: `was-web/src/models/three3d/slidingWindow3d.ts:24`
- Modify: `was-web/src/models/three3d/camera3d.ts`
- Create: `was-web/unit/drawing3dLifecycle.test.ts`
- Modify: `was-web/unit/slidingWindow3d.test.ts` (update any test asserting the old `30` margin literal if present)

**Interfaces:**
- Consumes: `WindowBounds3D`, `FacePlacement3D`
- Produces:
  - `OccupancyGrid3D.resetInPlace(boundsMin: GridCoord3D, boundsMax: GridCoord3D, faces: readonly FacePlacement3D[]): boolean` (updates `minX/minY/minZ`, zeros `_data`, re-applies default floor & `faces`, sets `_texture.needsUpdate = true` when `(sizeX, sizeY, sizeZ)` match; returns `false` without mutating when dimensions differ).
  - `DEFAULT_FLOOR_RECENTER_MARGIN_XZ = 24` in `slidingWindow3d.ts`.
  - `CameraController3D.setOnChange(cb: (() => void) | null): void` (invoked on every `updateCameraMatrices()` call).

- [ ] **Step 1: Write failing tests in `was-web/unit/drawing3dLifecycle.test.ts`**

Add tests for:
- `OccupancyGrid3D.resetInPlace` returns `true`, preserves the exact `THREE.DataTexture` object reference, sets `tex.needsUpdate`, shifts `minX/minY/minZ`, clears old faces, restores `Y=0` default floor, and writes new faces when dimensions match.
- `OccupancyGrid3D.resetInPlace` returns `false` (leaving old data untouched) when `sizeY` expands (e.g., `maxY: 1` → `maxY: 4`).
- `CameraController3D.setOnChange` fires on `panOnXZ`, `orbitBy`, `zoomBy`, `setTarget`, `applyConfig`, and `setAspect`, and stops firing after `setOnChange(null)`.
- `DEFAULT_FLOOR_RECENTER_MARGIN_XZ` equals `24` (recentering triggers after moving >12 cells from center, not at 7 cells).

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd was-web && npx vitest run --config ./unit/vitest.config.ts unit/drawing3dLifecycle.test.ts unit/slidingWindow3d.test.ts`
Expected: FAIL (`resetInPlace` / `setOnChange` not defined, margin is `30`).

- [ ] **Step 3: Implement `resetInPlace`, margin `24`, and `setOnChange`**

- In `was-web/src/models/three3d/occupancyGrid3d.ts`: make `minX`, `minY`, `minZ` mutable via private backing fields with getters (`get minX()`, `get minY()`, `get minZ()`) so external readonly semantics remain intact while `resetInPlace` updates them cleanly.
- In `was-web/src/models/three3d/slidingWindow3d.ts`: set `export const DEFAULT_FLOOR_RECENTER_MARGIN_XZ = 24;` and adjust any hard-coded `30` assertion in `was-web/unit/slidingWindow3d.test.ts` if one exists.
- In `was-web/src/models/three3d/camera3d.ts`: store `private _onChange: (() => void) | null = null;`, expose `setOnChange(cb)`, and invoke `this._onChange?.()` at the end of `updateCameraMatrices()`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd was-web && npx vitest run --config ./unit/vitest.config.ts unit/drawing3dLifecycle.test.ts unit/slidingWindow3d.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add was-web/src/models/three3d/occupancyGrid3d.ts was-web/src/models/three3d/slidingWindow3d.ts was-web/src/models/three3d/camera3d.ts was-web/unit/drawing3dLifecycle.test.ts was-web/unit/slidingWindow3d.test.ts
git commit -m "perf(3d): support in-place occupancy reset, 24-cell floor margin, and camera onChange (#479, #480)"
```

---

### Task 3: Octahedral Light Atlas Slot Manager, Spatial Invalidation & Time-Sliced Bake Queue

**Files:**
- Create: `was-web/src/models/three3d/lightAtlas3d.ts`
- Create: `was-web/unit/lightAtlas3d.test.ts`

**Interfaces:**
- Consumes: `ILight3D`, `lightAnchor3DString`, `GridType3D`, `WorldPoint3D`, `getLight3DWorldPosition`, `ShadowMapSize3D`, `MAX_LIGHTS` (`16`)
- Produces in `was-web/src/models/three3d/lightAtlas3d.ts`:
  - Constants: `LIGHT_ATLAS_COLS = 4`, `LIGHT_ATLAS_ROWS = 4`, `LIGHT_DISTANCE_SCALE = 1.4`, `LIGHT_BAKE_BUDGET_512 = 2`, `LIGHT_BAKE_BUDGET_256 = 4`, `getLightBakeBudget(shadowMapSize: ShadowMapSize3D): number`
  - Types:
    ```ts
    export interface DirtyBox3D {
      minX: number; minY: number; minZ: number;
      maxX: number; maxY: number; maxZ: number;
    }

    export interface LightAtlasSlot3D {
      readonly tileIndex: number; // 0..15
      anchorKey: string | null;
      active: boolean;
      posX: number; posY: number; posZ: number;
      radius: number;
      colour: number;
      dirty: boolean;
      hasEverBaked: boolean;
    }

    export interface TileNdcRect {
      readonly centerX: number; // NDC [-1, 1]
      readonly centerY: number; // NDC [-1, 1]
      readonly width: number;   // NDC [0, 2]
      readonly height: number;  // NDC [0, 2]
    }
    ```
  - Functions:
    - `createLightAtlasSlots(count?: number): LightAtlasSlot3D[]`
    - `assignActiveLightsToAtlas3D(params: { readonly slots: readonly LightAtlasSlot3D[]; readonly lights: readonly ILight3D[]; readonly gridType: GridType3D; readonly target: WorldPoint3D; readonly maxActive?: number }): ILight3D[]` — sticky slot retention; marks `dirty = true` and `hasEverBaked = false` on newly activated/evicted slots; marks `dirty = true` on position/radius changes; leaves clean slots untouched (colour-only edits do NOT dirty shadow tiles!).
    - `markLightsDirtyInBox3D(slots: readonly LightAtlasSlot3D[], box: DirtyBox3D, pad?: number): number` — marks active slots dirty iff their sphere `(pos, radius * LIGHT_DISTANCE_SCALE)` intersects the padded AABB; returns count newly dirtied.
    - `markAllActiveLightsDirty3D(slots: readonly LightAtlasSlot3D[]): void`
    - `dequeueLightBakeBatch3D(slots: readonly LightAtlasSlot3D[], target: WorldPoint3D, budget: number): LightAtlasSlot3D[]` — selects up to `budget` dirty active slots ordered by: (1) `!hasEverBaked` first (new lights bake on frame 0), then (2) squared distance from `target` ascending, then (3) `tileIndex` ascending; marks returned slots `dirty = false`, `hasEverBaked = true`.
    - `countDirtyLightSlots3D(slots: readonly LightAtlasSlot3D[]): number`
    - `computeTileNdcRect(tileIndex: number, cols: number, rows: number): TileNdcRect` — exact NDC center/size matching `octUvToAtlasUv` row/col layout (`col = idx % cols`, `row = Math.floor(idx / cols)` with `V` orientation matching Three.js RenderTarget).

- [ ] **Step 1: Write failing tests in `was-web/unit/lightAtlas3d.test.ts`**

Test:
- Sticky slot retention when adding/removing lights and when panning with >16 lights (`24` lights → `16` closest with deterministic `lightAnchor3DString` tie-breaking).
- Colour-only edits update `slot.colour` without setting `slot.dirty = true`.
- `markLightsDirtyInBox3D` dirties ONLY lights whose `radius * 1.4` sphere intersects the edited wall's padded AABB (e.g., 16 lights spread across a 48×48 dungeon, edit wall at `(0,0,0)` → only nearby lights dirty, distant lights stay `dirty === false`).
- `dequeueLightBakeBatch3D` respects budget (`2` at 512px, `4` at 256px), prioritizes unbaked new lights ahead of geometry-invalidated lights even if farther from camera, and breaks ties by distance to camera target.
- `computeTileNdcRect` partitions `[-1, 1] × [-1, 1]` into `cols × rows` disjoint, gap-free rects covering the full `[-1, 1]²` canvas.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd was-web && npx vitest run --config ./unit/vitest.config.ts unit/lightAtlas3d.test.ts`
Expected: FAIL (`lightAtlas3d.ts` does not exist).

- [ ] **Step 3: Implement `was-web/src/models/three3d/lightAtlas3d.ts`**

Keep all functions pure and allocation-minimal. For `computeTileNdcRect(tileIndex, cols, rows)`:
- `col = tileIndex % cols`, `row = Math.floor(tileIndex / cols)`
- `width = 2 / cols`, `height = 2 / rows`
- `centerX = -1 + (col + 0.5) * width`
- Note Three.js RenderTarget V-inversion documented in `materials3d.ts`: `row = 0` sits at `bakerV ∈ [0, 1/rows]` which corresponds to `uv.y ∈ [1 - 1/rows, 1]` i.e. top of NDC (`centerY = 1 - (row + 0.5) * height`) — document and match this exact convention with `TileSelectiveAtlasBaker3D` and `materials3dProd.ts`!

- [ ] **Step 4: Run test to verify it passes**

Run: `cd was-web && npx vitest run --config ./unit/vitest.config.ts unit/lightAtlas3d.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add was-web/src/models/three3d/lightAtlas3d.ts was-web/unit/lightAtlas3d.test.ts
git commit -m "feat(3d): add octahedral light atlas slot manager, spatial invalidation, and time-sliced queue (#479)"
```

---

### Task 4: Tile-Selective Atlas Baker, Merged Token Geometries & Lean Production Material Suite

**Files:**
- Create: `was-web/src/models/three3d/lightAtlasBaker3d.ts`
- Create: `was-web/src/models/three3d/materials3dProd.ts`
- Modify: `was-web/src/models/three3d/tokenLoader3d.ts`
- Test: `was-web/unit/lightAtlas3d.test.ts` (add tests for `TileSelectiveAtlasBaker3D` resize/disposal and `buildProceduralTokenTemplates().mergedBodyGeometry`)

**Interfaces:**
- Consumes: `OccupancyGrid3D`, `OCT_ATLAS_COLS`, `OCT_ATLAS_ROWS`, `OCT_MAX_DIST`, `OCT_TILE_SIZE`, `LIGHT_ATLAS_COLS`, `LIGHT_ATLAS_ROWS`, `LIGHT_DISTANCE_SCALE`, `computeTileNdcRect`, `GridType3D`, `MAX_VIEWERS`, `MAX_LIGHTS`, `ShadowMapSize3D`, `ENABLE_UPPER_LEDGE_FLOOR_VISIBILITY`, `DDA_ORIGIN_BIAS_X/Y/Z`, `MAX_DDA_STEPS`
- Produces:
  - In `tokenLoader3d.ts`: `LoadedTokenTemplate.mergedBodyGeometry: THREE.BufferGeometry` (single non-indexed merged geometry with `position`, `normal`, `uv`, disposed in `disposeTokenTemplate`).
  - In `lightAtlasBaker3d.ts`:
    ```ts
    export class TileSelectiveAtlasBaker3D {
      constructor(cols: number, rows: number, tileSize: number);
      get texture(): THREE.Texture;
      get tileSize(): number;
      get cols(): number;
      get rows(): number;
      /** Recreates the RenderTarget for a new tileSize, disposes the old one, and returns the new texture. */
      resize(tileSize: number): THREE.Texture;
      /**
       * Renders only `dirtyTileIndices` into the atlas RenderTarget using `autoClear = false`
       * (or clears + renders on first bake). Each tile quad writes its tile index into an
       * instanced attribute `aTileIndex` read by the baker material.
       */
      bakeTiles(
        renderer: WebGPURenderer,
        bakeMaterial: THREE.Material,
        dirtyTileIndices: readonly number[],
        clearAll?: boolean
      ): void;
      /** Exposes the bake scene & camera for `renderer.compileAsync()`. */
      getBakeSceneAndCamera(bakeMaterial: THREE.Material): {
        readonly scene: THREE.Scene;
        readonly camera: THREE.OrthographicCamera;
      };
      dispose(): void;
    }
    ```
  - In `materials3dProd.ts`:
    ```ts
    export interface ProductionShaderUniforms {
      uGridMin: UniformNode<'vec3', THREE.Vector3>;
      uGridSize: UniformNode<'vec3', THREE.Vector3>;
      uDefaultFloor: UniformNode<'float', number>;
      uViewerCount: UniformNode<'float', number>;
      uViewerPos: ReturnType<typeof uniformArray<'vec3'>>;
      uLightCount: UniformNode<'float', number>;
      uLightPos: ReturnType<typeof uniformArray<'vec3'>>;
      uLightColorRadius: ReturnType<typeof uniformArray<'vec4'>>;
      uLightTileIndex: ReturnType<typeof uniformArray<'float'>>; // maps active light i -> atlas tile slot (0..15)
      uLightAtlasTileSize: UniformNode<'float', number>;
      uLightingMode: UniformNode<'float', number>; // 0=all, 1=all+lights, 2=los, 3=los+lights
      uLosDimFloor: UniformNode<'float', number>;
      uStippleMode: UniformNode<'float', number>; // 0=off, 1=corridor, 4=y-slice
      uStippleWidth: UniformNode<'float', number>;
      uTargetPos: UniformNode<'vec3', THREE.Vector3>;
      uCameraForward: UniformNode<'vec3', THREE.Vector3>;
      uVogelDisk: ReturnType<typeof uniformArray<'vec2'>>;
      uLightPcfDisk: ReturnType<typeof uniformArray<'vec2'>>;
      occTexNode: TextureNode;
      octAtlasTexNode: TextureNode;
      lightAtlasTexNode: TextureNode;
    }

    export interface ProductionMaterialBundle {
      readonly wallMaterial: MeshBasicNodeMaterial;
      readonly floorMaterial: MeshBasicNodeMaterial;
      readonly wallJointMaterial: MeshBasicNodeMaterial;
      readonly floorJointMaterial: MeshBasicNodeMaterial;
      readonly tokenMaterial: MeshBasicNodeMaterial;
      readonly lightFixtureMaterial: MeshBasicNodeMaterial;
      readonly lightXrayMaterial: MeshBasicNodeMaterial;
      readonly viewerBakerMaterial: MeshBasicNodeMaterial;
      readonly lightBakerMaterial: MeshBasicNodeMaterial;
      dispose(): void;
    }

    export function createProductionUniforms(
      grid: OccupancyGrid3D,
      octAtlasTex: THREE.Texture,
      lightAtlasTex: THREE.Texture,
      lightAtlasTileSize: ShadowMapSize3D
    ): ProductionShaderUniforms;

    export function createProductionMaterialBundle(
      gridType: GridType3D,
      uniforms: ProductionShaderUniforms
    ): ProductionMaterialBundle;
    ```

- [ ] **Step 1: Write failing unit tests in `was-web/unit/lightAtlas3d.test.ts`**

Add tests for:
- `buildProceduralTokenTemplates()` produces a valid non-empty `mergedBodyGeometry` (with `position`, `normal`, `uv` attributes) for `sentinel`, `tower`, and `behemoth`, and `disposeTokenTemplate()` disposes it cleanly.
- `TileSelectiveAtlasBaker3D`: creates `cols * tileSize × rows * tileSize` `RenderTarget`, `bakeTiles()` calls `renderer.render()` with `autoClear = false` (restoring previous `autoClear` and `renderTarget` in `finally`), skips `render()` when `dirtyTileIndices` is empty, and `resize(256)` disposes the old `RenderTarget` and returns a new `1024×1024` texture.
- `createProductionUniforms` + `createProductionMaterialBundle('square3d', ...)` and `'hex3d'` construct all 9 materials cleanly and allow swapping `uniforms.occTexNode.value` and `uniforms.lightAtlasTexNode.value` without throwing, and `bundle.dispose()` cleans up cleanly.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd was-web && npx vitest run --config ./unit/vitest.config.ts unit/lightAtlas3d.test.ts`
Expected: FAIL (`lightAtlasBaker3d.ts` and `materials3dProd.ts` do not exist).

- [ ] **Step 3: Add `mergedBodyGeometry` to `was-web/src/models/three3d/tokenLoader3d.ts`**

Use `mergeGeometries` from `three/addons/utils/BufferGeometryUtils.js` on non-indexed clones of `bodyGeometries` (stripping extra attributes if any so only `position`, `normal`, `uv` exist before merging). Dispose `mergedBodyGeometry` inside `disposeTokenTemplate`.

- [ ] **Step 4: Implement `TileSelectiveAtlasBaker3D` in `was-web/src/models/three3d/lightAtlasBaker3d.ts`**

Use an `InstancedMesh` of a unit `PlaneGeometry(1, 1)` with capacity `cols * rows` and an `InstancedBufferAttribute` (`aTileIndex`, itemSize `1`) so a single draw call bakes any subset of dirty tiles (`mesh.count = dirtyTileIndices.length`). Position each instance at `computeTileNdcRect(tileIdx, cols, rows)`. Save/restore `renderer.getRenderTarget()` and `renderer.autoClear` in `try/finally`. When `clearAll === true` (first bake or after resize), keep `renderer.autoClear = true`; otherwise set `renderer.autoClear = false` so untouched tiles persist!

- [ ] **Step 5: Implement `was-web/src/models/three3d/materials3dProd.ts`**

Build the lean production TSL suite:
- **Compile-time `gridType` specialization:** build ONLY the `square3d` 3-slab DDA or `hex3d` 4-slab DDA (never both).
- **Diorama-only surface shading:** keep exact Tabletop Diorama key/fill/hemi lighting, orientation contrast, bottom crease AO, top-cap accent, and square-floor panel border (`isFloor && gridType === 'square3d' && !isJoint`).
- **Stippling:** only modes `0` (off), `1` (corridor), `4` (y-slice).
- **Observer LoS:** keep the exact 3-stage `sampleOctahedralViewerSoftLos` hybrid (Stage 1/2 octahedral atlas fast paths + Stage 3 13-tap IGN Vogel-disk analytical DDA) reading `octAtlasTexNode`, plus `ENABLE_UPPER_LEDGE_FLOOR_VISIBILITY`.
- **Tile-selective baker materials (`viewerBakerMaterial` & `lightBakerMaterial`):**
  - Read `attribute('aTileIndex', 'float')` and `uv()` directly (`localU = uv().x`, `localV = 1.0 - uv().y`, `octUV = vec2(localU * 2 - 1, localV * 2 - 1)`), decode `dir = octDecodeDir(octUV)`, look up `uViewerPos.element(int(tileIdx))` (or `uLightPos.element(int(tileIdx))` — note: `uLightPos` is indexed by `tileIndex` `0..15` directly so sticky slots match tile indices 1:1!), trace `traceDdaHitDistEx(origin, dir, float(OCT_MAX_DIST)).x`, and pack into 16-bit RGBA8 `(hi, lo, 0, 1)`.
  - Notice how clean indexing `uLightPos` and `uLightColorRadius` by active index `i < uLightCount` while passing `uLightTileIndex.element(i)` (OR indexing `uLightPos` by tile index `0..15` via `uLightTileIndex`) is:
    - **Best convention (zero ambiguity):** `uLightPos[tileIdx]` stores the world position of atlas tile `tileIdx` (`0..15`) so `lightBakerMaterial` simply reads `uLightPos.element(int(tileIdx))`; `uLightTileIndex[i]` (`i ∈ [0..uLightCount-1]`) holds the active slot's `tileIndex`, and the fragment light loop reads `tileIdx = uLightTileIndex.element(i)`, `lPos = uLightPos.element(int(tileIdx))`, `lColRad = uLightColorRadius.element(int(tileIdx))`! That keeps baker and shader 100% consistent with sticky slots!
- **Direct TSL PBR placed-light loop (Modes 1 & 3):**
  - Loop `i = 0..MAX_LIGHTS-1`, `If(i.greaterThanEqual(lCount), Break())`.
  - Distance early-out `lDist < radius * LIGHT_DISTANCE_SCALE` (`1.4`), back-face early-out `ndl > 0.0`.
  - **Soft octahedral PCF shadows:** 8-tap IGN-rotated Vogel disk (`uLightPcfDisk`) around `-lDir` in the tangent plane perpendicular to `lDir`, angular radius `clamp(0.09 / max(lDist, 0.5), 0.014, 0.085)`, planar depth extrapolation along `n` (clamped `<= lDist`) with `0.025` bias, sampling `lightAtlasTexNode` at `tileIdx` with `.level(float(0))` and dynamic `uLightAtlasTileSize` half-texel clamp.
  - **Calibrated attenuation + GGX specular BRDF:** smooth cutoff `(1 - (d/cutoff)^4)^2 / (pow(max(d, 0.35), 1.4) + 0.5)` scaled to match Phase 3 brightness; Lambert diffuse + GGX NDF/Smith-Schlick/Fresnel specular (`roughness = isToken ? 0.42 : 0.78`, `metalness = isToken ? 0.14 : 0.04`).
  - **Hard semantic invariant in Mode 3:** multiply total placed-light contribution by `losVis`, and penumbra by `mix(uLosDimFloor, 1.0, losVis)` — exact `vec3(0.0)` when `losVis === 0 && uLosDimFloor === 0`.
- **Fixture & X-ray materials:** `lightFixtureMaterial` (gated by `computeMultiViewerSoftLos` in `'los'`/`'dim'`), `lightXrayMaterial` (`GreaterDepth`, unchanged from Phase 3).

- [ ] **Step 6: Run tests to verify they pass**

Run: `cd was-web && npx vitest run --config ./unit/vitest.config.ts unit/lightAtlas3d.test.ts`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add was-web/src/models/three3d/tokenLoader3d.ts was-web/src/models/three3d/lightAtlasBaker3d.ts was-web/src/models/three3d/materials3dProd.ts was-web/unit/lightAtlas3d.test.ts
git commit -m "feat(3d): add tile-selective octahedral baker, merged token geometry, and lean production TSL shaders (#479)"
```

---

### Task 5: Lazy Diagnostics & Async Compilation Support in `RendererCore3D`

**Files:**
- Modify: `was-web/src/models/three3d/rendererCore3d.ts`
- Modify: `was-web/unit/rendererCore3d.test.ts`

**Interfaces:**
- Consumes: `WebGPURenderer` (`compileAsync`, `info`, `backend`)
- Produces in `RendererCore3D`:
  - Reuses the `GPUAdapter` from `_probeWebGpuLimits()` so `init()` calls `navigator.gpu.requestAdapter()` **at most once** and skips creating a throwaway WebGL2 probe canvas when WebGPU is active.
  - `async compileAsync(scene: THREE.Scene, camera: THREE.Camera): Promise<void>` — delegates to `this._renderer.compileAsync(scene, camera)` when available (guarded by `_disposed` and generation fencing).
  - `getDiagnostics(includeWebGlProbe?: boolean): AdapterDiagnostics` — returns cached diagnostics, lazily probing `WEBGL_debug_renderer_info` only when `includeWebGlProbe === true` and `webglRenderer === ''`.
  - Keep `maxShadowCastingLights` intact for `sandboxEngine.ts` and existing tests.

- [ ] **Step 1: Add failing tests in `was-web/unit/rendererCore3d.test.ts`**

Add tests verifying:
- Successful WebGPU `init()` calls `navigator.gpu.requestAdapter()` **exactly once** (not twice) and populates `gpuVendor`/`maxTextureSize` from that adapter without touching `document.createElement('canvas')`.
- `compileAsync(scene, camera)` calls `renderer.compileAsync(scene, camera)` when initialized and is a safe no-op when disposed or before init.
- Update the existing `logs warning when diagnostics requestAdapter rejects` test if it relied on a 2nd `requestAdapter` call (now verify single-call failure warning cleanly).

- [ ] **Step 2: Run test to verify it fails**

Run: `cd was-web && npx vitest run --config ./unit/vitest.config.ts unit/rendererCore3d.test.ts`
Expected: FAIL (`requestAdapter` called twice; `compileAsync` does not exist).

- [ ] **Step 3: Implement single-probe diagnostics and `compileAsync` in `was-web/src/models/three3d/rendererCore3d.ts`**

Return `adapterInfo` and `maxTextureSize` directly from `_probeWebGpuLimits()`. Only run the WebGL2 probe canvas during `init()` when `activeBackend === 'webgl2'`, or lazily via `getDiagnostics(true)`. Add `async compileAsync(scene, camera)` checking `typeof renderer.compileAsync === 'function'`.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd was-web && npx vitest run --config ./unit/vitest.config.ts unit/rendererCore3d.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add was-web/src/models/three3d/rendererCore3d.ts was-web/unit/rendererCore3d.test.ts
git commit -m "perf(3d): deduplicate adapter probe, defer WebGL2 probe, and expose compileAsync (#479)"
```

---

### Task 6: Client-Only Snapshot Batching & Exact Completion Hook

**Files:**
- Modify: `was-web/packages/shared/src/services/liveData.ts:57-62`
- Modify: `was-web/src/services/honoLiveData.ts:265-306`
- Modify: `was-web/src/models/mapChangeConsolidator.ts:120-135`
- Modify: `was-web/src/models/three3d/map3dStateMachine.ts`
- Modify: `was-web/unit/honoLiveData3d.test.ts`
- Modify: `was-web/unit/mapChangeConsolidator3d.test.ts`
- Modify: `was-web/unit/map3dStateMachine.test.ts`

**Interfaces:**
- Produces:
  - `ILiveData.watchMapChanges3D(mapId, onNext, onError?, onSubscribed?, onSnapshotStart?, onSnapshotComplete?): () => void`
  - `watchChanges3DAndConsolidate(live, api, adventureId, mapId, onNext, onReset, onError?, resyncIntervalMillis?, onSnapshotStart?, onSnapshotComplete?): (() => void) | undefined`
  - `Map3DStateMachine.beginBatch(): void` / `endBatch(): void` — while batch depth > 0, `applyIncomingChanges()` applies changes to `_tracker` without pushing intermediate snapshots to `Drawing3D`; `endBatch()` reconciles selection/sprites and pushes **one single** `_emitStateAndSync()`!
  - `IDrawing3DLike.warmupAndRenderFirstFrame?(): Promise<void>`

- [ ] **Step 1: Write failing tests in `honoLiveData3d.test.ts`, `mapChangeConsolidator3d.test.ts`, and `map3dStateMachine.test.ts`**

Add tests covering:
- `HonoLiveData.watchMapChanges3D`: calls `onSnapshotStart()` before replaying `data.changes` and `onSnapshotComplete()` after — including when `data.changes` is `[]` (empty brand-new map!) and when `data.changes` contains only `incremental: true` rows (unconsolidated map!).
- `watchChanges3DAndConsolidate`: forwards `onSnapshotStart` and `onSnapshotComplete` through to `live.watchMapChanges3D`.
- `Map3DStateMachine.beginBatch()` / `endBatch()`: replaying 10 incremental `Changes3D` envelopes inside a batch invokes `drawing.syncScene()` **exactly once** (on `endBatch()`), with all 10 changes reflected in the final snapshot; calling `beginBatch()`/`endBatch()` on an empty map still emits state cleanly.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd was-web && npx vitest run --config ./unit/vitest.config.ts unit/honoLiveData3d.test.ts unit/mapChangeConsolidator3d.test.ts unit/map3dStateMachine.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement snapshot hooks and `Map3DStateMachine` batching**

- Update `ILiveData.watchMapChanges3D` (`packages/shared/src/services/liveData.ts`), `HonoLiveData.watchMapChanges3D` (`honoLiveData.ts`, wrapping the snapshot loop in `try { onSnapshotStart?.(); ... } finally { onSnapshotComplete?.(); }`), and `watchChanges3DAndConsolidate` (`mapChangeConsolidator.ts`).
- In `Map3DStateMachine`: add `private _batchDepth = 0; private _batchDirty = false;`. Inside `applyIncomingChanges`, when `_batchDepth > 0`, mark `_batchDirty = true` and skip `_pruneSelection()` / `_resolveSpritesForCurrentTokens()` / `_emitStateAndSync()`. In `endBatch()`, decrement `_batchDepth`; when it reaches `0` and `_batchDirty` is true, clear `_batchDirty`, run `_pruneSelection()`, `_resolveSpritesForCurrentTokens()`, and `_emitStateAndSync()`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd was-web && npx vitest run --config ./unit/vitest.config.ts unit/honoLiveData3d.test.ts unit/mapChangeConsolidator3d.test.ts unit/map3dStateMachine.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add was-web/packages/shared/src/services/liveData.ts was-web/src/services/honoLiveData.ts was-web/src/models/mapChangeConsolidator.ts was-web/src/models/three3d/map3dStateMachine.ts was-web/unit/honoLiveData3d.test.ts was-web/unit/mapChangeConsolidator3d.test.ts was-web/unit/map3dStateMachine.test.ts
git commit -m "perf(3d): batch initial WebSocket snapshot replay and expose snapshot completion hook (#479)"
```

---

### Task 7: Production `Drawing3D` Overhaul & Demand-Driven 0-FPS Render Loop

**Files:**
- Modify: `was-web/src/models/three3d/drawing3d.ts`
- Modify: `was-web/unit/drawing3dLights.test.ts`
- Modify: `was-web/unit/drawing3dLifecycle.test.ts`

**Interfaces:**
- Consumes: `materials3dProd.ts`, `lightAtlas3d.ts`, `lightAtlasBaker3d.ts`, `buildNonOverlappingGeometrySparse`, `OccupancyGrid3D.resetInPlace`, `CameraController3D.setOnChange`, `RendererCore3D.compileAsync`, `LoadedTokenTemplate.mergedBodyGeometry`
- Produces in `Drawing3D`:
  - `warmupAndRenderFirstFrame(): Promise<void>` — pre-compiles all production materials & baker scenes via `rendererCore.compileAsync()`, bakes all initial dirty viewer + light tiles, renders frame 1, and enables demand-driven scheduling.
  - Demand-driven 0-FPS scheduler: `_requestRender()`, `_tick()` (stops scheduling rAF when `_needsRender === false && countDirtyLightSlots3D(...) === 0 && !errorFlashActive`), wired to `cameraController.setOnChange`, `ResizeObserver`, `document` `visibilitychange`, and canvas `webglcontextrestored`.
  - Extended `DebugInfo3D`: adds `renderState: 'active' | 'idle'`, `renderedFrames: number`, `pendingLightBakes: number`, `lastFrameMs: number`.
  - Note: Keep `resolveLightingUniforms3D`, `selectActiveLights3D`, `shouldShowLightXray3D`, `filterInBoundsViewerEyes3D`, `getViewerOccupancyCells3D`, `hasOutOfRangeOccupancyY3D`, `isTokenVisibleInLos3D`, `filterVisibleTokensForLos3D`, and `resolveSceneBackgroundHex3D` exported cleanly; update `drawing3dLights.test.ts` for the removal of `THREE.PointLight` slots (`assignActiveLightsToAtlas3D` replaces `assignActiveLightsToPool3D`!).

- [ ] **Step 1: Write failing demand-scheduler and lifecycle tests in `was-web/unit/drawing3dLifecycle.test.ts`**

Add a focused pure helper `RenderScheduler3D` (exported from `drawing3d.ts` or small helper inside it) and test it with fake `requestAnimationFrame` / `cancelAnimationFrame`:
- Schedules 0 rAF callbacks before first `requestRender()`.
- Coalesces multiple `requestRender()` calls in the same tick into 1 rAF callback.
- Stops scheduling after the frame executes when `hasPendingWork()` returns `false` (`state === 'idle'`, `renderedFrames === 1`).
- Keeps scheduling across consecutive frames while `hasPendingWork()` returns `true` (e.g., 3 frames of time-sliced light bakes or error-flash fade), then transitions to `'idle'` on the first clean frame.
- `dispose()` cancels any queued rAF and ignores subsequent `requestRender()` calls.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd was-web && npx vitest run --config ./unit/vitest.config.ts unit/drawing3dLifecycle.test.ts`
Expected: FAIL (`RenderScheduler3D` not exported).

- [ ] **Step 3: Refactor `was-web/src/models/three3d/drawing3d.ts`**

Execute each spec section cleanly:
1. **Material & baker lifecycle (created once per `gridType`, never disposed on pan):**
   - Replace `createSandboxUniforms` / `createSandboxMaterialBundle` / `OctahedralBaker3D` / `_lightPool: LightSlotState3D[]` / `_tokenMaterialCache` with `createProductionUniforms`, `createProductionMaterialBundle(gridType, uniforms)`, `_viewerAtlasBaker = new TileSelectiveAtlasBaker3D(4, 2, OCT_TILE_SIZE)`, `_lightAtlasBaker = new TileSelectiveAtlasBaker3D(4, 4, shadowMapSize)`, and `_lightAtlasSlots = createLightAtlasSlots(MAX_LIGHTS)`.
   - Zero `THREE.PointLight`s; lift active light cap to `MAX_LIGHTS` (`16`) on both WebGPU and WebGL2.
   - Pre-create `_selectionRingMesh` (count 0, `visible = false`), `_lightFixtureMesh`, `_lightXrayMesh`, and `_previewMaterial` so `warmupAndRenderFirstFrame()` compiles every pipeline up front.
2. **Zero-teardown sliding windows:**
   - On occupancy recenter or vertical Y-expansion: try `this._occupancyGrid.resetInPlace(bounds.min, bounds.max, occPlacements)`; if `false` (dimensions grew), create new `OccupancyGrid3D`, assign `this._uniforms.occTexNode.value = nextGrid.getTexture()`, dispose old grid. Update `uGridMin`/`uGridSize`, mark all active viewer tiles dirty (baked immediately) and `markAllActiveLightsDirty3D(this._lightAtlasSlots)` (time-sliced). **Never** call `_disposeSceneBindings()` on pan!
   - On default-floor recenter: update ONLY `_defaultFloorMesh` and `_defaultFloorSkirtMesh` — do NOT mark any lights or LoS tiles dirty!
3. **Incremental occupancy diff + spatial light invalidation:**
   - In `_diffUpdateOccupancyFaces`, accumulate a `DirtyBox3D` across every face whose occupancy actually changed. When non-empty: mark all active viewer tiles dirty, and call `markLightsDirtyInBox3D(this._lightAtlasSlots, dirtyBox, 1.0)` so only overlapping lights re-bake!
4. **Per-viewer dirty tracking + time-sliced light baking:**
   - Track `_viewerBakedEyes: { x: number; y: number; z: number; valid: boolean }[]` (length 8). Only mark viewer tile `i` dirty when `i`'s eye changed (`> 1e-5`), newly activated, or occupancy changed; bake only dirty viewer tiles via `_viewerAtlasBaker.bakeTiles(...)`.
   - Each rendered frame, dequeue up to `getLightBakeBudget(shadowMapSize)` dirty light tiles via `dequeueLightBakeBatch3D` and bake them via `_lightAtlasBaker.bakeTiles(...)`.
   - On `applyDisplaySettings` changing `shadowMapSize`: call `const nextTex = this._lightAtlasBaker.resize(settings.shadowMapSize)`, set `uniforms.lightAtlasTexNode.value = nextTex`, `uniforms.uLightAtlasTileSize.value = settings.shadowMapSize`, call `markAllActiveLightsDirty3D(...)`, and `_requestRender()`.
5. **Sparse geometry builder:**
   - Replace dense `new OccupancyGrid3D(...)` + `buildNonOverlappingGeometry(...)` in `_rebuildExplicitGeometryIfNeeded` with `buildNonOverlappingGeometrySparse(snapshot.gridType, solidPlacements)`.
   - Remove `castShadow`/`receiveShadow` flags where unneeded (no hardware shadow maps).
6. **Instanced tokens decoupled from selection:**
   - Maintain `Map<TokenModelKind, THREE.InstancedMesh>` using `tpl.mergedBodyGeometry` + `materials.tokenMaterial` (`instanceColor`).
   - Remove `isSelected` from `tokenMeshSig`! Always run `_updateSelectionRings(...)` cheaply from `selectedTokenIds` without touching token `InstancedMesh`es!
7. **Warmup + Demand-Driven 0-FPS loop:**
   - Implement `RenderScheduler3D` and wire `cameraController.setOnChange(() => this._requestRender())`, `ResizeObserver`, `document` `visibilitychange`, and `renderer.domElement` `webglcontextrestored` (cleaned up in `dispose()`).
   - Remove `_startLoop()` from `init()`; instead, expose `async warmupAndRenderFirstFrame()` which runs `rendererCore.compileAsync(scene, camera)` (plus compiling `_viewerAtlasBaker` and `_lightAtlasBaker` bake scenes), bakes all initial dirty viewer tiles and all initial active light tiles, renders frame 1, and arms demand-driven rendering. (Also guard `syncScene()` so if called without `warmupAndRenderFirstFrame()` — e.g. unit tests — it still renders on demand.)
   - Populate `DebugInfo3D` with `renderState`, `renderedFrames`, `pendingLightBakes`, `lastFrameMs`, and lazily fetch `rendererCore.getDiagnostics(true)`.

- [ ] **Step 4: Update `was-web/unit/drawing3dLights.test.ts` and run all unit tests**

Update `drawing3dLights.test.ts` to test `resolveLightingUniforms3D`, `selectActiveLights3D`, `shouldShowLightXray3D`, and `filterInBoundsViewerEyes3D` (removing tests for the deleted `THREE.PointLight` pool helper `assignActiveLightsToPool3D`, which is now covered thoroughly by `lightAtlas3d.test.ts`).

Run: `cd was-web && npx vitest run --config ./unit/vitest.config.ts`
Expected: PASS (entire client unit test suite green).

- [ ] **Step 5: Commit**

```bash
git add was-web/src/models/three3d/drawing3d.ts was-web/unit/drawing3dLights.test.ts was-web/unit/drawing3dLifecycle.test.ts
git commit -m "perf(3d): switch Drawing3D to lean shaders, octahedral light atlas, instanced tokens, and 0-FPS idle loop (#479, #480)"
```

---

### Task 8: `Map3D.tsx` Loading Gate, Debug Overlay Telemetry & Full Visual/Build Verification

**Files:**
- Modify: `was-web/src/Map3D.tsx`
- Modify: `was-web/src/components/map3d/Map3DDebugOverlay.tsx`

**Interfaces:**
- Consumes: `watchChanges3DAndConsolidate` (`onSnapshotStart`/`onSnapshotComplete`), `Map3DStateMachine.beginBatch()`/`endBatch()`, `Drawing3D.warmupAndRenderFirstFrame()`, extended `DebugInfo3D`

- [ ] **Step 1: Wire initial snapshot batching & `<Throbber />` loading gate in `was-web/src/Map3D.tsx`**

- Pass `onSnapshotStart: () => localSm.beginBatch()` and `onSnapshotComplete: () => { localSm.endBatch(); ... }` to `watchChanges3DAndConsolidate`.
- Keep `isInitializing` true until `Drawing3D.init()`, the first `onSnapshotComplete` (`hasLoadedBase = true`), AND `await localDrawing.warmupAndRenderFirstFrame()` have all resolved (guarded by `cancelled` and a `warmupStarted` ref so reconnects don't re-show `<Throbber />`!).
- Ensure any `warmupAndRenderFirstFrame()` rejection is logged via `logError` and still clears `isInitializing` cleanly so the UI never deadlocks.

- [ ] **Step 2: Display new telemetry in `was-web/src/components/map3d/Map3DDebugOverlay.tsx`**

Add one concise status line to `Map3DDebugOverlay`:
`Loop: ${info.renderState} | Frames: ${info.renderedFrames} | Last: ${fmtNum(info.lastFrameMs)}ms | Pending bakes: ${info.pendingLightBakes}`

- [ ] **Step 3: Run full build, lint, unit tests, and smoke tests**

Run:
```bash
cd was-web && npm run lint && npm run test:unit -- --run && npm run test:shared && npm run build && npm run test:smoke
```
Expected: All checks exit 0 with zero TypeScript, ESLint, test, or smoke errors.

- [ ] **Step 4: Visual & GPU verification against the 5 replicated sandbox maps (`3d-visual-verify` skill)**

Read `/workspaces/wallandshadow/.agents/skills/3d-visual-verify/SKILL.md` and follow its verification procedure against the dev server (using the 5 replicated `Sandbox: *` maps in adventure `01a2be70-fd71-7082-a401-98b71dad484e`, plus `npm run test:3d-gpu` if available):
- Verify clean load behind `<Throbber />` on Square Keep, Hex-Prism Citadel, LoS Occlusion Gauntlet, Stress Square (16 lights), and Stress Hex Fortress (12 lights).
- Inspect screenshots for:
  - Smooth soft shadows, calibrated brightness, and GGX highlights on walls, floors, and instanced tokens (tune `LIGHT_SOFT_RADIUS` / attenuation scale in `materials3dProd.ts` if needed before final commit!).
  - Strict `rgb(0, 0, 0)` out-of-LoS umbra with zero light/specular/fixture bleed on Occlusion Gauntlet sealed vault and behind walls.
  - Zero back-wall light leaks behind wall-mounted lights.
  - Debug overlay confirms `Loop: idle` with `Frames` staying flat (0 FPS) when untouched, immediately waking on pan/select/light edit and returning to `idle` once settled.
  - Verify both WebGPU and WebGL2 fallback (and `shadowMapSize: 256` toggle with zero errors/recompiles).

- [ ] **Step 5: Commit**

```bash
git add was-web/src/Map3D.tsx was-web/src/components/map3d/Map3DDebugOverlay.tsx docs/superpowers/specs/2027-01-01-3d-maps-performance-and-idle-design.md docs/superpowers/plans/2027-01-01-3d-maps-performance-and-idle.md
git commit -m "feat(3d): gate initial 3D map load behind warmup and expose idle/bake telemetry (#479, #480)"
```
