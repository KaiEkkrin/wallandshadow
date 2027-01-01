import { ISprite } from './sprite';

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

export const MAX_COORD_ABS = 1_000_000;
export const MAX_COLOUR = 0xFFFFFF;
export const MAX_ID_LENGTH = 128;
export const MAX_NOTE_LENGTH = 10_000;
export const MAX_PLAYERS = 64;
export const MAX_SPRITES = 4;

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function isSafeIntCoord(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && Math.abs(v) <= MAX_COORD_ABS;
}

export function normalizeZero(n: number): number {
  return n === 0 ? 0 : n;
}

export function isNonNegativeColour(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= MAX_COLOUR;
}

export function isNonEmptyString(v: unknown, maxLen: number): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= maxLen;
}

export function isBoundedString(v: unknown, maxLen: number): v is string {
  return typeof v === 'string' && v.length <= maxLen;
}

export function validateSprite(raw: unknown): ValidationResult<ISprite> {
  if (!isRecord(raw)) {
    return { ok: false, error: 'Sprite must be an object' };
  }
  if (!isBoundedString(raw.source, 512) || !isBoundedString(raw.geometry, 64)) {
    return { ok: false, error: 'Sprite source and geometry must be strings' };
  }
  return { ok: true, value: { source: raw.source, geometry: raw.geometry } };
}
