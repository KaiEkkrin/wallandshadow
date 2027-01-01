import { Observable } from 'rxjs';
import { switchMap } from 'rxjs/operators';
import { is3DMapType, IAdventureIdentified, IMap } from '@wallandshadow/shared';
import type { IMapContext } from '../components/interfaces';
import type { MapState, MapStateMachine } from './mapStateMachine';

export interface IMapContextStreamDeps {
  createDefaultState: () => MapState;
  getStateMachine: (m: IAdventureIdentified<IMap>) => MapStateMachine;
  watchChanges: (m: IAdventureIdentified<IMap>, sm: MapStateMachine) => (() => void) | undefined;
  onMapSwitch?: () => void;
}

/**
 * Maps a stream of map metadata updates into atomic IMapContext snapshots so
 * subscribers never observe mismatched map / stateMachine pairs.
 *
 * When 2D state-machine creation throws (for example, WebGL context creation
 * failing in headless Firefox), this still emits the loaded 2D map metadata
 * with `stateMachine: undefined` before propagating the error. That allows
 * MapRoute to mount the 2D Map shell (Navigation + MapControls) instead of
 * stranding the user on a bare Throbber.
 */
export function createMapContextStream(
  watchMap: Observable<IAdventureIdentified<IMap>>,
  deps: IMapContextStreamDeps
): Observable<IMapContext> {
  let active2dSm: MapStateMachine | undefined = undefined;

  return watchMap.pipe(switchMap(m => {
    deps.onMapSwitch?.();

    if (is3DMapType(m.record.ty)) {
      if (active2dSm !== undefined) {
        active2dSm.setMount(undefined);
        active2dSm = undefined;
      }
      return new Observable<IMapContext>(sub => {
        sub.next({
          map: m,
          mapState: deps.createDefaultState(),
          stateMachine: undefined,
        });
      });
    }

    return new Observable<IMapContext>(sub => {
      let sm: MapStateMachine;
      try {
        sm = deps.getStateMachine(m);
      } catch (e) {
        if (active2dSm !== undefined) {
          active2dSm.setMount(undefined);
          active2dSm = undefined;
        }
        sub.next({
          map: m,
          mapState: deps.createDefaultState(),
          stateMachine: undefined,
        });
        sub.error(e);
        return undefined;
      }

      if (active2dSm !== undefined && active2dSm !== sm) {
        active2dSm.setMount(undefined);
      }
      active2dSm = sm;

      const stop = deps.watchChanges(m, sm);
      const stateSub = sm.state.subscribe({
        next: st => sub.next({ map: sm.map, mapState: st, stateMachine: sm }),
        error: err => sub.error(err),
      });

      return () => {
        stateSub.unsubscribe();
        stop?.();
      };
    });
  }));
}
