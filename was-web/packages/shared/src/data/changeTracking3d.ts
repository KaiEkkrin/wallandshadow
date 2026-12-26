import { v7 as uuidv7 } from 'uuid';
import {
  Change3D,
  Face3DAdd,
  Face3DRemove,
  Note3DAdd,
  Note3DRemove,
  Token3DAdd,
  Token3DMove,
  Token3DRemove,
  createFace3DAdd,
  createNote3DAdd,
  createToken3DAdd,
} from './change3d';
import {
  GridCoord3D,
  GridFace3D,
  coord3DString,
  face3DString,
  isValidFaceChannel3D,
} from './coord3d';
import {
  FeatureDictionary3D,
  IAnnotation3D,
  IFace3D,
  IFeatureDictionary3D,
  IToken3D,
  TokenAnchor3D,
  isFaceSolid3D,
  isImplicitDefaultFloor3D,
  isValidTokenAnchorForSize3D,
} from './feature3d';
import { IMap, IMapOptions3D, MapType3D, defaultMapOptions3D } from './map';
import { IUserPolicy } from './policy';
import { ITokenDictionary3D, Tokens3D } from './tokens3d';

export interface IChangeTracker3D {
  readonly objectCount: number;

  faceAdd: (feature: IFace3D) => boolean;
  faceRemove: (position: GridFace3D) => IFace3D | undefined;
  tokenAdd: (map: IMap, user: string, feature: IToken3D, oldAnchor: TokenAnchor3D | undefined) => boolean;
  tokenRemove: (map: IMap, user: string, anchor: TokenAnchor3D, tokenId: string) => IToken3D | undefined;
  noteAdd: (feature: IAnnotation3D) => boolean;
  noteRemove: (position: GridCoord3D) => IAnnotation3D | undefined;

  changesApplied(): void;
  changesAborted(): void;

  getConsolidated: () => Change3D[];
}

export class SimpleChangeTracker3D implements IChangeTracker3D {
  private readonly _ty: MapType3D;
  private readonly _options: IMapOptions3D;
  private readonly _faces: IFeatureDictionary3D<GridFace3D, IFace3D>;
  private readonly _tokens: ITokenDictionary3D;
  private readonly _notes: IFeatureDictionary3D<GridCoord3D, IAnnotation3D>;
  private readonly _userPolicy: IUserPolicy | undefined;

  private _objectCount = 0;

  constructor(
    ty: MapType3D,
    options?: IMapOptions3D | undefined,
    userPolicy?: IUserPolicy | undefined,
    faces?: IFeatureDictionary3D<GridFace3D, IFace3D>,
    tokens?: ITokenDictionary3D,
    notes?: IFeatureDictionary3D<GridCoord3D, IAnnotation3D>,
  ) {
    this._ty = ty;
    this._options = options ?? defaultMapOptions3D;
    this._faces = faces ?? new FeatureDictionary3D<GridFace3D, IFace3D>(face3DString);
    this._tokens = tokens ?? new Tokens3D(ty);
    this._notes = notes ?? new FeatureDictionary3D<GridCoord3D, IAnnotation3D>(coord3DString);
    this._userPolicy = userPolicy;
  }

  get objectCount(): number {
    return this._objectCount;
  }

  get faces(): IFeatureDictionary3D<GridFace3D, IFace3D> {
    return this._faces;
  }

  get tokens(): ITokenDictionary3D {
    return this._tokens;
  }

  get notes(): IFeatureDictionary3D<GridCoord3D, IAnnotation3D> {
    return this._notes;
  }

  get options(): IMapOptions3D {
    return this._options;
  }

  isFaceSolid(position: GridFace3D): boolean {
    return isFaceSolid3D(this._faces, position, this._options);
  }

  private policyAdd<F>(doAdd: () => boolean, doRemove: () => F | undefined): boolean {
    const added = doAdd();
    if (added) {
      ++this._objectCount;
      if (this._userPolicy !== undefined && this._objectCount > this._userPolicy.objects) {
        this.policyRemove(doRemove);
        return false;
      }
    }
    return added;
  }

  private policyRemove<F>(doRemove: () => F | undefined): F | undefined {
    const removed = doRemove();
    if (removed !== undefined) {
      --this._objectCount;
    }
    return removed;
  }

  clear(): void {
    this._faces.clear();
    this._tokens.clear();
    this._notes.clear();
    this._objectCount = 0;
  }

  faceAdd(feature: IFace3D): boolean {
    if (!isValidFaceChannel3D(this._ty, feature.position.face)) {
      return false;
    }

    if (feature.kind === 'absent') {
      // Explicit hole overrides are only meaningful on the implicit default Y=0 floor.
      if (!isImplicitDefaultFloor3D(feature.position, this._options)) {
        return false;
      }
    } else {
      // A solid wall or floor cannot slice through an existing token's 3D footprint.
      if (this._tokens.hasInteriorFace(feature.position)) {
        return false;
      }
    }

    return this.policyAdd(
      () => this._faces.add(feature),
      () => this._faces.remove(feature.position),
    );
  }

