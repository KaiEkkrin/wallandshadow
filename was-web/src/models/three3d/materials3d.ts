import * as THREE from 'three';
import {
  MeshBasicNodeMaterial,
  MeshStandardNodeMaterial,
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
} from './gridDda3d';
import { OccupancyGrid3D } from './occupancyGrid3d';
import { LightingMode, LosMethod, StippleMode, StylizedMode } from './types';

export const MAX_VIEWERS = 8;
export const MAX_LIGHTS = 16;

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
  uStippleMode: UniformNode<'float', number>;
  uTargetPos: UniformNode<'vec3', THREE.Vector3>;
  uCameraForward: UniformNode<'vec3', THREE.Vector3>;
  uOccTex: THREE.DataTexture;
}

export function styleModeToIndex(mode: StylizedMode): number {
  if (mode === 'diorama') return 0;
  if (mode === 'toon') return 1;
  if (mode === 'luminous') return 2;
  return 3;
}

export function lightingModeToIndex(mode: LightingMode): number {
  if (mode === 'see-everything') return 0;
  if (mode === 'los-only') return 1;
  return 2;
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

export function createSandboxUniforms(grid: OccupancyGrid3D): SandboxShaderUniforms {
  const viewerVecs = Array.from({ length: MAX_VIEWERS }, () => new THREE.Vector3());
  const lightPosVecs = Array.from({ length: MAX_LIGHTS }, () => new THREE.Vector3());
  const lightColVecs = Array.from({ length: MAX_LIGHTS }, () => new THREE.Vector4(1, 1, 1, 8));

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
    uStippleMode: uniform(1),
    uTargetPos: uniform(new THREE.Vector3(0.5, 0.5, 0.5)),
    uCameraForward: uniform(new THREE.Vector3(0, -0.7, -0.7).normalize()),
    uOccTex: grid.getTexture(),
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
  wallMaterial: MeshStandardNodeMaterial;
  floorMaterial: MeshStandardNodeMaterial;
  wallJointMaterial: MeshStandardNodeMaterial;
  floorJointMaterial: MeshStandardNodeMaterial;
  translucentWallMaterial: MeshStandardNodeMaterial;
  parityOverlayMaterial: MeshBasicNodeMaterial;
  createParityReadbackMaterial: (probePositionsTex: THREE.DataTexture) => MeshBasicNodeMaterial;
  createTokenMaterial: (baseHex: string) => MeshStandardNodeMaterial;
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
    uStippleMode,
    uTargetPos,
    uCameraForward,
    uOccTex,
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

  // Exact analytical 3D Grid-DDA in TSL matching CPU `traceRayDda3D` (square3d 3-slab & hex3d 4-slab)
  const traceDdaVisible = Fn(([rawOrigin, target]: [Vec3Node, Vec3Node]) => {
    const origin = rawOrigin.add(vec3(DDA_ORIGIN_BIAS_X, DDA_ORIGIN_BIAS_Y, DDA_ORIGIN_BIAS_Z));
    const delta = target.sub(origin);
    const dist = length(delta);
    const visible = float(1.0).toVar();

    If(dist.greaterThan(0.001), () => {
      const dir = delta.div(dist);
      const maxT = max(float(0.0), dist.sub(0.015));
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

        Loop(72, () => {
          const tNext = min(tMaxX, min(tMaxY, tMaxZ));
          If(tNext.greaterThanEqual(maxT), () => {
            Break();
          });

          If(tMaxX.lessThanEqual(tMaxY).and(tMaxX.lessThanEqual(tMaxZ)), () => {
            const fx = select(stepX.greaterThan(0.0), cx.add(1.0), cx);
            const hit = sampleBlocksSight(fx, cy, cz, float(0.0));
            If(hit.greaterThan(0.5), () => {
              visible.assign(0.0);
              Break();
            });
            cx.assign(cx.add(stepX));
            tMaxX.assign(tMaxX.add(invX));
          })
            .ElseIf(tMaxZ.lessThanEqual(tMaxY), () => {
              const fz = select(stepZ.greaterThan(0.0), cz.add(1.0), cz);
              const hit = sampleBlocksSight(cx, cy, fz, float(1.0));
              If(hit.greaterThan(0.5), () => {
                visible.assign(0.0);
                Break();
              });
              cz.assign(cz.add(stepZ));
              tMaxZ.assign(tMaxZ.add(invZ));
            })
            .Else(() => {
              const fy = select(stepY.greaterThan(0.0), cy.add(1.0), cy);
              const hit = sampleBlocksSight(cx, fy, cz, float(3.0));
              If(hit.greaterThan(0.5), () => {
                visible.assign(0.0);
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

        Loop(72, () => {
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
            Break();
          });

          If(t0.lessThanEqual(t1).and(t0.lessThanEqual(t2)).and(t0.lessThanEqual(tMaxY)), () => {
            const fqHit = select(d0.greaterThan(0.0), cq, cq.sub(1.0));
            const hit = sampleBlocksSight(fqHit, cy, cr, float(0.0));
            If(hit.greaterThan(0.5), () => {
              visible.assign(0.0);
              Break();
            });
            cq.assign(select(d0.greaterThan(0.0), cq.add(1.0), cq.sub(1.0)));
          })
            .ElseIf(t1.lessThanEqual(t2).and(t1.lessThanEqual(tMaxY)), () => {
              const frHit = select(d1.greaterThan(0.0), cr, cr.sub(1.0));
              const hit = sampleBlocksSight(cq, cy, frHit, float(1.0));
              If(hit.greaterThan(0.5), () => {
                visible.assign(0.0);
                Break();
              });
              cr.assign(select(d1.greaterThan(0.0), cr.add(1.0), cr.sub(1.0)));
            })
            .ElseIf(t2.lessThanEqual(tMaxY), () => {
              const fqHit = select(d2.greaterThan(0.0), cq, cq.add(1.0));
              const frHit = select(d2.greaterThan(0.0), cr, cr.sub(1.0));
              const hit = sampleBlocksSight(fqHit, cy, frHit, float(2.0));
              If(hit.greaterThan(0.5), () => {
                visible.assign(0.0);
                Break();
              });
              cq.assign(select(d2.greaterThan(0.0), cq.sub(1.0), cq.add(1.0)));
              cr.assign(select(d2.greaterThan(0.0), cr.add(1.0), cr.sub(1.0)));
            })
            .Else(() => {
              const fyHit = select(stepY.greaterThan(0.0), cy.add(1.0), cy);
              const hit = sampleBlocksSight(cq, fyHit, cr, float(3.0));
              If(hit.greaterThan(0.5), () => {
                visible.assign(0.0);
                Break();
              });
              cy.assign(cy.add(stepY));
              tMaxY.assign(tMaxY.add(invY));
            });
        });
      });
    });

    return visible;
  });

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

      // Mode 1: Fixed-world Corridor Cone (+50% wider: inner 1.72, outer 3.98 world units)
      If(uStippleMode.lessThan(1.5), () => {
        const isAboveBaseFloor = isFloorFlag.lessThan(0.5).or(worldP.y.greaterThan(uTargetPos.y.add(0.35)));
        If(isAboveBaseFloor, () => {
          const closerMargin = targetDist.sub(0.55).sub(fragAlong);
          If(closerMargin.greaterThan(0.0), () => {
            const closestOnRay = cameraPosition.add(viewDir.mul(fragAlong));
            const radialDist = length(worldP.sub(closestOnRay));
            const radialMask = float(1.0).sub(smoothstep(1.72, 3.98, radialDist));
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

  // Builds the shared stylized + LoS + placed-lights color node for walls, floors, joints, and tokens.
  const buildShadedSurfaceColor = (
    baseColorNode: Vec3Node,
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

      // Face-edge proximity mask in [0, 1] (1 near cell/wall border, 0 in center).
      // Joint strips represent the cell boundary itself, so suppress panel-UV micro-stripes on joints.
      const edgeDistX = min(uvCoord.x, float(1.0).sub(uvCoord.x));
      const edgeDistY = min(uvCoord.y, float(1.0).sub(uvCoord.y));
      const edgeMin = min(edgeDistX, edgeDistY);
      const rawThinBorder = float(1.0).sub(smoothstep(0.02, 0.065, edgeMin));
      const rawSoftBevel = float(1.0).sub(smoothstep(0.04, 0.16, edgeMin));
      const thinBorder = isJoint ? float(0.0) : rawThinBorder;
      const softBevel = isJoint ? float(0.0) : rawSoftBevel;

      // World-height grounding cue (subtle cavity darkening near Y=0 seams & floor junctions)
      const localY = fract(positionWorld.y);
      const bottomCrease = float(1.0).sub(smoothstep(0.0, 0.18, localY));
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

      // ---- Style 0: Tabletop Diorama (angled key + hemi + beveled edge highlight + cavity AO) ----
      If(uStyleMode.lessThan(0.5), () => {
        const keyColor = vec3(1.08, 1.01, 0.90).mul(ndlKey.mul(0.78));
        const fillColor = vec3(0.56, 0.70, 0.94).mul(ndlFill.mul(0.32));
        const hemiColor = mix(vec3(0.18, 0.21, 0.29), vec3(0.46, 0.50, 0.58), hemi);
        const lit = baseColorNode.mul(keyColor.add(fillColor).add(hemiColor)).mul(orientContrast);
        const cavityAo = isFloor || isToken ? float(1.0) : float(1.0).sub(bottomCrease.mul(0.24));
        const edgeAccent = isToken
          ? fresnel.mul(0.26)
          : isJoint
            ? (isFloor ? float(0.06) : topCapMask.mul(0.16).add(0.06))
            : thinBorder.mul(isFloor ? 0.10 : 0.18).add(topCapMask.mul(isFloor ? 0.0 : 0.14));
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
            : isJoint
              ? (isFloor ? float(0.52) : smoothstep(0.72, 0.88, fresnel).mul(0.6))
              : max(thinBorder.mul(0.55), smoothstep(0.72, 0.88, fresnel).mul(0.6));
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
            : isJoint
              ? (isFloor ? float(0.38) : topCapMask.mul(0.45).add(0.52))
              : max(thinBorder.mul(isFloor ? 0.35 : 0.72), softBevel.mul(isFloor ? 0.08 : 0.18)).add(
                  topCapMask.mul(isFloor ? 0.0 : 0.45)
                );
          stylized.assign(deepCore.add(rimHue.mul(rimStrength)));
        })
        // ---- Style 3: Neutral Clay Debug ----
        .Else(() => {
          const clayBase = isToken ? baseColorNode : vec3(0.74, 0.76, 0.79);
          const clayShade = ndlKey.mul(0.68).add(hemi.mul(0.32));
          const gridLine = isToken ? float(0.0) : isJoint ? float(0.14) : thinBorder.mul(0.14);
          stylized.assign(mix(clayBase.mul(clayShade), vec3(0.22, 0.25, 0.30), gridLine));
        });

      // Distinct cyan-glass tint on reserved occupancy=2 translucent test walls
      if (isTranslucentWall) {
        stylized.assign(mix(stylized, vec3(0.28, 0.88, 0.96), 0.55));
      }

      // ---- 2) Lighting & Semantic Line-of-Sight Composition ----
      const finalColor = stylized.toVar();

      const useDda = uLightingMode.greaterThan(0.5).and(abs(uLosMethod.sub(1.0)).greaterThan(0.25));

      If(useDda, () => {
        const samplePos = positionWorld.add(n.mul(0.03));

        const losVisible = float(0.0).toVar();
        const vCount = int(uViewerCount);

        Loop(MAX_VIEWERS, ({ i }) => {
          If(i.greaterThanEqual(vCount), () => {
            Break();
          });
          const viewerEye = uViewerPos.element(i);
          const hitVis = traceDdaVisible(viewerEye, samplePos);
          If(hitVis.greaterThan(0.5), () => {
            losVisible.assign(1.0);
            Break();
          });
        });

        // Mode 1: Line-of-Sight Only (white LoS vs pitch-black semantic umbra)
        If(uLightingMode.lessThan(1.5), () => {
          finalColor.assign(stylized.mul(losVisible));
        })
          // Mode 2: LoS + Placed Colored Lights (semantic umbra vs dim cool penumbra vs lit colored light)
          .Else(() => {
            If(losVisible.lessThan(0.5), () => {
              finalColor.assign(vec3(0.0));
            }).Else(() => {
              const lightAccum = vec3(0.0).toVar();
              const lCount = int(uLightCount);

              Loop(MAX_LIGHTS, ({ i }) => {
                If(i.greaterThanEqual(lCount), () => {
                  Break();
                });
                const lPos = uLightPos.element(i);
                const lColRad = uLightColorRadius.element(i);
                const toLight = lPos.sub(samplePos);
                const lDist = length(toLight);
                const radius = max(lColRad.w, float(0.1));

                If(lDist.lessThan(radius), () => {
                  const lVis = traceDdaVisible(lPos, samplePos);
                  If(lVis.greaterThan(0.5), () => {
                    const lDir = toLight.div(max(lDist, float(0.001)));
                    const atten = pow(clamp(float(1.0).sub(lDist.div(radius)), 0.0, 1.0), 1.65);
                    const lambert = max(dot(n, lDir), float(0.28));
                    lightAccum.assign(lightAccum.add(lColRad.xyz.mul(atten.mul(lambert))));
                  });
                });
              });

              const penumbra = stylized.mul(vec3(0.19, 0.23, 0.32));
              const litByPlaced = stylized.mul(lightAccum);
              finalColor.assign(penumbra.add(litByPlaced));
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
  ): MeshStandardNodeMaterial => {
    const mat = new MeshStandardNodeMaterial({
      roughness: isToken ? 0.42 : 0.78,
      metalness: isToken ? 0.14 : 0.04,
      transparent: isTranslucentWall,
      opacity: isTranslucentWall ? 0.58 : 1.0,
    });

    const shaded = buildShadedSurfaceColor(baseColorNode, isFloor, isToken, isTranslucentWall, isJoint);
    const isCubemapOnly = uLightingMode.greaterThan(0.5).and(abs(uLosMethod.sub(1.0)).lessThan(0.25));
    const isHybrid = uLightingMode.greaterThan(0.5).and(uLosMethod.greaterThan(1.5));

    const stippledBase = Fn(() => {
      applyForegroundStipple(float(isFloor ? 1.0 : 0.0));
      return baseColorNode;
    })();

    mat.colorNode = select(
      isCubemapOnly,
      stippledBase,
      select(isHybrid, stippledBase.mul(0.35), vec3(0.0))
    );
    mat.emissiveNode = select(
      isCubemapOnly,
      vec3(0.0),
      select(isHybrid, shaded.mul(0.88), shaded)
    );

    return mat;
  };

  const wallMaterial = makeSwitchableMaterial(instanceColor, false, false, false, false);
  const floorMaterial = makeSwitchableMaterial(instanceColor, true, false, false, false);
  const wallJointMaterial = makeSwitchableMaterial(instanceColor, false, false, false, true);
  const floorJointMaterial = makeSwitchableMaterial(instanceColor, true, false, false, true);
  const translucentWallMaterial = makeSwitchableMaterial(instanceColor, false, false, true, false);

  // 3D Parity Probe Overlay Material:
  // `aCpuVis` carries CPU semantic visibility; `aProbePos` carries exact cell center so the entire
  // marker sphere evaluates parity at the exact semantic cell center (zero grazing-rim false positives).
  const parityOverlayMaterial = new MeshBasicNodeMaterial();
  const cpuVisAttr = attribute('aCpuVis', 'float');
  const probePosAttr = attribute('aProbePos', 'vec3');
  parityOverlayMaterial.colorNode = Fn(() => {
    const gpuVis = float(0.0).toVar();
    const vCount = int(uViewerCount);
    Loop(MAX_VIEWERS, ({ i }) => {
      If(i.greaterThanEqual(vCount), () => {
        Break();
      });
      const hitVis = traceDdaVisible(uViewerPos.element(i), probePosAttr);
      If(hitVis.greaterThan(0.5), () => {
        gpuVis.assign(1.0);
        Break();
      });
    });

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
      const gpuVis = float(0.0).toVar();
      const vCount = int(uViewerCount);
      Loop(MAX_VIEWERS, ({ i }) => {
        If(i.greaterThanEqual(vCount), () => {
          Break();
        });
        const hitVis = traceDdaVisible(uViewerPos.element(i), targetPos);
        If(hitVis.greaterThan(0.5), () => {
          gpuVis.assign(1.0);
          Break();
        });
      });
      return vec4(gpuVis, gpuVis, gpuVis, 1.0);
    })();
    createdParityReadbackMaterials.push(mat);
    return mat;
  };

  const createdTokenMaterials: MeshStandardNodeMaterial[] = [];
  const createTokenMaterial = (baseHex: string): MeshStandardNodeMaterial => {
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
    parityOverlayMaterial,
    createParityReadbackMaterial,
    createTokenMaterial,
    dispose: () => {
      wallMaterial.dispose();
      floorMaterial.dispose();
      wallJointMaterial.dispose();
      floorJointMaterial.dispose();
      translucentWallMaterial.dispose();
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
