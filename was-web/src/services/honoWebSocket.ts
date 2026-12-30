import { v7 as uuidv7 } from 'uuid';

import { Change, Change3D, OutgoingOverlayItem, UpdateScope, createChangesConverter, isChanges3D } from '@wallandshadow/shared';
import { HEARTBEAT_INTERVAL_MS } from '../models/networkQualityConstants';

// Wire-compatible with was-web/server/src/ws/{handler,notify,subscriptions}.ts.
// Application-specific close codes. Kept in sync with the server constants in
// ws/handler.ts.
const WS_CLOSE_AUTH_REJECTED = 4001;     // token verification failed
const WS_CLOSE_ACCOUNT_SUSPENDED = 4003; // account is suspended (banned)

export type { UpdateScope };

interface SnapshotFrame {
  type: 'snapshot';
  subId: number;
  scope: UpdateScope;
  key: string;
  data: unknown;
}
interface UpdateFrame {
  type: 'roomUpdate';
  scope: UpdateScope;
  key: string;
  data: unknown;
}
interface SubscribeErrorFrame {
  type: 'subscribeError';
  subId: number;
  scope: UpdateScope;
  message: string;
}
interface MapChangeAckFrame {
  type: 'mapChangeAck';
  ackId: number;
  id?: string;
  error?: string;
}
interface PongFrame {
  type: 'pong';
  id: number;
}

type ServerFrame = SnapshotFrame | UpdateFrame | SubscribeErrorFrame | MapChangeAckFrame | PongFrame;

export interface SubscriptionHandlers {
  onSnapshot: (data: unknown) => void;
  onUpdate: (data: unknown) => void;
  onError?: (error: Error) => void;
  onSubscribed?: () => void;  // called when a full-reload mapChanges snapshot arrives
}

interface OutgoingFrame {
  type: 'subscribe' | 'unsubscribe' | 'mapChange' | 'ping' | 'presenceUpdate' | 'overlayUpdate';
  [key: string]: unknown;
}

interface ActiveSubscription {
  scope: UpdateScope;
  id?: string;
  lastSeq?: string;  // last seq seen for mapChanges subscriptions; sent on reconnect
  currentMapId?: string;  // current viewer page for presence subscriptions; re-sent on reconnect
  handlers: SubscriptionHandlers;
}

export interface SubscriptionHandle {
  unsubscribe(): void;
  /** Push a new currentMapId for a presence subscription. No-op on other
   *  scopes or if the value is unchanged since the last call. */
  setCurrentMapId(currentMapId: string | undefined): void;
}

export interface HonoWebSocketCallbacks {
  onAuthFailure: () => void;
  /** Fired each time the socket opens. `isReconnect` is true for every open
   *  after the first successful connection. */
  onConnected?: (isReconnect: boolean) => void;
  /** Fired when the socket closes (for any reason except intentional close()). */
  onDisconnected?: () => void;
  /** Fired on each pong with the measured round-trip time in milliseconds. */
  onRtt?: (rttMs: number) => void;
}

/**
 * Single multiplexed WebSocket connection to /ws. Owns every live subscription
 * and every pending map-change ack for this tab's data service. Auto-reconnects
 * with exponential backoff; on reconnect it re-sends each active `subscribe`
 * so callers never see a blip beyond one extra snapshot.
 *
 * If the server closes the connection with code 4001 (auth failure), retrying
 * is stopped and `onAuthFailure` is called so the app can redirect to login.
 * On each reconnect the token is fetched fresh via `getToken()`, so a silently
 * renewed OIDC token is picked up automatically.
 */
export class HonoWebSocket {
  private ws: WebSocket | null = null;
  private closed = false;
  private reconnectDelay = 1000;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly baseHttpUrl: string;
  private readonly getToken: () => string | null;
  private readonly callbacks: HonoWebSocketCallbacks;
  private readonly changesConverter = createChangesConverter();

  private nextSubId = 1;
  private readonly subs = new Map<number, ActiveSubscription>();

  private nextAckId = 1;
  private readonly pendingAcks = new Map<number, { resolve: (id: string) => void; reject: (e: Error) => void }>();

