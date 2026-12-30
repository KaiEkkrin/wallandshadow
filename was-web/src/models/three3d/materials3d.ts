import * as THREE from 'three';
import {
  MeshBasicNodeMaterial,
  MeshPhysicalNodeMaterial,
  Node,
  UniformNode,
} from 'three/webgpu';
import {
  Break,
  Discard,
  Fn,
  If,
  Loop,
  abs,
  attribute,
  cameraPosition,
  clamp,
  cos,
  cross,
  dot,
  float,
  floor,
  fract,
  instanceColor,
  int,
  length,
  max,
  min,
  mix,
  mod,
  normalize,
  normalWorld,
  positionWorld,
  pow,
  screenCoordinate,
  select,
  sin,
  smoothstep,
  texture,
  uniform,
  uniformArray,
  uv,
  vec2,
  vec3,
  vec4,
  viewportUV,
} from 'three/tsl';

import {
  HALF_SQRT3,
  HEX_APOTHEM,
  INV_SQRT3,
} from './grid3d';
import {
  DDA_ORIGIN_BIAS_X,
  DDA_ORIGIN_BIAS_Y,
  DDA_ORIGIN_BIAS_Z,
  ENABLE_UPPER_LEDGE_FLOOR_VISIBILITY,
  MAX_DDA_STEPS,
  MAX_SOFT_SAMPLES,
  SOFT_LOS_OFFSETS,
} from './gridDda3d';
import {
  OCT_ATLAS_COLS,
  OCT_ATLAS_HEIGHT,
  OCT_ATLAS_ROWS,
  OCT_ATLAS_WIDTH,
  OCT_MAX_DIST,
  OCT_TILE_SIZE,
} from './octahedral3d';
import { OccupancyGrid3D } from './occupancyGrid3d';
import { LightingMode, LosMethod, SoftLosMode, StippleMode, StylizedMode } from './types';

export {
  OCT_ATLAS_COLS,
  OCT_ATLAS_HEIGHT,
  OCT_ATLAS_ROWS,
  OCT_ATLAS_WIDTH,
  OCT_MAX_DIST,
  OCT_TILE_SIZE,
};

export const MAX_VIEWERS = 8;
export const MAX_LIGHTS = 16;

// 13-tap 2D Vogel disk offsets (unit radius <= 1.0) for IGN-rotated hybrid boundary analytical DDA
const HYBRID_DDA_TAP_COUNT = 13;
const VOGEL_DISK_HYBRID: readonly (readonly [number, number])[] = Array.from(
  { length: HYBRID_DDA_TAP_COUNT },
  (_, idx) => {
    if (idx === 0) return [0, 0] as const;
    const r = Math.sqrt((idx + 0.5) / HYBRID_DDA_TAP_COUNT);
    const theta = idx * 2.399963229728653; // golden angle
    return [Math.cos(theta) * r, Math.sin(theta) * r] as const;
  }
);

// Physical observer eye radius (world units) for hybrid boundary soft shadows.
// Strictly smaller than both horizontal (0.50) and vertical (0.35) cell clearances so no
// eye-disk sample ever crosses an adjacent wall or floor plane.
const HYBRID_EYE_RADIUS = 0.045;
// Conservative inner & outer octahedral guard-probe angles (radians):
// - Inner ring (~2.5-3 octahedral texels) catches all mid/distant wall silhouettes.
// - Outer ring (>= HYBRID_EYE_RADIUS / 0.45 + 0.01) catches wide penumbrae from close doorway jambs.
const HYBRID_INNER_PROBE_ANG = 0.016;
const HYBRID_OUTER_PROBE_ANG = 0.11;

type FloatNode = Node<'float'>;
type Vec3Node = Node<'vec3'>;

export interface SandboxShaderUniforms {
  uGridMin: UniformNode<'vec3', THREE.Vector3>;
  uGridSize: UniformNode<'vec3', THREE.Vector3>;
  uGridType: UniformNode<'float', number>;
  uDefaultFloor: UniformNode<'float', number>;
  uViewerCount: UniformNode<'float', number>;
  uViewerPos: ReturnType<typeof uniformArray<'vec3'>>;
  uLightCount: UniformNode<'float', number>;
  uLightPos: ReturnType<typeof uniformArray<'vec3'>>;
  uLightColorRadius: ReturnType<typeof uniformArray<'vec4'>>;
  uStyleMode: UniformNode<'float', number>;
  uLightingMode: UniformNode<'float', number>;
  uLosMethod: UniformNode<'float', number>;
  /** 0 = Cached Octahedral Grid-DDA PCSS, 1 = 1x Hard DDA, 5 = 5x Multi-Sample DDA, 9 = 9x Multi-Sample DDA */
  uSoftMode: UniformNode<'float', number>;
  uSoftOffsets: ReturnType<typeof uniformArray<'vec3'>>;
  uVogelDisk: ReturnType<typeof uniformArray<'vec2'>>;
  uStippleMode: UniformNode<'float', number>;
  /** Scales fixed-world corridor stipple cone radii (default `1.0`). */
  uStippleWidth: UniformNode<'float', number>;
  /** Minimum brightness floor for out-of-LoS geometry (`0.0` pitch black, `0.25` owner preview). */
  uLosDimFloor: UniformNode<'float', number>;
  uTargetPos: UniformNode<'vec3', THREE.Vector3>;
  uCameraForward: UniformNode<'vec3', THREE.Vector3>;
  uOccTex: THREE.DataTexture;
  uOctAtlasTex: THREE.Texture;
}

export function softLosModeToUniform(mode: SoftLosMode): number {
  if (mode === 'octahedral-pcss') return 0;
  if (mode === 'dda-1x') return 1;
  if (mode === 'dda-5x') return 5;
  return 9;
}

export function softLosModeToCpuSamples(mode: SoftLosMode): number {
  if (mode === 'dda-5x') return 5;
  if (mode === 'dda-9x') return 9;
  // Both 'octahedral-pcss' and 'dda-1x' use exact center-ray semantic parity on CPU
  return 1;
}

export function styleModeToIndex(mode: StylizedMode): number {
  if (mode === 'diorama') return 0;
  if (mode === 'toon') return 1;
  if (mode === 'luminous') return 2;
  return 3;
}

export function lightingModeToIndex(mode: LightingMode): number {
  if (mode === 'see-everything') return 0;
  if (mode === 'see-everything-lights') return 1;
  if (mode === 'los-only') return 2;
  return 3;
}

export function losMethodToIndex(method: LosMethod): number {
  if (method === 'grid-dda') return 0;
  if (method === 'cubemap-shadows') return 1;
  return 2;
}

export function stippleModeToIndex(mode: StippleMode): number {
  if (mode === 'off') return 0;
  if (mode === 'corridor') return 1;
  if (mode === 'corridor-50') return 2;
  if (mode === 'depth-plane') return 3;
  return 4;
}

export function createSandboxUniforms(
  grid: OccupancyGrid3D,
  octAtlasTex: THREE.Texture
): SandboxShaderUniforms {
  const viewerVecs = Array.from({ length: MAX_VIEWERS }, () => new THREE.Vector3());
  const lightPosVecs = Array.from({ length: MAX_LIGHTS }, () => new THREE.Vector3());
  const lightColVecs = Array.from({ length: MAX_LIGHTS }, () => new THREE.Vector4(1, 1, 1, 8));
  const softOffsetVecs = SOFT_LOS_OFFSETS.map(([x, y, z]) => new THREE.Vector3(x, y, z));
  const vogelVecs = VOGEL_DISK_HYBRID.map(([x, y]) => new THREE.Vector2(x, y));

  return {
    uGridMin: uniform(new THREE.Vector3(grid.minX, grid.minY, grid.minZ)),
    uGridSize: uniform(new THREE.Vector3(grid.sizeX, grid.sizeY, grid.sizeZ)),
    uGridType: uniform(grid.gridType === 'hex3d' ? 1 : 0),
    uDefaultFloor: uniform(grid.defaultFloor ? 1 : 0),
    uViewerCount: uniform(1),
    uViewerPos: uniformArray(viewerVecs, 'vec3'),
    uLightCount: uniform(0),
    uLightPos: uniformArray(lightPosVecs, 'vec3'),
    uLightColorRadius: uniformArray(lightColVecs, 'vec4'),
    uStyleMode: uniform(0),
    uLightingMode: uniform(0),
    uLosMethod: uniform(0),
    uSoftMode: uniform(0),
    uSoftOffsets: uniformArray(softOffsetVecs, 'vec3'),
    uVogelDisk: uniformArray(vogelVecs, 'vec2'),
    uStippleMode: uniform(1),
    uStippleWidth: uniform(1.0),
    uLosDimFloor: uniform(0.0),
    uTargetPos: uniform(new THREE.Vector3(0.5, 0.5, 0.5)),
    uCameraForward: uniform(new THREE.Vector3(0, -0.7, -0.7).normalize()),
    uOccTex: grid.getTexture(),
    uOctAtlasTex: octAtlasTex,
  };
}

/**
 * Creates a TSL material suite for a scene's occupancy grid:
 * - `wallMaterial`, `floorMaterial`, `translucentWallMaterial`
 * - `parityOverlayMaterial` (3D spheres highlighting CPU vs GPU DDA agreement)
 * - `createParityReadbackMaterial` (offscreen RenderTarget GPU DDA probe)
 * - `createTokenMaterial` (miniature pieces with same LoS, lights & stippling)
 *
 * Uses `.level(float(0))` on every texture sample inside loops so WebGPU WGSL
 * uniformity validation passes strictly AND WebGL2 fallback compiles identically.
 */
