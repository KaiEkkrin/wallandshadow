import { describe, expect, test } from 'vitest';
import * as THREE from 'three';
import {
  type ILight3D,
  lightAnchor3DString,
} from '@wallandshadow/shared';
import {
  assignActiveLightsToPool3D,
  assignLightsToSlotRange3D,
  resolveLightingUniforms3D,
  selectActiveLights3D,
  shouldShowLightXray3D,
  type LightSlotState3D,
} from '../src/models/three3d/drawing3d';
import {
  LIGHT_SHADOW_NEAR,
  getLight3DWorldPosition,
} from '../src/models/three3d/grid3d';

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

describe('resolveLightingUniforms3D', () => {
  test('maps every losMode and light presence combination to exact uniform indices', () => {
    expect(resolveLightingUniforms3D('all', 0)).toEqual({
      lightingMode: 0,
      losMethod: 0,
      losDimFloor: 0,
    });
    expect(resolveLightingUniforms3D('all', 2)).toEqual({
      lightingMode: 1,
      losMethod: 2,
      losDimFloor: 0,
    });
    expect(resolveLightingUniforms3D('los', 0)).toEqual({
      lightingMode: 2,
      losMethod: 0,
      losDimFloor: 0,
    });
    expect(resolveLightingUniforms3D('los', 2)).toEqual({
      lightingMode: 3,
      losMethod: 2,
      losDimFloor: 0,
    });
    expect(resolveLightingUniforms3D('dim', 0)).toEqual({
      lightingMode: 2,
      losMethod: 0,
      losDimFloor: 0.25,
    });
    expect(resolveLightingUniforms3D('dim', 2)).toEqual({
      lightingMode: 3,
      losMethod: 2,
      losDimFloor: 0.25,
    });
  });
});

describe('selectActiveLights3D', () => {
  test('returns the 16 closest lights from 24 with deterministic lightAnchor3DString tie-breaking', () => {
    const lights: ILight3D[] = [];
    for (let i = 0; i < 24; i++) {
      // Place lights along increasing radii with intentional distance ties
      const ring = Math.floor(i / 2);
      const x = i % 2 === 0 ? ring : -ring;
      const z = i % 4 < 2 ? 0 : 1;
      lights.push(makeSquareFloorLight(x, 0, z, i % 7, 8));
    }

    // Reverse input order to verify ordering does not depend on input order
    const reversed = [...lights].reverse();
    const target = { x: 0.5, y: 0.22, z: 0.5 };
    const selected = selectActiveLights3D(reversed, 'square3d', target, 16);

    const expectedKeys = [...lights]
      .sort((a, b) => {
        const pa = getLight3DWorldPosition('square3d', a.position);
        const pb = getLight3DWorldPosition('square3d', b.position);
        const da = (pa.x - target.x) ** 2 + (pa.y - target.y) ** 2 + (pa.z - target.z) ** 2;
        const db = (pb.x - target.x) ** 2 + (pb.y - target.y) ** 2 + (pb.z - target.z) ** 2;
        if (Math.abs(da - db) > 1e-9) {
          return da - db;
        }
        const ka = lightAnchor3DString(a.position);
        const kb = lightAnchor3DString(b.position);
        return ka < kb ? -1 : ka > kb ? 1 : 0;
      })
      .slice(0, 16)
      .map((l) => lightAnchor3DString(l.position));

    expect(selected).toHaveLength(16);
    expect(selected.map((l) => lightAnchor3DString(l.position))).toEqual(expectedKeys);
  });

  test('breaks exact distance ties deterministically by lightAnchor3DString', () => {
    const target = { x: 1.0, y: 0.5, z: 0.5 };
    const sidePos = makeSquareWallLight(1, 0, 0, 'f0', 1);
    const sideNeg = makeSquareWallLight(1, 0, 0, 'f0', -1);

    const fromPosFirst = selectActiveLights3D([sidePos, sideNeg], 'square3d', target, 1);
    const fromNegFirst = selectActiveLights3D([sideNeg, sidePos], 'square3d', target, 1);

    expect(lightAnchor3DString(sidePos.position)).toBe('1,0,0:f0:+');
    expect(lightAnchor3DString(sideNeg.position)).toBe('1,0,0:f0:-');
    // '+' (0x2b) sorts before '-' (0x2d) in UTF-16 code unit order
    expect(lightAnchor3DString(fromPosFirst[0].position)).toBe('1,0,0:f0:+');
    expect(lightAnchor3DString(fromNegFirst[0].position)).toBe('1,0,0:f0:+');
  });

  test('handles maxActive = 0 and lights.length <= maxActive cleanly', () => {
    const lights = [
      makeSquareFloorLight(5, 0, 0),
      makeSquareFloorLight(0, 0, 0),
    ];
    const target = { x: 0.5, y: 0.22, z: 0.5 };

    expect(selectActiveLights3D(lights, 'square3d', target, 0)).toEqual([]);
    expect(selectActiveLights3D(lights, 'square3d', target, -4)).toEqual([]);
    expect(selectActiveLights3D([], 'square3d', target, 16)).toEqual([]);

    const all = selectActiveLights3D(lights, 'square3d', target, 16);
    expect(all.map((l) => lightAnchor3DString(l.position))).toEqual([
      '0,0,0:floor:+',
      '5,0,0:floor:+',
    ]);
  });
});