  // Frames queued while the socket is connecting / reconnecting. Bounded to
  // avoid runaway memory if the server stays down under heavy user activity.
  private readonly sendQueue: OutgoingFrame[] = [];
  private static readonly SEND_QUEUE_LIMIT = 256;

  // Heartbeat: ping/pong RTT measurement.
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private nextPingId = 0;
  private readonly pendingPingTs = new Map<number, number>();

  // True after the first successful open so we can distinguish reconnects.
  private hasConnected = false;

  constructor(baseUrl: string, getToken: () => string | null, callbacks: HonoWebSocketCallbacks) {
    // In dev, __HONO_WS_BASE__ is injected by Vite's `define` to point directly
    // at the Hono server (e.g. 'http://localhost:3000'), bypassing Vite's unreliable
    // WS proxy. In production it's '' (same origin).
    this.baseHttpUrl = __HONO_WS_BASE__ || baseUrl || window.location.origin;
    this.getToken = getToken;
    this.callbacks = callbacks;
    this.connect();
  }

  private buildUrl(token: string): string {
    const wsProtocol = this.baseHttpUrl.startsWith('https') ? 'wss' : 'ws';
    const host = this.baseHttpUrl.replace(/^https?:\/\//, '');
    return `${wsProtocol}://${host}/ws?token=${encodeURIComponent(token)}`;
  }

  // ── Public API ────────────────────────────────────────────────────────────

  subscribe(
    scope: UpdateScope,
    id: string | undefined,
    handlers: SubscriptionHandlers,
    options?: { currentMapId?: string | undefined },
  ): SubscriptionHandle {
    const subId = this.nextSubId++;
    const initialCurrentMapId = options?.currentMapId;
    this.subs.set(subId, { scope, id, lastSeq: undefined, currentMapId: initialCurrentMapId, handlers });
    this.sendFrame({
      type: 'subscribe', subId, scope, id,
      ...(initialCurrentMapId !== undefined ? { currentMapId: initialCurrentMapId } : {}),
    });

    return {
      unsubscribe: () => {
        if (!this.subs.has(subId)) return;
        this.subs.delete(subId);
        this.sendFrame({ type: 'unsubscribe', subId });
      },
      setCurrentMapId: (currentMapId: string | undefined) => {
        const sub = this.subs.get(subId);
        if (!sub || sub.scope !== 'presence') return;
        if (sub.currentMapId === currentMapId) return;
        sub.currentMapId = currentMapId;
        this.sendFrame({
          type: 'presenceUpdate', subId,
          ...(currentMapId !== undefined ? { currentMapId } : {}),
        });
      },
    };
  }

  sendMapChange(adventureId: string, mapId: string, chs: Change[] | Change3D[]): Promise<string> {
    const ackId = this.nextAckId++;
    // Generated once and embedded in the encoded frame so a re-send after a
    // reconnect (queued frames survive in sendQueue) carries the same key,
    // letting the server dedupe via the partial unique index on map_changes.
    const idempotencyKey = uuidv7();
    return new Promise<string>((resolve, reject) => {
      this.pendingAcks.set(ackId, { resolve, reject });
      this.sendFrame({ type: 'mapChange', ackId, adventureId, mapId, chs, idempotencyKey });
    });
  }

  // Fire-and-forget ephemeral overlay update. Uses writeFrame (NOT sendFrame)
  // so it is dropped when the socket is down rather than queued — stale
  // scribbles/rulers should not be replayed on reconnect.
  sendOverlayUpdate(mapId: string, item: OutgoingOverlayItem): void {
    this.writeFrame({ type: 'overlayUpdate', mapId, item });
  }

  close(): void {
    this.closed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopHeartbeat();
    // Reject everything pending so callers stop waiting.
    for (const [, pending] of this.pendingAcks) {
      pending.reject(new Error('WebSocket closed'));
    }
    this.pendingAcks.clear();
    this.subs.clear();
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.onerror = null;
      this.ws.onmessage = null;
      this.ws.onopen = null;
      this.ws.close();
      this.ws = null;
    }
  }

  /** Immediately attempt to reconnect rather than wait for the next scheduled
   *  backoff timer. Safe to call at any time; no-op if already connected. */
  forceReconnect(): void {
    if (this.ws?.readyState === WebSocket.OPEN) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.connect();
  }

