import { beforeEach, describe, expect, test, vi } from 'vitest';
import { CHANGES_3D_VERSION, type Change3D, type Changes3D } from '@wallandshadow/shared';
import type { HonoApiClient } from '../src/services/honoApiClient';
import type { SubscriptionHandlers } from '../src/services/honoWebSocket';

const {
  subscribeMock,
  sendMapChangeMock,
  unsubscribeMock,
  logErrorMock,
} = vi.hoisted(() => ({
  subscribeMock: vi.fn(),
  sendMapChangeMock: vi.fn(),
  unsubscribeMock: vi.fn(),
  logErrorMock: vi.fn(),
}));

vi.mock('../src/services/honoWebSocket', () => ({
  HonoWebSocket: class MockHonoWebSocket {
    subscribe = subscribeMock;
    sendMapChange = sendMapChangeMock;
    close = vi.fn();
    forceReconnect = vi.fn();
  },
}));

vi.mock('../src/services/consoleLogger', () => ({
  logError: logErrorMock,
  logWarning: vi.fn(),
  default: { logError: logErrorMock, logWarning: vi.fn(), logInfo: vi.fn() },
}));

import { HonoLiveData } from '../src/services/honoLiveData';

function makeApiClient(): HonoApiClient {
  return {
    baseUrl: 'http://localhost:3000',
    getToken: () => 'test-token',
  } as unknown as HonoApiClient;
}

function makeChanges3D(overrides: Partial<Changes3D> = {}): Changes3D {
  return {
    v: CHANGES_3D_VERSION,
    chs: [],
    incremental: false,
    resync: false,
    user: 'user-1',
    ...overrides,
  };
}

function setupWatch(
  onNext = vi.fn<(chs: Changes3D) => void>(),
  onError = vi.fn<(err: Error) => void>(),
  onSubscribed = vi.fn<() => void>(),
  onSnapshotStart = vi.fn<() => void>(),
  onSnapshotComplete = vi.fn<() => void>(),
) {
  let handlers: SubscriptionHandlers | undefined;
  subscribeMock.mockImplementation((_scope: string, _id: string, h: SubscriptionHandlers) => {
    handlers = h;
    return { unsubscribe: unsubscribeMock, setCurrentMapId: vi.fn() };
  });

  const live = new HonoLiveData(makeApiClient(), vi.fn());
  const stop = live.watchMapChanges3D(
    'map-1',
    onNext,
    onError,
    onSubscribed,
    onSnapshotStart,
    onSnapshotComplete,
  );
  if (!handlers) throw new Error('expected subscribe handlers to be captured');
  return { live, stop, handlers, onNext, onError, onSubscribed, onSnapshotStart, onSnapshotComplete };
}

beforeEach(() => {
  vi.clearAllMocks();
  sendMapChangeMock.mockResolvedValue('ack-1');
});

