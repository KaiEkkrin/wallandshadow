# 3D Maps — Phase 3: Placed Light Sources & Hybrid Lighting Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add face/side-anchored placed light sources (`#451`), a 7th neutral-grey palette colour for white lights and `Y=0` floor restoration, and the auto-activated Hybrid 3D lighting pipeline (`#452`) across shared data/sync, server validation, `Drawing3D`, and the 3D map builder UI.

**Architecture:** Placed lights (`ILight3D` keyed by `(GridFace3D, side: 1 | -1)`) flow through additive `Change3D` variants (`lightAdd` / `lightRemove`) in `@wallandshadow/shared` with atomic end-of-batch host-face solidity enforcement. When a map has `>= 1` light, `Drawing3D` auto-switches from bright diorama (`uLosMethod = 0`) to Hybrid lighting (`uLosMethod = 2`), combining Cached Octahedral PCSS observer LoS with a statically cached `THREE.PointLight` shadow pool, clickable emissive light spheres, and an owner-only `THREE.GreaterDepth` X-ray reveal pass in light edit mode.

**Tech Stack:** TypeScript strict mode, Three.js r188 `WebGPURenderer` + TSL (`three/webgpu`, `three/tsl`), React + React-Bootstrap, `chroma-js`, Hono + PostgreSQL + Drizzle ORM, Vitest, Playwright.

**Spec:** [docs/superpowers/specs/2026-12-31-3d-maps-placed-lights-design.md](../specs/2026-12-31-3d-maps-placed-lights-design.md)

## Global Constraints

- All 3D rendering lives under `was-web/src/models/three3d/` and UI under `was-web/src/components/map3d/` with zero imports from the 2D Three.js stack (`src/models/three/`).
- No legacy GLSL `ShaderMaterial` or `onBeforeCompile`; all new shaders use TSL (`three/tsl`) and must compile cleanly on both WebGPU and WebGL2 fallback in Chromium.
- Every Three.js `BufferGeometry`, `Material`, `Texture`, `RenderTarget`, and `InstancedMesh` has single-owner `.dispose()` cleanup.
- All map mutations flow through `Map3DStateMachine` → `live.sendMapChange(...)` → server `validateChanges3D` + `SimpleChangeTracker3D`; never bypass the state machine.
- Hard semantic LoS invariant: out-of-LoS pixels and light fixture spheres stay strictly `rgb(0, 0, 0)` / hidden in strict LoS (`losMode === 'los'`); lights never alter CPU move-legality checks.
- Edit-mode X-ray light reveal activates strictly when `editMode === 'light'` and `seeEverything === true` (never for LoS-restricted players).
- Avoid `any` and unsafe `as` casts; use discriminated unions with `never` exhaustiveness checks.
- All errors must be logged (no silent catch-and-ignore).

## Review Focus

1. **Repainting a host wall/floor with an attached light:** Submitting `[faceRemove(pos), faceAdd(pos, newColour)]` must keep the attached light intact instead of failing host-face validation or dropping the light. *(Pinned in Task 1 & Task 6)*
2. **Orphaned light rejection on host-face deletion or `Y=0` hole punch:** Removing a wall/floor or adding an `absent` hole at `Y=0` without removing its attached light(s) in the same batch must roll back atomically in `trackChanges3D` and be rejected by the server. *(Pinned in Task 1 & Task 2)*
3. **Host-wall back-leak near-plane clearance:** Light world emission offset (`0.22` from face center, `0.18` clear of `0.04` half-slab) must strictly exceed `PointLight.shadow.camera.near` (`0.14`) so the host face blocks 100% of back-wall light bleed. *(Pinned in Task 4 & Task 7)*
4. **Out-of-LoS zero leakage & owner `'dim'` brightness ordering:** Strict `'los'` mode must render `#000000` outside LoS with `showLightXray === false` and hidden spheres; owner `'dim'` mode must dim outside-LoS *below* in-LoS cool penumbra (`penumbra * uLosDimFloor` ≈ 27% sRGB vs ~51% sRGB) with zero brightness inversion. *(Pinned in Task 5, Task 6 & Task 7)*
5. **>16 placed lights & WebGL2 shadow-caster cap:** Maps with >16 lights or strict WebGL2 drivers must deterministically prioritize the closest lights to `cameraController.target` within the device cap with zero shader compile errors. *(Pinned in Task 5 & Task 7)*

---

## File Map

| Area | Files | Responsibility |
| --- | --- | --- |
| Shared 3D data & sync | `was-web/packages/shared/src/data/feature3d.ts`, `change3d.ts`, `changeTracking3d.ts`, `changeTracking3d.test.ts` | `ILight3D`, `LightAnchor3D`, `Light3DAdd`/`Light3DRemove`, validation, transactional host-face solidity & consolidation |
| Server integration | `was-web/server/src/__tests__/maps3d.test.ts` (verify `server/src/services/extensions.ts`) | Real PostgreSQL persistence, consolidation, cloning, cascade removal, orphan rejection, permissions |
| Shared palette | `was-web/src/models/featureColour.ts`, `was-web/unit/featureColour.test.ts`, `was-web/unit/models/scribbleStyles.test.ts` | 7th neutral grey swatch (`L*=60`, `#919191`) + uniform-luminance `L*=74` light emission palette |
| 3D geometry & picking | `was-web/src/models/three3d/grid3d.ts`, `picking3d.ts`, `was-web/unit/picking3d.test.ts` | Canonical face normals, `0.22` emission offset, stipple-aware surface raycast + Shift flip, sphere raycast with X-ray fallback |
| Hybrid renderer & display settings | `was-web/src/models/three3d/displaySettings3d.ts`, `materials3d.ts`, `drawing3d.ts`, `was-web/unit/displaySettings3d.test.ts`, `was-web/unit/drawing3dLights.test.ts` | `shadowMapSize: 512 \| 256`, Mode 3 `uLosDimFloor` fix, `GreaterDepth` X-ray material, auto-activated Hybrid `PointLight` pool + static shadow cache |
| State machine & UI controller | `was-web/src/models/three3d/map3dStateMachine.ts`, `map3dUi.ts`, `was-web/unit/map3dStateMachine.test.ts` | Light CRUD, host-erase cascade, `Y=0` grey default-floor restore, Light tool + Shift preview + modal/context-menu state |
| React UI & GPU verification | `was-web/src/components/map3d/LightEditor3D.tsx`, `Map3DControls.tsx`, `Map3DContextMenu.tsx`, `Map3DSettingsModal.tsx`, `was-web/src/Map3D.tsx`, `was-web/smoke-3d/gpu3d.test.ts` | Light edit modal, toolbar button, context menu item, shadow map size setting, page wiring, WebGPU + WebGL2 GPU verification |

