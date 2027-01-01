import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import * as React from 'react';
import { Link } from 'react-router';
import type { Subscription } from 'rxjs';

import './App.css';
import './Map.css';
import './components/map3d/Map3D.css';

import {
  type IAdventureIdentified,
  type IAnnotation,
  type IAnnotation3D,
  type IImage,
  type IMap,
  type IPositionedAnnotation,
  type IToken3D,
  type ITokenProperties,
  MAP_CONTAINER_CLASS,
  MapType,
  type MapType3D,
  type TokenSize,
  createTokenSizes,
  defaultGridCoord,
  getUserPolicy,
  is3DMapType,
} from '@wallandshadow/shared';

import { AdventureContext } from './components/AdventureContext';
import CharacterTokenEditorModal from './components/CharacterTokenEditorModal';
import { addToast } from './components/extensions';
import ImageDeletionModal from './components/ImageDeletionModal';
import MapAnnotations from './components/MapAnnotations';
import { ShowAnnotationFlags } from './components/MapAnnotations.types';
import LightEditor3D from './components/map3d/LightEditor3D';
import Map3DContextMenu from './components/map3d/Map3DContextMenu';
import Map3DControls from './components/map3d/Map3DControls';
import Map3DDebugOverlay from './components/map3d/Map3DDebugOverlay';
import Map3DSettingsModal from './components/map3d/Map3DSettingsModal';
import Map3DTokenOverlays from './components/map3d/Map3DTokenOverlays';
import Unsupported3DBrowser from './components/map3d/Unsupported3DBrowser';
import MapInfo from './components/MapInfo';
import Navigation from './components/Navigation';
import NetworkStatusBadge from './components/NetworkStatusBadge';
import NoteEditorModal from './components/NoteEditorModal';
import { ProfileContext } from './components/ProfileContext';
import { RequireLoggedIn } from './components/RequireLoggedIn';
import { StatusContext } from './components/StatusContext';
import Throbber from './components/Throbber';
import TokenDeletionModal from './components/TokenDeletionModal';
import TokenEditorModal from './components/TokenEditorModal';
import { UserContext } from './components/UserContext';
import { useDocumentTitle } from './hooks/useDocumentTitle';
import { useNetworkStatus } from './hooks/useNetworkStatus';
import { watchChanges3DAndConsolidate } from './models/mapChangeConsolidator';
import { networkStatusTracker } from './models/networkStatusTracker';
import { detect3DCapability } from './models/three3d/capability3d';
import {
  type DisplaySettings3D,
  loadDisplaySettings3D,
} from './models/three3d/displaySettings3d';
import {
  Drawing3D,
  type Drawing3DMarqueeRect,
  type ProjectedNote3D,
  type ProjectedTokenOverlay3D,
} from './models/three3d/drawing3d';
import {
  Map3DStateMachine,
  type Map3DStateSnapshot,
  type VisionMode3D,
} from './models/three3d/map3dStateMachine';
import {
  Map3DUi,
  type Map3DUiState,
  createDefaultMap3DUiState,
  isAny3DEditorOpen,
  isEditable3DEventTarget,
} from './models/three3d/map3dUi';
import { logError } from './services/consoleLogger';

const MIN_CAMERA_ZOOM = 5.01;
const MAX_CAMERA_ZOOM = 64.99;

interface UnsupportedState {
  reason: 'safari' | 'no-gpu';
  message: string;
}

function tokenSize3DToString(size: IToken3D['size']): TokenSize {
  switch (size) {
    case 2:
      return '2';
    case 3:
      return '3';
    case 4:
      return '4';
    default:
      return '1';
  }
}

function toTokenProperties(token: IToken3D): ITokenProperties {
  return {
    id: token.id,
    colour: token.colour,
    players: [...token.players],
    size: tokenSize3DToString(token.size),
    text: token.text,
    note: token.note,
    noteVisibleToPlayers: token.noteVisibleToPlayers,
    characterId: token.characterId,
    sprites: token.sprites.map(s => ({ ...s })),
    outline: false,
  };
}

function toAnnotation2D(note: IAnnotation3D): IAnnotation {
  return {
    id: note.id,
    colour: note.colour,
    text: note.text,
    visibleToPlayers: note.visibleToPlayers,
    position: { x: note.position.x, y: note.position.z },
  };
}

