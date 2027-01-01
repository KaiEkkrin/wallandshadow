import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { CHANGES_3D_VERSION, type Changes3D, type IApi, type ILiveData } from '@wallandshadow/shared';

import { watchChanges3DAndConsolidate } from '../src/models/mapChangeConsolidator';

const adventureId = 'adv-1';
const mapId = 'map-1';

function baseChange3D(resync = false): Changes3D {
  return { v: CHANGES_3D_VERSION, chs: [], incremental: false, resync, user: 'u' };
}

function incrementalChange3D(): Changes3D {
  return { v: CHANGES_3D_VERSION, chs: [], incremental: true, resync: false, user: 'u' };
}

// Consolidators created by setup(), disposed in afterEach: an invalid
// incremental lazily subscribes an RxJS interval()-backed timer that would
// otherwise outlive the test.
const created: Array<(() => void) | undefined> = [];

function setup(opts: {
  onNextResult?: (chs: Changes3D) => boolean;
  resyncIntervalMillis?: number;
  onSnapshotStart?: () => void;
  onSnapshotComplete?: () => void;
} = {}) {
  const onNextResult = opts.onNextResult ?? (() => true);

  const onNext = vi.fn((chs: Changes3D) => onNextResult(chs));
  const onReset = vi.fn();
  const onError = vi.fn();

  let feed: (chs: Changes3D) => void = () => { throw new Error('not subscribed'); };
  let feedSubscribed: () => void = () => {};
  let capturedSnapshotStart: (() => void) | undefined;
  let capturedSnapshotComplete: (() => void) | undefined;
  const stopWatching = vi.fn();

  const watchMapChanges = vi.fn();
  const watchMapChanges3D = vi.fn((
    _mapId: string,
    next: (chs: Changes3D) => void,
    _err?: (e: Error) => void,
    subscribed?: () => void,
    snapshotStart?: () => void,
    snapshotComplete?: () => void,
  ) => {
    feed = next;
    feedSubscribed = subscribed ?? (() => {});
    capturedSnapshotStart = snapshotStart;
    capturedSnapshotComplete = snapshotComplete;
    return stopWatching;
  });

  const live = {
    watchMapChanges,
    watchMapChanges3D,
  } as unknown as ILiveData;

  const consolidateMap = vi.fn().mockResolvedValue(undefined);
  const api = { consolidateMap } as unknown as IApi;

  const stop = watchChanges3DAndConsolidate(
    live,
    api,
    adventureId,
    mapId,
    onNext,
    onReset,
    onError,
    opts.resyncIntervalMillis,
    opts.onSnapshotStart,
    opts.onSnapshotComplete,
  );

  created.push(stop);
  return {
    onNext, onReset, onError, consolidateMap, stopWatching, stop,
    watchMapChanges, watchMapChanges3D,
    feed: (chs: Changes3D) => feed(chs),
    feedSubscribed: () => feedSubscribed(),
    triggerSnapshotStart: () => capturedSnapshotStart?.(),
    triggerSnapshotComplete: () => capturedSnapshotComplete?.(),
  };
}

beforeEach(() => {
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});

afterEach(() => {
  created.forEach(stop => stop?.());
  created.length = 0;
  vi.restoreAllMocks();
});