function createLightSlot(shadowMapSize: 512 | 256 = 512, castShadow = true): LightSlotState3D {
  const pl = new THREE.PointLight(0xffffff, 0, 18, 1.4);
  pl.castShadow = castShadow;
  pl.shadow.mapSize.set(shadowMapSize, shadowMapSize);
  pl.shadow.camera.near = LIGHT_SHADOW_NEAR;
  pl.shadow.camera.far = 22;
  pl.shadow.camera.updateProjectionMatrix();
  pl.shadow.autoUpdate = false;
  pl.shadow.needsUpdate = false;
  pl.visible = false;
  return {
    light: pl,
    anchorKey: null,
    posX: NaN,
    posY: NaN,
    posZ: NaN,
    distance: NaN,
    shadowMapSize,
    bakedGeoVersion: -1,
  };
}

describe('assignLightsToSlotRange3D', () => {
  test('initializes position, distance, shadow camera near/far, and needsUpdate from NaN slot state and updates on subsequent changes', () => {
    const slot = createLightSlot(512, true);
    const initialLight = makeSquareFloorLight(3, 1, 4, 2, 10);
    const expectedPos = getLight3DWorldPosition('square3d', initialLight.position);
    const expectedDist = initialLight.radius * 1.4;

    assignLightsToSlotRange3D({
      slots: [slot],
      startIdx: 0,
      endIdx: 1,
      gridType: 'square3d',
      tierLights: [initialLight],
      shadowMapSize: 512,
      geometryVersion: 0,
    });

    expect(slot.light.visible).toBe(true);
    expect(slot.light.position.x).toBeCloseTo(expectedPos.x, 6);
    expect(slot.light.position.y).toBeCloseTo(expectedPos.y, 6);
    expect(slot.light.position.z).toBeCloseTo(expectedPos.z, 6);
    expect(slot.posX).toBeCloseTo(expectedPos.x, 6);
    expect(slot.posY).toBeCloseTo(expectedPos.y, 6);
    expect(slot.posZ).toBeCloseTo(expectedPos.z, 6);
    expect(slot.light.distance).toBeCloseTo(expectedDist, 6);
    expect(slot.distance).toBeCloseTo(expectedDist, 6);
    expect(slot.light.shadow.camera.near).toBeCloseTo(LIGHT_SHADOW_NEAR, 6);
    expect(slot.light.shadow.camera.far).toBeCloseTo(expectedDist, 6);
    expect(slot.light.shadow.needsUpdate).toBe(true);
    expect(slot.bakedGeoVersion).toBe(0);

    // Re-running with identical state and geometryVersion does not re-dirty shadows
    slot.light.shadow.needsUpdate = false;
    assignLightsToSlotRange3D({
      slots: [slot],
      startIdx: 0,
      endIdx: 1,
      gridType: 'square3d',
      tierLights: [initialLight],
      shadowMapSize: 512,
      geometryVersion: 0,
    });
    expect(slot.light.shadow.needsUpdate).toBe(false);

    // Radius change updates distance, shadow.camera.far, and marks shadow dirty
    const resizedLight = makeSquareFloorLight(3, 1, 4, 2, 20);
    const resizedDist = resizedLight.radius * 1.4;
    assignLightsToSlotRange3D({
      slots: [slot],
      startIdx: 0,
      endIdx: 1,
      gridType: 'square3d',
      tierLights: [resizedLight],
      shadowMapSize: 512,
      geometryVersion: 0,
    });
    expect(slot.light.distance).toBeCloseTo(resizedDist, 6);
    expect(slot.distance).toBeCloseTo(resizedDist, 6);
    expect(slot.light.shadow.camera.far).toBeCloseTo(resizedDist, 6);
    expect(slot.light.shadow.needsUpdate).toBe(true);

    // Geometry version bump re-dirties shadows without changing position or distance
    slot.light.shadow.needsUpdate = false;
    assignLightsToSlotRange3D({
      slots: [slot],
      startIdx: 0,
      endIdx: 1,
      gridType: 'square3d',
      tierLights: [resizedLight],
      shadowMapSize: 512,
      geometryVersion: 1,
    });
    expect(slot.light.shadow.needsUpdate).toBe(true);
    expect(slot.bakedGeoVersion).toBe(1);

    // Evicting the slot with a light at a new position moves position and re-dirties shadows
    slot.light.shadow.needsUpdate = false;
    const movedLight = makeSquareFloorLight(-2, 0, 7, 4, 8);
    const movedPos = getLight3DWorldPosition('square3d', movedLight.position);
    const movedDist = movedLight.radius * 1.4;
    assignLightsToSlotRange3D({
      slots: [slot],
      startIdx: 0,
      endIdx: 1,
      gridType: 'square3d',
      tierLights: [movedLight],
      shadowMapSize: 512,
      geometryVersion: 1,
    });
    expect(slot.light.position.x).toBeCloseTo(movedPos.x, 6);
    expect(slot.light.position.y).toBeCloseTo(movedPos.y, 6);
    expect(slot.light.position.z).toBeCloseTo(movedPos.z, 6);
    expect(slot.light.distance).toBeCloseTo(movedDist, 6);
    expect(slot.light.shadow.camera.far).toBeCloseTo(movedDist, 6);
    expect(slot.light.shadow.needsUpdate).toBe(true);

    slot.light.dispose();
  });

  test('does not flag shadow.needsUpdate on non-shadow-casting slots', () => {
    const slot = createLightSlot(512, false);
    const light = makeSquareFloorLight(1, 0, 1, 6, 8);

    assignLightsToSlotRange3D({
      slots: [slot],
      startIdx: 0,
      endIdx: 1,
      gridType: 'square3d',
      tierLights: [light],
      shadowMapSize: 512,
      geometryVersion: 0,
    });

    expect(slot.light.visible).toBe(true);
    expect(slot.light.distance).toBeCloseTo(light.radius * 1.4, 6);
    expect(slot.light.shadow.needsUpdate).toBe(false);
    slot.light.dispose();
  });
});

