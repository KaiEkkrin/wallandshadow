import * as THREE from 'three';
import { RenderPipeline, WebGPURenderer } from 'three/webgpu';
import { pass } from 'three/tsl';
import { fsr1 } from 'three/addons/tsl/display/FSR1Node.js';
import type PassNode from 'three/src/nodes/display/PassNode.js';
import type FSR1Node from 'three/addons/tsl/display/FSR1Node.js';

import { MAX_LIGHTS } from './materials3d';
import type {
  AdapterDiagnostics,
  RenderScaleMode,
  RendererBackendMode,
  UpscalerMode,
} from './types';

export type RendererBackendPreference = 'auto' | RendererBackendMode;

export interface RendererFactoryOptions {
  antialias: boolean;
  forceWebGL: boolean;
  requiredLimits?: Record<string, number>;
}

export type RendererFactory = (options: RendererFactoryOptions) => WebGPURenderer;

export interface RendererCore3DOptions {
  container: HTMLElement;
  onError?: (message: string, err: unknown) => void;
  createRenderer?: RendererFactory;
}

export interface RendererCore3DInitOptions {
  backend: RendererBackendPreference;
  renderScale: RenderScaleMode;
  upscaler: UpscalerMode;
  scene: THREE.Scene;
  camera: THREE.Camera;
}

export interface RendererCore3DSize {
  renderWidth: number;
  renderHeight: number;
  displayWidth: number;
  displayHeight: number;
}

const DEFAULT_MAX_SHADOW_CASTERS = 12;

const defaultCreateRenderer: RendererFactory = (options) =>
  new WebGPURenderer({
    antialias: options.antialias,
    forceWebGL: options.forceWebGL,
    requiredLimits: options.requiredLimits,
  });

function normalizeDpr(devicePixelRatio: number): number {
  return devicePixelRatio > 0 && Number.isFinite(devicePixelRatio) ? devicePixelRatio : 1;
}

export function computeRenderScaleFactor(
  renderScale: RenderScaleMode,
  devicePixelRatio: number
): number {
  const displayDpr = Math.min(normalizeDpr(devicePixelRatio), 2);
  switch (renderScale) {
    case 'native':
      return displayDpr;
    case '100':
      return 1.0;
    case '75':
      return 0.75;
    case '50':
      return 0.5;
    default: {
      const exhaustive: never = renderScale;
      return exhaustive;
    }
  }
}

export function computeTargetDprs(
  renderScale: RenderScaleMode,
  devicePixelRatio: number
): { displayDpr: number; renderDpr: number; fsrPassScale: number } {
  const safeDpr = normalizeDpr(devicePixelRatio);
  const displayDpr = Math.min(safeDpr, 2);
  const renderDpr = computeRenderScaleFactor(renderScale, safeDpr);
  const fsrPassScale = Math.max(0.25, Math.min(1.0, renderDpr / displayDpr));
  return { displayDpr, renderDpr, fsrPassScale };
}

function getDevicePixelRatio(): number {
  return typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
}

interface WebGpuAdapterInfo {
  vendor: string;
  architecture: string;
  device: string;
  description: string;
}

interface WebGpuProbeResult {
  available: boolean;
  requiredLimits?: Record<string, number>;
  maxShadowCasters: number;
  negotiatedMinStageBindings: number;
  adapterInfo?: WebGpuAdapterInfo;
  maxTextureSize?: number;
}

function withWebGl2Probe<T>(
  fallback: T,
  fn: (gl: WebGL2RenderingContext) => T,
  errorContext: string
): T {
  if (typeof document === 'undefined') {
    return fallback;
  }
  try {
    const probeCanvas = document.createElement('canvas');
    const gl = probeCanvas.getContext('webgl2');
    if (!gl) {
      return fallback;
    }
    try {
      return fn(gl);
    } finally {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
  } catch (err) {
    console.warn(errorContext, err);
    return fallback;
  }
}

function probeWebGl2MaxShadowCasters(): number {
  return withWebGl2Probe(
    DEFAULT_MAX_SHADOW_CASTERS,
    (gl) => {
      const maxUnits = Number(gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS)) || 16;
      return Math.min(MAX_LIGHTS, Math.max(0, maxUnits - 4));
    },
    'Failed to probe WebGL2 texture unit limit:'
  );
}

