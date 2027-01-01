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

  test('getLightFixtureColor(6, c) produces pure bright white', () => {
    const c = new THREE.Color();
    expect(getLightFixtureColor(6, c)).toBe(c);
    expect(c.r).toBeCloseTo(1, 5);
    expect(c.g).toBeCloseTo(1, 5);
    expect(c.b).toBeCloseTo(1, 5);
  });

  test('getLightFixtureColor normalizes by max channel to preserve chromaticity within [0, 1]', () => {
    const fixture = new THREE.Color();
    const emission = new THREE.Color();
    for (let i = 0; i < 7; ++i) {
      getLightEmissionColor(i, emission);
      getLightFixtureColor(i, fixture);
      expect(fixture.r).toBeGreaterThanOrEqual(0);
      expect(fixture.r).toBeLessThanOrEqual(1);
      expect(fixture.g).toBeGreaterThanOrEqual(0);
      expect(fixture.g).toBeLessThanOrEqual(1);
      expect(fixture.b).toBeGreaterThanOrEqual(0);
      expect(fixture.b).toBeLessThanOrEqual(1);

      const emissionMax = Math.max(emission.r, emission.g, emission.b);
      const fixtureMax = Math.max(fixture.r, fixture.g, fixture.b);
      expect(fixtureMax).toBeCloseTo(1, 5);
      expect(fixture.r).toBeCloseTo(emission.r / emissionMax, 5);
      expect(fixture.g).toBeCloseTo(emission.g / emissionMax, 5);
      expect(fixture.b).toBeCloseTo(emission.b / emissionMax, 5);
    }

    // Coloured bulbs keep strong channel separation rather than washing out toward white
    for (let i = 0; i < NEUTRAL_GREY_COLOUR_INDEX; ++i) {
      getLightFixtureColor(i, fixture);
      const minChannel = Math.min(fixture.r, fixture.g, fixture.b);
      expect(minChannel).toBeLessThan(0.9);
    }
  });
});