  // ── Connection lifecycle ─────────────────────────────────────────────────

  private connect(): void {
    if (this.closed) return;

    const token = this.getToken();
    if (!token) {
      this.callbacks.onAuthFailure();
      return;
    }

    try {
      this.ws = new WebSocket(this.buildUrl(token));
    } catch (e) {
      console.error('WebSocket connect failed:', e);
      this.failPendingAcks(e);
      this.scheduleReconnect();
      return;
    }

    this.ws.onopen = () => {
      this.reconnectDelay = 1000;
      // Drop any stale subscribe frames for subs we're about to re-send; also
      // drop subscribe/unsubscribe for subs that no longer exist. mapChange
      // frames in the queue keep their order.
      this.pruneQueueForReconnect();
      for (const [subId, sub] of this.subs) {
        this.writeFrame({
          type: 'subscribe',
          subId,
          scope: sub.scope,
          id: sub.id,
          ...(sub.scope === 'mapChanges' && sub.lastSeq !== undefined ? { lastSeq: sub.lastSeq } : {}),
          ...(sub.scope === 'presence' && sub.currentMapId !== undefined ? { currentMapId: sub.currentMapId } : {}),
        });
      }
      while (this.sendQueue.length > 0) {
        this.rawSend(JSON.stringify(this.sendQueue.shift()!));
      }
      const isReconnect = this.hasConnected;
      this.hasConnected = true;
      this.callbacks.onConnected?.(isReconnect);
      this.startHeartbeat();
    };

    this.ws.onmessage = (event) => this.onMessage(event.data as string);
    this.ws.onclose = (event: CloseEvent) => {
      this.stopHeartbeat();
      this.failPendingAcks(new Error('WebSocket closed'));
      if (this.closed) return;
      this.callbacks.onDisconnected?.();
      if (event.code === WS_CLOSE_AUTH_REJECTED || event.code === WS_CLOSE_ACCOUNT_SUSPENDED) {
        // Server explicitly rejected our token, or the account was suspended.
        // Stop retrying — the app needs to re-authenticate rather than loop
        // forever. For a suspension, the ensuing /auth/me call resolves to the
        // Suspended page; for a rejected token, to the login page.
        this.callbacks.onAuthFailure();
      } else {
        this.scheduleReconnect();
      }
    };
    this.ws.onerror = () => { /* surfaced via onclose */ };
  }

  // ── Heartbeat ────────────────────────────────────────────────────────────

  private startHeartbeat(): void {
    this.stopHeartbeat();
    // Send first ping immediately for a fast initial RTT measurement, then every 15 s.
    this._sendPing();
    this.heartbeatTimer = setInterval(() => {
      if (this.ws?.readyState !== WebSocket.OPEN) return;
      // Drop ping entries older than two intervals whose pongs never arrived.
      const staleThreshold = Date.now() - 2 * HEARTBEAT_INTERVAL_MS;
      for (const [pingId, ts] of this.pendingPingTs) {
        if (ts < staleThreshold) this.pendingPingTs.delete(pingId);
      }
      this._sendPing();
    }, HEARTBEAT_INTERVAL_MS);
  }

