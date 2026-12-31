import * as THREE from 'three';
import { clientAssets } from '../lib/assets';

type FaceKind = 'top' | 'bottom' | 'side';

function tryDrawRealAtlasTile(ctx: CanvasRenderingContext2D, blockId: string, face: FaceKind): boolean {
  const atlas = clientAssets.blockAtlas;
  const img = clientAssets.atlasImageEl;
  if (!atlas || !img) return false;

  const faces = clientAssets.blockFaces[blockId];
  const [ns, name] = blockId.split(':');
  const candidates: string[] = [];
  if (faces) {
    const ref = face === 'top' ? faces.top : face === 'bottom' ? faces.bottom : faces.side;
    if (ref) candidates.push(ref);
    if (faces.side) candidates.push(faces.side);
    if (faces.top) candidates.push(faces.top);
  }
  if (ns && name) {
    if (face === 'top') candidates.push(`${ns}:block/${name}_top`);
    if (face === 'bottom') candidates.push(`${ns}:block/${name}_bottom`);
    if (face === 'side') candidates.push(`${ns}:block/${name}_side`, `${ns}:block/${name}_front`);
    candidates.push(`${ns}:block/${name}`);
    if (blockId === 'minecraft:water') candidates.push('minecraft:block/water_still');
    if (blockId === 'minecraft:lava') candidates.push('minecraft:block/lava_still');
  }

  for (const key of candidates) {
    const rect = atlas.textures[key];
    if (!rect) continue;
    const sx = Math.round(rect.u * atlas.width);
    const sy = Math.round(rect.v * atlas.height);
    const sw = Math.max(1, Math.round(rect.w * atlas.width));
    const sh = Math.max(1, Math.round(rect.h * atlas.height));
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, 16, 16);

    // Apply Minecraft biome tint for grayscale grass/foliage/water textures
    if (
      (blockId === 'minecraft:grass_block' && face === 'top') ||
      blockId.includes('leaves') ||
      blockId === 'minecraft:short_grass' ||
      blockId === 'minecraft:tall_grass' ||
      blockId === 'minecraft:seagrass'
    ) {
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = blockId.includes('leaves') ? '#5fa342' : '#73bf4b';
      ctx.fillRect(0, 0, 16, 16);
      ctx.globalCompositeOperation = 'source-over';
    } else if (blockId === 'minecraft:water') {
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = '#3f76e4';
      ctx.fillRect(0, 0, 16, 16);
      ctx.globalCompositeOperation = 'source-over';
    }
    return true;
  }
  return false;
}

export function clearMaterialCache(): void {
  materialCache.clear();
  itemMaterialCache.clear();
  itemMatNeedsUpgrade.clear();
}

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function seededRand(seed: number): () => number {
  let x = seed || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 4294967296;
  };
}

function drawNoise(ctx: CanvasRenderingContext2D, baseHex: string, variance: number, seed: number) {
  const rand = seededRand(seed);
  const c = new THREE.Color(baseHex);
  const br = Math.round(c.r * 255);
  const bg = Math.round(c.g * 255);
  const bb = Math.round(c.b * 255);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const d = Math.round((rand() - 0.5) * 2 * variance);
      const r = Math.max(0, Math.min(255, br + d));
      const g = Math.max(0, Math.min(255, bg + d));
      const b = Math.max(0, Math.min(255, bb + d));
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(x, y, 1, 1);
    }
  }
}

