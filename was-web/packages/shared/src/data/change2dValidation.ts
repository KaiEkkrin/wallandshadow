import { IAnnotation } from './annotation';
import { Change, ChangeCategory, ChangeType } from './change';
import { GridCoord, GridEdge, GridVertex } from './coord';
import { IFeature, IToken, StripedArea, TokenSize } from './feature';
import { Anchor, IMapImage, MapImageRotation } from './image';
import { MapType, MapType2D, createTokenSizes } from './map';
import { ISprite } from './sprite';
import {
  MAX_ID_LENGTH,
  MAX_NOTE_LENGTH,
  MAX_PLAYERS,
  MAX_SPRITES,
  ValidationResult,
  isBoundedString,
  isNonEmptyString,
  isNonNegativeColour,
  isRecord,
  isSafeIntCoord,
  normalizeZero,
  validateSprite,
} from './validation';

const MAX_TOKEN_TEXT_LENGTH_2D = 3;
const MAX_IMAGE_FIELD_LENGTH = 512;

function validateGridCoord(raw: unknown): ValidationResult<GridCoord> {
  if (!isRecord(raw)) {
    return { ok: false, error: 'GridCoord must be an object' };
  }
  if (!isSafeIntCoord(raw.x) || !isSafeIntCoord(raw.y)) {
    return { ok: false, error: 'GridCoord x, y must be bounded integers' };
  }
  return {
    ok: true,
    value: {
      x: normalizeZero(raw.x),
      y: normalizeZero(raw.y),
    },
  };
}

function validateGridEdge(ty: MapType2D, raw: unknown): ValidationResult<GridEdge> {
  const coord = validateGridCoord(raw);
  if (!coord.ok) {
    return coord;
  }
  // isRecord already verified inside validateGridCoord, re-narrow cleanly
  if (!isRecord(raw)) {
    return { ok: false, error: 'GridEdge must be an object' };
  }
  const maxEdge = ty === MapType.Hex ? 2 : 1;
  if (
    typeof raw.edge !== 'number' ||
    !Number.isInteger(raw.edge) ||
    raw.edge < 0 ||
    raw.edge > maxEdge
  ) {
    return { ok: false, error: `GridEdge edge must be an integer in 0..${maxEdge} for ${ty}` };
  }
  return {
    ok: true,
    value: {
      ...coord.value,
      edge: normalizeZero(raw.edge),
    },
  };
}

function validateGridVertex(ty: MapType2D, raw: unknown): ValidationResult<GridVertex> {
  const coord = validateGridCoord(raw);
  if (!coord.ok) {
    return coord;
  }
  if (!isRecord(raw)) {
    return { ok: false, error: 'GridVertex must be an object' };
  }
  const maxVertex = ty === MapType.Hex ? 1 : 0;
  if (
    typeof raw.vertex !== 'number' ||
    !Number.isInteger(raw.vertex) ||
    raw.vertex < 0 ||
    raw.vertex > maxVertex
  ) {
    return { ok: false, error: `GridVertex vertex must be an integer in 0..${maxVertex} for ${ty}` };
  }
  return {
    ok: true,
    value: {
      ...coord.value,
      vertex: normalizeZero(raw.vertex),
    },
  };
}

function validateStripedArea(raw: unknown): ValidationResult<StripedArea> {
  if (!isRecord(raw)) {
    return { ok: false, error: 'Area feature must be an object' };
  }
  const position = validateGridCoord(raw.position);
  if (!position.ok) {
    return position;
  }
  if (!isNonNegativeColour(raw.colour)) {
    return { ok: false, error: 'Area colour must be a bounded non-negative integer' };
  }
  if (!isNonNegativeColour(raw.stripe)) {
    return { ok: false, error: 'Area stripe must be a bounded non-negative integer' };
  }
  return {
    ok: true,
    value: {
      position: position.value,
      colour: raw.colour,
      stripe: raw.stripe,
    },
  };
}

