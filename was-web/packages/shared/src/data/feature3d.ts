import {
  GridCoord3D,
  GridFace3D,
  coords3DEqual,
  coord3DString,
  face3DString,
  faces3DEqual,
  isValidVertexIndex3D,
} from './coord3d';
import { IMapOptions3D, MapType3D } from './map';
import { ISprite } from './sprite';

/**
 * Explicit face state stored in the 3D map state.
 * - `'solid'`: opaque wall or floor that blocks both sight and movement.
 * - `'absent'`: explicit hole overriding an implicit `defaultFloor` plane at `y = 0`.
 * (Extensible for future states such as `'translucent'`.)
 */
export type FaceKind3D = 'solid' | 'absent';

export interface IFace3D {
  position: GridFace3D;
  colour: number;
  kind: FaceKind3D;
}

export type TokenSize3D = 1 | 2 | 3 | 4;

export function isValidTokenSize3D(v: unknown): v is TokenSize3D {
  return v === 1 || v === 2 || v === 3 || v === 4;
}

/**
 * Discriminated 3D token anchor:
 * - Sizes `1` and `3` anchor at a cell (`kind: 'cell'`).
 * - Sizes `2` and `4` anchor at a canonical vertex (`kind: 'vertex'`), eliminating
 *   2D left/right handedness.
 */
export type CellTokenAnchor3D = {
  kind: 'cell';
  x: number;
  y: number;
  z: number;
};

export type VertexTokenAnchor3D = {
  kind: 'vertex';
  x: number;
  y: number;
  z: number;
  v: number;
};

export type TokenAnchor3D = CellTokenAnchor3D | VertexTokenAnchor3D;

export function tokenAnchor3DString(anchor: TokenAnchor3D): string {
  if (anchor.kind === 'cell') {
    return `c:${anchor.x},${anchor.y},${anchor.z}`;
  }
  return `v:${anchor.x},${anchor.y},${anchor.z}:${anchor.v}`;
}

export function tokenAnchors3DEqual(a: TokenAnchor3D, b: TokenAnchor3D | undefined): boolean {
  if (b === undefined || a.kind !== b.kind) {
    return false;
  }
  if (!coords3DEqual(a, b)) {
    return false;
  }
  if (a.kind === 'vertex' && b.kind === 'vertex') {
    return a.v === b.v;
  }
  return true;
}

/**
 * Returns true iff `anchor` is valid for `ty` and matches the required anchor
 * kind for `size` (`cell` for sizes 1 & 3; `vertex` for sizes 2 & 4).
 */
export function isValidTokenAnchorForSize3D(
  ty: MapType3D,
  size: TokenSize3D,
  anchor: TokenAnchor3D,
): boolean {
  if (!Number.isInteger(anchor.x) || !Number.isInteger(anchor.y) || !Number.isInteger(anchor.z)) {
    return false;
  }
  if (size === 1 || size === 3) {
    return anchor.kind === 'cell';
  }
  return anchor.kind === 'vertex' && isValidVertexIndex3D(ty, anchor.v);
}

/**
 * 3D token definition. No `outline` overlap layer — 3D tokens occupy a single
 * 3D cell grid and carry extensible `modelId` (glTF form) and `flags` fields.
 */
export interface IToken3D {
  id: string;
  anchor: TokenAnchor3D;
  colour: number;
  players: string[];
  size: TokenSize3D;
  text: string;
  note: string;
  noteVisibleToPlayers: boolean;
  characterId: string;
  sprites: ISprite[];
  modelId: string;
  flags: string[];
}

/**
 * Cell-pinned 3D map annotation (`GridCoord3D`).
 */
export interface IAnnotation3D {
  id: string;
  position: GridCoord3D;
  colour: number;
  text: string;
  visibleToPlayers: boolean;
}

/**
 * Side of a canonical face that a placed 3D light attaches to:
 * `+1` along the face's outward normal, `-1` opposite it.
 */
export type LightSide3D = 1 | -1;

export type LightAnchor3D = {
  face: GridFace3D;
  side: LightSide3D;
};

/**
 * Face-mounted 3D light source anchored to one side of a solid wall or floor.
 */
export interface ILight3D {
  position: LightAnchor3D;
  colour: number;
  radius: number;
}