function paintBlockFace(ctx: CanvasRenderingContext2D, blockId: string, face: FaceKind) {
  const seed = hashStr(`${blockId}:${face}`);
  ctx.clearRect(0, 0, 16, 16);

  if (blockId === 'minecraft:grass_block') {
    if (face === 'top') {
      drawNoise(ctx, '#5ea142', 18, seed);
    } else if (face === 'bottom') {
      drawNoise(ctx, '#855f42', 16, seed);
    } else {
      drawNoise(ctx, '#855f42', 16, seed);
      const rand = seededRand(seed + 7);
      for (let x = 0; x < 16; x++) {
        const depth = 3 + Math.floor(rand() * 3);
        for (let y = 0; y < depth; y++) {
          ctx.fillStyle = y === 0 ? '#67b048' : '#53943a';
          ctx.fillRect(x, y, 1, 1);
        }
      }
    }
    return;
  }

  if (blockId === 'minecraft:dirt') {
    drawNoise(ctx, '#866043', 18, seed);
    return;
  }

  if (blockId === 'minecraft:cobblestone') {
    drawNoise(ctx, '#7e7e7e', 24, seed);
    ctx.fillStyle = '#575757';
    for (let i = 0; i < 16; i += 4) {
      ctx.fillRect(0, i, 16, 1);
      ctx.fillRect((i * 3) % 16, i, 1, 4);
    }
    return;
  }

  if (blockId === 'minecraft:stone') {
    drawNoise(ctx, '#8a8a8a', 14, seed);
    return;
  }

  if (blockId === 'minecraft:oak_log') {
    if (face === 'top' || face === 'bottom') {
      drawNoise(ctx, '#b3905c', 12, seed);
      ctx.strokeStyle = '#6c502e';
      ctx.lineWidth = 1;
      ctx.strokeRect(0.5, 0.5, 15, 15);
      ctx.strokeStyle = '#8b6a3e';
      ctx.strokeRect(3.5, 3.5, 9, 9);
    } else {
      drawNoise(ctx, '#6b5130', 16, seed);
      ctx.fillStyle = '#4e391f';
      for (const x of [2, 6, 11, 14]) ctx.fillRect(x, 0, 1, 16);
    }
    return;
  }

  if (blockId === 'minecraft:oak_planks' || blockId === 'minecraft:oak_slab') {
    drawNoise(ctx, '#b08e58', 12, seed);
    ctx.fillStyle = '#8a6b3d';
    for (const y of [0, 4, 8, 12]) ctx.fillRect(0, y, 16, 1);
    ctx.fillRect(7, 0, 1, 4);
    ctx.fillRect(12, 4, 1, 4);
    ctx.fillRect(4, 8, 1, 4);
    ctx.fillRect(10, 12, 1, 4);
    return;
  }

  if (blockId === 'minecraft:oak_leaves' || blockId === 'minecraft:oak_sapling') {
    drawNoise(ctx, '#3e7f2b', 22, seed);
    const rand = seededRand(seed + 13);
    ctx.fillStyle = '#255218';
    for (let i = 0; i < 36; i++) {
      ctx.fillRect(Math.floor(rand() * 16), Math.floor(rand() * 16), 2, 1);
    }
    return;
  }

  if (blockId === 'minecraft:crafting_table') {
    if (face === 'top') {
      drawNoise(ctx, '#a67b43', 10, seed);
      ctx.fillStyle = '#5c3c1b';
      for (const p of [5, 10]) {
        ctx.fillRect(p, 1, 1, 14);
        ctx.fillRect(1, p, 14, 1);
      }
      ctx.strokeStyle = '#5c3c1b';
      ctx.strokeRect(0.5, 0.5, 15, 15);
    } else {
      drawNoise(ctx, '#996d3a', 12, seed);
      ctx.fillStyle = '#60401e';
      ctx.fillRect(0, 0, 16, 2);
      ctx.fillStyle = '#c8c8c8';
      ctx.fillRect(3, 5, 3, 6);
      ctx.fillRect(10, 4, 2, 7);
    }
    return;
  }

  if (blockId === 'minecraft:furnace') {
    drawNoise(ctx, '#737373', 14, seed);
    if (face === 'side') {
      ctx.fillStyle = '#242424';
      ctx.fillRect(3, 3, 10, 5);
      ctx.fillStyle = '#ff7b1c';
      ctx.fillRect(4, 10, 8, 4);
      ctx.fillStyle = '#ffd047';
      ctx.fillRect(5, 11, 6, 2);
    }
    return;
  }

  if (blockId === 'minecraft:chest') {
    drawNoise(ctx, '#a87432', 12, seed);
    ctx.strokeStyle = '#5e3d14';
    ctx.strokeRect(0.5, 0.5, 15, 15);
    ctx.fillStyle = '#40290d';
    ctx.fillRect(0, 5, 16, 1);
    ctx.fillStyle = '#e5cf7c';
    ctx.fillRect(7, 4, 2, 4);
    return;
  }

  if (blockId === 'minecraft:water') {
    drawNoise(ctx, '#2f72d4', 14, seed);
    ctx.fillStyle = 'rgba(130, 198, 255, 0.35)';
    ctx.fillRect(2, 3, 6, 1);
    ctx.fillRect(8, 10, 5, 1);
    return;
  }

  if (blockId === 'minecraft:lava') {
    drawNoise(ctx, '#e85a14', 28, seed);
    ctx.fillStyle = '#ffcf38';
    ctx.fillRect(2, 4, 4, 2);
    ctx.fillRect(9, 10, 5, 2);
    return;
  }

  if (blockId === 'minecraft:glass') {
    ctx.fillStyle = 'rgba(168, 224, 240, 0.25)';
    ctx.fillRect(0, 0, 16, 16);
    ctx.strokeStyle = '#d4f3fc';
    ctx.strokeRect(0.5, 0.5, 15, 15);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(3, 3, 2, 2);
    ctx.fillRect(5, 5, 1, 1);
    return;
  }

  if (blockId === 'ae2:controller') {
    drawNoise(ctx, '#202230', 8, seed);
    ctx.strokeStyle = '#383d54';
    ctx.strokeRect(0.5, 0.5, 15, 15);
    ctx.fillStyle = '#7c4dff';
    ctx.fillRect(2, 2, 12, 2);
    ctx.fillRect(2, 12, 12, 2);
    ctx.fillStyle = '#38e8ff';
    ctx.fillRect(4, 6, 8, 4);
    ctx.fillStyle = '#d6b4ff';
    ctx.fillRect(6, 7, 4, 2);
    return;
  }

  if (blockId === 'ae2:drive') {
    drawNoise(ctx, '#38465e', 10, seed);
    ctx.strokeStyle = '#222b3b';
    ctx.strokeRect(0.5, 0.5, 15, 15);
    for (let r = 0; r < 5; r++) {
      ctx.fillStyle = '#1b202b';
      ctx.fillRect(2, 2 + r * 3, 5, 2);
      ctx.fillRect(9, 2 + r * 3, 5, 2);
      ctx.fillStyle = r < 2 ? '#34eb89' : '#35b4f0';
      ctx.fillRect(2, 2 + r * 3, 2, 1);
      ctx.fillRect(9, 2 + r * 3, 2, 1);
    }
    return;
  }

  if (blockId === 'ae2:crafting_terminal') {
    drawNoise(ctx, '#2c374c', 10, seed);
    ctx.fillStyle = '#162536';
    ctx.fillRect(2, 2, 12, 12);
    ctx.fillStyle = '#4ad2ff';
    ctx.fillRect(3, 3, 10, 4);
    ctx.fillStyle = '#8b6aff';
    ctx.fillRect(3, 9, 4, 4);
    ctx.fillStyle = '#53f2a8';
    ctx.fillRect(9, 9, 4, 4);
    return;
  }

  if (blockId === 'ae2:64k_crafting_storage' || blockId === 'ae2:pattern_provider') {
    drawNoise(ctx, '#3f516e', 10, seed);
    ctx.strokeStyle = '#62b6ff';
    ctx.strokeRect(2.5, 2.5, 11, 11);
    ctx.fillStyle = blockId.includes('pattern') ? '#a77bff' : '#58d8ff';
    ctx.fillRect(5, 5, 6, 6);
    return;
  }

  if (blockId === 'ae2:fluix_glass_cable') {
    drawNoise(ctx, '#7a52d4', 18, seed);
    ctx.fillStyle = '#b494ff';
    ctx.fillRect(3, 3, 10, 10);
    return;
  }

  if (blockId === 'exdeorum:oak_sieve') {
    drawNoise(ctx, '#b8925a', 12, seed);
    if (face === 'top') {
      ctx.fillStyle = '#dfd9c8';
      for (let y = 2; y < 14; y += 2) ctx.fillRect(2, y, 12, 1);
      for (let x = 2; x < 14; x += 2) ctx.fillRect(x, 2, 1, 12);
    }
    return;
  }

  if (blockId === 'allthemodium:allthemodium_block') {
    drawNoise(ctx, '#f7a51c', 18, seed);
    ctx.strokeStyle = '#ffe57a';
    ctx.strokeRect(1.5, 1.5, 13, 13);
    ctx.fillStyle = '#fff1a8';
    ctx.fillRect(4, 4, 3, 3);
    return;
  }

  if (blockId === 'minecraft:lantern' || blockId === 'minecraft:torch') {
    drawNoise(ctx, '#383842', 10, seed);
    ctx.fillStyle = '#ffcb47';
    ctx.fillRect(4, 4, 8, 8);
    ctx.fillStyle = '#fff4b8';
    ctx.fillRect(6, 6, 4, 4);
    return;
  }

  // Deterministic pixel texture for any arbitrary live mod block
  const hue = hashStr(blockId) % 360;
  const col = new THREE.Color().setHSL(hue / 360, 0.45, 0.48);
  drawNoise(ctx, `#${col.getHexString()}`, 18, seed);
  ctx.strokeStyle = 'rgba(0,0,0,0.25)';
  ctx.strokeRect(0.5, 0.5, 15, 15);
}

