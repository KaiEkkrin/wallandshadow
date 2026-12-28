import {
  GridCoord3D,
  GridFace3D,
  coord3DString,
  face3DString,
} from './coord3d';
import {
  IToken3D,
  TokenAnchor3D,
  isValidTokenAnchorForSize3D,
  tokenAnchor3DString,
} from './feature3d';
import { MapType3D } from './map';
import {
  getTokenInteriorFaces3D,
  getTokenOccupiedCells3D,
} from './tokenGeometry3d';

export interface ITokenDictionary3D extends Iterable<IToken3D> {
  readonly size: number;

  add(token: IToken3D): boolean;
  at(cell: GridCoord3D): IToken3D | undefined;
  clear(): void;
  clone(): ITokenDictionary3D;
  enumerateInteriorFaces(token: IToken3D): Iterable<GridFace3D>;
  enumerateOccupiedCells(token: IToken3D): Iterable<GridCoord3D>;
  forEach(fn: (t: IToken3D) => void): void;
  get(anchor: TokenAnchor3D): IToken3D | undefined;
  hasInteriorFace(face: GridFace3D): boolean;
  iterate(): Iterable<IToken3D>;
  ofId(id: string): IToken3D | undefined;
  remove(anchor: TokenAnchor3D): IToken3D | undefined;
}

/**
 * Single-layer 3D token dictionary tracking tokens by anchor, by id, by
 * occupied 3D cell (`y..y+size-1`), and by interior wall/floor face.
 */
export class Tokens3D implements ITokenDictionary3D {
  private readonly _ty: MapType3D;
  private readonly _byAnchor: Map<string, IToken3D>;
  private readonly _byId: Map<string, IToken3D>;
  private readonly _byCell: Map<string, IToken3D>;
  private readonly _interiorFaces: Map<string, string>;

  constructor(
    ty: MapType3D,
    byAnchor?: Map<string, IToken3D>,
    byId?: Map<string, IToken3D>,
    byCell?: Map<string, IToken3D>,
    interiorFaces?: Map<string, string>,
  ) {
    this._ty = ty;
    this._byAnchor = byAnchor ? new Map(byAnchor) : new Map();
    this._byId = byId ? new Map(byId) : new Map();
    this._byCell = byCell ? new Map(byCell) : new Map();
    this._interiorFaces = interiorFaces ? new Map(interiorFaces) : new Map();
  }

  get size(): number {
    return this._byAnchor.size;
  }

  [Symbol.iterator](): Iterator<IToken3D> {
    return this.iterate();
  }

  add(token: IToken3D): boolean {
    if (!isValidTokenAnchorForSize3D(this._ty, token.size, token.anchor)) {
      return false;
    }

    const anchorKey = tokenAnchor3DString(token.anchor);
    if (this._byAnchor.has(anchorKey) || this._byId.has(token.id)) {
      return false;
    }

    const cells = getTokenOccupiedCells3D(this._ty, token.anchor, token.size);
    const cellKeys: string[] = [];
    for (const c of cells) {
      const ck = coord3DString(c);
      if (this._byCell.has(ck)) {
        return false;
      }
      cellKeys.push(ck);
    }

    const interiorFaces = getTokenInteriorFaces3D(this._ty, token.anchor, token.size);
    const faceKeys: string[] = [];
    for (const f of interiorFaces) {
      const fk = face3DString(f);
      if (this._interiorFaces.has(fk)) {
        return false;
      }
      faceKeys.push(fk);
    }

    this._byAnchor.set(anchorKey, token);
    this._byId.set(token.id, token);
    for (const ck of cellKeys) {
      this._byCell.set(ck, token);
    }
    for (const fk of faceKeys) {
      this._interiorFaces.set(fk, token.id);
    }

    return true;
  }

  at(cell: GridCoord3D): IToken3D | undefined {
    return this._byCell.get(coord3DString(cell));
  }

  clear(): void {
    this._byAnchor.clear();
    this._byId.clear();
    this._byCell.clear();
    this._interiorFaces.clear();
  }

  clone(): ITokenDictionary3D {
    return new Tokens3D(
      this._ty,
      this._byAnchor,
      this._byId,
      this._byCell,
      this._interiorFaces,
    );
  }

  enumerateInteriorFaces(token: IToken3D): Iterable<GridFace3D> {
    return getTokenInteriorFaces3D(this._ty, token.anchor, token.size);
  }

  enumerateOccupiedCells(token: IToken3D): Iterable<GridCoord3D> {
    return getTokenOccupiedCells3D(this._ty, token.anchor, token.size);
  }

  forEach(fn: (t: IToken3D) => void): void {
    this._byAnchor.forEach(fn);
  }

  get(anchor: TokenAnchor3D): IToken3D | undefined {
    return this._byAnchor.get(tokenAnchor3DString(anchor));
  }

  hasInteriorFace(face: GridFace3D): boolean {
    return this._interiorFaces.has(face3DString(face));
  }

  *iterate(): IterableIterator<IToken3D> {
    for (const token of this._byAnchor.values()) {
      yield token;
    }
  }

  ofId(id: string): IToken3D | undefined {
    return this._byId.get(id);
  }

  remove(anchor: TokenAnchor3D): IToken3D | undefined {
    const anchorKey = tokenAnchor3DString(anchor);
    const removed = this._byAnchor.get(anchorKey);
    if (removed === undefined) {
      return undefined;
    }

    this._byAnchor.delete(anchorKey);
    this._byId.delete(removed.id);
    for (const c of getTokenOccupiedCells3D(this._ty, removed.anchor, removed.size)) {
      this._byCell.delete(coord3DString(c));
    }
    for (const f of getTokenInteriorFaces3D(this._ty, removed.anchor, removed.size)) {
      this._interiorFaces.delete(face3DString(f));
    }

    return removed;
  }
}
