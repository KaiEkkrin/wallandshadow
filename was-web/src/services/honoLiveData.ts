import { isChanges3D } from '@wallandshadow/shared';
import type {
  Change,
  Change3D,
  Changes,
  Changes3D,
  IAdventure,
  IIdentified,
  ILiveData,
  IMap,
  IPlayer,
  IProfile,
  ISpritesheet,
  OutgoingOverlayItem,
  OverlayItem,
  OverlayRemoval,
  PresenceSubscription,
  PresenceUserState,
  UpdateScope,
} from '@wallandshadow/shared';
import { BehaviorSubject, Observable } from 'rxjs';
import { logError } from './consoleLogger';
import { distinctUntilChanged } from 'rxjs/operators';
import { QUALITY_WINDOW_MS, RTT_EMA_ALPHA } from '../models/networkQualityConstants';
import type { HonoApiClient, AdventureDetailRow, AdventureRow, MapRow, PlayerRow, SpritesheetRow } from './honoApiClient';
import {
  adventureRowToIAdventure,
  adventureRowToSummary,
  emptyAdventureRow,
  mapRowToIMap,
  playerRowToIPlayer,
  spritesheetRowToISpritesheet,
} from './honoConverters';
import { HonoWebSocket, SubscriptionHandlers } from './honoWebSocket';

interface PlayersScopeData {
  adventure: AdventureRow | null;
  players: PlayerRow[];
}

interface MapChangesSnapshot {
  changes: Changes[];
  lastSeq: string | null;
  full: boolean;
}

interface MapChangesUpdate {
  seq: string;
  changes: Changes;
}

interface RawMapChangesSnapshot {
  changes: unknown[];
  lastSeq: string | null;
  full: boolean;
}

interface RawMapChangesUpdate {
  seq: string;
  changes: unknown;
}

// The WS handlers deliver `unknown`; the payloads have already been through
// `decode()` (which validates each Changes via the shared converter or passes
// through Changes3D), so only the outer frame shape needs narrowing here.
// 3D subscribers additionally verify each Changes3D payload via `isChanges3D`.
function isRawMapChangesSnapshot(data: unknown): data is RawMapChangesSnapshot {
  return typeof data === 'object' && data !== null
    && Array.isArray((data as { changes?: unknown }).changes);
}

function isRawMapChangesUpdate(data: unknown): data is RawMapChangesUpdate {
  if (typeof data !== 'object' || data === null) return false;
  const changes = (data as { changes?: unknown }).changes;
  return typeof changes === 'object' && changes !== null;
}

function isMapChangesSnapshot(data: unknown): data is MapChangesSnapshot {
  return isRawMapChangesSnapshot(data);
}

function isMapChangesUpdate(data: unknown): data is MapChangesUpdate {
  return isRawMapChangesUpdate(data);
}

// `isChanges3D` only checks `v` and `chs`; verify the envelope metadata the
// consolidator branches on so malformed records never slip through.
function isValidChanges3DEnvelope(raw: unknown): raw is Changes3D {
  return isChanges3D(raw)
    && typeof raw.incremental === 'boolean'
    && typeof raw.resync === 'boolean'
    && typeof raw.user === 'string';
}

// HonoLiveData owns the multiplexed WebSocket and presents the typed
// `ILiveData` interface to consumers.
export class HonoLiveData implements ILiveData {
  private readonly api: HonoApiClient;
  private readonly onAuthFailure: () => void;
  private socket: HonoWebSocket | null = null;

  /**
   * Per-(scope,id) JSON of the last payload emitted to any subscriber.
   * Shared across all subscribeWs calls so that React StrictMode's
   * double-mount (which creates two overlapping subscriptions) doesn't fire
   * the same emission twice and churn downstream effects.
   */
  private readonly lastEmitJson = new Map<string, string>();

  // ── Connection quality observables ──────────────────────────────────────
  private readonly _isConnected$ = new BehaviorSubject<boolean>(false);
  private readonly _rtt$ = new BehaviorSubject<number | null>(null);
  private _rttEma: number | null = null;
  private _reconnectTimestamps: number[] = [];
  private readonly _reconnectCount$ = new BehaviorSubject<number>(0);