function probeWebGl2Diagnostics(): { webglRenderer: string; maxTextureSize: number } {
  return withWebGl2Probe(
    { webglRenderer: '', maxTextureSize: 0 },
    (gl) => {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      const webglRenderer = String(
        dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)
      );
      const maxTextureSize = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 0;
      return { webglRenderer, maxTextureSize };
    },
    'Failed to collect WebGL2 diagnostics:'
  );
}

function safeDisposeRenderer(renderer: WebGPURenderer): void {
  try {
    renderer.dispose();
  } catch (err) {
    console.warn('Failed to dispose renderer cleanly:', err);
  }
}

function detectActiveBackend(
  renderer: WebGPURenderer,
  usedForceWebGL: boolean
): 'webgpu' | 'webgl2' {
  const backendInfo = renderer.backend as {
    isWebGPUBackend?: boolean;
    isWebGLBackend?: boolean;
  };
  if (backendInfo.isWebGPUBackend) {
    return 'webgpu';
  }
  if (backendInfo.isWebGLBackend) {
    return 'webgl2';
  }
  return usedForceWebGL ? 'webgl2' : 'webgpu';
}

function createInitialDiagnostics(requestedBackend: RendererBackendMode): AdapterDiagnostics {
  return {
    requestedBackend,
    activeBackend: 'unknown',
    gpuVendor: 'initializing',
    gpuArchitecture: '',
    gpuDevice: '',
    gpuDescription: '',
    webglRenderer: '',
    maxTextureSize: 0,
  };
}

/**
 * Shared WebGPU/WebGL2 renderer lifecycle, FSR1/bilinear render pipeline,
 * adapter limit inspection, and generation-fenced async init/dispose controller.
 */
export class RendererCore3D {
  private readonly _container: HTMLElement;
  private readonly _onError?: (message: string, err: unknown) => void;
  private readonly _createRenderer: RendererFactory;

  private _renderer: WebGPURenderer | null = null;
  private _renderPipeline: RenderPipeline | null = null;
  private _scenePass: PassNode | null = null;
  private _fsr1Node: FSR1Node | null = null;
  private _pipelineScene: THREE.Scene | null = null;

  private _activeBackend: 'webgpu' | 'webgl2' | 'unknown' = 'unknown';
  private _maxShadowCasters = DEFAULT_MAX_SHADOW_CASTERS;
  private _negotiatedMinStageBindings = 0;
  private _renderScale: RenderScaleMode = '100';
  private _upscaler: UpscalerMode = 'bilinear';
  private _diagnostics: AdapterDiagnostics = createInitialDiagnostics('webgpu');
  private _webglDiagnosticsProbed = false;

  private _rendererGen = 0;
  private _disposed = false;

  constructor(options: RendererCore3DOptions) {
    this._container = options.container;
    this._onError = options.onError;
    this._createRenderer = options.createRenderer ?? defaultCreateRenderer;
  }

  get renderer(): WebGPURenderer | null {
    return this._renderer;
  }

  get generation(): number {
    return this._rendererGen;
  }

  get activeBackend(): 'webgpu' | 'webgl2' | 'unknown' {
    return this._activeBackend;
  }

  get maxShadowCasters(): number {
    return this._maxShadowCasters;
  }

  /**
   * Shadow-casting PointLight cap for `Drawing3D`: allows up to `MAX_LIGHTS` (16) on WebGPU
   * when both sampled textures and samplers per stage negotiated >= 24; caps at 8 on WebGL2
   * and strict-16 drivers to avoid texture-unit overflow.
   */
  get maxShadowCastingLights(): number {
    if (this._activeBackend === 'webgpu' && this._negotiatedMinStageBindings >= 24) {
      return Math.min(MAX_LIGHTS, this._maxShadowCasters);
    }
    return Math.min(8, this._maxShadowCasters);
  }

  get diagnostics(): AdapterDiagnostics {
    return this._diagnostics;
  }

  /**
   * Returns cached adapter diagnostics, lazily probing `WEBGL_debug_renderer_info`
   * only when `includeWebGlProbe === true` and `webglRenderer === ''`.
   */
  getDiagnostics(includeWebGlProbe?: boolean): AdapterDiagnostics {
    if (
      includeWebGlProbe === true &&
      !this._webglDiagnosticsProbed &&
      this._diagnostics.webglRenderer === '' &&
      !this._disposed
    ) {
      this._webglDiagnosticsProbed = true;
      const glProbe = probeWebGl2Diagnostics();
      if (
        glProbe.webglRenderer !== '' ||
        (this._diagnostics.maxTextureSize === 0 && glProbe.maxTextureSize > 0)
      ) {
        this._diagnostics = {
          ...this._diagnostics,
          webglRenderer: glProbe.webglRenderer,
          maxTextureSize:
            this._diagnostics.maxTextureSize === 0
              ? glProbe.maxTextureSize
              : this._diagnostics.maxTextureSize,
        };
      }
    }
    return this._diagnostics;
  }

