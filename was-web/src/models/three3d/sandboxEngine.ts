import * as THREE from 'three';
import { RenderPipeline, WebGPURenderer } from 'three/webgpu';
import { pass } from 'three/tsl';
import { fsr1 } from 'three/addons/tsl/display/FSR1Node.js';
import type PassNode from 'three/src/nodes/display/PassNode.js';
import type FSR1Node from 'three/addons/tsl/display/FSR1Node.js';

import {
  AdapterDiagnostics,
  BenchmarkCaseResult,
  BenchmarkSuiteReport,
  FacePlacement3D,
  FrameStats,
  GridCoord3D,
  ParityReport,
  RendererBackendMode,
  SandboxConfig,
  SandboxSceneDefinition,
  ScenePresetId,
  TokenModelKind,
  TokenSpec3D,
} from './types';
import {
  WALL_THICKNESS,
  WorldPoint3D,
  cellCenterToWorld,
  getTokenEyeWorldPosition,
  tokenAnchorToWorldBase,
} from './grid3d';
import {
  BoxInstanceTransform,
  HALF_THICKNESS,
  HEX_FLOOR_RADIUS,
  HEX_PANEL_WIDTH,
  HEX_VERTEX_TRI_RADIUS,
  HexTriInstanceTransform,
  INNER_SPAN,
  buildNonOverlappingGeometry,
} from './geometryBuilder3d';
import { OccupancyGrid3D } from './occupancyGrid3d';
import { isCellVisibleToAnyViewer, isPointVisibleToAnyViewer } from './gridDda3d';
import { buildSandboxScene } from './sandboxScenes';
import {
  LoadedTokenTemplate,
  buildProceduralTokenTemplates,
  createCircularPortraitDataUrl,
  disposeTokenTemplate,
  loadGlbPawnTemplate,
} from './tokenLoader3d';
import {
  MAX_LIGHTS,
  MAX_VIEWERS,
  OCT_ATLAS_HEIGHT,
  OCT_ATLAS_WIDTH,
  SandboxShaderUniforms,
  createSandboxMaterialBundle,
  createSandboxUniforms,
  lightingModeToIndex,
  losMethodToIndex,
  softLosModeToCpuSamples,
  softLosModeToUniform,
  stippleModeToIndex,
  styleModeToIndex,
} from './materials3d';
import { CameraController3D } from './camera3d';

export interface ProjectedTokenSprite {
  readonly id: string;
  readonly name: string;
  readonly monogram: string;
  readonly screenX: number;
  readonly screenY: number;
  readonly radiusPx: number;
  readonly visible: boolean;
  readonly dataUrl: string;
  readonly isViewer: boolean;
  readonly isGlb: boolean;
}

export interface SandboxEngineCallbacks {
  onStats?: (stats: FrameStats) => void;
  onDiagnostics?: (diag: AdapterDiagnostics) => void;
  onParity?: (report: ParityReport) => void;
  onSprites?: (sprites: readonly ProjectedTokenSprite[]) => void;
  onError?: (message: string, err: unknown) => void;
}

const WALL_PALETTE = [
  new THREE.Color('#6b7280'), // slate stone
  new THREE.Color('#8c7a6b'), // warm sandstone
  new THREE.Color('#5a7684'), // blue-grey bastion
  new THREE.Color('#7c6478'), // crypt plum stone
];

const FLOOR_PALETTE = [
  new THREE.Color('#3b4252'), // default Y=0 dungeon flagstone
  new THREE.Color('#4c566a'), // interior stone
  new THREE.Color('#61594f'), // elevated timber/sandstone balcony
  new THREE.Color('#3a3248'), // sub-floor pit stone
];

// Reusable scratch objects (zero per-frame allocations)
const SCRATCH_MATRIX = new THREE.Matrix4();
const SCRATCH_POS = new THREE.Vector3();
const SCRATCH_QUAT = new THREE.Quaternion();
const SCRATCH_SCALE = new THREE.Vector3();
const SCRATCH_UP = new THREE.Vector3(0, 1, 0);
const SCRATCH_FWD = new THREE.Vector3();
const SCRATCH_NDC = new THREE.Vector3();
const SCRATCH_EDGE = new THREE.Vector3();
const SCRATCH_CAM_RIGHT = new THREE.Vector3();
const SCRATCH_COLOR = new THREE.Color();

function createHexFloorPanelGeometry(): THREE.BufferGeometry {
  // Strictly inset pointy-top hex panel centered on Y=0 (spans [-h, +h]) with flat face normals
  const indexed = new THREE.CylinderGeometry(HEX_FLOOR_RADIUS, HEX_FLOOR_RADIUS, WALL_THICKNESS, 6);
  const flat = indexed.toNonIndexed();
  indexed.dispose();
  flat.computeVertexNormals();
  return flat;
}

function createSquareFloorPanelGeometry(): THREE.BufferGeometry {
  // Strictly inset square floor panel centered on Y=0 (spans [-h, +h])
  return new THREE.BoxGeometry(INNER_SPAN, WALL_THICKNESS, INNER_SPAN);
}

function createWallPanelGeometry(width: number): THREE.BufferGeometry {
  // Strictly inset wall panel (zero overlap with edges, corners, or floors)
  return new THREE.BoxGeometry(width, INNER_SPAN, WALL_THICKNESS);
}

function createHexVertexTriGeometry(): THREE.BufferGeometry {
  // Unit-height equilateral triangular prism matching exact 120° hex vertex joint (radius = t / sqrt(3))
  // Converted to non-indexed flat face normals so vertical hex posts match adjacent flat BoxGeometry panels
  const indexed = new THREE.CylinderGeometry(HEX_VERTEX_TRI_RADIUS, HEX_VERTEX_TRI_RADIUS, 1.0, 3);
  const flat = indexed.toNonIndexed();
  indexed.dispose();
  flat.computeVertexNormals();
  return flat;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p));
  return sorted[idx];
}

interface ActiveTokenVisual {
  readonly spec: TokenSpec3D;
  readonly group: THREE.Group;
  readonly anchorWorldCenter: THREE.Vector3;
  readonly anchorWorldRadius: number;
  readonly portraitDataUrl: string;
}

/**
 * Imperative Three.js WebGPURenderer + TSL sandbox engine for `#442`.
 * Completely isolated from the 2D `WebGLRenderer` stack (`src/models/three/`).
 */
export class Sandbox3DEngine {
  private readonly _container: HTMLElement;
  private readonly _callbacks: SandboxEngineCallbacks;
  private readonly _cameraController: CameraController3D;

  private _renderer: WebGPURenderer | null = null;
  private _scene: THREE.Scene | null = null;
  private _sceneRoot: THREE.Group | null = null;
  private _renderPipeline: RenderPipeline | null = null;
  private _scenePass: PassNode | null = null;
  private _fsr1Node: FSR1Node | null = null;
  private _activeBackend: 'webgpu' | 'webgl2' | 'unknown' = 'unknown';

  private _config: SandboxConfig;
  private _sceneDef: SandboxSceneDefinition;
  private _occupancyGrid: OccupancyGrid3D | null = null;
  private _octAtlasRt: THREE.RenderTarget | null = null;
  private _octBakeScene: THREE.Scene | null = null;
  private _octBakeCam: THREE.OrthographicCamera | null = null;
  private _octBakeQuadGeom: THREE.BufferGeometry | null = null;
  private _octAtlasDirty = true;
  private _uniforms: SandboxShaderUniforms | null = null;
  private _materials: ReturnType<typeof createSandboxMaterialBundle> | null = null;
  private _templates: Record<TokenModelKind, LoadedTokenTemplate> | null = null;

  private _tokenVisuals: ActiveTokenVisual[] = [];
  private _cubemapLights: THREE.PointLight[] = [];
  private _maxShadowCasters = MAX_LIGHTS;
  private _lightFixtureMesh: THREE.InstancedMesh | null = null;
  private _targetRingMesh: THREE.Mesh | null = null;
  private _parityMesh: THREE.InstancedMesh | null = null;
  private _parityCpuAttr: THREE.InstancedBufferAttribute | null = null;
  private _ownedGeometries: THREE.BufferGeometry[] = [];
  private _ownedMaterials: THREE.Material[] = [];

  // Stats & frame loop
  private _rafId: number | null = null;
  private _disposed = false;
  private _ready = false;
  private _rendererGen = 0;
  private _pendingParityPromise: Promise<ParityReport> | null = null;
  private _parityGen = 0;
  private _pendingParityGen = -1;
  private _lastParityGen = -1;
  private _lastParityReport: ParityReport | null = null;
  private _lastFrameTs = 0;
  private _lastStatsEmitTs = 0;
  private _frameTimes: number[] = [];
  private _wallInstanceCount = 0;
  private _floorInstanceCount = 0;
  private _viewerEyes: WorldPoint3D[] = [];
  private _diagnostics: AdapterDiagnostics;