  readonly isConnected$: Observable<boolean> = this._isConnected$.pipe(distinctUntilChanged());
  readonly rtt$: Observable<number | null> = this._rtt$.pipe(distinctUntilChanged());
  readonly reconnectCount$: Observable<number> = this._reconnectCount$.pipe(distinctUntilChanged());

  constructor(api: HonoApiClient, onAuthFailure: () => void) {
    this.api = api;
    this.onAuthFailure = onAuthFailure;
  }

  forceReconnect(): void {
    this.socket?.forceReconnect();
  }

  dispose(): void {
    if (this.socket) {
      this.socket.close();
      this.socket = null;
    }
  }

  /**
   * Lazily open the multiplexed WS. The token is fetched fresh on every
   * reconnect via the callback so silently-renewed OIDC tokens are picked up.
   */
  private getSocket(): HonoWebSocket {
    if (!this.socket) {
      this.socket = new HonoWebSocket(
        this.api.baseUrl,
        () => this.api.getToken(),
        {
          onAuthFailure: this.onAuthFailure,
          onConnected: (isReconnect) => {
            if (isReconnect) {
              const now = Date.now();
              this._reconnectTimestamps.push(now);
              this._reconnectTimestamps = this._reconnectTimestamps.filter(
                t => now - t <= QUALITY_WINDOW_MS,
              );
              this._reconnectCount$.next(this._reconnectTimestamps.length);
            }
            this._isConnected$.next(true);
          },
          onDisconnected: () => {
            this._isConnected$.next(false);
            this._rttEma = null;
            this._rtt$.next(null);
          },
          onRtt: (rttMs) => {
            // Prune aged-out reconnects on each pong so the count stays current
            // without needing a dedicated timer.
            const now = Date.now();
            const pruned = this._reconnectTimestamps.filter(t => now - t <= QUALITY_WINDOW_MS);
            if (pruned.length !== this._reconnectTimestamps.length) {
              this._reconnectTimestamps = pruned;
              this._reconnectCount$.next(pruned.length);
            }
            this._rttEma = this._rttEma === null
              ? rttMs
              : RTT_EMA_ALPHA * rttMs + (1 - RTT_EMA_ALPHA) * this._rttEma;
            this._rtt$.next(Math.round(this._rttEma));
          },
        },
      );
    }
    return this.socket;
  }

  // ── Watch methods ───────────────────────────────────────────────────────

  watchProfile(
    onNext: (profile: IProfile | undefined) => void,
    onError?: (error: Error) => void,
  ): () => void {
    const emit = (payload: { me: { name: string; email: string | null; level: IProfile['level'] }; adventures: AdventureRow[] }) => {
      onNext({
        name: payload.me.name,
        email: payload.me.email ?? '',
        level: payload.me.level,
        adventures: payload.adventures.map(adventureRowToSummary),
      });
    };
    return this.subscribeWs('profile', undefined, emit, onError);
  }

  watchAdventures(
    onNext: (adventures: IIdentified<IAdventure>[]) => void,
    onError?: (error: Error) => void,
  ): () => void {
    const emit = (rows: AdventureRow[]) => onNext(rows.map(r => ({
      id: r.id,
      record: adventureRowToIAdventure(r),
    })));
    return this.subscribeWs<AdventureRow[]>('adventures', undefined, emit, onError);
  }

  watchAdventureDetail(
    adventureId: string,
    onNext: (adventure: IAdventure | undefined) => void,
    onError?: (error: Error) => void,
  ): () => void {
    const emit = (detail: AdventureDetailRow) => onNext(adventureRowToIAdventure(detail));
    return this.subscribeWs('adventure', adventureId, emit, onError);
  }

  watchMap(
    mapId: string,
    onNext: (map: IMap | undefined) => void,
    onError?: (error: Error) => void,
  ): () => void {
    const emit = (payload: { adventure: AdventureRow; map: MapRow }) => {
      onNext(mapRowToIMap(payload.map, payload.adventure.name, payload.adventure.owner));
    };
    return this.subscribeWs('map', mapId, emit, onError);
  }

