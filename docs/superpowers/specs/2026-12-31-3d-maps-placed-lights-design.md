# 3D Maps — Phase 3: Placed Light Sources & Hybrid Lighting Design

- **Date:** 2026-12-31
- **Status:** Draft (pending review)
- **Tracks:** GitHub Epic `#440`, Sub-issues `#451` and `#452`
- **Builds on:** [docs/architecture/3d-maps.md](../../architecture/3d-maps.md), [docs/superpowers/specs/2026-12-28-3d-maps-vertical-slice-design.md](./2026-12-28-3d-maps-vertical-slice-design.md)

---

## 1. Intent & Why

Phases 0–2 delivered playable multi-level 3D maps (`square3d` and `hex3d`) with bright Tabletop Diorama builder lighting and exact semantic Line-of-Sight (LoS). Dungeons and multi-level interiors still look uniformly lit, however: there is no way to place torches, braziers, lanterns, or coloured magical light sources on walls, floors, or ceilings.

Phase 3 (`#451` + `#452`) adds **placed light sources** anchored to any solid face side (`+1` or `-1`) and wires them into the production **Hybrid** 3D lighting pipeline. Placed lights give maps dramatic tabletop atmosphere — coloured pools of light with 3D shadows over a cool non-semantic dim penumbra — while keeping semantic LoS completely unchanged: lights only affect how visible parts of the map look and **never** reveal anything outside a token's LoS.

Along the way, this work adds a 7th neutral grey swatch to the shared colour palette so builders can place perceptually brightness-matched **white lights**, paint neutral grey walls and `Y != 0` floors, and cleanly patch holes in the default `Y=0` floor back to its original ground colour.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
1. **7th palette colour (neutral grey, index `6`):** Add neutral grey matching perceptual brightness (`CIE L* = 60`) with the existing 6 swatches, giving perceptually brightness-matched white lights, grey walls/floors, and a way to refill `Y=0` default-floor holes.
2. **Placed light data model & real-time sync (`#451`):** Persist, validate, sync over WebSocket, consolidate, and clone placed lights anchored to `(GridFace3D, side: 1 | -1)` with `colour` and `radius` (default `8` cells = 40 ft D&D 5e torch dim-light radius). Maintain strict host-face integrity (repainting preserves lights; erasing a host wall/floor atomically removes attached lights; orphaned lights are rejected).
3. **3D light editing UX (`#451`):** Add a Light tool alongside Wall and Floor tools with direct 3D surface raycasting, **Shift** to flip sides (`+1` ↔ `-1`) for unseen wall backs and ceiling undersides, small clickable emissive sphere fixtures + matching hover preview, edit-mode X-ray reveal through occluding walls, and a Light Edit modal (radius, colour, delete) consistent with token editing.
4. **Auto-activated Hybrid lighting pipeline (`#452`):** Automatically switch between bright diorama (`0` lights) and dim cool penumbra + coloured lights (`>= 1` light) across `see-everything` and `los` modes without adding redundant lighting-mode toggles. Render placed lights via cached static cubemap `PointLight`s masked strictly by Cached Octahedral PCSS observer LoS.

### Non-Goals
- **Zero-ambient / pitch-darkness mode (`#462`):** "LoS-when-lit-only" (where unlit cells become semantic umbra), token-carried torches, darkvision, and "trapped in the dark" movement rules are explicitly deferred to `#462`.
- **Distant light-cluster approximation (`#463`):** Merging/approximating lights beyond the active hardware shadow-caster cap is deferred to `#463`.
- **Per-light intensity control:** Fixed calibrated intensity for Phase 3; only `radius` and `colour` are editable.
- **Elaborate fixture models (sconces/braziers/lanterns):** Stylized small spheres only in Phase 3.
- **Hardware raytraced GI / enhanced lighting tier (`#458`).**

