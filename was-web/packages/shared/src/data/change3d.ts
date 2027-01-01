import {
  GridCoord3D,
  GridFace3D,
  isValidFaceChannel3D,
  isValidVertexIndex3D,
} from './coord3d';
import {
  FaceKind3D,
  IAnnotation3D,
  IFace3D,
  ILight3D,
  IToken3D,
  LightAnchor3D,
  MAX_LIGHT_RADIUS_3D,
  MIN_LIGHT_RADIUS_3D,
  TokenAnchor3D,
  isValidLightSide3D,
  isValidTokenAnchorForSize3D,
  isValidTokenSize3D,
} from './feature3d';
import { MapType3D } from './map';
import { ISprite } from './sprite';

export const CHANGES_3D_VERSION = 1 as const;

/**
 * Versioned collection of 3D map changes persisted in `map_changes.changes`
 * and exchanged over WebSocket for `square3d` and `hex3d` maps.
 * Completely decoupled from the 2D `Changes` schema.
 */
export type Changes3D = {
  v: typeof CHANGES_3D_VERSION;
  chs: Change3D[];
  incremental: boolean;
  resync: boolean;
  user: string;
};

export type Face3DAdd = {
  kind: 'faceAdd';
  feature: IFace3D;
};

export type Face3DRemove = {
  kind: 'faceRemove';
  position: GridFace3D;
};

export type Token3DAdd = {
  kind: 'tokenAdd';
  feature: IToken3D;
};

export type Token3DMove = {
  kind: 'tokenMove';
  tokenId: string;
  oldAnchor: TokenAnchor3D;
  newAnchor: TokenAnchor3D;
};

export type Token3DRemove = {
  kind: 'tokenRemove';
  tokenId: string;
  anchor: TokenAnchor3D;
};

export type Note3DAdd = {
  kind: 'noteAdd';
  feature: IAnnotation3D;
};

export type Note3DRemove = {
  kind: 'noteRemove';
  position: GridCoord3D;
};

export type Light3DAdd = {
  kind: 'lightAdd';
  feature: ILight3D;
};

export type Light3DRemove = {
  kind: 'lightRemove';
  position: LightAnchor3D;
};

/**
 * Discriminated union of 3D map changes.
 * Extensible for future phases (e.g. decals in Phase 4) via additive `kind` variants.
 */
export type Change3D =
  | Face3DAdd
  | Face3DRemove
  | Token3DAdd
  | Token3DMove
  | Token3DRemove
  | Note3DAdd
  | Note3DRemove
  | Light3DAdd
  | Light3DRemove;

export function isChanges3D(raw: unknown): raw is Changes3D {
  if (typeof raw !== 'object' || raw === null) {
    return false;
  }
  const o = raw as Record<string, unknown>;
  return o.v === CHANGES_3D_VERSION && Array.isArray(o.chs);
}

// ── Factories ────────────────────────────────────────────────────────────────

export function createFace3DAdd(feature: IFace3D): Face3DAdd {
  return { kind: 'faceAdd', feature };
}

export function createFace3DRemove(position: GridFace3D): Face3DRemove {
  return { kind: 'faceRemove', position };
}

export function createToken3DAdd(feature: IToken3D): Token3DAdd {
  return { kind: 'tokenAdd', feature };
}

export function createToken3DMove(
  oldAnchor: TokenAnchor3D,
  newAnchor: TokenAnchor3D,
  tokenId: string,
): Token3DMove {
  return { kind: 'tokenMove', oldAnchor, newAnchor, tokenId };
}

export function createToken3DRemove(anchor: TokenAnchor3D, tokenId: string): Token3DRemove {
  return { kind: 'tokenRemove', anchor, tokenId };
}

export function createNote3DAdd(feature: IAnnotation3D): Note3DAdd {
  return { kind: 'noteAdd', feature };
}

export function createNote3DRemove(position: GridCoord3D): Note3DRemove {
  return { kind: 'noteRemove', position };
}

export function createLight3DAdd(feature: ILight3D): Light3DAdd {
  return { kind: 'lightAdd', feature };
}