  watchMapChanges(
    mapId: string,
    onNext: (changes: Changes) => void,
    onError?: (error: Error) => void,
    onSubscribed?: () => void,
  ): () => void {
    try {
      const sub = this.getSocket().subscribe('mapChanges', mapId, {
        onSnapshot: (data) => {
          if (!isMapChangesSnapshot(data)) {
            logError('watchMapChanges: malformed snapshot frame', data);
            return;
          }
          for (const c of data.changes) onNext(c);
        },
        onUpdate: (data) => {
          if (!isMapChangesUpdate(data)) {
            logError('watchMapChanges: malformed update frame', data);
            return;
          }
          onNext(data.changes);
        },
        onError,
        onSubscribed,
      });
      return () => sub.unsubscribe();
    } catch (e) {
      logError('watchMapChanges subscribe failed', e);
      onError?.(e instanceof Error ? e : new Error(String(e)));
      return () => {};
    }
  }

  watchMapChanges3D(
    mapId: string,
    onNext: (changes: Changes3D) => void,
    onError?: (error: Error) => void,
    onSubscribed?: () => void,
    onSnapshotStart?: () => void,
    onSnapshotComplete?: () => void,
  ): () => void {
    try {
      const sub = this.getSocket().subscribe('mapChanges', mapId, {
        onSnapshot: (data) => {
          if (!isRawMapChangesSnapshot(data)) {
            logError('watchMapChanges3D: malformed snapshot frame', data);
            return;
          }
          try {
            onSnapshotStart?.();
            for (const c of data.changes) {
              if (!isValidChanges3DEnvelope(c)) {
                logError('watchMapChanges3D: malformed Changes3D in snapshot frame', c);
                continue;
              }
              onNext(c);
            }
          } finally {
            onSnapshotComplete?.();
          }
        },
        onUpdate: (data) => {
          if (!isRawMapChangesUpdate(data)) {
            logError('watchMapChanges3D: malformed update frame', data);
            return;
          }
          if (!isValidChanges3DEnvelope(data.changes)) {
            logError('watchMapChanges3D: malformed Changes3D in update frame', data.changes);
            return;
          }
          onNext(data.changes);
        },
        onError,
        onSubscribed,
      });
      return () => sub.unsubscribe();
    } catch (e) {
      logError('watchMapChanges3D subscribe failed', e);
      onError?.(e instanceof Error ? e : new Error(String(e)));
      return () => {};
    }
  }

  watchPlayers(
    adventureId: string,
    onNext: (players: IPlayer[]) => void,
    onError?: (error: Error) => void,
  ): () => void {
    const emit = (payload: PlayersScopeData) => {
      const adv = payload.adventure ?? emptyAdventureRow(adventureId);
      onNext(payload.players.map(p => playerRowToIPlayer(p, adv)));
    };
    return this.subscribeWs<PlayersScopeData>('players', adventureId, emit, onError);
  }

  watchPresence(
    adventureId: string,
    initialCurrentMapId: string | undefined,
    onNext: (presence: PresenceUserState[]) => void,
    onError?: (error: Error) => void,
  ): PresenceSubscription {
    try {
      const { handlers, cacheKey } = this.dedupedHandlers<PresenceUserState[]>(
        'presence', adventureId, onNext, onError,
      );
      const sub = this.getSocket().subscribe('presence', adventureId, handlers, {
        currentMapId: initialCurrentMapId,
      });
      return {
        setCurrentMapId: (currentMapId: string | undefined) => sub.setCurrentMapId(currentMapId),
        unsubscribe: () => {
          sub.unsubscribe();
          this.lastEmitJson.delete(cacheKey);
        },
      };
    } catch (e) {
      logError('presence subscribe failed', e);
      onError?.(e instanceof Error ? e : new Error(String(e)));
      return { setCurrentMapId: () => {}, unsubscribe: () => {} };
    }
  }

  watchSpritesheets(
    adventureId: string,
    onNext: (spritesheets: IIdentified<ISpritesheet>[]) => void,
    onError?: (error: Error) => void,
  ): () => void {
    const emit = (rows: SpritesheetRow[]) => onNext(rows.map(r => ({
      id: r.id,
      record: spritesheetRowToISpritesheet(r),
    })));
    return this.subscribeWs<SpritesheetRow[]>('spritesheets', adventureId, emit, onError);
  }

