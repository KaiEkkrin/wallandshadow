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
}

function createFakeRenderer(options: {
  initImpl?: () => Promise<void>;
  isWebGPUBackend?: boolean;
  isWebGLBackend?: boolean;
}): FakeRendererHandle {
  const initMock = vi.fn<() => Promise<void>>(options.initImpl ?? (async () => {}));
  const disposeMock = vi.fn<() => void>(() => {});
  const setPixelRatioMock = vi.fn<(ratio: number) => void>(() => {});
  const setSizeMock = vi.fn<(width: number, height: number) => void>(() => {});
  const renderMock = vi.fn<(scene: THREE.Scene, camera: THREE.Camera) => void>(() => {});

  const rendererObj = {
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

  return {
    renderer: rendererObj as unknown as WebGPURenderer,
    initMock,
    disposeMock,
    setPixelRatioMock,
    setSizeMock,
    renderMock,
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

  test('logs warning when diagnostics requestAdapter rejects without onError callback', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let callCount = 0;
    vi.stubGlobal('navigator', {
      gpu: {
        requestAdapter: async () => {
          callCount++;
          if (callCount === 1) {
            return {
              limits: {
                maxSampledTexturesPerShaderStage: 32,
                maxSamplersPerShaderStage: 32,
                maxTextureDimension2D: 8192,
              },
              info: { vendor: 'v', architecture: '', device: '', description: '' },
            };
          }
          throw new Error('Diagnostics adapter error');
        },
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

    expect(diag.activeBackend).toBe('webgpu');
    expect(warnSpy).toHaveBeenCalledWith(
      'Failed to query WebGPU adapter info:',
      expect.any(Error)
    );
    core.dispose();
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
