import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

import pawnGlbUrl from './assets/token-pawn.glb?url';
import { TokenModelKind, TokenSpec3D } from './types';

export interface LoadedTokenTemplate {
  readonly kind: TokenModelKind;
  readonly bodyGeometries: readonly THREE.BufferGeometry[];
  /** Single non-indexed merged geometry containing only `position`, `normal`, and `uv`. */
  readonly mergedBodyGeometry: THREE.BufferGeometry;
  /** Local-space center & radius of the discovered AnchorSphere (unit scale for size=1). */
  readonly anchorCenter: THREE.Vector3;
  readonly anchorRadius: number;
  readonly source: 'glb' | 'procedural';
}

const MERGE_ATTRIBUTES = new Set(['position', 'normal', 'uv']);

function prepareGeometryForMerge(geom: THREE.BufferGeometry): THREE.BufferGeometry {
  const nonIndexed = geom.index !== null ? geom.toNonIndexed() : geom.clone();
  if (!nonIndexed.getAttribute('normal')) {
    nonIndexed.computeVertexNormals();
  }
  if (!nonIndexed.getAttribute('uv')) {
    const pos = nonIndexed.getAttribute('position');
    const uvs = new Float32Array(pos.count * 2);
    for (let i = 0; i < pos.count; i++) {
      uvs[i * 2] = 0.5;
      uvs[i * 2 + 1] = 0.5;
    }
    nonIndexed.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  }
  for (const attrName of Object.keys(nonIndexed.attributes)) {
    if (!MERGE_ATTRIBUTES.has(attrName)) {
      nonIndexed.deleteAttribute(attrName);
    }
  }
  return nonIndexed;
}

function buildMergedBodyGeometry(bodyGeometries: readonly THREE.BufferGeometry[]): THREE.BufferGeometry {
  const prepared = bodyGeometries.map(prepareGeometryForMerge);
  try {
    const merged = mergeGeometries(prepared, false);
    if (!merged) {
      throw new Error('Failed to merge token body geometries');
    }
    return merged;
  } finally {
    for (const g of prepared) {
      g.dispose();
    }
  }
}

function normalizeGeometry(geom: THREE.BufferGeometry, matrix?: THREE.Matrix4): THREE.BufferGeometry {
  const cloned = geom.clone();
  if (matrix !== undefined) {
    cloned.applyMatrix4(matrix);
  }
  if (!cloned.getAttribute('normal')) {
    cloned.computeVertexNormals();
  }
  if (!cloned.getAttribute('uv')) {
    const pos = cloned.getAttribute('position');
    const uvs = new Float32Array(pos.count * 2);
    for (let i = 0; i < pos.count; i++) {
      uvs[i * 2] = 0.5;
      uvs[i * 2 + 1] = 0.5;
    }
    cloned.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  }
  return cloned;
}

/**
 * Loads the Blender-compatible glTF 2.0 `.glb` pawn token via `GLTFLoader`,
 * discovers the named `AnchorSphere` node, and extracts its local bounding sphere
 * so the renderer can project a screen-space circular sprite cutout over it.
 */
export async function loadGlbPawnTemplate(): Promise<LoadedTokenTemplate> {
  const loader = new GLTFLoader();
  const gltf = await loader.loadAsync(pawnGlbUrl);

  gltf.scene.updateMatrixWorld(true);

  const bodyGeometries: THREE.BufferGeometry[] = [];
  let anchorCenter = new THREE.Vector3(0, 0.7, 0);
  let anchorRadius = 0.22;
  let foundAnchor = false;

  gltf.scene.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const geom = obj.geometry;
    if (!(geom instanceof THREE.BufferGeometry)) return;

    if (obj.name === 'AnchorSphere' || obj.name.toLowerCase().includes('anchorsphere')) {
      geom.computeBoundingSphere();
      if (geom.boundingSphere) {
        const worldCenter = geom.boundingSphere.center.clone().applyMatrix4(obj.matrixWorld);
        const scale = new THREE.Vector3();
        obj.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), scale);
        anchorCenter = worldCenter;
        anchorRadius = geom.boundingSphere.radius * Math.max(scale.x, scale.y, scale.z);
        foundAnchor = true;
      }
      // Keep the anchor sphere mesh itself too so the physical miniature silhouette holds the portrait
      bodyGeometries.push(normalizeGeometry(geom, obj.matrixWorld));
    } else {
      bodyGeometries.push(normalizeGeometry(geom, obj.matrixWorld));
    }

    // Dispose original loaded mesh geometry/material since we own cloned copies
    geom.dispose();
    if (Array.isArray(obj.material)) {
      obj.material.forEach((m) => m.dispose());
    } else if (obj.material) {
      obj.material.dispose();
    }
  });

  if (!foundAnchor) {
    throw new Error('GLB token asset is missing required AnchorSphere node');
  }

  return {
    kind: 'pawn-glb',
    bodyGeometries,
    mergedBodyGeometry: buildMergedBodyGeometry(bodyGeometries),
    anchorCenter,
    anchorRadius,
    source: 'glb',
  };
}

