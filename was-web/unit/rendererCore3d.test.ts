import { afterEach, describe, expect, test, vi } from 'vitest';
import * as THREE from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import {
  RendererCore3D,
  computeRenderScaleFactor,
  type RendererFactory,
  type RendererFactoryOptions,
} from '../src/models/three3d/rendererCore3d';

interface FakeRendererHandle {
  renderer: WebGPURenderer;
  initMock: ReturnType<typeof vi.fn<() => Promise<void>>>;
  disposeMock: ReturnType<typeof vi.fn<() => void>>;
  setPixelRatioMock: ReturnType<typeof vi.fn<(ratio: number) => void>>;
  setSizeMock: ReturnType<typeof vi.fn<(width: number, height: number) => void>>;
  renderMock: ReturnType<typeof vi.fn<(scene: THREE.Scene, camera: THREE.Camera) => void>>;
  compileAsyncMock?: ReturnType<
    typeof vi.fn<(scene: THREE.Scene, camera: THREE.Camera) => Promise<void>>
  >;
}

function createFakeRenderer(options: {
  initImpl?: () => Promise<void>;
  compileAsyncImpl?: (scene: THREE.Scene, camera: THREE.Camera) => Promise<void>;
  isWebGPUBackend?: boolean;
  isWebGLBackend?: boolean;
}): FakeRendererHandle {
  const initMock = vi.fn<() => Promise<void>>(options.initImpl ?? (async () => {}));
  const disposeMock = vi.fn<() => void>(() => {});
  const setPixelRatioMock = vi.fn<(ratio: number) => void>(() => {});
  const setSizeMock = vi.fn<(width: number, height: number) => void>(() => {});
  const renderMock = vi.fn<(scene: THREE.Scene, camera: THREE.Camera) => void>(() => {});
  const compileAsyncMock = options.compileAsyncImpl
    ? vi.fn<(scene: THREE.Scene, camera: THREE.Camera) => Promise<void>>(options.compileAsyncImpl)
    : undefined;

  const rendererObj: Record<string, unknown> = {
    shadowMap: { enabled: false },
    info: { autoReset: true, reset: vi.fn(), render: { drawCalls: 0, triangles: 0 } },
    backend: {
      isWebGPUBackend: options.isWebGPUBackend ?? false,
      isWebGLBackend: options.isWebGLBackend ?? false,
    },
    domElement: {
      style: { display: '', width: '', height: '' },
      dataset: {} as Record<string, string>,
    },
    init: initMock,
    dispose: disposeMock,
    setPixelRatio: setPixelRatioMock,
    setSize: setSizeMock,
    render: renderMock,
  };
  if (compileAsyncMock) {
    rendererObj.compileAsync = compileAsyncMock;
  }

  return {
    renderer: rendererObj as unknown as WebGPURenderer,
    initMock,
    disposeMock,
    setPixelRatioMock,
    setSizeMock,
    renderMock,
    compileAsyncMock,
  };
}

function createMockContainer(width = 800, height = 600): HTMLElement {
  return {
    innerHTML: '',
    getBoundingClientRect: () => ({
      width,
      height,
      top: 0,
      left: 0,
      right: width,
      bottom: height,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }),
    appendChild: vi.fn(),
  } as unknown as HTMLElement;
}

function createDeferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('computeRenderScaleFactor', () => {
  test('returns exact pixel ratios for native, 100, 75, and 50', () => {
    expect(computeRenderScaleFactor('native', 1)).toBe(1);
    expect(computeRenderScaleFactor('native', 1.5)).toBe(1.5);
    expect(computeRenderScaleFactor('native', 2)).toBe(2);
    expect(computeRenderScaleFactor('native', 3)).toBe(2);
    expect(computeRenderScaleFactor('100', 2)).toBe(1);
    expect(computeRenderScaleFactor('100', 1)).toBe(1);
    expect(computeRenderScaleFactor('75', 2)).toBe(0.75);
    expect(computeRenderScaleFactor('50', 2)).toBe(0.5);
  });

  test('falls back to dpr=1 when native receives non-positive or non-finite dpr', () => {
    expect(computeRenderScaleFactor('native', 0)).toBe(1);
    expect(computeRenderScaleFactor('native', -2)).toBe(1);
    expect(computeRenderScaleFactor('native', Number.NaN)).toBe(1);
    expect(computeRenderScaleFactor('native', Number.POSITIVE_INFINITY)).toBe(1);
  });
});

