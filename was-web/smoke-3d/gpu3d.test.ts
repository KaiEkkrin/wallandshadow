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

async function waitAnimationFrames(page: Page, count = 4): Promise<void> {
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
  test('pins 100% CPU-vs-GPU Grid-DDA parity across square3d and hex3d on WebGPU', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });
    page.on('pageerror', (err) => {
      errors.push(`pageerror: ${String(err)}`);
    });

    // Load the standalone 3D sandbox on WebGPU with HUD hidden for fast parity checks
    await page.goto(
      '/dev/3d-sandbox?scene=square-rooms&style=diorama&lighting=los-only&losMethod=grid-dda&soft=octahedral-pcss&viewers=4&hud=0',
      { waitUntil: 'domcontentloaded' }
    );
    await page.waitForSelector('[data-sandbox-ready="true"]', { timeout: 30000 });
    await waitAnimationFrames(page, 4);

    // Verify WebGPU (or automatic WebGL2 fallback if host lacks Vulkan) initialized cleanly
    const diag = await page.evaluate(() => window.__sandbox3d!.getDiagnostics());
    expect(['webgpu', 'webgl2']).toContain(diag.activeBackend);

    // Check Cached Octahedral PCSS parity across all 5 scenes including previously-grazing viewer counts
    const cases: readonly { scene: string; viewerCount: number; softLosMode: string }[] = [
      { scene: 'square-rooms', viewerCount: 4, softLosMode: 'octahedral-pcss' },
      { scene: 'hex-citadel', viewerCount: 4, softLosMode: 'octahedral-pcss' },
      { scene: 'occlusion-gauntlet', viewerCount: 2, softLosMode: 'octahedral-pcss' },
      { scene: 'stress-square', viewerCount: 3, softLosMode: 'octahedral-pcss' },
      { scene: 'stress-square', viewerCount: 8, softLosMode: 'octahedral-pcss' },
      { scene: 'stress-hex', viewerCount: 4, softLosMode: 'octahedral-pcss' },
      { scene: 'square-rooms', viewerCount: 4, softLosMode: 'dda-1x' },
      { scene: 'hex-citadel', viewerCount: 4, softLosMode: 'dda-1x' },
    ];

    for (const c of cases) {
      await page.evaluate((cfg) => window.__sandbox3d!.updateConfig(cfg), {
        scene: c.scene,
        viewerCount: c.viewerCount,
        softLosMode: c.softLosMode,
        lighting: 'los-only',
        losMethod: 'grid-dda',
      });
      await waitAnimationFrames(page, 2);
      const report = await page.evaluate(() => window.__sandbox3d!.verifyParity());
      expect(report.checkedCells).toBeGreaterThan(0);
      expect(
        report.mismatchedCells,
        `${c.scene} (v=${c.viewerCount}, ${c.softLosMode}) mismatches: ${JSON.stringify(report.mismatchCoords)}`
      ).toBe(0);
    }

    expect(errors).toEqual([]);
  });

  test('pins 100% CPU-vs-GPU parity on WebGL2 fallback and exercises Hybrid, See All + Lights, and FSR 1', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });
    page.on('pageerror', (err) => {
      errors.push(`pageerror: ${String(err)}`);
    });

    // Boot directly on WebGL2 fallback to verify cross-backend TSL shader compilation & parity
    await page.goto(
      '/dev/3d-sandbox?backend=webgl2&scene=square-rooms&style=diorama&lighting=see-everything-lights&losMethod=hybrid&scale=50&upscaler=fsr1&shadowSize=256&lights=4&hud=0',
      { waitUntil: 'domcontentloaded' }
    );
    await page.waitForSelector('[data-sandbox-ready="true"]', { timeout: 30000 });
    await waitAnimationFrames(page, 4);

    const diag = await page.evaluate(() => window.__sandbox3d!.getDiagnostics());
    expect(diag.activeBackend).toBe('webgl2');

    // Verify WebGL2 parity across square3d, hex3d, and grazing stress probes
    for (const c of [
      { scene: 'square-rooms', viewerCount: 4 },
      { scene: 'hex-citadel', viewerCount: 4 },
      { scene: 'occlusion-gauntlet', viewerCount: 2 },
      { scene: 'stress-hex', viewerCount: 4 },
    ]) {
      await page.evaluate((cfg) => window.__sandbox3d!.updateConfig(cfg), {
        scene: c.scene,
        viewerCount: c.viewerCount,
        lighting: 'los-and-lights',
        losMethod: 'hybrid',
        softLosMode: 'octahedral-pcss',
      });
      await waitAnimationFrames(page, 2);
      const report = await page.evaluate(() => window.__sandbox3d!.verifyParity());
      expect(report.checkedCells).toBeGreaterThan(0);
      expect(
        report.mismatchedCells,
        `webgl2 ${c.scene} (v=${c.viewerCount}) mismatches: ${JSON.stringify(report.mismatchCoords)}`
      ).toBe(0);
    }

    // Exercise See All + Lights, Luminous Rim, Top-Down + Y-Slice, and FSR 1 -> Bilinear teardown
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
      })
    );
    await waitAnimationFrames(page, 4);

    await page.evaluate(() =>
      window.__sandbox3d!.updateConfig({
        style: 'diorama',
        lighting: 'los-and-lights',
        losMethod: 'hybrid',
        camera: 'diablo-persp',
        stipple: 'corridor',
        renderScale: '100',
        upscaler: 'bilinear',
      })
    );
    await waitAnimationFrames(page, 4);

    // Ensure the sandbox canvas is mounted and sized cleanly with zero errors
    const canvasBox = await page.locator('canvas[data-sandbox-canvas="true"]').boundingBox();
    expect(canvasBox).not.toBeNull();
    expect(canvasBox!.width).toBeGreaterThan(400);
    expect(canvasBox!.height).toBeGreaterThan(300);

    expect(errors).toEqual([]);
  });
});
