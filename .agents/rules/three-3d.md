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
- Always `await renderer.init()` before the first render, and guard teardown against unmount racing with async `init()`.

## Coordinate System & Geometry Conventions

- Use **Three.js Y-up right-handed coordinates `(x, y, z)`**:
  - `Y` is vertical elevation (`y = 0` is the default infinite ground floor plane).
  - `X` and `Z` span the horizontal plane for both `3D Square` (cubes) and `3D Hex` (hexagonal prisms with hexagonal horizontal floors).
- Reuse `BufferGeometry` and prefer `InstancedMesh` for walls, floors, grid overlays, decals, and light fixtures.
- Basic walls and floors must snap cleanly at junctions without z-fighting or bespoke corner-joint combinatorics.

## GPU Resource Management

- Every allocated `BufferGeometry`, `Material`, `Texture`, `RenderTarget`, `StorageBufferAttribute`, and `InstancedMesh` must have a single clear owner and be disposed via `.dispose()` on cleanup/unmount.
- Never allocate `THREE.Vector3`, `THREE.Matrix4`, `THREE.Quaternion`, or `THREE.Color` inside per-frame render or pointer-move loops — reuse module/class scratch instances.

## Semantic Line-of-Sight Invariant

- Visual rendering tiers (e.g. compatibility Grid-DDA vs. any future hardware-RT enhancement) must **never** diverge on semantic move-legality checks.
- Foreground stipple/dither fading (screen-door transparency for walls/tokens closer to the camera than the target cell) is strictly a visibility aid and must never leak hidden/out-of-LoS geometry or alter move legality.
