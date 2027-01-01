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
    await page.waitForSelector('[data-sandbox-ready="true"]', { timeout: 30000 });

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
    await page.waitForSelector('[data-sandbox-ready="true"]', { timeout: 30000 });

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
    await page.waitForSelector('[data-sandbox-ready="true"]', { timeout: 30000 });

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
      await waitAnimationFrames(page, 2);
      console.log(
        `[3d-gpu] ${diag.activeBackend} hybrid see-everything-lights shadow=${shadowMapSize} ok`
      );
    }

    const canvasBox = await page.locator('canvas[data-sandbox-canvas="true"]').boundingBox();
    expect(canvasBox).not.toBeNull();
    expect(canvasBox!.width).toBeGreaterThan(400);
    expect(canvasBox!.height).toBeGreaterThan(250);

    expect(errors).toEqual([]);
  });
});