const materialCache = new Map<string, THREE.MeshLambertMaterial | THREE.MeshLambertMaterial[]>();
const itemMaterialCache = new Map<string, THREE.MeshBasicMaterial>();
const itemMatNeedsUpgrade = new Set<string>();
const iconSheetCache = new Map<string, Promise<HTMLImageElement | null>>();

function loadImageOnce(url: string): Promise<HTMLImageElement | null> {
  const existing = iconSheetCache.get(url);
  if (existing) return existing;
  const p = new Promise<HTMLImageElement | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
  iconSheetCache.set(url, p);
  return p;
}

function drawItemPlaceholder(ctx: CanvasRenderingContext2D, itemId: string): void {
  ctx.clearRect(0, 0, 64, 64);
  const hue = hashStr(itemId) % 360;
  const col = new THREE.Color().setHSL(hue / 360, 0.58, 0.56);
  const dark = new THREE.Color().setHSL(hue / 360, 0.55, 0.34);
  const cx = 32;
  const cy = 32;
  const r = 18;
  // Crisp pixel diamond silhouette (not a full opaque square)
  for (let py = 0; py < 16; py++) {
    for (let px = 0; px < 16; px++) {
      const dx = Math.abs(px * 4 + 2 - cx);
      const dy = Math.abs(py * 4 + 2 - cy);
      const d = dx + dy;
      if (d <= r) {
        ctx.fillStyle = d >= r - 4 ? `#${dark.getHexString()}` : `#${col.getHexString()}`;
        ctx.fillRect(px * 4, py * 4, 4, 4);
      }
    }
  }
}