---

### Task 1: Shared 3D Light Data Model, Validation & Transactional Change Tracking

**Files:**
- Modify: `was-web/packages/shared/src/data/feature3d.ts`
- Modify: `was-web/packages/shared/src/data/change3d.ts`
- Modify: `was-web/packages/shared/src/data/changeTracking3d.ts`
- Test: `was-web/packages/shared/src/data/changeTracking3d.test.ts`

**Interfaces:**
- Consumes: existing `GridFace3D`, `face3DString`, `faces3DEqual`, `isValidFaceChannel3D`, `isFaceSolid3D`, `FeatureDictionary3D`, `IChangeTracker3D`, `SimpleChangeTracker3D`, `trackChanges3D`.
- Produces (exported from `@wallandshadow/shared`):
  - `LightSide3D = 1 | -1`
  - `LightAnchor3D = { face: GridFace3D; side: LightSide3D }`
  - `ILight3D = { position: LightAnchor3D; colour: number; radius: number }`
  - `DEFAULT_LIGHT_RADIUS_3D = 8`, `MIN_LIGHT_RADIUS_3D = 1`, `MAX_LIGHT_RADIUS_3D = 32`
  - `isValidLightSide3D(v: unknown): v is LightSide3D`
  - `lightAnchor3DString(anchor: LightAnchor3D): string`
  - `lightAnchors3DEqual(a: LightAnchor3D, b: LightAnchor3D | undefined): boolean`
  - `Light3DAdd = { kind: 'lightAdd'; feature: ILight3D }`
  - `Light3DRemove = { kind: 'lightRemove'; position: LightAnchor3D }`
  - `createLight3DAdd(feature: ILight3D): Light3DAdd`
  - `createLight3DRemove(position: LightAnchor3D): Light3DRemove`
  - On `IChangeTracker3D` / `SimpleChangeTracker3D`: `getLight(position: LightAnchor3D): ILight3D | undefined`, `getLightsOnFace(face: GridFace3D): ILight3D[]`, `lightAdd(feature: ILight3D): boolean`, `lightRemove(position: LightAnchor3D): ILight3D | undefined`, getter `lights: IFeatureDictionary3D<LightAnchor3D, ILight3D>`

- [ ] **Step 1: Write failing tests in `was-web/packages/shared/src/data/changeTracking3d.test.ts`**

Add a `describe('3D placed lights', ...)` suite asserting:
1. `validateChange3D` accepts valid `lightAdd`/`lightRemove` on `square3d` and `hex3d` (including `f2` on `hex3d`) and rejects invalid `side` (`0`, `2`), invalid `radius` (`0`, `33`, `NaN`, `Infinity`), negative `colour`, and invalid face channel (`f2` on `square3d`).
2. `trackChanges3D` allows attaching lights on both `+1` and `-1` sides of the same solid wall/floor, and allows attaching a light to the implicit `Y=0` `defaultFloor` when `options.defaultFloor === true` (and rejects when `defaultFloor === false` or the `Y=0` cell is `absent`).
3. Adding a wall and attaching a light to it in the same batch succeeds in either array order (`[lightAdd, faceAdd]` or `[faceAdd, lightAdd]`).
4. **Review Focus #1:** Repainting a wall or floor (`[faceRemove(pos), faceAdd(pos, newColour)]`) with an attached light succeeds and preserves the light unchanged.
5. **Review Focus #2:** Removing a host wall/floor (or adding a `Y=0` `absent` hole) *without* removing its attached light fails and rolls back the face removal atomically; removing the light and host face in the same batch (`[faceRemove(pos), lightRemove(anchor)]` in either order) succeeds.
6. Non-owner on non-FFA map cannot add or remove lights; `objectCount` and `IUserPolicy.objects` count lights (`netObjectCount3D` gives `+1` / `-1`).
7. `getConsolidated()` emits faces before lights, and replaying consolidated changes into a fresh `SimpleChangeTracker3D` reproduces identical faces and lights.

- [ ] **Step 2: Run shared tests to verify they fail**

Run: `cd was-web && npm run test:shared`
Expected: FAIL (missing light types/factories/tracker methods).

- [ ] **Step 3: Implement light types in `was-web/packages/shared/src/data/feature3d.ts`**

Add `LightSide3D`, `LightAnchor3D`, `ILight3D`, `DEFAULT_LIGHT_RADIUS_3D = 8`, `MIN_LIGHT_RADIUS_3D = 1`, `MAX_LIGHT_RADIUS_3D = 32`, `isValidLightSide3D`, `lightAnchor3DString` (`${face3DString(anchor.face)}:${anchor.side > 0 ? '+' : '-'}`), and `lightAnchors3DEqual`.

- [ ] **Step 4: Add `Light3DAdd` / `Light3DRemove` and validation in `was-web/packages/shared/src/data/change3d.ts`**

