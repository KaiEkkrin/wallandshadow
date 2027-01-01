import { describe, expect, test, vi } from 'vitest';
import * as THREE from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { type ILight3D, lightAnchor3DString } from '@wallandshadow/shared';
import {
  LIGHT_ATLAS_COLS,
  LIGHT_ATLAS_ROWS,
  LIGHT_BAKE_BUDGET_256,
  LIGHT_BAKE_BUDGET_512,
  LIGHT_DISTANCE_SCALE,
  assignActiveLightsToAtlas3D,
  commitLightBakeBatch3D,
  computeTileNdcRect,
  countDirtyLightSlots3D,
  createLightAtlasSlots,
  dequeueLightBakeBatch3D,
  getLightBakeBudget,
  markAllActiveLightsDirty3D,
  markLightsDirtyInBox3D,
  peekLightBakeBatch3D,
} from '../src/models/three3d/lightAtlas3d';
import { TileSelectiveAtlasBaker3D } from '../src/models/three3d/lightAtlasBaker3d';
import {
  createProductionMaterialBundle,
  createProductionUniforms,
} from '../src/models/three3d/materials3dProd';
import { OccupancyGrid3D } from '../src/models/three3d/occupancyGrid3d';
import {
  buildProceduralTokenTemplates,
  disposeTokenTemplate,
} from '../src/models/three3d/tokenLoader3d';
import { getLight3DWorldPosition } from '../src/models/three3d/grid3d';
import { MAX_LIGHTS } from '../src/models/three3d/materials3d';

function makeSquareFloorLight(x: number, y: number, z: number, colour = 6, radius = 8): ILight3D {
  return {
    position: {
      face: { x, y, z, face: 'floor' },
      side: 1,
    },
    colour,
    radius,
  };
}

function makeSquareWallLight(
  x: number,
  y: number,
  z: number,
  face: 'f0' | 'f1',
  side: 1 | -1,
  colour = 6,
  radius = 8
): ILight3D {
  return {
    position: {
      face: { x, y, z, face },
      side,
    },
    colour,
    radius,
  };
}

