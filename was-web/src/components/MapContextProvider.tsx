import { useEffect, useState, useContext, useReducer } from 'react';

import { is3DMapType, trackChanges, IAdventureIdentified, IMap } from '@wallandshadow/shared';
import { MapLifecycleManager } from '../models/mapLifecycleManager';
import { createDefaultState, MapStateMachine } from '../models/mapStateMachine';
import { networkStatusTracker } from '../models/networkStatusTracker';
import { watchChangesAndConsolidate } from '../models/mapChangeConsolidator';
import { forgetMap, markMapRecent } from '../services/recentMaps';
import { logError } from '../services/consoleLogger';

import { AdventureContext } from './AdventureContext';
import { MapContext } from './MapContext';
import { IContextProviderProps, IMapContext } from './interfaces';
import { ProfileContext } from './ProfileContext';
import { StatusContext } from './StatusContext';
import { UserContext } from './UserContext';

import { useLocation } from 'react-router';
import { from, Observable } from 'rxjs';
import { map, share, first, switchMap } from 'rxjs/operators';
import { v7 as uuidv7 } from 'uuid';

function MapContextProvider(props: IContextProviderProps) {
  const { api, live, resolveImageUrl, user } = useContext(UserContext);
  const { profile } = useContext(ProfileContext);
  const { toasts } = useContext(StatusContext);
  const { spriteManager, players } = useContext(AdventureContext);

  const location = useLocation();

  // We need to re-create the map lifecycle manager only when the user login changes
  // (I expect this will still leak resources but it'll be rare)
  const [lcm, setLcm] = useReducer(
    (state: MapLifecycleManager | undefined, action: MapLifecycleManager | undefined) => {
      state?.dispose();
      return action;
    }, undefined
  );

  useEffect(() => {
    const uid = user?.uid;
    if (!live || !resolveImageUrl || !uid) {
      setLcm(undefined);
      return;
    }

    setLcm(new MapLifecycleManager(live, logError, resolveImageUrl, uid));
  }, [live, resolveImageUrl, user]);

  // Watch the map when it changes.
  const [mapContext, setMapContext] = useState<IMapContext>({ mapState: createDefaultState() });
  useEffect(() => {
    const matches = /^\/adventure\/([^/]+)\/map\/([^/]+)$/.exec(location?.pathname);
    if (!lcm || !matches || !profile || !spriteManager || !api || !live) {
      return undefined;
    }

    const [adventureId, mapId] = [matches[1], matches[2]];
    console.debug('[MapContextProvider] Setting up map watch for:', adventureId, mapId);

    // How to handle a map load failure.
    function couldNotLoad(message: string) {
      console.warn('[MapContextProvider] couldNotLoad called with message:', message);
      if (lcm) {
        forgetMap(lcm.uid, mapId);
      }

      toasts.next({
        id: uuidv7(),
        record: { title: 'Error loading map', message: message }
      });
    }

    // We're going to do several things with this.
    // To properly stop a published observable we need to smuggle out the
    // underlying stop function
    let stopWatchingMap: (() => void) | undefined = undefined;
    const watchMap = new Observable<IAdventureIdentified<IMap>>(sub => {
      stopWatchingMap = live.watchMap(
        mapId,
        m => {
          if (m === undefined) {
            sub.error("That map does not exist.");
          } else {
            sub.next({ adventureId: adventureId, id: mapId, record: m });
          }
        },
        e => sub.error(e),
      );
      return stopWatchingMap;
    }).pipe(share());

    // On first load, register the map as recent.
    const registerAsRecentSub = watchMap.pipe(first()).subscribe({
      next: m => markMapRecent(lcm.uid, {
        adventureId: m.adventureId,
        id: m.id,
        name: m.record.name,
        description: m.record.description,
        ty: m.record.ty,
        imagePath: m.record.imagePath,
      }),
      error: e => logError(`Error registering map ${adventureId}/${mapId} as recent`, e),
    });

    const consolidateSub = watchMap.pipe(first(), switchMap(m =>
      from((async () => {
        console.debug(`consolidating map changes for ${m.adventureId}/${m.id}`);
        await api.consolidateMap(m.adventureId, m.id, false);
      })())
    )).subscribe(
      () => {},
      e => logError(`Error consolidating map ${adventureId}/${mapId} changes`, e)
    );

    // Provide the map state machine (2D) or metadata-only context (3D), updating
    // atomically so subscribers never observe mismatched map / stateMachine pairs.
    let active2dSm: MapStateMachine | undefined = undefined;
    const watchSub = watchMap.pipe(switchMap(m => {
      networkStatusTracker.clear();
      if (is3DMapType(m.record.ty)) {
        if (active2dSm !== undefined) {
          active2dSm.setMount(undefined);
          active2dSm = undefined;
        }
        return new Observable<IMapContext>(sub => {
          sub.next({
            map: m,
            mapState: createDefaultState(),
            stateMachine: undefined,
          });
        });
      }

      return new Observable<MapStateMachine>(sub => {
        const sm = lcm.getStateMachine(m, profile, spriteManager);
        if (active2dSm !== undefined && active2dSm !== sm) {
          active2dSm.setMount(undefined);
        }
        active2dSm = sm;

        const stop = watchChangesAndConsolidate(
          live,
          api,
          m.adventureId,
          m.id,
          chs => {
            networkStatusTracker.onChanges(chs);
            return trackChanges(m.record, sm.changeTracker, chs.chs, chs.user);
          },
          () => sm.changeTracker.clear(),
          e => logError("Error watching map changes", e)
        );

        sub.next(sm);
        return stop;
      }).pipe(
        switchMap(sm => sm.state.pipe(map(st => ({
          map: sm.map, mapState: st, stateMachine: sm
        }))))
      );
    })).subscribe(
      setMapContext,
      e => {
        logError(`Error watching changes of map ${adventureId}/${mapId}`, e);
        couldNotLoad(String(e?.message));
      }
    );

    return () => {
      watchSub.unsubscribe();
      consolidateSub.unsubscribe();
      registerAsRecentSub.unsubscribe();
      stopWatchingMap?.();
    };
  }, [
    api, live, lcm, location,
    profile, setMapContext, spriteManager, toasts
  ]);

  // Scribble outline colours derive from the adventure's players.
  const stateMachine = mapContext.stateMachine;
  useEffect(() => {
    stateMachine?.setScribblePlayers(players.map(p => p.playerId));
  }, [stateMachine, players]);

  return (
    <MapContext.Provider value={mapContext}>
      {props.children}
    </MapContext.Provider>
  );
}

export default MapContextProvider;