describe('RendererCore3D async init/dispose fencing', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  test('dispose() while init() is pending resolves cleanly, leaves renderer null, and disposes the late renderer', async () => {
    const deferred = createDeferred<void>();
    const fake = createFakeRenderer({
      initImpl: () => deferred.promise,
      isWebGLBackend: true,
    });
    const factory = vi.fn<RendererFactory>(() => fake.renderer);
    const core = new RendererCore3D({
      container: createMockContainer(),
      createRenderer: factory,
    });
    const initialGen = core.generation;

    const initPromise = core.init({
      backend: 'webgl2',
      renderScale: '100',
      upscaler: 'bilinear',
      scene: new THREE.Scene(),
      camera: new THREE.PerspectiveCamera(),
    });

    // Wait until factory has been invoked and init() is suspended on deferred.promise
    await vi.waitFor(() => {
      expect(factory).toHaveBeenCalledTimes(1);
    });

    const genDuringInit = core.generation;
    expect(genDuringInit).toBeGreaterThan(initialGen);

    core.dispose();
    expect(core.generation).toBeGreaterThan(genDuringInit);
    expect(core.renderer).toBeNull();
    expect(fake.disposeMock).not.toHaveBeenCalled();

    // Late resolution must immediately dispose the orphaned renderer and never throw
    deferred.resolve();
    const diag = await initPromise;
    expect(diag.activeBackend).toBe('unknown');
    expect(core.renderer).toBeNull();
    expect(fake.disposeMock).toHaveBeenCalledTimes(1);

    // Calling dispose() again is idempotent and increments generation without extra renderer disposal
    const genAfterFirstDispose = core.generation;
    expect(() => core.dispose()).not.toThrow();
    expect(core.generation).toBeGreaterThan(genAfterFirstDispose);
    expect(fake.disposeMock).toHaveBeenCalledTimes(1);
  });

  test('dispose() while init() is pending swallows late AbortError rejection and disposes the renderer', async () => {
    const deferred = createDeferred<void>();
    const fake = createFakeRenderer({
      initImpl: () => deferred.promise,
      isWebGLBackend: true,
    });
    const factory = vi.fn<RendererFactory>(() => fake.renderer);
    const core = new RendererCore3D({
      container: createMockContainer(),
      createRenderer: factory,
    });

    const initPromise = core.init({
      backend: 'webgl2',
      renderScale: '100',
      upscaler: 'bilinear',
      scene: new THREE.Scene(),
      camera: new THREE.PerspectiveCamera(),
    });

    await vi.waitFor(() => {
      expect(factory).toHaveBeenCalledTimes(1);
    });

    core.dispose();
    deferred.reject(new DOMException('Renderer init aborted', 'AbortError'));

    await expect(initPromise).resolves.toMatchObject({ activeBackend: 'unknown' });
    expect(core.renderer).toBeNull();
    expect(fake.disposeMock).toHaveBeenCalledTimes(1);
  });

  test('superseding init() immediately disposes the earlier late-resolving renderer', async () => {
    const firstDeferred = createDeferred<void>();
    const secondDeferred = createDeferred<void>();
    const firstFake = createFakeRenderer({
      initImpl: () => firstDeferred.promise,
      isWebGLBackend: true,
    });
    const secondFake = createFakeRenderer({
      initImpl: () => secondDeferred.promise,
      isWebGLBackend: true,
    });
    const queue = [firstFake.renderer, secondFake.renderer];
    const factory = vi.fn<RendererFactory>(() => queue.shift()!);
    const core = new RendererCore3D({
      container: createMockContainer(),
      createRenderer: factory,
    });

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera();

    const p1 = core.init({
      backend: 'webgl2',
      renderScale: '100',
      upscaler: 'bilinear',
      scene,
      camera,
    });
    await vi.waitFor(() => {
      expect(factory).toHaveBeenCalledTimes(1);
    });

    const p2 = core.init({
      backend: 'webgl2',
      renderScale: '100',
      upscaler: 'bilinear',
      scene,
      camera,
    });
    await vi.waitFor(() => {
      expect(factory).toHaveBeenCalledTimes(2);
    });

    secondDeferred.resolve();
    await p2;
    expect(core.renderer).toBe(secondFake.renderer);

    firstDeferred.resolve();
    await p1;
    expect(firstFake.disposeMock).toHaveBeenCalledTimes(1);
    expect(secondFake.disposeMock).not.toHaveBeenCalled();
    expect(core.renderer).toBe(secondFake.renderer);

    core.dispose();
    expect(secondFake.disposeMock).toHaveBeenCalledTimes(1);
    expect(core.renderer).toBeNull();
  });

  test('init() after dispose() is a no-op and never constructs a renderer', async () => {
    const factory = vi.fn<RendererFactory>();
    const core = new RendererCore3D({
      container: createMockContainer(),
      createRenderer: factory,
    });

    core.dispose();
    await core.init({
      backend: 'webgl2',
      renderScale: '100',
      upscaler: 'bilinear',
      scene: new THREE.Scene(),
      camera: new THREE.PerspectiveCamera(),
    });

    expect(factory).not.toHaveBeenCalled();
    expect(core.renderer).toBeNull();
  });

  test('auto backend falls back to webgl2 when WebGPU init fails and resize returns scaled dimensions', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('window', { devicePixelRatio: 2, innerWidth: 1000, innerHeight: 500 });
    vi.stubGlobal('navigator', {
      gpu: {
        requestAdapter: async () => ({
          limits: {
            maxSampledTexturesPerShaderStage: 32,
            maxSamplersPerShaderStage: 32,
            maxTextureDimension2D: 8192,
          },
          info: {
            vendor: 'test-vendor',
            architecture: 'test-arch',
            device: 'test-device',
            description: 'test-desc',
          },
        }),
      },
    });

    const receivedOptions: RendererFactoryOptions[] = [];
    const webgpuFail = createFakeRenderer({
      initImpl: async () => {
        throw new Error('WebGPU device creation failed');
      },
      isWebGPUBackend: true,
    });
    const webglOk = createFakeRenderer({
      isWebGLBackend: true,
    });
    const factory = vi.fn<RendererFactory>((opts) => {
      receivedOptions.push(opts);
      return opts.forceWebGL ? webglOk.renderer : webgpuFail.renderer;
    });

    const core = new RendererCore3D({
      container: createMockContainer(1000, 500),
      createRenderer: factory,
    });

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera();
    const diag = await core.init({
      backend: 'auto',
      renderScale: '75',
      upscaler: 'bilinear',
      scene,
      camera,
    });

    expect(receivedOptions[0]).toMatchObject({
      forceWebGL: false,
      requiredLimits: {
        maxSampledTexturesPerShaderStage: 32,
        maxSamplersPerShaderStage: 32,
      },
    });
    expect(receivedOptions[1]).toMatchObject({ forceWebGL: true });
    expect(webgpuFail.disposeMock).toHaveBeenCalledTimes(1);
    expect(webglOk.renderer.shadowMap.enabled).toBe(true);
    expect(webglOk.renderer.info.autoReset).toBe(false);
    expect(diag.activeBackend).toBe('webgl2');
    expect(warnSpy).toHaveBeenCalled();

    const size = core.resize(scene, camera);
    expect(size).toEqual({
      renderWidth: 750,
      renderHeight: 375,
      displayWidth: 2000,
      displayHeight: 1000,
    });

    core.dispose();
  });

  test('failed re-init resets activeBackend to unknown and maxShadowCasters to default', async () => {
    vi.stubGlobal('navigator', {
      gpu: {
        requestAdapter: async () => ({
          limits: {
            maxSampledTexturesPerShaderStage: 12,
            maxSamplersPerShaderStage: 12,
            maxTextureDimension2D: 4096,
          },
          info: {
            vendor: 'test-vendor',
            architecture: '',
            device: '',
            description: '',
          },
        }),
      },
    });

    const firstFake = createFakeRenderer({ isWebGPUBackend: true });
    const failingFake = createFakeRenderer({
      initImpl: async () => {
        throw new Error('Re-init failed');
      },
      isWebGLBackend: true,
    });
    const queue = [firstFake.renderer, failingFake.renderer];
    const factory = vi.fn<RendererFactory>(() => queue.shift()!);
    const core = new RendererCore3D({
      container: createMockContainer(),
      createRenderer: factory,
    });

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera();

    const firstDiag = await core.init({
      backend: 'webgpu',
      renderScale: '100',
      upscaler: 'bilinear',
      scene,
      camera,
    });
    expect(firstDiag.activeBackend).toBe('webgpu');
    expect(core.activeBackend).toBe('webgpu');
    expect(core.maxShadowCasters).toBe(8);

    await expect(
      core.init({
        backend: 'webgl2',
        renderScale: '100',
        upscaler: 'bilinear',
        scene,
        camera,
      })
    ).rejects.toThrow('Re-init failed');

    expect(firstFake.disposeMock).toHaveBeenCalledTimes(1);
    expect(failingFake.disposeMock).toHaveBeenCalledTimes(1);
    expect(core.renderer).toBeNull();
    expect(core.activeBackend).toBe('unknown');
    expect(core.maxShadowCasters).toBe(12);
  });

  test('logs warning when requestAdapter rejects on single probe without onError callback', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const requestAdapterMock = vi.fn(async () => {
      throw new Error('Adapter error');
    });
    vi.stubGlobal('navigator', {
      gpu: {
        requestAdapter: requestAdapterMock,
      },
    });

    const fake = createFakeRenderer({ isWebGPUBackend: true });
    const core = new RendererCore3D({
      container: createMockContainer(),
      createRenderer: () => fake.renderer,
    });

    const diag = await core.init({
      backend: 'webgpu',
      renderScale: '100',
      upscaler: 'bilinear',
      scene: new THREE.Scene(),
      camera: new THREE.PerspectiveCamera(),
    });

    expect(requestAdapterMock).toHaveBeenCalledTimes(1);
    expect(diag.activeBackend).toBe('webgpu');
    expect(warnSpy).toHaveBeenCalledWith(
      'Failed to request WebGPU adapter limits:',
      expect.any(Error)
    );
    core.dispose();
  });

  test('successful WebGPU init calls requestAdapter once, populates adapter diagnostics, and skips WebGL2 probe canvas', async () => {
    const requestAdapterMock = vi.fn(async () => ({
      limits: {
        maxSampledTexturesPerShaderStage: 32,
        maxSamplersPerShaderStage: 32,
        maxTextureDimension2D: 16384,
      },
      info: {
        vendor: 'nvidia',
        architecture: 'ada',
        device: 'rtx-4090',
        description: 'NVIDIA RTX 4090',
      },
    }));
    vi.stubGlobal('navigator', {
      gpu: { requestAdapter: requestAdapterMock },
    });
    const createElementSpy = vi.fn(() => {
      throw new Error('Unexpected canvas probe during WebGPU init');
    });
    vi.stubGlobal('document', { createElement: createElementSpy });

    const fake = createFakeRenderer({ isWebGPUBackend: true });
    const core = new RendererCore3D({
      container: createMockContainer(),
      createRenderer: () => fake.renderer,
    });

    const diag = await core.init({
      backend: 'webgpu',
      renderScale: '100',
      upscaler: 'bilinear',
      scene: new THREE.Scene(),
      camera: new THREE.PerspectiveCamera(),
    });

    expect(requestAdapterMock).toHaveBeenCalledTimes(1);
    expect(createElementSpy).not.toHaveBeenCalled();
    expect(diag).toEqual({
      requestedBackend: 'webgpu',
      activeBackend: 'webgpu',
      gpuVendor: 'nvidia',
      gpuArchitecture: 'ada',
      gpuDevice: 'rtx-4090',
      gpuDescription: 'NVIDIA RTX 4090',
      webglRenderer: '',
      maxTextureSize: 16384,
    });
    expect(core.getDiagnostics()).toEqual(diag);
    expect(core.getDiagnostics(false)).toEqual(diag);
    expect(createElementSpy).not.toHaveBeenCalled();

    core.dispose();
  });

  test('getDiagnostics(true) lazily probes WebGL2 renderer info once and caches it, while webgl2 init probes immediately without requestAdapter', async () => {
    const requestAdapterMock = vi.fn(async () => ({
      limits: {
        maxSampledTexturesPerShaderStage: 32,
        maxSamplersPerShaderStage: 32,
        maxTextureDimension2D: 8192,
      },
      info: {
        vendor: 'amd',
        architecture: 'rdna3',
        device: 'rx7900',
        description: 'AMD Radeon',
      },
    }));
    vi.stubGlobal('navigator', {
      gpu: { requestAdapter: requestAdapterMock },
    });

    const loseContextMock = vi.fn();
    const glMock = {
      RENDERER: 0x1f01,
      MAX_TEXTURE_SIZE: 0x0d33,
      MAX_TEXTURE_IMAGE_UNITS: 0x8872,
      getExtension: vi.fn((name: string) => {
        if (name === 'WEBGL_debug_renderer_info') {
          return { UNMASKED_RENDERER_WEBGL: 0x9246 };
        }
        if (name === 'WEBGL_lose_context') {
          return { loseContext: loseContextMock };
        }
        return null;
      }),
      getParameter: vi.fn((param: number) => {
        if (param === 0x9246) return 'ANGLE (Fake WebGL2 GPU)';
        if (param === 0x0d33) return 4096;
        if (param === 0x8872) return 16;
        return 'Fallback Renderer';
      }),
    };
    const createElementSpy = vi.fn(() => ({
      getContext: vi.fn(() => glMock),
    }));
    vi.stubGlobal('document', { createElement: createElementSpy });

    const gpuFake = createFakeRenderer({ isWebGPUBackend: true });
    const core = new RendererCore3D({
      container: createMockContainer(),
      createRenderer: () => gpuFake.renderer,
    });

    await core.init({
      backend: 'webgpu',
      renderScale: '100',
      upscaler: 'bilinear',
      scene: new THREE.Scene(),
      camera: new THREE.PerspectiveCamera(),
    });
    expect(createElementSpy).not.toHaveBeenCalled();

    const firstProbe = core.getDiagnostics(true);
    expect(createElementSpy).toHaveBeenCalledTimes(1);
    expect(createElementSpy).toHaveBeenCalledWith('canvas');
    expect(firstProbe.webglRenderer).toBe('ANGLE (Fake WebGL2 GPU)');
    expect(firstProbe.maxTextureSize).toBe(8192);
    expect(loseContextMock).toHaveBeenCalledTimes(1);

    const secondProbe = core.getDiagnostics(true);
    expect(createElementSpy).toHaveBeenCalledTimes(1);
    expect(secondProbe.webglRenderer).toBe('ANGLE (Fake WebGL2 GPU)');

    core.dispose();

    // Explicit webgl2 backend should not call requestAdapter and should populate webglRenderer during init
    requestAdapterMock.mockClear();
    createElementSpy.mockClear();
    const glFake = createFakeRenderer({ isWebGLBackend: true });
    const glCore = new RendererCore3D({
      container: createMockContainer(),
      createRenderer: () => glFake.renderer,
    });

    const glDiag = await glCore.init({
      backend: 'webgl2',
      renderScale: '100',
      upscaler: 'bilinear',
      scene: new THREE.Scene(),
      camera: new THREE.PerspectiveCamera(),
    });

    expect(requestAdapterMock).not.toHaveBeenCalled();
    expect(glDiag.activeBackend).toBe('webgl2');
    expect(glDiag.webglRenderer).toBe('ANGLE (Fake WebGL2 GPU)');
    expect(glDiag.maxTextureSize).toBe(4096);
    glCore.dispose();
  });

  test('getDiagnostics(true) probes WebGL2 at most once per init cycle even when renderer string is empty or context is unavailable', async () => {
    vi.stubGlobal('navigator', {
      gpu: {
        requestAdapter: async () => ({
          limits: {
            maxSampledTexturesPerShaderStage: 32,
            maxSamplersPerShaderStage: 32,
            maxTextureDimension2D: 8192,
          },
          info: {
            vendor: 'amd',
            architecture: 'rdna3',
            device: 'rx7900',
            description: 'AMD Radeon',
          },
        }),
      },
    });

    const loseContextMock = vi.fn();
    const emptyGlMock = {
      RENDERER: 0x1f01,
      MAX_TEXTURE_SIZE: 0x0d33,
      MAX_TEXTURE_IMAGE_UNITS: 0x8872,
      getExtension: vi.fn((name: string) => {
        if (name === 'WEBGL_debug_renderer_info') {
          return { UNMASKED_RENDERER_WEBGL: 0x9246 };
        }
        if (name === 'WEBGL_lose_context') {
          return { loseContext: loseContextMock };
        }
        return null;
      }),
      getParameter: vi.fn((param: number) => {
        if (param === 0x9246) return '';
        if (param === 0x0d33) return 0;
        if (param === 0x8872) return 16;
        return '';
      }),
    };
    let nextContext: typeof emptyGlMock | null = emptyGlMock;
    const createElementSpy = vi.fn(() => ({
      getContext: vi.fn(() => nextContext),
    }));
    vi.stubGlobal('document', { createElement: createElementSpy });

    const gpuFake = createFakeRenderer({ isWebGPUBackend: true });
    const core = new RendererCore3D({
      container: createMockContainer(),
      createRenderer: () => gpuFake.renderer,
    });

    await core.init({
      backend: 'webgpu',
      renderScale: '100',
      upscaler: 'bilinear',
      scene: new THREE.Scene(),
      camera: new THREE.PerspectiveCamera(),
    });

    expect(core.getDiagnostics(true).webglRenderer).toBe('');
    expect(core.getDiagnostics(true).webglRenderer).toBe('');
    expect(createElementSpy).toHaveBeenCalledTimes(1);
    expect(loseContextMock).toHaveBeenCalledTimes(1);

    // Re-init resets the guard; unavailable WebGL2 context (null) still probes only once.
    nextContext = null;
    const reinitFake = createFakeRenderer({ isWebGPUBackend: true });
    const reinitCore = new RendererCore3D({
      container: createMockContainer(),
      createRenderer: () => reinitFake.renderer,
    });
    createElementSpy.mockClear();

    await reinitCore.init({
      backend: 'webgpu',
      renderScale: '100',
      upscaler: 'bilinear',
      scene: new THREE.Scene(),
      camera: new THREE.PerspectiveCamera(),
    });
    expect(reinitCore.getDiagnostics(true).webglRenderer).toBe('');
    expect(reinitCore.getDiagnostics(true).webglRenderer).toBe('');
    expect(createElementSpy).toHaveBeenCalledTimes(1);

    // Re-initializing the same core instance resets the guard too.
    const secondFake = createFakeRenderer({ isWebGPUBackend: true });
    const resetCore = new RendererCore3D({
      container: createMockContainer(),
      createRenderer: (() => {
        const q = [createFakeRenderer({ isWebGPUBackend: true }).renderer, secondFake.renderer];
        return () => q.shift()!;
      })(),
    });
    createElementSpy.mockClear();
    await resetCore.init({
      backend: 'webgpu',
      renderScale: '100',
      upscaler: 'bilinear',
      scene: new THREE.Scene(),
      camera: new THREE.PerspectiveCamera(),
    });
    resetCore.getDiagnostics(true);
    resetCore.getDiagnostics(true);
    expect(createElementSpy).toHaveBeenCalledTimes(1);

    await resetCore.init({
      backend: 'webgpu',
      renderScale: '100',
      upscaler: 'bilinear',
      scene: new THREE.Scene(),
      camera: new THREE.PerspectiveCamera(),
    });
    resetCore.getDiagnostics(true);
    resetCore.getDiagnostics(true);
    expect(createElementSpy).toHaveBeenCalledTimes(2);

    // Explicit webgl2 init that yields an empty renderer string also suppresses re-probes.
    nextContext = emptyGlMock;
    createElementSpy.mockClear();
    const glCore = new RendererCore3D({
      container: createMockContainer(),
      createRenderer: () => createFakeRenderer({ isWebGLBackend: true }).renderer,
    });
    await glCore.init({
      backend: 'webgl2',
      renderScale: '100',
      upscaler: 'bilinear',
      scene: new THREE.Scene(),
      camera: new THREE.PerspectiveCamera(),
    });
    const probesDuringInit = createElementSpy.mock.calls.length;
    expect(glCore.getDiagnostics(true).webglRenderer).toBe('');
    expect(glCore.getDiagnostics(true).webglRenderer).toBe('');
    expect(createElementSpy).toHaveBeenCalledTimes(probesDuringInit);

    core.dispose();
    reinitCore.dispose();
    resetCore.dispose();
    glCore.dispose();
  });

  test('compileAsync delegates to renderer.compileAsync when initialized and is a safe no-op before init, when missing, or after dispose', async () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera();

    // Before init: safe no-op
    const fakeWithCompile = createFakeRenderer({
      isWebGLBackend: true,
      compileAsyncImpl: async () => {},
    });
    const core = new RendererCore3D({
      container: createMockContainer(),
      createRenderer: () => fakeWithCompile.renderer,
    });
    await expect(core.compileAsync(scene, camera)).resolves.toBeUndefined();
    expect(fakeWithCompile.compileAsyncMock).not.toHaveBeenCalled();

    // After init: delegates to renderer.compileAsync(scene, camera)
    await core.init({
      backend: 'webgl2',
      renderScale: '100',
      upscaler: 'bilinear',
      scene,
      camera,
    });
    await core.compileAsync(scene, camera);
    expect(fakeWithCompile.compileAsyncMock).toHaveBeenCalledTimes(1);
    expect(fakeWithCompile.compileAsyncMock).toHaveBeenCalledWith(scene, camera);

    // After dispose: safe no-op
    core.dispose();
    await expect(core.compileAsync(scene, camera)).resolves.toBeUndefined();
    expect(fakeWithCompile.compileAsyncMock).toHaveBeenCalledTimes(1);

    // Missing compileAsync method on renderer: safe no-op
    const fakeWithoutCompile = createFakeRenderer({ isWebGLBackend: true });
    const coreNoCompile = new RendererCore3D({
      container: createMockContainer(),
      createRenderer: () => fakeWithoutCompile.renderer,
    });
    await coreNoCompile.init({
      backend: 'webgl2',
      renderScale: '100',
      upscaler: 'bilinear',
      scene,
      camera,
    });
    await expect(coreNoCompile.compileAsync(scene, camera)).resolves.toBeUndefined();
    coreNoCompile.dispose();

    // Dispose while compileAsync is pending swallows late rejection cleanly
    const compileDeferred = createDeferred<void>();
    const fakePendingCompile = createFakeRenderer({
      isWebGLBackend: true,
      compileAsyncImpl: () => compileDeferred.promise,
    });
    const corePending = new RendererCore3D({
      container: createMockContainer(),
      createRenderer: () => fakePendingCompile.renderer,
    });
    await corePending.init({
      backend: 'webgl2',
      renderScale: '100',
      upscaler: 'bilinear',
      scene,
      camera,
    });
    const compilePromise = corePending.compileAsync(scene, camera);
    corePending.dispose();
    compileDeferred.reject(new DOMException('Compile aborted', 'AbortError'));
    await expect(compilePromise).resolves.toBeUndefined();
  });

  test('maxShadowCastingLights returns 16 on WebGPU with >=24 stage bindings and caps at 8 on WebGL2 or strict-16 WebGPU', async () => {
    vi.stubGlobal('navigator', {
      gpu: {
        requestAdapter: async () => ({
          limits: {
            maxSampledTexturesPerShaderStage: 24,
            maxSamplersPerShaderStage: 24,
            maxTextureDimension2D: 8192,
          },
          info: { vendor: 'v', architecture: '', device: '', description: '' },
        }),
      },
    });
    const gpu24Fake = createFakeRenderer({ isWebGPUBackend: true });
    const core = new RendererCore3D({
      container: createMockContainer(),
      createRenderer: () => gpu24Fake.renderer,
    });
    await core.init({
      backend: 'webgpu',
      renderScale: '100',
      upscaler: 'bilinear',
      scene: new THREE.Scene(),
      camera: new THREE.PerspectiveCamera(),
    });
    expect(core.maxShadowCastingLights).toBe(16);

    vi.stubGlobal('navigator', {
      gpu: {
        requestAdapter: async () => ({
          limits: {
            maxSampledTexturesPerShaderStage: 16,
            maxSamplersPerShaderStage: 16,
            maxTextureDimension2D: 8192,
          },
          info: { vendor: 'v', architecture: '', device: '', description: '' },
        }),
      },
    });
    const gpu16Fake = createFakeRenderer({ isWebGPUBackend: true });
    const core16 = new RendererCore3D({
      container: createMockContainer(),
      createRenderer: () => gpu16Fake.renderer,
    });
    await core16.init({
      backend: 'webgpu',
      renderScale: '100',
      upscaler: 'bilinear',
      scene: new THREE.Scene(),
      camera: new THREE.PerspectiveCamera(),
    });
    expect(core16.maxShadowCastingLights).toBe(8);

    const glFake = createFakeRenderer({ isWebGLBackend: true });
    const coreGl = new RendererCore3D({
      container: createMockContainer(),
      createRenderer: () => glFake.renderer,
    });
    await coreGl.init({
      backend: 'webgl2',
      renderScale: '100',
      upscaler: 'bilinear',
      scene: new THREE.Scene(),
      camera: new THREE.PerspectiveCamera(),
    });
    expect(coreGl.maxShadowCastingLights).toBe(8);

    core.dispose();
    core16.dispose();
    coreGl.dispose();
  });
});