Extend `Change3D` union with `Light3DAdd | Light3DRemove`, add `createLight3DAdd` and `createLight3DRemove`, and validate both variants in `validateChange3D` (valid `GridFace3D` for `ty`, `isValidLightSide3D`, `isNonNegativeColour`, finite `radius` in `[MIN_LIGHT_RADIUS_3D, MAX_LIGHT_RADIUS_3D]`).

- [ ] **Step 5: Extend `SimpleChangeTracker3D`, `netObjectCount3D`, and `trackChanges3D` in `was-web/packages/shared/src/data/changeTracking3d.ts`**

- Add `_lights: FeatureDictionary3D<LightAnchor3D, ILight3D>` keyed by `lightAnchor3DString`, included in `_objectCount`, `clear()`, and `getConsolidated()` (emitted after faces, tokens, and notes).
- Implement `getLight`, `getLightsOnFace` (checks both `+1` and `-1` keys in O(1)), `lightAdd` (requires valid channel, valid side, bounded radius, and `this.isFaceSolid(feature.position.face)`), and `lightRemove`.
- In `trackChanges3D`:
  - Partition Phase 2 so `lightAdd` runs *after* solid `faceAdd` (Phase 2c) so `[lightAdd, faceAdd]` works in any order.
  - Keep `continueApplications` revert functions until after an end-of-batch host-solidity check: for every face touched by `faceRemove` or `faceAdd(absent)` in the batch, verify `tracker.getLightsOnFace(face).length === 0 || tracker.isFaceSolid(face)`. If violated, revert Phase 2 applications, revert Phase 1 applications, call `tracker.changesAborted()`, and return `false`.
- Require `canDoAnything(map, user)` for `lightAdd` and `lightRemove`.

- [ ] **Step 6: Run shared tests and typecheck**

Run: `cd was-web && npm run test:shared && npm run typecheck`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add was-web/packages/shared/src/data/feature3d.ts was-web/packages/shared/src/data/change3d.ts was-web/packages/shared/src/data/changeTracking3d.ts was-web/packages/shared/src/data/changeTracking3d.test.ts
git commit -m "feat(shared): add 3D placed light data model, validation, and host-face integrity"
```

---

### Task 2: Server Integration Tests & Consolidation/Cloning Coverage for 3D Placed Lights

**Files:**
- Inspect/Modify (if needed): `was-web/server/src/services/extensions.ts`
- Test: `was-web/server/src/__tests__/maps3d.test.ts`

**Interfaces:**
- Consumes: Task 1's `createLight3DAdd`, `createLight3DRemove`, `ILight3D`, `DEFAULT_LIGHT_RADIUS_3D`, `validateChanges3D`, `SimpleChangeTracker3D`.
- Produces: verified server persistence, consolidation, cloning, and validation for 3D lights.

- [ ] **Step 1: Write failing/new server integration tests in `was-web/server/src/__tests__/maps3d.test.ts`**

Add a `describe('3D placed lights', ...)` block running against real PostgreSQL covering both `MapType.Square3D` and `MapType.Hex3D`:
1. Persisting `lightAdd` on explicit wall, explicit floor, and `Y=0` `defaultFloor` succeeds, consolidates cleanly (re-reading changes produces faces before lights), and clones identically into a cloned map.
2. **Review Focus #2:** Posting a `faceRemove` (or `Y=0` `absent` hole) for a face with an attached light *without* `lightRemove` is rejected (4xx/failed apply) and leaves both face and light intact; posting `[lightRemove, faceRemove]` in one batch succeeds.
3. Invalid light payloads (`side: 0`, `radius: 100`, `radius: 0`) are rejected with `400`.
4. Non-owner player on a non-FFA map cannot submit `lightAdd` or `lightRemove`.

- [ ] **Step 2: Run server integration tests**

Run: `cd was-web && npm run test:server`
Expected: Either PASS immediately (confirming `extensions.ts` handles new `Change3D` variants cleanly via shared tracker) or pinpoint any gap in `extensions.ts` to fix.

- [ ] **Step 3: Fix any server-side gaps found in `was-web/server/src/services/extensions.ts` (if Step 2 failed)**

Verify `insertMapChangesInTx`, consolidation, and clone paths preserve `lightAdd`/`lightRemove` and enforce `trackChanges3D` return value.

- [ ] **Step 4: Run server test, lint, and build**

Run: `cd was-web && npm run test:server && (cd server && npm run lint && npm run build)`
Expected: All server tests PASS, lint clean, build succeeds.

- [ ] **Step 5: Commit**

```bash
git add was-web/server/src/__tests__/maps3d.test.ts was-web/server/src/services/extensions.ts
git commit -m "test(server): verify 3D placed light persistence, consolidation, cloning, and orphan rejection"
```

---

### Task 3: 7th Neutral Grey Palette Swatch & Perceptually Matched Light Colour Table

**Files:**
- Modify: `was-web/src/models/featureColour.ts`
- Modify: `was-web/unit/models/scribbleStyles.test.ts:124-135`
- Create: `was-web/unit/featureColour.test.ts`

**Interfaces:**
- Consumes: `chroma-js`, `three`.
- Produces (exported from `was-web/src/models/featureColour.ts`):
  - `NEUTRAL_GREY_COLOUR_INDEX = 6`
  - `standardColours` (length `7`; index `6` has `light` = `chroma.lch(60, 0, 0)` → `#919191`, `dark` = `chroma.lch(12, 0, 0)` → `#1f1f1f`)
  - `hexColours` (length `7`; `hexColours[6] === '#919191'`)
  - `lightHexColours: readonly string[]` (length `7`; uniform CIE `L* = 74`, linear luminance `≈ 0.467`, gamut-clamped chroma up to `65` for `0..5` and chroma `0` for `6`)
  - `getLightEmissionColor(colourIndex: number, out: THREE.Color): THREE.Color` (safe modulo indexing into `lightHexColours`)
  - `getLightFixtureColor(colourIndex: number, out: THREE.Color): THREE.Color` (uniformly scales linear `getLightEmissionColor` so index `6` renders bright white `#ffffff` while preserving relative hue/brightness parity across all 7 colours)

