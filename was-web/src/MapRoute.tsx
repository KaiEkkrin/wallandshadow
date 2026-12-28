import { lazy, Suspense, useContext } from 'react';
import { useParams } from 'react-router';

import { is3DMapType } from '@wallandshadow/shared';
import { MapContext } from './components/MapContext';
import Throbber from './components/Throbber';

// Keep 2D and 3D map bundles strictly split so `three/webgpu` only loads for 3D maps.
const Map2DPage = lazy(() => import('./Map'));
const Map3DPage = lazy(() => import('./Map3D'));

function MapRoute() {
  const { adventureId, mapId } = useParams<{ adventureId: string; mapId: string }>();
  const { map } = useContext(MapContext);

  if (!map || (adventureId !== undefined && map.adventureId !== adventureId) || (mapId !== undefined && map.id !== mapId)) {
    return <Throbber />;
  }

  if (is3DMapType(map.record.ty)) {
    return (
      <Suspense fallback={<Throbber />}>
        <Map3DPage key={`${map.adventureId}:${map.id}`} map={map} />
      </Suspense>
    );
  }

  return (
    <Suspense fallback={<Throbber />}>
      <Map2DPage />
    </Suspense>
  );
}

export default MapRoute;