  get renderScale(): RenderScaleMode {
    return this._renderScale;
  }

  get upscaler(): UpscalerMode {
    return this._upscaler;
  }

  async init(options: RendererCore3DInitOptions): Promise<AdapterDiagnostics> {
    if (this._disposed) {
      return this._diagnostics;
    }

    const myGen = ++this._rendererGen;
    this._renderScale = options.renderScale;
    this._upscaler = options.upscaler;
    this._disposeRendererOnly();

    const requestedMode: RendererBackendMode =
      options.backend === 'auto' ? 'webgpu' : options.backend;
    let forceWebGL = options.backend === 'webgl2';
    let requiredLimits: Record<string, number> | undefined;
    let maxShadowCasters = DEFAULT_MAX_SHADOW_CASTERS;
    let negotiatedMinStageBindings = 0;
    let probe: WebGpuProbeResult | undefined;

    if (!forceWebGL) {
      probe = await this._probeWebGpuLimits(myGen);
      if (this._disposed || myGen !== this._rendererGen) {
        return this._diagnostics;
      }
      if (probe.available) {
        requiredLimits = probe.requiredLimits;
        maxShadowCasters = probe.maxShadowCasters;
        negotiatedMinStageBindings = probe.negotiatedMinStageBindings;
      } else if (options.backend === 'auto') {
        forceWebGL = true;
        maxShadowCasters = probeWebGl2MaxShadowCasters();
      }
    } else {
      maxShadowCasters = probeWebGl2MaxShadowCasters();
    }

    let renderer = this._constructConfiguredRenderer(forceWebGL, requiredLimits);
    let usedForceWebGL = forceWebGL;

    try {
      await renderer.init();
    } catch (err) {
      if (this._disposed || myGen !== this._rendererGen) {
        safeDisposeRenderer(renderer);
        return this._diagnostics;
      }
      safeDisposeRenderer(renderer);
      if (!forceWebGL && options.backend === 'auto') {
        console.warn('WebGPU renderer init failed; falling back to WebGL2:', err);
        usedForceWebGL = true;
        maxShadowCasters = probeWebGl2MaxShadowCasters();
        negotiatedMinStageBindings = 0;
        renderer = this._constructConfiguredRenderer(true, undefined);
        try {
          await renderer.init();
        } catch (fallbackErr) {
          if (this._disposed || myGen !== this._rendererGen) {
            safeDisposeRenderer(renderer);
            return this._diagnostics;
          }
          safeDisposeRenderer(renderer);
          throw fallbackErr;
        }
      } else {
        throw err;
      }
    }

    if (this._disposed || myGen !== this._rendererGen) {
      safeDisposeRenderer(renderer);
      return this._diagnostics;
    }

    if (renderer.domElement) {
      renderer.domElement.style.display = 'block';
      renderer.domElement.style.width = '100%';
      renderer.domElement.style.height = '100%';
      this._container.innerHTML = '';
      this._container.appendChild(renderer.domElement);
    }

    this._renderer = renderer;
    this._maxShadowCasters = maxShadowCasters;
    this._negotiatedMinStageBindings = negotiatedMinStageBindings;
    this._activeBackend = detectActiveBackend(renderer, usedForceWebGL);
    this._syncRenderResolutionAndPipeline(options.scene, options.camera);

    const diagnostics = this._buildDiagnostics(requestedMode, this._activeBackend, probe);
    this._diagnostics = diagnostics;
    return diagnostics;
  }

  /**
   * Pre-warms shader/pipeline compilation for the given scene and camera when supported by the
   * active renderer. Safe no-op before init, after disposal, or when generation changes.
   */
  async compileAsync(scene: THREE.Scene, camera: THREE.Camera): Promise<void> {
    const renderer = this._renderer;
    if (!renderer || this._disposed || typeof renderer.compileAsync !== 'function') {
      return;
    }
    const myGen = this._rendererGen;
    try {
      await renderer.compileAsync(scene, camera);
    } catch (err) {
      if (this._disposed || myGen !== this._rendererGen) {
        return;
      }
      throw err;
    }
  }