  // Pointer interaction state
  private _dragging: 'orbit' | 'pan' | null = null;
  private _lastPointerX = 0;
  private _lastPointerY = 0;

  constructor(
    container: HTMLElement,
    initialConfig: SandboxConfig,
    callbacks: SandboxEngineCallbacks = {}
  ) {
    this._container = container;
    this._config = { ...initialConfig };
    this._callbacks = callbacks;
    this._sceneDef = buildSandboxScene(initialConfig.scene);

    const rect = container.getBoundingClientRect();
    const aspect = rect.width > 0 && rect.height > 0 ? rect.width / rect.height : 16 / 9;
    this._cameraController = new CameraController3D(aspect);

    this._diagnostics = {
      requestedBackend: initialConfig.backend,
      activeBackend: 'unknown',
      gpuVendor: 'initializing',
      gpuArchitecture: '',
      gpuDevice: '',
      gpuDescription: '',
      webglRenderer: '',
      maxTextureSize: 0,
    };
  }

  get isReady(): boolean {
    return this._ready;
  }

  get config(): SandboxConfig {
    return this._config;
  }

  get diagnostics(): AdapterDiagnostics {
    return this._diagnostics;
  }

  get sceneDefinition(): SandboxSceneDefinition {
    return this._sceneDef;
  }

  async init(): Promise<void> {
    if (this._disposed) return;

    // 1. Load GLB pawn template + build procedural miniature templates
    const procedural = buildProceduralTokenTemplates();
    const glbPawn = await loadGlbPawnTemplate();
    if (this._disposed) {
      disposeTokenTemplate(glbPawn);
      disposeTokenTemplate(procedural.sentinel);
      disposeTokenTemplate(procedural.tower);
      disposeTokenTemplate(procedural.behemoth);
      return;
    }
    this._templates = {
      'pawn-glb': glbPawn,
      sentinel: procedural.sentinel,
      tower: procedural.tower,
      behemoth: procedural.behemoth,
    };

    // 2. Initialize WebGPURenderer (or WebGL2 fallback when requested)
    await this._initRenderer(this._config.backend);
    if (this._disposed) return;

    // 3. Build scene geometry, occupancy texture, TSL materials, tokens, lights
    this._rebuildScene(true);

    // 4. Attach pointer/wheel listeners for interactive orbit/pan/zoom
    this._bindInteractionEvents();

    // 5. Render initial frame & start RAF loop
    this._ready = true;
    this._renderSingleFrame();
    this._lastFrameTs = performance.now();
    this._lastStatsEmitTs = this._lastFrameTs;
    this._scheduleLoop();

    // 6. Run initial real GPU-vs-CPU parity verification
    void this.verifyParityAsync();
  }

  private async _initRenderer(backendMode: RendererBackendMode): Promise<void> {
    this._rendererGen++;
    if (this._pendingParityPromise) {
      try {
        await this._pendingParityPromise;
      } catch {
        // Ignore stale readback error before backend switch
      }
      this._pendingParityPromise = null;
    }
    this._disposeRendererOnly();

    const forceWebGL = backendMode === 'webgl2';
    let requiredLimits: Record<string, number> | undefined;
    this._maxShadowCasters = 12;

    if (!forceWebGL && typeof navigator !== 'undefined' && 'gpu' in navigator && navigator.gpu) {
      try {
        const adapter = await navigator.gpu.requestAdapter();
        if (adapter) {
          const maxTex = Math.min(32, adapter.limits.maxSampledTexturesPerShaderStage);
          const maxSamp = Math.min(32, adapter.limits.maxSamplersPerShaderStage);
          requiredLimits = {
            maxSampledTexturesPerShaderStage: maxTex,
            maxSamplersPerShaderStage: maxSamp,
          };
          // Reserve 4 bindings for occupancy texture + internal renderer textures
          this._maxShadowCasters = Math.min(MAX_LIGHTS, Math.max(0, Math.min(maxTex, maxSamp) - 4));
        }
      } catch {
        // Fall back to default limits
      }
    } else if (forceWebGL) {
      try {
        const probeCanvas = document.createElement('canvas');
        const gl = probeCanvas.getContext('webgl2');
        if (gl) {
          const maxUnits = Number(gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS)) || 16;
          this._maxShadowCasters = Math.min(MAX_LIGHTS, Math.max(0, maxUnits - 4));
          gl.getExtension('WEBGL_lose_context')?.loseContext();
        }
      } catch {
        this._maxShadowCasters = 12;
      }
    }

    const renderer = new WebGPURenderer({
      antialias: true,
      forceWebGL,
      requiredLimits,
    });
    renderer.shadowMap.enabled = true;
    renderer.info.autoReset = false;

    const { displayDpr, renderDpr } = this._computeTargetDprs();
    renderer.setPixelRatio(this._config.upscaler === 'fsr1' ? displayDpr : renderDpr);

