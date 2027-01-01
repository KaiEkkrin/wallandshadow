import { describe, expect, test, vi } from 'vitest';
import { BehaviorSubject, Subject } from 'rxjs';
import { IAdventureIdentified, IMap, MapType } from '@wallandshadow/shared';
import type { IMapContext } from '../../src/components/interfaces';
import type { MapState, MapStateMachine } from '../../src/models/mapStateMachine';
import { createMapContextStream } from '../../src/models/mapContextStream';

function makeDefaultState(): MapState {
  return {
    seeEverything: false,
    isOwner: false,
    tokens: [],
    annotations: [],
    zoom: 1,
    objectCount: 0,
  };
}

function makeMap(id: string, ty: MapType): IAdventureIdentified<IMap> {
  return {
    adventureId: 'adv-1',
    id,
    record: {
      name: `Map ${id}`,
      description: '',
      adventureName: 'Test Adventure',
      owner: 'owner-1',
      ty,
      ffa: false,
      imagePath: '',
    },
  };
}

function makeFakeStateMachine(map: IAdventureIdentified<IMap>, initialState: MapState) {
  const state = new BehaviorSubject<MapState>(initialState);
  const setMount = vi.fn();
  const sm = {
    map,
    state,
    setMount,
  } as unknown as MapStateMachine;
  return { sm, state, setMount };
}

describe('createMapContextStream', () => {
  test('emits 2D map metadata with stateMachine=undefined before erroring when getStateMachine throws (WebGL unavailable)', () => {
    const watchMap = new Subject<IAdventureIdentified<IMap>>();
    const map2d = makeMap('map-2d', MapType.Square);
    const webglError = new Error('THREE.WebGLRenderer: Error creating WebGL context.');

    const emissions: IMapContext[] = [];
    const errors: unknown[] = [];

    const stream = createMapContextStream(watchMap, {
      createDefaultState: makeDefaultState,
      getStateMachine: () => {
        throw webglError;
      },
      watchChanges: vi.fn(() => vi.fn()),
    });

    stream.subscribe({
      next: ctx => emissions.push(ctx),
      error: err => errors.push(err),
    });

    watchMap.next(map2d);

    // MapRoute needs the loaded 2D map metadata in context so it mounts the
    // 2D Map shell (Navigation + MapControls) instead of stranding the user
    // on a bare Throbber when WebGL context creation fails.
    expect(emissions).toHaveLength(1);
    expect(emissions[0].map).toEqual(map2d);
    expect(emissions[0].stateMachine).toBeUndefined();
    expect(emissions[0].mapState).toEqual(makeDefaultState());
    expect(errors).toEqual([webglError]);
  });

  test('emits state machine updates for healthy 2D maps and cleans up on unsubscribe', () => {
    const watchMap = new Subject<IAdventureIdentified<IMap>>();
    const map2d = makeMap('map-2d', MapType.Hex);
    const initialState = makeDefaultState();
    const { sm, state } = makeFakeStateMachine(map2d, initialState);
    const stop = vi.fn();

    const emissions: IMapContext[] = [];
    const sub = createMapContextStream(watchMap, {
      createDefaultState: makeDefaultState,
      getStateMachine: () => sm,
      watchChanges: () => stop,
    }).subscribe(ctx => emissions.push(ctx));

    watchMap.next(map2d);
    expect(emissions).toHaveLength(1);
    expect(emissions[0]).toEqual({ map: map2d, mapState: initialState, stateMachine: sm });

    const updatedState: MapState = { ...initialState, zoom: 2 };
    state.next(updatedState);
    expect(emissions).toHaveLength(2);
    expect(emissions[1]).toEqual({ map: map2d, mapState: updatedState, stateMachine: sm });

    sub.unsubscribe();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  test('unmounts prior 2D state machine when switching to a 3D map or a failed 2D map', () => {
    const watchMap = new Subject<IAdventureIdentified<IMap>>();
    const map2d = makeMap('map-2d', MapType.Square);
    const map3d = makeMap('map-3d', MapType.Square3D);
    const { sm, setMount } = makeFakeStateMachine(map2d, makeDefaultState());
    const getStateMachine = vi.fn(() => sm);
    const stop = vi.fn();

    const emissions: IMapContext[] = [];
    const sub = createMapContextStream(watchMap, {
      createDefaultState: makeDefaultState,
      getStateMachine,
      watchChanges: () => stop,
    }).subscribe(ctx => emissions.push(ctx));

    watchMap.next(map2d);
    expect(getStateMachine).toHaveBeenCalledTimes(1);

    watchMap.next(map3d);
    expect(getStateMachine).toHaveBeenCalledTimes(1);
    expect(setMount).toHaveBeenCalledWith(undefined);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(emissions.at(-1)).toEqual({
      map: map3d,
      mapState: makeDefaultState(),
      stateMachine: undefined,
    });

    sub.unsubscribe();
  });
});
