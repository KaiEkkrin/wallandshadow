import { type ILight3D, lightAnchor3DString } from '@wallandshadow/shared';

import { type ShadowMapSize3D } from './displaySettings3d';
import { getLight3DWorldPosition, type WorldPoint3D } from './grid3d';
import { MAX_LIGHTS } from './materials3d';
import { type GridType3D } from './types';

export const LIGHT_ATLAS_COLS = 4;
export const LIGHT_ATLAS_ROWS = 4;
export const LIGHT_DISTANCE_SCALE = 1.4;
export const LIGHT_BAKE_BUDGET_512 = 2;
export const LIGHT_BAKE_BUDGET_256 = 4;

const LIGHT_DIST_TIE_EPS = 1e-9;

export function getLightBakeBudget(shadowMapSize: ShadowMapSize3D): number {
  return shadowMapSize === 256 ? LIGHT_BAKE_BUDGET_256 : LIGHT_BAKE_BUDGET_512;
}

export interface DirtyBox3D {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

export interface LightAtlasSlot3D {
  readonly tileIndex: number; // 0..15
  anchorKey: string | null;
  active: boolean;
  posX: number;
  posY: number;
  posZ: number;
  radius: number;
  colour: number;
  dirty: boolean;
  hasEverBaked: boolean;
}

export interface TileNdcRect {
  readonly centerX: number; // NDC [-1, 1]
  readonly centerY: number; // NDC [-1, 1]
  readonly width: number; // NDC [0, 2]
  readonly height: number; // NDC [0, 2]
}

export function createLightAtlasSlots(count = MAX_LIGHTS): LightAtlasSlot3D[] {
  const safeCount = Math.max(0, Math.floor(count));
  const slots: LightAtlasSlot3D[] = [];
  for (let i = 0; i < safeCount; i++) {
    slots.push({
      tileIndex: i,
      anchorKey: null,
      active: false,
      posX: 0,
      posY: 0,
      posZ: 0,
      radius: 0,
      colour: 0,
      dirty: false,
      hasEverBaked: false,
    });
  }
  return slots;
}

function resetSlot(slot: LightAtlasSlot3D): void {
  slot.anchorKey = null;
  slot.active = false;
  slot.posX = 0;
  slot.posY = 0;
  slot.posZ = 0;
  slot.radius = 0;
  slot.colour = 0;
  slot.dirty = false;
  slot.hasEverBaked = false;
}

interface RankedLightEntry {
  readonly light: ILight3D;
  readonly pos: WorldPoint3D;
  readonly distSq: number;
  readonly key: string;
}

/**
 * Selects up to `maxActive` lights closest to `target` (matching `selectActiveLights3D`
 * tie-breaking) and updates `slots` with sticky slot retention.
 *
 * - Retained lights keep their existing `tileIndex`; colour-only edits update
 *   `slot.colour` without dirtying the shadow tile, while position/radius edits
 *   mark `dirty = true`.
 * - Evicted slots are cleared (`active = false`, `dirty = false`, `hasEverBaked = false`).
 * - Newly assigned lights (into free or evicted slots) are marked `dirty = true`
 *   and `hasEverBaked = false`.
 */
export function assignActiveLightsToAtlas3D(params: {
  readonly slots: readonly LightAtlasSlot3D[];
  readonly lights: readonly ILight3D[];
  readonly gridType: GridType3D;
  readonly target: WorldPoint3D;
  readonly maxActive?: number;
}): ILight3D[] {
  const { slots, lights, gridType, target, maxActive = MAX_LIGHTS } = params;
  const cap = Math.max(0, Math.min(slots.length, Math.floor(maxActive)));

  if (cap === 0 || lights.length === 0) {
    for (let i = 0; i < slots.length; i++) {
      if (slots[i].active) {
        resetSlot(slots[i]);
      }
    }
    return [];
  }

  const ranked: RankedLightEntry[] = new Array(lights.length);
  for (let i = 0; i < lights.length; i++) {
    const light = lights[i];
    const pos = getLight3DWorldPosition(gridType, light.position);
    const dx = pos.x - target.x;
    const dy = pos.y - target.y;
    const dz = pos.z - target.z;
    ranked[i] = {
      light,
      pos,
      distSq: dx * dx + dy * dy + dz * dz,
      key: lightAnchor3DString(light.position),
    };
  }

  ranked.sort((a, b) => {
    if (Math.abs(a.distSq - b.distSq) > LIGHT_DIST_TIE_EPS) {
      return a.distSq - b.distSq;
    }
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });

  const selected: RankedLightEntry[] = [];
  const selectedByKey = new Map<string, RankedLightEntry>();
  for (let i = 0; i < ranked.length && selected.length < cap; i++) {
    const entry = ranked[i];
    if (!selectedByKey.has(entry.key)) {
      selectedByKey.set(entry.key, entry);
      selected.push(entry);
    }
  }

  // Pass 1: retain active slots that remain in `selected`; vacate evicted slots.
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    if (!slot.active) {
      continue;
    }
    const retained = slot.anchorKey !== null ? selectedByKey.get(slot.anchorKey) : undefined;
    if (retained !== undefined) {
      if (
        slot.posX !== retained.pos.x ||
        slot.posY !== retained.pos.y ||
        slot.posZ !== retained.pos.z ||
        slot.radius !== retained.light.radius
      ) {
        slot.posX = retained.pos.x;
        slot.posY = retained.pos.y;
        slot.posZ = retained.pos.z;
        slot.radius = retained.light.radius;
        slot.dirty = true;
      }
      slot.colour = retained.light.colour;
      selectedByKey.delete(retained.key);
    } else {
      resetSlot(slot);
    }
  }

