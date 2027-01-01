import { Change, ChangeCategory, ChangeType } from './change';
import { Change3D } from './change3d';
import { IMapOptions3D, MapType } from './map';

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