    const rect = this._container.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rect.width || window.innerWidth));
    const height = Math.max(1, Math.floor(rect.height || window.innerHeight));
    renderer.setSize(width, height);
    this._cameraController.setAspect(width / height);

    await renderer.init();
    if (this._disposed) {
      renderer.dispose();
      return;
    }

    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.dataset.sandboxCanvas = 'true';
    this._container.innerHTML = '';
    this._container.appendChild(renderer.domElement);
    this._renderer = renderer;

    // Detect active backend and real GPU adapter diagnostics
    const backendName = (renderer.backend as { isWebGPUBackend?: boolean; isWebGLBackend?: boolean });
    if (backendName.isWebGPUBackend) {
      this._activeBackend = 'webgpu';
    } else if (backendName.isWebGLBackend) {
      this._activeBackend = 'webgl2';
    } else {
      this._activeBackend = forceWebGL ? 'webgl2' : 'webgpu';
    }

    this._diagnostics = await this._collectDiagnostics(backendMode, this._activeBackend);
    this._callbacks.onDiagnostics?.(this._diagnostics);
  }

  private async _collectDiagnostics(
    requested: RendererBackendMode,
    active: 'webgpu' | 'webgl2' | 'unknown'
  ): Promise<AdapterDiagnostics> {
    let gpuVendor = 'unknown';
    let gpuArchitecture = '';
    let gpuDevice = '';
    let gpuDescription = '';
    let webglRenderer = '';
    let maxTextureSize = 0;

    if (typeof navigator !== 'undefined' && 'gpu' in navigator && navigator.gpu) {
      try {
        const adapter = await navigator.gpu.requestAdapter();
        if (adapter) {
          const info = adapter.info;
          gpuVendor = info.vendor || 'unknown';
          gpuArchitecture = info.architecture || '';
          gpuDevice = info.device || '';
          gpuDescription = info.description || '';
          maxTextureSize = adapter.limits.maxTextureDimension2D;
        }
      } catch (err) {
        this._callbacks.onError?.('Failed to query WebGPU adapter info', err);
      }
    }

    try {
      const probeCanvas = document.createElement('canvas');
      const gl = probeCanvas.getContext('webgl2');
      if (gl) {
        const dbg = gl.getExtension('WEBGL_debug_renderer_info');
        webglRenderer = String(
          dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)
        );
        if (maxTextureSize === 0) {
          maxTextureSize = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 0;
        }
        gl.getExtension('WEBGL_lose_context')?.loseContext();
      }
    } catch {
      // ignore probe failure
    }

    return {
      requestedBackend: requested,
      activeBackend: active,
      gpuVendor,
      gpuArchitecture,
      gpuDevice,
      gpuDescription,
      webglRenderer,
      maxTextureSize,
    };
  }

  private _computeTargetDprs(): { displayDpr: number; renderDpr: number; fsrPassScale: number } {
    const displayDpr = Math.min(window.devicePixelRatio || 1, 2);
    let renderDpr = displayDpr;
    if (this._config.renderScale === '100') renderDpr = 1.0;
    else if (this._config.renderScale === '75') renderDpr = 0.75;
    else if (this._config.renderScale === '50') renderDpr = 0.5;
    const fsrPassScale = Math.max(0.25, Math.min(1.0, renderDpr / displayDpr));
    return { displayDpr, renderDpr, fsrPassScale };
  }

  private _disposeRenderPipeline(): void {
    if (this._fsr1Node) {
      this._fsr1Node.dispose();
      this._fsr1Node = null;
    }
    if (this._scenePass) {
      this._scenePass.dispose();
      this._scenePass = null;
    }
    if (this._renderPipeline) {
      this._renderPipeline.dispose();
      this._renderPipeline = null;
    }
  }

  private _syncRenderResolutionAndPipeline(): void {
    if (!this._renderer || this._disposed) return;
    const { displayDpr, renderDpr, fsrPassScale } = this._computeTargetDprs();

    const rect = this._container.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rect.width || window.innerWidth));
    const height = Math.max(1, Math.floor(rect.height || window.innerHeight));

    if (this._config.upscaler === 'fsr1' && this._scene) {
      this._renderer.setPixelRatio(displayDpr);
      this._renderer.setSize(width, height);
      this._cameraController.setAspect(width / height);

      const cam = this._cameraController.activeCamera;
      if (!this._renderPipeline || !this._scenePass) {
        this._disposeRenderPipeline();
        const scenePass = pass(this._scene, cam);
        scenePass.setResolutionScale(fsrPassScale);
        // denoise=true keeps 4x4 Bayer foreground stippling from over-sharpening
        const upscaled = fsr1(scenePass.getTextureNode(), 0.25, true);
        const pipeline = new RenderPipeline(this._renderer, upscaled);
        this._scenePass = scenePass;
        this._fsr1Node = upscaled;
        this._renderPipeline = pipeline;
      } else {
        this._scenePass.camera = cam;
        this._scenePass.setResolutionScale(fsrPassScale);
      }
    } else {
      this._disposeRenderPipeline();
      this._renderer.setPixelRatio(renderDpr);
      this._renderer.setSize(width, height);
      this._cameraController.setAspect(width / height);
    }
  }

  private _disposeSceneResources(): void {
    this._disposeRenderPipeline();
    if (this._sceneRoot && this._scene) {
      this._scene.remove(this._sceneRoot);
    }
    this._sceneRoot = null;
    this._tokenVisuals = [];
    this._cubemapLights = [];
    this._lightFixtureMesh = null;
    this._targetRingMesh = null;
    this._parityMesh = null;
    this._parityCpuAttr = null;

    for (const g of this._ownedGeometries) {
      g.dispose();
    }
    this._ownedGeometries = [];

    for (const m of this._ownedMaterials) {
      m.dispose();
    }
    this._ownedMaterials = [];

    if (this._materials) {
      this._materials.dispose();
      this._materials = null;
    }

    if (this._occupancyGrid) {
      this._occupancyGrid.dispose();
      this._occupancyGrid = null;
    }

    if (this._octAtlasRt) {
      this._octAtlasRt.dispose();
      this._octAtlasRt = null;
    }
    if (this._octBakeQuadGeom) {
      this._octBakeQuadGeom.dispose();
      this._octBakeQuadGeom = null;
    }
    this._octBakeScene = null;
    this._octBakeCam = null;
    this._octAtlasDirty = true;

    this._uniforms = null;
  }

  private _rebuildScene(resetCameraTarget: boolean): void {
    this._parityGen++;
    this._lastParityReport = null;
    this._disposeSceneResources();
    this._sceneDef = buildSandboxScene(this._config.scene);

    const def = this._sceneDef;
    const grid = new OccupancyGrid3D(
      def.gridType,
      def.defaultFloor,
      def.boundsMin,
      def.boundsMax,
      def.faces
    );
    this._occupancyGrid = grid;

    // 2048×1024 (4×2 tiles of 512×512) cached analytical Grid-DDA octahedral hit-distance atlas
    const octRt = new THREE.RenderTarget(OCT_ATLAS_WIDTH, OCT_ATLAS_HEIGHT, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    });
    octRt.texture.wrapS = THREE.ClampToEdgeWrapping;
    octRt.texture.wrapT = THREE.ClampToEdgeWrapping;
    octRt.texture.colorSpace = THREE.NoColorSpace;
    this._octAtlasRt = octRt;
    this._octAtlasDirty = true;

    const uniforms = createSandboxUniforms(grid, octRt.texture);
    this._uniforms = uniforms;
    const materials = createSandboxMaterialBundle(uniforms);
    this._materials = materials;

    // Offscreen quad scene used to bake the octahedral atlas ONLY when observers or walls change
    const bakeGeom = new THREE.PlaneGeometry(2, 2);
    this._octBakeQuadGeom = bakeGeom;
    const bakeMesh = new THREE.Mesh(bakeGeom, materials.octahedralBakerMaterial);
    const bakeScene = new THREE.Scene();
    bakeScene.add(bakeMesh);
    this._octBakeScene = bakeScene;
    this._octBakeCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#0c101a');
    this._scene = scene;

    const root = new THREE.Group();
    scene.add(root);
    this._sceneRoot = root;

    // 1. Build mathematically disjoint (zero-overlap, zero-gap) panels, edges & corners
    const geomData = buildNonOverlappingGeometry(grid, def.boundsMax, def.faces);
    const panelWidth = def.gridType === 'square3d' ? INNER_SPAN : HEX_PANEL_WIDTH;

    const addBoxInstancedMesh = (
      geom: THREE.BufferGeometry,
      mat: THREE.Material,
      items: readonly BoxInstanceTransform[],
      palette: readonly THREE.Color[],
      castShadow: boolean,
      useInstanceScale: boolean
    ): void => {
      if (items.length === 0) return;
      this._ownedGeometries.push(geom);
      const mesh = new THREE.InstancedMesh(geom, mat, items.length);
      mesh.castShadow = castShadow;
      mesh.receiveShadow = true;
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        SCRATCH_POS.set(it.center.x, it.center.y, it.center.z);
        SCRATCH_QUAT.setFromAxisAngle(SCRATCH_UP, it.yawRad);
        if (useInstanceScale) {
          SCRATCH_SCALE.set(it.scale[0], it.scale[1], it.scale[2]);
        } else {
          SCRATCH_SCALE.set(1, 1, 1);
        }
        SCRATCH_MATRIX.compose(SCRATCH_POS, SCRATCH_QUAT, SCRATCH_SCALE);
        mesh.setMatrixAt(i, SCRATCH_MATRIX);
        mesh.setColorAt(i, palette[it.colourIndex % palette.length]);
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      root.add(mesh);
    };

    const addHexTriInstancedMesh = (
      mat: THREE.Material,
      items: readonly HexTriInstanceTransform[],
      palette: readonly THREE.Color[]
    ): void => {
      if (items.length === 0) return;
      const geom = createHexVertexTriGeometry();
      this._ownedGeometries.push(geom);
      const mesh = new THREE.InstancedMesh(geom, mat, items.length);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        SCRATCH_POS.set(it.center.x, it.center.y, it.center.z);
        SCRATCH_QUAT.setFromAxisAngle(SCRATCH_UP, it.yawRad);
        SCRATCH_SCALE.set(1, it.height, 1);
        SCRATCH_MATRIX.compose(SCRATCH_POS, SCRATCH_QUAT, SCRATCH_SCALE);
        mesh.setMatrixAt(i, SCRATCH_MATRIX);
        mesh.setColorAt(i, palette[it.colourIndex % palette.length]);
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      root.add(mesh);
    };

    // 2. Solid inset wall panels
    addBoxInstancedMesh(
      createWallPanelGeometry(panelWidth),
      materials.wallMaterial,
      geomData.wallPanels,
      WALL_PALETTE,
      true,
      false
    );

    // 3. Translucent (occupancy=2) inset wall panels
    addBoxInstancedMesh(
      createWallPanelGeometry(panelWidth),
      materials.translucentWallMaterial,
      geomData.translucentWallPanels,
      [new THREE.Color('#38bdf8')],
      false,
      false
    );

    // 4. Strictly disjoint wall, translucent-wall, & floor box joints (edge strips & square corners / hex horizontal edge beams)
    addBoxInstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      materials.wallJointMaterial,
      geomData.wallBoxJoints,
      WALL_PALETTE,
      true,
      true
    );
    addBoxInstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      materials.translucentWallMaterial,
      geomData.translucentWallBoxJoints,
      [new THREE.Color('#38bdf8')],
      false,
      true
    );
    addBoxInstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      materials.floorJointMaterial,
      geomData.floorBoxJoints,
      FLOOR_PALETTE,
      true,
      true
    );

    // 5. Hex3D equilateral-triangle vertical posts & 3D corner nodes
    addHexTriInstancedMesh(materials.wallJointMaterial, geomData.wallTriJoints, WALL_PALETTE);
    addHexTriInstancedMesh(
      materials.translucentWallMaterial,
      geomData.translucentWallTriJoints,
      [new THREE.Color('#38bdf8')]
    );
    addHexTriInstancedMesh(materials.floorJointMaterial, geomData.floorTriJoints, FLOOR_PALETTE);

    this._wallInstanceCount =
      geomData.wallPanels.length +
      geomData.translucentWallPanels.length +
      geomData.wallBoxJoints.length +
      geomData.translucentWallBoxJoints.length +
      geomData.wallTriJoints.length +
      geomData.translucentWallTriJoints.length;

    // 6. Strictly inset horizontal floor panels
    if (geomData.floorPanels.length > 0) {
      const floorGeom =
        def.gridType === 'square3d'
          ? createSquareFloorPanelGeometry()
          : createHexFloorPanelGeometry();
      this._ownedGeometries.push(floorGeom);
      const floorMesh = new THREE.InstancedMesh(
        floorGeom,
        materials.floorMaterial,
        geomData.floorPanels.length
      );
      floorMesh.castShadow = true;
      floorMesh.receiveShadow = true;

      for (let i = 0; i < geomData.floorPanels.length; i++) {
        const fl = geomData.floorPanels[i];
        SCRATCH_POS.set(fl.center.x, fl.center.y, fl.center.z);
        SCRATCH_QUAT.identity();
        SCRATCH_SCALE.set(1, 1, 1);
        SCRATCH_MATRIX.compose(SCRATCH_POS, SCRATCH_QUAT, SCRATCH_SCALE);
        floorMesh.setMatrixAt(i, SCRATCH_MATRIX);
        const checker = ((fl.coord.x + fl.coord.z) & 1) === 0 ? 1.0 : 0.9;
        SCRATCH_COLOR.copy(FLOOR_PALETTE[fl.colourIndex % FLOOR_PALETTE.length]).multiplyScalar(checker);
        floorMesh.setColorAt(i, SCRATCH_COLOR);
      }
      floorMesh.instanceMatrix.needsUpdate = true;
      if (floorMesh.instanceColor) floorMesh.instanceColor.needsUpdate = true;
      root.add(floorMesh);
    }
    this._floorInstanceCount =
      geomData.floorPanels.length + geomData.floorBoxJoints.length + geomData.floorTriJoints.length;

    // 7. Build miniature tokens resting flush atop the symmetric [-h, +h] floor slab
    if (this._templates) {
      for (const spec of def.tokens) {
        const tpl = this._templates[spec.modelKind];
        const base = tokenAnchorToWorldBase(def.gridType, spec.anchor, spec.size);
        const tokenBaseY = base.y + HALF_THICKNESS;
        const group = new THREE.Group();
        group.position.set(base.x, tokenBaseY, base.z);
        const scaleFactor = spec.size * 0.92;
        group.scale.setScalar(scaleFactor);

        const tokenMat = materials.createTokenMaterial(spec.colour);
        for (const geom of tpl.bodyGeometries) {
          const mesh = new THREE.Mesh(geom, tokenMat);
          // Tokens receive shadows but do not self-cast shadows onto viewer PointLights placed inside them
          mesh.castShadow = false;
          mesh.receiveShadow = true;
          group.add(mesh);
        }
        root.add(group);

        const anchorWorldCenter = new THREE.Vector3(
          base.x + tpl.anchorCenter.x * scaleFactor,
          tokenBaseY + tpl.anchorCenter.y * scaleFactor,
          base.z + tpl.anchorCenter.z * scaleFactor
        );
        const anchorWorldRadius = tpl.anchorRadius * scaleFactor;

        this._tokenVisuals.push({
          spec,
          group,
          anchorWorldCenter,
          anchorWorldRadius,
          portraitDataUrl: createCircularPortraitDataUrl(spec),
        });
      }
    }

    // 8. Build visual light fixtures (LoS-gated so out-of-LoS bulbs don't show in darkness)
    const lightFixtureGeom = new THREE.OctahedronGeometry(0.14, 0);
    this._ownedGeometries.push(lightFixtureGeom);
    if (def.lights.length > 0) {
      const fixtureMesh = new THREE.InstancedMesh(
        lightFixtureGeom,
        materials.lightFixtureMaterial,
        def.lights.length
      );
      for (let i = 0; i < def.lights.length; i++) {
        const l = def.lights[i];
        const cellOrigin = cellCenterToWorld(def.gridType, l.coord);
        const lx = def.gridType === 'square3d' ? l.coord.x + l.offset[0] : cellOrigin.x + l.offset[0];
        const ly = l.coord.y + l.offset[1];
        const lz = def.gridType === 'square3d' ? l.coord.z + l.offset[2] : cellOrigin.z + l.offset[2];
        SCRATCH_POS.set(lx, ly, lz);
        SCRATCH_QUAT.identity();
        SCRATCH_SCALE.set(1, 1, 1);
        SCRATCH_MATRIX.compose(SCRATCH_POS, SCRATCH_QUAT, SCRATCH_SCALE);
        fixtureMesh.setMatrixAt(i, SCRATCH_MATRIX);
        SCRATCH_COLOR.set(l.colour);
        fixtureMesh.setColorAt(i, SCRATCH_COLOR);
      }
      fixtureMesh.instanceMatrix.needsUpdate = true;
      if (fixtureMesh.instanceColor) fixtureMesh.instanceColor.needsUpdate = true;
      root.add(fixtureMesh);
      this._lightFixtureMesh = fixtureMesh;
    }

    // Allocate all MAX_LIGHTS (16) PointLights so Cubemap Shadows / Hybrid modes render up to 16 lights.
    // Tuned for WebGPU non-linear perspective CubeDepthTexture with 0.08-thick walls:
    // near=0.16 + bias=-0.00012 + normalBias=0.005 prevents Peter-Panning detachment past the darkened
    // side of vertical walls; autoUpdate=false caches static shadow cubemaps so orbit/pan does 0 shadow passes!
    const shadowSize = this._config.shadowMapSize;
    for (let i = 0; i < MAX_LIGHTS; i++) {
      const pl = new THREE.PointLight(0xffffff, 0, 18, 1.4);
      pl.castShadow = i < this._maxShadowCasters;
      pl.shadow.mapSize.set(shadowSize, shadowSize);
      pl.shadow.bias = -0.00012;
      pl.shadow.normalBias = 0.005;
      pl.shadow.camera.near = 0.16;
      pl.shadow.camera.far = 22;
      pl.shadow.autoUpdate = false;
      pl.shadow.needsUpdate = true;
      pl.visible = false;
      root.add(pl);
      this._cubemapLights.push(pl);
    }

    // 7. Target cell focus ring indicator (shows exact cell targeted by camera & stippling)
    const ringGeom = new THREE.RingGeometry(0.36, 0.44, def.gridType === 'hex3d' ? 6 : 24);
    ringGeom.rotateX(-Math.PI / 2);
    this._ownedGeometries.push(ringGeom);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this._ownedMaterials.push(ringMat);
    const ringMesh = new THREE.Mesh(ringGeom, ringMat);
    root.add(ringMesh);
    this._targetRingMesh = ringMesh;

    // 8. Parity debug overlay spheres (green=match visible, blue=match occluded, magenta=MISMATCH)
    if (def.parityProbeCells.length > 0) {
      const probeGeom = new THREE.SphereGeometry(0.16, 12, 8);
      const cpuVisArray = new Float32Array(def.parityProbeCells.length);
      const cpuVisAttr = new THREE.InstancedBufferAttribute(cpuVisArray, 1);
      const probePosArray = new Float32Array(def.parityProbeCells.length * 3);
      for (let i = 0; i < def.parityProbeCells.length; i++) {
        const c = cellCenterToWorld(def.gridType, def.parityProbeCells[i]);
        probePosArray[i * 3] = c.x;
        probePosArray[i * 3 + 1] = c.y;
        probePosArray[i * 3 + 2] = c.z;
      }
      probeGeom.setAttribute('aCpuVis', cpuVisAttr);
      probeGeom.setAttribute('aProbePos', new THREE.InstancedBufferAttribute(probePosArray, 3));
      this._ownedGeometries.push(probeGeom);
      this._parityCpuAttr = cpuVisAttr;

      const parityMesh = new THREE.InstancedMesh(
        probeGeom,
        materials.parityOverlayMaterial,
        def.parityProbeCells.length
      );
      parityMesh.visible = this._config.showParityOverlay;
      for (let i = 0; i < def.parityProbeCells.length; i++) {
        const c = cellCenterToWorld(def.gridType, def.parityProbeCells[i]);
        SCRATCH_POS.set(c.x, c.y, c.z);
        SCRATCH_QUAT.identity();
        SCRATCH_SCALE.set(1, 1, 1);
        SCRATCH_MATRIX.compose(SCRATCH_POS, SCRATCH_QUAT, SCRATCH_SCALE);
        parityMesh.setMatrixAt(i, SCRATCH_MATRIX);
      }
      parityMesh.instanceMatrix.needsUpdate = true;
      root.add(parityMesh);
      this._parityMesh = parityMesh;
    }

    // 9. Sync camera target and all uniforms
    if (resetCameraTarget) {
      const defaultCenter = cellCenterToWorld(def.gridType, {
        x: def.defaultTarget.x,
        y: this._config.targetY,
        z: def.defaultTarget.z,
      });
      this._cameraController.applyConfig({
        mode: this._config.camera,
        fov: this._config.fov,
        pitchDeg: this._config.pitchDeg,
        yawDeg: this._config.yawDeg,
        zoom: this._config.zoom,
        target: defaultCenter,
      });
    }

    this._syncUniformsAndLights();
    this._syncRenderResolutionAndPipeline();
  }

  private _syncUniformsAndLights(): void {
    const uniforms = this._uniforms;
    const grid = this._occupancyGrid;
    if (!uniforms || !grid) return;

    const def = this._sceneDef;
    uniforms.uStyleMode.value = styleModeToIndex(this._config.style);
    uniforms.uLightingMode.value = lightingModeToIndex(this._config.lighting);
    uniforms.uLosMethod.value = losMethodToIndex(this._config.losMethod);
    uniforms.uSoftMode.value = softLosModeToUniform(this._config.softLosMode);
    uniforms.uStippleMode.value = stippleModeToIndex(this._config.stipple);

    // Populate active viewers & invalidate octahedral atlas if viewer count or any position changed
    const viewerTokens = def.tokens.filter((t) => t.isViewer);
    const activeViewerCount = Math.min(
      MAX_VIEWERS,
      Math.max(1, Math.min(this._config.viewerCount, viewerTokens.length || 1))
    );
    const viewerArr = uniforms.uViewerPos.array as THREE.Vector3[];
    let viewersChanged = uniforms.uViewerCount.value !== activeViewerCount;
    this._viewerEyes = [];
    for (let i = 0; i < activeViewerCount; i++) {
      const tok = viewerTokens[i % viewerTokens.length];
      const eye = getTokenEyeWorldPosition(def.gridType, tok.anchor, tok.size);
      if (
        Math.abs(viewerArr[i].x - eye.x) > 1e-5 ||
        Math.abs(viewerArr[i].y - eye.y) > 1e-5 ||
        Math.abs(viewerArr[i].z - eye.z) > 1e-5
      ) {
        viewersChanged = true;
      }
      viewerArr[i].set(eye.x, eye.y, eye.z);
      this._viewerEyes.push(eye);
    }
    uniforms.uViewerCount.value = activeViewerCount;
    if (viewersChanged) {
      this._octAtlasDirty = true;
    }

    // Populate active placed lights
    const activeLightCount = Math.min(
      MAX_LIGHTS,
      Math.max(0, Math.min(this._config.lightCount, def.lights.length))
    );
    const lightPosArr = uniforms.uLightPos.array as THREE.Vector3[];
    const lightColArr = uniforms.uLightColorRadius.array as THREE.Vector4[];
    for (let i = 0; i < activeLightCount; i++) {
      const l = def.lights[i];
      const cellOrigin = cellCenterToWorld(def.gridType, l.coord);
      const lx = def.gridType === 'square3d' ? l.coord.x + l.offset[0] : cellOrigin.x + l.offset[0];
      const ly = l.coord.y + l.offset[1];
      const lz = def.gridType === 'square3d' ? l.coord.z + l.offset[2] : cellOrigin.z + l.offset[2];
      lightPosArr[i].set(lx, ly, lz);
      SCRATCH_COLOR.set(l.colour);
      lightColArr[i].set(
        SCRATCH_COLOR.r * l.intensity,
        SCRATCH_COLOR.g * l.intensity,
        SCRATCH_COLOR.b * l.intensity,
        l.radius
      );
    }
    uniforms.uLightCount.value = activeLightCount;

    const showsPlacedLights =
      this._config.lighting === 'see-everything-lights' ||
      this._config.lighting === 'los-and-lights';

    if (this._lightFixtureMesh) {
      this._lightFixtureMesh.visible = showsPlacedLights && activeLightCount > 0;
      this._lightFixtureMesh.count = activeLightCount;
    }

    // Configure hardware cubemap shadow PointLights:
    // - `see-everything-lights` & `los-and-lights`: active in `cubemap-shadows` and `hybrid`
    // - `los-only`: active ONLY in `cubemap-shadows` (Hybrid uses Cached Octahedral PCSS cleanly with 0 shadow passes!)
    const useHardwareShadows =
      (showsPlacedLights && (this._config.losMethod === 'cubemap-shadows' || this._config.losMethod === 'hybrid')) ||
      (this._config.lighting === 'los-only' && this._config.losMethod === 'cubemap-shadows');
    const targetShadowSize = this._config.shadowMapSize;

    for (let i = 0; i < this._cubemapLights.length; i++) {
      const pl = this._cubemapLights[i];
      const sizeChanged =
        pl.shadow.mapSize.width !== targetShadowSize || pl.shadow.mapSize.height !== targetShadowSize;
      if (sizeChanged) {
        pl.shadow.mapSize.set(targetShadowSize, targetShadowSize);
      }

      if (!useHardwareShadows) {
        pl.visible = false;
        pl.intensity = 0;
        continue;
      }

      if (showsPlacedLights) {
        if (i < activeLightCount) {
          const l = def.lights[i];
          const cellOrigin = cellCenterToWorld(def.gridType, l.coord);
          const lx = def.gridType === 'square3d' ? l.coord.x + l.offset[0] : cellOrigin.x + l.offset[0];
          const ly = l.coord.y + l.offset[1];
          const lz = def.gridType === 'square3d' ? l.coord.z + l.offset[2] : cellOrigin.z + l.offset[2];
          const nextDist = l.radius * 1.4;
          const lightMoved =
            !pl.visible ||
            sizeChanged ||
            Math.abs(pl.position.x - lx) > 1e-5 ||
            Math.abs(pl.position.y - ly) > 1e-5 ||
            Math.abs(pl.position.z - lz) > 1e-5 ||
            Math.abs(pl.distance - nextDist) > 1e-5;
          pl.position.set(lx, ly, lz);
          pl.color.set(l.colour);
          pl.intensity = this._config.losMethod === 'cubemap-shadows' ? 18 : 16;
          pl.distance = nextDist;
          pl.visible = true;
          if (lightMoved) {
            pl.shadow.needsUpdate = true;
          }
        } else {
          pl.visible = false;
          pl.intensity = 0;
        }
      } else if (this._config.lighting === 'los-only' && i < activeViewerCount) {
        const eye = this._viewerEyes[i];
        const lightMoved =
          !pl.visible ||
          sizeChanged ||
          Math.abs(pl.position.x - eye.x) > 1e-5 ||
          Math.abs(pl.position.y - eye.y) > 1e-5 ||
          Math.abs(pl.position.z - eye.z) > 1e-5 ||
          Math.abs(pl.distance - 22) > 1e-5;
        pl.position.set(eye.x, eye.y, eye.z);
        pl.color.set('#ffffff');
        pl.intensity = 20;
        pl.distance = 22;
        pl.visible = true;
        if (lightMoved) {
          pl.shadow.needsUpdate = true;
        }
      } else {
        pl.visible = false;
        pl.intensity = 0;
      }
    }

    // Update CPU semantic visibility attribute on parity probe overlay spheres
    if (this._parityMesh && this._parityCpuAttr) {
      this._parityMesh.visible = this._config.showParityOverlay;
      const arr = this._parityCpuAttr.array as Float32Array;
      const cpuSamples = softLosModeToCpuSamples(this._config.softLosMode);
      for (let i = 0; i < def.parityProbeCells.length; i++) {
        const cpuVis = isCellVisibleToAnyViewer(
          grid,
          this._viewerEyes,
          def.parityProbeCells[i],
          cpuSamples
        );
        arr[i] = cpuVis ? 1.0 : 0.0;
      }
      this._parityCpuAttr.needsUpdate = true;
    }

    // Sync target position and focus ring (resting cleanly atop symmetric [-h, +h] floor slab)
    const t = this._cameraController.target;
    uniforms.uTargetPos.value.copy(t);
    this._cameraController.getForwardDirection(SCRATCH_FWD);
    uniforms.uCameraForward.value.copy(SCRATCH_FWD);
    if (this._targetRingMesh) {
      this._targetRingMesh.position.set(t.x, Math.floor(t.y) + HALF_THICKNESS + 0.015, t.z);
    }
  }

  async updateConfig(partial: Partial<SandboxConfig>): Promise<void> {
    const prev = this._config;
    const next: SandboxConfig = { ...prev, ...partial };
    this._config = next;

    const backendChanged = next.backend !== prev.backend;
    const sceneChanged = next.scene !== prev.scene;
    const targetYChanged = next.targetY !== prev.targetY;
    const resolutionChanged =
      next.renderScale !== prev.renderScale || next.upscaler !== prev.upscaler;
    const cameraChanged =
      next.camera !== prev.camera ||
      next.fov !== prev.fov ||
      next.pitchDeg !== prev.pitchDeg ||
      next.yawDeg !== prev.yawDeg ||
      next.zoom !== prev.zoom;

    if (backendChanged) {
      await this._initRenderer(next.backend);
      if (this._disposed) return;
      this._rebuildScene(sceneChanged);
    } else if (sceneChanged) {
      this._rebuildScene(true);
    } else {
      if (cameraChanged || targetYChanged) {
        const curTarget = this._cameraController.target;
        this._cameraController.applyConfig({
          mode: next.camera,
          fov: next.fov,
          pitchDeg: next.pitchDeg,
          yawDeg: next.yawDeg,
          zoom: next.zoom,
          target: targetYChanged
            ? { x: curTarget.x, y: next.targetY + 0.5, z: curTarget.z }
            : undefined,
        });
      }
      this._syncUniformsAndLights();
      if (resolutionChanged || next.camera !== prev.camera) {
        this._syncRenderResolutionAndPipeline();
      }
    }

    // Reset rolling frame stats on mode/scene/resolution changes for clean telemetry
    if (
      backendChanged ||
      sceneChanged ||
      resolutionChanged ||
      next.shadowMapSize !== prev.shadowMapSize ||
      next.lighting !== prev.lighting ||
      next.losMethod !== prev.losMethod
    ) {
      this._frameTimes = [];
    }

    if (
      sceneChanged ||
      backendChanged ||
      next.viewerCount !== prev.viewerCount ||
      next.softLosMode !== prev.softLosMode ||
      next.showParityOverlay !== prev.showParityOverlay
    ) {
      if (
        sceneChanged ||
        backendChanged ||
        next.viewerCount !== prev.viewerCount ||
        next.softLosMode !== prev.softLosMode
      ) {
        this._parityGen++;
        this._lastParityReport = null;
      }
      void this.verifyParityAsync();
    }
  }

  resetView(): void {
    const def = this._sceneDef;
    const center = cellCenterToWorld(def.gridType, def.defaultTarget);
    this._config = {
      ...this._config,
      targetY: def.defaultTarget.y,
      yawDeg: 35,
      pitchDeg: 50,
      fov: 32,
      zoom: def.id.startsWith('stress-') ? 28 : 16,
    };
    this._cameraController.applyConfig({
      mode: this._config.camera,
      fov: this._config.fov,
      pitchDeg: this._config.pitchDeg,
      yawDeg: this._config.yawDeg,
      zoom: this._config.zoom,
      target: center,
    });
    this._syncUniformsAndLights();
    this._syncRenderResolutionAndPipeline();
  }

  resize(): void {
    if (!this._renderer || this._disposed) return;
    this._syncRenderResolutionAndPipeline();
  }

  /**
   * Executes a real GPU offscreen readback pass (`probeCount × 1` RenderTarget) using the
   * exact GPU TSL `traceDdaVisible` shader and compares every probe cell against CPU
   * `isCellVisibleToAnyViewer`. Serializes and deduplicates concurrent calls for the same
   * scene/viewer/soft-mode state so WebGPU readbacks never overlap.
   */
  async verifyParityAsync(): Promise<ParityReport> {
    if (this._lastParityReport && this._lastParityGen === this._parityGen) {
      return this._lastParityReport;
    }
    if (this._pendingParityPromise && this._pendingParityGen === this._parityGen) {
      return this._pendingParityPromise;
    }
    if (this._pendingParityPromise) {
      try {
        await this._pendingParityPromise;
      } catch {
        // Previous readback failed or was superseded; proceed with fresh readback
      }
      if (this._lastParityReport && this._lastParityGen === this._parityGen) {
        return this._lastParityReport;
      }
    }

    const myParityGen = this._parityGen;
    const task = this._runParityReadbackImpl().then((report) => {
      if (myParityGen === this._parityGen && report.checkedCells > 0) {
        this._lastParityGen = myParityGen;
        this._lastParityReport = report;
      }
      return report;
    });
    this._pendingParityGen = myParityGen;
    this._pendingParityPromise = task;
    try {
      return await task;
    } finally {
      if (this._pendingParityPromise === task) {
        this._pendingParityPromise = null;
        this._pendingParityGen = -1;
      }
    }
  }

  private async _runParityReadbackImpl(): Promise<ParityReport> {
    const empty: ParityReport = {
      checkedCells: 0,
      matchedCells: 0,
      mismatchedCells: 0,
      mismatchCoords: [],
      maxStepDelta: 0,
    };
    const gen = this._rendererGen;
    if (!this._renderer || !this._occupancyGrid || !this._materials || this._disposed) {
      return empty;
    }

    const probes = this._sceneDef.parityProbeCells;
    if (probes.length === 0) return empty;

    const width = probes.length;
    const probeData = new Float32Array(width * 4);
    for (let i = 0; i < width; i++) {
      const c = cellCenterToWorld(this._sceneDef.gridType, probes[i]);
      probeData[i * 4] = c.x;
      probeData[i * 4 + 1] = c.y;
      probeData[i * 4 + 2] = c.z;
      probeData[i * 4 + 3] = 1.0;
    }

    const probeTex = new THREE.DataTexture(
      probeData,
      width,
      1,
      THREE.RGBAFormat,
      THREE.FloatType
    );
    probeTex.magFilter = THREE.NearestFilter;
    probeTex.minFilter = THREE.NearestFilter;
    probeTex.generateMipmaps = false;
    probeTex.flipY = false;
    probeTex.needsUpdate = true;

    const readbackMat = this._materials.createParityReadbackMaterial(probeTex);
    const quadGeom = new THREE.PlaneGeometry(2, 2);
    const quadMesh = new THREE.Mesh(quadGeom, readbackMat);
    const offScene = new THREE.Scene();
    offScene.add(quadMesh);
    const offCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    const rt = new THREE.RenderTarget(width, 1, {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: false,
      stencilBuffer: false,
    });

    try {
      this._bakeOctahedralAtlasIfNeeded();
      const prevRt = this._renderer.getRenderTarget();
      this._renderer.setRenderTarget(rt);
      this._renderer.render(offScene, offCam);
      this._renderer.setRenderTarget(prevRt);

      const pixels = await this._renderer.readRenderTargetPixelsAsync(rt, 0, 0, width, 1);
      if (this._disposed || gen !== this._rendererGen || !this._occupancyGrid) return empty;

      const cpuSamples = softLosModeToCpuSamples(this._config.softLosMode);
      let matched = 0;
      const mismatchCoords: GridCoord3D[] = [];
      for (let i = 0; i < width; i++) {
        const gpuVis = pixels[i * 4] > 127;
        const cpuVis = isCellVisibleToAnyViewer(
          this._occupancyGrid,
          this._viewerEyes,
          probes[i],
          cpuSamples
        );
        if (gpuVis === cpuVis) {
          matched++;
        } else {
          mismatchCoords.push(probes[i]);
        }
      }

      const report: ParityReport = {
        checkedCells: width,
        matchedCells: matched,
        mismatchedCells: mismatchCoords.length,
        mismatchCoords,
        maxStepDelta: 0,
      };
      this._callbacks.onParity?.(report);
      return report;
    } catch (err) {
      if (this._disposed || gen !== this._rendererGen) {
        return empty;
      }
      this._callbacks.onError?.('GPU parity readback failed', err);
      return empty;
    } finally {
      rt.dispose();
      quadGeom.dispose();
      probeTex.dispose();
    }
  }

  /**
   * Measures uncapped GPU+CPU per-frame render time by submitting `burstCount` back-to-back
   * renders into an offscreen target of matching viewport size and synchronizing via a 1×1 readback.
   */
  private async _measureUncappedGpuBurstMs(burstCount = 16): Promise<number> {
    if (!this._renderer || !this._scene || this._disposed) return 0;
    const rect = this._container.getBoundingClientRect();
    const w = Math.max(1, Math.floor(rect.width || 1280));
    const h = Math.max(1, Math.floor(rect.height || 800));
    const cam = this._cameraController.activeCamera;

    const rt = new THREE.RenderTarget(w, h, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
    });

    try {
      const prevRt = this._renderer.getRenderTarget();
      // Warmup 2 renders + flush
      this._renderer.setRenderTarget(rt);
      this._renderer.render(this._scene, cam);
      await this._renderer.readRenderTargetPixelsAsync(rt, 0, 0, 1, 1);

      const t0 = performance.now();
      for (let i = 0; i < burstCount; i++) {
        this._cameraController.orbitBy(0.25, 0);
        this._syncUniformsAndLights();
        this._renderer.info.reset();
        this._renderer.render(this._scene, cam);
      }
      // 1x1 readback forces GPU queue completion so elapsed time includes true GPU shader execution
      await this._renderer.readRenderTargetPixelsAsync(rt, 0, 0, 1, 1);
      const elapsed = performance.now() - t0;
      this._renderer.setRenderTarget(prevRt);
      return elapsed / burstCount;
    } finally {
      rt.dispose();
    }
  }

  /**
   * Runs a full cross-hardware benchmark matrix across typical & stress scenes,
   * comparing Grid-DDA vs Cubemap Shadows vs Hybrid and collecting p50/p95 frame times
   * + real CPU-vs-GPU parity counts.
   */
  async runBenchmarkSuite(
    onProgress?: (label: string, index: number, total: number) => void
  ): Promise<BenchmarkSuiteReport> {
    const savedConfig = { ...this._config };
    const casesSpec: readonly {
      name: string;
      scene: ScenePresetId;
      lighting: SandboxConfig['lighting'];
      losMethod: SandboxConfig['losMethod'];
      style: SandboxConfig['style'];
      viewerCount: number;
      lightCount: number;
    }[] = [
      {
        name: 'Square Keep — See-Everything (Diorama)',
        scene: 'square-rooms',
        lighting: 'see-everything',
        losMethod: 'grid-dda',
        style: 'diorama',
        viewerCount: 4,
        lightCount: 4,
      },
      {
        name: 'Square Keep — LoS Only (Grid-DDA, 4 viewers)',
        scene: 'square-rooms',
        lighting: 'los-only',
        losMethod: 'grid-dda',
        style: 'diorama',
        viewerCount: 4,
        lightCount: 4,
      },
      {
        name: 'Square Keep — LoS Only (Cubemap Shadows, 4 viewers)',
        scene: 'square-rooms',
        lighting: 'los-only',
        losMethod: 'cubemap-shadows',
        style: 'diorama',
        viewerCount: 4,
        lightCount: 4,
      },
      {
        name: 'Square Keep — LoS + 4 Lights (Grid-DDA)',
        scene: 'square-rooms',
        lighting: 'los-and-lights',
        losMethod: 'grid-dda',
        style: 'diorama',
        viewerCount: 4,
        lightCount: 4,
      },
      {
        name: 'Hex Citadel — LoS Only (4-Slab Hex DDA, 4 viewers)',
        scene: 'hex-citadel',
        lighting: 'los-only',
        losMethod: 'grid-dda',
        style: 'luminous',
        viewerCount: 4,
        lightCount: 3,
      },
      {
        name: 'Occlusion Gauntlet — LoS Parity (Grid-DDA)',
        scene: 'occlusion-gauntlet',
        lighting: 'los-only',
        losMethod: 'grid-dda',
        style: 'diorama',
        viewerCount: 2,
        lightCount: 2,
      },
      {
        name: 'Stress Square 48×48×5 — Grid-DDA (8 viewers)',
        scene: 'stress-square',
        lighting: 'los-only',
        losMethod: 'grid-dda',
        style: 'diorama',
        viewerCount: 8,
        lightCount: 16,
      },
      {
        name: 'Stress Square 48×48×5 — Cubemap Shadows (16 lights)',
        scene: 'stress-square',
        lighting: 'los-and-lights',
        losMethod: 'cubemap-shadows',
        style: 'diorama',
        viewerCount: 8,
        lightCount: 16,
      },
      {
        name: 'Stress Square 48×48×5 — LoS + 16 Lights (Grid-DDA)',
        scene: 'stress-square',
        lighting: 'los-and-lights',
        losMethod: 'grid-dda',
        style: 'diorama',
        viewerCount: 8,
        lightCount: 16,
      },
      {
        name: 'Stress Square 48×48×5 — Hybrid (8 viewers + 16 lights)',
        scene: 'stress-square',
        lighting: 'los-and-lights',
        losMethod: 'hybrid',
        style: 'diorama',
        viewerCount: 8,
        lightCount: 16,
      },
      {
        name: 'Stress Hex R=16 — 4-Slab Hex DDA (8 viewers)',
        scene: 'stress-hex',
        lighting: 'los-only',
        losMethod: 'grid-dda',
        style: 'diorama',
        viewerCount: 8,
        lightCount: 12,
      },
    ];

    // Pause normal RAF loop while sampling deterministic synchronous frames
    if (this._rafId !== null) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }

    const results: BenchmarkCaseResult[] = [];
    const warmupFrames = 8;
    const sampleFrames = 36;

    try {
      for (let idx = 0; idx < casesSpec.length; idx++) {
        if (this._disposed) break;
        const spec = casesSpec[idx];
        onProgress?.(spec.name, idx + 1, casesSpec.length);

        await this.updateConfig({
          scene: spec.scene,
          lighting: spec.lighting,
          losMethod: spec.losMethod,
          style: spec.style,
          viewerCount: spec.viewerCount,
          lightCount: spec.lightCount,
          zoom: spec.scene.startsWith('stress-') ? 28 : 16,
        });

        // Warmup frames (shader compile + pipeline cache)
        for (let w = 0; w < warmupFrames; w++) {
          this._renderSingleFrame();
          await new Promise((r) => requestAnimationFrame(r));
        }

        const times: number[] = [];
        let lastTs = performance.now();
        for (let s = 0; s < sampleFrames; s++) {
          // Gently rotate camera 0.5 deg/frame to prevent static frame caching
          this._cameraController.orbitBy(0.5, 0);
          this._syncUniformsAndLights();
          this._renderSingleFrame();
          await new Promise((r) => requestAnimationFrame(r));
          const now = performance.now();
          times.push(now - lastTs);
          lastTs = now;
        }

        const gpuBurstMs = await this._measureUncappedGpuBurstMs(16);
        const drawCalls = this._renderer?.info.render.drawCalls ?? 0;
        const triangles = this._renderer?.info.render.triangles ?? 0;
        const parity = await this.verifyParityAsync();
        const sorted = [...times].sort((a, b) => a - b);
        const avgMs = times.reduce((a, b) => a + b, 0) / Math.max(1, times.length);

        results.push({
          name: spec.name,
          scene: spec.scene,
          gridType: this._sceneDef.gridType,
          lighting: spec.lighting,
          losMethod: spec.losMethod,
          style: spec.style,
          viewerCount: spec.viewerCount,
          lightCount: spec.lightCount,
          backend: this._activeBackend,
          framesSampled: times.length,
          gpuBurstMs: Number(gpuBurstMs.toFixed(2)),
          avgMs: Number(avgMs.toFixed(2)),
          p50Ms: Number(percentile(sorted, 0.5).toFixed(2)),
          p95Ms: Number(percentile(sorted, 0.95).toFixed(2)),
          minMs: Number((sorted[0] ?? 0).toFixed(2)),
          maxMs: Number((sorted[sorted.length - 1] ?? 0).toFixed(2)),
          approxFps: avgMs > 0 ? Number((1000 / avgMs).toFixed(1)) : 0,
          drawCalls,
          triangles,
          wallInstances: this._wallInstanceCount,
          floorInstances: this._floorInstanceCount,
          parityChecked: parity.checkedCells,
          parityMismatches: parity.mismatchedCells,
        });
      }
    } finally {
      if (!this._disposed) {
        await this.updateConfig(savedConfig);
        this._lastFrameTs = performance.now();
        this._scheduleLoop();
      }
    }

    const rect = this._container.getBoundingClientRect();
    return {
      timestamp: new Date().toISOString(),
      userAgent: navigator.userAgent,
      viewport: {
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        dpr: window.devicePixelRatio || 1,
      },
      adapter: this._diagnostics,
      cases: results,
    };
  }

  private _bakeOctahedralAtlasIfNeeded(): void {
    if (
      !this._octAtlasDirty ||
      !this._renderer ||
      !this._octAtlasRt ||
      !this._octBakeScene ||
      !this._octBakeCam ||
      this._disposed
    ) {
      return;
    }
    const prevRt = this._renderer.getRenderTarget();
    this._renderer.setRenderTarget(this._octAtlasRt);
    this._renderer.render(this._octBakeScene, this._octBakeCam);
    this._renderer.setRenderTarget(prevRt);
    this._octAtlasDirty = false;
  }

  private _renderSingleFrame(): void {
    if (!this._renderer || !this._scene || this._disposed) return;

    this._bakeOctahedralAtlasIfNeeded();

    const cam = this._cameraController.activeCamera;
    if (this._uniforms) {
      this._uniforms.uTargetPos.value.copy(this._cameraController.target);
      this._cameraController.getForwardDirection(SCRATCH_FWD);
      this._uniforms.uCameraForward.value.copy(SCRATCH_FWD);
    }

    this._renderer.info.reset();
    if (this._config.upscaler === 'fsr1' && this._renderPipeline && this._scenePass) {
      this._scenePass.camera = cam;
      this._renderPipeline.render();
    } else {
      this._renderer.render(this._scene, cam);
    }
    this._emitProjectedSprites(cam);
  }

  private _emitProjectedSprites(cam: THREE.PerspectiveCamera | THREE.OrthographicCamera): void {
    if (!this._callbacks.onSprites) return;
    const rect = this._container.getBoundingClientRect();
    const w = rect.width;
    const h = rect.height;
    if (w <= 0 || h <= 0) return;

    // Camera right vector in world space for exact projected AnchorSphere screen radius
    SCRATCH_CAM_RIGHT.setFromMatrixColumn(cam.matrixWorld, 0).normalize();

    const projected: ProjectedTokenSprite[] = [];
    for (const tv of this._tokenVisuals) {
      // Hide tokens outside semantic LoS only when LoS is active (both `see-everything` and
      // `see-everything-lights` builder modes show all tokens unobstructed)
      let inLos = true;
      const isLosActive =
        this._config.lighting === 'los-only' || this._config.lighting === 'los-and-lights';
      if (isLosActive && this._occupancyGrid) {
        inLos = isPointVisibleToAnyViewer(
          this._occupancyGrid,
          this._viewerEyes,
          tv.anchorWorldCenter,
          softLosModeToCpuSamples(this._config.softLosMode)
        );
      }

      SCRATCH_NDC.copy(tv.anchorWorldCenter).project(cam);
      const onScreen = inLos && SCRATCH_NDC.z >= -1 && SCRATCH_NDC.z <= 1;
      const sx = (SCRATCH_NDC.x * 0.5 + 0.5) * w;
      const sy = (-SCRATCH_NDC.y * 0.5 + 0.5) * h;

      // Project sphere edge point along camera-right to compute exact pixel radius of AnchorSphere
      SCRATCH_EDGE.copy(tv.anchorWorldCenter)
        .addScaledVector(SCRATCH_CAM_RIGHT, tv.anchorWorldRadius)
        .project(cam);
      const edgeX = (SCRATCH_EDGE.x * 0.5 + 0.5) * w;
      const edgeY = (-SCRATCH_EDGE.y * 0.5 + 0.5) * h;
      const radiusPx = Math.max(8, Math.min(72, Math.hypot(edgeX - sx, edgeY - sy)));

      projected.push({
        id: tv.spec.id,
        name: tv.spec.name,
        monogram: tv.spec.monogram,
        screenX: sx,
        screenY: sy,
        radiusPx,
        visible: onScreen,
        dataUrl: tv.portraitDataUrl,
        isViewer: tv.spec.isViewer,
        isGlb: tv.spec.modelKind === 'pawn-glb',
      });
    }
    this._callbacks.onSprites(projected);
  }

  private _scheduleLoop(): void {
    const tick = (ts: number): void => {
      if (this._disposed) return;

      const dt = ts - this._lastFrameTs;
      this._lastFrameTs = ts;
      if (dt > 0 && dt < 1000) {
        this._frameTimes.push(dt);
        if (this._frameTimes.length > 90) {
          this._frameTimes.shift();
        }
      }

      this._renderSingleFrame();

      if (ts - this._lastStatsEmitTs >= 250 && this._frameTimes.length > 0) {
        this._lastStatsEmitTs = ts;
        const sorted = [...this._frameTimes].sort((a, b) => a - b);
        const avgMs = this._frameTimes.reduce((a, b) => a + b, 0) / this._frameTimes.length;
        const info = this._renderer?.info.render;

        const rect = this._container.getBoundingClientRect();
        const cssW = Math.max(1, Math.floor(rect.width || window.innerWidth));
        const cssH = Math.max(1, Math.floor(rect.height || window.innerHeight));
        const { displayDpr, renderDpr } = this._computeTargetDprs();

        this._callbacks.onStats?.({
          fps: avgMs > 0 ? 1000 / avgMs : 0,
          avgMs,
          p50Ms: percentile(sorted, 0.5),
          p95Ms: percentile(sorted, 0.95),
          minMs: sorted[0] ?? 0,
          maxMs: sorted[sorted.length - 1] ?? 0,
          sampleCount: this._frameTimes.length,
          wallInstances: this._wallInstanceCount,
          floorInstances: this._floorInstanceCount,
          tokenCount: this._tokenVisuals.length,
          activeViewers: this._viewerEyes.length,
          activeLights: this._uniforms ? Number(this._uniforms.uLightCount.value) : 0,
          drawCalls: info?.drawCalls ?? 0,
          triangles: info?.triangles ?? 0,
          renderWidth: Math.round(cssW * renderDpr),
          renderHeight: Math.round(cssH * renderDpr),
          displayWidth: Math.round(cssW * displayDpr),
          displayHeight: Math.round(cssH * displayDpr),
        });
      }

      this._rafId = requestAnimationFrame(tick);
    };

    this._rafId = requestAnimationFrame(tick);
  }

  private readonly _onPointerDown = (e: PointerEvent): void => {
    if (e.button === 0 && !e.shiftKey) {
      this._dragging = 'orbit';
    } else if (e.button === 1 || (e.button === 0 && e.shiftKey)) {
      this._dragging = 'pan';
    } else {
      return;
    }
    this._lastPointerX = e.clientX;
    this._lastPointerY = e.clientY;
    this._container.setPointerCapture(e.pointerId);
  };

  private readonly _onPointerMove = (e: PointerEvent): void => {
    if (!this._dragging) return;
    const dx = e.clientX - this._lastPointerX;
    const dy = e.clientY - this._lastPointerY;
    this._lastPointerX = e.clientX;
    this._lastPointerY = e.clientY;

    if (this._dragging === 'orbit') {
      this._cameraController.orbitBy(-dx * 0.35, dy * 0.28);
    } else {
      this._cameraController.panOnXZ(dx, dy);
    }
    this._syncUniformsAndLights();
    this._syncRenderResolutionAndPipeline();
  };

  private readonly _onPointerUp = (e: PointerEvent): void => {
    if (!this._dragging) return;
    this._dragging = null;
    if (this._container.hasPointerCapture(e.pointerId)) {
      this._container.releasePointerCapture(e.pointerId);
    }
  };

  private readonly _onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    const factor = e.deltaY > 0 ? 1.09 : 0.92;
    this._cameraController.zoomBy(factor);
    this._syncUniformsAndLights();
    this._syncRenderResolutionAndPipeline();
  };

  private _bindInteractionEvents(): void {
    this._container.addEventListener('pointerdown', this._onPointerDown);
    this._container.addEventListener('pointermove', this._onPointerMove);
    this._container.addEventListener('pointerup', this._onPointerUp);
    this._container.addEventListener('pointercancel', this._onPointerUp);
    this._container.addEventListener('wheel', this._onWheel, { passive: false });
  }

  private _unbindInteractionEvents(): void {
    this._container.removeEventListener('pointerdown', this._onPointerDown);
    this._container.removeEventListener('pointermove', this._onPointerMove);
    this._container.removeEventListener('pointerup', this._onPointerUp);
    this._container.removeEventListener('pointercancel', this._onPointerUp);
    this._container.removeEventListener('wheel', this._onWheel);
  }

  private _disposeRendererOnly(): void {
    this._disposeRenderPipeline();
    if (this._renderer) {
      this._renderer.dispose();
      this._renderer = null;
    }
  }

  dispose(): void {
    this._disposed = true;
    this._ready = false;
    if (this._rafId !== null) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
    this._unbindInteractionEvents();
    this._disposeSceneResources();
    if (this._templates) {
      disposeTokenTemplate(this._templates['pawn-glb']);
      disposeTokenTemplate(this._templates.sentinel);
      disposeTokenTemplate(this._templates.tower);
      disposeTokenTemplate(this._templates.behemoth);
      this._templates = null;
    }
    this._disposeRendererOnly();
    this._container.innerHTML = '';
  }
}