function toPositionedAnnotation(
  note: ProjectedNote3D,
  viewportWidth: number,
  viewportHeight: number
): IPositionedAnnotation {
  // MapAnnotations expects NDC [-1, 1] with +Y at top (bottom CSS offset),
  // whereas ProjectedNote3D emits viewport CSS pixel coordinates.
  const ndcX = viewportWidth > 0 ? (note.clientX / viewportWidth) * 2 - 1 : 0;
  const ndcY = viewportHeight > 0 ? 1 - (note.clientY / viewportHeight) * 2 : 0;
  // MapAnnotations classifies token notes via case-sensitive `startsWith("Token")`.
  const id = note.id.startsWith('token:') ? `Token:${note.id.slice(6)}` : note.id;
  return {
    id,
    colour: note.colour,
    text: note.text,
    visibleToPlayers: note.visibleToPlayers,
    position: defaultGridCoord,
    clientX: ndcX,
    clientY: ndcY,
  };
}

export interface IMap3DProps {
  map: IAdventureIdentified<IMap>;
}

function Map3D({ map }: IMap3DProps) {
  const { api, live, user, resolveImageUrl, forceReconnect } = useContext(UserContext);
  const { adventure, players, spriteManager, presence, viewerCurrentMapId } =
    useContext(AdventureContext);
  const { profile } = useContext(ProfileContext);
  const statusContext = useContext(StatusContext);

  const canvasContainerRef = useRef<HTMLDivElement>(null);
  const drawingRef = useRef<Drawing3D | null>(null);
  const smRef = useRef<Map3DStateMachine | null>(null);
  const uiRef = useRef<Map3DUi | null>(null);

  const [ui, setUi] = useState<Map3DUi | null>(null);
  const [uiState, setUiState] = useState<Map3DUiState>(() => createDefaultMap3DUiState(0));
  const [mapState, setMapState] = useState<Map3DStateSnapshot | undefined>(undefined);
  const [tokenOverlays, setTokenOverlays] = useState<readonly ProjectedTokenOverlay3D[]>([]);
  const [projectedNotes, setProjectedNotes] = useState<readonly ProjectedNote3D[]>([]);
  const [displaySettings, setDisplaySettings] = useState<DisplaySettings3D>(() =>
    loadDisplaySettings3D()
  );
  const [unsupported, setUnsupported] = useState<UnsupportedState | null>(null);
  const [isInitializing, setIsInitializing] = useState(true);
  const [hasLoadedBase, setHasLoadedBase] = useState(false);
  const [imageToDelete, setImageToDelete] = useState<IImage | undefined>(undefined);

  const [viewportSize, setViewportSize] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1,
    height: typeof window !== 'undefined' ? window.innerHeight : 1,
  }));

  const [visionMode, setVisionMode] = useState<VisionMode3D>('all');
  const [groupVisionColours, setGroupVisionColours] = useState<ReadonlySet<number>>(
    () => new Set([0])
  );
  const [showAnnotationFlags, setShowAnnotationFlags] = useState(ShowAnnotationFlags.All);
  const [customAnnotationFlags, setCustomAnnotationFlags] = useState(false);
  const [marqueeRect, setMarqueeRect] = useState<Drawing3DMarqueeRect | null>(null);

  const pointerActiveRef = useRef(false);
  const marqueeOriginRef = useRef<{ x: number; y: number } | null>(null);
  const warmupStartedRef = useRef(false);

  const isOwner = map.record.owner === user?.uid;
  const gridType: MapType3D = is3DMapType(map.record.ty) ? map.record.ty : MapType.Square3D;

  const userPolicy = useMemo(() => {
    if (!isOwner || profile === undefined) {
      return undefined;
    }
    return getUserPolicy(profile.level);
  }, [isOwner, profile]);

  // Keep latest values in refs so async renderer init always picks up current props/state.
  const mapRef = useRef(map);
  const playersRef = useRef(players);
  const userPolicyRef = useRef(userPolicy);
  const displaySettingsRef = useRef(displaySettings);
  const visionModeRef = useRef(visionMode);
  const groupVisionColoursRef = useRef(groupVisionColours);
  const uiStateRef = useRef(uiState);

  useEffect(() => {
    mapRef.current = map;
  }, [map]);
  useEffect(() => {
    playersRef.current = players;
  }, [players]);
  useEffect(() => {
    userPolicyRef.current = userPolicy;
  }, [userPolicy]);
  useEffect(() => {
    displaySettingsRef.current = displaySettings;
  }, [displaySettings]);
  useEffect(() => {
    visionModeRef.current = visionMode;
  }, [visionMode]);
  useEffect(() => {
    groupVisionColoursRef.current = groupVisionColours;
  }, [groupVisionColours]);
  useEffect(() => {
    uiStateRef.current = uiState;
  }, [uiState]);

  const [resyncCount, setResyncCount] = useState(0);
  const { status: networkStatus, isConnected, rttAverage, reconnectCount } = useNetworkStatus();
  useEffect(() => {
    const sub = networkStatusTracker.resyncCount.subscribe(setResyncCount);
    return () => sub.unsubscribe();
  }, []);

  const documentTitle = useMemo(() => {
    if (!map.record.adventureName || !map.record.name) return undefined;
    return `${map.record.adventureName} | ${map.record.name}`;
  }, [map.record.adventureName, map.record.name]);
  useDocumentTitle(documentTitle);

  const title = useMemo(() => {
    const adventureLink = `/adventure/${map.adventureId}`;
    const mapLink = `/adventure/${map.adventureId}/map/${map.id}`;
    const objectsString =
      userPolicy === undefined || mapState === undefined
        ? undefined
        : `(${mapState.objectCount}/${userPolicy.objects})`;
    return (
      <div style={{ overflowWrap: 'normal', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
        <span>
          <Link aria-label="Link to this adventure" to={adventureLink}>
            {map.record.adventureName}
          </Link>{' '}
          |{' '}
          <Link aria-label="Link to this map" to={mapLink}>
            {map.record.name}
          </Link>{' '}
          {objectsString}
        </span>
        <NetworkStatusBadge
          status={networkStatus}
          isConnected={isConnected}
          rttAverage={rttAverage}
          reconnectCount={reconnectCount}
        />
      </div>
    );
  }, [
    map.adventureId,
    map.id,
    map.record.adventureName,
    map.record.name,
    userPolicy,
    mapState,
    networkStatus,
    isConnected,
    rttAverage,
    reconnectCount,
  ]);

  // Hide page scrollbars while mounted, matching 2D Map.tsx.
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  // Track viewport size for NDC note projection and context-menu clamping.
  useEffect(() => {
    const handleResize = () => {
      setViewportSize({ width: window.innerWidth, height: window.innerHeight });
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Initialize capability check, Drawing3D, Map3DStateMachine, Map3DUi, and change stream.
  const mapAdventureId = map.adventureId;
  const mapId = map.id;
  const mapType = map.record.ty;
  const uid = user?.uid;

  useEffect(() => {
    if (!api || !live || !uid || !is3DMapType(mapType)) {
      return undefined;
    }
    const activeApi = api;
    const activeLive = live;
    const activeUid = uid;

    let cancelled = false;
    let drawing: Drawing3D | null = null;
    let sm: Map3DStateMachine | null = null;
    let stateSub: Subscription | null = null;
    let stopWatching: (() => void) | undefined = undefined;

    warmupStartedRef.current = false;
    setUnsupported(null);
    setIsInitializing(true);
    setHasLoadedBase(false);
    setTokenOverlays([]);
    setProjectedNotes([]);

    async function boot() {
      const capability = await detect3DCapability();
      if (cancelled) {
        return;
      }
      if (!capability.supported) {
        console.warn('3D map unsupported on this browser:', capability.reason, capability.message);
        setIsInitializing(false);
        setUnsupported({ reason: capability.reason, message: capability.message });
        return;
      }

      const container = canvasContainerRef.current;
      if (!container) {
        setIsInitializing(false);
        return;
      }

      const localDrawing = new Drawing3D();
      try {
        await localDrawing.init(container, displaySettingsRef.current, {
          deferRenderUntilWarmup: true,
        });
      } catch (err: unknown) {
        localDrawing.dispose();
        if (cancelled) {
          return;
        }
        logError('Failed to initialize 3D map renderer', err);
        const message = err instanceof Error ? err.message : String(err);
        setIsInitializing(false);
        setUnsupported({
          reason: 'no-gpu',
          message: `3D graphics failed to initialize: ${message}`,
        });
        return;
      }

      if (cancelled) {
        localDrawing.dispose();
        return;
      }

      drawing = localDrawing;
      drawingRef.current = localDrawing;

      const localSm = new Map3DStateMachine({
        map: mapRef.current,
        uid: activeUid,
        sendChanges: (advId, mId, chs) => activeLive.sendMapChange3D(advId, mId, chs),
        userPolicy: userPolicyRef.current,
        drawing: localDrawing,
        displaySettings: displaySettingsRef.current,
        spriteManager,
        resolveImageUrl,
        onError: (msg, err) => {
          if (err !== undefined) {
            logError(msg, err);
          } else {
            console.warn(msg);
          }
          addToast(statusContext, { title: '3D map error', message: msg });
        },
        onOverlaysUpdate: (tokens, notes) => {
          if (cancelled) return;
          setTokenOverlays(tokens);
          setProjectedNotes(notes);
        },
      });
      sm = localSm;
      smRef.current = localSm;
      localSm.setPlayers(playersRef.current);
      localSm.setVisionMode(visionModeRef.current, groupVisionColoursRef.current);

      const localUi = new Map3DUi({
        stateMachine: localSm,
        setState: nextState => {
          if (!cancelled) {
            setUiState(nextState);
          }
        },
        onError: (msg, err) => {
          if (err !== undefined) {
            logError(msg, err);
          } else {
            console.warn(msg);
          }
          addToast(statusContext, { title: 'Cannot complete action', message: msg });
        },
      });
      uiRef.current = localUi;
      setUi(localUi);
      setUiState(localUi.getState());

      stateSub = localSm.state$.subscribe(snapshot => {
        if (!cancelled) {
          setMapState(snapshot);
        }
      });

      networkStatusTracker.clear();
      stopWatching = watchChanges3DAndConsolidate(
        activeLive,
        activeApi,
        mapAdventureId,
        mapId,
        chs => {
          networkStatusTracker.onChanges(chs);
          const applied = localSm.applyIncomingChanges(chs);
          if (!cancelled && !chs.incremental && applied) {
            setHasLoadedBase(true);
          }
          return applied;
        },
        () => localSm.clearTracker(),
        (msg, err) => logError(msg, err),
        undefined,
        () => {
          if (!cancelled) {
            localSm.beginBatch();
          }
        },
        () => {
          if (cancelled) {
            return;
          }
          localSm.endBatch();
          if (warmupStartedRef.current) {
            return;
          }
          warmupStartedRef.current = true;
          setHasLoadedBase(true);
          void localDrawing
            .warmupAndRenderFirstFrame()
            .catch((err: unknown) => {
              if (!cancelled) {
                logError('Failed to warm up 3D map renderer', err);
              }
            })
            .finally(() => {
              if (!cancelled) {
                setIsInitializing(false);
              }
            });
        }
      );
    }

    void boot();

    return () => {
      cancelled = true;
      pointerActiveRef.current = false;
      marqueeOriginRef.current = null;
      stopWatching?.();
      stopWatching = undefined;
      stateSub?.unsubscribe();
      stateSub = null;
      // Map3DStateMachine.dispose() does NOT dispose Drawing3D; Map3D owns disposal.
      if (sm !== null) {
        sm.setDrawing(null);
        sm.dispose();
        sm = null;
      }
      smRef.current = null;
      uiRef.current = null;
      setUi(null);
      drawingRef.current = null;
      if (drawing !== null) {
        drawing.dispose();
        drawing = null;
      }
    };
  }, [
    api,
    live,
    uid,
    mapAdventureId,
    mapId,
    mapType,
    spriteManager,
    resolveImageUrl,
    statusContext,
  ]);

  // Synchronize live metadata, players, policy, vision mode, and display settings.
  useEffect(() => {
    const sm = smRef.current;
    if (sm && map.record.ty === sm.gridType) {
      sm.setMap(map);
    }
  }, [map]);

  useEffect(() => {
    smRef.current?.setPlayers(players);
  }, [players]);

  useEffect(() => {
    smRef.current?.setUserPolicy(userPolicy);
  }, [userPolicy]);

  useEffect(() => {
    smRef.current?.setVisionMode(visionMode, groupVisionColours);
  }, [visionMode, groupVisionColours]);

  useEffect(() => {
    smRef.current?.setDisplaySettings(displaySettings);
  }, [displaySettings]);

  // Clear visual marquee when switching out of select mode or opening an editor.
  useEffect(() => {
    if (uiState.editMode !== 'select' || isAny3DEditorOpen(uiState)) {
      marqueeOriginRef.current = null;
      setMarqueeRect(null);
    }
  }, [uiState]);

  const canDoAnything = mapState?.seeEverything ?? (isOwner || map.record.ffa === true);

  // Notify player (never owners/FFA previewing group vision) when they have no visible LoS source.
  const hasAnyVisibleSource = mapState?.hasAnyVisibleSource ?? true;
  useEffect(() => {
    if (!hasLoadedBase || canDoAnything || hasAnyVisibleSource || unsupported !== null) {
      return undefined;
    }
    const removeToast = addToast(statusContext, {
      title: 'No tokens available',
      message:
        'The map owner has not assigned you any tokens, so you will not see any of the map yet.  If you remain on this page until they do, it will update.',
    });
    return () => {
      removeToast();
      smRef.current?.resetView();
    };
  }, [hasLoadedBase, canDoAnything, hasAnyVisibleSource, unsupported, statusContext]);

  const toggleGroupVisionColour = useCallback((value: number) => {
    setGroupVisionColours(prev => {
      const next = new Set(prev);
      if (next.has(value)) {
        next.delete(value);
      } else {
        next.add(value);
      }
      return next;
    });
  }, []);

  const addGroupVisionColourRange = useCallback((from: number, to: number) => {
    setGroupVisionColours(prev => {
      const next = new Set(prev);
      const lo = Math.min(from, to);
      const hi = Math.max(from, to);
      for (let i = lo; i <= hi; i++) next.add(i);
      return next;
    });
  }, []);

  const removeGroupVisionColourRange = useCallback((from: number, to: number) => {
    setGroupVisionColours(prev => {
      const next = new Set(prev);
      const lo = Math.min(from, to);
      const hi = Math.max(from, to);
      for (let i = lo; i <= hi; i++) next.delete(i);
      return next;
    });
  }, []);

  const cycleShowAnnotationFlags = useCallback((flags: ShowAnnotationFlags) => {
    setCustomAnnotationFlags(false);
    setShowAnnotationFlags(flags);
  }, []);

  const handleResetView = useCallback((tokenId?: string) => {
    smRef.current?.resetView(tokenId);
  }, []);

  const handleZoomIn = useCallback(() => {
    smRef.current?.zoomCamera(0.8);
  }, []);

  const handleZoomOut = useCallback(() => {
    smRef.current?.zoomCamera(1.25);
  }, []);

  const handleToggleCameraMode = useCallback(() => {
    const sm = smRef.current;
    if (!sm) return;
    sm.setCameraMode(sm.cameraMode === 'top-down' ? 'diablo-persp' : 'top-down');
  }, []);

  const handleSaveMap = useCallback(
    async (_adventureId: string, updated: IMap) => {
      if (api === undefined) {
        const err = new Error('API client is unavailable.');
        logError('Failed to save 3D map settings', err);
        addToast(statusContext, {
          title: 'Failed to save map settings',
          message: err.message,
        });
        throw err;
      }

      const currentMap = mapRef.current;
      if (currentMap.record.ffa === true && updated.ffa === false) {
        try {
          await api.consolidateMap(currentMap.adventureId, currentMap.id, false);
        } catch (e: unknown) {
          logError(`Error consolidating map ${currentMap.adventureId}/${currentMap.id} changes`, e);
        }
      }

      try {
        await api.updateMap(currentMap.adventureId, currentMap.id, {
          name: updated.name,
          description: updated.description,
          imagePath: updated.imagePath,
          ffa: updated.ffa,
          enableGroupVision: updated.enableGroupVision,
        });
        uiRef.current?.modalClose();
      } catch (e: unknown) {
        logError('Failed to update 3D map settings', e);
        addToast(statusContext, {
          title: 'Failed to save map settings',
          message: e instanceof Error ? e.message : String(e),
        });
        throw e;
      }
    },
    [api, statusContext]
  );

  const handleTokenImageDelete = useCallback((image: IImage | undefined) => {
    setImageToDelete(image);
  }, []);

  const handleConfirmImageDelete = useCallback(() => {
    const target = imageToDelete;
    setImageToDelete(undefined);
    if (!target || !api) {
      return;
    }
    api
      .deleteImage(target.path)
      .then(() => console.debug(`deleted image ${target.path}`))
      .catch((err: unknown) => {
        logError(`failed to delete image ${target.path}`, err);
        addToast(statusContext, {
          title: 'Failed to delete image',
          message: err instanceof Error ? err.message : String(err),
        });
      });
  }, [api, imageToDelete, statusContext]);

  const handleTargetHere = useCallback(() => {
    const cell = uiState.contextMenuCell;
    if (cell) {
      uiRef.current?.setActiveY(cell.y);
      smRef.current?.targetCell(cell);
      return;
    }
    smRef.current?.resetView(uiState.contextMenuTokens[0]?.id);
  }, [uiState.contextMenuCell, uiState.contextMenuTokens]);

  const handleCanvasMouseDown = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    // Prevent Chromium middle-click autoscroll from hijacking camera rotate.
    if (e.button === 1) {
      e.preventDefault();
    }
    // Blur any previously focused toolbar control (e.g. radio ToggleButton or stepper button)
    // so clicking back onto the map returns keyboard focus cleanly to map shortcuts.
    if (
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== document.body
    ) {
      document.activeElement.blur();
    }
    const activeUi = uiRef.current;
    if (!activeUi) {
      return;
    }
    if (e.button === 0 || e.button === 1) {
      pointerActiveRef.current = true;
    }
    const currentState = uiStateRef.current;
    if (e.button === 0 && e.shiftKey && currentState.editMode === 'select' && !isAny3DEditorOpen(currentState)) {
      marqueeOriginRef.current = { x: e.clientX, y: e.clientY };
      setMarqueeRect({ x: e.clientX, y: e.clientY, width: 0, height: 0 });
    }
    activeUi.mouseDown(e);
  }, []);

  const handleCanvasMouseMove = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    // Auto-recover if a drag started on the canvas but the button was released outside
    // the browser viewport where `window.mouseup` was not delivered.
    if (pointerActiveRef.current) {
      if ((e.buttons & 5) !== 0) {
        return;
      }
      pointerActiveRef.current = false;
      marqueeOriginRef.current = null;
      setMarqueeRect(null);
      uiRef.current?.cancelDrag();
    }
    uiRef.current?.mouseMove(e);
  }, []);

  const handleCanvasMouseEnter = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (pointerActiveRef.current) {
      if ((e.buttons & 5) !== 0) {
        return;
      }
      pointerActiveRef.current = false;
      marqueeOriginRef.current = null;
      setMarqueeRect(null);
      uiRef.current?.cancelDrag();
    }
    uiRef.current?.mouseEnter(e);
  }, []);

  const handleCanvasMouseLeave = useCallback(() => {
    if (pointerActiveRef.current) {
      return;
    }
    uiRef.current?.mouseLeave();
  }, []);

  const handleCanvasContextMenu = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    uiRef.current?.contextMenu(e);
  }, []);

  // Track active drags, keyboard shortcuts, and window blur globally.
  useEffect(() => {
    const handleWindowMouseMove = (e: MouseEvent) => {
      if (!pointerActiveRef.current) {
        return;
      }
      if ((e.buttons & 5) === 0) {
        pointerActiveRef.current = false;
        if (marqueeOriginRef.current !== null) {
          marqueeOriginRef.current = null;
          setMarqueeRect(null);
        }
        uiRef.current?.mouseUp(e);
        return;
      }
      const origin = marqueeOriginRef.current;
      if (origin !== null) {
        setMarqueeRect({
          x: origin.x,
          y: origin.y,
          width: e.clientX - origin.x,
          height: e.clientY - origin.y,
        });
      }
      uiRef.current?.mouseMove(e);
    };

    const handleWindowMouseUp = (e: MouseEvent) => {
      if (!pointerActiveRef.current) {
        return;
      }
      pointerActiveRef.current = false;
      if (marqueeOriginRef.current !== null) {
        marqueeOriginRef.current = null;
        setMarqueeRect(null);
      }
      uiRef.current?.mouseUp(e);
    };

    const handleWindowBlur = () => {
      pointerActiveRef.current = false;
      marqueeOriginRef.current = null;
      setMarqueeRect(null);
      uiRef.current?.cancelDrag();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (isEditable3DEventTarget(e.target)) {
        return;
      }
      if (e.key === 'Escape') {
        marqueeOriginRef.current = null;
        setMarqueeRect(null);
      }
      uiRef.current?.keyDown(e);
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (isEditable3DEventTarget(e.target)) {
        return;
      }
      const allowAll = smRef.current?.seeEverything ?? false;
      uiRef.current?.keyUp(e, allowAll);
    };

    window.addEventListener('mousemove', handleWindowMouseMove);
    window.addEventListener('mouseup', handleWindowMouseUp);
    window.addEventListener('blur', handleWindowBlur);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('mousemove', handleWindowMouseMove);
      window.removeEventListener('mouseup', handleWindowMouseUp);
      window.removeEventListener('blur', handleWindowBlur);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, []);

  // Register non-passive wheel listener on the canvas container so preventDefault() stops browser scroll/zoom.
  useEffect(() => {
    const el = canvasContainerRef.current;
    if (!el || unsupported !== null) {
      return undefined;
    }
    const handleWheel = (e: WheelEvent) => {
      uiRef.current?.wheel(e);
    };
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', handleWheel);
    };
  }, [unsupported]);

  const tokenSizes = useMemo(() => createTokenSizes(map.record.ty), [map.record.ty]);

  const mapInfoTokens = useMemo<ITokenProperties[]>(
    () => (mapState?.tokens ?? []).map(toTokenProperties),
    [mapState?.tokens]
  );

  const annotations = useMemo<IPositionedAnnotation[]>(
    () =>
      projectedNotes.map(n =>
        toPositionedAnnotation(n, viewportSize.width, viewportSize.height)
      ),
    [projectedNotes, viewportSize.width, viewportSize.height]
  );

  const tokenToEditProps = useMemo(
    () => (uiState.tokenToEdit ? toTokenProperties(uiState.tokenToEdit) : undefined),
    [uiState.tokenToEdit]
  );

  const noteToEditProps = useMemo(
    () => (uiState.noteToEdit ? toAnnotation2D(uiState.noteToEdit) : undefined),
    [uiState.noteToEdit]
  );

  const tokensToDeleteProps = useMemo(
    () => uiState.tokensToDelete.map(toTokenProperties),
    [uiState.tokensToDelete]
  );

  const cameraZoom = mapState?.zoom ?? 16;
  const cameraMode = mapState?.cameraMode ?? 'diablo-persp';

  const containerClassName = uiState.isDraggingView
    ? `${MAP_CONTAINER_CLASS} Map-interaction`
    : MAP_CONTAINER_CLASS;

  const marqueeStyle = useMemo<React.CSSProperties | undefined>(() => {
    if (!marqueeRect) {
      return undefined;
    }
    return {
      left: `${Math.min(marqueeRect.x, marqueeRect.x + marqueeRect.width)}px`,
      top: `${Math.min(marqueeRect.y, marqueeRect.y + marqueeRect.height)}px`,
      width: `${Math.abs(marqueeRect.width)}px`,
      height: `${Math.abs(marqueeRect.height)}px`,
    };
  }, [marqueeRect]);

  const alwaysCanSaveToken = useCallback(() => true, []);
  const getDebugInfo = useCallback(() => drawingRef.current?.getDebugInfo() ?? null, []);

  if (unsupported !== null) {
    return (
      <RequireLoggedIn>
        <div className={MAP_CONTAINER_CLASS}>
          <div className="Map-nav">
            <Navigation>{title}</Navigation>
          </div>
          <div className="Map3D-unsupported-wrap">
            <Unsupported3DBrowser
              adventureId={map.adventureId}
              reason={unsupported.reason}
              message={unsupported.message}
            />
          </div>
        </div>
      </RequireLoggedIn>
    );
  }

  return (
    <RequireLoggedIn>
      <div className={containerClassName}>
        <div className="Map-nav">
          <Navigation>{title}</Navigation>
        </div>
        <div className="Map-overlay">
          <Map3DControls
            gridType={gridType}
            editMode={uiState.editMode}
            setEditMode={mode => ui?.setEditMode(mode)}
            wallHeight={uiState.wallHeight}
            setWallHeight={height => ui?.setWallHeight(height)}
            floorBrushSize={uiState.floorBrushSize}
            setFloorBrushSize={size => ui?.setFloorBrushSize(size)}
            selectedColour={uiState.selectedColour}
            setSelectedColour={colour => ui?.setSelectedColour(colour)}
            activeY={mapState?.activeY ?? uiState.activeY}
            stepActiveY={delta => ui?.stepActiveY(delta)}
            resetActiveY={() => ui?.setActiveY(0)}
            cameraMode={cameraMode}
            toggleCameraMode={handleToggleCameraMode}
            zoomInDisabled={cameraZoom <= MIN_CAMERA_ZOOM}
            zoomOutDisabled={cameraZoom >= MAX_CAMERA_ZOOM}
            zoomIn={handleZoomIn}
            zoomOut={handleZoomOut}
            resetView={() => handleResetView()}
            visionMode={visionMode}
            setVisionMode={setVisionMode}
            groupVisionColours={groupVisionColours}
            toggleGroupVisionColour={toggleGroupVisionColour}
            addGroupVisionColourRange={addGroupVisionColourRange}
            removeGroupVisionColourRange={removeGroupVisionColourRange}
            setShowAnnotationFlags={cycleShowAnnotationFlags}
            canDoAnything={canDoAnything}
            isOwner={isOwner}
            openSettingsModal={() => ui?.openSettingsModal()}
          />
          <MapInfo
            map={map.record}
            players={players}
            tokens={mapInfoTokens}
            presence={presence}
            viewerCurrentMapId={viewerCurrentMapId}
            canDoAnything={canDoAnything}
            resetView={handleResetView}
            status={networkStatus}
            isConnected={isConnected}
            rttAverage={rttAverage}
            resyncCount={resyncCount}
            reconnectCount={reconnectCount}
            onForceReconnect={forceReconnect ?? (() => {})}
          />
        </div>
        <div
          className="Map-content"
          id="drawing3dDiv"
          ref={canvasContainerRef}
          onMouseDown={handleCanvasMouseDown}
          onMouseMove={handleCanvasMouseMove}
          onMouseEnter={handleCanvasMouseEnter}
          onMouseLeave={handleCanvasMouseLeave}
          onContextMenu={handleCanvasContextMenu}
        />
        <Map3DTokenOverlays overlays={tokenOverlays} />
        <Map3DDebugOverlay
          enabled={displaySettings.showDebugOverlay}
          getDebugInfo={getDebugInfo}
        />
        {marqueeStyle && <div className="Map3D-marquee" style={marqueeStyle} />}
        {isInitializing && <Throbber />}
        <MapAnnotations
          annotations={annotations}
          showFlags={showAnnotationFlags}
          customFlags={customAnnotationFlags}
          setCustomFlags={setCustomAnnotationFlags}
          suppressAnnotations={uiState.isDraggingView || marqueeRect !== null}
        />
        <Map3DSettingsModal
          show={uiState.showSettingsModal}
          isOwner={isOwner}
          map={map}
          handleClose={() => ui?.modalClose()}
          handleSaveMap={handleSaveMap}
          displaySettings={displaySettings}
          onChangeDisplaySettings={setDisplaySettings}
        />
        <TokenEditorModal
          selectedColour={Math.max(0, uiState.selectedColour)}
          show={uiState.showTokenEditor}
          adventureId={adventure?.id ?? map.adventureId}
          sizes={tokenSizes}
          token={tokenToEditProps}
          players={players}
          hideOutline={true}
          canSave={alwaysCanSaveToken}
          handleClose={() => ui?.modalClose()}
          handleDelete={() => ui?.deleteToken()}
          handleImageDelete={handleTokenImageDelete}
          handleSave={props => ui?.saveToken(props)}
        />
        <CharacterTokenEditorModal
          selectedColour={Math.max(0, uiState.selectedColour)}
          show={uiState.showCharacterTokenEditor}
          sizes={tokenSizes}
          token={tokenToEditProps}
          players={players}
          handleClose={() => ui?.modalClose()}
          handleDelete={() => ui?.deleteToken()}
          handleSave={props => ui?.saveToken(props)}
        />
        <ImageDeletionModal
          show={imageToDelete !== undefined}
          image={imageToDelete}
          handleClose={() => setImageToDelete(undefined)}
          handleDelete={handleConfirmImageDelete}
        />
        <TokenDeletionModal
          show={uiState.showTokenDeletion}
          tokens={tokensToDeleteProps}
          handleClose={() => ui?.modalClose()}
          handleDelete={() => ui?.confirmTokenDeletion()}
        />
        <NoteEditorModal
          show={uiState.showNoteEditor}
          note={noteToEditProps}
          handleClose={() => ui?.modalClose()}
          handleDelete={() => ui?.deleteNote()}
          handleSave={(id, colour, text, visibleToPlayers) =>
            ui?.saveNote(id, colour, text, visibleToPlayers)
          }
        />
        <LightEditor3D
          show={uiState.showLightEditor}
          light={uiState.lightToEdit}
          defaultColour={Math.max(0, uiState.selectedColour)}
          handleClose={() => ui?.closeLightEditor()}
          handleDelete={() => ui?.deleteLightEdit()}
          handleSave={(colour, radius) => ui?.saveLightEdit(colour, radius)}
        />
        <Map3DContextMenu
          show={uiState.showContextMenu}
          hide={() => ui?.hideContextMenu()}
          x={uiState.contextMenuX}
          y={uiState.contextMenuY}
          pageRight={viewportSize.width}
          pageBottom={viewportSize.height}
          tokens={uiState.contextMenuTokens}
          note={uiState.contextMenuNote}
          light={uiState.contextMenuLight}
          canAddLight={uiState.contextMenuLightAnchor !== undefined}
          canDoAnything={canDoAnything}
          editToken={id => ui?.editToken(id)}
          editCharacterToken={id => ui?.editToken(id, true)}
          editNote={() => ui?.editNote()}
          addLight={() => ui?.addLight()}
          editLight={light => ui?.openLightEditor(light)}
          targetCameraHere={handleTargetHere}
          setEditMode={mode => ui?.setEditMode(mode)}
        />
      </div>
    </RequireLoggedIn>
  );
}

export default Map3D;
