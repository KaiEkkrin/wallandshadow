import './Dev3DSandbox.css';

import { useEffect, useRef, useState } from 'react';

import {
  AdapterDiagnostics,
  BenchmarkSuiteReport,
  CameraMode,
  FrameStats,
  LightingMode,
  LosMethod,
  ParityReport,
  RenderScaleMode,
  RendererBackendMode,
  SandboxConfig,
  ScenePresetId,
  ShadowMapSizeMode,
  SoftLosMode,
  StippleMode,
  StylizedMode,
  UpscalerMode,
} from './models/three3d/types';
import { SCENE_PRESET_IDS, buildSandboxScene } from './models/three3d/sandboxScenes';
import {
  ProjectedTokenSprite,
  Sandbox3DEngine,
  formatBenchmarkMarkdown,
} from './models/three3d/sandboxEngine';
import { logError } from './services/consoleLogger';

const DEFAULT_CONFIG: SandboxConfig = {
  scene: 'square-rooms',
  style: 'diorama',
  lighting: 'see-everything',
  losMethod: 'hybrid',
  softLosMode: 'octahedral-pcss',
  camera: 'diablo-persp',
  fov: 32,
  pitchDeg: 50,
  yawDeg: 35,
  zoom: 16,
  stipple: 'corridor',
  backend: 'webgpu',
  renderScale: '100',
  upscaler: 'bilinear',
  shadowMapSize: 512,
  viewerCount: 4,
  lightCount: 4,
  showParityOverlay: false,
  targetY: 0,
  showHud: true,
};

const VALID_SCENES = new Set<string>(SCENE_PRESET_IDS);
const VALID_STYLES = new Set<string>(['diorama', 'toon', 'luminous', 'clay']);
const VALID_LIGHTING = new Set<string>(['see-everything', 'see-everything-lights', 'los-only', 'los-and-lights']);
const VALID_LOS = new Set<string>(['grid-dda', 'cubemap-shadows', 'hybrid']);
const VALID_SOFT = new Set<string>(['octahedral-pcss', 'dda-1x', 'dda-5x', 'dda-9x']);
const VALID_CAMERA = new Set<string>(['diablo-persp', 'diablo-ortho', 'top-down', 'free']);
const VALID_STIPPLE = new Set<string>(['corridor', 'corridor-50', 'depth-plane', 'y-slice', 'off']);
const VALID_BACKEND = new Set<string>(['webgpu', 'webgl2']);
const VALID_RENDER_SCALE = new Set<string>(['native', '100', '75', '50']);
const VALID_UPSCALER = new Set<string>(['bilinear', 'fsr1']);