export function formatBenchmarkMarkdown(report: BenchmarkSuiteReport): string {
  const lines: string[] = [
    `# 3D Sandbox Benchmark Report`,
    ``,
    `- **Timestamp:** ${report.timestamp}`,
    `- **Active Backend:** \`${report.adapter.activeBackend}\` (requested \`${report.adapter.requestedBackend}\`)`,
    `- **WebGPU Adapter:** vendor=\`${report.adapter.gpuVendor}\`, arch=\`${report.adapter.gpuArchitecture}\`, device=\`${report.adapter.gpuDevice}\``,
    `- **WebGL2 Renderer:** \`${report.adapter.webglRenderer}\``,
    `- **Viewport:** ${report.viewport.width}×${report.viewport.height} (DPR ${report.viewport.dpr})`,
    ``,
    `| Scenario | Grid | Mode | LoS Method | Uncapped GPU (ms) | VSync Avg (ms) | p95 (ms) | Draw Calls | Instances (W/F) | Parity |`,
    `| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |`,
  ];

  for (const c of report.cases) {
    const parityStr =
      c.parityMismatches === 0
        ? `OK (${c.parityChecked}/${c.parityChecked})`
        : `FAIL (${c.parityMismatches}/${c.parityChecked})`;
    lines.push(
      `| ${c.name} | ${c.gridType} | ${c.lighting} | ${c.losMethod} | ${c.gpuBurstMs.toFixed(2)} | ${c.avgMs.toFixed(2)} | ${c.p95Ms.toFixed(2)} | ${c.drawCalls} | ${c.wallInstances}/${c.floorInstances} | ${parityStr} |`
    );
  }

  return lines.join('\n');
}

// Re-export face type helper if needed by external consumers
export type { FacePlacement3D };
