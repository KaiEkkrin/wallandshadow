import chroma from 'chroma-js';
import * as THREE from 'three';

// Index of the achromatic neutral grey / white swatch appended to the 6 chromatic hues.
export const NEUTRAL_GREY_COLOUR_INDEX = 6;

const LIGHT_LUMINANCE_L = 74;
const LIGHT_MAX_CHROMA = 65;

// Describes one of the standard colours we can select and use for
// walls and features.
export class FeatureColour {
  private readonly _dark: THREE.Color;
  private readonly _light: THREE.Color;

  constructor(hue: number, chromaValue = 50) {
    const [rDark, gDark, bDark] = chroma.lch(12, chromaValue, hue * 360).rgb();
    const [rLight, gLight, bLight] = chroma.lch(60, chromaValue, hue * 360).rgb();

    this._dark = new THREE.Color(rDark / 255, gDark / 255, bDark / 255);
    this._light = new THREE.Color(rLight / 255, gLight / 255, bLight / 255);
  }

  get dark(): THREE.Color { return this._dark; }
  get light(): THREE.Color { return this._light; }

  // Stored channels are sRGB [0, 1] for 2D shader attributes; pass LinearSRGBColorSpace
  // so getHexString formats the raw channels without re-applying sRGB gamma.
  get darkHexString(): string { return this._dark.getHexString(THREE.LinearSRGBColorSpace); }
  get lightHexString(): string { return this._light.getHexString(THREE.LinearSRGBColorSpace); }
}

function getStandardHues(): number[] {
  const hues: number[] = [];
  for (let i = 0.5; i < 6; ++i) {
    // This twiddle repels our colours from the blue-green hues
    // because I find it hard to distinguish those.  Maybe this is a red herring?
    const shift = (4 - Math.abs(i - 4)) * 0.07 * Math.sign(i - 4);
    hues.push((i + shift) / 6.0);
  }

  return hues;
}

function getStandardColours(): FeatureColour[] {
  const colours = getStandardHues().map(hue => new FeatureColour(hue));
  colours.push(new FeatureColour(0, 0));
  return colours;
}

function clampLchHex(l: number, maxC: number, hueDeg: number): string {
  if (!chroma.lch(l, maxC, hueDeg).clipped()) {
    return chroma.lch(l, maxC, hueDeg).hex();
  }
  let lo = 0;
  let hi = maxC;
  for (let i = 0; i < 16; ++i) {
    const mid = (lo + hi) / 2;
    if (chroma.lch(l, mid, hueDeg).clipped()) {
      hi = mid;
    } else {
      lo = mid;
    }
  }
  return chroma.lch(l, lo, hueDeg).hex();
}

function getLightHexColours(): readonly string[] {
  const hexes = getStandardHues().map(hue =>
    clampLchHex(LIGHT_LUMINANCE_L, LIGHT_MAX_CHROMA, hue * 360),
  );
  hexes.push(chroma.lch(LIGHT_LUMINANCE_L, 0, 0).hex());
  return hexes;
}

export const standardColours = getStandardColours();
export const hexColours = standardColours.map(c => '#' + c.lightHexString);

// Uniform-luminance (L* = 74, linear Y ≈ 0.467) light emission palette matching
// indices 0..6 so white light (index 6) and coloured lights render at equal brightness.
export const lightHexColours: readonly string[] = getLightHexColours();

function safeColourIndex(colourIndex: number, length: number): number {
  const idx = Number.isFinite(colourIndex) ? Math.trunc(colourIndex) : 0;
  return ((idx % length) + length) % length;
}

const LIGHT_FIXTURE_SCALE = (() => {
  const white = new THREE.Color(lightHexColours[NEUTRAL_GREY_COLOUR_INDEX]);
  const peak = Math.max(white.r, white.g, white.b);
  return peak > 0 ? 1 / peak : 1;
})();

export function getLightEmissionColor(colourIndex: number, out: THREE.Color): THREE.Color {
  const safeIdx = safeColourIndex(colourIndex, lightHexColours.length);
  return out.set(lightHexColours[safeIdx]);
}

export function getLightFixtureColor(colourIndex: number, out: THREE.Color): THREE.Color {
  getLightEmissionColor(colourIndex, out);
  return out.setRGB(
    Math.min(1, Math.max(0, out.r * LIGHT_FIXTURE_SCALE)),
    Math.min(1, Math.max(0, out.g * LIGHT_FIXTURE_SCALE)),
    Math.min(1, Math.max(0, out.b * LIGHT_FIXTURE_SCALE)),
  );
}