export function createLight3DRemove(position: LightAnchor3D): Light3DRemove {
  return { kind: 'lightRemove', position };
}

// ── Boundary validation ──────────────────────────────────────────────────────
// Reconstructs clean, validated objects from untrusted JSON at REST / WS
// boundaries and when reading persisted `map_changes` rows. Strips unknown
// fields, rejects malformed shapes, and never throws.

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

export const MAX_CHANGES_3D_BATCH = 2_000;

const MAX_COORD_ABS = 1_000_000;
const MAX_COLOUR = 0xFFFFFF;
const MAX_ID_LENGTH = 128;
const MAX_TOKEN_TEXT_LENGTH = 16;
const MAX_NOTE_LENGTH = 10_000;
const MAX_PLAYERS = 64;
const MAX_SPRITES = 4;
const MAX_FLAGS = 32;
const MAX_FLAG_LENGTH = 64;
const MAX_MODEL_ID_LENGTH = 128;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isSafeIntCoord(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && Math.abs(v) <= MAX_COORD_ABS;
}

function normalizeZero(n: number): number {
  return n === 0 ? 0 : n;
}

function isNonNegativeColour(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= MAX_COLOUR;
}

function isNonEmptyString(v: unknown, maxLen: number): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= maxLen;
}

function isBoundedString(v: unknown, maxLen: number): v is string {
  return typeof v === 'string' && v.length <= maxLen;
}

function validateGridCoord3D(raw: unknown): ValidationResult<GridCoord3D> {
  if (!isRecord(raw)) {
    return { ok: false, error: 'GridCoord3D must be an object' };
  }
  if (!isSafeIntCoord(raw.x) || !isSafeIntCoord(raw.y) || !isSafeIntCoord(raw.z)) {
    return { ok: false, error: 'GridCoord3D x, y, z must be bounded integers' };
  }
  return {
    ok: true,
    value: {
      x: normalizeZero(raw.x),
      y: normalizeZero(raw.y),
      z: normalizeZero(raw.z),
    },
  };
}

function validateGridFace3D(ty: MapType3D, raw: unknown): ValidationResult<GridFace3D> {
  if (!isRecord(raw)) {
    return { ok: false, error: 'GridFace3D must be an object' };
  }
  const coord = validateGridCoord3D(raw);
  if (!coord.ok) {
    return coord;
  }
  if (!isValidFaceChannel3D(ty, raw.face)) {
    return { ok: false, error: `Invalid face channel for ${ty}` };
  }
  return { ok: true, value: { ...coord.value, face: raw.face } };
}

function validateTokenAnchor3D(ty: MapType3D, raw: unknown): ValidationResult<TokenAnchor3D> {
  if (!isRecord(raw)) {
    return { ok: false, error: 'TokenAnchor3D must be an object' };
  }
  const coord = validateGridCoord3D(raw);
  if (!coord.ok) {
    return coord;
  }
  if (raw.kind === 'cell') {
    return { ok: true, value: { kind: 'cell', ...coord.value } };
  }
  if (raw.kind === 'vertex') {
    if (!isValidVertexIndex3D(ty, raw.v)) {
      return { ok: false, error: `Invalid vertex index v for ${ty}` };
    }
    return { ok: true, value: { kind: 'vertex', ...coord.value, v: normalizeZero(raw.v) } };
  }
  return { ok: false, error: 'TokenAnchor3D kind must be "cell" or "vertex"' };
}

function validateFaceKind3D(v: unknown): v is FaceKind3D {
  return v === 'solid' || v === 'absent';
}

function validateSprite(raw: unknown): ValidationResult<ISprite> {
  if (!isRecord(raw)) {
    return { ok: false, error: 'Sprite must be an object' };
  }
  if (!isBoundedString(raw.source, 512) || !isBoundedString(raw.geometry, 64)) {
    return { ok: false, error: 'Sprite source and geometry must be strings' };
  }
  return { ok: true, value: { source: raw.source, geometry: raw.geometry } };
}