  faceRemove(position: GridFace3D): IFace3D | undefined {
    if (!isValidFaceChannel3D(this._ty, position.face)) {
      return undefined;
    }

    const existing = this._faces.get(position);
    if (existing === undefined) {
      return undefined;
    }

    // Removing an explicit 'absent' hole on the default Y=0 floor makes that face
    // solid again — reject if a tall token currently spans vertically through it.
    if (
      existing.kind === 'absent' &&
      isImplicitDefaultFloor3D(position, this._options) &&
      this._tokens.hasInteriorFace(position)
    ) {
      return undefined;
    }

    return this.policyRemove(() => this._faces.remove(position));
  }

  tokenAdd(
    _map: IMap,
    _user: string,
    feature: IToken3D,
    _oldAnchor: TokenAnchor3D | undefined,
  ): boolean {
    if (!isValidTokenAnchorForSize3D(this._ty, feature.size, feature.anchor)) {
      return false;
    }

    // Reject if any interior vertical wall OR interior horizontal floor/ceiling
    // (including the implicit Y=0 default floor) slices through the token's 3D volume.
    for (const face of this._tokens.enumerateInteriorFaces(feature)) {
      if (this.isFaceSolid(face)) {
        return false;
      }
    }

    return this.policyAdd(
      () => this._tokens.add(feature),
      () => this._tokens.remove(feature.anchor),
    );
  }

  tokenRemove(
    _map: IMap,
    _user: string,
    anchor: TokenAnchor3D,
    tokenId: string,
  ): IToken3D | undefined {
    const existing = this._tokens.get(anchor);
    if (existing === undefined || existing.id !== tokenId) {
      return undefined;
    }
    return this.policyRemove(() => this._tokens.remove(anchor));
  }

  noteAdd(feature: IAnnotation3D): boolean {
    return this.policyAdd(
      () => this._notes.add(feature),
      () => this._notes.remove(feature.position),
    );
  }

  noteRemove(position: GridCoord3D): IAnnotation3D | undefined {
    return this.policyRemove(() => this._notes.remove(position));
  }

  changesApplied(): void {
    return;
  }

  changesAborted(): void {
    return;
  }

  /**
   * Produces a minimal consolidated list of `Change3D` entries that reproduces
   * the current state. Emits faces FIRST (so Y=0 `absent` holes are applied
   * before tokens spanning vertically through them), then tokens, then notes.
   */
  getConsolidated(): Change3D[] {
    const all: Change3D[] = [];
    this._faces.forEach(f => all.push(createFace3DAdd(f)));
    this._tokens.forEach(t => {
      const token = t.id === '' ? { ...t, id: uuidv7() } : t;
      all.push(createToken3DAdd(token));
    });
    this._notes.forEach(n => all.push(createNote3DAdd(n)));
    return all;
  }
}

export function netObjectCount3D(chs: Iterable<Change3D>): number {
  let delta = 0;
  for (const ch of chs) {
    switch (ch.kind) {
      case 'faceAdd':
      case 'tokenAdd':
      case 'noteAdd':
        delta += 1;
        break;
      case 'faceRemove':
      case 'tokenRemove':
      case 'noteRemove':
        delta -= 1;
        break;
      case 'tokenMove':
        break;
      default: {
        const exhaustive: never = ch;
        return exhaustive;
      }
    }
  }
  return delta;
}

// ── Two-phase transactional batch apply ──────────────────────────────────────

interface IRevert {
  revert(): void;
}

interface IChangeApplication3D extends IRevert {
  continue(): IRevert | undefined;
}

const doNothing: IRevert = {
  revert: () => undefined,
};

function canDoAnything(map: IMap, user: string): boolean {
  return map.ffa === true || user === map.owner;
}

function revertChanges(revertFunctions: IRevert[]): void {
  while (revertFunctions.length > 0) {
    revertFunctions.pop()?.revert();
  }
}

function continueApplications(applications: IChangeApplication3D[]): boolean {
  const revertFunctions: IRevert[] = [];
  for (const a of applications) {
    const revert = a.continue();
    if (revert === undefined) {
      revertChanges(revertFunctions);
      return false;
    }
    revertFunctions.push(revert);
  }
  return true;
}

/**
 * Applies an ordered batch of `Change3D` atomically: either every change
 * succeeds (calling `changesApplied()`) or the entire batch is rolled back
 * (calling `changesAborted()`).
 *
 * Phase 1 executes all removals (and lifts moved tokens from `oldAnchor`).
 * Phase 2 executes all additions (and places moved tokens at `newAnchor`).
 */