describe('watchChanges3DAndConsolidate', () => {
  test('returns undefined when live or api is undefined', () => {
    const onNext = vi.fn(() => true);
    expect(watchChanges3DAndConsolidate(undefined, {} as IApi, adventureId, mapId, onNext, () => {}))
      .toBeUndefined();
    expect(watchChanges3DAndConsolidate({} as ILiveData, undefined, adventureId, mapId, onNext, () => {}))
      .toBeUndefined();
  });

  test('subscribes via watchMapChanges3D and not watchMapChanges', () => {
    const ctx = setup();
    expect(ctx.watchMapChanges3D).toHaveBeenCalledTimes(1);
    expect(ctx.watchMapChanges).not.toHaveBeenCalled();
  });

  test('a base Changes3D triggers onReset() then onNext(chs)', () => {
    const ctx = setup();
    const base = baseChange3D();
    ctx.feed(base);

    expect(ctx.onReset).toHaveBeenCalledTimes(1);
    expect(ctx.onNext).toHaveBeenCalledTimes(1);
    expect(ctx.onNext).toHaveBeenCalledWith(base);
    expect(ctx.onReset.mock.invocationCallOrder[0])
      .toBeLessThan(ctx.onNext.mock.invocationCallOrder[0]);
  });

  test('a duplicate non-resync base Changes3D is skipped once the base is seen', () => {
    const ctx = setup();
    ctx.feed(baseChange3D());
    ctx.onReset.mockClear();
    ctx.onNext.mockClear();

    ctx.feed(baseChange3D());

    expect(ctx.onReset).not.toHaveBeenCalled();
    expect(ctx.onNext).not.toHaveBeenCalled();
  });

  test('a resync base Changes3D is re-applied even after the base is seen', () => {
    const ctx = setup();
    ctx.feed(baseChange3D());
    ctx.onReset.mockClear();
    ctx.onNext.mockClear();

    ctx.feed(baseChange3D(true));

    expect(ctx.onReset).toHaveBeenCalledTimes(1);
    expect(ctx.onNext).toHaveBeenCalledTimes(1);
  });

  test('the onSubscribed full-reload signal re-arms base-change application', () => {
    const ctx = setup();
    ctx.feed(baseChange3D());
    ctx.feedSubscribed();
    ctx.onReset.mockClear();
    ctx.onNext.mockClear();

    ctx.feed(baseChange3D());

    expect(ctx.onReset).toHaveBeenCalledTimes(1);
    expect(ctx.onNext).toHaveBeenCalledTimes(1);
  });

  test('a fatal base failure reports map corruption and throws', () => {
    const ctx = setup({ onNextResult: () => false });

    expect(() => ctx.feed(baseChange3D())).toThrow('Invalid base change -- map corrupt');
    expect(ctx.onError).toHaveBeenCalledWith('Invalid base change -- map corrupt');
  });

  test('a failed incremental change triggers api.consolidateMap(adventureId, mapId, true)', () => {
    const ctx = setup({ onNextResult: chs => chs.incremental === false });

    ctx.feed(incrementalChange3D());

    expect(ctx.consolidateMap).toHaveBeenCalledWith(adventureId, mapId, true);
  });

  test('rapid invalid incrementals are throttled to a single resync', () => {
    const ctx = setup({
      onNextResult: chs => chs.incremental === false,
      resyncIntervalMillis: 5000,
    });

    ctx.feed(incrementalChange3D());
    ctx.feed(incrementalChange3D());

    expect(ctx.consolidateMap).toHaveBeenCalledTimes(1);
  });

  test('a counted run of valid incrementals triggers a regular consolidate', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const ctx = setup();

    for (let i = 0; i < 99; i++) {
      ctx.feed(incrementalChange3D());
    }
    expect(ctx.consolidateMap).not.toHaveBeenCalled();

    ctx.feed(incrementalChange3D());

    expect(ctx.consolidateMap).toHaveBeenCalledTimes(1);
    expect(ctx.consolidateMap).toHaveBeenCalledWith(adventureId, mapId, false);
  });

  test('the returned disposer stops watching', () => {
    const ctx = setup();
    expect(ctx.stop).toBeDefined();
    ctx.stop?.();
    expect(ctx.stopWatching).toHaveBeenCalledTimes(1);
  });

  test('forwards onSnapshotStart and onSnapshotComplete through to live.watchMapChanges3D', () => {
    const onSnapshotStart = vi.fn();
    const onSnapshotComplete = vi.fn();
    const ctx = setup({ onSnapshotStart, onSnapshotComplete });

    expect(ctx.watchMapChanges3D).toHaveBeenCalledWith(
      mapId,
      expect.any(Function),
      expect.any(Function),
      expect.any(Function),
      onSnapshotStart,
      onSnapshotComplete,
    );

    ctx.triggerSnapshotStart();
    ctx.triggerSnapshotComplete();
    expect(onSnapshotStart).toHaveBeenCalledTimes(1);
    expect(onSnapshotComplete).toHaveBeenCalledTimes(1);
  });
});