/**
 * Builds procedural stylized board-game piece templates for additional archetypes
 * (`tower`, `sentinel`, `behemoth`), all following the same `AnchorSphere` contract.
 */
export function buildProceduralTokenTemplates(): Record<Exclude<TokenModelKind, 'pawn-glb'>, LoadedTokenTemplate> {
  // Sentinel: lithe hexagonal pedestal + twin swept shoulder fins + high anchor sphere
  const sentinelBase = new THREE.CylinderGeometry(0.18, 0.34, 0.50, 6);
  sentinelBase.translate(0, 0.25, 0);
  const sentinelCrest = new THREE.ConeGeometry(0.24, 0.28, 6);
  sentinelCrest.translate(0, 0.54, 0);
  const sentinelAnchor = new THREE.SphereGeometry(0.21, 18, 12);
  sentinelAnchor.translate(0, 0.72, 0);

  // Tower: sturdy crenellated rook-like bastion for armored / size-2 tokens
  const towerBase = new THREE.CylinderGeometry(0.32, 0.40, 0.56, 8);
  towerBase.translate(0, 0.28, 0);
  const towerCollar = new THREE.CylinderGeometry(0.36, 0.30, 0.14, 8);
  towerCollar.translate(0, 0.58, 0);
  const towerAnchor = new THREE.SphereGeometry(0.24, 18, 12);
  towerAnchor.translate(0, 0.76, 0);

  // Behemoth: hulking wide-shouldered miniature for monstrous / size-3 tokens
  const behemothBase = new THREE.CylinderGeometry(0.38, 0.44, 0.34, 12);
  behemothBase.translate(0, 0.17, 0);
  const behemothTorso = new THREE.DodecahedronGeometry(0.34, 0);
  behemothTorso.scale(1.1, 0.9, 0.85);
  behemothTorso.translate(0, 0.52, 0);
  const behemothAnchor = new THREE.SphereGeometry(0.23, 18, 12);
  behemothAnchor.translate(0, 0.78, 0);

  const sentinelGeometries = [sentinelBase, sentinelCrest, sentinelAnchor];
  const towerGeometries = [towerBase, towerCollar, towerAnchor];
  const behemothGeometries = [behemothBase, behemothTorso, behemothAnchor];

  return {
    sentinel: {
      kind: 'sentinel',
      bodyGeometries: sentinelGeometries,
      mergedBodyGeometry: buildMergedBodyGeometry(sentinelGeometries),
      anchorCenter: new THREE.Vector3(0, 0.72, 0),
      anchorRadius: 0.21,
      source: 'procedural',
    },
    tower: {
      kind: 'tower',
      bodyGeometries: towerGeometries,
      mergedBodyGeometry: buildMergedBodyGeometry(towerGeometries),
      anchorCenter: new THREE.Vector3(0, 0.76, 0),
      anchorRadius: 0.24,
      source: 'procedural',
    },
    behemoth: {
      kind: 'behemoth',
      bodyGeometries: behemothGeometries,
      mergedBodyGeometry: buildMergedBodyGeometry(behemothGeometries),
      anchorCenter: new THREE.Vector3(0, 0.78, 0),
      anchorRadius: 0.23,
      source: 'procedural',
    },
  };
}

/**
 * Creates a crisp circular portrait data-URL for the screen-space sprite cutout
 * rendered over a token's projected `AnchorSphere`.
 */
export function createCircularPortraitDataUrl(token: TokenSpec3D): string {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const cx = size / 2;
  const cy = size / 2;
  const r = size * 0.45;

  // Clip to exact circle
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.clip();

  // Radial tabletop portrait backdrop
  const grad = ctx.createRadialGradient(cx - 14, cy - 16, 6, cx, cy, r);
  grad.addColorStop(0, token.spriteAccent);
  grad.addColorStop(0.55, token.colour);
  grad.addColorStop(1, '#0f172a');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Subtle heraldic silhouette emblem behind monogram
  ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.beginPath();
  ctx.arc(cx, cy - 14, 18, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(cx, cy + 36, 36, Math.PI, Math.PI * 2);
  ctx.fill();

  // Crisp monogram
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 42px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = 'rgba(0, 0, 0, 0.65)';
  ctx.shadowBlur = 6;
  ctx.fillText(token.monogram, cx, cy + 2);
  ctx.restore();

  // Outer brass/white ring rim
  ctx.beginPath();
  ctx.arc(cx, cy, r - 2, 0, Math.PI * 2);
  ctx.lineWidth = 6;
  ctx.strokeStyle = '#f8fafc';
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(cx, cy, r - 6, 0, Math.PI * 2);
  ctx.lineWidth = 2;
  ctx.strokeStyle = token.colour;
  ctx.stroke();

  return canvas.toDataURL('image/png');
}

export function disposeTokenTemplate(tpl: LoadedTokenTemplate): void {
  for (const g of tpl.bodyGeometries) {
    g.dispose();
  }
  tpl.mergedBodyGeometry.dispose();
}
