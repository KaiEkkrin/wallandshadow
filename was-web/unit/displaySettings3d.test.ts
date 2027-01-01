import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  DEFAULT_DISPLAY_SETTINGS_3D,
  isShadowMapSize3D,
  loadDisplaySettings3D,
  saveDisplaySettings3D,
  type DisplaySettings3D,
} from '../src/models/three3d/displaySettings3d';

function createMemoryStorage(initial: Record<string, string> = {}): Storage {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      return data.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(data.keys())[index] ?? null;
    },
    removeItem(key: string) {
      data.delete(key);
    },
    setItem(key: string, value: string) {
      data.set(key, value);
    },
  };
}

describe('displaySettings3d', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('returns exact defaults when storage is empty', () => {
    const storage = createMemoryStorage();
    expect(DEFAULT_DISPLAY_SETTINGS_3D).toEqual({
      renderScale: '100',
      upscaler: 'fsr1',
      stippleMode: 'corridor',
      stippleCorridorWidth: 1.0,
      shadowMapSize: 512,
      showDebugOverlay: false,
    });
    expect(loadDisplaySettings3D(storage)).toEqual({
      renderScale: '100',
      upscaler: 'fsr1',
      stippleMode: 'corridor',
      stippleCorridorWidth: 1.0,
      shadowMapSize: 512,
      showDebugOverlay: false,
    });
  });

  test('round-trips valid settings through saveDisplaySettings3D and loadDisplaySettings3D', () => {
    const storage = createMemoryStorage();
    const settings: DisplaySettings3D = {
      renderScale: '75',
      upscaler: 'bilinear',
      stippleMode: 'y-slice',
      stippleCorridorWidth: 1.55,
      shadowMapSize: 256,
      showDebugOverlay: true,
    };

    saveDisplaySettings3D(settings, storage);
    expect(loadDisplaySettings3D(storage)).toEqual(settings);

    const boundaryLow: DisplaySettings3D = {
      renderScale: 'native',
      upscaler: 'fsr1',
      stippleMode: 'off',
      stippleCorridorWidth: 0.5,
      shadowMapSize: 256,
      showDebugOverlay: false,
    };
    saveDisplaySettings3D(boundaryLow, storage);
    expect(loadDisplaySettings3D(storage)).toEqual(boundaryLow);

    const boundaryHigh: DisplaySettings3D = {
      renderScale: '50',
      upscaler: 'fsr1',
      stippleMode: 'corridor',
      stippleCorridorWidth: 2.0,
      shadowMapSize: 512,
      showDebugOverlay: true,
    };
    saveDisplaySettings3D(boundaryHigh, storage);
    expect(loadDisplaySettings3D(storage)).toEqual(boundaryHigh);
  });

  test('falls back cleanly and warns on malformed JSON', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const storage = createMemoryStorage();
    saveDisplaySettings3D(DEFAULT_DISPLAY_SETTINGS_3D, storage);
    const key = storage.key(0)!;
    storage.setItem(key, '{not valid json');

    expect(loadDisplaySettings3D(storage)).toEqual(DEFAULT_DISPLAY_SETTINGS_3D);
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  test('falls back cleanly on non-object JSON payloads', () => {
    const storage = createMemoryStorage();
    saveDisplaySettings3D(DEFAULT_DISPLAY_SETTINGS_3D, storage);
    const key = storage.key(0)!;

    for (const raw of ['null', '[]', '"hello"', '42', 'true']) {
      storage.setItem(key, raw);
      expect(loadDisplaySettings3D(storage)).toEqual(DEFAULT_DISPLAY_SETTINGS_3D);
    }
  });

  test('falls back per-field on unknown enum values while keeping valid fields', () => {
    const storage = createMemoryStorage();
    saveDisplaySettings3D(DEFAULT_DISPLAY_SETTINGS_3D, storage);
    const key = storage.key(0)!;
    storage.setItem(
      key,
      JSON.stringify({
        renderScale: '200',
        upscaler: 'dlss',
        stippleMode: 'corridor-50',
        stippleCorridorWidth: 1.25,
        shadowMapSize: 1024,
        showDebugOverlay: 'yes',
      })
    );

    expect(loadDisplaySettings3D(storage)).toEqual({
      renderScale: '100',
      upscaler: 'fsr1',
      stippleMode: 'corridor',
      stippleCorridorWidth: 1.25,
      shadowMapSize: 512,
      showDebugOverlay: false,
    });

    storage.setItem(key, JSON.stringify({ shadowMapSize: 'big' }));
    expect(loadDisplaySettings3D(storage).shadowMapSize).toBe(512);

    expect(isShadowMapSize3D(512)).toBe(true);
    expect(isShadowMapSize3D(256)).toBe(true);
    expect(isShadowMapSize3D(1024)).toBe(false);
    expect(isShadowMapSize3D('big')).toBe(false);
  });

  test('falls back on NaN/non-finite and clamps out-of-range stippleCorridorWidth to [0.5, 2.0]', () => {
    const storage = createMemoryStorage();
    saveDisplaySettings3D(DEFAULT_DISPLAY_SETTINGS_3D, storage);
    const key = storage.key(0)!;

    storage.setItem(key, JSON.stringify({ stippleCorridorWidth: 'not-a-number' }));
    expect(loadDisplaySettings3D(storage).stippleCorridorWidth).toBe(1.0);

    storage.setItem(key, JSON.stringify({ stippleCorridorWidth: null }));
    expect(loadDisplaySettings3D(storage).stippleCorridorWidth).toBe(1.0);

    storage.setItem(key, JSON.stringify({ stippleCorridorWidth: 0.1 }));
    expect(loadDisplaySettings3D(storage).stippleCorridorWidth).toBe(0.5);

    storage.setItem(key, JSON.stringify({ stippleCorridorWidth: -3 }));
    expect(loadDisplaySettings3D(storage).stippleCorridorWidth).toBe(0.5);

    storage.setItem(key, JSON.stringify({ stippleCorridorWidth: 4.5 }));
    expect(loadDisplaySettings3D(storage).stippleCorridorWidth).toBe(2.0);

    saveDisplaySettings3D(
      { ...DEFAULT_DISPLAY_SETTINGS_3D, stippleCorridorWidth: Number.NaN },
      storage
    );
    expect(loadDisplaySettings3D(storage).stippleCorridorWidth).toBe(1.0);

    saveDisplaySettings3D(
      { ...DEFAULT_DISPLAY_SETTINGS_3D, stippleCorridorWidth: Number.POSITIVE_INFINITY },
      storage
    );
    expect(loadDisplaySettings3D(storage).stippleCorridorWidth).toBe(1.0);

    saveDisplaySettings3D(
      { ...DEFAULT_DISPLAY_SETTINGS_3D, stippleCorridorWidth: 9 },
      storage
    );
    expect(loadDisplaySettings3D(storage).stippleCorridorWidth).toBe(2.0);
  });

  test('logs a warning and never throws when Storage.getItem or setItem throws', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const throwingStorage: Storage = {
      length: 0,
      clear: () => {},
      getItem: () => {
        throw new Error('storage blocked');
      },
      key: () => null,
      removeItem: () => {},
      setItem: () => {
        throw new Error('quota exceeded');
      },
    };

    expect(loadDisplaySettings3D(throwingStorage)).toEqual(DEFAULT_DISPLAY_SETTINGS_3D);
    expect(() => saveDisplaySettings3D(DEFAULT_DISPLAY_SETTINGS_3D, throwingStorage)).not.toThrow();
    expect(warnSpy).toHaveBeenCalledTimes(2);
  });
});
