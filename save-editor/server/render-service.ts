/**
 * 内容包材质服务（Node）：懒加载 blocks.json / atlas.json，按需下发。
 *
 * 纯逻辑（区块解包、payload 组装）在 `core/render.ts`；
 * 浏览器端由静态资源 / 分片替代这里的 fs 读取。
 */
import fsp from 'node:fs/promises';
import path from 'node:path';

import { toBase64 } from '../core/binary.ts';
import type { BlockVisual, RenderAssets, TextureRect, PackAtlas } from '../core/render.ts';
import { AE2_CABLE_TEXTURE_KEYS } from '../core/ae2-cables.ts';

/** 懒加载内容包的 blocks.json / atlas.json（32MB JSON 只在第一次渲染时读）。 */
export class RenderService {
  private packDir: string | null;
  private blocks: Map<string, BlockVisual> | null = null;
  private atlas: PackAtlas | null = null;
  private loading: Promise<void> | null = null;

  constructor(packDir: string | null) {
    this.packDir = packDir;
  }

  get available(): boolean {
    return !!this.packDir;
  }

  /** 已加载的方块 id 集合（未加载时为空；地图接口会先 await ensureLoaded）。 */
  get knownBlocks(): Map<string, BlockVisual> {
    return this.blocks ?? new Map();
  }

  async ensureLoaded(): Promise<void> {
    if (this.blocks && this.atlas) return;
    if (this.loading) return this.loading;
    this.loading = (async () => {
      if (!this.packDir) throw new Error('没有内容包目录，无法渲染');
      const [blocksRaw, atlasRaw] = await Promise.all([
        fsp.readFile(path.join(this.packDir, 'blocks.json'), 'utf8'),
        fsp.readFile(path.join(this.packDir, 'atlas.json'), 'utf8'),
      ]);
      const blocksObj = JSON.parse(blocksRaw) as Record<string, BlockVisual>;
      this.blocks = new Map(Object.entries(blocksObj));
      this.atlas = JSON.parse(atlasRaw) as PackAtlas;
      console.log(`[render] 已加载 ${this.blocks.size} 个方块定义 / ${Object.keys(this.atlas.textures).length} 个材质`);
    })();
    try {
      await this.loading;
    } finally {
      this.loading = null;
    }
  }

  /** 内容包里有没有这个方块（地图用来判断“算不算地形”）。 */
  async hasBlock(id: string): Promise<boolean> {
    if (!this.blocks) {
      try {
        await this.ensureLoaded();
      } catch {
        return false;
      }
    }
    return this.blocks!.has(id);
  }

  async atlasPng(): Promise<Buffer | null> {
    if (!this.packDir) return null;
    try {
      return await fsp.readFile(path.join(this.packDir, 'atlas.png'));
    } catch {
      return null;
    }
  }

  /** 只下发本次渲染用到的方块定义与材质矩形（避免前端拉 32MB）。 */
  async assets(ids: string[]): Promise<RenderAssets> {
    await this.ensureLoaded();
    const blocks: Record<string, BlockVisual> = {};
    const texKeys = new Set<string>();
    let missing = 0;
    let hasCableBus = false;
    for (const id of ids) {
      if (id === 'ae2:cable_bus') {
        hasCableBus = true;
        continue;
      }
      const v = this.blocks!.get(id);
      if (!v) {
        // 不下发占位定义：让前端能区分「内容包没有这个方块」，从而决定隐藏还是用品红显示
        missing++;
        continue;
      }
      blocks[id] = v;
      for (const key of Object.values(v.faces ?? {})) texKeys.add(key);
      for (const el of v.elements ?? []) {
        for (const f of Object.values(el.faces ?? {})) texKeys.add(f.texture);
      }
    }
    if (hasCableBus) {
      for (const k of AE2_CABLE_TEXTURE_KEYS) texKeys.add(k);
    }
    texKeys.add('__missing');
    const textures: Record<string, TextureRect> = {};
    for (const key of texKeys) {
      const rect = hasCableBus && key.startsWith('ae2:part/') ? this.atlas!.textures[key] : (this.atlas!.textures[key] ?? this.atlas!.textures['__missing']);
      if (rect) textures[key] = rect;
    }
    return {
      atlasSize: this.atlas!.size,
      atlasUrl: '/api/render/atlas.png',
      blocks,
      textures,
      missing,
    };
  }
}