export function createSandboxMaterialBundle(uniforms: SandboxShaderUniforms): {
  wallMaterial: MeshPhysicalNodeMaterial;
  floorMaterial: MeshPhysicalNodeMaterial;
  wallJointMaterial: MeshPhysicalNodeMaterial;
  floorJointMaterial: MeshPhysicalNodeMaterial;
  translucentWallMaterial: MeshPhysicalNodeMaterial;
  lightFixtureMaterial: MeshBasicNodeMaterial;
  octahedralBakerMaterial: MeshBasicNodeMaterial;
  parityOverlayMaterial: MeshBasicNodeMaterial;
  createParityReadbackMaterial: (probePositionsTex: THREE.DataTexture) => MeshBasicNodeMaterial;
  createTokenMaterial: (baseHex: string) => MeshPhysicalNodeMaterial;
  dispose: () => void;
} {
  const {
    uGridMin,
    uGridSize,
    uGridType,
    uDefaultFloor,
    uViewerCount,
    uViewerPos,
    uLightCount,
    uLightPos,
    uLightColorRadius,
    uStyleMode,
    uLightingMode,
    uLosMethod,
    uSoftMode,
    uSoftOffsets,
    uVogelDisk,
    uStippleMode,
    uStippleWidth,
    uLosDimFloor,
    uTargetPos,
    uCameraForward,
    uOccTex,
    uOctAtlasTex,
  } = uniforms;

  const occTexNode = texture(uOccTex);
  const mipZero = float(0.0);

  // Sample 2-bit face occupancy for cell (cx, cy, cz) and channel index (0=f0, 1=f1, 2=f2, 3=floor).
  // Returns 1.0 if solid (blocks sight), 0.0 if empty or translucent (occupancy == 2).
  const sampleBlocksSight = Fn(([cx, cy, cz, chIdx]: [FloatNode, FloatNode, FloatNode, FloatNode]) => {
    const lx = cx.sub(uGridMin.x);
    const ly = cy.sub(uGridMin.y);
    const lz = cz.sub(uGridMin.z);

    const outOfBounds = lx
      .lessThan(0.0)
      .or(lx.greaterThanEqual(uGridSize.x))
      .or(ly.lessThan(0.0))
      .or(ly.greaterThanEqual(uGridSize.y))
      .or(lz.lessThan(0.0))
      .or(lz.greaterThanEqual(uGridSize.z));

    const result = float(0.0).toVar();

    If(outOfBounds, () => {
      // Infinite default floor at Y=0 outside explicit grid bounds
      const isDefaultY0Floor = chIdx
        .greaterThan(2.5)
        .and(uDefaultFloor.greaterThan(0.5))
        .and(abs(cy).lessThan(0.5));
      result.assign(select(isDefaultY0Floor, float(1.0), float(0.0)));
    }).Else(() => {
      const u = lx.add(0.5).div(uGridSize.x);
      const ty = ly.mul(uGridSize.z).add(lz);
      const v = ty.add(0.5).div(uGridSize.y.mul(uGridSize.z));
      const texel = occTexNode.sample(vec2(u, v)).level(mipZero);

      const chVal = select(
        chIdx.lessThan(0.5),
        texel.x,
        select(
          chIdx.lessThan(1.5),
          texel.y,
          select(chIdx.lessThan(2.5), texel.z, texel.w)
        )
      );

      // Encoded values: 0 -> 0.0 (empty), 1 -> ~0.5 (solid), 2 -> 1.0 (translucent)
      const decoded = floor(chVal.mul(2.0).add(0.5));
      result.assign(select(abs(decoded.sub(1.0)).lessThan(0.25), float(1.0), float(0.0)));
    });

    return result;
  });

  // Analytical 3D Grid-DDA hit-distance tracer along unit ray `dir` from `rawOrigin` up to `maxDist`.
  // Returns vec2(hitDist, completed):
  // - Hit solid face at t < maxT: vec2(t, 0.0)
  // - Reached maxT unobstructed within MAX_DDA_STEPS: vec2(maxT, 1.0)
  // - Exhausted MAX_DDA_STEPS without hitting wall or reaching maxT: vec2(lastSafeT, 0.0)
  //   (so the octahedral baker preserves clear distance along the walked prefix while
  //   `traceDdaVisible` treats exhaustion strictly as dark, matching CPU `traceRayDda3D`).
  const traceDdaHitDistEx = Fn(([rawOrigin, dirIn, maxDistIn]: [Vec3Node, Vec3Node, FloatNode]) => {
    const origin = rawOrigin.add(vec3(DDA_ORIGIN_BIAS_X, DDA_ORIGIN_BIAS_Y, DDA_ORIGIN_BIAS_Z)).toVar();
    const dir = dirIn.toVar();
    const maxT = maxDistIn.toVar();
    const hitDist = float(0.0).toVar();
    const completed = float(0.0).toVar();

    const eps = float(1e-6);
    const largeT = float(1e9);

    const stepY = select(dir.y.greaterThanEqual(0.0), float(1.0), float(-1.0));
    const invY = select(abs(dir.y).greaterThan(eps), float(1.0).div(abs(dir.y)), largeT);

    If(uGridType.lessThan(0.5), () => {
      // ---- Square3D 3-Slab Amanatides-Woo DDA ----
      const cx = floor(origin.x).toVar();
      const cy = floor(origin.y).toVar();
      const cz = floor(origin.z).toVar();

      const stepX = select(dir.x.greaterThanEqual(0.0), float(1.0), float(-1.0));
      const stepZ = select(dir.z.greaterThanEqual(0.0), float(1.0), float(-1.0));

      const invX = select(abs(dir.x).greaterThan(eps), float(1.0).div(abs(dir.x)), largeT);
      const invZ = select(abs(dir.z).greaterThan(eps), float(1.0).div(abs(dir.z)), largeT);

      const tMaxX = select(
        abs(dir.x).greaterThan(eps),
        select(dir.x.greaterThan(0.0), cx.add(1.0).sub(origin.x), origin.x.sub(cx)).mul(invX),
        largeT
      ).toVar();
      const tMaxY = select(
        abs(dir.y).greaterThan(eps),
        select(dir.y.greaterThan(0.0), cy.add(1.0).sub(origin.y), origin.y.sub(cy)).mul(invY),
        largeT
      ).toVar();
      const tMaxZ = select(
        abs(dir.z).greaterThan(eps),
        select(dir.z.greaterThan(0.0), cz.add(1.0).sub(origin.z), origin.z.sub(cz)).mul(invZ),
        largeT
      ).toVar();

      Loop(MAX_DDA_STEPS, () => {
        const tNext = min(tMaxX, min(tMaxY, tMaxZ));
        If(tNext.greaterThanEqual(maxT), () => {
          hitDist.assign(maxT);
          completed.assign(1.0);
          Break();
        });
        hitDist.assign(tNext);

        If(tMaxX.lessThanEqual(tMaxY).and(tMaxX.lessThanEqual(tMaxZ)), () => {
          const fx = select(stepX.greaterThan(0.0), cx.add(1.0), cx);
          const hit = sampleBlocksSight(fx, cy, cz, float(0.0));
          If(hit.greaterThan(0.5), () => {
            Break();
          });
          cx.assign(cx.add(stepX));
          tMaxX.assign(tMaxX.add(invX));
        })
          .ElseIf(tMaxZ.lessThanEqual(tMaxY), () => {
            const fz = select(stepZ.greaterThan(0.0), cz.add(1.0), cz);
            const hit = sampleBlocksSight(cx, cy, fz, float(1.0));
            If(hit.greaterThan(0.5), () => {
              Break();
            });
            cz.assign(cz.add(stepZ));
            tMaxZ.assign(tMaxZ.add(invZ));
          })
          .Else(() => {
            const fy = select(stepY.greaterThan(0.0), cy.add(1.0), cy);
            const hit = sampleBlocksSight(cx, fy, cz, float(3.0));
            If(hit.greaterThan(0.5), () => {
              Break();
            });
            cy.assign(cy.add(stepY));
            tMaxY.assign(tMaxY.add(invY));
          });
      });
    }).Else(() => {
      // ---- Hex3D 4-Slab Hex-Prism DDA ----
      const fq = origin.x.sub(origin.z.mul(INV_SQRT3));
      const fr = origin.z.mul(2.0 * INV_SQRT3);
      const fs = fq.negate().sub(fr);

      const rq = floor(fq.add(0.5)).toVar();
      const rr = floor(fr.add(0.5)).toVar();
      const rs = floor(fs.add(0.5));

      const dq = abs(rq.sub(fq));
      const dr = abs(rr.sub(fr));
      const ds = abs(rs.sub(fs));

      If(dq.greaterThan(dr).and(dq.greaterThan(ds)), () => {
        rq.assign(rr.negate().sub(rs));
      }).ElseIf(dr.greaterThan(ds), () => {
        rr.assign(rq.negate().sub(rs));
      });

      const cq = rq.toVar();
      const cy = floor(origin.y).toVar();
      const cr = rr.toVar();

      const o0 = origin.x;
      const o1 = origin.x.mul(0.5).add(origin.z.mul(HALF_SQRT3));
      const o2 = origin.x.mul(-0.5).add(origin.z.mul(HALF_SQRT3));

      const d0 = dir.x;
      const d1 = dir.x.mul(0.5).add(dir.z.mul(HALF_SQRT3));
      const d2 = dir.x.mul(-0.5).add(dir.z.mul(HALF_SQRT3));

      const tMaxY = select(
        abs(dir.y).greaterThan(eps),
        select(dir.y.greaterThan(0.0), cy.add(1.0).sub(origin.y), origin.y.sub(cy)).mul(invY),
        largeT
      ).toVar();

      Loop(MAX_DDA_STEPS, () => {
        const c0 = cq.add(cr.mul(0.5));
        const c1 = cq.mul(0.5).add(cr);
        const c2 = cq.mul(-0.5).add(cr.mul(0.5));

        const rawT0 = select(
          abs(d0).greaterThan(eps),
          select(d0.greaterThan(0.0), c0.add(HEX_APOTHEM).sub(o0), c0.sub(HEX_APOTHEM).sub(o0)).div(d0),
          largeT
        );
        const rawT1 = select(
          abs(d1).greaterThan(eps),
          select(d1.greaterThan(0.0), c1.add(HEX_APOTHEM).sub(o1), c1.sub(HEX_APOTHEM).sub(o1)).div(d1),
          largeT
        );
        const rawT2 = select(
          abs(d2).greaterThan(eps),
          select(d2.greaterThan(0.0), c2.add(HEX_APOTHEM).sub(o2), c2.sub(HEX_APOTHEM).sub(o2)).div(d2),
          largeT
        );

        const t0 = select(rawT0.greaterThan(-1e-5), rawT0, largeT);
        const t1 = select(rawT1.greaterThan(-1e-5), rawT1, largeT);
        const t2 = select(rawT2.greaterThan(-1e-5), rawT2, largeT);

        const tNext = min(min(t0, t1), min(t2, tMaxY));
        If(tNext.greaterThanEqual(maxT), () => {
          hitDist.assign(maxT);
          completed.assign(1.0);
          Break();
        });
        hitDist.assign(tNext);

        If(t0.lessThanEqual(t1).and(t0.lessThanEqual(t2)).and(t0.lessThanEqual(tMaxY)), () => {
          const fqHit = select(d0.greaterThan(0.0), cq, cq.sub(1.0));
          const hit = sampleBlocksSight(fqHit, cy, cr, float(0.0));
          If(hit.greaterThan(0.5), () => {
            Break();
          });
          cq.assign(select(d0.greaterThan(0.0), cq.add(1.0), cq.sub(1.0)));
        })
          .ElseIf(t1.lessThanEqual(t2).and(t1.lessThanEqual(tMaxY)), () => {
            const frHit = select(d1.greaterThan(0.0), cr, cr.sub(1.0));
            const hit = sampleBlocksSight(cq, cy, frHit, float(1.0));
            If(hit.greaterThan(0.5), () => {
              Break();
            });
            cr.assign(select(d1.greaterThan(0.0), cr.add(1.0), cr.sub(1.0)));
          })
          .ElseIf(t2.lessThanEqual(tMaxY), () => {
            const fqHit = select(d2.greaterThan(0.0), cq, cq.add(1.0));
            const frHit = select(d2.greaterThan(0.0), cr, cr.sub(1.0));
            const hit = sampleBlocksSight(fqHit, cy, frHit, float(2.0));
            If(hit.greaterThan(0.5), () => {
              Break();
            });
            cq.assign(select(d2.greaterThan(0.0), cq.sub(1.0), cq.add(1.0)));
            cr.assign(select(d2.greaterThan(0.0), cr.add(1.0), cr.sub(1.0)));
          })
          .Else(() => {
            const fyHit = select(stepY.greaterThan(0.0), cy.add(1.0), cy);
            const hit = sampleBlocksSight(cq, fyHit, cr, float(3.0));
            If(hit.greaterThan(0.5), () => {
              Break();
            });
            cy.assign(cy.add(stepY));
            tMaxY.assign(tMaxY.add(invY));
          });
      });
    });

    return vec2(hitDist, completed);
  });

  // Direct point-to-point binary analytical Grid-DDA visibility matching CPU `traceRayDda3D`:
  // returns 0.0 (dark) past `OCT_MAX_DIST` or on `MAX_DDA_STEPS` exhaustion.
  const traceDdaVisible = Fn(([rawOrigin, target]: [Vec3Node, Vec3Node]) => {
    const origin = rawOrigin.add(vec3(DDA_ORIGIN_BIAS_X, DDA_ORIGIN_BIAS_Y, DDA_ORIGIN_BIAS_Z));
    const delta = target.sub(origin);
    const dist = length(delta);
    const visible = float(0.0).toVar();

    If(dist.lessThanEqual(0.001), () => {
      visible.assign(1.0);
    }).ElseIf(dist.lessThan(float(OCT_MAX_DIST)), () => {
      const dir = delta.div(dist);
      const maxT = max(float(0.0), dist.sub(0.015));
      const ddaRes = traceDdaHitDistEx(rawOrigin, dir, maxT);
      visible.assign(select(ddaRes.y.greaterThan(0.5), float(1.0), float(0.0)));
    });

    return visible;
  });

  // Surface-shading analytical Grid-DDA visibility test for normal-offset surface fragments.
  //
  // Why separate from `traceDdaVisible`:
  // - `traceDdaVisible` uses `dist - 0.015` to match CPU `traceRayDda3D` bit-for-bit on cell-center
  //   semantic parity probes.
  // - Surface fragments in `makeSwitchableMaterial` are already pushed `+0.025 * normalWorld` into
  //   their own open cell, whereas visual wall/floor thickness is `WALL_THICKNESS = 0.08`
  //   (`HALF_THICKNESS = 0.04`). Using a tight `0.002` pull-back avoids coplanar self-hits while
  //   blocking dark-side wall/floor seams (`0.04` past the zero-thickness DDA plane).
  //
  // Future polish note (eliminating the last few awkward-angle / top-down seam pixels):
  // - `wallBoxJoint` and `floorBoxJoint` corner boxes straddle integer grid planes (`k ± 0.04`),
  //   so a tiny sliver on the dark half of a corner joint within `0.002` of `k` — or a grazing
  //   1-pixel T-junction between disjoint panel and joint boxes — can still occasionally leak a
  //   few pixels in top-down views. Future candidates to make seams 100% airtight:
  //   1. Clip or bias joint-fragment `samplePos` slightly inward away from the straddled plane,
  //      or drop the `0.002` pull-back to `0.0` (safe because `+0.025 * n` already clears own plane).
  //   2. Check diagonal-corner tie-breaking in `traceDdaHitDistEx` when `|tMaxX - tMaxZ| < eps`
  //      (conservatively test both orthogonal faces on near-simultaneous corner crossings).
  const traceDdaSurfaceVisible = Fn(([rawOrigin, target]: [Vec3Node, Vec3Node]) => {
    const origin = rawOrigin.add(vec3(DDA_ORIGIN_BIAS_X, DDA_ORIGIN_BIAS_Y, DDA_ORIGIN_BIAS_Z));
    const delta = target.sub(origin);
    const dist = length(delta);
    const visible = float(0.0).toVar();

    If(dist.lessThanEqual(0.001), () => {
      visible.assign(1.0);
    }).ElseIf(dist.lessThan(float(OCT_MAX_DIST)), () => {
      const dir = delta.div(dist);
      const maxT = max(float(0.0), dist.sub(0.002));
      const ddaRes = traceDdaHitDistEx(rawOrigin, dir, maxT);
      visible.assign(select(ddaRes.y.greaterThan(0.5), float(1.0), float(0.0)));
    });

    return visible;
  });

  // ---- Octahedral S² <-> [-1, 1]² mapping (Y-up, Cigolle et al. 2014) ----
  const signNotZero1 = (v: FloatNode) => select(v.greaterThanEqual(0.0), float(1.0), float(-1.0));

  // Decode octUV in [-1, 1]^2 -> unit 3D direction (Y-up)
  const octDecodeDir = Fn(([e]: [Node<'vec2'>]) => {
    const vy = float(1.0).sub(abs(e.x)).sub(abs(e.y));
    const vx = e.x.toVar();
    const vz = e.y.toVar();
    If(vy.lessThan(0.0), () => {
      const newX = float(1.0).sub(abs(e.y)).mul(signNotZero1(e.x));
      const newZ = float(1.0).sub(abs(e.x)).mul(signNotZero1(e.y));
      vx.assign(newX);
      vz.assign(newZ);
    });
    return normalize(vec3(vx, vy, vz));
  });

  // Sample 16-bit encoded hit distance from observer tile `viewerIdx` in the 4×2 octahedral atlas
  const sampleOctAtlasDist = Fn(([viewerIdxF, dirIn]: [FloatNode, Vec3Node]) => {
    const d = dirIn.toVar();
    const l1 = abs(d.x).add(abs(d.y)).add(abs(d.z));
    const px = d.x.div(max(l1, float(1e-6))).toVar();
    const pz = d.z.div(max(l1, float(1e-6))).toVar();

    If(d.y.lessThan(0.0), () => {
      const oldX = px.toVar();
      const oldZ = pz.toVar();
      px.assign(float(1.0).sub(abs(oldZ)).mul(signNotZero1(oldX)));
      pz.assign(float(1.0).sub(abs(oldX)).mul(signNotZero1(oldZ)));
    });

    // Map octUV [-1, 1] -> localUV clamped strictly inside tile texel centers [0.5/N, (N-0.5)/N]
    const halfTexel = float(0.5 / OCT_TILE_SIZE);
    const localU = clamp(px.mul(0.5).add(0.5), halfTexel, float(1.0).sub(halfTexel));
    const localV = clamp(pz.mul(0.5).add(0.5), halfTexel, float(1.0).sub(halfTexel));

    const col = mod(viewerIdxF, float(OCT_ATLAS_COLS));
    const row = floor(viewerIdxF.div(float(OCT_ATLAS_COLS)));
    const atlasU = col.add(localU).div(float(OCT_ATLAS_COLS));
    const atlasV = row.add(localV).div(float(OCT_ATLAS_ROWS));

    const texel = texture(uOctAtlasTex, vec2(atlasU, atlasV)).level(mipZero);
    return texel.x.add(texel.y.div(255.0)).mul(float(OCT_MAX_DIST));
  });

  // Samples the 4 texel centers straddling `dirIn` inside observer `viewerIdxF`'s octahedral tile,
  // returning vec2(minHitDist, maxHitDist).
  // - minHitDist >= threshold -> all 4 surrounding texels pass (unambiguously unobstructed)
  // - maxHitDist <  threshold -> all 4 surrounding texels hit an occluder (unambiguously blocked)
  // - minHitDist < threshold <= maxHitDist -> `dirIn` lies within ±0.5 octahedral texel (~0.1°)
  //   of a sharp silhouette edge / doorway jamb.
  const sampleOctAtlasQuadMinMax = Fn(([viewerIdxF, dirIn]: [FloatNode, Vec3Node]) => {
    const d = dirIn.toVar();
    const l1 = abs(d.x).add(abs(d.y)).add(abs(d.z));
    const px = d.x.div(max(l1, float(1e-6))).toVar();
    const pz = d.z.div(max(l1, float(1e-6))).toVar();

    If(d.y.lessThan(0.0), () => {
      const oldX = px.toVar();
      const oldZ = pz.toVar();
      px.assign(float(1.0).sub(abs(oldZ)).mul(signNotZero1(oldX)));
      pz.assign(float(1.0).sub(abs(oldX)).mul(signNotZero1(oldZ)));
    });

    const tileF = float(OCT_TILE_SIZE);
    const maxIdx = float(OCT_TILE_SIZE - 1);
    const tx = px.mul(0.5).add(0.5).mul(tileF).sub(0.5);
    const ty = pz.mul(0.5).add(0.5).mul(tileF).sub(0.5);

    const ix0 = clamp(floor(tx), 0.0, maxIdx);
    const iy0 = clamp(floor(ty), 0.0, maxIdx);
    const ix1 = min(ix0.add(1.0), maxIdx);
    const iy1 = min(iy0.add(1.0), maxIdx);

    const col = mod(viewerIdxF, float(OCT_ATLAS_COLS));
    const row = floor(viewerIdxF.div(float(OCT_ATLAS_COLS)));

    const u0 = col.add(ix0.add(0.5).div(tileF)).div(float(OCT_ATLAS_COLS));
    const u1 = col.add(ix1.add(0.5).div(tileF)).div(float(OCT_ATLAS_COLS));
    const v0 = row.add(iy0.add(0.5).div(tileF)).div(float(OCT_ATLAS_ROWS));
    const v1 = row.add(iy1.add(0.5).div(tileF)).div(float(OCT_ATLAS_ROWS));

    const t00 = texture(uOctAtlasTex, vec2(u0, v0)).level(mipZero);
    const t10 = texture(uOctAtlasTex, vec2(u1, v0)).level(mipZero);
    const t01 = texture(uOctAtlasTex, vec2(u0, v1)).level(mipZero);
    const t11 = texture(uOctAtlasTex, vec2(u1, v1)).level(mipZero);

    const d00 = t00.x.add(t00.y.div(255.0)).mul(float(OCT_MAX_DIST));
    const d10 = t10.x.add(t10.y.div(255.0)).mul(float(OCT_MAX_DIST));
    const d01 = t01.x.add(t01.y.div(255.0)).mul(float(OCT_MAX_DIST));
    const d11 = t11.x.add(t11.y.div(255.0)).mul(float(OCT_MAX_DIST));

    const minD = min(min(d00, d10), min(d01, d11));
    const maxD = max(max(d00, d10), max(d01, d11));
    return vec2(minD, maxD);
  });

  // ============================================================================
  // Hybrid Octahedral-Accelerated Analytical Grid-DDA Soft LoS (1 observer)
  // ============================================================================
  //
  // Problem solved:
  // Pure 512×512 NearestFilter octahedral shadow maps suffer from two classic artifacts:
  //   1. Jagged long-shadow staircases — octahedral mapping folds at 45° along the `y = 0`
  //      equator (precisely where long horizontal floor shadows live), so stretched texels
  //      form sawtooth steps on distant shadows even under PCSS.
  //   2. Seam seepage — ray-direction perturbation at the receiver + `-0.03` ray-depth bias
  //      blurs across thin zero-thickness wall planes and pulls dark-side fragments through
  //      wall/floor corners.
  //
  // Why this hybrid works uniquely well here:
  // Unlike rasterized-mesh engines (which need hardware RT to trace analytical rays), our
  // occluders already live in `uOccTex` and `traceDdaSurfaceVisible` runs in the same shader.
  // We therefore use the cached 512×512 octahedral atlas as a *conservative empty/umbra
  // acceleration structure* and run exact analytical Grid-DDA *only* on silhouette/penumbra
  // pixels (~1–5% of the viewport), keeping 60 FPS while achieving infinite shadow-edge
  // resolution at any cast distance:
  //
  //   Stage 0 — Back-face early-out (`dot(surfNormal, -dir) <= -0.01`, skipped when
  //             `useNormalCheck < 0.5` for upper-ledge floor visibility). Zero texture reads.
  //
  //   Stage 1 (Fast Path 1 — Unambiguously Lit, 0 DDA rays):
  //             Check the center 2×2 octahedral texel quad (`sampleOctAtlasQuadMinMax`). If
  //             all 4 texels clear `dist - 0.008`, verify two conservative probe rings:
  //               - Inner diagonal ring (`HYBRID_INNER_PROBE_ANG = 0.016 rad`, ~2.5–3 texels)
  //                 catches mid/distant narrow walls (`width >= 1/b >> R_EYE/b`) that a wide
  //                 outer probe could skip over.
  //               - Outer cardinal ring (`HYBRID_OUTER_PROBE_ANG = 0.11 rad >= R_EYE / 0.45`)
  //                 catches wide penumbrae cast by close doorway jambs (`b ≈ 0.5`).
  //             Each probe compares against `expectedPlaneDist(pDir)`, which extrapolates
  //             depth along the receiver's local surface plane (`signedPlane / dot(pDir, n)`,
  //             clamped to `<= dist`) so grazing floors and walls do not self-flag as blockers.
  //             If an outer probe spots a blocker at `minBlocker`, we compute the physical
  //             penumbra half-angle `neededAng = R_EYE * (dist - b) / (b * dist) + margin`:
  //             when `neededAng <= HYBRID_INNER_PROBE_ANG`, the already-clear inner ring
  //             proves this pixel is outside the penumbra (immediate `1.0` exit); otherwise
  //             a tight 4-tap check at `neededAng` prunes pixels outside close-blocker cones.
  //
  //   Stage 2 (Fast Path 2 — Unambiguously Umbra, 0 DDA rays):
  //             When all 4 center quad texels hit `< dist - 0.055`, compute `neededAng` from
  //             `bMin = quadRange.x` and test an 8-probe octagon (4 cardinal + 4 diagonal)
  //             at `neededAng`. If all 8 hit `< expectedPlaneDist(pDir) - 0.055`, no eye-disk
  //             ray can clear the occluder -> immediate `0.0` exit.
  //
  //   Stage 3 (Exact Boundary / Penumbra Pass — ~1–5% of pixels):
  //             Evaluate `HYBRID_DDA_TAP_COUNT` (13) interleaved-gradient-noise (IGN) rotated
  //             Vogel-disk offsets around the *observer eye* (`radius = HYBRID_EYE_RADIUS = 0.045`,
  //             strictly inside both 0.50 horizontal and 0.35 vertical cell clearances so no
  //             ray ever originates across a wall or floor), tracing exact analytical Grid-DDA
  //             (`traceDdaSurfaceVisible`) to the fragment's normal-offset `targetVar`.
  //             Perturbing the eye rather than the receiver direction guarantees zero penumbra
  //             bleed around enclosed wall corners.
  //
  // WGSL / WebGL2 portability invariants:
  // - Every `texture()` / `.sample()` inside non-uniform `If`/`Loop` uses `.level(mipZero)`.
  // - Outer variables read/written inside `If`/`Loop` are materialized via `.toVar()`.
  const sampleOctahedralViewerSoftLos = Fn(
    ([viewerIdxF, viewerEye, samplePos, surfNormal, useNormalCheck]: [
      FloatNode,
      Vec3Node,
      Vec3Node,
      Vec3Node,
      FloatNode,
    ]) => {
      const idxF = viewerIdxF.toVar();
      const rawEyeVar = viewerEye.toVar();
      const eyeVar = rawEyeVar
        .add(vec3(DDA_ORIGIN_BIAS_X, DDA_ORIGIN_BIAS_Y, DDA_ORIGIN_BIAS_Z))
        .toVar();
      const targetVar = samplePos.toVar();
      const delta = targetVar.sub(eyeVar).toVar();
      const dist = length(delta).toVar();
      const vis = float(0.0).toVar();

      If(dist.lessThanEqual(0.05), () => {
        vis.assign(1.0);
      }).ElseIf(dist.lessThan(float(OCT_MAX_DIST)), () => {
        const dir = delta.div(dist).toVar();
        // Skip surfaces facing strictly away from the observer (e.g. top of a balcony viewed from below!)
        const ndv = dot(surfNormal, dir.negate());
        const facing = useNormalCheck.lessThan(0.5).or(ndv.greaterThan(-0.01));

        If(facing, () => {
          const upRef = select(abs(dir.y).lessThan(0.95), vec3(0.0, 1.0, 0.0), vec3(1.0, 0.0, 0.0));
          const tangent = normalize(cross(upRef, dir)).toVar();
          const bitangent = cross(dir, tangent).toVar();

          // Planar depth extrapolation along probe rays prevents grazing walls & floors from
          // falsely flagging themselves as blockers during atlas guard-probe classification.
          const signedPlane = dot(delta, surfNormal).toVar();
          const expectedPlaneDist = (pDir: Vec3Node): FloatNode => {
            const pDenom = dot(pDir, surfNormal);
            const validPlane = useNormalCheck.greaterThan(0.5).and(pDenom.lessThan(-0.005));
            const safeDenom = min(pDenom, float(-0.005));
            return select(validPlane, min(dist, signedPlane.div(safeDenom)), dist);
          };

          const quadRange = sampleOctAtlasQuadMinMax(idxF, dir).toVar();
          const clearThresh = dist.sub(0.008).toVar();
          const umbraThresh = dist.sub(0.055).toVar();
          const centerClear = quadRange.x.greaterThanEqual(clearThresh);
          const centerUmbra = quadRange.y.lessThan(umbraThresh);

          const needsExactDda = float(1.0).toVar();
          const diagScale = float(0.70710678);

          // Fast Path 1: Center 2×2 octahedral quad is unambiguously clear.
          // Verify an inner diagonal ring (`HYBRID_INNER_PROBE_ANG`) and outer cardinal ring
          // (`HYBRID_OUTER_PROBE_ANG`) so neither close doorway jambs nor distant narrow walls
          // are ever skipped.
          If(centerClear, () => {
            const inAng = float(HYBRID_INNER_PROBE_ANG).mul(diagScale);
            const pI0 = normalize(dir.add(tangent.mul(inAng)).add(bitangent.mul(inAng)));
            const pI1 = normalize(dir.sub(tangent.mul(inAng)).add(bitangent.mul(inAng)));
            const pI2 = normalize(dir.add(tangent.mul(inAng)).sub(bitangent.mul(inAng)));
            const pI3 = normalize(dir.sub(tangent.mul(inAng)).sub(bitangent.mul(inAng)));

            const innerClear = sampleOctAtlasDist(idxF, pI0)
              .greaterThanEqual(expectedPlaneDist(pI0).sub(0.008))
              .and(sampleOctAtlasDist(idxF, pI1).greaterThanEqual(expectedPlaneDist(pI1).sub(0.008)))
              .and(sampleOctAtlasDist(idxF, pI2).greaterThanEqual(expectedPlaneDist(pI2).sub(0.008)))
              .and(sampleOctAtlasDist(idxF, pI3).greaterThanEqual(expectedPlaneDist(pI3).sub(0.008)));

            If(innerClear, () => {
              const outAng = float(HYBRID_OUTER_PROBE_ANG);
              const pO0 = normalize(dir.add(tangent.mul(outAng)));
              const pO1 = normalize(dir.sub(tangent.mul(outAng)));
              const pO2 = normalize(dir.add(bitangent.mul(outAng)));
              const pO3 = normalize(dir.sub(bitangent.mul(outAng)));

              const hO0 = sampleOctAtlasDist(idxF, pO0).toVar();
              const hO1 = sampleOctAtlasDist(idxF, pO1).toVar();
              const hO2 = sampleOctAtlasDist(idxF, pO2).toVar();
              const hO3 = sampleOctAtlasDist(idxF, pO3).toVar();

              const blk0 = hO0.lessThan(expectedPlaneDist(pO0).sub(0.008));
              const blk1 = hO1.lessThan(expectedPlaneDist(pO1).sub(0.008));
              const blk2 = hO2.lessThan(expectedPlaneDist(pO2).sub(0.008));
              const blk3 = hO3.lessThan(expectedPlaneDist(pO3).sub(0.008));

              const anyOuterBlocked = blk0.or(blk1).or(blk2).or(blk3);

              If(anyOuterBlocked.not(), () => {
                vis.assign(1.0);
                needsExactDda.assign(0.0);
              }).Else(() => {
                // Only close blockers can cast a penumbra wider than HYBRID_INNER_PROBE_ANG.
                const bigD = float(OCT_MAX_DIST);
                const minBlocker = min(
                  min(select(blk0, hO0, bigD), select(blk1, hO1, bigD)),
                  min(select(blk2, hO2, bigD), select(blk3, hO3, bigD))
                ).toVar();
                const neededAng = clamp(
                  float(HYBRID_EYE_RADIUS)
                    .mul(max(float(0.0), dist.sub(minBlocker)))
                    .div(max(minBlocker, float(0.45)).mul(max(dist, float(0.45))))
                    .add(0.008),
                  float(HYBRID_INNER_PROBE_ANG),
                  float(HYBRID_OUTER_PROBE_ANG)
                ).toVar();

                If(neededAng.lessThanEqual(float(HYBRID_INNER_PROBE_ANG + 0.0005)), () => {
                  // Inner ring already proved no blocker lies within `neededAng`.
                  vis.assign(1.0);
                  needsExactDda.assign(0.0);
                }).ElseIf(neededAng.lessThan(float(HYBRID_OUTER_PROBE_ANG * 0.72)), () => {
                  // Narrow check at the exact penumbra radius for close blockers.
                  const pM0 = normalize(dir.add(tangent.mul(neededAng)));
                  const pM1 = normalize(dir.sub(tangent.mul(neededAng)));
                  const pM2 = normalize(dir.add(bitangent.mul(neededAng)));
                  const pM3 = normalize(dir.sub(bitangent.mul(neededAng)));
                  const midClear = sampleOctAtlasDist(idxF, pM0)
                    .greaterThanEqual(expectedPlaneDist(pM0).sub(0.008))
                    .and(sampleOctAtlasDist(idxF, pM1).greaterThanEqual(expectedPlaneDist(pM1).sub(0.008)))
                    .and(sampleOctAtlasDist(idxF, pM2).greaterThanEqual(expectedPlaneDist(pM2).sub(0.008)))
                    .and(sampleOctAtlasDist(idxF, pM3).greaterThanEqual(expectedPlaneDist(pM3).sub(0.008)));
                  If(midClear, () => {
                    vis.assign(1.0);
                    needsExactDda.assign(0.0);
                  });
                });
              });
            });
          }).ElseIf(centerUmbra, () => {
            // Fast Path 2: Center 2×2 octahedral quad is unambiguously in umbra.
            // Check an 8-probe octagon at the exact penumbra radius `neededAng` from the closest blocker.
            const bMin = quadRange.x;
            const neededAng = clamp(
              float(HYBRID_EYE_RADIUS)
                .mul(max(float(0.0), dist.sub(bMin)))
                .div(max(bMin, float(0.45)).mul(max(dist, float(0.45))))
                .add(0.010),
              float(HYBRID_INNER_PROBE_ANG),
              float(HYBRID_OUTER_PROBE_ANG)
            ).toVar();
            const diagAng = neededAng.mul(diagScale);

            const u0 = normalize(dir.add(tangent.mul(neededAng)));
            const u1 = normalize(dir.sub(tangent.mul(neededAng)));
            const u2 = normalize(dir.add(bitangent.mul(neededAng)));
            const u3 = normalize(dir.sub(bitangent.mul(neededAng)));
            const u4 = normalize(dir.add(tangent.mul(diagAng)).add(bitangent.mul(diagAng)));
            const u5 = normalize(dir.sub(tangent.mul(diagAng)).add(bitangent.mul(diagAng)));
            const u6 = normalize(dir.add(tangent.mul(diagAng)).sub(bitangent.mul(diagAng)));
            const u7 = normalize(dir.sub(tangent.mul(diagAng)).sub(bitangent.mul(diagAng)));

            const allBlocked = sampleOctAtlasDist(idxF, u0)
              .lessThan(expectedPlaneDist(u0).sub(0.055))
              .and(sampleOctAtlasDist(idxF, u1).lessThan(expectedPlaneDist(u1).sub(0.055)))
              .and(sampleOctAtlasDist(idxF, u2).lessThan(expectedPlaneDist(u2).sub(0.055)))
              .and(sampleOctAtlasDist(idxF, u3).lessThan(expectedPlaneDist(u3).sub(0.055)))
              .and(sampleOctAtlasDist(idxF, u4).lessThan(expectedPlaneDist(u4).sub(0.055)))
              .and(sampleOctAtlasDist(idxF, u5).lessThan(expectedPlaneDist(u5).sub(0.055)))
              .and(sampleOctAtlasDist(idxF, u6).lessThan(expectedPlaneDist(u6).sub(0.055)))
              .and(sampleOctAtlasDist(idxF, u7).lessThan(expectedPlaneDist(u7).sub(0.055)));

            If(allBlocked, () => {
              vis.assign(0.0);
              needsExactDda.assign(0.0);
            });
          });

          // Stage 3: Exact IGN-rotated analytical Grid-DDA across the observer eye disk.
          // Runs ONLY on true silhouette/penumbra pixels and close wall seams!
          If(needsExactDda.greaterThan(0.5), () => {
            const ign = fract(
              float(52.9829189).mul(
                fract(
                  screenCoordinate.x.mul(0.06711056).add(screenCoordinate.y.mul(0.00583715))
                )
              )
            );
            const angle = ign.mul(6.2831853);
            const ca = cos(angle).toVar();
            const sa = sin(angle).toVar();

            const litHits = float(0.0).toVar();
            Loop(HYBRID_DDA_TAP_COUNT, ({ i }) => {
              const disk = uVogelDisk.element(i);
              const rx = disk.x.mul(ca).sub(disk.y.mul(sa));
              const ry = disk.x.mul(sa).add(disk.y.mul(ca));
              const eyeOffset = tangent
                .mul(rx.mul(float(HYBRID_EYE_RADIUS)))
                .add(bitangent.mul(ry.mul(float(HYBRID_EYE_RADIUS))));
              litHits.assign(
                litHits.add(traceDdaSurfaceVisible(rawEyeVar.add(eyeOffset), targetVar))
              );
            });
            vis.assign(litHits.div(float(HYBRID_DDA_TAP_COUNT)));
          });
        });
      });

      return vis;
    }
  );

  // Single-viewer direct multi-sample soft DDA (for side-by-side comparison in sandbox)
  const computeSingleViewerSoftLos = Fn(([viewerEye, samplePos]: [Vec3Node, Vec3Node]) => {
    const eyeVar = viewerEye.toVar();
    const targetVar = samplePos.toVar();
    const hits = float(0.0).toVar();
    const sCount = int(uSoftMode);

    Loop(MAX_SOFT_SAMPLES, ({ i }) => {
      If(i.greaterThanEqual(sCount), () => {
        Break();
      });
      const sampleOrigin = eyeVar.add(uSoftOffsets.element(i)).toVar();
      hits.assign(hits.add(traceDdaVisible(sampleOrigin, targetVar)));
    });

    return hits.div(max(uSoftMode, float(1.0)));
  });

  // Unified multi-viewer LoS visibility in [0, 1]:
  // - `uSoftMode < 0.5`: Cached Per-Observer Octahedral Grid-DDA Atlas + PCSS (fast!)
  // - `uSoftMode >= 0.5`: Direct per-pixel Grid-DDA (`1x`, `5x`, `9x`)
  const computeMultiViewerSoftLos = Fn(
    ([samplePos, surfNormal, useNormalCheck, isFloorNode]: [
      Vec3Node,
      Vec3Node,
      FloatNode,
      FloatNode,
    ]) => {
      const targetVar = samplePos.toVar();
      const normVar = surfNormal.toVar();
      const checkVar = useNormalCheck.toVar();
      const isFloorVar = isFloorNode.toVar();
      const combined = float(0.0).toVar();
      const vCount = int(uViewerCount);

      Loop(MAX_VIEWERS, ({ i }) => {
        If(i.greaterThanEqual(vCount), () => {
          Break();
        });
        const viewerEye = uViewerPos.element(i).toVar();
        const viewerIdxF = float(i).toVar();
        const viewerVis = float(0.0).toVar();
        const evalPos = targetVar.toVar();
        const evalUseNormal = checkVar.toVar();

        // Signposted Option A vs Option B toggle (`ENABLE_UPPER_LEDGE_FLOOR_VISIBILITY` in gridDda3d.ts):
        // when true, upward-facing floor surfaces (never wall top caps or token tops) viewed from
        // below evaluate LoS at the open cell center directly above the floor without back-face
        // early-out so open balconies light up while sealed / walled-off upper rooms remain dark.
        if (ENABLE_UPPER_LEDGE_FLOOR_VISIBILITY) {
          const isUpperLedge = checkVar
            .greaterThan(0.5)
            .and(isFloorVar.greaterThan(0.5))
            .and(normVar.y.greaterThan(0.5))
            .and(viewerEye.y.lessThan(targetVar.y));
          If(isUpperLedge, () => {
            evalPos.assign(vec3(targetVar.x, floor(targetVar.y.add(0.1)).add(0.5), targetVar.z));
            evalUseNormal.assign(0.0);
          });
        }

        If(uSoftMode.lessThan(0.5), () => {
          viewerVis.assign(
            sampleOctahedralViewerSoftLos(viewerIdxF, viewerEye, evalPos, normVar, evalUseNormal)
          );
        }).Else(() => {
          viewerVis.assign(computeSingleViewerSoftLos(viewerEye, evalPos));
        });

        combined.assign(float(1.0).sub(float(1.0).sub(combined).mul(float(1.0).sub(viewerVis))));
        If(combined.greaterThan(0.999), () => {
          combined.assign(1.0);
          Break();
        });
      });

      return combined;
    }
  );

  // Soft visibility from a placed light bulb (used in pure Grid-DDA mode)
  const computePlacedLightSoftVis = Fn(([lightPos, samplePos]: [Vec3Node, Vec3Node]) => {
    const lightVar = lightPos.toVar();
    const targetVar = samplePos.toVar();
    const hits = float(0.0).toVar();
    const isSoft = uSoftMode.lessThan(0.5).or(uSoftMode.greaterThan(1.5));
    const lightSampleCount = select(isSoft, int(5), int(1));
    const invLightSamples = select(isSoft, float(0.2), float(1.0));

    Loop(5, ({ i }) => {
      If(i.greaterThanEqual(lightSampleCount), () => {
        Break();
      });
      const sampleOrigin = lightVar.add(uSoftOffsets.element(i).mul(0.55)).toVar();
      hits.assign(hits.add(traceDdaVisible(sampleOrigin, targetVar)));
    });

    return hits.mul(invLightSamples);
  });

  // Offscreen Baker Material: populates all active observer tiles in the 2048×1024 (4×2)
  // octahedral atlas using exact analytical 3D Grid-DDA hit distances (16-bit RGBA8 encoded).
  // Note: Three.js r188 RenderTarget textures invert V relative to PlaneGeometry's `uv().y`
  // consistently on both WebGPU and WebGL2, so `bakerV = 1.0 - uv().y` aligns 1:1 with sampling.
  const octahedralBakerMaterial = new MeshBasicNodeMaterial();
  octahedralBakerMaterial.colorNode = Fn(() => {
    const uvC = uv();
    const bakerV = float(1.0).sub(uvC.y);
    const col = floor(uvC.x.mul(float(OCT_ATLAS_COLS)));
    const row = floor(bakerV.mul(float(OCT_ATLAS_ROWS)));
    const viewerIdx = int(row.mul(float(OCT_ATLAS_COLS)).add(col)).toVar();
    const vCount = int(uViewerCount);

    const outRgba = vec4(1.0, 0.0, 0.0, 1.0).toVar();
    If(viewerIdx.lessThan(vCount), () => {
      const localU = fract(uvC.x.mul(float(OCT_ATLAS_COLS)));
      const localV = fract(bakerV.mul(float(OCT_ATLAS_ROWS)));
      const octUV = vec2(localU.mul(2.0).sub(1.0), localV.mul(2.0).sub(1.0));
      const dir = octDecodeDir(octUV);
      const eye = uViewerPos.element(viewerIdx).toVar();
      const hitDist = traceDdaHitDistEx(eye, dir, float(OCT_MAX_DIST)).x;

      const dNorm = clamp(hitDist.div(float(OCT_MAX_DIST)), 0.0, 1.0);
      const scaled = dNorm.mul(255.0);
      const hi = floor(scaled).div(255.0);
      const lo = fract(scaled);
      outRgba.assign(vec4(hi, lo, 0.0, 1.0));
    });
    return outRgba;
  })();

  // 4x4 ordered Bayer screen-door dither threshold in [0, 1)
  const bayer4x4 = Fn(([px, py]: [FloatNode, FloatNode]) => {
    const x = mod(floor(px), 4.0);
    const y = mod(floor(py), 4.0);
    const x0 = mod(x, 2.0);
    const y0 = mod(y, 2.0);
    const x1 = floor(x.mul(0.5));
    const y1 = floor(y.mul(0.5));

    const xor0 = abs(x0.sub(y0));
    const xor1 = abs(x1.sub(y1));
    const b0 = xor0.mul(8.0).add(y0.mul(4.0)).add(xor1.mul(2.0)).add(y1);
    return b0.add(0.5).div(16.0);
  });

  // Computes whether a foreground wall/token pixel should be stippled (screen-door discarded)
  // to keep the target cell unobstructed without alpha-sorting artifacts.
  const applyForegroundStipple = Fn(([isFloorFlag]: [FloatNode]) => {
    const fadeAmount = float(0.0).toVar();

    If(uStippleMode.greaterThan(0.5), () => {
      const worldP = positionWorld;
      const toTarget = uTargetPos.sub(cameraPosition);
      const targetDist = length(toTarget);
      const viewDir = toTarget.div(max(targetDist, float(0.001)));

      const toFrag = worldP.sub(cameraPosition);
      const fragAlong = dot(toFrag, viewDir);

      // Mode 1: Fixed-world Corridor Cone (+50% wider: inner 1.72, outer 3.98 world units, scaled by uStippleWidth)
      If(uStippleMode.lessThan(1.5), () => {
        const isAboveBaseFloor = isFloorFlag.lessThan(0.5).or(worldP.y.greaterThan(uTargetPos.y.add(0.35)));
        If(isAboveBaseFloor, () => {
          const closerMargin = targetDist.sub(0.55).sub(fragAlong);
          If(closerMargin.greaterThan(0.0), () => {
            const closestOnRay = cameraPosition.add(viewDir.mul(fragAlong));
            const radialDist = length(worldP.sub(closestOnRay));
            const safeStippleWidth = max(uStippleWidth, float(0.001));
            const radialMask = float(1.0).sub(
              smoothstep(float(1.72).mul(safeStippleWidth), float(3.98).mul(safeStippleWidth), radialDist)
            );
            const depthMask = smoothstep(0.0, 1.2, closerMargin);
            fadeAmount.assign(radialMask.mul(depthMask).mul(0.78));
          });
        });
      })
        // Mode 2: Viewport-Proportional Corridor Cone (~50% of visible viewport area at every zoom level)
        // Ellipse ||(viewportUV - 0.5) * 2|| <= sqrt(2 / pi) ≈ 0.798 covers exactly 50% of viewport area.
        .ElseIf(uStippleMode.lessThan(2.5), () => {
          const isAboveBaseFloor = isFloorFlag.lessThan(0.5).or(worldP.y.greaterThan(uTargetPos.y.add(0.35)));
          If(isAboveBaseFloor, () => {
            const closerMargin = targetDist.sub(0.55).sub(fragAlong);
            If(closerMargin.greaterThan(0.0), () => {
              const centeredNdc = viewportUV.sub(vec2(0.5, 0.5)).mul(2.0);
              const screenR = length(centeredNdc);
              const radialMask = float(1.0).sub(smoothstep(0.46, 0.82, screenR));
              const depthMask = smoothstep(0.0, 1.2, closerMargin);
              fadeAmount.assign(radialMask.mul(depthMask).mul(0.80));
            });
          });
        })
        // Mode 3: Depth-plane cut (everything closer than target along camera forward)
        .ElseIf(uStippleMode.lessThan(3.5), () => {
          const isAboveBaseFloor = isFloorFlag.lessThan(0.5).or(worldP.y.greaterThan(uTargetPos.y.add(0.35)));
          If(isAboveBaseFloor, () => {
            const fragDepth = dot(worldP.sub(uTargetPos), uCameraForward);
            const closer = fragDepth.negate().sub(0.75);
            If(closer.greaterThan(0.0), () => {
              fadeAmount.assign(smoothstep(0.0, 1.4, closer).mul(0.82));
            });
          });
        })
        // Mode 4: Y-slice cut (anything strictly above active target Y layer fades out)
        .Else(() => {
          const aboveY = worldP.y.sub(uTargetPos.y.add(0.95));
          If(aboveY.greaterThan(0.0), () => {
            fadeAmount.assign(smoothstep(0.0, 0.45, aboveY).mul(0.82));
          });
        });

      If(fadeAmount.greaterThan(0.02), () => {
        const thresh = bayer4x4(screenCoordinate.x, screenCoordinate.y);
        Discard(thresh.lessThan(fadeAmount));
      });
    });

    return float(1.0);
  });

  // Builds the shared stylized surface albedo (for PBR PointLight lit areas in Cubemap Shadows & Hybrid)
  // so Diorama bevels, Toon ink-edges, Luminous glowing seams, and Clay gridlines remain visible under PointLights.
  const buildStylizedPbrAlbedo = (
    baseColorNode: Vec3Node,
    isFloor: boolean,
    isToken: boolean,
    isTranslucentWall = false,
    isJoint = false
  ): Vec3Node =>
    Fn(() => {
      const n = normalize(normalWorld);
      const vDir = normalize(cameraPosition.sub(positionWorld));
      const uvCoord = uv();

      const edgeDistX = min(uvCoord.x, float(1.0).sub(uvCoord.x));
      const edgeDistY = min(uvCoord.y, float(1.0).sub(uvCoord.y));
      const edgeMin = min(edgeDistX, edgeDistY);
      const rawThinBorder = float(1.0).sub(smoothstep(0.02, 0.065, edgeMin));
      const rawSoftBevel = float(1.0).sub(smoothstep(0.04, 0.16, edgeMin));
      // Only show panel UV gridlines on square floor tiles (`isFloor && uGridType < 0.5`);
      // hex floors are framed by `floorBoxJoints` and walls read seamlessly across panels + joints!
      const showPanelBorder = isFloor
        ? select(uGridType.lessThan(0.5), float(1.0), float(0.0))
        : float(0.0);
      const thinBorder = isJoint ? float(0.0) : rawThinBorder.mul(showPanelBorder);
      const softBevel = isJoint ? float(0.0) : rawSoftBevel.mul(showPanelBorder);

      // Anchor base cavity crease at floor top surface (Y = k + 0.04) and suppress completely on
      // horizontal caps (1 - |n.y|) so wall top caps at Y=1,2 never shimmer across fract()!
      const localY = fract(positionWorld.y.sub(0.04));
      const verticalMask = clamp(float(1.0).sub(abs(n.y)), 0.0, 1.0);
      const bottomCrease = float(1.0).sub(smoothstep(0.0, 0.18, localY)).mul(verticalMask);
      const topCapMask = smoothstep(0.75, 0.96, n.y);
      const fresnel = pow(clamp(float(1.0).sub(abs(dot(n, vDir))), 0.0, 1.0), 2.6);

      const orientContrast = select(
        abs(n.y).greaterThan(0.7),
        float(1.06),
        select(abs(n.x).greaterThan(0.5), float(0.92), float(0.78))
      );

      const albedo = vec3(0.0).toVar();

      // Style 0: Diorama (orientation contrast + base cavity AO + seamless wall top-cap highlights)
      If(uStyleMode.lessThan(0.5), () => {
        const cavityAo = isFloor || isToken ? float(1.0) : float(1.0).sub(bottomCrease.mul(0.24));
        const edgeAccent = isToken
          ? fresnel.mul(0.26)
          : isFloor
            ? (isJoint ? float(0.06) : thinBorder.mul(0.10))
            : topCapMask.mul(0.14);
        albedo.assign(
          baseColorNode.mul(orientContrast).mul(cavityAo).add(vec3(0.90, 0.88, 0.84).mul(edgeAccent.mul(0.75)))
        );
      })
        // Style 1: Toon / Ink-Edge (ink border on floor seams + silhouette outline on walls/tokens)
        .ElseIf(uStyleMode.lessThan(1.5), () => {
          const inkMask = isToken
            ? smoothstep(0.52, 0.72, fresnel)
            : isFloor
              ? (isJoint ? float(0.42) : thinBorder.mul(0.45))
              : smoothstep(0.72, 0.88, fresnel).mul(0.6);
          albedo.assign(mix(baseColorNode.mul(orientContrast), vec3(0.05, 0.06, 0.10), inkMask));
        })
        // Style 2: Luminous Rim / Reverse-AO (dark core + glowing floor seams & wall top caps/rims)
        .ElseIf(uStyleMode.lessThan(2.5), () => {
          const deepCore = baseColorNode.mul(vec3(0.32, 0.36, 0.46));
          const rimHue = isToken
            ? baseColorNode.mul(1.5).add(vec3(0.22, 0.22, 0.22))
            : isFloor
              ? vec3(0.24, 0.56, 0.78)
              : vec3(0.45, 0.86, 1.0);
          const rimStrength = isToken
            ? fresnel.mul(0.95).add(0.22)
            : isFloor
              ? (isJoint ? float(0.38) : max(thinBorder.mul(0.35), softBevel.mul(0.08)))
              : topCapMask.mul(0.55).add(fresnel.mul(0.38));
          albedo.assign(deepCore.add(rimHue.mul(rimStrength.mul(0.8))));
        })
        // Style 3: Neutral Clay Debug (clay base + subtle floor gridlines; monolithic walls)
        .Else(() => {
          const clayBase = isToken ? baseColorNode : vec3(0.74, 0.76, 0.79);
          const gridLine = isToken
            ? float(0.0)
            : isFloor
              ? (isJoint ? float(0.14) : thinBorder.mul(0.14))
              : float(0.0);
          albedo.assign(mix(clayBase, vec3(0.22, 0.25, 0.30), gridLine));
        });

      if (isTranslucentWall) {
        albedo.assign(mix(albedo, vec3(0.28, 0.88, 0.96), 0.55));
      }
      return albedo;
    })();

  // Builds the shared stylized + LoS + placed-lights color node for walls, floors, joints, and tokens.
  // uLightingMode: 0 = see-everything, 1 = see-everything-lights (builder penumbra + lights, no umbra),
  //                2 = los-only, 3 = los-and-lights
  const buildShadedSurfaceColor = (
    baseColorNode: Vec3Node,
    sharedLosVisNode: FloatNode,
    isFloor: boolean,
    isToken: boolean,
    isTranslucentWall = false,
    isJoint = false
  ): Vec3Node =>
    Fn(() => {
      applyForegroundStipple(float(isFloor ? 1.0 : 0.0));

      const n = normalize(normalWorld);
      const vDir = normalize(cameraPosition.sub(positionWorld));
      const uvCoord = uv();

      const edgeDistX = min(uvCoord.x, float(1.0).sub(uvCoord.x));
      const edgeDistY = min(uvCoord.y, float(1.0).sub(uvCoord.y));
      const edgeMin = min(edgeDistX, edgeDistY);
      const rawThinBorder = float(1.0).sub(smoothstep(0.02, 0.065, edgeMin));
      const rawSoftBevel = float(1.0).sub(smoothstep(0.04, 0.16, edgeMin));

      // Only show panel UV gridlines on square floor tiles (`isFloor && uGridType < 0.5`);
      // hex floors are framed by `floorBoxJoints` and walls read seamlessly across panels + joints!
      const showPanelBorder = isFloor
        ? select(uGridType.lessThan(0.5), float(1.0), float(0.0))
        : float(0.0);
      const thinBorder = isJoint ? float(0.0) : rawThinBorder.mul(showPanelBorder);
      const softBevel = isJoint ? float(0.0) : rawSoftBevel.mul(showPanelBorder);

      // Anchor base cavity crease at floor top surface (Y = k + 0.04) and suppress completely on
      // horizontal caps (1 - |n.y|) so wall top caps at Y=1,2 never shimmer across fract()!
      const localY = fract(positionWorld.y.sub(0.04));
      const verticalMask = clamp(float(1.0).sub(abs(n.y)), 0.0, 1.0);
      const bottomCrease = float(1.0).sub(smoothstep(0.0, 0.18, localY)).mul(verticalMask);
      const topCapMask = smoothstep(0.75, 0.96, n.y);
      const fresnel = pow(clamp(float(1.0).sub(abs(dot(n, vDir))), 0.0, 1.0), 2.6);

      // Off-axis stylized directional key + cool rim fill
      const keyDir = normalize(vec3(0.52, 0.80, 0.30));
      const fillDir = normalize(vec3(-0.62, 0.45, -0.64));
      const ndlKey = max(dot(n, keyDir), float(0.0));
      const ndlFill = max(dot(n, fillDir), float(0.0));
      const hemi = n.y.mul(0.5).add(0.5);

      const orientContrast = select(
        abs(n.y).greaterThan(0.7),
        float(1.06),
        select(abs(n.x).greaterThan(0.5), float(0.92), float(0.78))
      );

      const stylized = vec3(0.0).toVar();

      // ---- Style 0: Tabletop Diorama (angled key + hemi + seamless wall caps + cavity AO) ----
      If(uStyleMode.lessThan(0.5), () => {
        const keyColor = vec3(1.08, 1.01, 0.90).mul(ndlKey.mul(0.78));
        const fillColor = vec3(0.56, 0.70, 0.94).mul(ndlFill.mul(0.32));
        const hemiColor = mix(vec3(0.18, 0.21, 0.29), vec3(0.46, 0.50, 0.58), hemi);
        const lit = baseColorNode.mul(keyColor.add(fillColor).add(hemiColor)).mul(orientContrast);
        const cavityAo = isFloor || isToken ? float(1.0) : float(1.0).sub(bottomCrease.mul(0.24));
        const edgeAccent = isToken
          ? fresnel.mul(0.26)
          : isFloor
            ? (isJoint ? float(0.06) : thinBorder.mul(0.10))
            : topCapMask.mul(0.14);
        stylized.assign(lit.mul(cavityAo).add(vec3(0.95, 0.93, 0.88).mul(edgeAccent)));
      })
        // ---- Style 1: Toon / Ink-Edge (cel-banded diffuse + dark comic/tabletop outlines) ----
        .ElseIf(uStyleMode.lessThan(1.5), () => {
          const rawShade = ndlKey.mul(0.75).add(hemi.mul(0.25));
          const band = select(
            rawShade.greaterThan(0.68),
            float(1.12),
            select(rawShade.greaterThan(0.38), float(0.78), float(0.46))
          );
          const celColor = baseColorNode.mul(band).mul(orientContrast);
          const inkMask = isToken
            ? smoothstep(0.52, 0.72, fresnel)
            : isFloor
              ? (isJoint ? float(0.42) : thinBorder.mul(0.45))
              : smoothstep(0.72, 0.88, fresnel).mul(0.6);
          stylized.assign(mix(celColor, vec3(0.05, 0.06, 0.10), inkMask));
        })
        // ---- Style 2: Luminous Rim / Reverse-AO (dark cavities + glowing architectural edges) ----
        .ElseIf(uStyleMode.lessThan(2.5), () => {
          const deepCore = baseColorNode.mul(vec3(0.22, 0.26, 0.36)).mul(ndlKey.mul(0.55).add(0.45));
          const rimHue = isToken
            ? baseColorNode.mul(1.6).add(vec3(0.25, 0.25, 0.25))
            : isFloor
              ? vec3(0.24, 0.56, 0.78)
              : vec3(0.45, 0.86, 1.0);
          const rimStrength = isToken
            ? fresnel.mul(0.95).add(0.22)
            : isFloor
              ? (isJoint ? float(0.38) : max(thinBorder.mul(0.35), softBevel.mul(0.08)))
              : topCapMask.mul(0.55).add(fresnel.mul(0.38));
          stylized.assign(deepCore.add(rimHue.mul(rimStrength)));
        })
        // ---- Style 3: Neutral Clay Debug ----
        .Else(() => {
          const clayBase = isToken ? baseColorNode : vec3(0.74, 0.76, 0.79);
          const clayShade = ndlKey.mul(0.68).add(hemi.mul(0.32));
          const gridLine = isToken
            ? float(0.0)
            : isFloor
              ? (isJoint ? float(0.14) : thinBorder.mul(0.14))
              : float(0.0);
          stylized.assign(mix(clayBase.mul(clayShade), vec3(0.22, 0.25, 0.30), gridLine));
        });

      // Distinct cyan-glass tint on reserved occupancy=2 translucent test walls
      if (isTranslucentWall) {
        stylized.assign(mix(stylized, vec3(0.28, 0.88, 0.96), 0.55));
      }

      // ---- 2) Lighting & Semantic Line-of-Sight Composition ----
      const finalColor = stylized.toVar();

      // Mode 1: See-Everything + Lights (builder editing preview — NO viewer DDA, NO umbra;
      // unlit areas sit in cool dim penumbra while placed colored lights show their lit extent).
      If(uLightingMode.greaterThan(0.5).and(uLightingMode.lessThan(1.5)), () => {
        const penumbra = stylized.mul(vec3(0.19, 0.23, 0.32));
        If(uLosMethod.lessThan(0.5), () => {
          // Pure Grid-DDA placed lights on top of cool penumbra
          const samplePos = positionWorld.add(n.mul(0.03));
          const lightAccum = vec3(0.0).toVar();
          const lCount = int(uLightCount);

          Loop(MAX_LIGHTS, ({ i }) => {
            If(i.greaterThanEqual(lCount), () => {
              Break();
            });
            const lPos = uLightPos.element(i).toVar();
            const lColRad = uLightColorRadius.element(i).toVar();
            const toLight = lPos.sub(samplePos);
            const lDist = length(toLight);
            const radius = max(lColRad.w, float(0.1));

            If(lDist.lessThan(radius), () => {
              const lVis = computePlacedLightSoftVis(lPos, samplePos);
              If(lVis.greaterThan(0.001), () => {
                const lDir = toLight.div(max(lDist, float(0.001)));
                const atten = pow(clamp(float(1.0).sub(lDist.div(radius)), 0.0, 1.0), 1.65);
                const lambert = max(dot(n, lDir), float(0.28));
                lightAccum.assign(lightAccum.add(lColRad.xyz.mul(atten.mul(lambert).mul(lVis))));
              });
            });
          });
          finalColor.assign(penumbra.add(stylized.mul(lightAccum)));
        }).Else(() => {
          // Cubemap Shadows & Hybrid: cool stylized penumbra here; hardware PointLights supply lit pools via colorNode!
          finalColor.assign(penumbra);
        });
      }).ElseIf(uLightingMode.greaterThan(1.5).and(abs(uLosMethod.sub(1.0)).greaterThan(0.25)), () => {
        // Modes 2 & 3 with Grid-DDA or Hybrid observer LoS
        const samplePos = positionWorld.add(n.mul(0.03));
        const losVis = sharedLosVisNode;

        // Mode 2: Line-of-Sight Only (soft penumbra transitioning cleanly to pitch-black semantic umbra,
        // or dimmed preview floor when uLosDimFloor > 0 for owner token-selection preview)
        If(uLightingMode.lessThan(2.5), () => {
          const effectiveVis = mix(uLosDimFloor, float(1.0), losVis);
          finalColor.assign(stylized.mul(effectiveVis));
        })
          // Mode 3: LoS + Placed Colored Lights (semantic umbra vs dim cool penumbra vs lit colored light)
          .Else(() => {
            If(losVis.lessThan(0.001), () => {
              finalColor.assign(vec3(0.0));
            }).Else(() => {
              const penumbra = stylized.mul(vec3(0.19, 0.23, 0.32));

              // In pure Grid-DDA mode (uLosMethod == 0), accumulate soft Grid-DDA colored lights here.
              // In Hybrid mode (uLosMethod == 2), hardware cubemap PointLights supply the smooth
              // colored lighting & light bleed (strictly masked by `losVis` in `colorNode` below),
              // while `emissiveNode` supplies the crisp non-semantic cool penumbra!
              If(uLosMethod.lessThan(0.5), () => {
                const lightAccum = vec3(0.0).toVar();
                const lCount = int(uLightCount);

                Loop(MAX_LIGHTS, ({ i }) => {
                  If(i.greaterThanEqual(lCount), () => {
                    Break();
                  });
                  const lPos = uLightPos.element(i).toVar();
                  const lColRad = uLightColorRadius.element(i).toVar();
                  const toLight = lPos.sub(samplePos);
                  const lDist = length(toLight);
                  const radius = max(lColRad.w, float(0.1));

                  If(lDist.lessThan(radius), () => {
                    const lVis = computePlacedLightSoftVis(lPos, samplePos);
                    If(lVis.greaterThan(0.001), () => {
                      const lDir = toLight.div(max(lDist, float(0.001)));
                      const atten = pow(clamp(float(1.0).sub(lDist.div(radius)), 0.0, 1.0), 1.65);
                      const lambert = max(dot(n, lDir), float(0.28));
                      lightAccum.assign(lightAccum.add(lColRad.xyz.mul(atten.mul(lambert).mul(lVis))));
                    });
                  });
                });

                const litByPlaced = stylized.mul(lightAccum);
                finalColor.assign(penumbra.add(litByPlaced).mul(losVis));
              }).Else(() => {
                // Hybrid mode: soft non-semantic cool penumbra gated strictly by soft observer LoS
                finalColor.assign(penumbra.mul(losVis));
              });
            });
          });
      });

      return finalColor;
    })();

  const makeSwitchableMaterial = (
    baseColorNode: Vec3Node,
    isFloor: boolean,
    isToken: boolean,
    isTranslucentWall = false,
    isJoint = false
  ): MeshPhysicalNodeMaterial => {
    const mat = new MeshPhysicalNodeMaterial({
      roughness: isToken ? 0.42 : 0.78,
      metalness: isToken ? 0.14 : 0.04,
      transparent: isTranslucentWall,
      opacity: isTranslucentWall ? 0.58 : 1.0,
    });

    const isBuilderLights = uLightingMode.greaterThan(0.5).and(uLightingMode.lessThan(1.5));
    const isLosMode = uLightingMode.greaterThan(1.5);
    const isCubemapMethod = abs(uLosMethod.sub(1.0)).lessThan(0.25);
    const isHybridMethod = uLosMethod.greaterThan(1.5);

    const isCubemapLosOnly = isLosMode.and(isCubemapMethod);
    const useObserverDda = isLosMode.and(isCubemapMethod.not());

    // Evaluate multi-viewer soft LoS ONCE per fragment (ONLY in LoS modes — never in see-everything or see-everything-lights!)
    const sharedLosVis = Fn(() => {
      const vis = float(1.0).toVar();
      If(useObserverDda, () => {
        const n = normalize(normalWorld);
        const samplePos = positionWorld.add(n.mul(0.025));
        vis.assign(computeMultiViewerSoftLos(samplePos, n, float(1.0), float(isFloor ? 1.0 : 0.0)));
      });
      return vis;
    })();

    const shaded = buildShadedSurfaceColor(
      baseColorNode,
      sharedLosVis,
      isFloor,
      isToken,
      isTranslucentWall,
      isJoint
    );
    const stylizedPbrAlbedo = buildStylizedPbrAlbedo(
      baseColorNode,
      isFloor,
      isToken,
      isTranslucentWall,
      isJoint
    );

    // Shared PBR visibility mask for hardware PointLights:
    // - `see-everything-lights` + (`cubemap-shadows` or `hybrid`): 1.0 everywhere (no umbra!)
    // - `los-only` / `los-and-lights` + `cubemap-shadows`: 1.0 (hardware PointLights supply all lighting)
    // - `los-and-lights` + `hybrid`: `sharedLosVis` (strictly 0.0 in out-of-LoS umbra!)
    // - `los-only` + `hybrid`: 0.0 (pure Cached Octahedral PCSS renders LoS Only cleanly without viewer shadow passes)
    // - `see-everything` or `grid-dda`: 0.0 (emissive TSL shader supplies all lighting)
    const isLosWithLights = uLightingMode.greaterThan(2.5);
    const pbrMask = select(
      isBuilderLights.and(isCubemapMethod.or(isHybridMethod)),
      float(1.0),
      select(isCubemapLosOnly, float(1.0), select(isLosWithLights.and(isHybridMethod), sharedLosVis, float(0.0)))
    );

    mat.colorNode = Fn(() => {
      applyForegroundStipple(float(isFloor ? 1.0 : 0.0));
      return stylizedPbrAlbedo.mul(pbrMask);
    })();

    // Zero BOTH dielectric specular AND metallic reflectance in out-of-LoS Hybrid umbra!
    mat.specularIntensityNode = pbrMask;
    mat.metalnessNode = float(isToken ? 0.14 : 0.04).mul(pbrMask);
    mat.emissiveNode = select(isCubemapLosOnly, vec3(0.0), shaded);

    return mat;
  };

  const wallMaterial = makeSwitchableMaterial(instanceColor, false, false, false, false);
  const floorMaterial = makeSwitchableMaterial(instanceColor, true, false, false, false);
  const wallJointMaterial = makeSwitchableMaterial(instanceColor, false, false, false, true);
  const floorJointMaterial = makeSwitchableMaterial(instanceColor, true, false, false, true);
  const translucentWallMaterial = makeSwitchableMaterial(instanceColor, false, false, true, false);

  // Visual light-source fixture material:
  // Hides out-of-LoS light bulbs in LoS modes (Grid-DDA and Hybrid), while showing ALL light bulbs
  // in `see-everything-lights` builder mode (uLightingMode == 1).
  const lightFixtureMaterial = new MeshBasicNodeMaterial();
  lightFixtureMaterial.colorNode = Fn(() => {
    const outCol = instanceColor.toVar();
    const useDdaGate = uLightingMode.greaterThan(1.5).and(abs(uLosMethod.sub(1.0)).greaterThan(0.25));
    If(useDdaGate, () => {
      const vis = computeMultiViewerSoftLos(positionWorld, vec3(0.0, 1.0, 0.0), float(0.0), float(0.0));
      Discard(vis.lessThan(0.001));
      outCol.assign(instanceColor.mul(vis));
    });
    return outCol;
  })();

  // Exact semantic cell visibility check used by parity overlay & offscreen readback:
  // - In `octahedral-pcss` mode: checks the 2×2 octahedral texel quad around `dir` first.
  //   99%+ of queries resolve directly from the cached atlas (all 4 corners agree); only
  //   sub-texel grazing rays straddling a sharp wall corner within ±0.5 texel (~0.1°) or
  //   beyond `OCT_MAX_DIST` invoke the analytical `traceDdaVisible` tie-breaker!
  // - In direct multi-sample modes: checks exact multi-sample DDA union vs CPU.
  const computeSemanticParityGpuVis = Fn(([targetPos]: [Vec3Node]) => {
    const targetVar = targetPos.toVar();
    const result = float(0.0).toVar();

    If(uSoftMode.lessThan(0.5), () => {
      const vCount = int(uViewerCount);
      Loop(MAX_VIEWERS, ({ i }) => {
        If(i.greaterThanEqual(vCount), () => {
          Break();
        });
        const rawEye = uViewerPos.element(i).toVar();
        const eyeVar = rawEye
          .add(vec3(DDA_ORIGIN_BIAS_X, DDA_ORIGIN_BIAS_Y, DDA_ORIGIN_BIAS_Z))
          .toVar();
        const delta = targetVar.sub(eyeVar).toVar();
        const dist = length(delta).toVar();
        If(dist.lessThanEqual(0.05), () => {
          result.assign(1.0);
          Break();
        })
          .ElseIf(dist.greaterThanEqual(float(OCT_MAX_DIST - 0.1)), () => {
            const exactVis = traceDdaVisible(rawEye, targetVar);
            If(exactVis.greaterThan(0.5), () => {
              result.assign(1.0);
              Break();
            });
          })
          .Else(() => {
            const threshold = dist.sub(0.025).toVar();
            const quadRange = sampleOctAtlasQuadMinMax(float(i), delta.div(dist));
            If(quadRange.x.greaterThanEqual(threshold), () => {
              // All 4 surrounding octahedral texels clear the target -> definitely visible
              result.assign(1.0);
              Break();
            }).ElseIf(quadRange.y.greaterThanEqual(threshold), () => {
              // Ray grazes a sharp silhouette within ±0.5 texel -> exact analytical tie-breaker
              const exactVis = traceDdaVisible(rawEye, targetVar);
              If(exactVis.greaterThan(0.5), () => {
                result.assign(1.0);
                Break();
              });
            });
          });
      });
    }).Else(() => {
      const softVis = computeMultiViewerSoftLos(targetVar, vec3(0.0, 1.0, 0.0), float(0.0), float(0.0));
      result.assign(select(softVis.greaterThan(0.001), float(1.0), float(0.0)));
    });

    return result;
  });

  // 3D Parity Probe Overlay Material:
  const parityOverlayMaterial = new MeshBasicNodeMaterial();
  const cpuVisAttr = attribute('aCpuVis', 'float');
  const probePosAttr = attribute('aProbePos', 'vec3');
  parityOverlayMaterial.colorNode = Fn(() => {
    const gpuVis = computeSemanticParityGpuVis(probePosAttr);
    const cpuVis = select(cpuVisAttr.greaterThan(0.5), float(1.0), float(0.0));
    const mismatch = abs(gpuVis.sub(cpuVis)).greaterThan(0.5);
    const matchColor = select(
      gpuVis.greaterThan(0.5),
      vec3(0.14, 0.92, 0.44),
      vec3(0.24, 0.50, 0.96)
    );
    return select(mismatch, vec3(1.0, 0.0, 0.92), matchColor);
  })();

  const createdParityReadbackMaterials: MeshBasicNodeMaterial[] = [];
  const createParityReadbackMaterial = (probePositionsTex: THREE.DataTexture): MeshBasicNodeMaterial => {
    const probeTexNode = texture(probePositionsTex);
    const mat = new MeshBasicNodeMaterial();
    mat.colorNode = Fn(() => {
      const targetPos = probeTexNode.sample(uv()).level(mipZero).xyz;
      const gpuVis = computeSemanticParityGpuVis(targetPos);
      return vec4(gpuVis, gpuVis, gpuVis, 1.0);
    })();
    createdParityReadbackMaterials.push(mat);
    return mat;
  };

  const createdTokenMaterials: MeshPhysicalNodeMaterial[] = [];
  const createTokenMaterial = (baseHex: string): MeshPhysicalNodeMaterial => {
    const c = new THREE.Color(baseHex);
    const mat = makeSwitchableMaterial(vec3(c.r, c.g, c.b), false, true, false);
    createdTokenMaterials.push(mat);
    return mat;
  };

  return {
    wallMaterial,
    floorMaterial,
    wallJointMaterial,
    floorJointMaterial,
    translucentWallMaterial,
    lightFixtureMaterial,
    octahedralBakerMaterial,
    parityOverlayMaterial,
    createParityReadbackMaterial,
    createTokenMaterial,
    dispose: () => {
      wallMaterial.dispose();
      floorMaterial.dispose();
      wallJointMaterial.dispose();
      floorJointMaterial.dispose();
      translucentWallMaterial.dispose();
      lightFixtureMaterial.dispose();
      octahedralBakerMaterial.dispose();
      parityOverlayMaterial.dispose();
      for (const m of createdParityReadbackMaterials) {
        m.dispose();
      }
      createdParityReadbackMaterials.length = 0;
      for (const m of createdTokenMaterials) {
        m.dispose();
      }
      createdTokenMaterials.length = 0;
    },
  };
}
