import { useEffect, useRef, useState } from 'react';
import { appPath } from '../lib/base-url';

interface PlayerHeadAvatarProps {
  skinUrl?: string | null;
  name?: string;
  size?: number;
}

/**
 * Renders a crisp pixel-art 8x8 Minecraft player head (+ outer hat layer) from a skin URL.
 * Prefers Gateway's /api/skin proxy and falls back to loading the skin URL directly on pure static hosts.
 */
export function PlayerHeadAvatar({ skinUrl, name = 'P', size = 20 }: PlayerHeadAvatarProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
    if (!skinUrl) return;
    let cancelled = false;
    let triedDirect = false;
    const proxied = skinUrl.startsWith('/api/') || skinUrl.startsWith(appPath('api/'))
      ? skinUrl
      : appPath(`api/skin?url=${encodeURIComponent(skinUrl)}`);
    const img = new Image();
    // No crossOrigin: the head is only drawn onto a display canvas (never read back), so the
    // direct skin URL also works on pure-static deployments where the /api/skin proxy is absent.
    img.onload = () => {
      if (cancelled) return;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.imageSmoothingEnabled = false;
      ctx.clearRect(0, 0, 8, 8);
      const unit = img.naturalWidth / 64;
      if (unit <= 0) {
        setFailed(true);
        return;
      }
      ctx.drawImage(img, 8 * unit, 8 * unit, 8 * unit, 8 * unit, 0, 0, 8, 8);
      if (img.naturalHeight >= 32 * unit) {
        ctx.drawImage(img, 40 * unit, 8 * unit, 8 * unit, 8 * unit, 0, 0, 8, 8);
      }
    };
    img.onerror = () => {
      if (cancelled) return;
      if (!triedDirect && proxied !== skinUrl) {
        triedDirect = true;
        img.src = skinUrl;
        return;
      }
      setFailed(true);
    };
    img.src = proxied;
    return () => {
      cancelled = true;
    };
  }, [skinUrl]);

  if (!skinUrl || failed) {
    return (
      <span
        className="skin-avatar placeholder"
        style={{ width: size, height: size, fontSize: Math.max(9, Math.round(size * 0.56)) }}
      >
        {(name || 'P')[0].toUpperCase()}
      </span>
    );
  }

  return (
    <canvas
      ref={canvasRef}
      width={8}
      height={8}
      className="skin-avatar"
      style={{ width: size, height: size, imageRendering: 'pixelated' }}
    />
  );
}
