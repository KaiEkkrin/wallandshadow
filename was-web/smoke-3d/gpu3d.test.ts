import { expect, Page, test } from '@playwright/test';

interface SandboxParityReport {
  checkedCells: number;
  matchedCells: number;
  mismatchedCells: number;
  mismatchCoords: { x: number; y: number; z: number }[];
}

interface SandboxDiagnostics {
  requestedBackend: string;
  activeBackend: string;
  gpuVendor: string;
}

interface SandboxHandle {
  isReady: () => boolean;
  getDiagnostics: () => SandboxDiagnostics;
  updateConfig: (partial: Record<string, unknown>) => Promise<void>;
  verifyParity: () => Promise<SandboxParityReport>;
  projectWorldToCanvas: (
    x: number,
    y: number,
    z: number
  ) => { x: number; y: number; inBounds: boolean } | null;
}

declare global {
  interface Window {
    __sandbox3d?: SandboxHandle;
  }
}

async function waitAnimationFrames(page: Page, count = 2): Promise<void> {
  await page.evaluate(
    (n) =>
      new Promise<void>((resolve) => {
        let i = 0;
        const step = () => {
          if (++i >= n) resolve();
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    count
  );
}

interface PatchRgbStats {
  maxR: number;
  maxG: number;
  maxB: number;
  avgR: number;
  avgG: number;
  avgB: number;
  pixels: [number, number, number][];
}

async function sampleCanvasPatchRgb(
  page: Page,
  cx: number,
  cy: number,
  canvasBox: { x: number; y: number; width: number; height: number },
  halfSize = 1
): Promise<PatchRgbStats> {
  // Use page.screenshot with an explicit clip instead of locator.screenshot so Playwright
  // skips element stability checks that can stall against continuous rAF frames on SwiftShader.
  const pngBuffer = await page.screenshot({
    clip: {
      x: Math.floor(canvasBox.x),
      y: Math.floor(canvasBox.y),
      width: Math.ceil(canvasBox.width),
      height: Math.ceil(canvasBox.height),
    },
    animations: 'allow',
    timeout: 60000,
  });
  const base64 = pngBuffer.toString('base64');
  return page.evaluate(
    async ({ b64, x0, y0, cw, ch, r }) => {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const blob = new Blob([bytes], { type: 'image/png' });
      const bmp = await createImageBitmap(blob);
      const off = new OffscreenCanvas(bmp.width, bmp.height);
      const ctx = off.getContext('2d');
      if (!ctx) {
        bmp.close();
        throw new Error('Failed to acquire 2D context for PNG decode');
      }
      ctx.drawImage(bmp, 0, 0);
      bmp.close();
      const scaleX = cw > 0 ? off.width / cw : 1;
      const scaleY = ch > 0 ? off.height / ch : 1;
      const ix = Math.round(x0 * scaleX);
      const iy = Math.round(y0 * scaleY);
      const sx = Math.max(0, ix - r);
      const sy = Math.max(0, iy - r);
      const ex = Math.min(off.width - 1, ix + r);
      const ey = Math.min(off.height - 1, iy + r);
      const data = ctx.getImageData(sx, sy, ex - sx + 1, ey - sy + 1).data;
      let maxR = 0;
      let maxG = 0;
      let maxB = 0;
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      const pixels: [number, number, number][] = [];
      for (let i = 0; i < data.length; i += 4) {
        const pr = data[i];
        const pg = data[i + 1];
        const pb = data[i + 2];
        maxR = Math.max(maxR, pr);
        maxG = Math.max(maxG, pg);
        maxB = Math.max(maxB, pb);
        sumR += pr;
        sumG += pg;
        sumB += pb;
        pixels.push([pr, pg, pb]);
      }
      const count = Math.max(1, pixels.length);
      return {
        maxR,
        maxG,
        maxB,
        avgR: sumR / count,
        avgG: sumG / count,
        avgB: sumB / count,
        pixels,
      };
    },
    { b64: base64, x0: cx, y0: cy, cw: canvasBox.width, ch: canvasBox.height, r: halfSize }
  );
}

/**
 * Verifies real rendered pixels (not just semantic parity readback):
 * In `square-rooms` with `viewers=1` (`hero-glb` in east hall at (2, 0, 0)), the floor
 * cell (-4, 0, 0) center (-3.5, 0.0, 0.5) is directly illuminated by `crystal-west`
 * (#42d4ff at (-3.5, 0.75, -1.5)), open to the sky (south of the Y=2 tower deck),
 * and fully occluded behind the solid X=0 dividing wall.
 */
async function assertHybridOutOfLosLightMasked(
  page: Page,
  backendLabel: string
): Promise<void> {
  // Keep 50% scale & 256px cached shadows so 4-vCPU SwiftShader CI rasterizes quickly
  // while still exercising the full Hybrid PointLight + pbrMask/specular/metalness shader path.
  const baseCfg = {
    scene: 'square-rooms',
    style: 'diorama',
    losMethod: 'hybrid',
    softLosMode: 'octahedral-pcss',
    camera: 'top-down',
    stipple: 'off',
    viewerCount: 1,
    lightCount: 4,
    shadowMapSize: 256,
    renderScale: '50',
    upscaler: 'bilinear',
  };

  await page.evaluate(
    (cfg) => window.__sandbox3d!.updateConfig({ ...cfg, lighting: 'see-everything-lights' }),
    baseCfg
  );
  await waitAnimationFrames(page, 2);

  const canvasBox = await page.locator('canvas[data-sandbox-canvas="true"]').boundingBox();
  expect(canvasBox).not.toBeNull();

  const proj = await page.evaluate(() =>
    window.__sandbox3d!.projectWorldToCanvas(-3.5, 0.0, 0.5)
  );
  expect(proj, `${backendLabel}: projected cell (-4, 0, 0) should exist`).not.toBeNull();
  expect(
    proj!.inBounds,
    `${backendLabel}: projected cell (-4, 0, 0) out of bounds: ${JSON.stringify(proj)}`
  ).toBe(true);

  const lit = await sampleCanvasPatchRgb(page, proj!.x, proj!.y, canvasBox!);
  const litPeak = Math.max(lit.avgR, lit.avgG, lit.avgB);
  console.log(
    `[3d-gpu] ${backendLabel} hybrid light-mask lit@(${proj!.x.toFixed(1)},${proj!.y.toFixed(1)}) avg=(${lit.avgR.toFixed(1)},${lit.avgG.toFixed(1)},${lit.avgB.toFixed(1)}) max=(${lit.maxR},${lit.maxG},${lit.maxB})`
  );
  expect(
    litPeak,
    `${backendLabel}: expected see-everything-lights Hybrid room pixel to be illuminated, got ${JSON.stringify(lit.pixels)}`
  ).toBeGreaterThan(25);

  await page.evaluate(
    (cfg) => window.__sandbox3d!.updateConfig({ ...cfg, lighting: 'los-and-lights' }),
    baseCfg
  );
  await waitAnimationFrames(page, 2);

  const dark = await sampleCanvasPatchRgb(page, proj!.x, proj!.y, canvasBox!);
  console.log(
    `[3d-gpu] ${backendLabel} hybrid light-mask dark@(${proj!.x.toFixed(1)},${proj!.y.toFixed(1)}) avg=(${dark.avgR.toFixed(1)},${dark.avgG.toFixed(1)},${dark.avgB.toFixed(1)}) max=(${dark.maxR},${dark.maxG},${dark.maxB})`
  );
  expect(
    dark.maxR,
    `${backendLabel}: out-of-LoS red light leak in Hybrid los-and-lights: ${JSON.stringify(dark.pixels)}`
  ).toBeLessThanOrEqual(2);
  expect(
    dark.maxG,
    `${backendLabel}: out-of-LoS green light leak in Hybrid los-and-lights: ${JSON.stringify(dark.pixels)}`
  ).toBeLessThanOrEqual(2);
  expect(
    dark.maxB,
    `${backendLabel}: out-of-LoS blue light leak in Hybrid los-and-lights: ${JSON.stringify(dark.pixels)}`
  ).toBeLessThanOrEqual(2);
}

test.describe('3D Maps GPU functional & parity verification (#442)', () => {
  test('pins 100% CPU-vs-GPU Grid-DDA parity on WebGPU (square3d, hex3d, occlusion-gauntlet)', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });
    page.on('pageerror', (err) => {
      errors.push(`pageerror: ${String(err)}`);
    });

    // Boot at 50% render scale so SwiftShader CI renders frames quickly while parity still
    // evaluates the full 512×512 octahedral atlas and exact analytical GPU DDA shaders.
    await page.goto(
      '/dev/3d-sandbox?scene=square-rooms&style=diorama&lighting=los-only&losMethod=grid-dda&soft=octahedral-pcss&scale=50&viewers=4&hud=0',
      { waitUntil: 'domcontentloaded' }
    );
    await page.waitForSelector('[data-sandbox-ready="true"]', { timeout: 60000 });

    const diag = await page.evaluate(() => window.__sandbox3d!.getDiagnostics());
    expect(['webgpu', 'webgl2']).toContain(diag.activeBackend);
    console.log(`[3d-gpu] WebGPU core parity activeBackend=${diag.activeBackend} vendor=${diag.gpuVendor}`);

    // Group softLosMode checks per scene to avoid redundant scene rebuilds / WGSL recompiles
    const cases: readonly { scene: string; viewerCount: number; softLosMode: string }[] = [
      { scene: 'square-rooms', viewerCount: 4, softLosMode: 'octahedral-pcss' },
      { scene: 'square-rooms', viewerCount: 4, softLosMode: 'dda-1x' },
      { scene: 'hex-citadel', viewerCount: 4, softLosMode: 'octahedral-pcss' },
      { scene: 'hex-citadel', viewerCount: 4, softLosMode: 'dda-1x' },
      { scene: 'occlusion-gauntlet', viewerCount: 2, softLosMode: 'octahedral-pcss' },
    ];

    for (const c of cases) {
      const t0 = Date.now();
      await page.evaluate((cfg) => window.__sandbox3d!.updateConfig(cfg), {
        scene: c.scene,
        viewerCount: c.viewerCount,
        softLosMode: c.softLosMode,
        lighting: 'los-only',
        losMethod: 'grid-dda',
      });
      const report = await page.evaluate(() => window.__sandbox3d!.verifyParity());
      console.log(
        `[3d-gpu] webgpu ${c.scene} v=${c.viewerCount} ${c.softLosMode}: ${report.matchedCells}/${report.checkedCells} (${Date.now() - t0}ms)`
      );
      expect(report.checkedCells).toBeGreaterThan(0);
      expect(
        report.mismatchedCells,
        `${c.scene} (v=${c.viewerCount}, ${c.softLosMode}) mismatches: ${JSON.stringify(report.mismatchCoords)}`
      ).toBe(0);
    }

    await waitAnimationFrames(page, 2);
    expect(errors).toEqual([]);
  });

  test('pins 100% CPU-vs-GPU parity on WebGPU grazing doorway stress regressions', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });
    page.on('pageerror', (err) => {
      errors.push(`pageerror: ${String(err)}`);
    });

    // Boot directly into stress-square v=3 (49 probes, exact grazing doorway regression)
    await page.goto(
      '/dev/3d-sandbox?scene=stress-square&style=diorama&lighting=los-only&losMethod=grid-dda&soft=octahedral-pcss&scale=50&viewers=3&hud=0',
      { waitUntil: 'domcontentloaded' }
    );
    await page.waitForSelector('[data-sandbox-ready="true"]', { timeout: 60000 });

    const cases: readonly { scene: string; viewerCount: number }[] = [
      { scene: 'stress-square', viewerCount: 3 },
      { scene: 'stress-hex', viewerCount: 4 },
    ];

    for (const c of cases) {
      const t0 = Date.now();
      await page.evaluate((cfg) => window.__sandbox3d!.updateConfig(cfg), {
        scene: c.scene,
        viewerCount: c.viewerCount,
        softLosMode: 'octahedral-pcss',
        lighting: 'los-only',
        losMethod: 'grid-dda',
      });
      const report = await page.evaluate(() => window.__sandbox3d!.verifyParity());
      console.log(
        `[3d-gpu] webgpu stress ${c.scene} v=${c.viewerCount}: ${report.matchedCells}/${report.checkedCells} (${Date.now() - t0}ms)`
      );
      expect(report.checkedCells).toBeGreaterThan(0);
      expect(
        report.mismatchedCells,
        `${c.scene} (v=${c.viewerCount}) mismatches: ${JSON.stringify(report.mismatchCoords)}`
      ).toBe(0);
    }

    expect(errors).toEqual([]);
  });

  test('pins 100% parity on WebGL2 fallback and exercises Hybrid, See All + Lights, and FSR 1', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });
    page.on('pageerror', (err) => {
      errors.push(`pageerror: ${String(err)}`);
    });

    // Boot directly on WebGL2 fallback with FSR 1 + 256px cached shadows + See All + Lights
    await page.goto(
      '/dev/3d-sandbox?backend=webgl2&scene=square-rooms&style=diorama&lighting=see-everything-lights&losMethod=hybrid&scale=50&upscaler=fsr1&shadowSize=256&lights=4&hud=0',
      { waitUntil: 'domcontentloaded' }
    );
    await page.waitForSelector('[data-sandbox-ready="true"]', { timeout: 60000 });

    const diag = await page.evaluate(() => window.__sandbox3d!.getDiagnostics());
    expect(diag.activeBackend).toBe('webgl2');
    console.log(`[3d-gpu] WebGL2 test activeBackend=${diag.activeBackend} vendor=${diag.gpuVendor}`);

    // Verify WebGL2 parity across square3d, hex3d, and sealed-vault gauntlet
    for (const c of [
      { scene: 'square-rooms', viewerCount: 4 },
      { scene: 'hex-citadel', viewerCount: 4 },
      { scene: 'occlusion-gauntlet', viewerCount: 2 },
    ]) {
      const t0 = Date.now();
      await page.evaluate((cfg) => window.__sandbox3d!.updateConfig(cfg), {
        scene: c.scene,
        viewerCount: c.viewerCount,
        lighting: 'los-and-lights',
        losMethod: 'hybrid',
        softLosMode: 'octahedral-pcss',
      });
      const report = await page.evaluate(() => window.__sandbox3d!.verifyParity());
      console.log(
        `[3d-gpu] webgl2 ${c.scene} v=${c.viewerCount}: ${report.matchedCells}/${report.checkedCells} (${Date.now() - t0}ms)`
      );
      expect(report.checkedCells).toBeGreaterThan(0);
      expect(
        report.mismatchedCells,
        `webgl2 ${c.scene} (v=${c.viewerCount}) mismatches: ${JSON.stringify(report.mismatchCoords)}`
      ).toBe(0);
    }

    // Exercise See All + Lights with both shadowMapSize 256 and 512, Luminous Rim,
    // Top-Down + Y-Slice, and FSR 1 -> Bilinear teardown
    await page.evaluate(() =>
      window.__sandbox3d!.updateConfig({
        scene: 'square-rooms',
        style: 'luminous',
        lighting: 'see-everything-lights',
        losMethod: 'hybrid',
        camera: 'top-down',
        stipple: 'y-slice',
        renderScale: '75',
        upscaler: 'fsr1',
        shadowMapSize: 256,
      })
    );
    await waitAnimationFrames(page, 2);

    await page.evaluate(() =>
      window.__sandbox3d!.updateConfig({
        scene: 'square-rooms',
        style: 'diorama',
        lighting: 'see-everything-lights',
        losMethod: 'hybrid',
        camera: 'diablo-persp',
        stipple: 'corridor',
        renderScale: '50',
        upscaler: 'bilinear',
        shadowMapSize: 512,
      })
    );
    await waitAnimationFrames(page, 2);

    await page.evaluate(() =>
      window.__sandbox3d!.updateConfig({
        lighting: 'los-and-lights',
        losMethod: 'hybrid',
      })
    );
    await waitAnimationFrames(page, 2);

    // Verify rendered pixels prove Hybrid PointLights illuminate in see-everything-lights
    // and drop strictly to pitch-black umbra (<= 2) outside LoS in los-and-lights.
    await assertHybridOutOfLosLightMasked(page, 'webgl2');

    // Ensure the sandbox canvas is mounted and sized cleanly with zero errors
    const canvasBox = await page.locator('canvas[data-sandbox-canvas="true"]').boundingBox();
    expect(canvasBox).not.toBeNull();
    expect(canvasBox!.width).toBeGreaterThan(400);
    expect(canvasBox!.height).toBeGreaterThan(250);

    expect(errors).toEqual([]);
  });

  test('verifies Hybrid los-and-lights parity and shadowMapSize 256/512 on WebGPU', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });
    page.on('pageerror', (err) => {
      errors.push(`pageerror: ${String(err)}`);
    });

    await page.goto(
      '/dev/3d-sandbox?scene=occlusion-gauntlet&style=diorama&lighting=los-and-lights&losMethod=hybrid&soft=octahedral-pcss&scale=50&shadowSize=512&lights=4&viewers=2&hud=0',
      { waitUntil: 'domcontentloaded' }
    );
    await page.waitForSelector('[data-sandbox-ready="true"]', { timeout: 60000 });

    const diag = await page.evaluate(() => window.__sandbox3d!.getDiagnostics());
    expect(['webgpu', 'webgl2']).toContain(diag.activeBackend);
    console.log(`[3d-gpu] Hybrid lights activeBackend=${diag.activeBackend} vendor=${diag.gpuVendor}`);

    for (const c of [
      { scene: 'occlusion-gauntlet', viewerCount: 2, shadowMapSize: 512 },
      { scene: 'square-rooms', viewerCount: 4, shadowMapSize: 512 },
      { scene: 'square-rooms', viewerCount: 4, shadowMapSize: 256 },
    ]) {
      const t0 = Date.now();
      await page.evaluate((cfg) => window.__sandbox3d!.updateConfig(cfg), {
        scene: c.scene,
        viewerCount: c.viewerCount,
        lighting: 'los-and-lights',
        losMethod: 'hybrid',
        softLosMode: 'octahedral-pcss',
        shadowMapSize: c.shadowMapSize,
        lightCount: 4,
      });
      const report = await page.evaluate(() => window.__sandbox3d!.verifyParity());
      console.log(
        `[3d-gpu] ${diag.activeBackend} hybrid los-and-lights ${c.scene} v=${c.viewerCount} shadow=${c.shadowMapSize}: ${report.matchedCells}/${report.checkedCells} (${Date.now() - t0}ms)`
      );
      expect(report.checkedCells).toBeGreaterThan(0);
      expect(
        report.mismatchedCells,
        `${c.scene} (v=${c.viewerCount}, shadow=${c.shadowMapSize}) mismatches: ${JSON.stringify(report.mismatchCoords)}`
      ).toBe(0);
    }

    // Exercise see-everything-lights at both 512px and 256px cached shadow map sizes
    for (const shadowMapSize of [512, 256] as const) {
      await page.evaluate((sz) =>
        window.__sandbox3d!.updateConfig({
          scene: 'square-rooms',
          style: 'diorama',
          lighting: 'see-everything-lights',
          losMethod: 'hybrid',
          shadowMapSize: sz,
          lightCount: 4,
        }),
        shadowMapSize
      );
      await waitAnimationFrames(page, shadowMapSize === 512 ? 1 : 2);
      console.log(
        `[3d-gpu] ${diag.activeBackend} hybrid see-everything-lights shadow=${shadowMapSize} ok`
      );
    }

    // Verify rendered pixels prove Hybrid PointLights illuminate in see-everything-lights
    // and drop strictly to pitch-black umbra (<= 2) outside LoS in los-and-lights.
    await assertHybridOutOfLosLightMasked(page, diag.activeBackend);

    const canvasBox = await page.locator('canvas[data-sandbox-canvas="true"]').boundingBox();
    expect(canvasBox).not.toBeNull();
    expect(canvasBox!.width).toBeGreaterThan(400);
    expect(canvasBox!.height).toBeGreaterThan(250);

    expect(errors).toEqual([]);
  });
});