  private _sendPing(): void {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    const id = this.nextPingId++;
    this.pendingPingTs.set(id, Date.now());
    this.rawSend(JSON.stringify({ type: 'ping', id }));
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.pendingPingTs.clear();
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer) return;
    // ±20% jitter to avoid thundering herd on server restart.
    const jitter = this.reconnectDelay * (0.8 + Math.random() * 0.4);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, jitter);
    // 1s → 2s → 4s → 8s → ... → 30s
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, 30000);
  }

  private pruneQueueForReconnect(): void {
    // Subscribe frames are re-sent from this.subs below; any subscribe /
    // unsubscribe / presenceUpdate frames queued before reconnect are
    // redundant — the subscribe re-send carries the latest currentMapId.
    // (overlayUpdate frames use writeFrame and never enter the queue.)
    for (let i = this.sendQueue.length - 1; i >= 0; i--) {
      const t = this.sendQueue[i].type;
      if (t === 'subscribe' || t === 'unsubscribe' || t === 'presenceUpdate') {
        this.sendQueue.splice(i, 1);
      }
    }
  }

  private failPendingAcks(e: unknown): void {
    const err = e instanceof Error ? e : new Error(String(e));
    for (const [, pending] of this.pendingAcks) pending.reject(err);
    this.pendingAcks.clear();
  }

  // ── Message handling ─────────────────────────────────────────────────────

  private onMessage(raw: string): void {
    let frame: ServerFrame;
    try {
      frame = JSON.parse(raw) as ServerFrame;
    } catch (e) {
      console.warn('Dropping malformed WS frame:', e);
      return;
    }

    switch (frame.type) {
      case 'snapshot': {
        const sub = this.subs.get(frame.subId);
        if (!sub) return;
        const decoded = this.decode(frame.scope, frame.data);
        if (frame.scope === 'mapChanges') {
          const snap = frame.data as { lastSeq?: string | null; full?: boolean };
          if (snap.full) {
            sub.lastSeq = snap.lastSeq ?? undefined;
            sub.handlers.onSubscribed?.();
          } else if (snap.lastSeq !== undefined && snap.lastSeq !== null) {
            sub.lastSeq = snap.lastSeq;
          }
        }
        sub.handlers.onSnapshot(decoded);
        return;
      }
      case 'roomUpdate': {
        // Routed by scope (+ id for non-user scopes) to every matching
        // subscription. User-scoped updates (`adventures`, `profile`) only
        // reach the user's own room, so no id match is needed.
        const isUserScoped = frame.scope === 'adventures' || frame.scope === 'profile';
        for (const [, sub] of this.subs) {
          if (sub.scope !== frame.scope) continue;
          if (!isUserScoped && sub.id !== frame.key) continue;
          if (frame.scope === 'mapChanges') {
            const raw = frame.data as { seq?: string };
            if (raw.seq) sub.lastSeq = raw.seq;
          }
          sub.handlers.onUpdate(this.decode(frame.scope, frame.data));
        }
        return;
      }
      case 'subscribeError': {
        const sub = this.subs.get(frame.subId);
        if (sub) sub.handlers.onError?.(new Error(frame.message));
        return;
      }
      case 'mapChangeAck': {
        const pending = this.pendingAcks.get(frame.ackId);
        if (!pending) return;
        this.pendingAcks.delete(frame.ackId);
        if (frame.error) pending.reject(new Error(frame.error));
        else pending.resolve(frame.id ?? '');
        return;
      }
      case 'pong': {
        const sentAt = this.pendingPingTs.get(frame.id);
        if (sentAt === undefined) return;
        this.pendingPingTs.delete(frame.id);
        this.callbacks.onRtt?.(Date.now() - sentAt);
        return;
      }
    }
  }

  // For mapChanges, run payloads through the shared Changes converter.
  // Snapshot frames carry { changes: Changes[], lastSeq: string|null, full: boolean }.
  // Update frames carry { seq: string, changes: Changes }.
  private decode(scope: UpdateScope, data: unknown): unknown {
    if (scope !== 'mapChanges') return data;
    const decodeChangesDoc = (c: Record<string, unknown>) =>
      isChanges3D(c) ? c : this.changesConverter.convert(c);
    const d = data as Record<string, unknown>;
    if (Array.isArray(d.changes)) {
      // Snapshot: decode each Changes in the array
      const arr = d.changes as Record<string, unknown>[];
      return { ...d, changes: arr.map(decodeChangesDoc) };
    }
    // Update: decode the single Changes object
    return { seq: d.seq, changes: decodeChangesDoc(d.changes as Record<string, unknown>) };
  }

  // ── Frame send plumbing ──────────────────────────────────────────────────

  private sendFrame(frame: OutgoingFrame): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.rawSend(JSON.stringify(frame));
    } else {
      if (this.sendQueue.length >= HonoWebSocket.SEND_QUEUE_LIMIT) {
        this.sendQueue.shift();
      }
      this.sendQueue.push(frame);
    }
  }

  private writeFrame(frame: OutgoingFrame): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.rawSend(JSON.stringify(frame));
    }
  }

  private rawSend(encoded: string): void {
    try {
      this.ws?.send(encoded);
    } catch (e) {
      console.error('WebSocket send failed:', e);
    }
  }
}

