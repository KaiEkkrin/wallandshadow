import { IMapSummary } from "./adventure";
import { TokenSize } from "./feature";

export const MAP_CONTAINER_CLASS = "Map-container";

export enum MapType {
  Hex = "hex",
  Square = "square",
  Hex3D = "hex3d",
  Square3D = "square3d",
}

export type MapType2D = MapType.Hex | MapType.Square;
export type MapType3D = MapType.Hex3D | MapType.Square3D;

export function is3DMapType(ty: MapType | string): ty is MapType3D {
  return ty === MapType.Square3D || ty === MapType.Hex3D;
}

export function isValidMapType(ty: unknown): ty is MapType {
  return (
    ty === MapType.Hex ||
    ty === MapType.Square ||
    ty === MapType.Hex3D ||
    ty === MapType.Square3D
  );
}

// Extensible 3D map options persisted as JSONB on `maps.options_3d` (NULL for 2D maps).
// Future phases may add fields here (e.g. default-plane presets, zero-ambient mode)
// without breaking existing rows.
export interface IMapOptions3D {
  defaultFloor: boolean;
}

export const defaultMapOptions3D: IMapOptions3D = {
  defaultFloor: true,
};

/**
 * Validates untrusted 3D map options at an API boundary.
 * Strips unknown fields, defaults omitted `defaultFloor` to `true`, and returns
 * `null` if the input is not a plain object or has invalid field types.
 */
export function validateMapOptions3D(raw: unknown): IMapOptions3D | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const o = raw as Record<string, unknown>;
  let defaultFloor = defaultMapOptions3D.defaultFloor;
  if ('defaultFloor' in o && o.defaultFloor !== undefined) {
    if (typeof o.defaultFloor !== 'boolean') {
      return null;
    }
    defaultFloor = o.defaultFloor;
  }
  return { defaultFloor };
}

/**
 * Validates a partial 3D map options patch (for PATCH /maps/:id).
 * Returns `null` if the input is malformed or any supplied field has the wrong type.
 */
export function validateMapOptions3DPatch(raw: unknown): Partial<IMapOptions3D> | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const o = raw as Record<string, unknown>;
  const patch: Partial<IMapOptions3D> = {};
  if ('defaultFloor' in o && o.defaultFloor !== undefined) {
    if (typeof o.defaultFloor !== 'boolean') {
      return null;
    }
    patch.defaultFloor = o.defaultFloor;
  }
  return patch;
}

/**
 * Normalises persisted/optional 3D map options into a complete `IMapOptions3D`,
 * falling back to `defaultMapOptions3D` for null/undefined values.
 */
export function normalizeMapOptions3D(raw: unknown): IMapOptions3D {
  if (raw === null || raw === undefined) {
    return { ...defaultMapOptions3D };
  }
  return validateMapOptions3D(raw) ?? { ...defaultMapOptions3D };
}

export function createTokenSizes(ty: MapType): TokenSize[] {
  return ty === MapType.Hex ? [
    '1',
    '2 (left)',
    '2 (right)',
    '3',
    '4 (left)',
    '4 (right)'
  ] : [
    '1',
    '2',
    '3',
    '4'
  ];
}

export interface IMap {
  adventureName: string;
  name: string;
  description: string;
  owner: string; // to check whether we can consolidate
  ty: MapType;
  ffa: boolean;
  enableGroupVision: boolean;
  imagePath: string;
  options3d?: IMapOptions3D;
}

export function summariseMap(adventureId: string, mapId: string, m: IMap): IMapSummary {
  return {
    adventureId: adventureId,
    id: mapId,
    name: m.name,
    description: m.description,
    ty: m.ty,
    imagePath: m.imagePath
  };
}