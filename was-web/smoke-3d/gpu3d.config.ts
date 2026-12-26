import { defineConfig, devices } from '@playwright/test';
import { existsSync } from 'fs';
import path from 'path';

/**
 * Playwright configuration for standalone 3D GPU functional tests (`npm run test:3d-gpu`).
 *
 * Drives `/dev/3d-sandbox` against an isolated Vite server on port 4181 (no database,
 * object storage, or Hono server required) and pins CPU-vs-GPU Grid-DDA parity,
 * WebGPU & WebGL2 TSL shader compilation, sealed-vault occlusion, and FSR 1 upscaling.
 *
 * - In CI (or when `FORCE_SWIFTSHADER=1` / no `/dev/dri`), runs WebGPU via SwiftShader
 *   Vulkan and WebGL2 via ANGLE SwiftShader.
 * - On Linux dev containers with `/dev/dri` GPU passthrough, runs on the hardware GPU.
 */

const PORT = 4181;
const useHardwareGpu =
  existsSync('/dev/dri/renderD128') &&
  process.env.FORCE_SWIFTSHADER !== '1' &&
  !process.env.CI;

const gpuLaunchArgs = useHardwareGpu
  ? [
      '--enable-unsafe-webgpu',
      '--enable-features=Vulkan',
      '--use-gl=angle',
      '--use-angle=vulkan',
      '--ignore-gpu-blocklist',
    ]
  : [
      '--enable-unsafe-webgpu',
      '--enable-features=Vulkan',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--use-vulkan=swiftshader',
      '--enable-unsafe-swiftshader',
      '--ignore-gpu-blocklist',
    ];

export default defineConfig({
  testDir: import.meta.dirname,
  testMatch: '*.test.ts',

  // Software WebGPU (SwiftShader) shader compilation & atlas baking on 4-vCPU CI runners
  timeout: 180000,
  expect: { timeout: 30000 },

  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: [['list']],

  use: {
    baseURL: `http://localhost:${PORT}`,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    navigationTimeout: 30000,
    actionTimeout: 20000,
  },

  projects: [
    {
      name: 'chromium-3d-gpu',
      use: {
        ...devices['Desktop Chrome'],
        channel: 'chromium',
        viewport: { width: 640, height: 400 },
        launchOptions: {
          args: gpuLaunchArgs,
        },
      },
    },
  ],

  webServer: {
    command: `npx vite --port ${PORT} --strictPort --bypass-lock`,
    cwd: path.resolve(import.meta.dirname, '..'),
    url: `http://127.0.0.1:${PORT}/app.html`,
    reuseExistingServer: false,
    timeout: 45000,
  },
});
