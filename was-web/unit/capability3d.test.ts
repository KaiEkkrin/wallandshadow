import { afterEach, describe, expect, test, vi } from 'vitest';
import { detect3DCapability } from '../src/models/three3d/capability3d';

const SAFARI_DESKTOP_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
const CHROME_DESKTOP_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const EDGE_DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0';
const FIREFOX_DESKTOP_UA =
  'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';

describe('capability3d', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('rejects desktop Safari UA without probing GPU backends', async () => {
    const hasWebGpu = vi.fn(async () => true);
    const hasWebGl2 = vi.fn(() => true);

    const result = await detect3DCapability({
      userAgent: SAFARI_DESKTOP_UA,
      hasWebGpu,
      hasWebGl2,
    });

    expect(result.supported).toBe(false);
    if (!result.supported) {
      expect(result.reason).toBe('safari');
      expect(result.message.length).toBeGreaterThan(0);
    }
    expect(hasWebGpu).not.toHaveBeenCalled();
    expect(hasWebGl2).not.toHaveBeenCalled();
  });

  test('prefers webgpu on Chrome when WebGPU is available', async () => {
    const hasWebGpu = vi.fn(async () => true);
    const hasWebGl2 = vi.fn(() => true);

    const result = await detect3DCapability({
      userAgent: CHROME_DESKTOP_UA,
      hasWebGpu,
      hasWebGl2,
    });

    expect(result).toEqual({
      supported: true,
      preferredBackend: 'webgpu',
    });
    expect(hasWebGpu).toHaveBeenCalledTimes(1);
    expect(hasWebGl2).not.toHaveBeenCalled();
  });

  test('falls back to webgl2 on Chrome when WebGPU is unavailable', async () => {
    const hasWebGpu = vi.fn(async () => false);
    const hasWebGl2 = vi.fn(() => true);

    const result = await detect3DCapability({
      userAgent: CHROME_DESKTOP_UA,
      hasWebGpu,
      hasWebGl2,
    });

    expect(result).toEqual({
      supported: true,
      preferredBackend: 'webgl2',
    });
    expect(hasWebGpu).toHaveBeenCalledTimes(1);
    expect(hasWebGl2).toHaveBeenCalledTimes(1);
  });

  test('does not classify Chromium-based Edge or Firefox as Safari', async () => {
    expect(
      await detect3DCapability({
        userAgent: EDGE_DESKTOP_UA,
        hasWebGpu: async () => true,
        hasWebGl2: () => true,
      })
    ).toEqual({ supported: true, preferredBackend: 'webgpu' });

    expect(
      await detect3DCapability({
        userAgent: FIREFOX_DESKTOP_UA,
        hasWebGpu: async () => false,
        hasWebGl2: () => true,
      })
    ).toEqual({ supported: true, preferredBackend: 'webgl2' });
  });

  test('logs warning and falls back to webgl2 if WebGPU probe throws', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await detect3DCapability({
      userAgent: CHROME_DESKTOP_UA,
      hasWebGpu: async () => {
        throw new Error('GPU adapter error');
      },
      hasWebGl2: () => true,
    });

    expect(result).toEqual({ supported: true, preferredBackend: 'webgl2' });
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  test('returns no-gpu when neither WebGPU nor WebGL2 is available', async () => {
    const result = await detect3DCapability({
      userAgent: CHROME_DESKTOP_UA,
      hasWebGpu: async () => false,
      hasWebGl2: () => false,
    });

    expect(result.supported).toBe(false);
    if (!result.supported) {
      expect(result.reason).toBe('no-gpu');
      expect(result.message.length).toBeGreaterThan(0);
    }
  });
});