  // Pass 2: assign newly entering lights into free/evicted slots.
  if (selectedByKey.size > 0) {
    let slotCursor = 0;
    for (let i = 0; i < selected.length; i++) {
      const entry = selected[i];
      if (!selectedByKey.has(entry.key)) {
        continue;
      }
      while (slotCursor < slots.length && slots[slotCursor].active) {
        slotCursor++;
      }
      if (slotCursor >= slots.length) {
        break;
      }
      const slot = slots[slotCursor];
      slot.anchorKey = entry.key;
      slot.active = true;
      slot.posX = entry.pos.x;
      slot.posY = entry.pos.y;
      slot.posZ = entry.pos.z;
      slot.radius = entry.light.radius;
      slot.colour = entry.light.colour;
      slot.dirty = true;
      slot.hasEverBaked = false;
      slotCursor++;
    }
  }

  return selected.map((entry) => entry.light);
}

/**
 * Marks active slots dirty iff their influence sphere `(pos, radius * LIGHT_DISTANCE_SCALE)`
 * intersects the padded AABB `box`. Returns the count of slots newly marked dirty.
 */
export function markLightsDirtyInBox3D(
  slots: readonly LightAtlasSlot3D[],
  box: DirtyBox3D,
  pad = 0
): number {
  const minX = box.minX - pad;
  const minY = box.minY - pad;
  const minZ = box.minZ - pad;
  const maxX = box.maxX + pad;
  const maxY = box.maxY + pad;
  const maxZ = box.maxZ + pad;

  let newlyDirtied = 0;
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    if (!slot.active || slot.dirty) {
      continue;
    }
    const cx = Math.max(minX, Math.min(slot.posX, maxX));
    const cy = Math.max(minY, Math.min(slot.posY, maxY));
    const cz = Math.max(minZ, Math.min(slot.posZ, maxZ));
    const dx = slot.posX - cx;
    const dy = slot.posY - cy;
    const dz = slot.posZ - cz;
    const effectiveRadius = Math.max(0, slot.radius) * LIGHT_DISTANCE_SCALE;
    if (dx * dx + dy * dy + dz * dz <= effectiveRadius * effectiveRadius) {
      slot.dirty = true;
      newlyDirtied++;
    }
  }
  return newlyDirtied;
}

export function markAllActiveLightsDirty3D(slots: readonly LightAtlasSlot3D[]): void {
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    if (slot.active) {
      slot.dirty = true;
    }
  }
}

