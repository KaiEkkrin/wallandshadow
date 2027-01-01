import { describe, expect, test } from 'vitest';
import {
  type ILight3D,
  lightAnchor3DString,
} from '@wallandshadow/shared';
import {
  resolveLightingUniforms3D,
  selectActiveLights3D,
} from '../src/models/three3d/drawing3d';
import { getLight3DWorldPosition } from '../src/models/three3d/grid3d';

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
