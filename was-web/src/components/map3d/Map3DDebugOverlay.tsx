import { useCallback, useEffect, useState } from 'react';
import Button from 'react-bootstrap/Button';

import type { DebugInfo3D } from '../../models/three3d/drawing3d';

interface IMap3DDebugOverlayProps {
  readonly enabled: boolean;
  readonly getDebugInfo: () => DebugInfo3D | null;
}

function fmtNum(n: number): string {
  return Number.isFinite(n) ? n.toFixed(2) : String(n);
}

function fmtVec3(v: { readonly x: number; readonly y: number; readonly z: number }): string {
  return `(${fmtNum(v.x)}, ${fmtNum(v.y)}, ${fmtNum(v.z)})`;
}

function fmtInt3(v: { readonly x: number; readonly y: number; readonly z: number }): string {
  return `(${v.x}, ${v.y}, ${v.z})`;
}

function Map3DDebugOverlay({ enabled, getDebugInfo }: IMap3DDebugOverlayProps) {
  const [info, setInfo] = useState<DebugInfo3D | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!enabled) {
      setInfo(null);
      return;
    }
    const poll = () => {
      setInfo(getDebugInfo());
    };
    poll();
    const id = window.setInterval(poll, 200);
    return () => {
      window.clearInterval(id);
    };
  }, [enabled, getDebugInfo]);

  const handleCopy = useCallback(() => {
    const latest = getDebugInfo() ?? info;
    if (!latest) return;
    const payload = JSON.stringify(latest, null, 2);
    navigator.clipboard
      .writeText(payload)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      })
      .catch((err) => {
        console.warn('Failed to copy 3D debug info to clipboard:', err);
      });
  }, [getDebugInfo, info]);

  if (!enabled || !info) {
    return null;
  }

  return (
    <div className="Map3D-debug-overlay" data-testid="map3d-debug-overlay">
      <div className="Map3D-debug-overlay-header">
        <span>3D Debug ({info.backend} / {info.gpuVendor})</span>
        <Button size="sm" variant="outline-light" className="py-0 px-2" onClick={handleCopy}>
          {copied ? 'Copied!' : 'Copy'}
        </Button>
      </div>
      <div>Grid: {info.gridType} | Y={info.activeY} | Cell {fmtInt3(info.cameraCell)}</div>
      <div>
        Cam ({info.cameraMode}): pos {fmtVec3(info.cameraPos)}
      </div>
      <div>
        Aim: {fmtVec3(info.cameraTarget)} | yaw {fmtNum(info.yawDeg)}° pitch {fmtNum(info.pitchDeg)}° zoom {fmtNum(info.zoom)} fov {fmtNum(info.fov)}°
      </div>
      <div>
        Occ: {info.occupancyBounds ? `${fmtInt3(info.occupancyBounds.min)}..${fmtInt3(info.occupancyBounds.max)}` : 'none'}
        {info.occupancySize ? ` (${info.occupancySize.x}×${info.occupancySize.y}×${info.occupancySize.z})` : ''}
        {` | defFloor=${info.defaultFloor ? 'on' : 'off'}`}
      </div>
      <div>
        LoS: {info.losMode} | Viewers: {info.viewerCount} | Lights: {info.activeLights}/{info.totalLights} (cap {info.maxShadowLights})
      </div>
      <div>
        Loop: {info.renderState} | Frames: {info.renderedFrames} | Last: {fmtNum(info.lastFrameMs)}ms | Pending bakes: {info.pendingLightBakes}
      </div>
      {info.viewers.length > 0 && (
        <div>
          Eyes: {info.viewers.map(fmtVec3).join(' ')}
        </div>
      )}
    </div>
  );
}

export default Map3DDebugOverlay;
