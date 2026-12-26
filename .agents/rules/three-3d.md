---
trigger: glob
globs: "**/was-web/src/models/three3d/**,**/was-web/src/components/map3d/**,**/was-web/src/Map3D*.tsx"
description: Architecture, Three.js WebGPU/TSL, coordinate, and GPU resource rules for 3D maps (#440)
---

# 3D Maps Rendering & Three.js Rules

## Isolation from the 2D Renderer

- The 3D renderer is completely separate from the 2D `WebGLRenderer` stack.
- **Do not import** from `src/models/three/` (the 2D ortho renderer) inside 3D map code. Shared math/types belong in `@wallandshadow/shared`.
- Never share a `THREE.WebGLRenderer` instance with `WebGPURenderer`.

## WebGPU & TSL (Three Shading Language)

- Use `WebGPURenderer` (`three/webgpu`) and TSL (`three/tsl`) for all 3D materials and custom shaders. Do not introduce legacy GLSL `ShaderMaterial` or `onBeforeCompile` hacks.
- **Verify TSL APIs against the installed package first:** Three.js TSL APIs evolve rapidly across minor releases. Before writing non-trivial TSL node graphs, check the installed declarations in `was-web/node_modules/@types/three` and `was-web/node_modules/three/tsl` (or `build/three.tsl.js`) rather than guessing symbol names.
- Always `await renderer.init()` before the first render, guard teardown against unmount racing with async `init()`, and fence/await any in-flight `readRenderTargetPixelsAsync` before `renderer.dispose()` (prevents WebGPU `AbortError`).
- **WGSL loop uniformity:** Texture lookups inside TSL `Loop(...)` blocks with fragment-dependent `Break()` MUST use `.level(float(0.0))` (`textureSampleLevel`).
- **TSL nested-loop variable shadowing:** Helper `Fn`s inline and share loop counter names (`var i`). Always `.toVar()` outer loop-indexed uniforms (`uViewerPos.element(i).toVar()`, `float(i).toVar()`) before entering any inner loop.
- **RenderTarget V-flip:** `PlaneGeometry` `uv().y` is inverted relative to `texture(rt.texture, uv)` on both WebGPU and WebGL2 — use `bakerV = float(1.0).sub(uv().y)` when baking offscreen atlases.
- **`MeshBasicNodeMaterial` + `instanceColor`:** Never pack custom per-instance shader data into `instanceColor` (it auto-multiplies `colorNode`); use dedicated `InstancedBufferAttribute`s.
- **WebGPU `PointLight` shadows & caching:** Inspect `adapter.limits` and request `requiredLimits` (up to `32` sampled textures/samplers) for multi-light cubemaps; use tiny non-linear perspective depth bias (`near = 0.16`, `bias = -0.00012`, `normalBias = 0.005`); and set **`pl.shadow.autoUpdate = false`** per-light (r188 `ShadowBaseNode` checks `pl.shadow.autoUpdate`, not `renderer.shadowMap.autoUpdate`), flagging `pl.shadow.needsUpdate = true` only when a light or wall changes.
- **Hybrid umbra masking:** On `MeshPhysicalNodeMaterial`, mask `colorNode`, `specularIntensityNode`, **and** `metalnessNode` by `losVis` (sharing a single `sharedLosVis` node so soft LoS is evaluated once per fragment), and `Discard` out-of-LoS light fixtures.
- **Built-in FSR 1:** Three.js `0.188+` ships `FSR1Node` (`three/addons/tsl/display/FSR1Node.js`) — pair with `RenderPipeline` + `pass(scene, camera)` + `denoise = true` when upscaling below native HiDPI.

## Coordinate System & Geometry Conventions

- Use **Three.js Y-up right-handed coordinates `(x, y, z)`**:
  - `Y` is vertical elevation (`y = 0` is the default infinite ground floor plane).
  - `X` and `Z` span the horizontal plane for both `3D Square` (cubes) and `3D Hex` (hexagonal prisms with hexagonal horizontal floors).
- Reuse `BufferGeometry` and prefer `InstancedMesh` for walls, floors, grid overlays, decals, and light fixtures.
- **Zero-overlap disjoint geometry (`geometryBuilder3d.ts`):** Partition walls, floors, edge beams, and 3D corners into strictly disjoint panels + edge strips + corner joints (Cartesian `J/I` for `square3d`; inset hex + equilateral-triangle prisms `r = t/√3` for `hex3d`) with **`Y = vy` half-slab level isolation** so lower walls never reveal themselves on upper floors and upper walls never reveal themselves on lower ceilings.
- **Flat normals & top-cap shading:** Always convert 3-sided/6-sided hex `CylinderGeometry` to `.toNonIndexed()` + `computeVertexNormals()` for flat face normals, and never apply raw `fract(positionWorld.y)` on horizontal wall top caps at integer `Y` (anchor at `y - HALF_THICKNESS` and weight by `1 - |n.y|`).

## GPU Resource Management

- Every allocated `BufferGeometry`, `Material`, `Texture`, `RenderTarget`, `StorageBufferAttribute`, and `InstancedMesh` must have a single clear owner and be disposed via `.dispose()` on cleanup/unmount.
- Never allocate `THREE.Vector3`, `THREE.Matrix4`, `THREE.Quaternion`, or `THREE.Color` inside per-frame render or pointer-move loops — reuse module/class scratch instances.

## Semantic Line-of-Sight Invariant

- Visual rendering tiers (Cached Octahedral PCSS + Hybrid, Grid-DDA, or any future hardware-RT enhancement) must **never** diverge on semantic move-legality checks.
- Share `DDA_ORIGIN_BIAS = (0.0017, 0.0011, 0.0023)` identically between CPU `gridDda3d.ts` and GPU TSL shaders (plus the `2×2` octahedral texel-quad analytical silhouette tie-breaker) to maintain 100% CPU-vs-GPU parity on 30°/45°/90° grazing rays.
- Foreground stipple/dither fading (screen-door transparency for walls/tokens closer to the camera than the target cell) is strictly a visibility aid and must never leak hidden/out-of-LoS geometry or alter move legality.
- See `docs/architecture/3d-maps.md` (Section 9) for the full Three.js r188 WebGPU/TSL implementation lessons playbook.
