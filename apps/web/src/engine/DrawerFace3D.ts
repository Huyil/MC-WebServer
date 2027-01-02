import * as THREE from 'three';
import type { BlockFace, FunctionalDrawerState } from '@wmp/protocol';
import { clientAssets } from '../lib/assets';

const DRAWER_PLANE_GEO = new THREE.PlaneGeometry(0.88, 0.88);
const imageCache = new Map<string, HTMLImageElement>();
const imagePending = new Set<string>();

function formatDrawerQty(n: number, fluid?: boolean): string {
  if (fluid) {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}kB`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}B`;
    return `${n}mB`;
  }
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${Math.floor(n / 1_000)}k`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function getCachedImage(url: string, onLoad: () => void): HTMLImageElement | null {
  const existing = imageCache.get(url);
  if (existing) return existing.complete && existing.naturalWidth > 0 ? existing : null;
  if (imagePending.has(url)) return null;
  imagePending.add(url);
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    imagePending.delete(url);
    imageCache.set(url, img);
    onLoad();
  };
  img.onerror = () => {
    imagePending.delete(url);
  };
  img.src = url;
  return null;
}

function drawItemIconToCanvas(
  ctx: CanvasRenderingContext2D,
  itemId: string,
  cx: number,
  cy: number,
  size: number,
  onAsyncReady: () => void,
): void {
  if (!itemId) return;
  const x = Math.round(cx - size * 0.5);
  const y = Math.round(cy - size * 0.5);

  // 1. Packed sprite sheet (fastest, zero extra HTTP requests)
  const sprite = clientAssets.getIconSprite(itemId);
  if (sprite) {
    const img = getCachedImage(sprite.url, onAsyncReady);
    if (img) {
      const cell = img.naturalWidth / sprite.grid;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, sprite.col * cell, sprite.row * cell, cell, cell, x, y, size, size);
      return;
    }
  }

  // 2. Live icon fallback
  const liveUrl = clientAssets.getLiveIconUrl(itemId);
  if (liveUrl) {
    const img = getCachedImage(liveUrl, onAsyncReady);
    if (img) {
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, x, y, size, size);
      return;
    }
  }

  // 3. Fallback tinted badge while image loads or for fluids
  let h = 0;
  for (let i = 0; i < itemId.length; i++) h = (h * 31 + itemId.charCodeAt(i)) % 360;
  ctx.fillStyle = `hsl(${h}, 55%, 46%)`;
  ctx.fillRect(x + 2, y + 2, size - 4, size - 4);
  ctx.strokeStyle = 'rgba(255,255,255,0.45)';
  ctx.lineWidth = 2;
  ctx.strokeRect(x + 2, y + 2, size - 4, size - 4);
}

interface SlotLayout {
  cx: number;
  cy: number;
  iconSize: number;
  fontSize: number;
  barW: number;
}

function layoutForDrawer(drawerType: string, slotCount: number): SlotLayout[] {
  const dt = (drawerType || '').toUpperCase();
  if (dt === 'X_2' || dt === 'SIMPLE_COMPACTING' || slotCount === 2) {
    return [
      { cx: 64, cy: 30, iconSize: 38, fontSize: 13, barW: 72 },
      { cx: 64, cy: 94, iconSize: 38, fontSize: 13, barW: 72 },
    ];
  }
  if (dt === 'COMPACTING' || slotCount === 3) {
    return [
      { cx: 64, cy: 30, iconSize: 36, fontSize: 12, barW: 60 },
      { cx: 34, cy: 94, iconSize: 34, fontSize: 12, barW: 48 },
      { cx: 94, cy: 94, iconSize: 34, fontSize: 12, barW: 48 },
    ];
  }
  if (dt === 'X_4' || slotCount >= 4) {
    return [
      { cx: 34, cy: 30, iconSize: 34, fontSize: 12, barW: 48 },
      { cx: 94, cy: 30, iconSize: 34, fontSize: 12, barW: 48 },
      { cx: 34, cy: 94, iconSize: 34, fontSize: 12, barW: 48 },
      { cx: 94, cy: 94, iconSize: 34, fontSize: 12, barW: 48 },
    ];
  }
  return [{ cx: 64, cy: 56, iconSize: 64, fontSize: 18, barW: 88 }];
}

function applyFacingTransform(mesh: THREE.Mesh, bx: number, by: number, bz: number, facing: BlockFace | undefined): void {
  const offset = 0.506;
  mesh.rotation.set(0, 0, 0);
  switch (facing) {
    case 'north':
      mesh.position.set(bx + 0.5, by + 0.5, bz + 0.5 - offset);
      mesh.rotation.y = Math.PI;
      break;
    case 'south':
      mesh.position.set(bx + 0.5, by + 0.5, bz + 0.5 + offset);
      break;
    case 'east':
      mesh.position.set(bx + 0.5 + offset, by + 0.5, bz + 0.5);
      mesh.rotation.y = Math.PI * 0.5;
      break;
    case 'west':
      mesh.position.set(bx + 0.5 - offset, by + 0.5, bz + 0.5);
      mesh.rotation.y = -Math.PI * 0.5;
      break;
    default:
      mesh.position.set(bx + 0.5, by + 0.5, bz + 0.5 - offset);
      mesh.rotation.y = Math.PI;
      break;
  }
}

export class DrawerFaceInstance {
  readonly mesh: THREE.Mesh;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx2d: CanvasRenderingContext2D;
  private readonly texture: THREE.CanvasTexture;
  private readonly material: THREE.MeshBasicMaterial;
  private readonly bx: number;
  private readonly by: number;
  private readonly bz: number;
  private lastSig = '';
  private lastState: FunctionalDrawerState | null = null;
  private disposed = false;

  constructor(bx: number, by: number, bz: number, state: FunctionalDrawerState) {
    this.bx = bx;
    this.by = by;
    this.bz = bz;
    this.canvas = document.createElement('canvas');
    this.canvas.width = 128;
    this.canvas.height = 128;
    this.ctx2d = this.canvas.getContext('2d')!;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.magFilter = THREE.NearestFilter;
    this.texture.minFilter = THREE.LinearFilter;
    this.material = new THREE.MeshBasicMaterial({
      map: this.texture,
      transparent: true,
      alphaTest: 0.05,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.mesh = new THREE.Mesh(DRAWER_PLANE_GEO, this.material);
    this.mesh.renderOrder = 1;
    this.update(state);
  }

  update(state: FunctionalDrawerState): void {
    if (this.disposed) return;
    const sig = JSON.stringify(state);
    if (sig === this.lastSig) return;
    this.lastSig = sig;
    this.lastState = state;
    applyFacingTransform(this.mesh, this.bx, this.by, this.bz, state.facing);
    this.paint(state);
  }

  private paint(state: FunctionalDrawerState): void {
    if (this.disposed) return;
    const ctx = this.ctx2d;
    ctx.clearRect(0, 0, 128, 128);

    const slots = state.slots ?? [];
    const layouts = layoutForDrawer(state.drawerType, slots.length);
    const repaint = () => {
      if (!this.disposed && this.lastState) this.paint(this.lastState);
    };

    for (let i = 0; i < Math.min(slots.length, layouts.length); i++) {
      const s = slots[i];
      const lay = layouts[i];
      if (!s.itemId) continue;

      drawItemIconToCanvas(ctx, s.itemId, lay.cx, lay.cy, lay.iconSize, repaint);

      // Quantity text directly beneath the icon
      const qtyText = formatDrawerQty(s.count, s.fluid);
      ctx.font = `700 ${lay.fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      const ty = Math.min(126 - lay.fontSize, lay.cy + lay.iconSize * 0.5 + 1);
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
      ctx.strokeText(qtyText, lay.cx, ty);
      ctx.fillStyle = s.count > 0 ? '#ffffff' : '#94a3b8';
      ctx.fillText(qtyText, lay.cx, ty);

      // Subtle capacity fill bar
      if (s.limit > 0) {
        const ratio = Math.min(1, s.count / s.limit);
        const bx = Math.round(lay.cx - lay.barW * 0.5);
        const by = Math.min(124, ty + lay.fontSize + 2);
        ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
        ctx.fillRect(bx, by, lay.barW, 3);
        ctx.fillStyle = ratio >= 0.99 ? '#f59e0b' : '#38bdf8';
        ctx.fillRect(bx, by, Math.round(lay.barW * ratio), 3);
      }
    }

    // Compact status dots at top edge (gold = locked, purple = void, cyan = creative)
    if (state.locked) {
      ctx.fillStyle = '#facc15';
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(64, 7, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    if (state.voidUpgrade) {
      ctx.fillStyle = '#a855f7';
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(118, 7, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    if (state.creative) {
      ctx.fillStyle = '#38bdf8';
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(10, 7, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    this.texture.needsUpdate = true;
  }

  dispose(): void {
    this.disposed = true;
    this.texture.dispose();
    this.material.dispose();
  }
}