function tryDrawAtlasItemTile(ctx: CanvasRenderingContext2D, itemId: string): boolean {
  const atlas = clientAssets.blockAtlas;
  const img = clientAssets.atlasImageEl;
  if (!atlas || !img) return false;
  const [ns, name] = itemId.split(':');
  if (!ns || !name) return false;
  for (const key of [`${ns}:item/${name}`, `${ns}:block/${name}`]) {
    const rect = atlas.textures[key];
    if (!rect) continue;
    const sx = Math.round(rect.u * atlas.width);
    const sy = Math.round(rect.v * atlas.height);
    const sw = Math.max(1, Math.round(rect.w * atlas.width));
    const sh = Math.max(1, Math.round(rect.h * atlas.height));
    ctx.clearRect(0, 0, 64, 64);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, 64, 64);
    return true;
  }
  return false;
}

function populateItemDropCanvas(itemId: string, canvas: HTMLCanvasElement, tex: THREE.CanvasTexture): void {
  const ctx = canvas.getContext('2d')!;
  const hasAssets = Boolean(clientAssets.icons || clientAssets.manifest?.liveIconEndpoint || clientAssets.blockAtlas);
  if (hasAssets) itemMatNeedsUpgrade.delete(itemId);
  else itemMatNeedsUpgrade.add(itemId);

  const sprite = clientAssets.getIconSprite(itemId);
  if (sprite) {
    void loadImageOnce(sprite.url).then((img) => {
      if (img) {
        const tilePx = sprite.grid > 0 ? img.width / sprite.grid : (clientAssets.icons?.iconSize ?? 64);
        ctx.clearRect(0, 0, 64, 64);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(img, sprite.col * tilePx, sprite.row * tilePx, tilePx, tilePx, 0, 0, 64, 64);
        tex.needsUpdate = true;
        return;
      }
      void tryLiveOrAtlasFallback(itemId, ctx, tex);
    });
    return;
  }

  void tryLiveOrAtlasFallback(itemId, ctx, tex);
}

async function tryLiveOrAtlasFallback(
  itemId: string,
  ctx: CanvasRenderingContext2D,
  tex: THREE.CanvasTexture,
): Promise<void> {
  const liveUrl = clientAssets.getLiveIconUrl(itemId);
  if (liveUrl) {
    const img = await loadImageOnce(liveUrl);
    if (img) {
      ctx.clearRect(0, 0, 64, 64);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, 0, 0, 64, 64);
      tex.needsUpdate = true;
      return;
    }
  }
  if (tryDrawAtlasItemTile(ctx, itemId)) {
    tex.needsUpdate = true;
  }
}

