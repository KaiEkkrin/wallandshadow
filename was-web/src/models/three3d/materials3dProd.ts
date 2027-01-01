import * as THREE from 'three';
import {
  MeshBasicNodeMaterial,
  Node,
  TextureNode,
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
} from 'three/tsl';

import { type ShadowMapSize3D } from './displaySettings3d';
import { HALF_SQRT3, HEX_APOTHEM, INV_SQRT3 } from './grid3d';
import {
  DDA_ORIGIN_BIAS_X,
  DDA_ORIGIN_BIAS_Y,
  DDA_ORIGIN_BIAS_Z,
  ENABLE_UPPER_LEDGE_FLOOR_VISIBILITY,
  MAX_DDA_STEPS,
} from './gridDda3d';
import {
  LIGHT_ATLAS_COLS,
  LIGHT_ATLAS_ROWS,
  LIGHT_DISTANCE_SCALE,
} from './lightAtlas3d';
import { MAX_LIGHTS, MAX_VIEWERS } from './materials3d';
import {
  OCT_ATLAS_COLS,
  OCT_ATLAS_ROWS,
  OCT_MAX_DIST,
  OCT_TILE_SIZE,
} from './octahedral3d';
import { OccupancyGrid3D } from './occupancyGrid3d';
import { type GridType3D } from './types';

// 13-tap 2D Vogel disk offsets (unit radius <= 1.0) for IGN-rotated hybrid boundary analytical DDA.
const HYBRID_DDA_TAP_COUNT = 13;
const GOLDEN_ANGLE = 2.399963229728653;
const VOGEL_DISK_HYBRID: readonly (readonly [number, number])[] = Array.from(
  { length: HYBRID_DDA_TAP_COUNT },
  (_, idx) => {
    if (idx === 0) return [0, 0] as const;
    const r = Math.sqrt((idx + 0.5) / HYBRID_DDA_TAP_COUNT);
    const theta = idx * GOLDEN_ANGLE;
    return [Math.cos(theta) * r, Math.sin(theta) * r] as const;
  }
);

// 8-tap 2D Vogel disk offsets (unit radius <= 1.0) for IGN-rotated soft octahedral light PCF.
const LIGHT_PCF_TAP_COUNT = 8;
const VOGEL_DISK_LIGHT_PCF: readonly (readonly [number, number])[] = Array.from(
  { length: LIGHT_PCF_TAP_COUNT },
  (_, idx) => {
    const r = Math.sqrt((idx + 0.5) / LIGHT_PCF_TAP_COUNT);
    const theta = idx * GOLDEN_ANGLE;
    return [Math.cos(theta) * r, Math.sin(theta) * r] as const;
  }
);

// Physical observer eye radius and conservative inner/outer guard-probe angles (matching materials3d.ts).
const HYBRID_EYE_RADIUS = 0.045;
const HYBRID_INNER_PROBE_ANG = 0.016;
const HYBRID_OUTER_PROBE_ANG = 0.11;

// Calibrated to match Phase 3 PointLight (intensity=22, decay=1.4, Lambert / PI) brightness at mid-room distances.
const LIGHT_INTENSITY_SCALE = 22.0 / Math.PI;
const LIGHT_PCF_DEPTH_BIAS = 0.025;

