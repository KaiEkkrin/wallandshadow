# 3D Maps Architecture Decision Record (ADR)

- **Status:** Accepted (Phase 0 Spike — `#442`, Epic `#440`)
- **Date:** 2026-12-25
- **Supersedes / Relates to:** [GitHub Epic #440](https://github.com/KaiEkkrin/wallandshadow/issues/440), [Sub-issue #442](https://github.com/KaiEkkrin/wallandshadow/issues/442)
- **Interactive Prototype:** `/dev/3d-sandbox` (`was-web/src/Dev3DSandbox.tsx`, `was-web/src/models/three3d/`)

---

## 1. Context

Wall & Shadow is adding two new 3D map modes — **`square3d`** (grid of cubes) and **`hex3d`** (grid of pointy-top hexagonal prisms) — alongside the existing 2D Square and Hex maps (`#440`). The 3D renderer must:

1. Stay completely isolated from the 2D `THREE.WebGLRenderer` (`src/models/three/`) stack.
2. Deliver exact **semantic Line-of-Sight (LoS)** where visual darkness matches CPU move-legality checks with zero divergence and zero light leaks into sealed rooms.
3. Scale smoothly to desktop Chromium browsers on Windows and Linux down to **RX 570 / Vega laptop APU** class GPUs (no hardware ray tracing required; Safari explicitly unsupported).
4. Support a stylized, high-contrast tabletop aesthetic in builder ("see-everything") mode, a 4-mode lighting control (`see-everything`, `see-everything-lights` builder lighting preview with penumbra + lights and zero umbra, `los-only`, `los-and-lights`), foreground stippling around the focused target cell, and Blender `.glb` board-game piece tokens with `AnchorSphere` circular portrait cutouts.

This ADR locks in the core rendering, LoS, projection, shading, and token-asset decisions validated in the `/dev/3d-sandbox` spike (`#442`).

---

## 2. Decision Summary

| Area | Decision | Key Reason |
| --- | --- | --- |
| **Rendering Stack** | Three.js `0.188+` **`WebGPURenderer`** (`three/webgpu`) + **TSL** (`three/tsl`), imperative engine behind React wrapper | Native WebGPU + automatic WebGL2 fallback from a single TSL shader graph; zero R3F overhead; built-in `FSR1Node` spatial upscaler; shared TypeScript data model with Hono server |
| **Semantic LoS & Soft Shadows** | **Cached Per-Observer Analytical Grid-DDA Octahedral Hit-Distance Atlas** (`512×512` × 8 observers in one `2048×1024` 16-bit RGBA8 atlas, baked only on observer move / wall edit) + **IGN-rotated 13-tap Vogel-disk PCSS** + back-face early-out + `2×2` silhouette tie-breaker, paired with **Hybrid** LoS-masked cubemap lighting | **7×–12× faster than 9× multi-sample DDA** (`2.15 ms` vs `17.39 ms` on Stress Square 8-viewer; `1.74 ms` on Stress Hex), band-free distance-widening soft penumbra, **100% CPU-vs-GPU semantic parity (1,056/1,056 across all 40 scene×viewer configs on WebGPU & WebGL2)**, zero shadow-bias leaks, zero out-of-LoS light leaks while preserving doorway light bleed |
| **Lighting & Visibility UX** | Owner/FFA **See All ↔ LoS** toggle; **Lights auto-activated** whenever any light exists on the map (`See All + Lights` cool-penumbra preview while editing, `LoS + Lights` during play); dynamic closest/visible light budget + static shadow caching (`pl.shadow.autoUpdate = false`) | Clean UX without redundant toggles; builder always sees light extents without umbra; eliminates per-frame shadow passes during camera movement |
| **Face Occupancy Encoding** | 2 bits per canonical face (`0 = empty`, `1 = solid`, `2 = reserved translucent`) packed into `sizeX × (sizeY * sizeZ)` RGBA8 texture + infinite `Y=0` `defaultFloor` rule with explicit holes | Works identically on WebGPU WGSL and WebGL2 GLSL via `.level(0)` sampling; preserves forward compatibility for future windowed/translucent walls without committing to them in Phase 1 |
| **Projection Defaults** | **Diablo Persp (`32°` FOV, `50°` pitch)** and **Top-Down** locked as the two production camera modes (`Diablo Ortho` and `Free` retained in sandbox for reference) | Clear multi-level depth separation (pits, balconies, towers) without wide-angle distortion; strict top-down for tactical overview |
| **Foreground Occlusion Aid** | **4×4 Ordered Bayer Screen-Door Stippling** in TSL: **Corridor** (`+50%` default width + user-adjustable size slider) with optional **Y-Slice** helper | Zero alpha-sorting artifacts, strictly visual (never alters DDA occupancy or leaks out-of-LoS geometry) |
| **Wall & Floor Geometry** | **Disjoint Panel + Edge-Beam + Corner-Joint** decomposition (`geometryBuilder3d.ts`) with **`Y = vy` half-slab level isolation** and flat-shaded non-indexed hex prisms | Independently SAT-proven **0 interior overlap volume** (zero z-fighting or crossed-over geometry at any zoom), **0 corner pinholes** across all 3D junctions (including translucent frames), and zero vertical-wall color bleed onto upper floors or lower ceilings |
| **Stylized Look** | **Tabletop Diorama** default + **Luminous Rim / Reverse-AO** for edit-mode highlighting (additional styles like Toon/Ink deferred to Phase 4 `#456`) | High contrast and unambiguous wall/floor orientation in "see-everything" mode with crisp monolithic walls and zero decorative clutter |
| **Resolution & Upscaling** | Selectable **Render Scale** (`Native HiDPI`, `100% (1×)`, `75%`, `50%`) + Three.js built-in **FSR 1 (`FSR1Node` EASU+RCAS)** + `256px`/`512px` cached shadow maps | Takes an ultra-low-power HiDPI Intel Xe travel laptop from `6 FPS` to **`28 FPS`** on Stress Hex (4v+16L Hybrid) while keeping DOM token portraits & HUD native HiDPI sharp and 3D edges crisp |
| **Token Pipeline** | Standard **glTF 2.0 `.glb`** loaded via `GLTFLoader` with named **`AnchorSphere`** node + screen-space circular sprite projection; sizes `1..4` (`size` cells tall; cell-anchored for `1,3`, vertex-anchored for `2,4`) | Artists can author miniature pieces in Blender around an `AnchorSphere` with zero custom code |

---

## 3. ADR-1: Renderer Backend & Capability Floor

### Decision
- Use **Three.js `WebGPURenderer`** (`three/webgpu`) and **Three Shading Language (TSL)** (`three/tsl`) for all 3D maps (`three@^0.188.0`).
- Keep all 3D rendering code under `was-web/src/models/three3d/` and UI under `was-web/src/components/map3d/` (plus dev sandbox `was-web/src/Dev3DSandbox.tsx`), with **zero imports** from the 2D stack (`src/models/three/`).
- Do not introduce legacy GLSL `ShaderMaterial` or `onBeforeCompile` hooks.

### Capability Floor & Fallback
- **Primary path:** Chromium (Windows / Linux) with hardware WebGPU.
- **Compatibility path:** `WebGPURenderer` automatically compiles the exact same TSL node graphs to WebGL2 GLSL when WebGPU is unavailable (verified via `forceWebGL: true` in `/dev/3d-sandbox` with identical visuals and 100% CPU/GPU DDA parity).
- **Unsupported platforms:** Safari and devices lacking WebGL2/WebGPU will display a clear unsupported-browser message when opening a 3D map (per `#440`).
- **Lifecycle rule:** Always `await renderer.init()` before rendering, guard against React StrictMode / unmount races, cancel or fence in-flight async GPU readbacks before `renderer.dispose()`, and maintain single-owner `.dispose()` cleanup for every `BufferGeometry`, `Material`, `Texture`, `RenderTarget`, and `InstancedMesh`.

### Production Isolation of `/dev/3d-sandbox`
- `/dev/3d-sandbox` is enabled automatically in `import.meta.env.DEV` and optionally in local preview builds via `VITE_ENABLE_3D_SANDBOX=true`.
- Default production builds (`npm run build`) statically eliminate the lazy import so zero sandbox code or assets ship to production.

---

## 4. ADR-2: Semantic Line-of-Sight & Lighting (Grid-DDA vs. Cubemap Shadows)

### Coordinate & Canonical Face Packing
All 3D coordinates are **Three.js Y-up right-handed `(x, y, z)`**:
- **`square3d`**: Unit cubes (`1×1×1`). Each cell `(x, y, z)` owns 3 canonical faces:
  - `R` (`f0`): `X-` vertical wall separating `(x-1, y, z)` and `(x, y, z)`
  - `G` (`f1`): `Z-` vertical wall separating `(x, y, z-1)` and `(x, y, z)`
  - `B` (`f2`): unused (`0`)
  - `A` (`floor`): `Y-` horizontal floor separating `(x, y-1, z)` and `(x, y, z)`
- **`hex3d`**: Pointy-top hexagonal prisms with apothem `0.5`, circumradius `R = 1 / √3`, center-to-center distance `1.0`, height `1.0`. Each axial cell `(q, y, r)` (`x=q, z=r`) owns 4 canonical faces:
  - `R` (`f0`): vertical wall toward `(+1, 0)`, normal `(1, 0)`
  - `G` (`f1`): vertical wall toward `(0, +1)`, normal `(0.5, √3/2)`
  - `B` (`f2`): vertical wall toward `(-1, +1)`, normal `(-0.5, √3/2)`
  - `A` (`floor`): hexagonal `Y-` horizontal floor separating `(q, y-1, r)` and `(q, y, r)`

Each channel stores a 2-bit value encoded with wide quantization margins (`0 → 0`, `1 → 128`, `2 → 255`; decoded as `floor(val * 2.0 + 0.5)`):
- `0`: empty (sight & movement pass)
- `1`: solid (blocks both sight & movement)
- `2`: reserved translucent (blocks movement, sight passes — verified in `occlusion-gauntlet`)

The bounded map grid is packed into a standard 2D RGBA8 `THREE.DataTexture` of dimensions `sizeX × (sizeY * sizeZ)` (`NearestFilter`, no mipmaps). Outside the finite bounds, querying `floor` at `y === 0` returns `1` when `defaultFloor` is enabled and `0` otherwise; inside the bounds, `Y=0` starts populated with `1` and explicit floor holes simply store `0`.

> **WGSL Uniformity Rule:** Inside TSL `Loop(...)` blocks with fragment-dependent early `Break()`, texture lookups MUST use `.level(float(0.0))` (compiling to `textureSampleLevel` in WGSL and `textureLod` in GLSL). Plain `textureSample` fails WGSL uniformity validation.

### Exact CPU / GPU Semantic Parity
Both `square3d` (3-slab Amanatides-Woo DDA) and `hex3d` (exact 4-slab Hex-Prism DDA along `n0`, `n1`, `n2`, `Y`) share an identical tiny fixed asymmetric ray-origin bias:

```ts
DDA_ORIGIN_BIAS = (0.0017, 0.0011, 0.0023)
```

**Why this matters:** During the spike, our live GPU readback parity test caught two subtle edge cases:
1. On `hex-citadel`, rays traveling at exact multiples of 30° between hex centers ride *coplanar* with a shared hex wall (`f2`), causing `float64` (CPU) and `float32` (GPU) to tie-break opposite sides of the wall. Applying the shared asymmetric bias separates all slab intersections by `~10⁻³` (10,000× larger than `float32` ULP) while shifting rays by less than 0.2% of a cell.
2. In cached `512×512` octahedral lookup mode on `stress-square` (viewers 3–6) and `stress-hex` (viewer 4), 3 doorway-grazing rays cleared a wall jamb by `~0.001` world units (`~0.00014 rad`), smaller than half an octahedral texel (`~0.0017 rad`). Checking the `2×2` octahedral texel quad (`minHitDist` / `maxHitDist`) resolves 99.5%+ of semantic queries purely from the cached atlas and invokes the analytical `traceDdaVisible` tie-breaker only when the 4 surrounding texels straddle a silhouette edge (`minHitDist < dist <= maxHitDist`) or exceed `OCT_MAX_DIST`.

Together, these achieve **100.0% CPU-vs-GPU parity (`1,056 / 1,056` cell checks, `0` mismatches across all 40 scene × 1–8 viewer configurations on both WebGPU and WebGL2 backends)**, backed by 20 unit tests in `was-web/unit/three3dDda.test.ts` (including pure TS reference octahedral math in `was-web/src/models/three3d/octahedral3d.ts`).

### Measured Benchmarks — AMD Radeon RX 9070 (RDNA 4 / RADV Vulkan, 1280×800)

Measured via `/dev/3d-sandbox` automated benchmark suite inside the AMD GPU dev container (`Mesa 25.0.7`, `Chromium`, `1280×800`, DPR `1`):
- **Uncapped GPU (ms):** 16 back-to-back full-resolution offscreen renders synchronized with a 1×1 GPU readback fence (reveals true GPU cost below the 60 Hz VSync ceiling).
- **Parity:** Real offscreen GPU `readRenderTargetPixelsAsync` compared per-cell against CPU `isCellVisibleToAnyViewer`.

#### WebGPU Backend (`WebGPURenderer` native, non-overlapping disjoint geometry)

##### Soft Shadow Strategy Comparison (RX 9070 WebGPU, Uncapped GPU ms)

| Scenario | 1× Hard DDA | 9× Multi-Sample DDA | **Cached Octahedral PCSS (512×512)** | Speedup vs 9× Multi | CPU/GPU Parity |
| --- | ---: | ---: | ---: | ---: | --- |
| Square Keep — LoS Only (4 viewers) | 0.64 ms | 3.16 ms | **0.84 ms** | **3.8×** | 16/16 (100%) |
| Hex Citadel — LoS Only (4 viewers) | 0.56 ms | 3.49 ms | **0.74 ms** | **4.7×** | 14/14 (100%) |
| Occlusion Gauntlet — LoS Parity | 0.47 ms | 2.46 ms | **0.77 ms** | **3.2×** | 41/41 (100%) |
| Stress Square 48×48×5 — Grid-DDA (8 viewers) | 2.08 ms | 17.39 ms | **2.30 ms** | **7.6×** | 49/49 (100%) |
| Stress Square 48×48×5 — Hybrid (8 viewers + 16 lights) | — | 43.04 ms | **6.13 ms** | **7.0×** | 49/49 (100%) |
| Stress Hex R=16 — 4-Slab Hex DDA (8 viewers) | 2.41 ms | 20.17 ms | **1.69 ms** | **11.9×** | 12/12 (100%) |

##### Full 11-Case Benchmark Suite (Cached Octahedral PCSS, WebGPU)

| Scenario | Grid | Mode | LoS Method | Uncapped GPU (ms) | Draw Calls | CPU/GPU Parity |
| --- | --- | --- | --- | ---: | ---: | --- |
| Square Keep — See-Everything (Diorama) | `square3d` | `see-everything` | `grid-dda` | **0.38** | 19 | 16/16 (100%) |
| Square Keep — LoS Only (4 viewers) | `square3d` | `los-only` | `grid-dda` | **0.84** | 20 | 16/16 (100%) |
| Square Keep — LoS Only (4 viewers) | `square3d` | `los-only` | `cubemap-shadows` | **0.87** | 22 | 16/16 (100%) |
| Square Keep — LoS + 4 Colored Lights | `square3d` | `los-and-lights` | `grid-dda` | **3.03** | 23 | 16/16 (100%) |
| Hex Citadel — LoS Only (4 viewers) | `hex3d` | `los-only` | `grid-dda` | **0.74** | 21 | 14/14 (100%) |
| Occlusion Gauntlet — Edge-Case Torture | `square3d` | `los-only` | `grid-dda` | **0.77** | 15 | 41/41 (100%) |
| Stress Square 48×48×5 (8 viewers) | `square3d` | `los-only` | `grid-dda` | **2.30** | 21 | 49/49 (100%) |
| Stress Square 48×48×5 (16 lights) | `square3d` | `los-and-lights` | `cubemap-shadows` | **2.21** | 22 | 49/49 (100%) |
| Stress Square 48×48×5 (8 viewers + 16 lights) | `square3d` | `los-and-lights` | `grid-dda` | **4.11** | 22 | 49/49 (100%) |
| Stress Square 48×48×5 (8 viewers + 16 lights) | `square3d` | `los-and-lights` | `hybrid` | **6.13** | 22 | 49/49 (100%) |
| Stress Hex R=16 (8 viewers) | `hex3d` | `los-only` | `grid-dda` | **1.69** | 28 | 12/12 (100%) |

> **Cached Octahedral Atlas + Hybrid LoS Architecture:**
> - **Baking:** All 8 observers pack into a single `2048×1024` (4×2 tiles of `512×512`) `RGBA8` `RenderTarget` storing 16-bit analytical Grid-DDA wall-hit distances (`±0.001` world-unit precision across `0..64` units; works on 100% of WebGPU and WebGL2 GPUs without float-RT extensions). The atlas bakes ONCE when an observer moves or a wall changes and costs `0.00 ms` on every camera orbit/pan/zoom frame.
> - **Filtering:** Each fragment skips back-facing observers (`dot(n, eye - pos) < -0.01`, eliminating grazing balcony/ceiling self-shadowing), runs a 5-tap blocker search in 3D tangent space (seam-free across octahedral folds!), and near shadow edges evaluates a 13-tap interleaved-gradient-noise-rotated Vogel-disk PCSS filter whose angular width scales with `(dist - blockerDist) / (blockerDist * dist)`. Only full umbra (`0.0`) is semantic; penumbra (`> 0.0`) is non-semantic.
> - **Hybrid LoS Masking:** Using `MeshPhysicalNodeMaterial`, `Hybrid` mode multiplies `colorNode`, `specularIntensityNode`, and `metalnessNode` by `losVis` (and discards out-of-LoS light fixture crystals), guaranteeing `rgb(0, 0, 0)` pitch-black umbra in unseen rooms while keeping unseen `PointLight`s active in the scene so their light bleed spilling through doorways and around corners into in-LoS texels renders naturally.
> - **WebGPU Device Limit Note for 16 Shadow-Casting Lights (Cubemap / Hybrid):** WebGPU's conservative default `maxSampledTexturesPerShaderStage` / `maxSamplersPerShaderStage` is `16`, which 16 shadow-casting `PointLight`s + occupancy/octahedral textures exceeds. `Sandbox3DEngine` inspects `adapter.limits` before `renderer.init()` and requests up to `32` sampled textures/samplers via `requiredLimits` (RADV supports `48`), while gracefully capping `castShadow` on WebGL2 / strict-16 devices so all 16 lights still illuminate with zero pipeline validation errors.

#### WebGL2 Fallback Backend (`WebGPURenderer({ forceWebGL: true })`)

| Scenario | Grid | Mode | LoS Method | Uncapped GPU (ms) | Draw Calls | CPU/GPU Parity |
| --- | --- | --- | --- | ---: | ---: | --- |
| Square Keep — See-Everything (Diorama) | `square3d` | `see-everything` | `grid-dda` | **1.04** | 17 | 16/16 (100%) |
| Square Keep — LoS Only (4 viewers) | `square3d` | `los-only` | `grid-dda` | **1.05** | 18 | 16/16 (100%) |
| Square Keep — LoS + 4 Colored Lights | `square3d` | `los-and-lights` | `grid-dda` | **1.05** | 21 | 16/16 (100%) |
| Hex Citadel — LoS Only (4 viewers) | `hex3d` | `los-only` | `grid-dda` | **1.04** | 17 | 14/14 (100%) |
| Stress Square 48×48×5 (8 viewers + 16 lights) | `square3d` | `los-and-lights` | `grid-dda` | **2.11** | 20 | 49/49 (100%) |
| Stress Hex R=16 (8 viewers) | `hex3d` | `los-only` | `grid-dda` | **2.08** | 24 | 12/12 (100%) |

### Why Grid-DDA Won Decisively Over Hardware Cubemap Shadows
1. **Semantic correctness:** Cubemap shadows exhibit distance attenuation (far visible rooms fade to dark), self-shadowing unless tokens disable `castShadow`, and shadow-bias light leaks along thin wall seams (`06-square-cubemap` vs. `04-square-los-dda`). Grid-DDA produces razor-sharp architectural edges with zero leaks into sealed vaults and 100% parity with CPU move legality.
2. **Multi-viewer & placed-light scaling:** Cubemap shadows require 6 shadow passes per dynamic light source and quickly hit GPU texture/pass budgets past 3–4 lights. Grid-DDA renders 8 simultaneous viewers + 16 colored shadow-casting lights in a single pass (~20 draw calls total). Note that in the static benchmark above, cubemap shadow maps weren't moving; moving 4–8 tokens simultaneously incurs 24–48 extra shadow passes per frame.
3. **Hex-prism parity at zero extra cost:** The 4-slab Hex-Prism DDA ran at `0.48 ms` on `hex-citadel` and `1.79 ms` on `stress-hex` — virtually identical to `square3d` (`0.49 ms` / `1.65 ms`).
4. **3-Option Lighting Model (`#440`):** Grid-DDA trivially cleanly separates:
   - **Out-of-LoS (Semantic Umbra):** `rgb(0, 0, 0)` — strictly non-movable.
   - **In-LoS, unlit by placed lights (Non-Semantic Penumbra):** Cool muted stylized tint (`~20%` luminance) — clearly readable and movable.
   - **In-LoS, lit by placed lights:** Full colored light accumulation from shadow-tested placed lights.

### Cross-Hardware Validation — Intel Xe (`gen-12lp`) HiDPI Travel Laptop

Tested directly on an ultra-low-power Intel Xe (`gen-12lp`) travel laptop with a HiDPI display on `Stress Hex Fortress` (4 viewers + 16 placed lights, Hybrid):
- **Baseline (2× HiDPI, uncached 512px cubemap shadows):** `60 FPS` in See-Everything, `14 FPS` in See All + Lights, `16 FPS` in LoS Only, **`6 FPS`** in LoS + Lights.
- **With static shadow caching (`pl.shadow.autoUpdate = false`) + `50%` render scale + `256px` shadows + built-in Three.js `FSR1Node` (EASU + RCAS):** jumped from **`6 FPS` → `28 FPS`** in the exact same `Stress Hex` LoS + Lights Hybrid scene — moving a worst-case stress map on an underpowered HiDPI laptop from unusable to usable, with FSR 1 delivering noticeably crisper edges than bilinear upscaling at negligible extra frame cost.

### Extrapolation to RX 570 & Vega Laptop APU (Pending Direct Hardware Run)
Based on shader throughput ratios (RX 9070 vs. RX 570 ~4–5×, vs. Vega 8 APU ~12–15×):
- **Typical dungeon (`square-rooms` / `hex-citadel`, 4 viewers + 4 lights):** `0.76 ms` on RX 9070 → estimated `3–4 ms` on RX 570 (~250 FPS), `9–12 ms` on Vega 8 APU (**>60 FPS**).
- **Worst-case 48×48×5 stress dungeon (8 viewers + 16 lights):** `2.12 ms` on RX 9070 → estimated `9–11 ms` on RX 570 (**>60 FPS**), `25–32 ms` on Vega 8 APU (30–40 FPS; easily kept >60 FPS in production via coarse light-range culling / spatial light binning in Phase 3 `#451` and capping `devicePixelRatio` to `1` on integrated GPUs).

---

## 5. ADR-3: Projection & Foreground Stippling

### Camera & Projection Defaults
- **Confirmed production modes:**
  1. **`diablo-persp` (default):** Narrow-FOV perspective (**32° FOV**, **50° pitch**, rotatable yaw, smooth scroll zoom). Side-by-side testing confirmed 32° perspective preserves crisp architectural readability while making vertical elevation (Y=-1 pits, Y=0 ground, Y=1 balconies, Y=2 decks) immediately legible.
  2. **`top-down`:** Strict overhead projection (`89.2°` pitch) for tactical grid clarity.
- `diablo-ortho` and `free` remain available in `/dev/3d-sandbox` for reference/testing. `Reset View` (`R`) restores default framing, and `PageUp`/`PageDown` (`E`/`Q`) steps the active target `Y` plane.

### Foreground Screen-Door Stippling
- Implemented via a 4×4 ordered Bayer dither threshold in `screenCoordinate.xy` using TSL `Discard(...)`.
- **Locked-in production settings:**
  - **`corridor` (Fixed +50% wider — default):** World-space sightline corridor from camera to `uTargetPos` (`smoothstep(1.72, 3.98, radialDist)`), fading foreground walls/tokens closer than `uTargetPos` while keeping the `Y <= targetY` floor solid.
  - **`y-slice` (selectable helper):** Fades geometry strictly above `targetY + 0.95` (especially effective in `top-down` view).
- `corridor-50` and `depth-plane` remain in `/dev/3d-sandbox` for reference.
- **Invariant:** Stippling is strictly a fragment-display aid; it never modifies the occupancy texture, never reveals out-of-LoS geometry, and never affects move legality.

---

## 6. ADR-4: Stylized Shading & Non-Overlapping 3D Geometry

- **Default builder look (`diorama`):** Warm off-axis directional key (`normalize(0.52, 0.80, 0.30)`) + cool opposite fill (`normalize(-0.62, 0.45, -0.64)`) + sky/ground hemisphere + face-orientation contrast (horizontal floors > X-facing walls > Z-facing walls) + subtle wall-base crease AO + crisp beveled edge & wall-top highlights.
- **Alternative TSL style presets validated in sandbox:**
  - **`luminous` (Reverse-AO / Glowing Rim):** Deep charcoal interior faces with luminous cyan/gold outer seams and wall caps — dramatic "3D tabletop hologram / Star Trek 3D chess" readability against a dark void.
  - **`toon` (Cel / Ink-Edge):** 3-band quantized diffuse + dark ink outlines along UV borders and Fresnel silhouettes.

### Why Overlapping Boxes & Pure 45° Bevels Fail in 3D — and the Disjoint Decomposition
- **Overlapping boxes** (extending wall widths by `+t`) z-fight along coplanar top/bottom caps and show crossed-over geometry when zoomed in.
- **Pure 45° beveled frusta** (the 2D Wall & Shadow trick lifted to 3D) avoid overlap when all 3 faces meet at a corner, but taper freestanding wall tops down to knife-edges and leave 90° V-notches on the outside of L-corners.
- **Chosen solution (`was-web/src/models/three3d/geometryBuilder3d.ts`):** Partition the thickened face skeleton (`t = 0.08`, half-thickness `h = 0.04`) into **strictly disjoint** panels, edge beams, and corner joints:
  - **`square3d` (Cartesian `J/I` Partition):** Partition each axis into joint intervals `J_k = [k-h, k+h]` and interior intervals `I_k = (k+h, k+1-h)`:
    - Wall & floor panels (`J×I×I`, `I×J×I`, `I×I×J`, inset to `1 - t = 0.92`).
    - Edge beams (`J×J×I`, `J×I×J`, `I×J×J`) emitted whenever `>= 1` of the 4 incident faces exists (covers all **15 non-empty subsets** per vertical or horizontal edge: end cap, straight seam, L-corner, T-junction, +-cross, floor/wall seam).
    - 3D corner cubes (`J×J×J`, `t × t × t`) emitted whenever `>= 1` of the **12 incident faces** (8 vertical walls + 4 floors) exists (covers all **4,095 non-empty 3D corner arrangements**).
  - **`hex3d` (Inset Hex + Equilateral-Triangle Vertex Prisms):**
    - Inset vertical hex wall panels of width `W_hex = (1 - t) / √3` and height `1 - t`, and inset pointy-top hex floor tiles of radius `R' = (1 - t) / √3` and thickness `t`.
    - Horizontal hex-edge beams (`W_hex × t × t`) emitted whenever `>= 1` of the 4 incident faces exists (all **15 non-empty subsets**).
    - Exact **equilateral-triangle prisms** (`CylinderGeometry(t / √3, t / √3, h, 3)`) at both canonical hex vertex sublattices (`V_A` yaw `0`, `V_B` yaw `π`): flat side width equals `t`, apothem equals `h / √3`, meeting all 3 incident 120° walls and 3 hex floors flush to machine precision. Covers all **7 non-empty vertical-vertex wall subsets** and all **511 non-empty 3D hex corner subsets** (6 walls + 3 floors).
  - **Y-Level Semantic Isolation (`Y = vy` Half-Slab Split):** Every horizontal edge beam and 3D corner joint at elevation `vy` splits into an upper half (`[vy, vy+h]`, seeing only walls at `y = vy` and floors at `vy`) and a lower half (`[vy-h, vy]`, seeing only walls at `y = vy-1` and floors at `vy`), merging into a single `t`-thick piece whenever both halves share the same bucket & color. This guarantees vertical walls on a lower level NEVER reveal themselves on the floor above, and walls above NEVER reveal themselves on the ceiling underside below.
  - **Result:** Independently audited via full 3D Separating Axis Theorem (SAT) across all 5 sandbox scenes (40,000+ polyhedra) and 100%-dense 3D cages for both `square3d` and `hex3d`, proving **0 interior overlaps** and **0 seam gaps** (including translucent `occupancy === 2` wall frames and flat-shaded non-indexed `CylinderGeometry` hex normals), covered by `was-web/unit/three3dJoints.test.ts` and rendered in ~20 instanced draw calls total.
- **Cubemap Shadow Tuning & Static Caching (Hybrid & Cubemap Shadows):** Because Three.js r188 `WebGPURenderer` uses a non-linear perspective `CubeDepthTexture` for `PointLight` shadows, `PointLight` shadow cameras are tuned to `near = 0.16`, `far = 22`, `bias = -0.00012`, `normalBias = 0.005`, and selectable `512×512` / `256×256` maps — preventing quadratic Peter-Panning shadow detachment past `0.08`-thick walls while feeding full stylized PBR albedo (`diorama` / `toon` / `luminous` / `clay`) through `colorNode` in both `cubemap-shadows` and `hybrid` (including `see-everything-lights` builder preview). Every `PointLight` sets `pl.shadow.autoUpdate = false` and flags `pl.shadow.needsUpdate = true` only when its position, range, map size, or scene geometry changes, eliminating per-frame shadow-map passes during camera orbit/pan/zoom.
- **Render Scale & Built-In FSR 1 Upscaling (HiDPI / Integrated GPUs):** `/dev/3d-sandbox` supports selectable render scale (`Native HiDPI`, `100% (1× DPR)`, `75%`, `50%`) paired with either zero-overhead **Bilinear** upscaling or Three.js r188's built-in AMD FidelityFX **FSR 1.0** (`FSR1Node` EASU + RCAS with `denoise=true`) via `RenderPipeline`, while DOM/SVG circular token portraits and HUD stay crisp at native HiDPI resolution.

---

## 7. ADR-5: Token `.glb` Asset & `AnchorSphere` Contract

- Production 3D token silhouettes use standard **glTF 2.0 binary (`.glb`)** files authored in Blender (verified with `was-web/src/models/three3d/assets/token-pawn.glb` loaded via `GLTFLoader`).
- **Required node contract:** Every token `.glb` includes a mesh node named **`AnchorSphere`** positioned where the token's circular portrait belongs.
- On load, the token loader computes `AnchorSphere`'s local bounding sphere (`center`, `radius`) and scales it by the token's `size` (`1 | 2 | 3 | 4`).
- Each frame, the renderer projects `AnchorSphere`'s world center and edge radius to screen coordinates and renders the circular token portrait cutout directly over it — gated by semantic LoS at `anchorWorldCenter` so out-of-LoS enemy portraits are never leaked.
- **Footprints & vertical height:** A token of `size` occupies `size` vertical cells (`y..y+size-1`). Sizes `1` and `3` are cell-anchored; sizes `2` and `4` are vertex-anchored (no left/right handedness). Placement rejects any interior vertical wall OR interior horizontal floor/ceiling intersection.

---

## 8. Running Cross-Hardware Benchmarks (RX 570 / Vega APU / Windows / Linux)

To test the exact same 11-case benchmark suite and visual presets on another machine (e.g., an RX 570 PC) without running PostgreSQL or the Hono API server:

```bash
cd was-web

# Option A: Dev server
npm run dev:vite
# Open http://localhost:5000/dev/3d-sandbox

# Option B: Standalone static preview bundle (copy was-web/build/ to any test machine!)
VITE_ENABLE_3D_SANDBOX=true npm run build
npm run preview -- --host
# Open http://<host>:4173/dev/3d-sandbox
```

Inside `/dev/3d-sandbox`:
1. Click **Run Full Benchmark Matrix (11 Cases)** to capture real GPU burst timings, VSync FPS, draw calls, and CPU/GPU DDA parity.
2. Click **Copy Markdown** or **Download JSON** to record results for comparison against the RX 9070 baseline above.
3. Toggle **WebGPU** vs. **WebGL2 Fallback** to verify compatibility on older drivers.
---

## 9. Implementation Gotchas & Hard-Won Lessons (Three.js r188 WebGPU + TSL)

Documented here (and distilled into `.agents/rules/three-3d.md`) so Phases 1–4 never have to re-derive these non-obvious traps:

1. **WGSL Uniformity Inside TSL `Loop(...)`:** Any `texture(...)` call inside a TSL `Loop(...)` that contains a fragment-dependent early `Break()` MUST append `.level(float(0.0))` (compiling to `textureSampleLevel` in WGSL and `textureLod` in GLSL). Plain `textureSample` fails WGSL uniformity validation with a cryptic pipeline error.
2. **TSL Nested-Loop Variable Shadowing (`var i`):** Three.js TSL inlines helper `Fn` bodies and reuses loop index names (`var i`). Whenever an outer `Loop(..., ({ i }) => ...)` invokes a helper that contains an inner `Loop(...)`, materialize every outer loop-indexed value *before* calling the helper (e.g., `const eye = uViewerPos.element(i).toVar(); const idxF = float(i).toVar();`).
3. **RenderTarget V-Flip (`PlaneGeometry` vs `texture()`):** On both WebGPU and WebGL2 in Three.js r188, sampling a `RenderTarget` texture via `texture(rt.texture, uv)` has V inverted relative to `PlaneGeometry`'s `uv().y`. Baking offscreen atlases must use `bakerV = float(1.0).sub(uv().y)` to align 1:1 with lookups.
4. **`MeshBasicNodeMaterial` Auto-Multiplies `instanceColor`:** Do NOT repurpose `InstancedMesh.setColorAt(...)` / `instanceColor` to pack custom per-instance shader data (like CPU parity booleans) on `MeshBasicNodeMaterial`, because Three.js automatically multiplies `colorNode` by `instanceColor`. Use dedicated `InstancedBufferAttribute`s read via `attribute('aName', 'float' | 'vec3')`.
5. **Deterministic CPU/GPU DDA Parity (`DDA_ORIGIN_BIAS` + `2×2` Quad Tie-Breaker):** Exact 30°/45°/90° grid-aligned rays between cell centers ride coplanar with walls, causing CPU `float64` and GPU `float32` to tie-break opposite sides. Sharing `DDA_ORIGIN_BIAS = (0.0017, 0.0011, 0.0023)` identically on CPU and GPU fixes direct DDA parity to 100%; for cached `512×512` octahedral lookups, checking the `2×2` texel quad (`minHitDist` / `maxHitDist`) and falling back to analytical `traceDdaVisible` only on the `<0.5%` silhouette-straddling rays (or `dist >= OCT_MAX_DIST`) guarantees 100% parity (1,056/1,056 across 40 configs).
6. **WebGPU `PointLight` Limits, Non-Linear Shadow Bias & Per-Light Shadow Caching:**
   - WebGPU defaults `maxSampledTexturesPerShaderStage` and `maxSamplersPerShaderStage` to `16`. Inspect `adapter.limits` and pass `requiredLimits` (up to `32`) into `new WebGPURenderer(...)` so 16 shadow-casting `PointLight`s + occupancy/octahedral textures compile cleanly, while gracefully capping `castShadow` on strict-16 WebGL2 drivers.
   - Three.js r188 `PointShadowNode` uses a **non-linear perspective `CubeDepthTexture`**. Legacy WebGL shadow bias (`-0.0025`, `normalBias = 0.03`) causes quadratic Peter-Panning shadow detachment past `0.08`-thick walls starting at `d ≈ 2.5` cells. Use `near = 0.16`, `bias = -0.00012`, `normalBias = 0.005` (`512×512` or `256×256`).
   - Three.js r188 `ShadowBaseNode.updateBefore` checks **`pl.shadow.autoUpdate`** per-light (NOT `renderer.shadowMap.autoUpdate`)! Always set `pl.shadow.autoUpdate = false` on static/semi-static lights and flag `pl.shadow.needsUpdate = true` only when a light or wall actually changes.
7. **Hybrid Out-of-LoS Specular/Metallic Leakage:** On `MeshPhysicalNodeMaterial`, masking only `colorNode` by `losVis` still allows unseen `PointLight`s to produce dielectric specular reflections inside dark rooms. Multiply `colorNode`, `specularIntensityNode`, **and** `metalnessNode` by the same `losVis` mask (and `Discard` out-of-LoS light fixture meshes), sharing a single `sharedLosVis` node so Hybrid never evaluates Octahedral PCSS twice per fragment.
8. **Hex Prism Flat Normals & `fract(y)` Top-Cap Shimmer:**
   - `THREE.CylinderGeometry(..., 3)` and `(..., 6)` generate smooth radial vertex normals (`±60°` / `±30°` error across flat faces). Convert to `.toNonIndexed()` + `computeVertexNormals()` so hex joints match adjacent flat `BoxGeometry` panels seamlessly.
   - Never apply raw `fract(positionWorld.y)` to horizontal wall caps sitting at exact integer `Y = 1.0, 2.0` (floating-point rasterization flickers across `0.999999` vs `0.000001`, looking like z-fighting). Anchor vertical base crease at `fract(positionWorld.y - 0.04)` and multiply by `1.0 - abs(n.y)`.
9. **Async WebGPU Teardown Fencing:** Switching backends or unmounting while `readRenderTargetPixelsAsync` is in flight triggers WebGPU `AbortError`. Track a monotonic `_rendererGen` counter and `await` any pending readback before calling `renderer.dispose()`.
10. **Three.js `0.188` Built-In Upscaling (`FSR1Node`):** `three/addons/tsl/display/FSR1Node.js` (`fsr1(scenePass.getTextureNode(), 0.25, true)`) works natively with `RenderPipeline` + `pass(scene, camera)` (which inherits `renderer.samples` MSAA automatically) on both WebGPU and WebGL2 — enable `denoise = true` so Bayer 4×4 stipple dots aren't over-sharpened.

---

## 10. Automated CI GPU Verification (`test:3d-gpu`)

`was-web/smoke-3d/` runs a standalone Playwright Chromium functional suite (`npm run test:3d-gpu`) against an isolated Vite dev server on port `4181`, keeping the default production bundle (`build/`) and `npm run test:smoke` completely untouched. In GitHub Actions CI (`ubuntu-latest`, no hardware GPU), Chromium automatically runs WebGPU via **SwiftShader Vulkan** and WebGL2 via **ANGLE SwiftShader**, pinning:
- Zero WGSL/GLSL shader compile or console/page errors on both WebGPU and WebGL2,
- 100% CPU-vs-GPU Grid-DDA parity across `square3d` and `hex3d` scenes (`octahedral-pcss` + `dda-1x`),
- Clean rendering across `See All + Lights`, `LoS + Lights`, `FSR 1`, and camera/stipple transitions.
