import { describe, expect, test } from 'vitest';
import chroma from 'chroma-js';
import * as THREE from 'three';
import {
  getLightEmissionColor,
  getLightFixtureColor,
  hexColours,
  lightHexColours,
  NEUTRAL_GREY_COLOUR_INDEX,
  standardColours,
} from '../src/models/featureColour';

describe('featureColour', () => {
  test('includes 7 standard colours with neutral grey at index 6', () => {
    expect(standardColours).toHaveLength(7);
    expect(hexColours).toHaveLength(7);
    expect(NEUTRAL_GREY_COLOUR_INDEX).toBe(6);
    expect(hexColours[6]).toBe('#919191');
    expect(standardColours[6].lightHexString).toBe('919191');
    expect(standardColours[6].darkHexString).toBe('1f1f1f');
  });

  test('every swatch 0..6 in hexColours has CIE L* within 60 ± 2', () => {
    for (let i = 0; i < 7; ++i) {
      const [l] = chroma(hexColours[i]).lch();
      expect(l).toBeGreaterThanOrEqual(58);
      expect(l).toBeLessThanOrEqual(62);
    }
  });

  test('lightHexColours has 7 uniform-luminance colours with achromatic index 6', () => {
    expect(lightHexColours).toHaveLength(7);

    const [, whiteChroma] = chroma(lightHexColours[NEUTRAL_GREY_COLOUR_INDEX]).lch();
    expect(whiteChroma).toBeLessThan(0.5);

    for (const hex of lightHexColours) {
      const lum = chroma(hex).luminance();
      expect(Math.abs(lum - 0.467)).toBeLessThanOrEqual(0.01);
    }
  });

  test('getLightEmissionColor uses safe modulo indexing into lightHexColours', () => {
    const c = new THREE.Color();
    const expected = new THREE.Color();

    expect(getLightEmissionColor(6, c)).toBe(c);
    expected.set(lightHexColours[6]);
    expect(c.r).toBeCloseTo(expected.r, 6);
    expect(c.g).toBeCloseTo(expected.g, 6);
    expect(c.b).toBeCloseTo(expected.b, 6);

    getLightEmissionColor(-1, c);
    expected.set(lightHexColours[6]);
    expect(c.getHexString()).toBe(expected.getHexString());

    getLightEmissionColor(7, c);
    expected.set(lightHexColours[0]);
    expect(c.getHexString()).toBe(expected.getHexString());
  });

  test('getLightFixtureColor(6, c) produces neutral bright white', () => {
    const c = new THREE.Color();
    expect(getLightFixtureColor(6, c)).toBe(c);
    expect(c.r).toBeGreaterThanOrEqual(0.95);
    expect(c.g).toBeGreaterThanOrEqual(0.95);
    expect(c.b).toBeGreaterThanOrEqual(0.95);
    expect(c.r).toBeCloseTo(c.g, 5);
    expect(c.g).toBeCloseTo(c.b, 5);
  });

  test('getLightFixtureColor clamps all swatches to [0, 1]', () => {
    const c = new THREE.Color();
    for (let i = 0; i < 7; ++i) {
      getLightFixtureColor(i, c);
      expect(c.r).toBeGreaterThanOrEqual(0);
      expect(c.r).toBeLessThanOrEqual(1);
      expect(c.g).toBeGreaterThanOrEqual(0);
      expect(c.g).toBeLessThanOrEqual(1);
      expect(c.b).toBeGreaterThanOrEqual(0);
      expect(c.b).toBeLessThanOrEqual(1);
    }
  });
});