- [ ] **Step 1: Write failing tests in `was-web/unit/featureColour.test.ts`**

Assert:
1. `standardColours.length === 7` and `hexColours.length === 7`.
2. `NEUTRAL_GREY_COLOUR_INDEX === 6` and `hexColours[6] === '#919191'`.
3. Every swatch `0..6` in `hexColours` has CIE `L*` within `60 ± 2` (`chroma(hex).lch()[0]`).
4. `lightHexColours.length === 7`, index `6` is achromatic (`chroma(lightHexColours[6]).lch()[1] < 0.5`), and all 7 entries have matching linear relative luminance within `±0.01` of `0.467`.
5. `getLightFixtureColor(6, c)` produces neutral bright white (`r ≈ g ≈ b >= 0.95`).

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd was-web && npx vitest --config ./unit/vitest.config.ts run unit/featureColour.test.ts unit/models/scribbleStyles.test.ts`
Expected: `featureColour.test.ts` FAILS (missing exports / length 6).

- [ ] **Step 3: Implement 7th neutral grey swatch & light palette in `was-web/src/models/featureColour.ts` and update `was-web/unit/models/scribbleStyles.test.ts`**

- Update `FeatureColour` constructor to `(hue: number, chromaValue = 50)` so index `6` instantiates `new FeatureColour(0, 0)`.
- Compute `lightHexColours` with binary-search chroma gamut clamping (16 iterations, matching `scribbleStyles.ts:outlineAt`) at `L* = 74, maxC = 65` for indices `0..5` and `chroma.lch(74, 0, 0)` for index `6`.
- In `getLightFixtureColor`, set `out` from `lightHexColours[safeIdx]` and scale linear components uniformly by `1 / Math.max(whiteLinear)` (clamped to `[0, 1]` per channel) so white is pure `(1, 1, 1)` and coloured bulbs match cleanly.
- In `was-web/unit/models/scribbleStyles.test.ts`, filter `standardColours` to chromatic swatches (`lchOf(c.light)[1] >= 1`) when computing `paletteHues`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd was-web && npx vitest --config ./unit/vitest.config.ts run unit/featureColour.test.ts unit/models/scribbleStyles.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add was-web/src/models/featureColour.ts was-web/unit/featureColour.test.ts was-web/unit/models/scribbleStyles.test.ts
git commit -m "feat(3d): add 7th neutral grey palette swatch and uniform-luminance light colours"
```

---

### Task 4: 3D Light Geometry Helpers, Stipple-Aware Surface Raycasting & Existing Light Picking

**Files:**
- Modify: `was-web/src/models/three3d/grid3d.ts`
- Modify: `was-web/src/models/three3d/picking3d.ts`
- Test: `was-web/unit/picking3d.test.ts`

**Interfaces:**
- Consumes: Task 1's `LightAnchor3D`, `LightSide3D`, `ILight3D`, `isFaceSolid3D`; existing `grid3d.ts` transforms and `picking3d.ts` `isPointStippledOut`.
- Produces:
  - In `was-web/src/models/three3d/grid3d.ts`:
    - `LIGHT_FACE_OFFSET = 0.22` (units from face center; `0.18` clear of `HALF_THICKNESS = 0.04`)
    - `LIGHT_SPHERE_RADIUS = 0.11`
    - `LIGHT_SHADOW_NEAR = 0.14` (strictly `< LIGHT_FACE_OFFSET - WALL_THICKNESS / 2 = 0.18`)
    - `getFace3DNormal(gridType: GridType3D, face: GridFace3D): WorldPoint3D`
    - `getLight3DWorldPosition(gridType: GridType3D, anchor: LightAnchor3D): WorldPoint3D`
  - In `was-web/src/models/three3d/picking3d.ts`:
    - `LIGHT_PICK_RADIUS = 0.20`
    - `PickLightPlacementParams` & `pickLightPlacementAnchor(params: PickLightPlacementParams): { anchor: LightAnchor3D; hitPoint: WorldPoint3D } | null`
    - `PickLightAtScreenPointParams` & `pickLightAtScreenPoint(params: PickLightAtScreenPointParams): ILight3D | undefined`

- [ ] **Step 1: Write failing tests in `was-web/unit/picking3d.test.ts`**

Add a `describe('3D light geometry and picking', ...)` suite asserting:
1. **Review Focus #3:** `LIGHT_FACE_OFFSET - WALL_THICKNESS / 2` is strictly greater than `LIGHT_SHADOW_NEAR` (`0.18 > 0.14`), and `getLight3DWorldPosition` offsets `+0.22` / `-0.22` along the canonical normal on `square3d` (`f0`, `f1`, `floor`) and `hex3d` (`f0`, `f1`, `f2`, `floor`).
2. `pickLightPlacementAnchor` hits a vertical wall on `square3d` and `hex3d`, picking the camera-facing side (`+1` or `-1`), and flips `side` when `flipSide: true`.
3. `pickLightPlacementAnchor` hits the infinite `Y=0` `defaultFloor` on `+1` (top) when `options.defaultFloor === true`, skips `absent` holes at `Y=0` (passing through to lower `Y=-1` floors/walls), and returns `null` when hitting void.
4. `pickLightPlacementAnchor` skips solid walls and upper ceiling floors where `isPointStippledOut(...) === true` (in both `corridor` and `y-slice` modes), hitting the visible interior wall/floor behind them instead; when `activeY` steps up so the ceiling is no longer stippled, `flipSide: true` returns `{ face: ceilingFace, side: -1 }`.
5. `pickLightAtScreenPoint` selects a clicked light sphere, prefers an unoccluded light over an occluded light behind it, treats a light behind a stippled-out foreground wall as unoccluded, and falls back to an occluded light behind a solid wall only when `allowOccluded: true`.

