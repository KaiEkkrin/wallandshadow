import type { RenderScaleMode, UpscalerMode } from './types';

export type StippleMode3D = 'corridor' | 'y-slice' | 'off';
export type ShadowMapSize3D = 512 | 256;

export interface DisplaySettings3D {
  renderScale: RenderScaleMode;
  upscaler: UpscalerMode;
  stippleMode: StippleMode3D;
  stippleCorridorWidth: number;
  shadowMapSize: ShadowMapSize3D;
  showDebugOverlay: boolean;
}

export const MIN_STIPPLE_CORRIDOR_WIDTH = 0.5;
export const MAX_STIPPLE_CORRIDOR_WIDTH = 2.0;

export const DEFAULT_DISPLAY_SETTINGS_3D: DisplaySettings3D = {
  renderScale: '100',
  upscaler: 'fsr1',
  stippleMode: 'corridor',
  stippleCorridorWidth: 1.0,
  shadowMapSize: 512,
  showDebugOverlay: false,
};

const DISPLAY_SETTINGS_3D_STORAGE_KEY = 'wallandshadow.displaySettings3d';

const VALID_RENDER_SCALES: ReadonlySet<string> = new Set<RenderScaleMode>([
  'native',
  '100',
  '75',
  '50',
]);
const VALID_UPSCALERS: ReadonlySet<string> = new Set<UpscalerMode>([
  'bilinear',
  'fsr1',
]);
const VALID_STIPPLE_MODES: ReadonlySet<string> = new Set<StippleMode3D>([
  'corridor',
  'y-slice',
  'off',
]);

export function isRenderScaleMode(value: unknown): value is RenderScaleMode {
  return typeof value === 'string' && VALID_RENDER_SCALES.has(value);
}

export function isUpscalerMode(value: unknown): value is UpscalerMode {
  return typeof value === 'string' && VALID_UPSCALERS.has(value);
}

export function isStippleMode3D(value: unknown): value is StippleMode3D {
  return typeof value === 'string' && VALID_STIPPLE_MODES.has(value);
}

export function isShadowMapSize3D(value: unknown): value is ShadowMapSize3D {
  return value === 512 || value === 256;
}

export function clampStippleCorridorWidth(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_DISPLAY_SETTINGS_3D.stippleCorridorWidth;
  }
  return Math.min(MAX_STIPPLE_CORRIDOR_WIDTH, Math.max(MIN_STIPPLE_CORRIDOR_WIDTH, value));
}

function normalizeDisplaySettings3D(raw: unknown): DisplaySettings3D {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ...DEFAULT_DISPLAY_SETTINGS_3D };
  }
  const obj = raw as Record<string, unknown>;
  return {
    renderScale: isRenderScaleMode(obj.renderScale)
      ? obj.renderScale
      : DEFAULT_DISPLAY_SETTINGS_3D.renderScale,
    upscaler: isUpscalerMode(obj.upscaler)
      ? obj.upscaler
      : DEFAULT_DISPLAY_SETTINGS_3D.upscaler,
    stippleMode: isStippleMode3D(obj.stippleMode)
      ? obj.stippleMode
      : DEFAULT_DISPLAY_SETTINGS_3D.stippleMode,
    stippleCorridorWidth: clampStippleCorridorWidth(obj.stippleCorridorWidth),
    shadowMapSize: isShadowMapSize3D(obj.shadowMapSize)
      ? obj.shadowMapSize
      : DEFAULT_DISPLAY_SETTINGS_3D.shadowMapSize,
    showDebugOverlay:
      typeof obj.showDebugOverlay === 'boolean'
        ? obj.showDebugOverlay
        : DEFAULT_DISPLAY_SETTINGS_3D.showDebugOverlay,
  };
}

function resolveStorage(storage?: Storage): Storage | undefined {
  if (storage !== undefined) {
    return storage;
  }
  try {
    return typeof window !== 'undefined' ? window.localStorage : undefined;
  } catch (err) {
    console.warn('Unable to access localStorage for 3D display settings:', err);
    return undefined;
  }
}

export function loadDisplaySettings3D(storage?: Storage): DisplaySettings3D {
  const target = resolveStorage(storage);
  if (target === undefined) {
    return { ...DEFAULT_DISPLAY_SETTINGS_3D };
  }
  try {
    const raw = target.getItem(DISPLAY_SETTINGS_3D_STORAGE_KEY);
    if (raw === null) {
      return { ...DEFAULT_DISPLAY_SETTINGS_3D };
    }
    const parsed: unknown = JSON.parse(raw);
    return normalizeDisplaySettings3D(parsed);
  } catch (err) {
    console.warn('Failed to load 3D display settings; using defaults:', err);
    return { ...DEFAULT_DISPLAY_SETTINGS_3D };
  }
}

export function saveDisplaySettings3D(settings: DisplaySettings3D, storage?: Storage): void {
  const target = resolveStorage(storage);
  if (target === undefined) {
    return;
  }
  const sanitized = normalizeDisplaySettings3D(settings);
  try {
    target.setItem(DISPLAY_SETTINGS_3D_STORAGE_KEY, JSON.stringify(sanitized));
  } catch (err) {
    console.warn('Failed to save 3D display settings:', err);
  }
}