export function isBlockDropItem(itemId: string, isBlockFromCatalog?: boolean): boolean {
  if (isBlockFromCatalog === true) return true;
  if (isBlockFromCatalog === false) return false;

  // Catalog entry missing: fall back to block-model / atlas evidence.
  if (clientAssets.blockModels?.states[itemId]) return true;
  if (clientAssets.blockFaces[itemId]) return true;
  const [ns, name] = itemId.split(':');
  const textures = clientAssets.blockAtlas?.textures;
  if (
    textures &&
    ns &&
    name &&
    (textures[`${ns}:block/${name}`] ||
      textures[`${ns}:block/${name}_side`] ||
      textures[`${ns}:block/${name}_top`])
  ) {
    return true;
  }
  return false;
}

export function getItemDropMaterial(itemId: string): THREE.MeshBasicMaterial {
  const cached = itemMaterialCache.get(itemId);
  if (cached) {
    if (itemMatNeedsUpgrade.has(itemId) && (clientAssets.icons || clientAssets.blockAtlas)) {
      const tex = cached.map as THREE.CanvasTexture;
      const canvas = tex.image as HTMLCanvasElement;
      populateItemDropCanvas(itemId, canvas, tex);
    }
    return cached;
  }

  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  drawItemPlaceholder(ctx, itemId);

  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.SRGBColorSpace;

  const mat = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: false,
    alphaTest: 0.4,
    side: THREE.DoubleSide,
  });

  itemMaterialCache.set(itemId, mat);
  populateItemDropCanvas(itemId, canvas, tex);
  return mat;
}

export function isTranslucentBlock(id: string): boolean {
  return id === 'minecraft:water' || id === 'minecraft:glass' || id.includes('glass');
}

export function isFullOpaqueCube(id: string, shape?: string): boolean {
  if (id === 'minecraft:air') return false;
  if (isTranslucentBlock(id)) return false;
  if (id === 'minecraft:oak_leaves') return false;
  if (shape && shape !== 'cube') return false;
  return true;
}

export function getBlockMaterial(blockId: string): THREE.MeshLambertMaterial | THREE.MeshLambertMaterial[] {
  const cached = materialCache.get(blockId);
  if (cached) return cached;

  const makeFaceMat = (face: FaceKind) => {
    const canvas = document.createElement('canvas');
    canvas.width = 16;
    canvas.height = 16;
    const ctx = canvas.getContext('2d')!;
    if (!tryDrawRealAtlasTile(ctx, blockId, face)) {
      paintBlockFace(ctx, blockId, face);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.colorSpace = THREE.SRGBColorSpace;

    const translucent = isTranslucentBlock(blockId);
    const emissive =
      blockId === 'minecraft:lava'
        ? 0xff5a14
        : blockId === 'ae2:controller'
          ? 0x3b2478
          : blockId === 'minecraft:lantern' || blockId === 'minecraft:torch'
            ? 0xffb833
            : blockId === 'allthemodium:allthemodium_block'
              ? 0x5c3600
              : 0x000000;

    return new THREE.MeshLambertMaterial({
      map: tex,
      transparent: translucent,
      opacity: blockId === 'minecraft:water' ? 0.72 : blockId === 'minecraft:glass' ? 0.58 : 1,
      emissive,
      emissiveIntensity: emissive ? 0.45 : 0,
    });
  };

  const hasModelFaces = Boolean(clientAssets.blockFaces[blockId]?.top && clientAssets.blockFaces[blockId]?.top !== clientAssets.blockFaces[blockId]?.side);
  const multiFace =
    hasModelFaces ||
    blockId === 'minecraft:grass_block' ||
    blockId === 'minecraft:oak_log' ||
    blockId === 'minecraft:crafting_table' ||
    blockId === 'minecraft:furnace' ||
    blockId === 'exdeorum:oak_sieve';

  if (multiFace) {
    const side = makeFaceMat('side');
    const top = makeFaceMat('top');
    const bottom = makeFaceMat('bottom');
    // Three.js BoxGeometry material order: +x, -x, +y, -y, +z, -z
    const arr = [side, side, top, bottom, side, side];
    materialCache.set(blockId, arr);
    return arr;
  }

  const single = makeFaceMat('side');
  materialCache.set(blockId, single);
  return single;
}