- [ ] **Step 2: Run picking tests to verify they fail**

Run: `cd was-web && npx vitest --config ./unit/vitest.config.ts run unit/picking3d.test.ts`
Expected: FAIL (missing exported helpers).

- [ ] **Step 3: Implement `getFace3DNormal` & `getLight3DWorldPosition` in `was-web/src/models/three3d/grid3d.ts`**

- Canonical normals:
  - `floor` (both grids): `(0, 1, 0)`
  - `square3d`: `f0 → (1, 0, 0)`, `f1 → (0, 0, 1)`
  - `hex3d`: `f0/f1/f2 → HEX_CANONICAL_NORMALS[0/1/2]` as `(nx, 0, nz)`
- `getLight3DWorldPosition`: face center (`floorFaceCenter` for `'floor'`, `verticalFaceTransform(...).center` for walls) + `anchor.side * LIGHT_FACE_OFFSET * normal`.

- [ ] **Step 4: Implement `pickLightPlacementAnchor` & `pickLightAtScreenPoint` in `was-web/src/models/three3d/picking3d.ts`**

- For `pickLightPlacementAnchor`: collect all valid solid face ray intersections in front of the camera (`t > 0`):
  - Every explicit `solid` face in `params.faces`: intersect ray with its exact plane rectangle (for `f0`/`f1`/`f2` vertical walls using `verticalFaceTransform` center/width/height `1.0`) or cell polygon (`square3d` unit square / `hex3d` hex prism using `worldToCellCoord` check) at `Y = face.y`.
  - Infinite `Y=0` `defaultFloor` when `params.options.defaultFloor === true`: intersect `Y = 0` plane, convert to `GridCoord3D`, and accept iff `isFaceSolid3D(params.faces, { ...cell, face: 'floor' }, params.options)` (automatically excluding `absent` holes and explicit solid `Y=0` overrides already tested).
  - Sort candidate hits by ascending ray parameter `t`; return the first hit where `!isPointStippledOut(hitPoint, cameraPos, targetPos, stippleMode, corridorWidth, isFloor)`.
  - Compute camera-facing `side`: `dot(ray.direction, normal) < 0 ? 1 : -1`; negate if `params.flipSide`.
- For `pickLightAtScreenPoint`: ray-sphere intersect each `light` in `params.lights` at `getLight3DWorldPosition(gridType, light.position)` with radius `LIGHT_PICK_RADIUS = 0.20`. Classify whether a hit at `tLight` is occluded by checking if any non-stippled solid face hit lies strictly in front (`tFace < tLight - 0.05`). Return closest unoccluded light, or if none and `params.allowOccluded === true`, return closest occluded light.

- [ ] **Step 5: Run picking tests to verify they pass**

Run: `cd was-web && npx vitest --config ./unit/vitest.config.ts run unit/picking3d.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add was-web/src/models/three3d/grid3d.ts was-web/src/models/three3d/picking3d.ts was-web/unit/picking3d.test.ts
git commit -m "feat(3d): add light world-offset math and stipple-aware surface/sphere picking"
```

---

### Task 5: Hybrid Lighting Pipeline, `shadowMapSize` Setting, Light Fixtures & `GreaterDepth` X-Ray Reveal

**Files:**
- Modify: `was-web/src/models/three3d/displaySettings3d.ts`
- Modify: `was-web/unit/displaySettings3d.test.ts`
- Modify: `was-web/src/models/three3d/materials3d.ts:1445-1585`
- Modify: `was-web/src/models/three3d/drawing3d.ts`
- Create: `was-web/unit/drawing3dLights.test.ts`

**Interfaces:**
- Consumes: Task 1's `ILight3D`, `LightAnchor3D`, `lightAnchor3DString`; Task 3's `getLightEmissionColor`, `getLightFixtureColor`; Task 4's `getLight3DWorldPosition`, `LIGHT_SPHERE_RADIUS`, `LIGHT_SHADOW_NEAR`.
- Produces:
  - In `displaySettings3d.ts`: `ShadowMapSize3D = 512 | 256`, `DisplaySettings3D.shadowMapSize`, `isShadowMapSize3D(v: unknown): v is ShadowMapSize3D` (default `512`).
  - In `materials3d.ts`: `createLightXrayMaterial(): MeshBasicNodeMaterial` (`THREE.GreaterDepth`, `depthWrite: false`, `transparent: true`, Fresnel rim tinted by `instanceColor`).
  - In `drawing3d.ts`:
    - `Drawing3DPreviewLight = { readonly anchor: LightAnchor3D; readonly colour: number; readonly valid: boolean }`
    - `Drawing3DPreviewState.lights?: readonly Drawing3DPreviewLight[]`
    - `Drawing3DSnapshot.lights?: readonly ILight3D[]` and `showLightXray?: boolean`
    - Exported pure helpers for testing: `resolveLightingUniforms3D(losMode: Drawing3DLosMode, lightCount: number): { lightingMode: number; losMethod: number; losDimFloor: number }` and `selectActiveLights3D(lights: readonly ILight3D[], gridType: GridType3D, target: WorldPoint3D, maxActive: number): ILight3D[]`.

- [ ] **Step 1: Write failing tests in `was-web/unit/displaySettings3d.test.ts` and `was-web/unit/drawing3dLights.test.ts`**