function parseInitialConfig(): SandboxConfig {
  const params = new URLSearchParams(window.location.search);
  const num = (key: string, fallback: number): number => {
    const raw = params.get(key);
    if (raw === null) return fallback;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : fallback;
  };

  const sceneParam = params.get('scene');
  const styleParam = params.get('style');
  const lightingParam = params.get('lighting');
  const losParam = params.get('losMethod');
  const camParam = params.get('camera');
  const stippleParam = params.get('stipple');
  const backendParam = params.get('backend');
  const renderScaleParam = params.get('scale');
  const upscalerParam = params.get('upscaler');
  const shadowSizeParam = Number(params.get('shadowSize'));
  const shadowMapSize: ShadowMapSizeMode =
    shadowSizeParam === 256 || shadowSizeParam === 512
      ? shadowSizeParam
      : DEFAULT_CONFIG.shadowMapSize;

  const scene: ScenePresetId =
    sceneParam && VALID_SCENES.has(sceneParam) ? (sceneParam as ScenePresetId) : DEFAULT_CONFIG.scene;

  const softParam = params.get('soft');
  const softLosMode: SoftLosMode =
    softParam && VALID_SOFT.has(softParam)
      ? (softParam as SoftLosMode)
      : DEFAULT_CONFIG.softLosMode;

  return {
    scene,
    style:
      styleParam && VALID_STYLES.has(styleParam) ? (styleParam as StylizedMode) : DEFAULT_CONFIG.style,
    lighting:
      lightingParam && VALID_LIGHTING.has(lightingParam)
        ? (lightingParam as LightingMode)
        : DEFAULT_CONFIG.lighting,
    losMethod:
      losParam && VALID_LOS.has(losParam) ? (losParam as LosMethod) : DEFAULT_CONFIG.losMethod,
    softLosMode,
    camera:
      camParam && VALID_CAMERA.has(camParam) ? (camParam as CameraMode) : DEFAULT_CONFIG.camera,
    fov: num('fov', DEFAULT_CONFIG.fov),
    pitchDeg: num('pitch', DEFAULT_CONFIG.pitchDeg),
    yawDeg: num('yaw', DEFAULT_CONFIG.yawDeg),
    zoom: num('zoom', scene.startsWith('stress-') ? 28 : DEFAULT_CONFIG.zoom),
    stipple:
      stippleParam && VALID_STIPPLE.has(stippleParam)
        ? (stippleParam as StippleMode)
        : DEFAULT_CONFIG.stipple,
    backend:
      backendParam && VALID_BACKEND.has(backendParam)
        ? (backendParam as RendererBackendMode)
        : DEFAULT_CONFIG.backend,
    renderScale:
      renderScaleParam && VALID_RENDER_SCALE.has(renderScaleParam)
        ? (renderScaleParam as RenderScaleMode)
        : DEFAULT_CONFIG.renderScale,
    upscaler:
      upscalerParam && VALID_UPSCALER.has(upscalerParam)
        ? (upscalerParam as UpscalerMode)
        : DEFAULT_CONFIG.upscaler,
    shadowMapSize,
    viewerCount: num('viewers', DEFAULT_CONFIG.viewerCount),
    lightCount: num('lights', DEFAULT_CONFIG.lightCount),
    showParityOverlay: params.get('parity') === '1' || params.get('parity') === 'true',
    targetY: num('targetY', DEFAULT_CONFIG.targetY),
    showHud: params.get('hud') !== '0' && params.get('hud') !== 'false',
  };
}

function syncConfigToUrl(cfg: SandboxConfig): void {
  const params = new URLSearchParams();
  params.set('scene', cfg.scene);
  params.set('style', cfg.style);
  params.set('lighting', cfg.lighting);
  params.set('losMethod', cfg.losMethod);
  params.set('soft', cfg.softLosMode);
  params.set('camera', cfg.camera);
  params.set('fov', String(cfg.fov));
  params.set('pitch', String(cfg.pitchDeg));
  params.set('yaw', String(cfg.yawDeg));
  params.set('zoom', String(cfg.zoom));
  params.set('stipple', cfg.stipple);
  params.set('backend', cfg.backend);
  params.set('scale', cfg.renderScale);
  params.set('upscaler', cfg.upscaler);
  params.set('shadowSize', String(cfg.shadowMapSize));
  params.set('viewers', String(cfg.viewerCount));
  params.set('lights', String(cfg.lightCount));
  if (cfg.showParityOverlay) params.set('parity', '1');
  if (cfg.targetY !== 0) params.set('targetY', String(cfg.targetY));
  if (!cfg.showHud) params.set('hud', '0');
  const nextUrl = `${window.location.pathname}?${params.toString()}`;
  window.history.replaceState(null, '', nextUrl);
}

interface SandboxWindowHandle {
  isReady: () => boolean;
  getDiagnostics: () => AdapterDiagnostics;
  getConfig: () => SandboxConfig;
  updateConfig: (partial: Partial<SandboxConfig>) => Promise<void>;
  verifyParity: () => Promise<ParityReport>;
  projectWorldToCanvas: (
    x: number,
    y: number,
    z: number
  ) => { x: number; y: number; inBounds: boolean } | null;
  runBenchmarkSuite: () => Promise<BenchmarkSuiteReport>;
}

declare global {
  interface Window {
    __sandbox3d?: SandboxWindowHandle;
  }
}