function validateFace3D(ty: MapType3D, raw: unknown): ValidationResult<IFace3D> {
  if (!isRecord(raw)) {
    return { ok: false, error: 'Face3D feature must be an object' };
  }
  const position = validateGridFace3D(ty, raw.position);
  if (!position.ok) {
    return position;
  }
  if (!isNonNegativeColour(raw.colour)) {
    return { ok: false, error: 'Face3D colour must be a bounded non-negative integer' };
  }
  const kind: unknown = raw.kind ?? 'solid';
  if (!validateFaceKind3D(kind)) {
    return { ok: false, error: 'Face3D kind must be "solid" or "absent"' };
  }
  if (kind === 'absent' && (position.value.face !== 'floor' || position.value.y !== 0)) {
    return { ok: false, error: 'Absent face override is only valid on y=0 floor faces' };
  }
  return {
    ok: true,
    value: {
      position: position.value,
      colour: raw.colour,
      kind,
    },
  };
}

function validateToken3D(ty: MapType3D, raw: unknown): ValidationResult<IToken3D> {
  if (!isRecord(raw)) {
    return { ok: false, error: 'Token3D feature must be an object' };
  }
  if (!isNonEmptyString(raw.id, MAX_ID_LENGTH)) {
    return { ok: false, error: 'Token3D id must be a non-empty string' };
  }
  if (!isValidTokenSize3D(raw.size)) {
    return { ok: false, error: 'Token3D size must be 1, 2, 3, or 4' };
  }
  const anchor = validateTokenAnchor3D(ty, raw.anchor);
  if (!anchor.ok) {
    return anchor;
  }
  if (!isValidTokenAnchorForSize3D(ty, raw.size, anchor.value)) {
    return { ok: false, error: `Token3D anchor kind "${anchor.value.kind}" does not match size ${raw.size}` };
  }
  if (!isNonNegativeColour(raw.colour)) {
    return { ok: false, error: 'Token3D colour must be a bounded non-negative integer' };
  }
  if (!Array.isArray(raw.players) || raw.players.length > MAX_PLAYERS) {
    return { ok: false, error: 'Token3D players must be an array' };
  }
  const players: string[] = [];
  for (const p of raw.players) {
    if (!isNonEmptyString(p, MAX_ID_LENGTH)) {
      return { ok: false, error: 'Token3D player entries must be non-empty strings' };
    }
    players.push(p);
  }
  if (!isBoundedString(raw.text, MAX_TOKEN_TEXT_LENGTH)) {
    return { ok: false, error: 'Token3D text must be a bounded string' };
  }
  if (!isBoundedString(raw.note, MAX_NOTE_LENGTH)) {
    return { ok: false, error: 'Token3D note must be a bounded string' };
  }
  if (typeof raw.noteVisibleToPlayers !== 'boolean') {
    return { ok: false, error: 'Token3D noteVisibleToPlayers must be a boolean' };
  }
  if (!isBoundedString(raw.characterId, MAX_ID_LENGTH)) {
    return { ok: false, error: 'Token3D characterId must be a string' };
  }
  if (!Array.isArray(raw.sprites) || raw.sprites.length > MAX_SPRITES) {
    return { ok: false, error: 'Token3D sprites must be an array' };
  }
  const sprites: ISprite[] = [];
  for (const s of raw.sprites) {
    const validatedSprite = validateSprite(s);
    if (!validatedSprite.ok) {
      return validatedSprite;
    }
    sprites.push(validatedSprite.value);
  }

  const rawModelId = raw.modelId ?? '';
  if (!isBoundedString(rawModelId, MAX_MODEL_ID_LENGTH)) {
    return { ok: false, error: 'Token3D modelId must be a string' };
  }

  const rawFlags = raw.flags ?? [];
  if (!Array.isArray(rawFlags) || rawFlags.length > MAX_FLAGS) {
    return { ok: false, error: 'Token3D flags must be an array' };
  }
  const flags: string[] = [];
  for (const f of rawFlags) {
    if (!isNonEmptyString(f, MAX_FLAG_LENGTH)) {
      return { ok: false, error: 'Token3D flag entries must be non-empty strings' };
    }
    flags.push(f);
  }

  return {
    ok: true,
    value: {
      id: raw.id,
      anchor: anchor.value,
      colour: raw.colour,
      players,
      size: raw.size,
      text: raw.text,
      note: raw.note,
      noteVisibleToPlayers: raw.noteVisibleToPlayers,
      characterId: raw.characterId,
      sprites,
      modelId: rawModelId,
      flags,
    },
  };
}