1. In `displaySettings3d.test.ts`: default `shadowMapSize` is `512`, saving `256` round-trips cleanly, invalid values (`1024`, `'big'`) fall back to `512`.
2. In `drawing3dLights.test.ts`:
   - **Review Focus #4:** `resolveLightingUniforms3D`:
     - `('all', 0)` → `{ lightingMode: 0, losMethod: 0, losDimFloor: 0 }`
     - `('all', 2)` → `{ lightingMode: 1, losMethod: 2, losDimFloor: 0 }`
     - `('los', 0)` → `{ lightingMode: 2, losMethod: 0, losDimFloor: 0 }`
     - `('los', 2)` → `{ lightingMode: 3, losMethod: 2, losDimFloor: 0 }`
     - `('dim', 0)` → `{ lightingMode: 2, losMethod: 0, losDimFloor: 0.25 }`
     - `('dim', 2)` → `{ lightingMode: 3, losMethod: 2, losDimFloor: 0.25 }`
   - **Review Focus #5:** `selectActiveLights3D` with 24 lights and `maxActive = 16` returns the exact 16 closest lights to `target` with deterministic tie-breaking by `lightAnchor3DString`, and handles `maxActive = 0` or `lights.length <= maxActive` cleanly.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd was-web && npx vitest --config ./unit/vitest.config.ts run unit/displaySettings3d.test.ts unit/drawing3dLights.test.ts`
Expected: FAIL (missing `shadowMapSize` and helper exports).

- [ ] **Step 3: Add `shadowMapSize` to `was-web/src/models/three3d/displaySettings3d.ts`**

Add `ShadowMapSize3D = 512 | 256`, default `512` in `DEFAULT_DISPLAY_SETTINGS_3D`, `isShadowMapSize3D`, and normalize in `normalizeDisplaySettings3D`.

- [ ] **Step 4: Update Mode 3 `uLosDimFloor` & fixture gating and add `createLightXrayMaterial` in `was-web/src/models/three3d/materials3d.ts`**

- In Mode 3 (`los-and-lights`, `materials3d.ts:1454-1500`):
  - Replace the `If(losVis.lessThan(0.001), ...)` early zero with `const effectiveVis = mix(uLosDimFloor, float(1.0), losVis);` so:
    - In Hybrid (`uLosMethod >= 0.5`): `finalColor.assign(penumbra.mul(effectiveVis));` — when `uLosDimFloor === 0` (strict `'los'`), out-of-LoS is exact `vec3(0.0)`; when `uLosDimFloor === 0.25` (owner `'dim'`), out-of-LoS is `0.25 * penumbra` (~27% sRGB, strictly darker than in-LoS penumbra ~51% sRGB), while `pbrMask = sharedLosVis` still masks placed `PointLight` pools strictly inside token LoS.
    - In Grid-DDA (`uLosMethod < 0.5`): `finalColor.assign(penumbra.mul(effectiveVis).add(stylized.mul(lightAccum).mul(losVis)));`.
- In `lightFixtureMaterial`: when `useDdaGate` is true, compute `vis` via `computeMultiViewerSoftLos`; only `Discard(vis.lessThan(0.001).and(uLosDimFloor.lessThan(0.001)))`, and dim by `mix(uLosDimFloor, float(1.0), vis)` so strict `'los'` hides out-of-LoS light spheres completely while owner `'dim'` preview keeps out-of-LoS spheres visibly dimmed.
- Export `createLightXrayMaterial()`: `MeshBasicNodeMaterial` with `depthTest: true`, `depthFunc: THREE.GreaterDepth`, `depthWrite: false`, `transparent: true`, computing a Fresnel rim from `abs(dot(normalize(normalWorld), normalize(cameraPosition.sub(positionWorld))))` driving `opacityNode` (~0.18 interior, ~0.72 rim) tinted by `instanceColor`.

- [ ] **Step 5: Wire Hybrid `PointLight` pool, static shadow caching, fixture spheres, X-ray pass & light preview into `was-web/src/models/three3d/drawing3d.ts`**

- Export `resolveLightingUniforms3D` and `selectActiveLights3D`.
- Extend `Drawing3DSnapshot` (`lights?: readonly ILight3D[]`, `showLightXray?: boolean`) and `Drawing3DPreviewState` (`lights?: readonly Drawing3DPreviewLight[]`).
- Track `_geometryVersion` (incremented whenever walls/floors/defaultFloor rebuild) and `_lastBakedGeometryVersion` per light slot.
- Allocate up to `MAX_LIGHTS` (`16`) `THREE.PointLight`s (with `castShadow` enabled up to the active device budget: `16` on WebGPU when `rendererCore3d` negotiated `>= 24` sampled textures, capped at `8` on WebGL2 / strict-16 drivers so WebGL2 compiles cleanly without texture-unit overflow).
- Configure each `PointLight`: `shadow.autoUpdate = false`, `shadow.camera.near = LIGHT_SHADOW_NEAR (0.14)`, `shadow.bias = -0.00012`, `shadow.normalBias = 0.005`, `decay = 1.4`, `distance = light.radius * 1.4`, `intensity = 22` (calibrated for `L* = 74` `0.467` luminance lights so white & coloured lights match `/dev/3d-sandbox` Hybrid brightness; verify visually in Task 7). Flag `pl.shadow.needsUpdate = true` only when a slot activates, changes position/distance/`shadowMapSize`, or `_geometryVersion !== slot.bakedGeoVersion`.
- Sync `_syncLights(snapshot)` on scene sync, in `setDisplaySettings` when `shadowMapSize` changes, and whenever camera target shifts enough to change the active top-N light subset (when `lights.length > activeCap`).
- Build instanced light spheres (`SphereGeometry(LIGHT_SPHERE_RADIUS, 16, 12)`, `castShadow = false`, `receiveShadow = false`) using `materials.lightFixtureMaterial`, plus `_lightXrayMesh` (`renderOrder = 100`, `visible = Boolean(snapshot.showLightXray && lights.length > 0)`) using `createLightXrayMaterial()`.
- Add hover preview sphere + `GreaterDepth` preview X-ray sphere in `_rebuildPreviews` for `Drawing3DPreviewState.lights` (showing invalid preview in `INVALID_PREVIEW_HEX`, valid preview in `getLightFixtureColor(colour)`).
- Dispose all new geometries, materials, and meshes cleanly in `dispose()`.

- [ ] **Step 6: Run tests to verify they pass**