function validateWallFeature(ty: MapType2D, raw: unknown): ValidationResult<IFeature<GridEdge>> {
  if (!isRecord(raw)) {
    return { ok: false, error: 'Wall feature must be an object' };
  }
  const position = validateGridEdge(ty, raw.position);
  if (!position.ok) {
    return position;
  }
  if (!isNonNegativeColour(raw.colour)) {
    return { ok: false, error: 'Wall colour must be a bounded non-negative integer' };
  }
  return {
    ok: true,
    value: {
      position: position.value,
      colour: raw.colour,
    },
  };
}

function isValidTokenSize2D(ty: MapType2D, v: unknown): v is TokenSize {
  if (typeof v !== 'string') {
    return false;
  }
  return createTokenSizes(ty).some((s) => s === v);
}

function validateToken(ty: MapType2D, raw: unknown): ValidationResult<IToken> {
  if (!isRecord(raw)) {
    return { ok: false, error: 'Token feature must be an object' };
  }
  if (!isNonEmptyString(raw.id, MAX_ID_LENGTH)) {
    return { ok: false, error: 'Token id must be a non-empty string' };
  }
  const position = validateGridCoord(raw.position);
  if (!position.ok) {
    return position;
  }
  if (!isNonNegativeColour(raw.colour)) {
    return { ok: false, error: 'Token colour must be a bounded non-negative integer' };
  }
  if (!isValidTokenSize2D(ty, raw.size)) {
    return { ok: false, error: `Invalid Token size for ${ty}` };
  }
  if (!isBoundedString(raw.text, MAX_TOKEN_TEXT_LENGTH_2D)) {
    return { ok: false, error: `Token text must be a string of at most ${MAX_TOKEN_TEXT_LENGTH_2D} characters` };
  }
  if (!isBoundedString(raw.note, MAX_NOTE_LENGTH)) {
    return { ok: false, error: 'Token note must be a bounded string' };
  }
  if (typeof raw.noteVisibleToPlayers !== 'boolean') {
    return { ok: false, error: 'Token noteVisibleToPlayers must be a boolean' };
  }
  if (!isBoundedString(raw.characterId, MAX_ID_LENGTH)) {
    return { ok: false, error: 'Token characterId must be a bounded string' };
  }
  if (typeof raw.outline !== 'boolean') {
    return { ok: false, error: 'Token outline must be a boolean' };
  }
  if (!Array.isArray(raw.players) || raw.players.length > MAX_PLAYERS) {
    return { ok: false, error: 'Token players must be a bounded array' };
  }
  const players: string[] = [];
  for (const p of raw.players) {
    if (!isNonEmptyString(p, MAX_ID_LENGTH)) {
      return { ok: false, error: 'Token player entries must be non-empty strings' };
    }
    players.push(p);
  }
  if (!Array.isArray(raw.sprites) || raw.sprites.length > MAX_SPRITES) {
    return { ok: false, error: 'Token sprites must be a bounded array' };
  }
  const sprites: ISprite[] = [];
  for (const s of raw.sprites) {
    const validatedSprite = validateSprite(s);
    if (!validatedSprite.ok) {
      return validatedSprite;
    }
    sprites.push(validatedSprite.value);
  }
  return {
    ok: true,
    value: {
      id: raw.id,
      position: position.value,
      colour: raw.colour,
      players,
      size: raw.size,
      text: raw.text,
      note: raw.note,
      noteVisibleToPlayers: raw.noteVisibleToPlayers,
      characterId: raw.characterId,
      sprites,
      outline: raw.outline,
    },
  };
}