function validateAnnotation3D(raw: unknown): ValidationResult<IAnnotation3D> {
  if (!isRecord(raw)) {
    return { ok: false, error: 'Annotation3D feature must be an object' };
  }
  if (!isNonEmptyString(raw.id, MAX_ID_LENGTH)) {
    return { ok: false, error: 'Annotation3D id must be a non-empty string' };
  }
  const position = validateGridCoord3D(raw.position);
  if (!position.ok) {
    return position;
  }
  if (!isNonNegativeColour(raw.colour)) {
    return { ok: false, error: 'Annotation3D colour must be a bounded non-negative integer' };
  }
  if (!isBoundedString(raw.text, MAX_NOTE_LENGTH)) {
    return { ok: false, error: 'Annotation3D text must be a bounded string' };
  }
  if (typeof raw.visibleToPlayers !== 'boolean') {
    return { ok: false, error: 'Annotation3D visibleToPlayers must be a boolean' };
  }
  return {
    ok: true,
    value: {
      id: raw.id,
      position: position.value,
      colour: raw.colour,
      text: raw.text,
      visibleToPlayers: raw.visibleToPlayers,
    },
  };
}

function validateLightAnchor3D(ty: MapType3D, raw: unknown): ValidationResult<LightAnchor3D> {
  if (!isRecord(raw)) {
    return { ok: false, error: 'LightAnchor3D must be an object' };
  }
  const face = validateGridFace3D(ty, raw.face);
  if (!face.ok) {
    return face;
  }
  if (!isValidLightSide3D(raw.side)) {
    return { ok: false, error: 'LightAnchor3D side must be 1 or -1' };
  }
  return { ok: true, value: { face: face.value, side: raw.side } };
}

function validateLight3D(ty: MapType3D, raw: unknown): ValidationResult<ILight3D> {
  if (!isRecord(raw)) {
    return { ok: false, error: 'Light3D feature must be an object' };
  }
  const position = validateLightAnchor3D(ty, raw.position);
  if (!position.ok) {
    return position;
  }
  if (!isNonNegativeColour(raw.colour)) {
    return { ok: false, error: 'Light3D colour must be a bounded non-negative integer' };
  }
  if (
    typeof raw.radius !== 'number' ||
    !Number.isFinite(raw.radius) ||
    raw.radius < MIN_LIGHT_RADIUS_3D ||
    raw.radius > MAX_LIGHT_RADIUS_3D
  ) {
    return {
      ok: false,
      error: `Light3D radius must be a finite number in [${MIN_LIGHT_RADIUS_3D}, ${MAX_LIGHT_RADIUS_3D}]`,
    };
  }
  return {
    ok: true,
    value: {
      position: position.value,
      colour: raw.colour,
      radius: raw.radius,
    },
  };
}