  async sendMapChange(adventureId: string, mapId: string, changes: Change[]): Promise<void> {
    await this.getSocket().sendMapChange(adventureId, mapId, changes);
  }

  async sendMapChange3D(adventureId: string, mapId: string, changes: Change3D[]): Promise<void> {
    await this.getSocket().sendMapChange(adventureId, mapId, changes);
  }

  sendOverlayUpdate(mapId: string, item: OutgoingOverlayItem): void {
    try {
      this.getSocket().sendOverlayUpdate(mapId, item);
    } catch (e) {
      logError('sendOverlayUpdate failed', e);
    }
  }

  watchLiveOverlays(
    mapId: string,
    onNext: (items: OverlayItem[]) => void,
    onError?: (error: Error) => void,
  ): () => void {
    try {
      // Reconcile snapshot + update + removal frames into the current item set.
      // Keyed by authorId:itemId so multiple authors / items coexist.
      const items = new Map<string, OverlayItem>();
      const keyOf = (authorId: string, itemId: string) => `${authorId}:${itemId}`;
      const emit = () => onNext([...items.values()]);
      const handlers: SubscriptionHandlers = {
        onSnapshot: (data: unknown) => {
          if (!Array.isArray(data)) {
            logError('liveOverlay snapshot was not an array', data);
            return;
          }
          items.clear();
          for (const it of data as OverlayItem[]) items.set(keyOf(it.authorId, it.itemId), it);
          emit();
        },
        onUpdate: (data: unknown) => {
          if (typeof data !== 'object' || data === null) {
            logError('liveOverlay update was malformed', data);
            return;
          }
          const d = data as OverlayItem | OverlayRemoval;
          if ('removed' in d) {
            items.delete(keyOf(d.removed.authorId, d.removed.itemId));
          } else {
            items.set(keyOf(d.authorId, d.itemId), d);
          }
          emit();
        },
        onError,
      };
      const sub = this.getSocket().subscribe('liveOverlay', mapId, handlers);
      return () => sub.unsubscribe();
    } catch (e) {
      logError('liveOverlay subscribe failed', e);
      onError?.(e instanceof Error ? e : new Error(String(e)));
      return () => {};
    }
  }

  // ── WS subscription plumbing ────────────────────────────────────────────

  /**
   * Treat snapshot + update frames the same from the caller's view. Dedup by
   * JSON-compare across all subscribers for the same (scope, id), so no-op
   * re-broadcasts and StrictMode's double-mount don't churn downstream React
   * effects. `mapChanges` uses a separate path in `watchMapChanges` because
   * each frame must emit.
   */
  private subscribeWs<T>(
    scope: Exclude<UpdateScope, 'mapChanges'>,
    id: string | undefined,
    emit: (data: T) => void,
    onError?: (error: Error) => void,
  ): () => void {
    try {
      const { handlers, cacheKey } = this.dedupedHandlers<T>(scope, id, emit, onError);
      const sub = this.getSocket().subscribe(scope, id, handlers);
      return () => {
        sub.unsubscribe();
        this.lastEmitJson.delete(cacheKey);
      };
    } catch (e) {
      logError(`${scope} subscribe failed`, e);
      onError?.(e instanceof Error ? e : new Error(String(e)));
      return () => {};
    }
  }

  private dedupedHandlers<T>(
    scope: UpdateScope,
    id: string | undefined,
    emit: (data: T) => void,
    onError?: (error: Error) => void,
  ): { handlers: SubscriptionHandlers; cacheKey: string } {
    const cacheKey = `${scope}:${id ?? ''}`;
    const dedupedEmit = (data: unknown) => {
      const json = JSON.stringify(data);
      if (this.lastEmitJson.get(cacheKey) === json) return;
      this.lastEmitJson.set(cacheKey, json);
      emit(data as T);
    };
    return {
      handlers: { onSnapshot: dedupedEmit, onUpdate: dedupedEmit, onError },
      cacheKey,
    };
  }
}
