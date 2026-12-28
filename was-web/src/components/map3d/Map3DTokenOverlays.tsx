import { useCallback, useState } from 'react';

import { hexColours } from '../../models/featureColour';
import type { ProjectedTokenOverlay3D } from '../../models/three3d/drawing3d';

const FALLBACK_BG_HEX = '#6b7280';

function resolveTokenBgHex(colourIndex: number): string {
  const len = hexColours.length;
  if (len === 0) {
    return FALLBACK_BG_HEX;
  }
  const safeIdx = ((Math.trunc(colourIndex) % len) + len) % len;
  return hexColours[safeIdx];
}

function linearChannel(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function contrastTextColour(hex: string): string {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!match) {
    return '#ffffff';
  }
  const value = parseInt(match[1], 16);
  const r = (value >> 16) & 0xff;
  const g = (value >> 8) & 0xff;
  const b = value & 0xff;
  const luminance = 0.2126 * linearChannel(r) + 0.7152 * linearChannel(g) + 0.0722 * linearChannel(b);
  return luminance > 0.36 ? '#111827' : '#ffffff';
}

function tokenMonogram(text: string, name: string): string {
  const source = text.trim().length > 0 ? text.trim() : name.trim();
  return source.slice(0, 3);
}

export interface IMap3DTokenOverlaysProps {
  overlays: readonly ProjectedTokenOverlay3D[];
}

function Map3DTokenOverlays({ overlays }: IMap3DTokenOverlaysProps) {
  const [failedUrls, setFailedUrls] = useState<ReadonlySet<string>>(() => new Set());

  const handleImageError = useCallback((url: string) => {
    console.warn(`Failed to load 3D token sprite overlay image: ${url}`);
    setFailedUrls(prev => {
      if (prev.has(url)) {
        return prev;
      }
      const next = new Set(prev);
      next.add(url);
      return next;
    });
  }, []);

  return (
    <div className="Map3D-overlays" aria-hidden="true">
      {overlays.map(overlay => {
        if (!overlay.visible) {
          return null;
        }
        const diameter = Math.max(16, overlay.radiusPx * 2);
        const bgHex = resolveTokenBgHex(overlay.colour);
        const fgHex = contrastTextColour(bgHex);
        const label = tokenMonogram(overlay.text, overlay.name);
        const fontSize = Math.max(
          9,
          Math.floor(diameter * (label.length >= 3 ? 0.3 : label.length === 2 ? 0.38 : 0.46))
        );
        const showImage =
          overlay.spriteUrl !== undefined &&
          overlay.spriteUrl.length > 0 &&
          !failedUrls.has(overlay.spriteUrl);
        const className = overlay.errorFlash
          ? 'Map3D-token-overlay Map3D-token-overlay--error'
          : overlay.selected
            ? 'Map3D-token-overlay Map3D-token-overlay--selected'
            : 'Map3D-token-overlay';

        return (
          <div
            key={overlay.id}
            className={className}
            style={{
              left: `${overlay.screenX}px`,
              top: `${overlay.screenY}px`,
              width: `${diameter}px`,
              height: `${diameter}px`,
              backgroundColor: bgHex,
              color: fgHex,
            }}
          >
            {showImage && overlay.spriteUrl !== undefined ? (
              <img
                src={overlay.spriteUrl}
                alt={overlay.name || overlay.text}
                className="Map3D-token-overlay-img"
                draggable={false}
                onError={() => handleImageError(overlay.spriteUrl ?? '')}
              />
            ) : (
              <span
                className="Map3D-token-overlay-monogram"
                style={{ fontSize: `${fontSize}px` }}
              >
                {label}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

export default Map3DTokenOverlays;