  render(scene: THREE.Scene, camera: THREE.Camera): void {
    if (!this._renderer || this._disposed) {
      return;
    }
    this._renderer.info.reset();
    if (this._upscaler === 'fsr1') {
      if (!this._renderPipeline || !this._scenePass || this._pipelineScene !== scene) {
        this._syncRenderResolutionAndPipeline(scene, camera);
      }
      if (this._renderPipeline && this._scenePass) {
        this._scenePass.camera = camera;
        this._renderPipeline.render();
        return;
      }
    }
    this._renderer.render(scene, camera);
  }

  resize(scene: THREE.Scene, camera: THREE.Camera): RendererCore3DSize {
    if (!this._renderer || this._disposed) {
      return this.computeCurrentSize();
    }
    return this._syncRenderResolutionAndPipeline(scene, camera);
  }

  setDisplayOptions(
    renderScale: RenderScaleMode,
    upscaler: UpscalerMode,
    scene: THREE.Scene,
    camera: THREE.Camera
  ): void {
    this._renderScale = renderScale;
    this._upscaler = upscaler;
    if (!this._renderer || this._disposed) {
      return;
    }
    this._syncRenderResolutionAndPipeline(scene, camera);
  }

  computeCurrentSize(): RendererCore3DSize {
    const { width, height } = this._getContainerCssSize();
    const { displayDpr, renderDpr } = computeTargetDprs(this._renderScale, getDevicePixelRatio());
    return {
      renderWidth: Math.round(width * renderDpr),
      renderHeight: Math.round(height * renderDpr),
      displayWidth: Math.round(width * displayDpr),
      displayHeight: Math.round(height * displayDpr),
    };
  }

  disposePipeline(): void {
    if (this._fsr1Node) {
      this._fsr1Node.dispose();
      this._fsr1Node = null;
    }
    if (this._scenePass) {
      this._scenePass.dispose();
      this._scenePass = null;
    }
    if (this._renderPipeline) {
      this._renderPipeline.dispose();
      this._renderPipeline = null;
    }
    this._pipelineScene = null;
  }

  dispose(): void {
    this._rendererGen++;
    this._disposed = true;
    this._disposeRendererOnly();
    this._container.innerHTML = '';
  }

  private _constructConfiguredRenderer(
    forceWebGL: boolean,
    requiredLimits: Record<string, number> | undefined
  ): WebGPURenderer {
    const renderer = this._createRenderer({
      antialias: true,
      forceWebGL,
      requiredLimits,
    });
    renderer.shadowMap.enabled = true;
    renderer.info.autoReset = false;

    const { displayDpr, renderDpr } = computeTargetDprs(this._renderScale, getDevicePixelRatio());
    renderer.setPixelRatio(this._upscaler === 'fsr1' ? displayDpr : renderDpr);
    const { width, height } = this._getContainerCssSize();
    renderer.setSize(width, height);
    return renderer;
  }

  private _getContainerCssSize(): { width: number; height: number } {
    const rect = this._container.getBoundingClientRect();
    const fallbackW = typeof window !== 'undefined' ? window.innerWidth : 1;
    const fallbackH = typeof window !== 'undefined' ? window.innerHeight : 1;
    return {
      width: Math.max(1, Math.floor(rect.width || fallbackW)),
      height: Math.max(1, Math.floor(rect.height || fallbackH)),
    };
  }

  private _syncRenderResolutionAndPipeline(
    scene: THREE.Scene,
    camera: THREE.Camera
  ): RendererCore3DSize {
    const { width, height } = this._getContainerCssSize();
    const { displayDpr, renderDpr, fsrPassScale } = computeTargetDprs(
      this._renderScale,
      getDevicePixelRatio()
    );
    const size: RendererCore3DSize = {
      renderWidth: Math.round(width * renderDpr),
      renderHeight: Math.round(height * renderDpr),
      displayWidth: Math.round(width * displayDpr),
      displayHeight: Math.round(height * displayDpr),
    };

    const renderer = this._renderer;
    if (!renderer || this._disposed) {
      return size;
    }

    if (this._upscaler === 'fsr1') {
      renderer.setPixelRatio(displayDpr);
      renderer.setSize(width, height);

      if (!this._renderPipeline || !this._scenePass || this._pipelineScene !== scene) {
        this.disposePipeline();
        const scenePass = pass(scene, camera);
        scenePass.setResolutionScale(fsrPassScale);
        // denoise=true keeps 4x4 Bayer foreground stippling from over-sharpening
        const upscaled = fsr1(scenePass.getTextureNode(), 0.25, true);
        const pipeline = new RenderPipeline(renderer, upscaled);
        this._scenePass = scenePass;
        this._fsr1Node = upscaled;
        this._renderPipeline = pipeline;
        this._pipelineScene = scene;
      } else {
        this._scenePass.camera = camera;
        this._scenePass.setResolutionScale(fsrPassScale);
      }
    } else {
      this.disposePipeline();
      renderer.setPixelRatio(renderDpr);
      renderer.setSize(width, height);
    }

    return size;
  }