type FloatNode = Node<'float'>;
type Vec3Node = Node<'vec3'>;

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
): ProductionShaderUniforms {
  const viewerVecs = Array.from({ length: MAX_VIEWERS }, () => new THREE.Vector3());
  const lightPosVecs = Array.from({ length: MAX_LIGHTS }, () => new THREE.Vector3());
  const lightColVecs = Array.from({ length: MAX_LIGHTS }, () => new THREE.Vector4(1, 1, 1, 8));
  const lightTileIndices = Array.from({ length: MAX_LIGHTS }, (_, i) => i);
  const vogelVecs = VOGEL_DISK_HYBRID.map(([x, y]) => new THREE.Vector2(x, y));
  const lightPcfVecs = VOGEL_DISK_LIGHT_PCF.map(([x, y]) => new THREE.Vector2(x, y));
  const tileSizeNum: number = lightAtlasTileSize;

  return {
    uGridMin: uniform(new THREE.Vector3(grid.minX, grid.minY, grid.minZ)),
    uGridSize: uniform(new THREE.Vector3(grid.sizeX, grid.sizeY, grid.sizeZ)),
    uDefaultFloor: uniform(grid.defaultFloor ? 1 : 0),
    uViewerCount: uniform(1),
    uViewerPos: uniformArray(viewerVecs, 'vec3'),
    uLightCount: uniform(0),
    uLightPos: uniformArray(lightPosVecs, 'vec3'),
    uLightColorRadius: uniformArray(lightColVecs, 'vec4'),
    uLightTileIndex: uniformArray(lightTileIndices, 'float'),
    uLightAtlasTileSize: uniform(tileSizeNum),
    uLightingMode: uniform(0),
    uLosDimFloor: uniform(0.0),
    uStippleMode: uniform(1),
    uStippleWidth: uniform(1.0),
    uTargetPos: uniform(new THREE.Vector3(0.5, 0.5, 0.5)),
    uCameraForward: uniform(new THREE.Vector3(0, -0.7, -0.7).normalize()),
    uVogelDisk: uniformArray(vogelVecs, 'vec2'),
    uLightPcfDisk: uniformArray(lightPcfVecs, 'vec2'),
    occTexNode: texture(grid.getTexture()),
    octAtlasTexNode: texture(octAtlasTex),
    lightAtlasTexNode: texture(lightAtlasTex),
  };
}

/**
 * Lean production TSL material suite for 3D maps:
 * - Compile-time specialized to either `square3d` (3-slab DDA) or `hex3d` (4-slab DDA)
 * - Tabletop Diorama surface shading only
 * - Stippling modes `0` (off), `1` (corridor), `4` (y-slice)
 * - Hybrid octahedral-accelerated analytical Grid-DDA observer LoS
 * - Direct TSL PBR placed-light loop with 8-tap IGN-rotated soft octahedral PCF
 * - Tile-selective viewer & light baker materials indexed by `aTileIndex`
 *
 * All texture reads inside non-uniform branches/loops use `.level(float(0))` directly on
 * `TextureNode` instances so WGSL uniformity passes and texture swaps require no recompilation.
 */
