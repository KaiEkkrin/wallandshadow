#!/usr/bin/env node
/**
 * Probes WebGL2 and WebGPU capabilities (including a live WGSL compute shader
 * dispatch) inside Playwright Chromium on a secure localhost context.
 *
 * Run from anywhere in the repo:
 *   node .agents/skills/3d-visual-verify/scripts/probe-gpu.mjs
 */

import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../..');
const require = createRequire(path.join(repoRoot, 'was-web/package.json'));
const { chromium } = require('@playwright/test');

const PROFILES = [
  {
    name: 'default-headless',
    options: { headless: true, args: [] },
  },
  {
    name: 'chromium-webgpu-vulkan',
    options: {
      headless: true,
      channel: 'chromium',
      args: [
        '--enable-unsafe-webgpu',
        '--enable-features=Vulkan',
        '--use-gl=angle',
        '--use-angle=vulkan',
        '--ignore-gpu-blocklist',
      ],
    },
  },
  {
    name: 'chromium-webgpu-auto',
    options: {
      headless: true,
      channel: 'chromium',
      args: [
        '--enable-unsafe-webgpu',
        '--enable-features=Vulkan',
        '--ignore-gpu-blocklist',
      ],
    },
  },
];

const server = http.createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end('<!doctype html><html><body>gpu-probe</body></html>');
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const url = `http://localhost:${port}`;

try {
  for (const profile of PROFILES) {
    let browser;
    try {
      browser = await chromium.launch(profile.options);
      const page = await browser.newPage();
      await page.goto(url);

      const report = await page.evaluate(async () => {
        const canvas = document.createElement('canvas');
        const gl = canvas.getContext('webgl2');
        const dbg = gl ? gl.getExtension('WEBGL_debug_renderer_info') : null;
        const webgl2 = gl
          ? {
              vendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
              renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
            }
          : null;

        let webgpu = 'unavailable';
        if (navigator.gpu) {
          const adapter = await navigator.gpu.requestAdapter();
          if (adapter) {
            let computeOk = false;
            try {
              const device = await adapter.requestDevice();
              const shader = device.createShaderModule({
                code: `
                  @group(0) @binding(0) var<storage, read_write> out: array<u32>;
                  @compute @workgroup_size(1) fn main() { out[0] = 42u; }
                `,
              });
              const pipeline = device.createComputePipeline({
                layout: 'auto',
                compute: { module: shader, entryPoint: 'main' },
              });
              const storage = device.createBuffer({
                size: 4,
                usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
              });
              const readback = device.createBuffer({
                size: 4,
                usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
              });
              const bg = device.createBindGroup({
                layout: pipeline.getBindGroupLayout(0),
                entries: [{ binding: 0, resource: { buffer: storage } }],
              });
              const enc = device.createCommandEncoder();
              const pass = enc.beginComputePass();
              pass.setPipeline(pipeline);
              pass.setBindGroup(0, bg);
              pass.dispatchWorkgroups(1);
              pass.end();
              enc.copyBufferToBuffer(storage, 0, readback, 0, 4);
              device.queue.submit([enc.finish()]);
              await readback.mapAsync(GPUMapMode.READ);
              computeOk = new Uint32Array(readback.getMappedRange())[0] === 42;
              readback.unmap();
              device.destroy();
            } catch {
              computeOk = false;
            }

            webgpu = {
              vendor: adapter.info?.vendor ?? '',
              architecture: adapter.info?.architecture ?? '',
              device: adapter.info?.device ?? '',
              description: adapter.info?.description ?? '',
              isFallback: adapter.isFallbackAdapter ?? false,
              featuresCount: adapter.features ? [...adapter.features].length : 0,
              computeOk,
            };
          } else {
            webgpu = 'no-adapter';
          }
        }
        return { webgl2, webgpu };
      });

      console.log(`\n=== ${profile.name} ===`);
      console.log(JSON.stringify(report, null, 2));
    } catch (err) {
      console.log(`\n=== ${profile.name} ===`);
      console.log(`ERROR: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (browser) await browser.close();
    }
  }
} finally {
  server.close();
}
