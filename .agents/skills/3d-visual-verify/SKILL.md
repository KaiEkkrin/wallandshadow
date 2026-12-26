---
name: 3d-visual-verify
description: >-
  Use this skill when verifying 3D map rendering, WebGPU/WebGL2 GPU passthrough,
  TSL shaders, lighting, foreground stipple fading, or /dev/3d-sandbox output in
  Chromium via Playwright screenshots.
---

# 3D Visual & GPU Verification Runbook

## 1. Check GPU / WebGPU Availability

Run the probe script from the repository root:

```bash
node .agents/skills/3d-visual-verify/scripts/probe-gpu.mjs
```

Interpret the output:
- **Hardware GPU active:** `webgpu.vendor` reports `amd`, `nvidia`, or `intel` (not `google` / `swiftshader`), and `webgl2.renderer` names the real GPU (e.g., `RADV`, `NVIDIA`, `Mesa Intel`). Frame timings are meaningful for performance checks.
- **Software fallback (`swiftshader`):** `chromium-webgpu-auto` still provides a working WebGPU adapter via SwiftShader Vulkan so visual correctness, shader compilation, and layout checks can run, **but do not use SwiftShader timings to judge RX 570 / Vega APU frame performance**.
- **Important:** `navigator.gpu` is only defined in **secure contexts** (`http://localhost:...` or `https://...`), never on `about:blank` or `file://`.

## 2. Capture & Inspect Screenshots of `/dev/3d-sandbox` (or a 3D Map)

1. Start the Vite dev server if not already running (`cd was-web && npm run dev:vite`, runs on `http://localhost:5000`).
2. Launch Playwright Chromium with `channel: 'chromium'` and the verified Vulkan/WebGPU flags:
   - Hardware GPU container (`.devcontainer/amd/devcontainer.json`):
     `['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-gl=angle', '--use-angle=vulkan', '--ignore-gpu-blocklist']`
   - Software fallback / CI (SwiftShader WebGPU + WebGL2):
     `['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-gl=angle', '--use-angle=swiftshader', '--use-vulkan=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']`
3. Navigate to the target preset URL (e.g., `http://localhost:5000/dev/3d-sandbox?...`), wait for the canvas render-ready signal (never fixed `waitForTimeout`), fail on any `console.error` or `pageerror`, and save PNG screenshots into the conversation scratch directory (not inside the git working tree).
4. Inspect the saved PNGs directly with `read_file` to verify:
   - No blank canvas, inverted normals, z-fighting, or corner-junction gaps.
   - Stylized lighting distinguishes floors and differently oriented wall faces.
   - Foreground stippling cleanly reveals the target cell without alpha-sorting artifacts.
   - Token circular sprite cutouts align cleanly with their anchor spheres.

## 3. Interactive Inspection via Playwright MCP

If interactive browser exploration is needed, enable the workspace Playwright plugin (`agy plugin enable playwright`) and reload/restart the session so the `pw` MCP tools are available.