export function createProductionMaterialBundle(
  gridType: GridType3D,
  uniforms: ProductionShaderUniforms
): ProductionMaterialBundle {
  const {
    uGridMin,
    uGridSize,
    uDefaultFloor,
    uViewerPos,
    uViewerCount,
    uLightCount,
    uLightPos,
    uLightColorRadius,
    uLightTileIndex,
    uLightAtlasTileSize,
    uLightingMode,
    uLosDimFloor,
    uStippleMode,
    uStippleWidth,
    uTargetPos,
    uVogelDisk,
    uLightPcfDisk,
    occTexNode,
    octAtlasTexNode,
    lightAtlasTexNode,
  } = uniforms;

  const mipZero = float(0.0);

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

      const decoded = floor(chVal.mul(2.0).add(0.5));
      result.assign(select(abs(decoded.sub(1.0)).lessThan(0.25), float(1.0), float(0.0)));
    });

    return result;
  });

  // Compile-time specialized analytical 3D Grid-DDA hit-distance tracer.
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

    if (gridType === 'square3d') {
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
    } else {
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
    }

    return vec2(hitDist, completed);
  });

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

    const halfTexel = float(0.5 / OCT_TILE_SIZE);
    const localU = clamp(px.mul(0.5).add(0.5), halfTexel, float(1.0).sub(halfTexel));
    const localV = clamp(pz.mul(0.5).add(0.5), halfTexel, float(1.0).sub(halfTexel));

    const col = mod(viewerIdxF, float(OCT_ATLAS_COLS));
    const row = floor(viewerIdxF.div(float(OCT_ATLAS_COLS)));
    const atlasU = col.add(localU).div(float(OCT_ATLAS_COLS));
    const atlasV = row.add(localV).div(float(OCT_ATLAS_ROWS));

    const texel = octAtlasTexNode.sample(vec2(atlasU, atlasV)).level(mipZero);
    return texel.x.add(texel.y.div(255.0)).mul(float(OCT_MAX_DIST));
  });

  const sampleLightAtlasDist = Fn(([tileIdxF, dirIn]: [FloatNode, Vec3Node]) => {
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

    const halfTexel = float(0.5).div(max(uLightAtlasTileSize, float(1.0)));
    const localU = clamp(px.mul(0.5).add(0.5), halfTexel, float(1.0).sub(halfTexel));
    const localV = clamp(pz.mul(0.5).add(0.5), halfTexel, float(1.0).sub(halfTexel));

    const col = mod(tileIdxF, float(LIGHT_ATLAS_COLS));
    const row = floor(tileIdxF.div(float(LIGHT_ATLAS_COLS)));
    const atlasU = col.add(localU).div(float(LIGHT_ATLAS_COLS));
    const atlasV = row.add(localV).div(float(LIGHT_ATLAS_ROWS));

    const texel = lightAtlasTexNode.sample(vec2(atlasU, atlasV)).level(mipZero);
    return texel.x.add(texel.y.div(255.0)).mul(float(OCT_MAX_DIST));
  });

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

    const t00 = octAtlasTexNode.sample(vec2(u0, v0)).level(mipZero);
    const t10 = octAtlasTexNode.sample(vec2(u1, v0)).level(mipZero);
    const t01 = octAtlasTexNode.sample(vec2(u0, v1)).level(mipZero);
    const t11 = octAtlasTexNode.sample(vec2(u1, v1)).level(mipZero);

    const d00 = t00.x.add(t00.y.div(255.0)).mul(float(OCT_MAX_DIST));
    const d10 = t10.x.add(t10.y.div(255.0)).mul(float(OCT_MAX_DIST));
    const d01 = t01.x.add(t01.y.div(255.0)).mul(float(OCT_MAX_DIST));
    const d11 = t11.x.add(t11.y.div(255.0)).mul(float(OCT_MAX_DIST));

    const minD = min(min(d00, d10), min(d01, d11));
    const maxD = max(max(d00, d10), max(d01, d11));
    return vec2(minD, maxD);
  });

  const probeOctRing = Fn(
    ([
      idxF,
      dir,
      tangent,
      bitangent,
      surfNormal,
      signedPlane,
      dist,
      useNormalCheck,
      ang,
      phaseRad,
      margin,
      countF,
    ]: [
      FloatNode,
      Vec3Node,
      Vec3Node,
      Vec3Node,
      Vec3Node,
      FloatNode,
      FloatNode,
      FloatNode,
      FloatNode,
      FloatNode,
      FloatNode,
      FloatNode,
    ]) => {
      const blockedCount = float(0.0).toVar();
      const minBlockedHit = float(OCT_MAX_DIST).toVar();
      const countInt = int(countF);
      const stepRad = float(6.2831853).div(max(countF, float(1.0)));

      Loop(8, ({ i }) => {
        If(i.greaterThanEqual(countInt), () => {
          Break();
        });
        const a = phaseRad.add(float(i).mul(stepRad));
        const pDir = normalize(
          dir
            .add(tangent.mul(cos(a).mul(ang)))
            .add(bitangent.mul(sin(a).mul(ang)))
        );
        const pDenom = dot(pDir, surfNormal);
        const validPlane = useNormalCheck.greaterThan(0.5).and(pDenom.lessThan(-0.005));
        const safeDenom = min(pDenom, float(-0.005));
        const expD = select(validPlane, min(dist, signedPlane.div(safeDenom)), dist);
        const hitD = sampleOctAtlasDist(idxF, pDir).toVar();
        If(hitD.lessThan(expD.sub(margin)), () => {
          blockedCount.assign(blockedCount.add(1.0));
          minBlockedHit.assign(min(minBlockedHit, hitD));
        });
      });

      return vec2(blockedCount, minBlockedHit);
    }
  );

  // 3-stage hybrid octahedral-accelerated analytical Grid-DDA soft LoS (matching materials3d.ts).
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
        const ndv = dot(surfNormal, dir.negate());
        const facing = useNormalCheck.lessThan(0.5).or(ndv.greaterThan(-0.01));

        If(facing, () => {
          const upRef = select(abs(dir.y).lessThan(0.95), vec3(0.0, 1.0, 0.0), vec3(1.0, 0.0, 0.0));
          const tangent = normalize(cross(upRef, dir)).toVar();
          const bitangent = cross(dir, tangent).toVar();
          const signedPlane = dot(delta, surfNormal).toVar();

          const quadRange = sampleOctAtlasQuadMinMax(idxF, dir).toVar();
          const clearThresh = dist.sub(0.008).toVar();
          const umbraThresh = dist.sub(0.055).toVar();
          const centerClear = quadRange.x.greaterThanEqual(clearThresh);
          const centerUmbra = quadRange.y.lessThan(umbraThresh);

          const needsExactDda = float(1.0).toVar();

          // Stage 1: Center 2x2 octahedral quad is unambiguously clear.
          If(centerClear, () => {
            const innerRing = probeOctRing(
              idxF,
              dir,
              tangent,
              bitangent,
              surfNormal,
              signedPlane,
              dist,
              useNormalCheck,
              float(HYBRID_INNER_PROBE_ANG),
              float(Math.PI * 0.25),
              float(0.008),
              float(4.0)
            );

            If(innerRing.x.lessThan(0.5), () => {
              const outerRing = probeOctRing(
                idxF,
                dir,
                tangent,
                bitangent,
                surfNormal,
                signedPlane,
                dist,
                useNormalCheck,
                float(HYBRID_OUTER_PROBE_ANG),
                float(0.0),
                float(0.008),
                float(4.0)
              ).toVar();

              If(outerRing.x.lessThan(0.5), () => {
                vis.assign(1.0);
                needsExactDda.assign(0.0);
              }).Else(() => {
                const minBlocker = outerRing.y;
                const neededAng = clamp(
                  float(HYBRID_EYE_RADIUS)
                    .mul(max(float(0.0), dist.sub(minBlocker)))
                    .div(max(minBlocker, float(0.45)).mul(max(dist, float(0.45))))
                    .add(0.008),
                  float(HYBRID_INNER_PROBE_ANG),
                  float(HYBRID_OUTER_PROBE_ANG)
                ).toVar();

                If(neededAng.lessThanEqual(float(HYBRID_INNER_PROBE_ANG + 0.0005)), () => {
                  vis.assign(1.0);
                  needsExactDda.assign(0.0);
                }).ElseIf(neededAng.lessThan(float(HYBRID_OUTER_PROBE_ANG * 0.72)), () => {
                  const midRing = probeOctRing(
                    idxF,
                    dir,
                    tangent,
                    bitangent,
                    surfNormal,
                    signedPlane,
                    dist,
                    useNormalCheck,
                    neededAng,
                    float(0.0),
                    float(0.008),
                    float(4.0)
                  );
                  If(midRing.x.lessThan(0.5), () => {
                    vis.assign(1.0);
                    needsExactDda.assign(0.0);
                  });
                });
              });
            });
          }).ElseIf(centerUmbra, () => {
            // Stage 2: Center 2x2 octahedral quad is unambiguously in umbra.
            const bMin = quadRange.x;
            const neededAng = clamp(
              float(HYBRID_EYE_RADIUS)
                .mul(max(float(0.0), dist.sub(bMin)))
                .div(max(bMin, float(0.45)).mul(max(dist, float(0.45))))
                .add(0.010),
              float(HYBRID_INNER_PROBE_ANG),
              float(HYBRID_OUTER_PROBE_ANG)
            ).toVar();

            const umbraRing = probeOctRing(
              idxF,
              dir,
              tangent,
              bitangent,
              surfNormal,
              signedPlane,
              dist,
              useNormalCheck,
              neededAng,
              float(0.0),
              float(0.055),
              float(8.0)
            );

            If(umbraRing.x.greaterThan(7.5), () => {
              vis.assign(0.0);
              needsExactDda.assign(0.0);
            });
          });

          // Stage 3: Exact 13-tap IGN-rotated analytical Grid-DDA on silhouettes/penumbrae.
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
        const evalPos = targetVar.toVar();
        const evalUseNormal = checkVar.toVar();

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

        const viewerVis = sampleOctahedralViewerSoftLos(
          viewerIdxF,
          viewerEye,
          evalPos,
          normVar,
          evalUseNormal
        );
        combined.assign(float(1.0).sub(float(1.0).sub(combined).mul(float(1.0).sub(viewerVis))));
        If(combined.greaterThan(0.999), () => {
          combined.assign(1.0);
          Break();
        });
      });

      return combined;
    }
  );

  // 8-tap IGN-rotated Vogel disk soft PCF visibility against a placed light's octahedral tile.
  const computeLightPcfVisibility = Fn(
    ([tileIdxF, lPos, samplePos, surfNormal, lDist, lDir]: [
      FloatNode,
      Vec3Node,
      Vec3Node,
      Vec3Node,
      FloatNode,
      Vec3Node,
    ]) => {
      const rayDir = lDir.negate().toVar();
      const upRef = select(abs(rayDir.y).lessThan(0.95), vec3(0.0, 1.0, 0.0), vec3(1.0, 0.0, 0.0));
      const tangent = normalize(cross(upRef, rayDir)).toVar();
      const bitangent = cross(rayDir, tangent).toVar();
      const angRadius = clamp(
        float(0.09).div(max(lDist, float(0.5))),
        float(0.014),
        float(0.085)
      ).toVar();
      const signedPlane = dot(samplePos.sub(lPos), surfNormal).toVar();

      const ign = fract(
        float(52.9829189).mul(
          fract(screenCoordinate.x.mul(0.06711056).add(screenCoordinate.y.mul(0.00583715)))
        )
      );
      const angle = ign.mul(6.2831853);
      const ca = cos(angle).toVar();
      const sa = sin(angle).toVar();

      const litAccum = float(0.0).toVar();
      Loop(LIGHT_PCF_TAP_COUNT, ({ i }) => {
        const disk = uLightPcfDisk.element(i);
        const rx = disk.x.mul(ca).sub(disk.y.mul(sa));
        const ry = disk.x.mul(sa).add(disk.y.mul(ca));
        const pDir = normalize(
          rayDir
            .add(tangent.mul(rx.mul(angRadius)))
            .add(bitangent.mul(ry.mul(angRadius)))
        );
        const pDenom = dot(pDir, surfNormal);
        const validPlane = pDenom.lessThan(-0.005);
        const safeDenom = min(pDenom, float(-0.005));
        const expD = select(validPlane, min(lDist, signedPlane.div(safeDenom)), lDist);
        const hitD = sampleLightAtlasDist(tileIdxF, pDir);
        litAccum.assign(
          litAccum.add(select(hitD.greaterThanEqual(expD.sub(LIGHT_PCF_DEPTH_BIAS)), float(1.0), float(0.0)))
        );
      });

      return litAccum.div(float(LIGHT_PCF_TAP_COUNT));
    }
  );

  // Tile-selective octahedral hit-distance baker material shared in structure by viewers & lights.
  const createTileBakerMaterial = (
    posArray: ReturnType<typeof uniformArray<'vec3'>>,
    maxSlots: number
  ): MeshBasicNodeMaterial => {
    const mat = new MeshBasicNodeMaterial();
    mat.lights = false;
    mat.toneMapped = false;
    const tileIdxAttr = attribute('aTileIndex', 'float');
    mat.colorNode = Fn(() => {
      const safeTileIdx = int(clamp(floor(tileIdxAttr.add(0.5)), 0.0, float(maxSlots - 1)));
      const uvC = uv();
      const localU = uvC.x;
      const localV = float(1.0).sub(uvC.y);
      const octUV = vec2(localU.mul(2.0).sub(1.0), localV.mul(2.0).sub(1.0));
      const dir = octDecodeDir(octUV);
      const origin = posArray.element(safeTileIdx).toVar();
      const hitDist = traceDdaHitDistEx(origin, dir, float(OCT_MAX_DIST)).x;

      const dNorm = clamp(hitDist.div(float(OCT_MAX_DIST)), 0.0, 1.0);
      const scaled = dNorm.mul(255.0);
      const hi = floor(scaled).div(255.0);
      const lo = fract(scaled);
      return vec4(hi, lo, 0.0, 1.0);
    })();
    return mat;
  };

  // 4x4 ordered Bayer screen-door dither threshold in [0, 1).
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

  // Production stippling: 0 = off, 1 = corridor cone, 4 = y-slice.
  const applyForegroundStipple = Fn(([isFloorFlag]: [FloatNode]) => {
    const fadeAmount = float(0.0).toVar();

    If(uStippleMode.greaterThan(0.5), () => {
      const worldP = positionWorld;
      If(uStippleMode.lessThan(1.5), () => {
        const toTarget = uTargetPos.sub(cameraPosition);
        const targetDist = length(toTarget);
        const viewDir = toTarget.div(max(targetDist, float(0.001)));
        const toFrag = worldP.sub(cameraPosition);
        const fragAlong = dot(toFrag, viewDir);

        const isAboveBaseFloor = isFloorFlag
          .lessThan(0.5)
          .or(worldP.y.greaterThan(uTargetPos.y.add(0.35)));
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
      }).Else(() => {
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

  const makeDioramaSurfaceMaterial = (
    isFloor: boolean,
    isToken: boolean,
    isJoint: boolean
  ): MeshBasicNodeMaterial => {
    const mat = new MeshBasicNodeMaterial();
    mat.lights = false;

    const roughness = isToken ? 0.42 : 0.78;
    const metalness = isToken ? 0.14 : 0.04;
    const alpha = roughness * roughness;
    const alpha2 = alpha * alpha;
    const kSmith = ((roughness + 1.0) * (roughness + 1.0)) / 8.0;
    const showSquareFloorBorder = isFloor && gridType === 'square3d' && !isJoint;

    // Render via `outputNode` rather than `colorNode` so `instanceColor` is read once
    // (avoiding NodeMaterial#setupDiffuseColor double-multiplying instanceColor) while
    // keeping depth testing, clipping, tone mapping, and output color space intact.
    mat.outputNode = Fn(() => {
      applyForegroundStipple(float(isFloor ? 1.0 : 0.0));

      const baseColor = instanceColor;
      const n = normalize(normalWorld);
      const vDir = normalize(cameraPosition.sub(positionWorld));

      let thinBorder: FloatNode = float(0.0);
      if (showSquareFloorBorder) {
        const uvCoord = uv();
        const edgeDistX = min(uvCoord.x, float(1.0).sub(uvCoord.x));
        const edgeDistY = min(uvCoord.y, float(1.0).sub(uvCoord.y));
        const edgeMin = min(edgeDistX, edgeDistY);
        thinBorder = float(1.0).sub(smoothstep(0.02, 0.065, edgeMin));
      }

      const localY = fract(positionWorld.y.sub(0.04));
      const verticalMask = clamp(float(1.0).sub(abs(n.y)), 0.0, 1.0);
      const bottomCrease = float(1.0).sub(smoothstep(0.0, 0.18, localY)).mul(verticalMask);
      const topCapMask = smoothstep(0.75, 0.96, n.y);
      const fresnel = pow(clamp(float(1.0).sub(abs(dot(n, vDir))), 0.0, 1.0), 2.6);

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

      const keyColor = vec3(1.08, 1.01, 0.90).mul(ndlKey.mul(0.78));
      const fillColor = vec3(0.56, 0.70, 0.94).mul(ndlFill.mul(0.32));
      const hemiColor = mix(vec3(0.18, 0.21, 0.29), vec3(0.46, 0.50, 0.58), hemi);
      const cavityAo = isFloor || isToken ? float(1.0) : float(1.0).sub(bottomCrease.mul(0.24));
      const edgeAccent = isToken
        ? fresnel.mul(0.26)
        : isFloor
          ? isJoint
            ? float(0.06)
            : thinBorder.mul(0.10)
          : topCapMask.mul(0.14);

      const diorama = baseColor
        .mul(keyColor.add(fillColor).add(hemiColor))
        .mul(orientContrast)
        .mul(cavityAo)
        .add(vec3(0.95, 0.93, 0.88).mul(edgeAccent));

      const evalPlacedLights = Fn(
        ([surfN, viewDir, albedo, lightSamplePos]: [
          Vec3Node,
          Vec3Node,
          Vec3Node,
          Vec3Node,
        ]) => {
          const f0 = mix(vec3(0.04, 0.04, 0.04), albedo, float(metalness));
          const ndv = max(dot(surfN, viewDir), float(0.001));
          const gV = ndv.div(ndv.mul(float(1.0 - kSmith)).add(float(kSmith)));

          const lightAccum = vec3(0.0).toVar();
          const lCount = int(uLightCount);

          Loop(MAX_LIGHTS, ({ i }) => {
            If(i.greaterThanEqual(lCount), () => {
              Break();
            });
            const tileIdxF = uLightTileIndex.element(i).toVar();
            const tileIdx = int(clamp(floor(tileIdxF.add(0.5)), 0.0, float(MAX_LIGHTS - 1)));
            const lPos = uLightPos.element(tileIdx).toVar();
            const lColRad = uLightColorRadius.element(tileIdx).toVar();
            const toLight = lPos.sub(lightSamplePos);
            const lDist = length(toLight);
            const cutoff = max(lColRad.w, float(0.1)).mul(float(LIGHT_DISTANCE_SCALE));

            If(lDist.lessThan(cutoff), () => {
              const lDir = toLight.div(max(lDist, float(0.001)));
              const ndl = dot(surfN, lDir);

              If(ndl.greaterThan(0.0), () => {
                const lVis = computeLightPcfVisibility(
                  tileIdxF,
                  lPos,
                  lightSamplePos,
                  surfN,
                  lDist,
                  lDir
                );

                If(lVis.greaterThan(0.001), () => {
                  const ratio = clamp(lDist.div(cutoff), 0.0, 1.0);
                  const r2 = ratio.mul(ratio);
                  const window = float(1.0).sub(r2.mul(r2));
                  const atten = window
                    .mul(window)
                    .div(pow(max(lDist, float(0.35)), float(1.4)).add(0.5));
                  const radiance = lColRad.xyz
                    .mul(atten.mul(float(LIGHT_INTENSITY_SCALE)).mul(lVis).mul(ndl));

                  const h = normalize(lDir.add(viewDir));
                  const ndh = max(dot(surfN, h), float(0.0));
                  const vdh = max(dot(viewDir, h), float(0.0));
                  const denom = ndh.mul(ndh).mul(float(alpha2 - 1.0)).add(1.0);
                  // PI factor cancels against LIGHT_INTENSITY_SCALE (22 / PI) to preserve Lambert/GGX energy ratio.
                  const dNoPi = float(alpha2).div(max(denom.mul(denom), float(1e-5)));
                  const gL = ndl.div(ndl.mul(float(1.0 - kSmith)).add(float(kSmith)));
                  const gTerm = gV.mul(gL);
                  const fTerm = f0.add(
                    vec3(1.0, 1.0, 1.0)
                      .sub(f0)
                      .mul(pow(clamp(float(1.0).sub(vdh), 0.0, 1.0), 5.0))
                  );
                  const specPi = fTerm
                    .mul(dNoPi.mul(gTerm))
                    .div(max(ndv.mul(ndl).mul(4.0), float(1e-4)));
                  const kD = vec3(1.0, 1.0, 1.0).sub(fTerm).mul(float(1.0 - metalness));

                  lightAccum.assign(lightAccum.add(radiance.mul(kD.mul(albedo).add(specPi))));
                });
              });
            });
          });

          return lightAccum;
        }
      );

      const finalColor = diorama.toVar();

      // Mode 1: See-everything + lights (penumbra + direct PBR lights, no viewer LoS).
      If(uLightingMode.greaterThan(0.5).and(uLightingMode.lessThan(1.5)), () => {
        const albedo = baseColor
          .mul(orientContrast)
          .mul(cavityAo)
          .add(vec3(0.90, 0.88, 0.84).mul(edgeAccent.mul(0.75)));
        const lightSamplePos = positionWorld.add(n.mul(0.03));
        const penumbra = diorama.mul(vec3(0.19, 0.23, 0.32));
        finalColor.assign(penumbra.add(evalPlacedLights(n, vDir, albedo, lightSamplePos)));
      }).ElseIf(uLightingMode.greaterThan(1.5), () => {
        const losSamplePos = positionWorld.add(n.mul(0.025));
        const losVis = computeMultiViewerSoftLos(
          losSamplePos,
          n,
          float(1.0),
          float(isFloor ? 1.0 : 0.0)
        );
        const effectiveVis = mix(uLosDimFloor, float(1.0), losVis);

        // Mode 2: LoS only.
        If(uLightingMode.lessThan(2.5), () => {
          finalColor.assign(diorama.mul(effectiveVis));
        }).Else(() => {
          // Mode 3: LoS + placed lights. Multiply placed lights strictly by losVis so
          // out-of-LoS pixels output exact vec3(0.0) when uLosDimFloor === 0.
          const penumbra = diorama.mul(vec3(0.19, 0.23, 0.32));
          const litPool = vec3(0.0).toVar();
          If(losVis.greaterThan(0.001), () => {
            const albedo = baseColor
              .mul(orientContrast)
              .mul(cavityAo)
              .add(vec3(0.90, 0.88, 0.84).mul(edgeAccent.mul(0.75)));
            const lightSamplePos = positionWorld.add(n.mul(0.03));
            litPool.assign(evalPlacedLights(n, vDir, albedo, lightSamplePos).mul(losVis));
          });
          finalColor.assign(penumbra.mul(effectiveVis).add(litPool));
        });
      });

      return vec4(max(finalColor, vec3(0.0, 0.0, 0.0)), float(1.0));
    })();

    return mat;
  };

  const wallMaterial = makeDioramaSurfaceMaterial(false, false, false);
  const floorMaterial = makeDioramaSurfaceMaterial(true, false, false);
  const wallJointMaterial = makeDioramaSurfaceMaterial(false, false, true);
  const floorJointMaterial = makeDioramaSurfaceMaterial(true, false, true);
  const tokenMaterial = makeDioramaSurfaceMaterial(false, true, false);

  // Light-source fixture bulb material: auto-multiplied by instanceColor on InstancedMesh.
  const lightFixtureMaterial = new MeshBasicNodeMaterial();
  lightFixtureMaterial.lights = false;
  lightFixtureMaterial.colorNode = Fn(() => {
    const gain = float(1.0).toVar();
    If(uLightingMode.greaterThan(1.5), () => {
      const vis = computeMultiViewerSoftLos(
        positionWorld,
        vec3(0.0, 1.0, 0.0),
        float(0.0),
        float(0.0)
      );
      Discard(vis.lessThan(0.001).and(uLosDimFloor.lessThan(0.001)));
      gain.assign(mix(uLosDimFloor, float(1.0), vis));
    });
    return vec3(gain);
  })();

  // X-ray reveal material for occluded placed lights and previews (unchanged from Phase 3).
  const lightXrayMaterial = new MeshBasicNodeMaterial({
    depthTest: true,
    depthFunc: THREE.GreaterDepth,
    depthWrite: false,
    transparent: true,
  });
  lightXrayMaterial.lights = false;
  const rimNode = Fn(() => {
    const n = normalize(normalWorld);
    const v = normalize(cameraPosition.sub(positionWorld));
    return pow(clamp(float(1.0).sub(abs(dot(n, v))), 0.0, 1.0), 2.0);
  });
  lightXrayMaterial.colorNode = vec3(1.0);
  lightXrayMaterial.opacityNode = Fn(() => {
    const rim = rimNode();
    return clamp(float(0.18).add(rim.mul(0.54)), 0.0, 0.72);
  })();

  const viewerBakerMaterial = createTileBakerMaterial(uViewerPos, MAX_VIEWERS);
  const lightBakerMaterial = createTileBakerMaterial(uLightPos, MAX_LIGHTS);

  return {
    wallMaterial,
    floorMaterial,
    wallJointMaterial,
    floorJointMaterial,
    tokenMaterial,
    lightFixtureMaterial,
    lightXrayMaterial,
    viewerBakerMaterial,
    lightBakerMaterial,
    dispose: () => {
      wallMaterial.dispose();
      floorMaterial.dispose();
      wallJointMaterial.dispose();
      floorJointMaterial.dispose();
      tokenMaterial.dispose();
      lightFixtureMaterial.dispose();
      lightXrayMaterial.dispose();
      viewerBakerMaterial.dispose();
      lightBakerMaterial.dispose();
    },
  };
}