export function trackChanges3D(
  map: IMap,
  tracker: IChangeTracker3D,
  chs: Iterable<Change3D>,
  user: string,
): boolean {
  const applications: IChangeApplication3D[] = [];
  for (const ch of chs) {
    const app = trackChange3D(map, tracker, ch, user);
    if (app === undefined) {
      revertChanges(applications);
      tracker.changesAborted();
      return false;
    }
    applications.push(app);
  }

  if (continueApplications(applications)) {
    tracker.changesApplied();
    return true;
  }

  revertChanges(applications);
  tracker.changesAborted();
  return false;
}

function trackChange3D(
  map: IMap,
  tracker: IChangeTracker3D,
  ch: Change3D,
  user: string,
): IChangeApplication3D | undefined {
  switch (ch.kind) {
    case 'faceAdd':
      return canDoAnything(map, user) ? trackFace3DAdd(tracker, ch) : undefined;
    case 'faceRemove':
      return canDoAnything(map, user) ? trackFace3DRemove(tracker, ch) : undefined;
    case 'tokenAdd':
      return canDoAnything(map, user) ? trackToken3DAdd(map, tracker, ch, user) : undefined;
    case 'tokenRemove':
      return canDoAnything(map, user) ? trackToken3DRemove(map, tracker, ch, user) : undefined;
    case 'tokenMove':
      return trackToken3DMove(map, tracker, ch, user);
    case 'noteAdd':
      return canDoAnything(map, user) ? trackNote3DAdd(tracker, ch) : undefined;
    case 'noteRemove':
      return canDoAnything(map, user) ? trackNote3DRemove(tracker, ch) : undefined;
    default: {
      const exhaustive: never = ch;
      return exhaustive;
    }
  }
}

function trackFace3DAdd(tracker: IChangeTracker3D, ch: Face3DAdd): IChangeApplication3D {
  return {
    revert: () => undefined,
    continue: () => {
      const added = tracker.faceAdd(ch.feature);
      return added ? { revert: () => { tracker.faceRemove(ch.feature.position); } } : undefined;
    },
  };
}

function trackFace3DRemove(
  tracker: IChangeTracker3D,
  ch: Face3DRemove,
): IChangeApplication3D | undefined {
  const removed = tracker.faceRemove(ch.position);
  if (removed === undefined) {
    return undefined;
  }
  return {
    revert: () => { tracker.faceAdd(removed); },
    continue: () => doNothing,
  };
}

function trackToken3DAdd(
  map: IMap,
  tracker: IChangeTracker3D,
  ch: Token3DAdd,
  user: string,
): IChangeApplication3D {
  return {
    revert: () => undefined,
    continue: () => {
      const added = tracker.tokenAdd(map, user, ch.feature, undefined);
      return added
        ? { revert: () => { tracker.tokenRemove(map, user, ch.feature.anchor, ch.feature.id); } }
        : undefined;
    },
  };
}

function trackToken3DRemove(
  map: IMap,
  tracker: IChangeTracker3D,
  ch: Token3DRemove,
  user: string,
): IChangeApplication3D | undefined {
  const removed = tracker.tokenRemove(map, user, ch.anchor, ch.tokenId);
  if (removed === undefined) {
    return undefined;
  }
  return {
    revert: () => { tracker.tokenAdd(map, user, removed, undefined); },
    continue: () => doNothing,
  };
}

function trackToken3DMove(
  map: IMap,
  tracker: IChangeTracker3D,
  ch: Token3DMove,
  user: string,
): IChangeApplication3D | undefined {
  const moved = tracker.tokenRemove(map, user, ch.oldAnchor, ch.tokenId);
  if (moved === undefined) {
    return undefined;
  }
  return {
    revert: () => { tracker.tokenAdd(map, user, moved, undefined); },
    continue: () => {
      if (!canDoAnything(map, user) && !moved.players.includes(user)) {
        return undefined;
      }
      const toAdd: IToken3D = { ...moved, anchor: ch.newAnchor };
      const added = tracker.tokenAdd(map, user, toAdd, ch.oldAnchor);
      return added
        ? { revert: () => { tracker.tokenRemove(map, user, ch.newAnchor, ch.tokenId); } }
        : undefined;
    },
  };
}

function trackNote3DAdd(tracker: IChangeTracker3D, ch: Note3DAdd): IChangeApplication3D {
  return {
    revert: () => undefined,
    continue: () => {
      const added = tracker.noteAdd(ch.feature);
      return added ? { revert: () => { tracker.noteRemove(ch.feature.position); } } : undefined;
    },
  };
}

function trackNote3DRemove(
  tracker: IChangeTracker3D,
  ch: Note3DRemove,
): IChangeApplication3D | undefined {
  const removed = tracker.noteRemove(ch.position);
  if (removed === undefined) {
    return undefined;
  }
  return {
    revert: () => { tracker.noteAdd(removed); },
    continue: () => doNothing,
  };
}
