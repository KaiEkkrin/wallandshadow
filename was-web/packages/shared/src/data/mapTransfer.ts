import { Change, ChangeCategory, ChangeType } from './change';
import { validateChange } from './change2dValidation';
import { Change3D, validateChange3D } from './change3d';
import { createChangeTracker2D, trackChanges } from './changeTracking';
import { SimpleChangeTracker3D, trackChanges3D } from './changeTracking3d';
import {
  IMap,
  IMapOptions3D,
  MapType,
  MapType2D,
  MapType3D,
  defaultMapOptions3D,
  is3DMapType,
  isValidMapType,
  validateMapOptions3D,
} from './map';
import { IUserPolicy } from './policy';
import { ValidationResult, isBoundedString, isNonEmptyString, isRecord } from './validation';

export const MAP_EXPORT_FORMAT = 'wallandshadow-map' as const;
export const MAP_EXPORT_VERSION = 1 as const;

export const MAX_MAP_NAME_LENGTH = 30;
export const MAX_MAP_DESCRIPTION_LENGTH = 300;

export interface IMapExportMetadata {
  name: string;
  description: string;
  ty: MapType;
  ffa: boolean;
  enableGroupVision: boolean;
  options3d?: IMapOptions3D;
}

export interface IMapExportFile {
  format: typeof MAP_EXPORT_FORMAT;
  version: typeof MAP_EXPORT_VERSION;
  exportedAt: string;
  map: IMapExportMetadata;
  chs: Change[] | Change3D[];
}

/**
 * Strips adventure- and user-specific references (character tokens, map images,
 * token player assignments, and token sprites) from 2D map changes for portable export.
 * Does not mutate input objects.
 */
export function stripChangesForExport(chs: Change[]): { chs: Change[]; dropped: number } {
  const out: Change[] = [];
  let dropped = 0;

  for (const ch of chs) {
    if (ch.cat === ChangeCategory.Image) {
      dropped++;
      continue;
    }
    if (ch.cat === ChangeCategory.Token && ch.ty === ChangeType.Add) {
      if (ch.feature.characterId !== '') {
        dropped++;
        continue;
      }
      out.push({
        ...ch,
        feature: {
          ...ch.feature,
          players: [],
          sprites: [],
        },
      });
      continue;
    }
    out.push(ch);
  }

  return { chs: out, dropped };
}

/**
 * Strips adventure- and user-specific references (character tokens, token player
 * assignments, and token sprites) from 3D map changes for portable export while
 * preserving `modelId` and `flags`. Does not mutate input objects.
 */
export function stripChanges3DForExport(chs: Change3D[]): { chs: Change3D[]; dropped: number } {
  const out: Change3D[] = [];
  let dropped = 0;

  for (const ch of chs) {
    if (ch.kind === 'tokenAdd') {
      if (ch.feature.characterId !== '') {
        dropped++;
        continue;
      }
      out.push({
        ...ch,
        feature: {
          ...ch.feature,
          players: [],
          sprites: [],
          flags: [...ch.feature.flags],
        },
      });
      continue;
    }
    out.push(ch);
  }

  return { chs: out, dropped };
}

/**
 * Sanitises a map name into a portable `.was-map.json` export filename.
 */
