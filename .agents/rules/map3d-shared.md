---
trigger: glob
globs: "**/was-web/packages/shared/src/**,**/was-web/server/src/**"
description: Data model, coordinate, and server-side isolation rules for 3D maps (#440)
---

# 3D Maps Shared & Server Data Rules

## Strict Isolation from 2D Maps

- **Never mutate or overload 2D `Change`, `GridCoord`, `IToken`, or `SimpleChangeTracker` to carry 3D data.**
- Define 3D map types, coordinates, change unions (`Change3D`), and `SimpleChangeTracker3D` in dedicated modules within `@wallandshadow/shared`.
- Dispatch server-side map creation, validation, cloning, sprite reconciliation, and consolidation cleanly via `is3DMapType(map.ty)` (`square3d` / `hex3d`) so 2D maps (`square` / `hex`) have zero behaviour changes.

## 3D Domain Invariants

- **Coordinates:** Y-up integer grid `GridCoord3D = { x, y, z }`.
- **Unified faces:** Vertical walls and horizontal floors/ceilings are both canonical cell faces (`3` owned faces per cube cell, `4` owned faces per hex-prism cell).
- **Default Y=0 floor:** When `defaultFloor` is enabled on a map, Y=0 horizontal faces exist implicitly; builders create explicit **holes** (`absent` overrides) rather than adding every ground tile. Keep the representation extensible for potential future default-plane presets.
- **Tokens (sizes `1 | 2 | 3 | 4`, no handedness):**
  - Sizes `1` and `3` anchor on a cell (`{ kind: 'cell', x, y, z }`).
  - Sizes `2` and `4` anchor on a vertex (`{ kind: 'vertex', x, y, z, v }`). Do not carry over 2D hex `left`/`right` handedness.
  - A token of size `s` occupies `s` vertical layers (`y` through `y + s - 1`) and must not clip into any interior vertical wall or horizontal floor/ceiling within its 3D footprint.
- **Map notes:** Both cell-pinned notes (`GridCoord3D`) and token notes are supported in 3D.
- **Non-features:** Do not add map images or 2D painted areas to `Change3D`, and do not build 2D-to-3D map conversion paths.

## Validation & Persistence

- Validate all 3D change payloads at route and WebSocket boundaries before persisting to `map_changes`.
- Keep client and server `SimpleChangeTracker3D` rules identical by running the same `@wallandshadow/shared` implementation on both sides.
- After modifying `was-web/server/src/db/schema.ts`, push to both dev and test databases (`npm run db:push && npm run db:push:test` from `was-web/server/`) and generate a Drizzle migration when ready.