export function validateChange3D(ty: MapType3D, raw: unknown): ValidationResult<Change3D> {
  if (!isRecord(raw)) {
    return { ok: false, error: 'Change3D must be an object' };
  }

  switch (raw.kind) {
    case 'faceAdd': {
      const feature = validateFace3D(ty, raw.feature);
      if (!feature.ok) return feature;
      return { ok: true, value: { kind: 'faceAdd', feature: feature.value } };
    }
    case 'faceRemove': {
      const position = validateGridFace3D(ty, raw.position);
      if (!position.ok) return position;
      return { ok: true, value: { kind: 'faceRemove', position: position.value } };
    }
    case 'tokenAdd': {
      const feature = validateToken3D(ty, raw.feature);
      if (!feature.ok) return feature;
      return { ok: true, value: { kind: 'tokenAdd', feature: feature.value } };
    }
    case 'tokenMove': {
      if (!isNonEmptyString(raw.tokenId, MAX_ID_LENGTH)) {
        return { ok: false, error: 'Token3DMove tokenId must be a non-empty string' };
      }
      const oldAnchor = validateTokenAnchor3D(ty, raw.oldAnchor);
      if (!oldAnchor.ok) return oldAnchor;
      const newAnchor = validateTokenAnchor3D(ty, raw.newAnchor);
      if (!newAnchor.ok) return newAnchor;
      if (oldAnchor.value.kind !== newAnchor.value.kind) {
        return { ok: false, error: 'Token3DMove cannot change anchor kind' };
      }
      return {
        ok: true,
        value: {
          kind: 'tokenMove',
          tokenId: raw.tokenId,
          oldAnchor: oldAnchor.value,
          newAnchor: newAnchor.value,
        },
      };
    }
    case 'tokenRemove': {
      if (!isNonEmptyString(raw.tokenId, MAX_ID_LENGTH)) {
        return { ok: false, error: 'Token3DRemove tokenId must be a non-empty string' };
      }
      const anchor = validateTokenAnchor3D(ty, raw.anchor);
      if (!anchor.ok) return anchor;
      return {
        ok: true,
        value: {
          kind: 'tokenRemove',
          tokenId: raw.tokenId,
          anchor: anchor.value,
        },
      };
    }
    case 'noteAdd': {
      const feature = validateAnnotation3D(raw.feature);
      if (!feature.ok) return feature;
      return { ok: true, value: { kind: 'noteAdd', feature: feature.value } };
    }
    case 'noteRemove': {
      const position = validateGridCoord3D(raw.position);
      if (!position.ok) return position;
      return { ok: true, value: { kind: 'noteRemove', position: position.value } };
    }
    case 'lightAdd': {
      const feature = validateLight3D(ty, raw.feature);
      if (!feature.ok) return feature;
      return { ok: true, value: { kind: 'lightAdd', feature: feature.value } };
    }
    case 'lightRemove': {
      const position = validateLightAnchor3D(ty, raw.position);
      if (!position.ok) return position;
      return { ok: true, value: { kind: 'lightRemove', position: position.value } };
    }
    default:
      return { ok: false, error: `Unsupported Change3D kind: ${String(raw.kind)}` };
  }
}

export function validateChanges3DArray(
  ty: MapType3D,
  raw: unknown,
  maxLength?: number,
): ValidationResult<Change3D[]> {
  if (!Array.isArray(raw)) {
    return { ok: false, error: 'chs must be an array' };
  }
  if (maxLength !== undefined && raw.length > maxLength) {
    return { ok: false, error: `chs exceeds maximum batch length of ${maxLength}` };
  }
  const out: Change3D[] = [];
  for (let i = 0; i < raw.length; i++) {
    const res = validateChange3D(ty, raw[i]);
    if (!res.ok) {
      return { ok: false, error: `chs[${i}]: ${res.error}` };
    }
    out.push(res.value);
  }
  return { ok: true, value: out };
}

export function validateChanges3D(ty: MapType3D, raw: unknown): ValidationResult<Changes3D> {
  if (!isRecord(raw)) {
    return { ok: false, error: 'Changes3D document must be an object' };
  }
  if (raw.v !== CHANGES_3D_VERSION) {
    return { ok: false, error: `Unsupported Changes3D version: ${String(raw.v)}` };
  }
  const chs = validateChanges3DArray(ty, raw.chs);
  if (!chs.ok) {
    return chs;
  }
  if (typeof raw.incremental !== 'boolean' || typeof raw.resync !== 'boolean') {
    return { ok: false, error: 'Changes3D incremental and resync must be booleans' };
  }
  if (typeof raw.user !== 'string') {
    return { ok: false, error: 'Changes3D user must be a string' };
  }
  return {
    ok: true,
    value: {
      v: CHANGES_3D_VERSION,
      chs: chs.value,
      incremental: raw.incremental,
      resync: raw.resync,
      user: raw.user,
    },
  };
}