describe('assignActiveLightsToPool3D', () => {
  test('caps active lights to maxShadowCastingLights with zero active unshadowed slots', () => {
    const maxShadowCastingLights = 8;
    const slots: LightSlotState3D[] = [];
    for (let i = 0; i < 16; i++) {
      const slot = createLightSlot(512, i < maxShadowCastingLights);
      if (i >= maxShadowCastingLights) {
        // Seed overflow slots as active to verify they are explicitly turned off
        slot.light.visible = true;
        slot.light.intensity = 3;
        slot.anchorKey = `stale-${i}`;
      }
      slots.push(slot);
    }

    const lights: ILight3D[] = [];
    for (let i = 0; i < 20; i++) {
      lights.push(makeSquareFloorLight(i, 0, 0, i % 7, 8));
    }

    const active = assignActiveLightsToPool3D({
      slots,
      lights,
      gridType: 'square3d',
      target: { x: 0.5, y: 0.22, z: 0.5 },
      maxShadowCastingLights,
      shadowMapSize: 512,
      geometryVersion: 0,
    });

    expect(active).toHaveLength(maxShadowCastingLights);
    const activeSlots = slots.filter((s) => s.light.visible);
    expect(activeSlots.length).toBeLessThanOrEqual(maxShadowCastingLights);
    expect(activeSlots).toHaveLength(maxShadowCastingLights);
    expect(activeSlots.every((s) => s.light.castShadow)).toBe(true);

    for (let i = maxShadowCastingLights; i < slots.length; i++) {
      expect(slots[i].light.castShadow).toBe(false);
      expect(slots[i].light.visible).toBe(false);
      expect(slots[i].light.intensity).toBe(0);
      expect(slots[i].anchorKey).toBeNull();
    }

    for (const slot of slots) {
      slot.light.dispose();
    }
  });
});

describe('shouldShowLightXray3D', () => {
  test('never reveals X-ray silhouettes in strict los mode or when disabled or empty', () => {
    expect(shouldShowLightXray3D(true, 'all', 2)).toBe(true);
    expect(shouldShowLightXray3D(true, 'dim', 2)).toBe(true);
    expect(shouldShowLightXray3D(true, 'los', 2)).toBe(false);
    expect(shouldShowLightXray3D(false, 'all', 2)).toBe(false);
    expect(shouldShowLightXray3D(undefined, 'dim', 2)).toBe(false);
    expect(shouldShowLightXray3D(true, 'all', 0)).toBe(false);
  });
});