  private async _probeWebGpuLimits(myGen: number): Promise<WebGpuProbeResult> {
    if (typeof navigator === 'undefined' || !('gpu' in navigator) || !navigator.gpu) {
      return {
        available: false,
        maxShadowCasters: DEFAULT_MAX_SHADOW_CASTERS,
        negotiatedMinStageBindings: 0,
      };
    }
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter || this._disposed || myGen !== this._rendererGen) {
        return {
          available: false,
          maxShadowCasters: DEFAULT_MAX_SHADOW_CASTERS,
          negotiatedMinStageBindings: 0,
        };
      }
      const maxTex = Math.min(32, adapter.limits.maxSampledTexturesPerShaderStage);
      const maxSamp = Math.min(32, adapter.limits.maxSamplersPerShaderStage);
      const negotiatedMinStageBindings = Math.min(maxTex, maxSamp);
      // Reserve 4 bindings for occupancy texture + internal renderer textures
      const maxShadowCasters = Math.min(MAX_LIGHTS, Math.max(0, negotiatedMinStageBindings - 4));
      const info = adapter.info;
      const adapterInfo: WebGpuAdapterInfo = {
        vendor: info?.vendor || 'unknown',
        architecture: info?.architecture || '',
        device: info?.device || '',
        description: info?.description || '',
      };
      const maxTextureSize = Number(adapter.limits.maxTextureDimension2D) || 0;
      return {
        available: true,
        requiredLimits: {
          maxSampledTexturesPerShaderStage: maxTex,
          maxSamplersPerShaderStage: maxSamp,
        },
        maxShadowCasters,
        negotiatedMinStageBindings,
        adapterInfo,
        maxTextureSize,
      };
    } catch (err) {
      if (!this._disposed && myGen === this._rendererGen) {
        console.warn('Failed to request WebGPU adapter limits:', err);
        this._onError?.('Failed to request WebGPU adapter limits', err);
      }
      return {
        available: false,
        maxShadowCasters: DEFAULT_MAX_SHADOW_CASTERS,
        negotiatedMinStageBindings: 0,
      };
    }
  }

  private _buildDiagnostics(
    requested: RendererBackendMode,
    active: 'webgpu' | 'webgl2' | 'unknown',
    probe: WebGpuProbeResult | undefined
  ): AdapterDiagnostics {
    const gpuVendor = probe?.adapterInfo?.vendor ?? 'unknown';
    const gpuArchitecture = probe?.adapterInfo?.architecture ?? '';
    const gpuDevice = probe?.adapterInfo?.device ?? '';
    const gpuDescription = probe?.adapterInfo?.description ?? '';
    let webglRenderer = '';
    let maxTextureSize = probe?.maxTextureSize ?? 0;

    if (active === 'webgl2') {
      this._webglDiagnosticsProbed = true;
      const glProbe = probeWebGl2Diagnostics();
      webglRenderer = glProbe.webglRenderer;
      if (maxTextureSize === 0) {
        maxTextureSize = glProbe.maxTextureSize;
      }
    }

    return {
      requestedBackend: requested,
      activeBackend: active,
      gpuVendor,
      gpuArchitecture,
      gpuDevice,
      gpuDescription,
      webglRenderer,
      maxTextureSize,
    };
  }

  private _disposeRendererOnly(): void {
    this.disposePipeline();
    if (this._renderer) {
      safeDisposeRenderer(this._renderer);
      this._renderer = null;
    }
    this._activeBackend = 'unknown';
    this._maxShadowCasters = DEFAULT_MAX_SHADOW_CASTERS;
    this._negotiatedMinStageBindings = 0;
    this._webglDiagnosticsProbed = false;
  }
}