function Dev3DSandbox() {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<Sandbox3DEngine | null>(null);

  const [config, setConfig] = useState<SandboxConfig>(() => parseInitialConfig());
  const [ready, setReady] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [diagnostics, setDiagnostics] = useState<AdapterDiagnostics | null>(null);
  const [stats, setStats] = useState<FrameStats | null>(null);
  const [parity, setParity] = useState<ParityReport | null>(null);
  const [sprites, setSprites] = useState<readonly ProjectedTokenSprite[]>([]);

  const [benchRunning, setBenchRunning] = useState(false);
  const [benchProgress, setBenchProgress] = useState('');
  const [benchReport, setBenchReport] = useState<BenchmarkSuiteReport | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let cancelled = false;
    const initialCfg = parseInitialConfig();
    const engine = new Sandbox3DEngine(host, initialCfg, {
      onStats: (s) => {
        if (!cancelled) setStats(s);
      },
      onDiagnostics: (d) => {
        if (!cancelled) setDiagnostics(d);
      },
      onParity: (p) => {
        if (!cancelled) setParity(p);
      },
      onSprites: (list) => {
        if (!cancelled) setSprites(list);
      },
      onError: (msg, err) => {
        logError(`[3D Sandbox] ${msg}`, err);
        if (!cancelled) {
          setErrorMsg(`${msg}: ${err instanceof Error ? err.message : String(err)}`);
        }
      },
    });
    engineRef.current = engine;

    window.__sandbox3d = {
      isReady: () => engine.isReady,
      getDiagnostics: () => engine.diagnostics,
      getConfig: () => engine.config,
      updateConfig: async (partial) => {
        await engine.updateConfig(partial);
        if (!cancelled) {
          setConfig({ ...engine.config });
        }
      },
      verifyParity: () => engine.verifyParityAsync(),
      projectWorldToCanvas: (x, y, z) => engine.projectWorldToCanvas(x, y, z),
      runBenchmarkSuite: () => engine.runBenchmarkSuite(),
    };

    engine
      .init()
      .then(() => {
        if (!cancelled) {
          setReady(true);
        }
      })
      .catch((err) => {
        logError('[3D Sandbox] Engine initialization failed', err);
        if (!cancelled) {
          setErrorMsg(
            `3D Renderer initialization failed: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      });

    const onResize = () => engine.resize();
    window.addEventListener('resize', onResize);

    return () => {
      cancelled = true;
      window.removeEventListener('resize', onResize);
      delete window.__sandbox3d;
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  // Keyboard shortcuts: PageUp/PageDown (or Q/E) step target Y-level, R resets view
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (e.key === 'PageUp' || e.key === 'e' || e.key === 'E') {
        e.preventDefault();
        setConfig((prev) => {
          const nextY = Math.min(4, prev.targetY + 1);
          const next = { ...prev, targetY: nextY };
          void engineRef.current?.updateConfig({ targetY: nextY });
          syncConfigToUrl(next);
          return next;
        });
      } else if (e.key === 'PageDown' || e.key === 'q' || e.key === 'Q') {
        e.preventDefault();
        setConfig((prev) => {
          const nextY = Math.max(-1, prev.targetY - 1);
          const next = { ...prev, targetY: nextY };
          void engineRef.current?.updateConfig({ targetY: nextY });
          syncConfigToUrl(next);
          return next;
        });
      } else if (e.key === 'r' || e.key === 'R') {
        engineRef.current?.resetView();
        if (engineRef.current) {
          const updated = { ...engineRef.current.config };
          setConfig(updated);
          syncConfigToUrl(updated);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const applyUpdate = (partial: Partial<SandboxConfig>) => {
    const next: SandboxConfig = { ...config, ...partial };
    setConfig(next);
    syncConfigToUrl(next);
    void engineRef.current?.updateConfig(partial);
  };

  const handleRunBenchmarks = async () => {
    const engine = engineRef.current;
    if (!engine || benchRunning) return;
    setBenchRunning(true);
    setBenchProgress('Starting benchmark suite...');
    try {
      const report = await engine.runBenchmarkSuite((label, i, total) => {
        setBenchProgress(`[${i}/${total}] ${label}`);
      });
      setBenchReport(report);
    } catch (err) {
      logError('[3D Sandbox] Benchmark suite failed', err);
      setErrorMsg(`Benchmark failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBenchRunning(false);
      setBenchProgress('');
    }
  };

  const handleCopyMarkdown = async () => {
    if (!benchReport) return;
    try {
      await navigator.clipboard.writeText(formatBenchmarkMarkdown(benchReport));
      setCopyFeedback('Copied Markdown!');
      setTimeout(() => setCopyFeedback(null), 2000);
    } catch (err) {
      logError('[3D Sandbox] Failed to copy markdown', err);
    }
  };

  const handleDownloadJson = () => {
    if (!benchReport) return;
    const blob = new Blob([JSON.stringify(benchReport, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `was-3d-benchmark-${benchReport.adapter.activeBackend}-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const currentSceneMeta = buildSandboxScene(config.scene);
  const parityClass =
    parity === null
      ? ''
      : parity.mismatchedCells === 0
        ? 'sandbox3d-pill-ok'
        : 'sandbox3d-pill-err';

  return (
    <div className="sandbox3d-root" data-sandbox-ready={ready ? 'true' : 'false'}>
      <div ref={hostRef} className="sandbox3d-canvas-host" />

      {/* Screen-space circular token portrait cutouts projected over each token's AnchorSphere */}
      <div className="sandbox3d-sprite-layer" aria-hidden="true">
        {sprites.map((sp) =>
          sp.visible ? (
            <div
              key={sp.id}
              className="sandbox3d-token-sprite"
              style={{
                left: `${sp.screenX}px`,
                top: `${sp.screenY}px`,
                width: `${sp.radiusPx * 2}px`,
                height: `${sp.radiusPx * 2}px`,
              }}
            >
              <img src={sp.dataUrl} alt={sp.name} />
              {sp.isGlb && config.showHud && (
                <span className="sandbox3d-token-badge">GLB</span>
              )}
            </div>
          ) : null
        )}
      </div>

      {/* Telemetry & GPU diagnostics bar */}
      {config.showHud && (
        <div className="sandbox3d-topbar">
          <div className="sandbox3d-pill">
            <strong>3D Spike</strong>
            <span>#442</span>
          </div>
          {diagnostics && (
            <div
              className={`sandbox3d-pill ${
                diagnostics.gpuVendor.toLowerCase().includes('swiftshader') ||
                diagnostics.gpuArchitecture.toLowerCase().includes('swiftshader')
                  ? 'sandbox3d-pill-warn'
                  : 'sandbox3d-pill-ok'
              }`}
            >
              <strong>{diagnostics.activeBackend.toUpperCase()}</strong>
              <span>
                {diagnostics.gpuVendor}
                {diagnostics.gpuArchitecture ? ` (${diagnostics.gpuArchitecture})` : ''}
              </span>
            </div>
          )}
          {stats && (
            <div className="sandbox3d-pill">
              <strong>{stats.fps.toFixed(0)} FPS</strong>
              <span>
                avg {stats.avgMs.toFixed(1)}ms | p95 {stats.p95Ms.toFixed(1)}ms | DC {stats.drawCalls} | {stats.renderWidth}×{stats.renderHeight}
                {stats.renderWidth !== stats.displayWidth || stats.renderHeight !== stats.displayHeight
                  ? `→${stats.displayWidth}×${stats.displayHeight}${config.upscaler === 'fsr1' ? ' FSR1' : ''}`
                  : ''}
              </span>
            </div>
          )}
          {parity && (
            <div className={`sandbox3d-pill ${parityClass}`}>
              <strong>CPU/GPU DDA Parity:</strong>
              <span>
                {parity.mismatchedCells === 0
                  ? `100% (${parity.matchedCells}/${parity.checkedCells})`
                  : `${parity.mismatchedCells} MISMATCH`}
              </span>
            </div>
          )}
        </div>
      )}

      <button
        type="button"
        className="sandbox3d-hud-toggle"
        onClick={() => applyUpdate({ showHud: !config.showHud })}
      >
        {config.showHud ? 'Hide HUD' : 'Show HUD'}
      </button>

      {/* Interactive control drawer */}
      {config.showHud && (
        <aside className="sandbox3d-panel">
          <h2>Wall &amp; Shadow 3D Sandbox</h2>
          <div className="sandbox3d-hint">
            Left-drag: Orbit · Shift+Drag / Middle: Pan · Wheel: Zoom · PgUp/PgDn (E/Q): Y-level · R: Reset
          </div>

          <div className="sandbox3d-section">
            <div className="sandbox3d-section-title">Scene Preset</div>
            <select
              className="sandbox3d-select"
              value={config.scene}
              onChange={(e) => {
                const nextScene = e.target.value as ScenePresetId;
                applyUpdate({
                  scene: nextScene,
                  zoom: nextScene.startsWith('stress-') ? 28 : 16,
                  targetY: 0,
                });
              }}
            >
              {SCENE_PRESET_IDS.map((id) => {
                const meta = buildSandboxScene(id);
                return (
                  <option key={id} value={id}>
                    {meta.title}
                  </option>
                );
              })}
            </select>
            <div className="sandbox3d-hint">{currentSceneMeta.description}</div>
          </div>

          <div className="sandbox3d-section">
            <div className="sandbox3d-section-title">Renderer Backend &amp; Resolution</div>
            <div className="sandbox3d-btn-group">
              {(['webgpu', 'webgl2'] as const).map((b) => (
                <button
                  key={b}
                  type="button"
                  className={`sandbox3d-btn ${config.backend === b ? 'active' : ''}`}
                  onClick={() => applyUpdate({ backend: b })}
                >
                  {b === 'webgpu' ? 'WebGPU' : 'WebGL2 Fallback'}
                </button>
              ))}
            </div>

            <div className="sandbox3d-section-title" style={{ marginTop: 4 }}>
              Render Resolution Scale
            </div>
            <div className="sandbox3d-btn-group">
              {(
                [
                  ['native', 'Native HiDPI'],
                  ['100', '100% (1×)'],
                  ['75', '75%'],
                  ['50', '50%'],
                ] as const
              ).map(([scale, label]) => (
                <button
                  key={scale}
                  type="button"
                  className={`sandbox3d-btn ${config.renderScale === scale ? 'active' : ''}`}
                  onClick={() => applyUpdate({ renderScale: scale })}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="sandbox3d-section-title" style={{ marginTop: 4 }}>
              Display Upscaler &amp; Cubemap Shadows
            </div>
            <div className="sandbox3d-btn-group">
              {(
                [
                  ['bilinear', 'Bilinear (Fast)'],
                  ['fsr1', 'FSR 1 (EASU+RCAS)'],
                ] as const
              ).map(([up, label]) => (
                <button
                  key={up}
                  type="button"
                  className={`sandbox3d-btn ${config.upscaler === up ? 'active' : ''}`}
                  onClick={() => applyUpdate({ upscaler: up })}
                >
                  {label}
                </button>
              ))}
              {([512, 256] as const).map((sz) => (
                <button
                  key={sz}
                  type="button"
                  className={`sandbox3d-btn ${config.shadowMapSize === sz ? 'active' : ''}`}
                  onClick={() => applyUpdate({ shadowMapSize: sz })}
                >
                  {sz}px Shadows
                </button>
              ))}
            </div>
          </div>

          <div className="sandbox3d-section">
            <div className="sandbox3d-section-title">Stylized Look (TSL)</div>
            <div className="sandbox3d-btn-group">
              {(
                [
                  ['diorama', 'Diorama'],
                  ['toon', 'Toon/Ink'],
                  ['luminous', 'Luminous Rim'],
                  ['clay', 'Clay Debug'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={`sandbox3d-btn ${config.style === id ? 'active' : ''}`}
                  onClick={() => applyUpdate({ style: id })}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="sandbox3d-section">
            <div className="sandbox3d-section-title">Lighting Mode</div>
            <div className="sandbox3d-btn-group">
              {(
                [
                  ['see-everything', 'See-Everything'],
                  ['see-everything-lights', 'See All + Lights'],
                  ['los-only', 'LoS Only'],
                  ['los-and-lights', 'LoS + Lights'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={`sandbox3d-btn ${config.lighting === id ? 'active' : ''}`}
                  onClick={() => applyUpdate({ lighting: id })}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="sandbox3d-section-title" style={{ marginTop: 4 }}>
              LoS Occlusion Backend
            </div>
            <div className="sandbox3d-btn-group">
              {(
                [
                  ['grid-dda', 'Grid-DDA'],
                  ['cubemap-shadows', 'Cubemap Shadows'],
                  ['hybrid', 'Hybrid'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={`sandbox3d-btn ${config.losMethod === id ? 'active' : ''}`}
                  onClick={() => applyUpdate({ losMethod: id })}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="sandbox3d-section-title" style={{ marginTop: 4 }}>
              Grid-DDA Soft Shadows (Non-Semantic Penumbra)
            </div>
            <div className="sandbox3d-btn-group">
              {(
                [
                  ['octahedral-pcss', 'Octahedral PCSS'],
                  ['dda-1x', '1× Hard'],
                  ['dda-5x', '5× Multi'],
                  ['dda-9x', '9× Multi'],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  className={`sandbox3d-btn ${config.softLosMode === mode ? 'active' : ''}`}
                  onClick={() => applyUpdate({ softLosMode: mode })}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="sandbox3d-row">
              <span>Viewers: {config.viewerCount}</span>
              <input
                type="range"
                min={1}
                max={8}
                value={config.viewerCount}
                onChange={(e) => applyUpdate({ viewerCount: Number(e.target.value) })}
              />
            </div>
            <div className="sandbox3d-row">
              <span>Placed Lights: {config.lightCount}</span>
              <input
                type="range"
                min={0}
                max={16}
                value={config.lightCount}
                onChange={(e) => applyUpdate({ lightCount: Number(e.target.value) })}
              />
            </div>

            <div className="sandbox3d-row">
              <button
                type="button"
                className={`sandbox3d-btn ${config.showParityOverlay ? 'active' : ''}`}
                onClick={() => applyUpdate({ showParityOverlay: !config.showParityOverlay })}
              >
                {config.showParityOverlay ? 'Parity Overlay: ON' : 'Parity Overlay: OFF'}
              </button>
              <button
                type="button"
                className="sandbox3d-btn"
                onClick={() => void engineRef.current?.verifyParityAsync()}
              >
                Re-verify GPU Parity
              </button>
            </div>
          </div>

          <div className="sandbox3d-section">
            <div className="sandbox3d-section-title">Projection &amp; Camera</div>
            <div className="sandbox3d-btn-group">
              {(
                [
                  ['diablo-persp', 'Diablo Persp'],
                  ['top-down', 'Top-Down'],
                  ['diablo-ortho', 'Diablo Ortho (Ref)'],
                  ['free', 'Free (Ref)'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={`sandbox3d-btn ${config.camera === id ? 'active' : ''}`}
                  onClick={() => applyUpdate({ camera: id })}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="sandbox3d-row">
              <span>FOV: {config.fov}°</span>
              <input
                type="range"
                min={18}
                max={60}
                value={config.fov}
                disabled={config.camera === 'diablo-ortho'}
                onChange={(e) => applyUpdate({ fov: Number(e.target.value) })}
              />
            </div>
            <div className="sandbox3d-row">
              <span>Pitch: {config.pitchDeg}°</span>
              <input
                type="range"
                min={config.camera === 'free' ? -75 : 20}
                max={85}
                value={config.pitchDeg}
                disabled={config.camera === 'top-down'}
                onChange={(e) => applyUpdate({ pitchDeg: Number(e.target.value) })}
              />
            </div>
            <div className="sandbox3d-row">
              <span>Target Y-Plane: Y={config.targetY}</span>
              <div className="sandbox3d-btn-group">
                <button
                  type="button"
                  className="sandbox3d-btn"
                  onClick={() => applyUpdate({ targetY: Math.max(-1, config.targetY - 1) })}
                >
                  -1
                </button>
                <button
                  type="button"
                  className="sandbox3d-btn"
                  onClick={() => applyUpdate({ targetY: Math.min(4, config.targetY + 1) })}
                >
                  +1
                </button>
                <button
                  type="button"
                  className="sandbox3d-btn"
                  onClick={() => {
                    engineRef.current?.resetView();
                    if (engineRef.current) {
                      const updated = { ...engineRef.current.config };
                      setConfig(updated);
                      syncConfigToUrl(updated);
                    }
                  }}
                >
                  Reset
                </button>
              </div>
            </div>
          </div>

          <div className="sandbox3d-section">
            <div className="sandbox3d-section-title">Foreground Stippling (Bayer 4×4)</div>
            <div className="sandbox3d-btn-group">
              {(
                [
                  ['corridor', 'Corridor (+50%)'],
                  ['corridor-50', 'Corridor (50% View)'],
                  ['y-slice', 'Y-Slice'],
                  ['depth-plane', 'Depth Plane'],
                  ['off', 'Off'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={`sandbox3d-btn ${config.stipple === id ? 'active' : ''}`}
                  onClick={() => applyUpdate({ stipple: id })}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="sandbox3d-section">
            <div className="sandbox3d-section-title">Cross-Hardware Benchmark Suite</div>
            <button
              type="button"
              className="sandbox3d-btn active"
              disabled={benchRunning || !ready}
              onClick={() => void handleRunBenchmarks()}
            >
              {benchRunning ? benchProgress || 'Running...' : 'Run Full Benchmark Matrix (11 Cases)'}
            </button>
            <div className="sandbox3d-hint">
              Measures Grid-DDA vs Cubemap Shadows on typical &amp; stress scenes + GPU parity, and exports JSON/Markdown for RX 9070 vs RX 570 comparison.
            </div>
          </div>
        </aside>
      )}

      {errorMsg && (
        <div className="sandbox3d-error-banner">
          <strong>Error:</strong> {errorMsg}
        </div>
      )}

      {/* Benchmark report modal */}
      {benchReport && (
        <div className="sandbox3d-bench-modal">
          <div className="sandbox3d-row">
            <h2 style={{ margin: 0 }}>
              Benchmark Results — {benchReport.adapter.activeBackend.toUpperCase()} ({benchReport.adapter.gpuVendor}{' '}
              {benchReport.adapter.gpuArchitecture})
            </h2>
            <div className="sandbox3d-btn-group">
              <button type="button" className="sandbox3d-btn active" onClick={() => void handleCopyMarkdown()}>
                {copyFeedback ?? 'Copy Markdown'}
              </button>
              <button type="button" className="sandbox3d-btn" onClick={handleDownloadJson}>
                Download JSON
              </button>
              <button type="button" className="sandbox3d-btn" onClick={() => setBenchReport(null)}>
                Close
              </button>
            </div>
          </div>

          <div className="sandbox3d-bench-table-wrap">
            <table className="sandbox3d-bench-table">
              <thead>
                <tr>
                  <th>Scenario</th>
                  <th>Grid</th>
                  <th>Mode</th>
                  <th>Method</th>
                  <th>GPU Burst ms</th>
                  <th>Avg ms</th>
                  <th>p95 ms</th>
                  <th>FPS</th>
                  <th>Draw Calls</th>
                  <th>Instances (W/F)</th>
                  <th>Parity</th>
                </tr>
              </thead>
              <tbody>
                {benchReport.cases.map((c) => (
                  <tr key={c.name}>
                    <td>{c.name}</td>
                    <td>{c.gridType}</td>
                    <td>{c.lighting}</td>
                    <td>{c.losMethod}</td>
                    <td>{c.gpuBurstMs.toFixed(2)}</td>
                    <td>{c.avgMs.toFixed(2)}</td>
                    <td>{c.p95Ms.toFixed(2)}</td>
                    <td>{c.approxFps.toFixed(1)}</td>
                    <td>{c.drawCalls}</td>
                    <td>
                      {c.wallInstances}/{c.floorInstances}
                    </td>
                    <td style={{ color: c.parityMismatches === 0 ? '#86efac' : '#fca5a5' }}>
                      {c.parityMismatches === 0
                        ? `OK (${c.parityChecked})`
                        : `FAIL (${c.parityMismatches})`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

export default Dev3DSandbox;