function validateAnnotation(raw: unknown): ValidationResult<IAnnotation> {
  if (!isRecord(raw)) {
    return { ok: false, error: 'Note feature must be an object' };
  }
  if (!isNonEmptyString(raw.id, MAX_ID_LENGTH)) {
    return { ok: false, error: 'Note id must be a non-empty string' };
  }
  const position = validateGridCoord(raw.position);
  if (!position.ok) {
    return position;
  }
  if (!isNonNegativeColour(raw.colour)) {
    return { ok: false, error: 'Note colour must be a bounded non-negative integer' };
  }
  if (!isBoundedString(raw.text, MAX_NOTE_LENGTH)) {
    return { ok: false, error: 'Note text must be a bounded string' };
  }
  if (typeof raw.visibleToPlayers !== 'boolean') {
    return { ok: false, error: 'Note visibleToPlayers must be a boolean' };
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

function isValidRotation(v: unknown): v is MapImageRotation {
  return v === '0' || v === '90' || v === '180' || v === '270';
}

function validateAnchor(ty: MapType2D, raw: unknown): ValidationResult<Anchor> {
  if (!isRecord(raw)) {
    return { ok: false, error: 'Anchor must be an object' };
  }
  switch (raw.anchorType) {
    case 'none':
      return { ok: true, value: { anchorType: 'none' } };
    case 'pixel': {
      if (
        typeof raw.x !== 'number' ||
        !Number.isFinite(raw.x) ||
        typeof raw.y !== 'number' ||
        !Number.isFinite(raw.y)
      ) {
        return { ok: false, error: 'PixelAnchor x, y must be finite numbers' };
      }
      return {
        ok: true,
        value: {
          anchorType: 'pixel',
          x: normalizeZero(raw.x),
          y: normalizeZero(raw.y),
        },
      };
    }
    case 'vertex': {
      const position = validateGridVertex(ty, raw.position);
      if (!position.ok) {
        return position;
      }
      return {
        ok: true,
        value: {
          anchorType: 'vertex',
          position: position.value,
        },
      };
    }
    default:
      return { ok: false, error: `Invalid anchorType: ${String(raw.anchorType)}` };
  }
}

function validateMapImage(ty: MapType2D, raw: unknown): ValidationResult<IMapImage> {
  if (!isRecord(raw)) {
    return { ok: false, error: 'Image feature must be an object' };
  }
  if (!isNonEmptyString(raw.id, MAX_ID_LENGTH)) {
    return { ok: false, error: 'Image id must be a non-empty string' };
  }
  if (!isRecord(raw.image)) {
    return { ok: false, error: 'Image image must be an object' };
  }
  if (
    !isBoundedString(raw.image.name, MAX_IMAGE_FIELD_LENGTH) ||
    !isBoundedString(raw.image.path, MAX_IMAGE_FIELD_LENGTH)
  ) {
    return { ok: false, error: 'Image name and path must be bounded strings' };
  }
  if (!isValidRotation(raw.rotation)) {
    return { ok: false, error: 'Image rotation must be "0", "90", "180", or "270"' };
  }
  const start = validateAnchor(ty, raw.start);
  if (!start.ok) {
    return start;
  }
  const end = validateAnchor(ty, raw.end);
  if (!end.ok) {
    return end;
  }
  return {
    ok: true,
    value: {
      id: raw.id,
      image: {
        name: raw.image.name,
        path: raw.image.path,
      },
      rotation: raw.rotation,
      start: start.value,
      end: end.value,
    },
  };
}

/**
 * Validates an untrusted 2D map change object against the target 2D map geometry
 * (`MapType.Hex` or `MapType.Square`), reconstructing a fresh object with unknown
 * fields stripped. Never throws.
 */
export function validateChange(ty: MapType2D, raw: unknown): ValidationResult<Change> {
  if (!isRecord(raw)) {
    return { ok: false, error: 'Change must be an object' };
  }

  switch (raw.cat) {
    case ChangeCategory.Undefined: {
      if (raw.ty === ChangeType.Add) {
        return { ok: true, value: { ty: ChangeType.Add, cat: ChangeCategory.Undefined } };
      }
      return { ok: false, error: `Unsupported Undefined change ty: ${String(raw.ty)}` };
    }

    case ChangeCategory.Area:
    case ChangeCategory.PlayerArea: {
      const cat = raw.cat;
      if (raw.ty === ChangeType.Add) {
        const feature = validateStripedArea(raw.feature);
        if (!feature.ok) return feature;
        return { ok: true, value: { ty: ChangeType.Add, cat, feature: feature.value } };
      }
      if (raw.ty === ChangeType.Remove) {
        const position = validateGridCoord(raw.position);
        if (!position.ok) return position;
        return { ok: true, value: { ty: ChangeType.Remove, cat, position: position.value } };
      }
      return { ok: false, error: `Unsupported Area change ty: ${String(raw.ty)}` };
    }

    case ChangeCategory.Wall: {
      if (raw.ty === ChangeType.Add) {
        const feature = validateWallFeature(ty, raw.feature);
        if (!feature.ok) return feature;
        return { ok: true, value: { ty: ChangeType.Add, cat: ChangeCategory.Wall, feature: feature.value } };
      }
      if (raw.ty === ChangeType.Remove) {
        const position = validateGridEdge(ty, raw.position);
        if (!position.ok) return position;
        return { ok: true, value: { ty: ChangeType.Remove, cat: ChangeCategory.Wall, position: position.value } };
      }
      return { ok: false, error: `Unsupported Wall change ty: ${String(raw.ty)}` };
    }

    case ChangeCategory.Token: {
      if (raw.ty === ChangeType.Add) {
        const feature = validateToken(ty, raw.feature);
        if (!feature.ok) return feature;
        return { ok: true, value: { ty: ChangeType.Add, cat: ChangeCategory.Token, feature: feature.value } };
      }
      if (raw.ty === ChangeType.Move) {
        if (!isNonEmptyString(raw.tokenId, MAX_ID_LENGTH)) {
          return { ok: false, error: 'TokenMove tokenId must be a non-empty string' };
        }
        const oldPosition = validateGridCoord(raw.oldPosition);
        if (!oldPosition.ok) return oldPosition;
        const newPosition = validateGridCoord(raw.newPosition);
        if (!newPosition.ok) return newPosition;
        return {
          ok: true,
          value: {
            ty: ChangeType.Move,
            cat: ChangeCategory.Token,
            oldPosition: oldPosition.value,
            newPosition: newPosition.value,
            tokenId: raw.tokenId,
          },
        };
      }
      if (raw.ty === ChangeType.Remove) {
        if (!isNonEmptyString(raw.tokenId, MAX_ID_LENGTH)) {
          return { ok: false, error: 'TokenRemove tokenId must be a non-empty string' };
        }
        const position = validateGridCoord(raw.position);
        if (!position.ok) return position;
        return {
          ok: true,
          value: {
            ty: ChangeType.Remove,
            cat: ChangeCategory.Token,
            position: position.value,
            tokenId: raw.tokenId,
          },
        };
      }
      return { ok: false, error: `Unsupported Token change ty: ${String(raw.ty)}` };
    }

    case ChangeCategory.Note: {
      if (raw.ty === ChangeType.Add) {
        const feature = validateAnnotation(raw.feature);
        if (!feature.ok) return feature;
        return { ok: true, value: { ty: ChangeType.Add, cat: ChangeCategory.Note, feature: feature.value } };
      }
      if (raw.ty === ChangeType.Remove) {
        const position = validateGridCoord(raw.position);
        if (!position.ok) return position;
        return { ok: true, value: { ty: ChangeType.Remove, cat: ChangeCategory.Note, position: position.value } };
      }
      return { ok: false, error: `Unsupported Note change ty: ${String(raw.ty)}` };
    }

    case ChangeCategory.Image: {
      if (raw.ty === ChangeType.Add) {
        const feature = validateMapImage(ty, raw.feature);
        if (!feature.ok) return feature;
        return { ok: true, value: { ty: ChangeType.Add, cat: ChangeCategory.Image, feature: feature.value } };
      }
      if (raw.ty === ChangeType.Remove) {
        if (!isNonEmptyString(raw.id, MAX_ID_LENGTH)) {
          return { ok: false, error: 'ImageRemove id must be a non-empty string' };
        }
        return { ok: true, value: { ty: ChangeType.Remove, cat: ChangeCategory.Image, id: raw.id } };
      }
      return { ok: false, error: `Unsupported Image change ty: ${String(raw.ty)}` };
    }

    default:
      return { ok: false, error: `Unsupported ChangeCategory: ${String(raw.cat)}` };
  }
}