Run: `cd was-web && npx vitest --config ./unit/vitest.config.ts run unit/displaySettings3d.test.ts unit/drawing3dLights.test.ts`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add was-web/src/models/three3d/displaySettings3d.ts was-web/src/models/three3d/materials3d.ts was-web/src/models/three3d/drawing3d.ts was-web/unit/displaySettings3d.test.ts was-web/unit/drawing3dLights.test.ts
git commit -m "feat(3d): wire Hybrid PointLight pool, static shadow cache, and GreaterDepth X-ray reveal"
```

---

### Task 6: State Machine Light Actions, `Y=0` Grey Floor Restoration, Host-Face Cascade & `Map3DUi` Light Tool

**Files:**
- Modify: `was-web/src/models/three3d/map3dStateMachine.ts`
- Modify: `was-web/src/models/three3d/map3dUi.ts`
- Test: `was-web/unit/map3dStateMachine.test.ts`

**Interfaces:**
- Consumes: Task 1's `ILight3D`, `LightAnchor3D`, `createLight3DAdd`, `createLight3DRemove`, `DEFAULT_LIGHT_RADIUS_3D`; Task 3's `NEUTRAL_GREY_COLOUR_INDEX`; Task 4's `pickLightPlacementAnchor`, `pickLightAtScreenPoint`; Task 5's `Drawing3DSnapshot.lights`, `showLightXray`, `Drawing3DPreviewLight`.
- Produces:
  - `EditMode3D` expanded with `'light'`.
  - On `Map3DStateMachine`:
    - `getLights(): readonly ILight3D[]`
    - `getLight(anchor: LightAnchor3D): ILight3D | undefined`
    - `setShowLightXray(show: boolean): void`
    - `placeLight(anchor: LightAnchor3D, colour: number, radius?: number): void`
    - `updateLight(anchor: LightAnchor3D, colour: number, radius: number): void`
    - `removeLight(anchor: LightAnchor3D): void`
  - On `Map3DUiState`: `showLightEditor: boolean`, `lightToEdit: ILight3D | undefined`, `contextMenuLight: ILight3D | undefined`.
  - On `Map3DUi`: `openLightEditor(light: ILight3D): void`, `closeLightEditor(): void`, `saveLightEdit(colour: number, radius: number): void`, `deleteLightEdit(): void`, `keyUp(e: KeyEventLike): void` (re-evaluates hover preview on `Shift` release).

- [ ] **Step 1: Write failing tests in `was-web/unit/map3dStateMachine.test.ts`**

Add a `describe('3D placed lights & neutral grey Y=0 floor restore', ...)` suite asserting:
1. `placeLight`, `updateLight`, and `removeLight` submit exact `Change3D` batches via `live.sendMapChange` and update `Drawing3DSnapshot.lights`.
2. **Review Focus #1:** Repainting a wall/floor that hosts a light keeps the light intact without emitting `lightRemove`.
3. Erasing a wall or floor (or punching a `Y=0` hole) with lights on one or both sides prepends `lightRemove` for every attached light in the same atomic batch, leaving zero orphaned lights.
4. Painting a `Y=0` floor hole (or coloured `Y=0` tile) with `NEUTRAL_GREY_COLOUR_INDEX (6)` on a `defaultFloor: true` map emits `faceRemove` to restore the default floor (while on `Y=1` or `defaultFloor: false` it emits a solid `colour: 6` tile).
5. **Review Focus #4:** `Drawing3DSnapshot.showLightXray` is `true` only when `seeEverything === true` AND `editMode === 'light'`, and is strictly `false` for non-owner players or when switching away from `'light'` mode (or into owner Group Vision mode).
6. `Map3DUi` in `'light'` mode:
   - Press `L` enters `'light'` mode; `Shift` keydown/keyup refreshes the hover preview with flipped `side`.
   - Clicking an empty face places a light (`DEFAULT_LIGHT_RADIUS_3D = 8`); clicking an existing light opens `showLightEditor` with `lightToEdit`; clicking with eraser (`selectedColour = -1`) deletes immediately.
   - Clicking an existing light in `'select'` mode (owner/FFA) opens `showLightEditor`; non-owner click does not.

- [ ] **Step 2: Run state machine tests to verify they fail**

Run: `cd was-web && npx vitest --config ./unit/vitest.config.ts run unit/map3dStateMachine.test.ts`
Expected: FAIL (missing methods and `'light'` mode).

- [ ] **Step 3: Extend `was-web/src/models/three3d/map3dStateMachine.ts`**

- Add `'light'` to `EditMode3D`.
- Handle `lightAdd`/`lightRemove` anywhere `Change3D` is switched over or synced into `Drawing3DSnapshot.lights`.
- Implement `placeLight`, `updateLight` (no-op if unchanged; otherwise atomic `[createLight3DRemove(anchor), createLight3DAdd({ position: anchor, colour, radius })]`), `removeLight`, `getLights`, `getLight`, and `setShowLightXray` (clamped by `this.seeEverything && this._visionMode !== 'groupVision'` when building `Drawing3DSnapshot`).
- In wall-erase and floor-erase batch builders (`paintWalls`, `paintFloors`): whenever a face is removed or turned `'absent'`, prepend `createLight3DRemove(l.position)` for every `l` in `scratch.getLightsOnFace(face)`.
- In `paintFloors`: when `isDefaultY0 && colour === NEUTRAL_GREY_COLOUR_INDEX`, emit `[createFace3DRemove(face)]` if `existing !== undefined` (no-op if already default).

- [ ] **Step 4: Extend `was-web/src/models/three3d/map3dUi.ts`**

- Update `allowsEraserColour` to include `'light'`.
- Add `showLightEditor`, `lightToEdit`, `contextMenuLight` to `Map3DUiState` and `isAny3DEditorOpen`.
- Add `'l'` / `'L'` shortcut in `keyDown` (when `seeEverything`) to switch to `'light'` mode; handle `Shift` in both `keyDown` and new `keyUp` to refresh the light hover preview immediately.
- Sync `this._sm.setShowLightXray(nextMode === 'light')` whenever `editMode` changes.
- Wire `mouseDown` / `mouseMove` / `contextMenu` for `'light'` and `'select'` modes using `pickLightAtScreenPoint` (passing `allowOccluded: editMode === 'light' && seeEverything`) and `pickLightPlacementAnchor` (passing `flipSide: e.shiftKey`).

- [ ] **Step 5: Run state machine tests to verify they pass**

Run: `cd was-web && npx vitest --config ./unit/vitest.config.ts run unit/map3dStateMachine.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add was-web/src/models/three3d/map3dStateMachine.ts was-web/src/models/three3d/map3dUi.ts was-web/unit/map3dStateMachine.test.ts
git commit -m "feat(3d): add light tool state machine, cascade host-face erase, and Y=0 grey restore"
```

---

### Task 7: React UI (`LightEditor3D`, Controls, Context Menu, Settings Modal, `Map3D.tsx`) & End-to-End GPU Verification

**Files:**
- Create: `was-web/src/components/map3d/LightEditor3D.tsx`
- Modify: `was-web/src/components/map3d/Map3DControls.tsx`
- Modify: `was-web/src/components/map3d/Map3DContextMenu.tsx`
- Modify: `was-web/src/components/map3d/Map3DSettingsModal.tsx`
- Modify: `was-web/src/Map3D.tsx`
- Modify: `was-web/smoke-3d/gpu3d.test.ts`

**Interfaces:**
- Consumes: Task 1's `ILight3D`, `MIN_LIGHT_RADIUS_3D`, `MAX_LIGHT_RADIUS_3D`, `DEFAULT_LIGHT_RADIUS_3D`; Task 5's `ShadowMapSize3D`, `isShadowMapSize3D`; Task 6's `Map3DUiState`, `Map3DUi` light editor callbacks and `keyUp`.
- Produces: Complete end-to-end 3D placed lights UI and automated WebGPU/WebGL2 GPU verification.

- [ ] **Step 1: Create `was-web/src/components/map3d/LightEditor3D.tsx`**

Match `NoteEditorModal.tsx` React-Bootstrap dark modal conventions:
- Props: `{ show: boolean; light: ILight3D | undefined; handleClose: () => void; handleDelete: () => void; handleSave: (colour: number, radius: number) => void }`.
- Controls:
  - Radius numeric input (`type="number"`, `min={MIN_LIGHT_RADIUS_3D}`, `max={MAX_LIGHT_RADIUS_3D}`, `step={1}`) paired with `<Form.Range>` slider and live readout `${radius} cells (${radius * 5} ft)`.
  - Colour picker: `<ColourSelection id="lightEditorColour" includeNegative={false} isVertical={false} selectedColour={colour} setSelectedColour={setColour} />`.
  - Footer buttons: `Delete` (`variant="danger"`), `Close` (`variant="secondary"`), `Save` (`variant="primary"`, disabled when radius is invalid/out-of-range).

- [ ] **Step 2: Update `Map3DControls.tsx`, `Map3DContextMenu.tsx`, `Map3DSettingsModal.tsx`, and `Map3D.tsx`**

- `Map3DControls.tsx`: add Light `ModeButton3D` (`value="light"`, `faLightbulb`, tooltip `Place and edit <u>l</u>ights (Shift to flip side)`) right after `floor`; update `includeNegative={editMode === 'wall' || editMode === 'floor' || editMode === 'light'}`.
- `Map3DContextMenu.tsx`: accept `light: ILight3D | undefined` and `editLight: (light: ILight3D) => void`; render `"Edit light"` (`faLightbulb`) item when `canDoAnything && light !== undefined`.
- `Map3DSettingsModal.tsx`: add `Shadow map size` `<Form.Select>` (`512` → `512px (Sharp)`, `256` → `256px (Fast)`) in the `3D Display` tab wired to `updateDisplaySettings`.
- `Map3D.tsx`: attach `keyup` listener calling `uiRef.current?.keyUp(e)` (so releasing `Shift` flips the hover preview back immediately), render `<LightEditor3D>`, and pass `light={uiState.contextMenuLight}` and `editLight` into `<Map3DContextMenu>`.

- [ ] **Step 3: Extend GPU verification in `was-web/smoke-3d/gpu3d.test.ts` (Review Focus #3, #4, #5)**

Verify in Chromium on both WebGPU and WebGL2:
- `los-and-lights` Hybrid rendering produces zero console/page/shader compile errors and maintains 100% CPU-vs-GPU semantic parity (zero out-of-LoS light leakage).
- `see-everything-lights` + `shadowMapSize: 256` & `512` renders cleanly on WebGPU and WebGL2.
- Additionally, if dev servers are available during execution, visually verify a live 3D map with placed white & coloured lights, Shift-flipped wall/ceiling placement, `GreaterDepth` X-ray reveal, and owner vs player LoS via `3d-visual-verify` screenshots.

- [ ] **Step 4: Run full verification suite**

Run from `was-web/`:
```bash
npm run typecheck && npm run lint && npm test && npm run test:shared && npm run test:server && npm run build && npm run test:smoke && npm run test:3d-gpu
cd server && npm run lint && npm run build
```
Expected: Every single check passes with zero errors or warnings.

- [ ] **Step 5: Commit**

```bash
git add was-web/src/components/map3d/LightEditor3D.tsx was-web/src/components/map3d/Map3DControls.tsx was-web/src/components/map3d/Map3DContextMenu.tsx was-web/src/components/map3d/Map3DSettingsModal.tsx was-web/src/Map3D.tsx was-web/smoke-3d/gpu3d.test.ts
git commit -m "feat(3d): add LightEditor3D modal, light tool controls, shadow map setting, and GPU checks"
```