/**
 * Selects up to `budget` dirty active slots ordered by:
 * 1. `!hasEverBaked` first (new lights bake immediately),
 * 2. squared distance from `target` ascending,
 * 3. `tileIndex` ascending.
 *
 * Does not mutate `dirty` or `hasEverBaked`; call `commitLightBakeBatch3D(batch)`
 * only after the GPU bake succeeds.
 */
export function peekLightBakeBatch3D(
  slots: readonly LightAtlasSlot3D[],
  target: WorldPoint3D,
  budget: number
): LightAtlasSlot3D[] {
  const cap = Math.floor(budget);
  if (cap <= 0) {
    return [];
  }

  const candidates: LightAtlasSlot3D[] = [];
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    if (slot.active && slot.dirty) {
      candidates.push(slot);
    }
  }
  if (candidates.length === 0) {
    return [];
  }

  candidates.sort((a, b) => {
    if (a.hasEverBaked !== b.hasEverBaked) {
      return a.hasEverBaked ? 1 : -1;
    }
    const adx = a.posX - target.x;
    const ady = a.posY - target.y;
    const adz = a.posZ - target.z;
    const aDistSq = adx * adx + ady * ady + adz * adz;

    const bdx = b.posX - target.x;
    const bdy = b.posY - target.y;
    const bdz = b.posZ - target.z;
    const bDistSq = bdx * bdx + bdy * bdy + bdz * bdz;

    if (Math.abs(aDistSq - bDistSq) > LIGHT_DIST_TIE_EPS) {
      return aDistSq - bDistSq;
    }
    return a.tileIndex - b.tileIndex;
  });

  const batchCount = Math.min(cap, candidates.length);
  return candidates.slice(0, batchCount);
}

/**
 * Marks every slot in `batch` as clean and baked after a successful GPU bake.
 */
export function commitLightBakeBatch3D(batch: readonly LightAtlasSlot3D[]): void {
  for (let i = 0; i < batch.length; i++) {
    batch[i].dirty = false;
    batch[i].hasEverBaked = true;
  }
}

/**
 * Selects up to `budget` dirty active slots using `peekLightBakeBatch3D` and
 * immediately commits them as `dirty = false` and `hasEverBaked = true`.
 */
export function dequeueLightBakeBatch3D(
  slots: readonly LightAtlasSlot3D[],
  target: WorldPoint3D,
  budget: number
): LightAtlasSlot3D[] {
  const batch = peekLightBakeBatch3D(slots, target, budget);
  commitLightBakeBatch3D(batch);
  return batch;
}

export function countDirtyLightSlots3D(slots: readonly LightAtlasSlot3D[]): number {
  let dirtyCount = 0;
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    if (slot.active && slot.dirty) {
      dirtyCount++;
    }
  }
  return dirtyCount;
}

/**
 * Computes the exact NDC rectangle `[-1, 1]^2` for `tileIndex` in a `cols x rows`
 * atlas matching `octUvToAtlasUv` and Three.js RenderTarget V-inversion (`row = 0`
 * sits at `bakerV in [0, 1/rows]`, which corresponds to top NDC `y in [1 - 2/rows, 1]`).
 */
export function computeTileNdcRect(tileIndex: number, cols: number, rows: number): TileNdcRect {
  if (!Number.isInteger(cols) || cols <= 0 || !Number.isInteger(rows) || rows <= 0) {
    throw new RangeError(`Invalid atlas dimensions: ${cols}x${rows}`);
  }
  const total = cols * rows;
  if (!Number.isInteger(tileIndex) || tileIndex < 0 || tileIndex >= total) {
    throw new RangeError(`Invalid tileIndex ${tileIndex} for ${cols}x${rows} atlas`);
  }
  const col = tileIndex % cols;
  const row = Math.floor(tileIndex / cols);
  const width = 2 / cols;
  const height = 2 / rows;
  const centerX = -1 + (col + 0.5) * width;
  const centerY = 1 - (row + 0.5) * height;
  return { centerX, centerY, width, height };
}
