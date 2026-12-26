export type GridType3D = 'square3d' | 'hex3d';

/**
 * 2-bit face occupancy value per cell face.
 * - 0: empty (open air; LoS and movement pass)
 * - 1: solid (blocks both LoS and movement)
 * - 2: translucent (reserved for future windowed/grate walls: blocks movement, LoS passes)
 */
export type FaceOccupancy = 0 | 1 | 2;

/**
 * Y-up 3D integer cell coordinate.
 * - For `square3d`: (x, y, z) are standard integer cube coordinates.
 * - For `hex3d`: (x = q, y = vertical level, z = r) are pointy-top axial coordinates + elevation.
 */
export interface GridCoord3D {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/**
 * Canonical faces owned by a single cell so every shared face is stored once.
 * - Square3D:
 *   - 'f0' = X- (west vertical wall, separating (x-1, y, z) and (x, y, z))
 *   - 'f1' = Z- (north vertical wall, separating (x, y, z-1) and (x, y, z))
 *   - 'f2' = unused on square3d (kept 0)
 *   - 'floor' = Y- (horizontal floor, separating (x, y-1, z) and (x, y, z))
 * - Hex3D (pointy-top):
 *   - 'f0' = edge0 vertical wall toward (+1, 0) neighbor
 *   - 'f1' = edge1 vertical wall toward (0, +1) neighbor
 *   - 'f2' = edge2 vertical wall toward (-1, +1) neighbor
 *   - 'floor' = Y- (hexagonal horizontal floor, separating (q, y-1, r) and (q, y, r))
 */
export type CanonicalFaceChannel = 'f0' | 'f1' | 'f2' | 'floor';

export interface FacePlacement3D {
  readonly coord: GridCoord3D;
  readonly channel: CanonicalFaceChannel;
  readonly occupancy: FaceOccupancy;
  readonly colourIndex?: number;
}

export type TokenSize3D = 1 | 2 | 3 | 4;

export type TokenModelKind = 'pawn-glb' | 'tower' | 'sentinel' | 'behemoth';

export interface TokenSpec3D {
  readonly id: string;
  readonly name: string;
  readonly size: TokenSize3D;
  /**
   * Anchor coordinate in Y-up grid space:
   * - size 1 & 3: cell center anchor
   * - size 2 & 4: vertex anchor (no left/right handedness)
   */
  readonly anchor: GridCoord3D;
  readonly colour: string;
  readonly spriteAccent: string;
  readonly monogram: string;
  readonly modelKind: TokenModelKind;
  readonly isViewer: boolean;
  readonly flying?: boolean;
}

export interface LightSpec3D {
  readonly id: string;
  readonly name: string;
  readonly coord: GridCoord3D;
  /** Offset within cell in world units (e.g. mounted near a wall side or floating) */
  readonly offset: readonly [number, number, number];
  readonly colour: string;
  readonly intensity: number;
  readonly radius: number;
}

export type StylizedMode = 'diorama' | 'toon' | 'luminous' | 'clay';
export type LightingMode = 'see-everything' | 'see-everything-lights' | 'los-only' | 'los-and-lights';
export type LosMethod = 'grid-dda' | 'cubemap-shadows' | 'hybrid';
export type CameraMode = 'diablo-persp' | 'diablo-ortho' | 'top-down' | 'free';
export type StippleMode = 'corridor' | 'corridor-50' | 'depth-plane' | 'y-slice' | 'off';
export type SoftLosMode = 'octahedral-pcss' | 'dda-1x' | 'dda-5x' | 'dda-9x';
export type RendererBackendMode = 'webgpu' | 'webgl2';
export type RenderScaleMode = 'native' | '100' | '75' | '50';
export type UpscalerMode = 'bilinear' | 'fsr1';
export type ShadowMapSizeMode = 256 | 512;

export type ScenePresetId =
  | 'square-rooms'
  | 'hex-citadel'
  | 'occlusion-gauntlet'
  | 'stress-square'
  | 'stress-hex';

export interface SandboxSceneDefinition {
  readonly id: ScenePresetId;
  readonly title: string;
  readonly description: string;
  readonly gridType: GridType3D;
  readonly defaultFloor: boolean;
  readonly boundsMin: GridCoord3D;
  readonly boundsMax: GridCoord3D;
  readonly defaultTarget: GridCoord3D;
  readonly faces: readonly FacePlacement3D[];
  readonly tokens: readonly TokenSpec3D[];
  readonly lights: readonly LightSpec3D[];
  /** Explicit semantic test points (cell coordinates) used for CPU-vs-GPU DDA parity verification */
  readonly parityProbeCells: readonly GridCoord3D[];
}

export interface SandboxConfig {
  readonly scene: ScenePresetId;
  readonly style: StylizedMode;
  readonly lighting: LightingMode;
  readonly losMethod: LosMethod;
  readonly softLosMode: SoftLosMode;
  readonly camera: CameraMode;
  readonly fov: number;
  readonly pitchDeg: number;
  readonly yawDeg: number;
  readonly zoom: number;
  readonly stipple: StippleMode;
  readonly backend: RendererBackendMode;
  readonly renderScale: RenderScaleMode;
  readonly upscaler: UpscalerMode;
  readonly shadowMapSize: ShadowMapSizeMode;
  readonly viewerCount: number;
  readonly lightCount: number;
  readonly showParityOverlay: boolean;
  readonly targetY: number;
  readonly showHud: boolean;
}

export interface AdapterDiagnostics {
  readonly requestedBackend: RendererBackendMode;
  readonly activeBackend: 'webgpu' | 'webgl2' | 'unknown';
  readonly gpuVendor: string;
  readonly gpuArchitecture: string;
  readonly gpuDevice: string;
  readonly gpuDescription: string;
  readonly webglRenderer: string;
  readonly maxTextureSize: number;
}

export interface FrameStats {
  readonly fps: number;
  readonly avgMs: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly minMs: number;
  readonly maxMs: number;
  readonly sampleCount: number;
  readonly wallInstances: number;
  readonly floorInstances: number;
  readonly tokenCount: number;
  readonly activeViewers: number;
  readonly activeLights: number;
  readonly drawCalls: number;
  readonly triangles: number;
  readonly renderWidth: number;
  readonly renderHeight: number;
  readonly displayWidth: number;
  readonly displayHeight: number;
}

export interface ParityReport {
  readonly checkedCells: number;
  readonly matchedCells: number;
  readonly mismatchedCells: number;
  readonly mismatchCoords: readonly GridCoord3D[];
  readonly maxStepDelta: number;
}

export interface BenchmarkCaseResult {
  readonly name: string;
  readonly scene: ScenePresetId;
  readonly gridType: GridType3D;
  readonly lighting: LightingMode;
  readonly losMethod: LosMethod;
  readonly style: StylizedMode;
  readonly viewerCount: number;
  readonly lightCount: number;
  readonly backend: 'webgpu' | 'webgl2' | 'unknown';
  readonly framesSampled: number;
  /** Uncapped per-frame GPU+CPU render cost measured over a tight flushed burst (not limited by 60 Hz VSync). */
  readonly gpuBurstMs: number;
  readonly avgMs: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly minMs: number;
  readonly maxMs: number;
  readonly approxFps: number;
  readonly drawCalls: number;
  readonly triangles: number;
  readonly wallInstances: number;
  readonly floorInstances: number;
  readonly parityChecked: number;
  readonly parityMismatches: number;
}

export interface BenchmarkSuiteReport {
  readonly timestamp: string;
  readonly userAgent: string;
  readonly viewport: { readonly width: number; readonly height: number; readonly dpr: number };
  readonly adapter: AdapterDiagnostics;
  readonly cases: readonly BenchmarkCaseResult[];
}