export function mapExportFileName(name: string): string {
  const sanitised = name
    .replace(/[^A-Za-z0-9 _.-]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const base = sanitised.length > 0 ? sanitised : 'map';
  return `${base}.was-map.json`;
}

export type PreparedMapImport = {
  map: IMapExportMetadata;
  skipped: number;
} & (
  | { kind: '2d'; chs: Change[] }
  | { kind: '3d'; chs: Change3D[] }
);

type ValidatedImportMetadata =
  | { kind: '2d'; ty: MapType2D; metadata: IMapExportMetadata }
  | { kind: '3d'; ty: MapType3D; options3d: IMapOptions3D; metadata: IMapExportMetadata };

function validateImportMetadata(rawMap: unknown): ValidationResult<ValidatedImportMetadata> {
  if (!isRecord(rawMap)) {
    return { ok: false, error: 'Map metadata must be an object' };
  }
  if (!isNonEmptyString(rawMap.name, MAX_MAP_NAME_LENGTH)) {
    return { ok: false, error: `Map name must be a non-empty string of at most ${MAX_MAP_NAME_LENGTH} characters` };
  }
  if (!isBoundedString(rawMap.description, MAX_MAP_DESCRIPTION_LENGTH)) {
    return { ok: false, error: `Map description must be a string of at most ${MAX_MAP_DESCRIPTION_LENGTH} characters` };
  }
  if (!isValidMapType(rawMap.ty)) {
    return { ok: false, error: 'Invalid map type' };
  }
  if (typeof rawMap.ffa !== 'boolean') {
    return { ok: false, error: 'Map ffa must be a boolean' };
  }
  if (typeof rawMap.enableGroupVision !== 'boolean') {
    return { ok: false, error: 'Map enableGroupVision must be a boolean' };
  }

  if (is3DMapType(rawMap.ty)) {
    let options3d: IMapOptions3D;
    if (rawMap.options3d === undefined) {
      options3d = { ...defaultMapOptions3D };
    } else {
      const parsed = validateMapOptions3D(rawMap.options3d);
      if (parsed === null) {
        return { ok: false, error: 'Invalid options3d' };
      }
      options3d = parsed;
    }
    return {
      ok: true,
      value: {
        kind: '3d',
        ty: rawMap.ty,
        options3d,
        metadata: {
          name: rawMap.name,
          description: rawMap.description,
          ty: rawMap.ty,
          ffa: rawMap.ffa,
          enableGroupVision: rawMap.enableGroupVision,
          options3d,
        },
      },
    };
  }

  if (rawMap.options3d !== undefined) {
    return { ok: false, error: 'options3d is only valid for 3D maps' };
  }

  return {
    ok: true,
    value: {
      kind: '2d',
      ty: rawMap.ty,
      metadata: {
        name: rawMap.name,
        description: rawMap.description,
        ty: rawMap.ty,
        ffa: rawMap.ffa,
        enableGroupVision: rawMap.enableGroupVision,
      },
    },
  };
}

function prepare2DImport(
  rawChs: unknown[],
  meta: Extract<ValidatedImportMetadata, { kind: '2d' }>,
  userPolicy: IUserPolicy,
  owner: string,
): PreparedMapImport {
  let skipped = 0;
  const adds: Change[] = [];

  for (const item of rawChs) {
    const validated = validateChange(meta.ty, item);
    if (!validated.ok || validated.value.ty !== ChangeType.Add) {
      skipped++;
      continue;
    }
    adds.push(validated.value);
  }

  const stripped = stripChangesForExport(adds);
  skipped += stripped.dropped;

  const baseLayer: Change[] = [];
  const tokenLayer: Change[] = [];
  const noteLayer: Change[] = [];

  for (const ch of stripped.chs) {
    switch (ch.cat) {
      case ChangeCategory.Wall:
      case ChangeCategory.Area:
      case ChangeCategory.PlayerArea:
        baseLayer.push(ch);
        break;
      case ChangeCategory.Token:
        tokenLayer.push(ch);
        break;
      case ChangeCategory.Note:
        noteLayer.push(ch);
        break;
      case ChangeCategory.Image:
      case ChangeCategory.Undefined:
        skipped++;
        break;
      default: {
        const exhaustive: never = ch;
        void exhaustive;
        skipped++;
        break;
      }
    }
  }

  const { tracker } = createChangeTracker2D(meta.ty, userPolicy);
  const map: IMap = {
    adventureName: '',
    name: meta.metadata.name,
    description: meta.metadata.description,
    owner,
    ty: meta.ty,
    ffa: false,
    enableGroupVision: meta.metadata.enableGroupVision,
    imagePath: '',
  };

  for (const ch of [...baseLayer, ...tokenLayer, ...noteLayer]) {
    if (!trackChanges(map, tracker, [ch], owner)) {
      skipped++;
    }
  }

  return {
    kind: '2d',
    map: meta.metadata,
    skipped,
    chs: tracker.getConsolidated(),
  };
}

function prepare3DImport(
  rawChs: unknown[],
  meta: Extract<ValidatedImportMetadata, { kind: '3d' }>,
  userPolicy: IUserPolicy,
  owner: string,
): PreparedMapImport {
  let skipped = 0;
  const adds: Change3D[] = [];

  for (const item of rawChs) {
    const validated = validateChange3D(meta.ty, item);
    if (!validated.ok) {
      skipped++;
      continue;
    }
    switch (validated.value.kind) {
      case 'faceAdd':
      case 'tokenAdd':
      case 'noteAdd':
      case 'lightAdd':
        adds.push(validated.value);
        break;
      case 'faceRemove':
      case 'tokenRemove':
      case 'tokenMove':
      case 'noteRemove':
      case 'lightRemove':
        skipped++;
        break;
      default: {
        const exhaustive: never = validated.value;
        void exhaustive;
        skipped++;
        break;
      }
    }
  }

  const stripped = stripChanges3DForExport(adds);
  skipped += stripped.dropped;

  const absentFaces: Change3D[] = [];
  const solidFaces: Change3D[] = [];
  const tokens: Change3D[] = [];
  const notes: Change3D[] = [];
  const lights: Change3D[] = [];

  for (const ch of stripped.chs) {
    switch (ch.kind) {
      case 'faceAdd':
        if (ch.feature.kind === 'absent') {
          absentFaces.push(ch);
        } else {
          solidFaces.push(ch);
        }
        break;
      case 'tokenAdd':
        tokens.push(ch);
        break;
      case 'noteAdd':
        notes.push(ch);
        break;
      case 'lightAdd':
        lights.push(ch);
        break;
      case 'faceRemove':
      case 'tokenRemove':
      case 'tokenMove':
      case 'noteRemove':
      case 'lightRemove':
        skipped++;
        break;
      default: {
        const exhaustive: never = ch;
        void exhaustive;
        skipped++;
        break;
      }
    }
  }

  const tracker = new SimpleChangeTracker3D(meta.ty, meta.options3d, userPolicy);
  const map: IMap = {
    adventureName: '',
    name: meta.metadata.name,
    description: meta.metadata.description,
    owner,
    ty: meta.ty,
    ffa: false,
    enableGroupVision: meta.metadata.enableGroupVision,
    imagePath: '',
    options3d: meta.options3d,
  };

  for (const ch of [...absentFaces, ...solidFaces, ...tokens, ...notes, ...lights]) {
    if (!trackChanges3D(map, tracker, [ch], owner)) {
      skipped++;
    }
  }

  return {
    kind: '3d',
    map: meta.metadata,
    skipped,
    chs: tracker.getConsolidated(),
  };
}

/**
 * Validates an untrusted map export file and replays its surviving add changes
 * in conflict-safe layer order against a fresh tracker. Returns `ok: false` only
 * for whole-file rejections; invalid, non-add, stripped, or conflicting items
 * are skipped and counted in `skipped`.
 */
export function prepareMapImport(
  raw: unknown,
  userPolicy: IUserPolicy,
  owner: string,
): ValidationResult<PreparedMapImport> {
  if (!isRecord(raw)) {
    return { ok: false, error: 'Map export file must be an object' };
  }
  if (raw.format !== MAP_EXPORT_FORMAT) {
    return { ok: false, error: `Unsupported map export format: ${String(raw.format)}` };
  }
  if (raw.version !== MAP_EXPORT_VERSION) {
    return { ok: false, error: `Unsupported map export version: ${String(raw.version)}` };
  }

  const meta = validateImportMetadata(raw.map);
  if (!meta.ok) {
    return meta;
  }

  if (!Array.isArray(raw.chs)) {
    return { ok: false, error: 'Map export chs must be an array' };
  }
  if (raw.chs.length > userPolicy.objects) {
    return { ok: false, error: `Map export exceeds object limit of ${userPolicy.objects}` };
  }

  if (meta.value.kind === '2d') {
    return { ok: true, value: prepare2DImport(raw.chs, meta.value, userPolicy, owner) };
  }
  return { ok: true, value: prepare3DImport(raw.chs, meta.value, userPolicy, owner) };
}