### Anti-Goals (Must Never Happen)
- **Out-of-LoS light leakage (hard semantic invariant):** A pixel illuminated by a placed light that is *not* within any active viewer token's LoS must stay strictly pitch black (`rgb(0, 0, 0)`), with zero specular/metallic bleed and zero visible light spheres outside LoS. Light sources must never reveal geometry, rooms, or tokens that viewer tokens could not already see.
- **X-ray leakage to players:** Edit-mode X-ray light reveal must never activate for LoS-restricted players, and must never interfere with foreground Bayer stippling or main-scene depth.
- **Dimmed unlit maps:** Maps with zero placed lights must continue rendering in full bright Tabletop Diorama — never dimmed to cool penumbra.
- **2D map regressions:** Extending the shared colour palette to 7 swatches must not break 2D map rendering, group-vision controls, or scribble style derivation.

---

## 3. Constraints

- **Isolated 3D stack:** All 3D rendering lives under `was-web/src/models/three3d/` and UI under `was-web/src/components/map3d/`, with zero imports from the 2D Three.js stack (`src/models/three/`).
- **WebGPU + WebGL2 dual-backend support:** All TSL shaders and depth/blend states (including `GreaterDepth` X-ray reveal and `PointLight` shadow caching) must compile and render cleanly on both WebGPU and WebGL2 fallback in Chromium (Windows/Linux; Safari unsupported).
- **Target hardware performance:** Playable framerate on RX 570 / Vega laptop APU class GPUs with 10+ placed lights and multi-token LoS, using static cubemap shadow caching (`pl.shadow.autoUpdate = false`), selectable `512px` / `256px` shadow map resolution, and existing render-scale + FSR 1 settings.
- **Authoritative sync path:** All light additions, edits, and removals go through `Map3DStateMachine` → `live.sendMapChange(...)` → server `validateChanges3D` + `SimpleChangeTracker3D`.
- **Forward-compatibility seams for `#462` / `#463`:** Keep explicit world-unit `radius` on `ILight3D`, keep observer LoS and placed-light evaluation decoupled in CPU/GPU code, and keep active-light selection clean for future distant-light clustering.

---

## 4. Approaches Considered