export const DEFAULT_LIGHT_RADIUS_3D = 8;
export const MIN_LIGHT_RADIUS_3D = 1;
export const MAX_LIGHT_RADIUS_3D = 32;

export function isValidLightSide3D(v: unknown): v is LightSide3D {
  return v === 1 || v === -1;
}

export function lightAnchor3DString(anchor: LightAnchor3D): string {
  return `${face3DString(anchor.face)}:${anchor.side > 0 ? '+' : '-'}`;
}

export function lightAnchors3DEqual(a: LightAnchor3D, b: LightAnchor3D | undefined): boolean {
  return b !== undefined && a.side === b.side && faces3DEqual(a.face, b.face);
}

/**
 * Generic dictionary keyed by a 3D coordinate type (`GridCoord3D`, `GridFace3D`,
 * `TokenAnchor3D`, etc.).
 */
export interface IFeatureDictionary3D<K, F> extends Iterable<F> {
  readonly size: number;
  add(f: F): boolean;
  clear(): void;
  clone(): IFeatureDictionary3D<K, F>;
  forEach(fn: (f: F) => void): void;
  get(k: K): F | undefined;
  iterate(): Iterable<F>;
  remove(k: K): F | undefined;
}

export class FeatureDictionary3D<K, F extends { position: K }> implements IFeatureDictionary3D<K, F> {
  private readonly _toIndex: (coord: K) => string;
  private readonly _values: Map<string, F>;

  constructor(toIndex: (coord: K) => string, values?: Map<string, F> | undefined) {
    this._toIndex = toIndex;
    this._values = values !== undefined ? new Map<string, F>(values) : new Map<string, F>();
  }

  protected get values(): Map<string, F> {
    return this._values;
  }

  [Symbol.iterator](): Iterator<F> {
    return this.iterate();
  }

  get size(): number {
    return this._values.size;
  }

  add(f: F): boolean {
    const i = this._toIndex(f.position);
    if (this._values.has(i)) {
      return false;
    }
    this._values.set(i, f);
    return true;
  }

  clear(): void {
    this._values.clear();
  }

  clone(): IFeatureDictionary3D<K, F> {
    return new FeatureDictionary3D<K, F>(this._toIndex, this._values);
  }

  forEach(fn: (f: F) => void): void {
    this._values.forEach(fn);
  }

  get(k: K): F | undefined {
    return this._values.get(this._toIndex(k));
  }

  *iterate(): IterableIterator<F> {
    for (const v of this._values.values()) {
      yield v;
    }
  }

  remove(k: K): F | undefined {
    const i = this._toIndex(k);
    const value = this._values.get(i);
    if (value !== undefined) {
      this._values.delete(i);
      return value;
    }
    return undefined;
  }
}

/**
 * Returns true if `position` lies on the implicit infinite `Y = 0` default floor plane.
 */
export function isImplicitDefaultFloor3D(position: GridFace3D, options: IMapOptions3D): boolean {
  return options.defaultFloor && position.face === 'floor' && position.y === 0;
}

/**
 * Resolves the effective state of a canonical face taking `defaultFloor` into account:
 * - An explicit entry in `faces` always wins (`'solid'` or `'absent'`).
 * - Otherwise, `y = 0` `'floor'` faces are `'solid'` when `options.defaultFloor` is true.
 * - All other unset faces are `'absent'`.
 */
export function getEffectiveFaceKind3D(
  faces: IFeatureDictionary3D<GridFace3D, IFace3D>,
  position: GridFace3D,
  options: IMapOptions3D,
): FaceKind3D {
  const explicit = faces.get(position);
  if (explicit !== undefined) {
    return explicit.kind;
  }
  return isImplicitDefaultFloor3D(position, options) ? 'solid' : 'absent';
}

export function isFaceSolid3D(
  faces: IFeatureDictionary3D<GridFace3D, IFace3D>,
  position: GridFace3D,
  options: IMapOptions3D,
): boolean {
  return getEffectiveFaceKind3D(faces, position, options) === 'solid';
}

export function createAnnotation3DDictionary(): FeatureDictionary3D<GridCoord3D, IAnnotation3D> {
  return new FeatureDictionary3D<GridCoord3D, IAnnotation3D>(coord3DString);
}
