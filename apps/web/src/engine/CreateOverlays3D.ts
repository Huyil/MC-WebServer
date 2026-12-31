import * as THREE from 'three';
import { getItemDropMaterial } from './ProceduralTextures';

/** Create value-box / goggles speed text, e.g. "128 RPM" or "-128 RPM". */
export function formatCreateRpm(speed: number): string {
  const rounded = Math.round(speed * 10) / 10;
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return `${text} RPM`;
}

export interface TextLabelLine {
  text: string;
  color?: string;
}

const LABEL_FONT_PX = 30;
const LABEL_LINE_PX = 38;
const LABEL_LINE_WORLD = 0.22;
let measureCtx: CanvasRenderingContext2D | null = null;

/** Billboarded canvas-text label styled like Create's goggles overlay (white text, dark shadow). */
export class WorldTextLabel {
  readonly sprite: THREE.Sprite;
  private readonly canvas: HTMLCanvasElement;
  private readonly tex: THREE.CanvasTexture;
  private readonly mat: THREE.SpriteMaterial;
  private lastKey = '';

  constructor(depthTest = false) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = 128;
    this.canvas.height = LABEL_LINE_PX;
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.minFilter = THREE.LinearFilter;
    this.tex.magFilter = THREE.LinearFilter;
    this.tex.generateMipmaps = false;
    this.mat = new THREE.SpriteMaterial({
      map: this.tex,
      transparent: true,
      depthTest,
      depthWrite: false,
    });
    this.sprite = new THREE.Sprite(this.mat);
    this.sprite.renderOrder = 30;
    this.sprite.visible = false;
  }

  setLines(lines: TextLabelLine[]): void {
    const key = lines.map((l) => `${l.color ?? ''}|${l.text}`).join('\n');
    if (key === this.lastKey) return;
    this.lastKey = key;

    if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d')!;
    measureCtx.font = `bold ${LABEL_FONT_PX}px system-ui, sans-serif`;
    let textW = 0;
    for (const line of lines) textW = Math.max(textW, measureCtx.measureText(line.text).width);

    this.canvas.width = Math.max(64, Math.ceil(textW + 24));
    this.canvas.height = Math.max(LABEL_LINE_PX, lines.length * LABEL_LINE_PX);
    const ctx = this.canvas.getContext('2d')!;
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.font = `bold ${LABEL_FONT_PX}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const cx = this.canvas.width / 2;
    lines.forEach((line, i) => {
      const y = LABEL_LINE_PX * (i + 0.5);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.85)';
      ctx.fillText(line.text, cx + 2, y + 2);
      ctx.fillText(line.text, cx - 2, y + 2);
      ctx.fillText(line.text, cx, y + 2);
      ctx.fillStyle = line.color ?? '#ffffff';
      ctx.fillText(line.text, cx, y);
    });
    this.tex.needsUpdate = true;
    const worldH = lines.length * LABEL_LINE_WORLD;
    this.sprite.scale.set((worldH * this.canvas.width) / this.canvas.height, worldH, 1);
  }

  dispose(): void {
    this.tex.dispose();
    this.mat.dispose();
  }
}

export interface FilterMarkerSpec {
  /** Item Y above the block base. */
  y: number;
  /** Offset along the block's FACING direction (0 = centered above the block). */
  facingOffset: number;
  /** Sprite size in world units. */
  scale: number;
}

export const DEFAULT_FILTER_MARKER: FilterMarkerSpec = { y: 0.75, facingOffset: 0, scale: 0.4 };
export const FILTER_MARKER_BLOCKS: Record<string, Partial<FilterMarkerSpec>> = {
  // Funnel filter slot sits on the funnel's base (opposite the spout facing).
  'create:andesite_funnel': { y: 0.8, facingOffset: -0.5, scale: 0.38 },
  'create:brass_funnel': { y: 0.8, facingOffset: -0.5, scale: 0.38 },
  'create:andesite_belt_funnel': { y: 0.8, facingOffset: -0.5, scale: 0.38 },
  'create:brass_belt_funnel': { y: 0.8, facingOffset: -0.5, scale: 0.38 },
};

export function resolveFilterMarkerSpec(blockId: string): FilterMarkerSpec {
  return { ...DEFAULT_FILTER_MARKER, ...(FILTER_MARKER_BLOCKS[blockId] ?? {}) };
}

const filterSpriteMatCache = new Map<string, THREE.SpriteMaterial>();

/** Small billboarded item icon used for Create's filtering-behaviour markers. */
export function getFilterMarkerSprite(itemId: string, scale: number): THREE.Sprite {
  let mat = filterSpriteMatCache.get(itemId);
  if (!mat) {
    const map = getItemDropMaterial(itemId).map as THREE.Texture;
    mat = new THREE.SpriteMaterial({
      map,
      transparent: true,
      alphaTest: 0.4,
      depthWrite: false,
    });
    filterSpriteMatCache.set(itemId, mat);
  }
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(scale, scale, 1);
  sprite.renderOrder = 10;
  return sprite;
}