### Approach 1 — Hybrid Lighting (Cached Octahedral PCSS LoS + Cached Hardware Cubemap `PointLight`s) *(Selected)*
- **How it works:** Semantic observer LoS continues using the exact `Cached Octahedral PCSS` Grid-DDA atlas (`100%` CPU/GPU parity). When a map has `>= 1` placed light, `Drawing3D` switches `uLosMethod` to `2` (Hybrid) and drives a pool of hardware `THREE.PointLight`s (up to `MAX_LIGHTS = 16` on WebGPU via `rendererCore3d.ts`'s existing `requiredLimits`, gracefully capped on strict WebGL2 drivers). Every `PointLight` sets `pl.shadow.autoUpdate = false` and flags `pl.shadow.needsUpdate = true` only when its slot changes or map wall/floor geometry mutates (`0 ms` shadow-map cost during camera motion or token moves). In `materials3d.ts`, `colorNode`, `specularIntensityNode`, and `metalnessNode` are all multiplied by `sharedLosVis`, guaranteeing `rgb(0, 0, 0)` out-of-LoS umbra while preserving natural doorway light bleed into visible rooms.
- **Tradeoffs:** Delivers smooth soft shadows, natural doorway light bleed, and PBR highlights matching ADR-2 and `/dev/3d-sandbox`; aligns directly with `#463` later. Slightly heavier than pure Grid-DDA under 16 simultaneous lights on low-end integrated GPUs (mitigated by exposing `shadowMapSize: 512 | 256` in `3D Display` settings alongside FSR 1), and requires careful near-plane / wall-offset calibration to prevent back-wall leaks.

### Approach 2 — Pure Grid-DDA Placed Lights (Single-Pass TSL Shader, No Cubemaps) *(Rejected)*
- **How it works:** Keep `Drawing3D` on `uLosMethod = 0` and upload up to 16 lights to `uLightPos` / `uLightColorRadius`, evaluating the existing 5-tap soft Grid-DDA loop (`computePlacedLightSoftVis`) per fragment.
- **Tradeoffs:** Simpler `Drawing3D` lifecycle with no `PointLight` pool or WebGL2 texture-unit cap, and faster on 16-light stress scenes, but visually flatter (diffuse Lambert only, no PBR speculars, crisper/stepped 5-tap shadow edges compared to cubemap PCF shadows). Rejected in favour of Approach 1's visual quality and ADR-2 alignment.

---

## 5. Detailed Design

### 5.1 Shared 7th Palette Colour (Neutral Grey) & Perceptually Matched Light Colours

1. **Surface/UI palette (`was-web/src/models/featureColour.ts`):**
   - Extend `standardColours` / `hexColours` from 6 swatches to **7 swatches**, appending index `6` as achromatic neutral grey at the exact same CIE `L*` lightness as indices `0..5`:
     - `light`: `chroma.lch(60, 0, 0)` → `#919191` (`lum ≈ 0.281`)
     - `dark`: `chroma.lch(12, 0, 0)` → `#1f1f1f`
   - `FeatureColour` gains an explicit chroma parameter (default `50` for chromatic swatches `0..5`, `0` for neutral grey `6`).
   - `ColourSelection` automatically picks up the 7th swatch everywhere (3D wall/floor/token/light/group-vision pickers and 2D pickers).
   - **2D compatibility check (`was-web/unit/models/scribbleStyles.test.ts`):** Update the hue-separation assertion to filter chromatic swatches (`chroma >= 1`) since neutral grey has undefined (`NaN`) LCH hue.
2. **`Y=0` default-floor hole refilling (`map3dStateMachine.ts`):**
   - When painting floors with neutral grey (`colour === 6`) on a `Y=0` cell where `defaultFloor === true` (`isImplicitDefaultFloor3D`):
     - If the cell currently has an `absent` hole (or a coloured solid tile), remove the explicit face entry (`faceRemove`), restoring the seamless default `Y=0` ground floor (`DEFAULT_FLOOR_HEX`).
     - *(Proposal / design call: painting grey on `Y=0` restores the default ground colour everywhere on `Y=0`, while on walls, `Y != 0` floors, and `Y=0` maps with `defaultFloor: false`, `colour === 6` paints a `#919191` neutral grey tile.)*
3. **Perceptually brightness-matched light emission palette (3D):**
   - Derive a 7-entry light colour table matching the 7 palette indices at uniform CIE lightness (`L* = 74`, gamut-clamped chroma up to `65` for indices `0..5`, chroma `0` for index `6`), yielding identical linear relative luminance (`Y ≈ 0.467`) across all 6 hues and neutral white (`index 6`):
     - `0`: warm flame coral (`#ff9b94`)
     - `1`: golden torch amber (`#e1ae37`)
     - `2`: emerald green (`#69cb64`)
     - `3`: cyan/teal (`#00cbc9`)
     - `4`: arcane blue (`#9db3ff`)
     - `5`: magenta/violet (`#ff92d8`)
     - `6`: crisp neutral white (`#b6b6b6` at equal `0.467` luminance, uniformly scaled with `PointLight.intensity` so white and every coloured light illuminate at matching perceptual brightness)
   - Light fixture spheres render with the same light emission colour boosted uniformly so the white bulb reads visually bright white while preserving relative colour identity.

---

### 5.2 Shared Data Model, Validation & Transactional Change Tracking (`#451`)

#### Data Structures (`@wallandshadow/shared`)

In `was-web/packages/shared/src/data/feature3d.ts`:

```ts
export type LightSide3D = 1 | -1;

export interface LightAnchor3D {
  face: GridFace3D;
  side: LightSide3D;
}

export interface ILight3D {
  position: LightAnchor3D;
  colour: number;
  radius: number; // world units (cells); default 8 (40 ft D&D 5e torch dim radius)
}
```

- **Canonical key:** `lightAnchor3DString(anchor)` → `${face3DString(anchor.face)}:${anchor.side > 0 ? '+' : '-'}`.
- **Uniqueness:** At most one light per `(face, side)`. Opposite sides of the same wall (`+1` and `-1`) or floor/ceiling (`+1` top, `-1` underside) are distinct anchors and can each hold a light.
- **Constants & bounds:**
  - `DEFAULT_LIGHT_RADIUS_3D = 8` (40 ft ÷ 5 ft/cell — D&D 5e torch dim-light radius).
  - `MIN_LIGHT_RADIUS_3D = 1`, `MAX_LIGHT_RADIUS_3D = 32` (finite numbers, rounded or validated cleanly at boundaries).
  - `isValidLightSide3D(v)` checks `v === 1 || v === -1`.

#### Additive `Change3D` Variants (`was-web/packages/shared/src/data/change3d.ts`)

```ts
export type Light3DAdd = {
  kind: 'lightAdd';
  feature: ILight3D;
};

export type Light3DRemove = {
  kind: 'lightRemove';
  position: LightAnchor3D;
};
```

- Add `Light3DAdd | Light3DRemove` to the `Change3D` union (`CHANGES_3D_VERSION` stays `1` — purely additive).
- Add factories `createLight3DAdd`, `createLight3DRemove` and strict validators in `validateChange3D`:
  - `position.face`: valid `GridFace3D` for `ty`
  - `position.side`: `1 | -1`
  - `colour`: bounded non-negative integer (`isNonNegativeColour`)
  - `radius`: finite number in `[MIN_LIGHT_RADIUS_3D, MAX_LIGHT_RADIUS_3D]`
- Permissions: `lightAdd` and `lightRemove` require `canDoAnything(map, user)` (map owner or `ffa`).

#### Change Tracker & Host-Face Integrity (`was-web/packages/shared/src/data/changeTracking3d.ts`)

- Add `_lights: IFeatureDictionary3D<LightAnchor3D, ILight3D>` to `SimpleChangeTracker3D`, counted in `_objectCount` and `netObjectCount3D` (`lightAdd: +1`, `lightRemove: -1`) and enforced against `IUserPolicy.objects`.
- Add `getLight(position)`, `getLightsOnFace(face)`, `lightAdd(feature)`, and `lightRemove(position)` to `IChangeTracker3D` / `SimpleChangeTracker3D`.
- **`lightAdd(feature)` checks:**
  1. Valid face channel for `this._ty` and valid `side` (`1 | -1`) and `radius` in `[1, 32]`.
  2. Host face must be solid: `this.isFaceSolid(feature.position.face)` (true for explicit `solid` faces AND for `Y=0` floor cells when `defaultFloor: true` and not overridden with `kind: 'absent'`).
  3. No existing light at the same `LightAnchor3D` (editing an existing light submits `[lightRemove(pos), lightAdd(updated)]` atomically, matching how faces/notes/tokens are edited).
- **Transactional batch ordering & orphan prevention in `trackChanges3D`:**
  - **Phase 1a:** `lightRemove` and other non-hole removals (`faceRemove` of solid faces, `tokenRemove`, `tokenMove` lift, `noteRemove`).
  - **Phase 1b:** `faceRemove` of `absent` `Y=0` floor holes.
  - **Phase 2a:** `faceAdd` of `absent` `Y=0` floor holes.
  - **Phase 2b:** Solid `faceAdd`, `tokenAdd`, `tokenMove` placement, `noteAdd`, and **`lightAdd` after `faceAdd`** (so adding a wall + attaching a light in one batch succeeds).
  - **End-of-batch host-solidity check:** Before calling `tracker.changesApplied()`, verify that every face mutated in the batch (`faceRemove` or `faceAdd(absent)`) has zero lights still attached if that face is no longer solid (`!tracker.isFaceSolid(face)`). If any light would be left orphaned, roll back Phase 2 and Phase 1 atomically and call `tracker.changesAborted()`.
  - **Consequences of this design:**
    - Repainting a wall or floor (`[faceRemove(face), faceAdd(face, newColour)]`) keeps attached lights intact with zero extra light changes.
    - Erasing a wall/floor or punching a `Y=0` floor hole succeeds atomically when the client includes `[lightRemove(anchor), ...]` for any lights on that face (which `Map3DStateMachine` automatically appends in the same batch).
    - A stale or malicious client attempting to delete a host face without removing its attached lights is cleanly rejected by the server.
- **Consolidation (`getConsolidated()`):** Emit faces first, then tokens, then notes, then **lights last** (guaranteeing every host face exists before lights replay during consolidation or map cloning).
- **Server (`was-web/server/`):** Existing `validateChanges3D` / `validateChanges3DArray` / `SimpleChangeTracker3D` paths in `server/src/services/extensions.ts` automatically persist, validate, consolidate, broadcast, and clone lights once `@wallandshadow/shared` is updated; add dedicated integration tests in `server/src/__tests__/maps3d.test.ts`.

---

### 5.3 World-Space Emission Offset & Self-Shadow Prevention

Define a shared helper `getLight3DWorldPosition(gridType, anchor)` in `was-web/src/models/three3d/grid3d.ts`:

- **Face center:** Exact 3D center of `anchor.face`:
  - `square3d`:
    - `f0` (`X-` wall of `(x,y,z)`): `(x, y + 0.5, z + 0.5)`, canonical normal `+X = (1, 0, 0)`
    - `f1` (`Z-` wall of `(x,y,z)`): `(x + 0.5, y + 0.5, z)`, canonical normal `+Z = (0, 0, 1)`
    - `floor` (`Y-` floor of `(x,y,z)`): `(x + 0.5, y, z + 0.5)`, canonical normal `+Y = (0, 1, 0)`
  - `hex3d`:
    - `f0`, `f1`, `f2`: midpoint of the corresponding vertical hex prism wall at `y + 0.5`, canonical outward normal `n0 = (1, 0, 0)`, `n1 = (0.5, 0, √3/2)`, `n2 = (-0.5, 0, √3/2)`
    - `floor`: hex cell center at `y`, canonical normal `+Y = (0, 1, 0)`
- **Side offset invariant:** Offset the light emission center by **`LIGHT_FACE_OFFSET = 0.22`** world units along `anchor.side * faceNormal`.
  - Wall/floor half-thickness is `HALF_THICKNESS = 0.04`, leaving `0.18` units of clearance between the emission point and the host face surface.
  - Set `PointLight` shadow camera `near = 0.14` (strictly `< 0.18`). Because the host face sits beyond `near`, it is always rasterized into the back face of the light's shadow cubemap — **preventing 100% of back-wall light leaks** into the room behind the host wall while avoiding near-plane clipping and keeping quadratic shadow bias (`bias = -0.00012`, `normalBias = 0.005`) tight.
  - The visible fixture sphere has radius `LIGHT_SPHERE_RADIUS = 0.11`, sitting cleanly at `0.07` clearance off the host surface without intersecting walls/floors or casting shadows onto itself (`castShadow = false`, `receiveShadow = false`).

---

### 5.4 Hybrid Lighting Pipeline & Auto-Activation (`#452`)

#### Auto-Activation Mode Mapping (`Drawing3D`)

No extra lighting-mode radio or toggle is added to the map UI. Effective shader modes derive strictly from `snapshot.lights.length > 0` and `snapshot.losMode`:

| `snapshot.losMode` | `lights.length === 0` | `lights.length > 0` |
| --- | --- | --- |
| `'all'` (owner/FFA see-all) | `uLightingMode = 0` (`see-everything`), `uLosMethod = 0` | `uLightingMode = 1` (`see-everything-lights`), `uLosMethod = 2` (Hybrid) |
| `'los'` (players / owner Group Vision) | `uLightingMode = 2` (`los-only`), `uLosMethod = 0` | `uLightingMode = 3` (`los-and-lights`), `uLosMethod = 2` (Hybrid) |
| `'dim'` (owner token-selected preview) | `uLightingMode = 2` (`los-only`) + `uLosDimFloor` | `uLightingMode = 3` (`los-and-lights`) + `uLosDimFloor` |

- **Owner `'dim'` preview with lights (`materials3d.ts`, *our call*):** Update Mode 3 (`los-and-lights`) so `emissiveNode` uses `penumbra.mul(mix(uLosDimFloor, float(1.0), losVis))` (mirroring Mode 2's `effectiveVis` formula):
  - When `uLosDimFloor === 0` (strict `'los'`): `effectiveVis === losVis`, so out-of-LoS pixels remain strictly `vec3(0.0)` (`rgb(0, 0, 0)`).
  - When `uLosDimFloor > 0` (`DEFAULT_LOS_DIM_FLOOR = 0.25`, owner token-selected `'dim'` preview): inside token LoS (`losVis > 0`) renders cool penumbra (`~0.23` linear / ~51% sRGB) + Hybrid `PointLight` pools (`pbrMask = sharedLosVis`); outside token LoS (`losVis == 0`) dims *relative to penumbra* (`0.25 × penumbra ≈ 0.06` linear / ~27% sRGB) with zero placed-light illumination, avoiding brightness inversion against in-LoS unlit penumbra while keeping the map silhouette readable to the owner.
- **Strict LoS hazard guarantees:**
  - `colorNode`, `specularIntensityNode`, and `metalnessNode` all multiply by `sharedLosVis` in Mode 3.
  - Light fixture spheres use `lightFixtureMaterial`, which discards any sphere where `computeMultiViewerSoftLos(...) < 0.001` when in strict `'los'` mode (`uLosDimFloor == 0`) — never revealing out-of-LoS light fixtures. (In `'dim'` owner preview, spheres outside token LoS can remain visible dimmed to the owner, since the owner sees everything.)
  - CPU move-legality checks (`isCellVisibleToAnyViewer`) remain completely unchanged: lights do not unlock movement into out-of-LoS cells, and unlit in-LoS penumbra cells remain freely walkable.

#### Active Light Budget & Static Cubemap Shadow Caching (`Drawing3D`)

- Pre-allocate a fixed pool of `THREE.PointLight`s in `Drawing3D` up to the active device shadow-caster budget (`MAX_LIGHTS = 16` on WebGPU when `rendererCore3d.ts` negotiates sufficient `maxSampledTexturesPerShaderStage` / `maxSamplersPerShaderStage`; gracefully capped on WebGL2 / strict-16 drivers so shader compilation never fails).
- **Light selection when `snapshot.lights.length > activeCap`:** Pick the `activeCap` lights with smallest distance from the camera's focus target (`cameraController.target`, with deterministic tie-breaking by `lightAnchor3DString`), keeping the interface clean for `#463` later.
- **Static shadow caching:**
  - Set `pl.shadow.autoUpdate = false`, `pl.shadow.camera.near = 0.14`, `pl.shadow.bias = -0.00012`, `pl.shadow.normalBias = 0.005`, `pl.decay = 1.4`, `pl.distance = light.radius * 1.4`.
  - Track a monotonic `_geometryVersion` incremented whenever wall/floor/default-floor geometry rebuilds.
  - Flag `pl.shadow.needsUpdate = true` **only** when:
    1. A light slot activates, changes world position, changes `distance`, or changes `shadowMapSize`, OR
    2. `_geometryVersion` changed since that slot's last bake (re-baking only lights whose `distance` bounding sphere could overlap or simply all active slots on wall edits — wall edits are rare discrete clicks).
  - Camera orbiting, panning, zooming, and token movement incur **`0 ms`** of shadow cubemap rendering.
- **`3D Display` settings (`displaySettings3d.ts` + `Map3DSettingsModal.tsx`):**
  - Add `shadowMapSize: 512 | 256` (default `512`) to `DisplaySettings3D` (persisted in `localStorage`) and expose a 2-option selector (`512px (Sharp)` / `256px (Fast)`) in the `3D Display` tab of `Map3DSettingsModal`.

---

### 5.5 Light Tool, Picking, Shift Flip, X-Ray Reveal & Light Edit Modal

#### Toolbar & Hotkey (`Map3DControls.tsx` + `Map3DUi`)
- Add `'light'` to `EditMode3D` (`'select' | 'token' | 'characterToken' | 'notes' | 'wall' | 'floor' | 'light'`).
- Add a Light mode button alongside `wall` and `floor` (e.g. `faLightbulb` icon, tooltip `Place and edit <u>l</u>ights (Shift to flip side)`, keyboard shortcut `L`).
- Enable `includeNegative` (`-1` eraser swatch) on `ColourSelection` for `editMode === 'light'` (matching `'wall'` and `'floor'`).

#### 3D Picking & Placement (`picking3d.ts` + `Map3DUi`)
1. **Existing light picking (`pickLightAtScreenPoint`):**
   - Ray-sphere intersection against rendered light fixture spheres (with a generous click radius e.g. `0.20` world units so small spheres are effortless to click).
   - Consistent with stipple-aware surface picking, lights behind stippled-out foreground walls (`isPointStippledOut`) count as directly visible/unoccluded.
   - When in `editMode === 'light'` and `seeEverything` is true, also allow clicking X-ray-revealed occluded light spheres (preferring unoccluded front-most hits first, falling back to occluded hits when clicking directly on an X-ray ring).
   - In **Select mode** (owner/FFA only): clicking a light sphere opens the Light Edit modal (consistent with token interaction; players without edit permission do not open the light editor).
   - In **Light mode**:
     - If `selectedColour < 0` (eraser): single-clicking an existing light sphere deletes it immediately (`lightRemove`).
     - If `selectedColour >= 0`: clicking an existing light sphere opens the Light Edit modal (consistent with token tool behaviour where clicking an existing token opens its editor).
   - **Right-click context menu (`Map3DContextMenu.tsx`):** When right-clicking a light sphere (and `canDoAnything`), include an **"Edit light"** action (consistent with "Edit token" / "Edit note").
2. **Surface raycasting for new light placement (`pickLightPlacementAnchor`):**
   - In `editMode === 'light'` (non-eraser) when not hovering an existing light sphere:
     - Raycast through solid faces (explicit walls, explicit floors, and the infinite `Y=0` default floor plane excluding `absent` holes), **skipping hit points where `isPointStippledOut(...)` is true** (matching `pickDirectFloorDestination` and `pickTokenInternal` so builders click cleanly through faded `corridor` / `y-slice` foreground walls and roofs into interior rooms).
     - Take the first non-stippled solid hit in front of the camera, identifying canonical `GridFace3D` and camera-facing `side: 1 | -1` from the sign of `dot(rayDir, faceNormal)` (`dot < 0 ? 1 : -1`).
     - If **Shift** is held, flip `side = (side === 1 ? -1 : 1)` so the builder can place a light on the unseen back side of a wall or the underside of a ceiling tile directly! (For a ceiling slab currently stippled away from below, step `activeY` up to the ceiling layer and Shift-click its top surface — the `GreaterDepth` X-ray preview immediately shows the light hanging underneath.)
     - Re-evaluate the hover preview immediately on `Shift` keydown/keyup so the preview sphere visually jumps to the opposite side as soon as Shift is pressed or released.
     - Clicking places a new light at `(face, side)` with `colour = selectedColour` and `radius = DEFAULT_LIGHT_RADIUS_3D (8)` — or, if a light already occupies that exact `(face, side)` (e.g. after Shift-flipping onto an existing hidden light), opens the Light Edit modal for that light.
3. **Host-face erasure cascade (`Map3DStateMachine`):**
   - Whenever wall erasure or floor erasure (or `Y=0` hole punching) removes a face `pos`, automatically collect any lights attached to `pos` (on `+1` and/or `-1`) and prepend `createLight3DRemove(light.position)` into the same atomic change batch.

#### Edit-Mode X-Ray Reveal (`Drawing3D`)
- Active **only** when `snapshot.showLightXray === true` (set by `Map3DStateMachine` / `Map3DUi` strictly when `editMode === 'light'` AND `seeEverything` is true — never for LoS-restricted players).
- Rendered via a second lightweight instanced sphere pass (`_lightXrayMesh`) plus an optional X-ray pass on the single hover preview sphere (`_previewLightXrayMesh`):
  - Material: TSL `MeshBasicNodeMaterial` with `depthTest: true`, **`depthFunc: THREE.GreaterDepth`**, `depthWrite: false`, `transparent: true`, `renderOrder: 100` (drawn after all walls, floors, tokens, and Bayer-stippled fragments).
  - Visual: Subtle translucent Fresnel ring/halo tinted to the light's colour (`opacity ~0.45`, hollow center with crisp rim) so occluded lights and Shift-flipped previews read clearly behind walls/ceilings without visual clutter.
  - **Why `GreaterDepth` is clean:** Pixels of a light sphere that are *unoccluded* (including through stippled-away Bayer holes in foreground walls!) fail `GreaterDepth` and render normally via the standard opaque sphere pass; pixels *behind* solid walls/floors pass `GreaterDepth` and show the ghost halo. Zero interference with Bayer stippling, zero z-fighting, zero depth buffer pollution.

#### Light Edit Modal (`was-web/src/components/map3d/LightEditor3D.tsx`)
- Consistent with `AnnotationEditor` / `TokenEditor` Bootstrap dark modal conventions:
  - **Title:** `Edit light`
  - **Radius:** Numeric input + range slider (`1` to `32` cells, step `1`, default `8`) with live feet subtitle (e.g. `8 cells (40 ft)`).
  - **Colour:** `ColourSelection` (all 7 swatches, `includeNegative={false}`).
  - **Actions:** `Save` (submits atomic `[lightRemove(anchor), lightAdd(updated)]`), `Delete` (submits `[lightRemove(anchor)]`), `Cancel`.
  - Submitting with unchanged radius and colour closes cleanly as a no-op.

---

## 6. Decisions Left to the Builder

- Exact tuning of `PointLight.intensity` and `decay` against the `L* = 74` light palette so lit surfaces match the visual punch of `/dev/3d-sandbox` Hybrid scenes without blowing out white/yellow walls.
- Exact Fresnel rim width/opacity and pulse (if any) of the `GreaterDepth` X-ray ring material, and exact click-target padding radius for `pickLightAtScreenPoint`.
- Exact raycast implementation for `pickLightPlacementAnchor` (e.g. raycasting Three.js wall/floor instanced meshes vs analytical Grid-DDA first-solid-face hit — note that analytical Grid-DDA along the camera pick ray directly yields exact `(GridFace3D, side)` in microseconds for both `square3d` and `hex3d` including infinite `Y=0` `defaultFloor` with zero mesh-instance reverse-mapping!).
- Exact component layout and accessibility attributes of `LightEditor3D.tsx` and the `shadowMapSize` radio/select in `Map3DSettingsModal.tsx`.
- Test suite organization across `packages/shared`, `server/src/__tests__/maps3d.test.ts`, `was-web/unit/`, and `was-web/smoke-3d/` (including Playwright GPU visual verification of Hybrid lights, out-of-LoS zero-leak parity, Shift-flipped placement, and `GreaterDepth` X-ray rendering on both WebGPU and WebGL2).
