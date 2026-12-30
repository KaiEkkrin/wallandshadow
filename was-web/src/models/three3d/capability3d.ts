export type Capability3DResult =
  | { supported: true; preferredBackend: 'webgpu' | 'webgl2' }
  | { supported: false; reason: 'safari' | 'no-gpu'; message: string };

export interface Capability3DEnv {
  userAgent?: string;
  hasWebGpu?: () => Promise<boolean>;
  hasWebGl2?: () => boolean;
}

const SAFARI_TOKEN_RE = /Safari/i;
const NON_SAFARI_ENGINE_RE = /(Chrome|Chromium|Edg|OPR|Firefox|CriOS|FxiOS)/i;

const SAFARI_MESSAGE =
  '3D maps are not supported in Safari. Please open this map in desktop Chromium (Chrome, Edge, or Brave) on Windows or Linux with WebGPU or WebGL2 enabled.';

const NO_GPU_MESSAGE =
  'No compatible WebGPU or WebGL2 graphics backend was detected. Please open this map in desktop Chromium (Chrome, Edge, or Brave) on Windows or Linux with hardware acceleration enabled.';

function isSafariUserAgent(userAgent: string): boolean {
  return SAFARI_TOKEN_RE.test(userAgent) && !NON_SAFARI_ENGINE_RE.test(userAgent);
}

async function defaultHasWebGpu(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !('gpu' in navigator) || !navigator.gpu) {
    return false;
  }
  try {
    const adapter = await navigator.gpu.requestAdapter();
    return adapter !== null && adapter !== undefined;
  } catch (err) {
    console.warn('WebGPU capability probe failed:', err);
    return false;
  }
}

function defaultHasWebGl2(): boolean {
  if (typeof document === 'undefined') {
    return false;
  }
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2');
    if (gl === null) {
      return false;
    }
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch (err) {
    console.warn('WebGL2 capability probe failed:', err);
    return false;
  }
}

export async function detect3DCapability(env?: Capability3DEnv): Promise<Capability3DResult> {
  const userAgent =
    env?.userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '');

  if (isSafariUserAgent(userAgent)) {
    return {
      supported: false,
      reason: 'safari',
      message: SAFARI_MESSAGE,
    };
  }

  const hasWebGpu = env?.hasWebGpu ?? defaultHasWebGpu;
  try {
    if (await hasWebGpu()) {
      return { supported: true, preferredBackend: 'webgpu' };
    }
  } catch (err) {
    console.warn('WebGPU capability check threw; falling back to WebGL2:', err);
  }

  const hasWebGl2 = env?.hasWebGl2 ?? defaultHasWebGl2;
  try {
    if (hasWebGl2()) {
      return { supported: true, preferredBackend: 'webgl2' };
    }
  } catch (err) {
    console.warn('WebGL2 capability check threw:', err);
  }

  return {
    supported: false,
    reason: 'no-gpu',
    message: NO_GPU_MESSAGE,
  };
}