describe('lightAtlas3d constants and bake budget', () => {
  test('exposes expected atlas constants and shadow-size bake budgets', () => {
    expect(LIGHT_ATLAS_COLS).toBe(4);
    expect(LIGHT_ATLAS_ROWS).toBe(4);
    expect(LIGHT_DISTANCE_SCALE).toBe(1.4);
    expect(LIGHT_BAKE_BUDGET_512).toBe(2);
    expect(LIGHT_BAKE_BUDGET_256).toBe(4);
    expect(getLightBakeBudget(512)).toBe(2);
    expect(getLightBakeBudget(256)).toBe(4);
  });

  test('createLightAtlasSlots initializes clean inactive slots', () => {
    const slots = createLightAtlasSlots();
    expect(slots).toHaveLength(MAX_LIGHTS);
    for (let i = 0; i < MAX_LIGHTS; i++) {
      expect(slots[i]).toEqual({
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
  });
});

describe('assignActiveLightsToAtlas3D', () => {
  test('retains sticky slots when adding and removing lights', () => {
    const slots = createLightAtlasSlots();
    const l1 = makeSquareFloorLight(0, 0, 0, 1, 8);
    const l2 = makeSquareFloorLight(4, 0, 0, 2, 8);
    const l3 = makeSquareFloorLight(8, 0, 0, 3, 8);

    const k1 = lightAnchor3DString(l1.position);
    const k2 = lightAnchor3DString(l2.position);
    const k3 = lightAnchor3DString(l3.position);

    assignActiveLightsToAtlas3D({
      slots,
      lights: [l1, l2, l3],
      gridType: 'square3d',
      target: { x: 0.5, y: 0.5, z: 0.5 },
    });

    expect(slots[0].anchorKey).toBe(k1);
    expect(slots[1].anchorKey).toBe(k2);
    expect(slots[2].anchorKey).toBe(k3);
    expect(countDirtyLightSlots3D(slots)).toBe(3);

    // Mark all 3 baked/clean.
    dequeueLightBakeBatch3D(slots, { x: 0, y: 0, z: 0 }, 16);
    expect(countDirtyLightSlots3D(slots)).toBe(0);

    // Remove l2 and add l4; l1 and l3 must keep slots 0 and 2 untouched and clean,
    // while l4 fills vacated slot 1 as dirty & unbaked.
    const l4 = makeSquareFloorLight(12, 0, 0, 4, 8);
    const k4 = lightAnchor3DString(l4.position);

    assignActiveLightsToAtlas3D({
      slots,
      lights: [l1, l3, l4],
      gridType: 'square3d',
      target: { x: 0.5, y: 0.5, z: 0.5 },
    });

    expect(slots[0].anchorKey).toBe(k1);
    expect(slots[0].dirty).toBe(false);
    expect(slots[0].hasEverBaked).toBe(true);

    expect(slots[2].anchorKey).toBe(k3);
    expect(slots[2].dirty).toBe(false);
    expect(slots[2].hasEverBaked).toBe(true);

    expect(slots[1].anchorKey).toBe(k4);
    expect(slots[1].active).toBe(true);
    expect(slots[1].dirty).toBe(true);
    expect(slots[1].hasEverBaked).toBe(false);

    // Remove l4 without replacement: slot 1 becomes inactive and clean.
    assignActiveLightsToAtlas3D({
      slots,
      lights: [l1, l3],
      gridType: 'square3d',
      target: { x: 0.5, y: 0.5, z: 0.5 },
    });

    expect(slots[1].active).toBe(false);
    expect(slots[1].anchorKey).toBeNull();
    expect(slots[1].dirty).toBe(false);
    expect(slots[1].hasEverBaked).toBe(false);
    expect(slots[0].anchorKey).toBe(k1);
    expect(slots[2].anchorKey).toBe(k3);
  });

  test('selects 16 closest from 24 lights with deterministic tie-breaking and sticky pan retention', () => {
    const slots = createLightAtlasSlots();
    // 24 lights along X = 0..23
    const lights: ILight3D[] = [];
    for (let x = 0; x < 24; x++) {
      lights.push(makeSquareFloorLight(x, 0, 0, x % 8, 8));
    }

    // Target near X = 0 -> selects lights 0..15
    const active1 = assignActiveLightsToAtlas3D({
      slots,
      lights,
      gridType: 'square3d',
      target: { x: 0.5, y: 0.5, z: 0.5 },
    });
    expect(active1).toHaveLength(16);
    expect(active1.map((l) => l.position.face.x)).toEqual(
      Array.from({ length: 16 }, (_, i) => i)
    );

    // Bake all 16 slots so they are clean.
    dequeueLightBakeBatch3D(slots, { x: 0.5, y: 0.5, z: 0.5 }, 16);
    const slotBeforePan = new Map(slots.map((s) => [s.anchorKey!, s.tileIndex]));

    // Pan target to X = 12.0 -> closest 16 are X = 4..19 (lights 0..3 evicted, 16..19 enter).
    // (At target 12.0, x=4 is 7.5 away and x=20 is 8.5 away, so there are no boundary ties.)
    const active2 = assignActiveLightsToAtlas3D({
      slots,
      lights,
      gridType: 'square3d',
      target: { x: 12.0, y: 0.5, z: 0.5 },
    });
    expect(active2).toHaveLength(16);
    const activeXs = active2.map((l) => l.position.face.x).sort((a, b) => a - b);
    expect(activeXs).toEqual(Array.from({ length: 16 }, (_, i) => i + 4));

    // Retained lights (4..15) must keep their exact prior tileIndex and stay clean!
    for (let x = 4; x <= 15; x++) {
      const key = lightAnchor3DString(lights[x].position);
      const prevTile = slotBeforePan.get(key);
      expect(prevTile).toBeDefined();
      const slot = slots[prevTile!];
      expect(slot.anchorKey).toBe(key);
      expect(slot.dirty).toBe(false);
      expect(slot.hasEverBaked).toBe(true);
    }

    // Newly entering lights (16..19) must take the 4 evicted slots as dirty & unbaked.
    const enteringKeys = new Set(
      [16, 17, 18, 19].map((x) => lightAnchor3DString(lights[x].position))
    );
    const dirtySlots = slots.filter((s) => s.dirty);
    expect(dirtySlots).toHaveLength(4);
    for (const s of dirtySlots) {
      expect(enteringKeys.has(s.anchorKey!)).toBe(true);
      expect(s.hasEverBaked).toBe(false);
    }
  });

  test('breaks exact distance ties deterministically by lightAnchor3DString', () => {
    const slots = createLightAtlasSlots(2);
    // Symmetric points equidistant from (0.5, 0.5, 0.5):
    // (-1,0,0), (2,0,0) -> dx = -1.5 vs +1.5
    // (0,0,-1), (0,0,2) -> dz = -1.5 vs +1.5
    const candidates = [
      makeSquareFloorLight(2, 0, 0),
      makeSquareFloorLight(-1, 0, 0),
      makeSquareFloorLight(0, 0, 2),
      makeSquareFloorLight(0, 0, -1),
    ];
    const target = { x: 0.5, y: 0.5, z: 0.5 };

    const expectedKeys = [...candidates]
      .map((l) => lightAnchor3DString(l.position))
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      .slice(0, 2);

    const chosenA = assignActiveLightsToAtlas3D({
      slots,
      lights: candidates,
      gridType: 'square3d',
      target,
      maxActive: 2,
    });

    const chosenB = assignActiveLightsToAtlas3D({
      slots: createLightAtlasSlots(2),
      lights: [...candidates].reverse(),
      gridType: 'square3d',
      target,
      maxActive: 2,
    });

    expect(chosenA.map((l) => lightAnchor3DString(l.position))).toEqual(expectedKeys);
    expect(chosenB.map((l) => lightAnchor3DString(l.position))).toEqual(expectedKeys);
  });

  test('colour-only edits update slot.colour without dirtying shadow tiles; radius/grid changes dirty them', () => {
    const slots = createLightAtlasSlots();
    const l1 = makeSquareFloorLight(2, 0, 3, 1, 8);
    assignActiveLightsToAtlas3D({
      slots,
      lights: [l1],
      gridType: 'square3d',
      target: { x: 2.5, y: 0.5, z: 3.5 },
    });
    dequeueLightBakeBatch3D(slots, { x: 2.5, y: 0.5, z: 3.5 }, 16);
    expect(slots[0].dirty).toBe(false);
    expect(slots[0].colour).toBe(1);

    // Colour-only edit: slot stays clean!
    const l1Recoloured: ILight3D = { ...l1, colour: 5 };
    assignActiveLightsToAtlas3D({
      slots,
      lights: [l1Recoloured],
      gridType: 'square3d',
      target: { x: 2.5, y: 0.5, z: 3.5 },
    });
    expect(slots[0].colour).toBe(5);
    expect(slots[0].dirty).toBe(false);
    expect(slots[0].hasEverBaked).toBe(true);

    // Radius change: slot becomes dirty while retaining tileIndex & hasEverBaked.
    const l1Resized: ILight3D = { ...l1Recoloured, radius: 12 };
    assignActiveLightsToAtlas3D({
      slots,
      lights: [l1Resized],
      gridType: 'square3d',
      target: { x: 2.5, y: 0.5, z: 3.5 },
    });
    expect(slots[0].radius).toBe(12);
    expect(slots[0].dirty).toBe(true);
    expect(slots[0].hasEverBaked).toBe(true);

    // Bake again, then change gridType (changes world position of same anchor key) -> dirty!
    dequeueLightBakeBatch3D(slots, { x: 2.5, y: 0.5, z: 3.5 }, 16);
    expect(slots[0].dirty).toBe(false);
    assignActiveLightsToAtlas3D({
      slots,
      lights: [l1Resized],
      gridType: 'hex3d',
      target: { x: 2.5, y: 0.5, z: 3.5 },
    });
    const hexPos = getLight3DWorldPosition('hex3d', l1Resized.position);
    expect(slots[0].posX).toBeCloseTo(hexPos.x);
    expect(slots[0].posZ).toBeCloseTo(hexPos.z);
    expect(slots[0].dirty).toBe(true);
  });
});

describe('markLightsDirtyInBox3D and markAllActiveLightsDirty3D', () => {
  test('dirties only active lights whose radius * 1.4 sphere intersects the padded AABB', () => {
    const slots = createLightAtlasSlots();
    // Spread 16 lights across a 48x48 dungeon on a 4x4 coarse grid (spacing = 12 units).
    // Radius = 4 -> effective reach = 4 * 1.4 = 5.6 units.
    // Wall edit at (0, 0, 0) -> box [0..1, 0..1, 0..1].
    // Only lights at (0, 0) (pos 0.5, 0.22, 0.5) should intersect; lights at (12, 0), (0, 12), etc. are >= 11 away!
    const lights: ILight3D[] = [];
    for (let gx = 0; gx < 4; gx++) {
      for (let gz = 0; gz < 4; gz++) {
        lights.push(makeSquareFloorLight(gx * 12, 0, gz * 12, 1, 4));
      }
    }

    assignActiveLightsToAtlas3D({
      slots,
      lights,
      gridType: 'square3d',
      target: { x: 18, y: 0.5, z: 18 },
    });
    dequeueLightBakeBatch3D(slots, { x: 18, y: 0.5, z: 18 }, 16);
    expect(countDirtyLightSlots3D(slots)).toBe(0);

    const newlyDirtied = markLightsDirtyInBox3D(slots, {
      minX: 0,
      minY: 0,
      minZ: 0,
      maxX: 1,
      maxY: 1,
      maxZ: 1,
    });

    expect(newlyDirtied).toBe(1);
    expect(countDirtyLightSlots3D(slots)).toBe(1);

    const originKey = lightAnchor3DString(makeSquareFloorLight(0, 0, 0).position);
    for (const slot of slots) {
      if (slot.anchorKey === originKey) {
        expect(slot.dirty).toBe(true);
      } else {
        expect(slot.dirty).toBe(false);
      }
    }

    // Calling again on the same box returns 0 because the slot is already dirty.
    expect(
      markLightsDirtyInBox3D(slots, {
        minX: 0,
        minY: 0,
        minZ: 0,
        maxX: 1,
        maxY: 1,
        maxZ: 1,
      })
    ).toBe(0);
  });

  test('respects pad parameter and exact 1.4x sphere-vs-AABB boundary', () => {
    const slots = createLightAtlasSlots(2);
    // Wall light at face f0, x=0, side=1 -> world pos = (0 + 0.22, 0.5, 0.5), radius = 5 -> reach = 7.0
    const light = makeSquareWallLight(0, 0, 0, 'f0', 1, 2, 5);
    assignActiveLightsToAtlas3D({
      slots,
      lights: [light],
      gridType: 'square3d',
      target: { x: 0, y: 0.5, z: 0.5 },
    });
    dequeueLightBakeBatch3D(slots, { x: 0, y: 0.5, z: 0.5 }, 2);

    // Box at x in [8.0, 9.0] -> distance from 0.22 is 7.78 > 7.0 -> outside without pad.
    expect(
      markLightsDirtyInBox3D(slots, { minX: 8, minY: 0, minZ: 0, maxX: 9, maxY: 1, maxZ: 1 })
    ).toBe(0);

    // With pad = 1.0 -> padded minX = 7.0 -> distance from 0.22 is 6.78 <= 7.0 -> intersects!
    expect(
      markLightsDirtyInBox3D(
        slots,
        { minX: 8, minY: 0, minZ: 0, maxX: 9, maxY: 1, maxZ: 1 },
        1.0
      )
    ).toBe(1);
    expect(slots[0].dirty).toBe(true);
    expect(slots[1].dirty).toBe(false); // inactive slot never dirtied
  });

  test('markAllActiveLightsDirty3D marks only active slots dirty', () => {
    const slots = createLightAtlasSlots(4);
    assignActiveLightsToAtlas3D({
      slots,
      lights: [makeSquareFloorLight(0, 0, 0), makeSquareFloorLight(1, 0, 0)],
      gridType: 'square3d',
      target: { x: 0, y: 0, z: 0 },
    });
    dequeueLightBakeBatch3D(slots, { x: 0, y: 0, z: 0 }, 4);
    expect(countDirtyLightSlots3D(slots)).toBe(0);

    markAllActiveLightsDirty3D(slots);
    expect(slots[0].dirty).toBe(true);
    expect(slots[1].dirty).toBe(true);
    expect(slots[2].dirty).toBe(false);
    expect(slots[3].dirty).toBe(false);
    expect(countDirtyLightSlots3D(slots)).toBe(2);
  });
});

describe('dequeueLightBakeBatch3D', () => {
  test('respects budget, prioritizes !hasEverBaked ahead of geometry-invalidated, and sorts by distance then tileIndex', () => {
    const slots = createLightAtlasSlots(6);
    const target = { x: 0.5, y: 0.5, z: 0.5 };

    // Assign 4 initial lights at x = 1, 2, 10, 20 and bake them all.
    const initialLights = [
      makeSquareFloorLight(1, 0, 0),
      makeSquareFloorLight(2, 0, 0),
      makeSquareFloorLight(10, 0, 0),
      makeSquareFloorLight(20, 0, 0),
    ];
    assignActiveLightsToAtlas3D({
      slots,
      lights: initialLights,
      gridType: 'square3d',
      target,
    });
    dequeueLightBakeBatch3D(slots, target, 6);

    // Mark those 4 baked lights dirty via geometry change.
    markAllActiveLightsDirty3D(slots);

    // Add x=50 first (gets slot 4), then x=40 (gets slot 5) so closer distance
    // on slot 5 must beat lower tileIndex on slot 4.
    const light50 = makeSquareFloorLight(50, 0, 0);
    const light40 = makeSquareFloorLight(40, 0, 0);
    assignActiveLightsToAtlas3D({
      slots,
      lights: [...initialLights, light50],
      gridType: 'square3d',
      target,
    });
    assignActiveLightsToAtlas3D({
      slots,
      lights: [...initialLights, light50, light40],
      gridType: 'square3d',
      target,
    });

    // Frame 1 with 512px budget (2): both unbaked lights must bake first (x=40 at slot 5 closer than x=50 at slot 4)!
    const batch512Frame1 = dequeueLightBakeBatch3D(slots, target, getLightBakeBudget(512));
    expect(batch512Frame1).toHaveLength(2);
    expect(batch512Frame1.map((s) => s.tileIndex)).toEqual([5, 4]);
    expect(batch512Frame1.every((s) => !s.dirty && s.hasEverBaked)).toBe(true);

    // Frame 2 with 512px budget (2): closest 2 geometry-invalidated lights bake next (x=1, x=2).
    const batch512Frame2 = dequeueLightBakeBatch3D(slots, target, getLightBakeBudget(512));
    expect(batch512Frame2).toHaveLength(2);
    expect(batch512Frame2.map((s) => s.tileIndex)).toEqual([0, 1]);

    // Frame 3 with 256px budget (4): remaining 2 dirty lights (x=10, x=20) bake.
    const batch256Frame3 = dequeueLightBakeBatch3D(slots, target, getLightBakeBudget(256));
    expect(batch256Frame3).toHaveLength(2);
    expect(batch256Frame3.map((s) => s.tileIndex)).toEqual([2, 3]);
    expect(countDirtyLightSlots3D(slots)).toBe(0);
  });

  test('breaks distance ties by tileIndex ascending and handles budget <= 0', () => {
    const slots = createLightAtlasSlots(4);
    const target = { x: 0.5, y: 0.5, z: 0.5 };
    assignActiveLightsToAtlas3D({
      slots,
      lights: [
        makeSquareFloorLight(2, 0, 0),
        makeSquareFloorLight(-2, 0, 0),
        makeSquareFloorLight(0, 0, 2),
        makeSquareFloorLight(0, 0, -2),
      ],
      gridType: 'square3d',
      target,
    });

    //Wait: (-2,0,0) has center -1.5 -> dist from 0.5 = 2.0, while (2,0,0) has center 2.5 -> dist = 2.0!
    // (0,0,2) has center 2.5 -> dist = 2.0, (0,0,-2) has center -1.5 -> dist = 2.0!
    // All 4 are strictly equidistant from (0.5, 0.5, 0.5), so tileIndex ascending wins.
    expect(dequeueLightBakeBatch3D(slots, target, 0)).toEqual([]);
    expect(countDirtyLightSlots3D(slots)).toBe(4);

    const batch = dequeueLightBakeBatch3D(slots, target, 4);
    expect(batch.map((s) => s.tileIndex)).toEqual([0, 1, 2, 3]);
  });

  test('peekLightBakeBatch3D leaves slots dirty and unbaked until commitLightBakeBatch3D succeeds', () => {
    const slots = createLightAtlasSlots(4);
    const assignTarget = { x: 10.5, y: 0.5, z: 0.5 };
    const peekTarget = { x: 0.5, y: 0.5, z: 0.5 };
    assignActiveLightsToAtlas3D({
      slots,
      lights: [
        makeSquareFloorLight(10, 0, 0),
        makeSquareFloorLight(1, 0, 0),
        makeSquareFloorLight(2, 0, 0),
      ],
      gridType: 'square3d',
      target: assignTarget,
    });
    // Assigned closest-first to assignTarget: slot 0 = x=10, slot 1 = x=2, slot 2 = x=1.

    const peeked = peekLightBakeBatch3D(slots, peekTarget, 2);
    expect(peeked.map((s) => s.tileIndex)).toEqual([2, 1]);
    // Nothing is marked clean/baked before commit (simulating a failed bakeTiles call).
    expect(countDirtyLightSlots3D(slots)).toBe(3);
    expect(slots[2].dirty).toBe(true);
    expect(slots[2].hasEverBaked).toBe(false);
    expect(slots[1].dirty).toBe(true);
    expect(slots[1].hasEverBaked).toBe(false);

    // Repeating peek returns the exact same retry batch.
    expect(peekLightBakeBatch3D(slots, peekTarget, 2).map((s) => s.tileIndex)).toEqual([2, 1]);

    // Committing only marks the peeked batch clean and baked; slot 0 stays dirty.
    commitLightBakeBatch3D(peeked);
    expect(slots[2].dirty).toBe(false);
    expect(slots[2].hasEverBaked).toBe(true);
    expect(slots[1].dirty).toBe(false);
    expect(slots[1].hasEverBaked).toBe(true);
    expect(slots[0].dirty).toBe(true);
    expect(slots[0].hasEverBaked).toBe(false);
    expect(countDirtyLightSlots3D(slots)).toBe(1);

    // Next peek returns only the remaining dirty slot.
    expect(peekLightBakeBatch3D(slots, peekTarget, 2).map((s) => s.tileIndex)).toEqual([0]);
  });
});

describe('computeTileNdcRect', () => {
  test('partitions [-1, 1] x [-1, 1] into disjoint gap-free tiles matching RenderTarget V-inversion', () => {
    const cols = 4;
    const rows = 4;
    const rects = Array.from({ length: cols * rows }, (_, idx) =>
      computeTileNdcRect(idx, cols, rows)
    );

    // Verify top-left (tile 0) and bottom-right (tile 15) exact coordinates
    expect(rects[0]).toEqual({
      centerX: -0.75,
      centerY: 0.75,
      width: 0.5,
      height: 0.5,
    });
    expect(rects[15]).toEqual({
      centerX: 0.75,
      centerY: -0.75,
      width: 0.5,
      height: 0.5,
    });

    // Verify row 0 sits at top of NDC [0.5, 1.0] (bakerV in [0, 0.25]) and row 3 at bottom [-1.0, -0.5]
    for (let c = 0; c < cols; c++) {
      expect(rects[c].centerY).toBeCloseTo(0.75);
      expect(rects[3 * cols + c].centerY).toBeCloseTo(-0.75);
    }

    // Verify all 16 rects are pairwise disjoint and sum to total area 4.0 within [-1, 1]^2
    let totalArea = 0;
    for (let i = 0; i < rects.length; i++) {
      const a = rects[i];
      const aMinX = a.centerX - a.width / 2;
      const aMaxX = a.centerX + a.width / 2;
      const aMinY = a.centerY - a.height / 2;
      const aMaxY = a.centerY + a.height / 2;
      expect(aMinX).toBeGreaterThanOrEqual(-1 - 1e-12);
      expect(aMaxX).toBeLessThanOrEqual(1 + 1e-12);
      expect(aMinY).toBeGreaterThanOrEqual(-1 - 1e-12);
      expect(aMaxY).toBeLessThanOrEqual(1 + 1e-12);
      totalArea += a.width * a.height;

      for (let j = i + 1; j < rects.length; j++) {
        const b = rects[j];
        const bMinX = b.centerX - b.width / 2;
        const bMaxX = b.centerX + b.width / 2;
        const bMinY = b.centerY - b.height / 2;
        const bMaxY = b.centerY + b.height / 2;
        const overlapX = Math.min(aMaxX, bMaxX) - Math.max(aMinX, bMinX);
        const overlapY = Math.min(aMaxY, bMaxY) - Math.max(aMinY, bMinY);
        expect(overlapX <= 1e-12 || overlapY <= 1e-12).toBe(true);
      }
    }
    expect(totalArea).toBeCloseTo(4.0);
  });

  test('works for non-square 4x2 grid and throws on invalid inputs', () => {
    const rectRow0Col2 = computeTileNdcRect(2, 4, 2);
    expect(rectRow0Col2).toEqual({
      centerX: 0.25,
      centerY: 0.5,
      width: 0.5,
      height: 1.0,
    });
    const rectRow1Col0 = computeTileNdcRect(4, 4, 2);
    expect(rectRow1Col0).toEqual({
      centerX: -0.75,
      centerY: -0.5,
      width: 0.5,
      height: 1.0,
    });

    expect(() => computeTileNdcRect(-1, 4, 4)).toThrow(RangeError);
    expect(() => computeTileNdcRect(16, 4, 4)).toThrow(RangeError);
    expect(() => computeTileNdcRect(0, 0, 4)).toThrow(RangeError);
  });
});

describe('buildProceduralTokenTemplates mergedBodyGeometry', () => {
  test('builds non-indexed mergedBodyGeometry with position, normal, uv and disposes it cleanly', () => {
    const templates = buildProceduralTokenTemplates();
    const kinds = ['sentinel', 'tower', 'behemoth'] as const;

    for (const kind of kinds) {
      const tpl = templates[kind];
      const merged = tpl.mergedBodyGeometry;
      expect(merged).toBeInstanceOf(THREE.BufferGeometry);
      expect(merged.index).toBeNull();

      const pos = merged.getAttribute('position');
      const norm = merged.getAttribute('normal');
      const uv = merged.getAttribute('uv');
      expect(pos).toBeDefined();
      expect(norm).toBeDefined();
      expect(uv).toBeDefined();
      expect(pos.count).toBeGreaterThan(0);
      expect(norm.count).toBe(pos.count);
      expect(uv.count).toBe(pos.count);

      const expectedVertexCount = tpl.bodyGeometries.reduce((sum, g) => {
        if (g.index !== null) {
          return sum + g.index.count;
        }
        return sum + g.getAttribute('position').count;
      }, 0);
      expect(pos.count).toBe(expectedVertexCount);

      const mergedDisposeSpy = vi.spyOn(merged, 'dispose');
      disposeTokenTemplate(tpl);
      expect(mergedDisposeSpy).toHaveBeenCalledTimes(1);
    }
  });
});

describe('TileSelectiveAtlasBaker3D', () => {
  function createMockRenderer(initialRt: THREE.RenderTarget | null, initialAutoClear = true) {
    let currentRt = initialRt;
    const renderCalls: Array<{
      scene: THREE.Scene;
      camera: THREE.OrthographicCamera;
      rt: THREE.RenderTarget | null;
      autoClear: boolean;
      instanceCount: number;
      tileIndices: number[];
    }> = [];

    const renderer = {
      autoClear: initialAutoClear,
      getRenderTarget: vi.fn(() => currentRt),
      setRenderTarget: vi.fn((rt: THREE.RenderTarget | null) => {
        currentRt = rt;
      }),
      render: vi.fn((scene: THREE.Scene, camera: THREE.OrthographicCamera) => {
        const mesh = scene.children[0] as THREE.InstancedMesh;
        const attr = mesh.geometry.getAttribute('aTileIndex') as THREE.InstancedBufferAttribute;
        const tileIndices = Array.from({ length: mesh.count }, (_, i) => attr.getX(i));
        renderCalls.push({
          scene,
          camera,
          rt: currentRt,
          autoClear: renderer.autoClear,
          instanceCount: mesh.count,
          tileIndices,
        });
      }),
    };

    return { renderer, renderCalls, getCurrentRt: () => currentRt };
  }

  test('creates cols*tileSize x rows*tileSize RenderTarget, skips empty bakes, preserves untouched tiles, and restores state', () => {
    const baker = new TileSelectiveAtlasBaker3D(4, 4, 512);
    const initialImg = baker.texture.image as { width: number; height: number };
    expect(baker.cols).toBe(4);
    expect(baker.rows).toBe(4);
    expect(baker.tileSize).toBe(512);
    expect(initialImg.width).toBe(2048);
    expect(initialImg.height).toBe(2048);

    const prevRt = new THREE.RenderTarget(64, 64);
    const mock = createMockRenderer(prevRt, true);
    const bakeMat = new THREE.MeshBasicMaterial();

    // Empty dirtyTileIndices skips render() entirely.
    baker.bakeTiles(mock.renderer as unknown as WebGPURenderer, bakeMat, []);
    expect(mock.renderer.render).not.toHaveBeenCalled();

    // Selective bake uses autoClear = false and restores prev autoClear & renderTarget.
    baker.bakeTiles(mock.renderer as unknown as WebGPURenderer, bakeMat, [2, 9]);
    expect(mock.renderCalls).toHaveLength(1);
    expect(mock.renderCalls[0].autoClear).toBe(false);
    expect(mock.renderCalls[0].rt?.texture).toBe(baker.texture);
    expect(mock.renderCalls[0].instanceCount).toBe(2);
    expect(mock.renderCalls[0].tileIndices).toEqual([2, 9]);
    expect(mock.renderer.autoClear).toBe(true);
    expect(mock.getCurrentRt()).toBe(prevRt);

    // clearAll = true forces autoClear = true and restores previous false autoClear in finally even on throw.
    mock.renderer.autoClear = false;
    mock.renderer.render.mockImplementationOnce((scene: THREE.Scene, camera: THREE.OrthographicCamera) => {
      mock.renderCalls.push({
        scene,
        camera,
        rt: mock.getCurrentRt(),
        autoClear: mock.renderer.autoClear,
        instanceCount: (scene.children[0] as THREE.InstancedMesh).count,
        tileIndices: [],
      });
      throw new Error('simulated render error');
    });
    expect(() =>
      baker.bakeTiles(mock.renderer as unknown as WebGPURenderer, bakeMat, [0], true)
    ).toThrow('simulated render error');
    expect(mock.renderCalls[1].autoClear).toBe(true);
    expect(mock.renderer.autoClear).toBe(false);
    expect(mock.getCurrentRt()).toBe(prevRt);

    // getBakeSceneAndCamera exposes scene & camera with the given material bound.
    const { scene, camera } = baker.getBakeSceneAndCamera(bakeMat);
    expect(scene).toBeInstanceOf(THREE.Scene);
    expect(camera).toBeInstanceOf(THREE.OrthographicCamera);
    expect((scene.children[0] as THREE.InstancedMesh).material).toBe(bakeMat);

    bakeMat.dispose();
    prevRt.dispose();
    baker.dispose();
  });

  test('resize(256) disposes old RenderTarget and returns a new 1024x1024 texture', () => {
    const baker = new TileSelectiveAtlasBaker3D(4, 4, 512);
    const oldTex = baker.texture;
    const rtDisposeSpy = vi.spyOn(THREE.RenderTarget.prototype, 'dispose');

    const newTex = baker.resize(256);
    const newImg = newTex.image as { width: number; height: number };
    expect(newTex).not.toBe(oldTex);
    expect(baker.texture).toBe(newTex);
    expect(baker.tileSize).toBe(256);
    expect(newImg.width).toBe(1024);
    expect(newImg.height).toBe(1024);
    expect(rtDisposeSpy).toHaveBeenCalledTimes(1);
    const disposedRt = rtDisposeSpy.mock.instances[0] as THREE.RenderTarget;
    expect(disposedRt.texture).toBe(oldTex);

    rtDisposeSpy.mockRestore();
    baker.dispose();
  });
});

describe('materials3dProd', () => {
  test.each(['square3d', 'hex3d'] as const)(
    'creates all 9 production materials for %s, supports texture node swaps, and disposes cleanly',
    (gridType) => {
      const grid = new OccupancyGrid3D(
        gridType,
        true,
        { x: 0, y: 0, z: 0 },
        { x: 4, y: 2, z: 4 },
        []
      );
      const octRt = new THREE.RenderTarget(2048, 1024);
      const lightRt1 = new THREE.RenderTarget(2048, 2048);
      const lightRt2 = new THREE.RenderTarget(1024, 1024);
      const grid2 = new OccupancyGrid3D(
        gridType,
        true,
        { x: 0, y: 0, z: 0 },
        { x: 6, y: 2, z: 6 },
        []
      );

      const uniforms = createProductionUniforms(grid, octRt.texture, lightRt1.texture, 512);
      const bundle = createProductionMaterialBundle(gridType, uniforms);

      const materials = [
        bundle.wallMaterial,
        bundle.floorMaterial,
        bundle.wallJointMaterial,
        bundle.floorJointMaterial,
        bundle.tokenMaterial,
        bundle.lightFixtureMaterial,
        bundle.lightXrayMaterial,
        bundle.viewerBakerMaterial,
        bundle.lightBakerMaterial,
      ];
      expect(materials).toHaveLength(9);
      const disposeSpies = materials.map((m) => vi.spyOn(m, 'dispose'));

      // Swapping TextureNode values must not throw.
      expect(() => {
        uniforms.occTexNode.value = grid2.getTexture();
        uniforms.lightAtlasTexNode.value = lightRt2.texture;
        uniforms.uLightAtlasTileSize.value = 256;
      }).not.toThrow();
      expect(uniforms.occTexNode.value).toBe(grid2.getTexture());
      expect(uniforms.lightAtlasTexNode.value).toBe(lightRt2.texture);

      bundle.dispose();
      for (const spy of disposeSpies) {
        expect(spy).toHaveBeenCalledTimes(1);
      }

      octRt.dispose();
      lightRt1.dispose();
      lightRt2.dispose();
      grid.dispose();
      grid2.dispose();
    }
  );
});