describe('HonoLiveData 3D methods', () => {
  test('watchMapChanges3D delivers valid Changes3D snapshot items and forwards onSubscribed', () => {
    const ctx = setupWatch();
    const base = makeChanges3D({ incremental: false });
    const inc = makeChanges3D({ incremental: true, user: 'user-2' });

    ctx.handlers.onSubscribed?.();
    ctx.handlers.onSnapshot({ changes: [base, inc], lastSeq: '2', full: true });

    expect(subscribeMock).toHaveBeenCalledWith('mapChanges', 'map-1', expect.any(Object));
    expect(ctx.onSubscribed).toHaveBeenCalledTimes(1);
    expect(ctx.onNext).toHaveBeenCalledTimes(2);
    expect(ctx.onNext).toHaveBeenNthCalledWith(1, base);
    expect(ctx.onNext).toHaveBeenNthCalledWith(2, inc);
    expect(logErrorMock).not.toHaveBeenCalled();
  });

  test('watchMapChanges3D delivers valid Changes3D update frames', () => {
    const ctx = setupWatch();
    const inc = makeChanges3D({ incremental: true });

    ctx.handlers.onUpdate({ seq: '3', changes: inc });

    expect(ctx.onNext).toHaveBeenCalledTimes(1);
    expect(ctx.onNext).toHaveBeenCalledWith(inc);
    expect(logErrorMock).not.toHaveBeenCalled();
  });

  test('watchMapChanges3D rejects malformed snapshot frame and logs via logError', () => {
    const ctx = setupWatch();

    ctx.handlers.onSnapshot({ notChanges: [] });

    expect(ctx.onNext).not.toHaveBeenCalled();
    expect(logErrorMock).toHaveBeenCalledTimes(1);
    expect(logErrorMock).toHaveBeenCalledWith(
      'watchMapChanges3D: malformed snapshot frame',
      { notChanges: [] },
    );
  });

  test('watchMapChanges3D rejects snapshot items with missing or wrong-typed metadata and logs via logError', () => {
    const ctx = setupWatch();
    const missingMeta = { v: 1, chs: [] };
    const badIncremental = { v: 1, chs: [], incremental: 'no', resync: false, user: 'u' };
    const badResync = { v: 1, chs: [], incremental: false, resync: 0, user: 'u' };
    const badUser = { v: 1, chs: [], incremental: false, resync: false, user: 123 };
    const valid = makeChanges3D({ incremental: true });

    ctx.handlers.onSnapshot({
      changes: [missingMeta, badIncremental, badResync, badUser, valid],
      lastSeq: '5',
      full: true,
    });

    expect(ctx.onNext).toHaveBeenCalledTimes(1);
    expect(ctx.onNext).toHaveBeenCalledWith(valid);
    expect(logErrorMock).toHaveBeenCalledTimes(4);
    expect(logErrorMock).toHaveBeenNthCalledWith(
      1,
      'watchMapChanges3D: malformed Changes3D in snapshot frame',
      missingMeta,
    );
  });

  test('watchMapChanges3D rejects malformed update frame and logs via logError', () => {
    const ctx = setupWatch();

    ctx.handlers.onUpdate({ seq: '1', changes: null });

    expect(ctx.onNext).not.toHaveBeenCalled();
    expect(logErrorMock).toHaveBeenCalledTimes(1);
    expect(logErrorMock).toHaveBeenCalledWith(
      'watchMapChanges3D: malformed update frame',
      { seq: '1', changes: null },
    );
  });

  test('watchMapChanges3D rejects update frame with malformed Changes3D metadata and logs via logError', () => {
    const ctx = setupWatch();
    const shallow = { v: 1, chs: [] };

    ctx.handlers.onUpdate({ seq: '1', changes: shallow });

    expect(ctx.onNext).not.toHaveBeenCalled();
    expect(logErrorMock).toHaveBeenCalledTimes(1);
    expect(logErrorMock).toHaveBeenCalledWith(
      'watchMapChanges3D: malformed Changes3D in update frame',
      shallow,
    );
  });

  test('watchMapChanges3D unsubscribes via the socket handle', () => {
    const ctx = setupWatch();

    ctx.stop();

    expect(unsubscribeMock).toHaveBeenCalledTimes(1);
  });

  test('watchMapChanges3D logs and forwards errors when subscribe throws', () => {
    const err = new Error('boom');
    subscribeMock.mockImplementation(() => { throw err; });
    const onError = vi.fn();
    const live = new HonoLiveData(makeApiClient(), vi.fn());

    const stop = live.watchMapChanges3D('map-1', vi.fn(), onError);
    stop();

    expect(logErrorMock).toHaveBeenCalledWith('watchMapChanges3D subscribe failed', err);
    expect(onError).toHaveBeenCalledWith(err);
  });

  test('sendMapChange3D forwards adventureId, mapId, and Change3D[] to the socket', async () => {
    const live = new HonoLiveData(makeApiClient(), vi.fn());
    const changes: Change3D[] = [
      { kind: 'faceRemove', position: { x: 1, y: 0, z: 2, face: 'f0' } },
    ];

    await live.sendMapChange3D('adv-1', 'map-1', changes);

    expect(sendMapChangeMock).toHaveBeenCalledTimes(1);
    expect(sendMapChangeMock).toHaveBeenCalledWith('adv-1', 'map-1', changes);
  });

  test('watchMapChanges3D calls onSnapshotStart before replaying data.changes and onSnapshotComplete after', () => {
    const ctx = setupWatch();
    const base = makeChanges3D({ incremental: false });
    const inc = makeChanges3D({ incremental: true, user: 'user-2' });

    ctx.handlers.onSnapshot({ changes: [base, inc], lastSeq: '2', full: true });

    expect(ctx.onSnapshotStart).toHaveBeenCalledTimes(1);
    expect(ctx.onSnapshotComplete).toHaveBeenCalledTimes(1);
    expect(ctx.onSnapshotStart.mock.invocationCallOrder[0])
      .toBeLessThan(ctx.onNext.mock.invocationCallOrder[0]);
    expect(ctx.onNext.mock.invocationCallOrder[1])
      .toBeLessThan(ctx.onSnapshotComplete.mock.invocationCallOrder[0]);
  });

  test('watchMapChanges3D calls onSnapshotStart and onSnapshotComplete when snapshot data.changes is empty', () => {
    const ctx = setupWatch();

    ctx.handlers.onSnapshot({ changes: [], lastSeq: null, full: true });

    expect(ctx.onNext).not.toHaveBeenCalled();
    expect(ctx.onSnapshotStart).toHaveBeenCalledTimes(1);
    expect(ctx.onSnapshotComplete).toHaveBeenCalledTimes(1);
    expect(ctx.onSnapshotStart.mock.invocationCallOrder[0])
      .toBeLessThan(ctx.onSnapshotComplete.mock.invocationCallOrder[0]);
  });

  test('watchMapChanges3D calls onSnapshotStart and onSnapshotComplete when snapshot contains only incremental rows', () => {
    const ctx = setupWatch();
    const inc1 = makeChanges3D({ incremental: true, user: 'user-1' });
    const inc2 = makeChanges3D({ incremental: true, user: 'user-2' });

    ctx.handlers.onSnapshot({ changes: [inc1, inc2], lastSeq: '2', full: false });

    expect(ctx.onSnapshotStart).toHaveBeenCalledTimes(1);
    expect(ctx.onNext).toHaveBeenCalledTimes(2);
    expect(ctx.onSnapshotComplete).toHaveBeenCalledTimes(1);
    expect(ctx.onSnapshotStart.mock.invocationCallOrder[0])
      .toBeLessThan(ctx.onNext.mock.invocationCallOrder[0]);
    expect(ctx.onNext.mock.invocationCallOrder[1])
      .toBeLessThan(ctx.onSnapshotComplete.mock.invocationCallOrder[0]);
  });

  test('watchMapChanges3D skips snapshot hooks on malformed frame and still fires onSnapshotComplete if onNext throws', () => {
    const ctx = setupWatch();

    ctx.handlers.onSnapshot({ notChanges: [] });
    expect(ctx.onSnapshotStart).not.toHaveBeenCalled();
    expect(ctx.onSnapshotComplete).not.toHaveBeenCalled();

    ctx.onNext.mockImplementationOnce(() => {
      throw new Error('replay boom');
    });
    expect(() =>
      ctx.handlers.onSnapshot({ changes: [makeChanges3D()], lastSeq: '1', full: true })
    ).toThrow('replay boom');
    expect(ctx.onSnapshotStart).toHaveBeenCalledTimes(1);
    expect(ctx.onSnapshotComplete).toHaveBeenCalledTimes(1);
  });
});
