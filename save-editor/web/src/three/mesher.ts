/**
 * 区块几何构建（浏览器端）。
 *
 * 输入是服务端下发的「调色板 + 每 section 4096 个下标」，输出两组 BufferGeometry：
 *  - opaque：不透明 + alphaTest 镂空（树叶/草/告示牌）
 *  - transparent：水/玻璃/冰，`transparent: true` + DoubleSide
 *
 * 做法参考 web-modpacks 的 voxel 渲染器：面朝向固定、UV 从图集矩形取、
 * 面亮度（shade）烘到顶点色里，材质用 MeshBasicMaterial，不需要灯光。
 */
import * as THREE from "three";
import { hashBlockColor } from "../hash-color";
import {
  AE2_COLOR_RGB,
  AE2_CABLE_RADII,
  armBox,
  CABLE_DIRS,
  CABLE_DIR_DELTA,
  cableColorsCompatible,
  parseCableBusSnbt,
  partStyleForId,
  shouldCableConnectToBlock,
  sidePlateBox,
  type CableDir,
  type ParsedCableBus,
} from "./ae2-cables";
import {
  biomeColorsOf,
  blockTintKind,
  DEFAULT_BIOME_COLORS,
  faceReceivesBiomeTint,
  fixedBlockTint,
  type BiomeColors,
  type BiomeTintKind,
} from "../../../core/anvil/biomes.ts";

export type FaceDir = "top" | "bottom" | "north" | "south" | "east" | "west";

interface FaceDef {
  normal: [number, number, number];
  verts: [number, number, number][];
  uv: [number, number][];
  shade: number;
}

/** 单位立方体的六个面；顶点按「从外侧看逆时针」排列。 */
const FACES: Record<FaceDir, FaceDef> = {
  top: {
    normal: [0, 1, 0],
    verts: [
      [0, 1, 0],
      [0, 1, 1],
      [1, 1, 1],
      [1, 1, 0],
    ],
    uv: [
      [0, 0],
      [0, 1],
      [1, 1],
      [1, 0],
    ],
    shade: 1.0,
  },
  bottom: {
    normal: [0, -1, 0],
    verts: [
      [0, 0, 1],
      [0, 0, 0],
      [1, 0, 0],
      [1, 0, 1],
    ],
    uv: [
      [0, 1],
      [1, 1],
      [1, 0],
      [0, 0],
    ],
    shade: 0.45,
  },
  south: {
    normal: [0, 0, 1],
    verts: [
      [0, 0, 1],
      [1, 0, 1],
      [1, 1, 1],
      [0, 1, 1],
    ],
    uv: [
      [0, 1],
      [1, 1],
      [1, 0],
      [0, 0],
    ],
    shade: 0.8,
  },
  north: {
    normal: [0, 0, -1],
    verts: [
      [1, 0, 0],
      [0, 0, 0],
      [0, 1, 0],
      [1, 1, 0],
    ],
    uv: [
      [0, 1],
      [1, 1],
      [1, 0],
      [0, 0],
    ],
    shade: 0.8,
  },
  east: {
    normal: [1, 0, 0],
    verts: [
      [1, 0, 1],
      [1, 0, 0],
      [1, 1, 0],
      [1, 1, 1],
    ],
    uv: [
      [0, 1],
      [1, 1],
      [1, 0],
      [0, 0],
    ],
    shade: 0.65,
  },
  west: {
    normal: [-1, 0, 0],
    verts: [
      [0, 0, 0],
      [0, 0, 1],
      [0, 1, 1],
      [0, 1, 0],
    ],
    uv: [
      [0, 1],
      [1, 1],
      [1, 0],
      [0, 0],
    ],
    shade: 0.65,
  },
};

const FACE_LIST: FaceDir[] = [
  "top",
  "bottom",
  "north",
  "south",
  "east",
  "west",
];
const FACE_DELTA: Record<FaceDir, [number, number, number]> = {
  top: [0, 1, 0],
  bottom: [0, -1, 0],
  north: [0, 0, -1],
  south: [0, 0, 1],
  east: [1, 0, 0],
  west: [-1, 0, 0],
};

export interface TextureRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ElementFace {
  texture: string;
  uv?: [number, number, number, number];
  rotation?: number;
}

export interface ElementRotation {
  origin: [number, number, number];
  axis: "x" | "y" | "z";
  angle: number;
  rescale?: boolean;
}

export interface BlockElement {
  from: [number, number, number];
  to: [number, number, number];
  rotation?: ElementRotation;
  faces?: Record<string, ElementFace>;
}

export interface BlockVisual {
  faces?: Record<string, string>;
  cross?: boolean;
  transparent?: boolean;
  tint?: string;
  faceTint?: Record<string, string>;
  elements?: BlockElement[];
  /** Blockstate variant rotation table: "axis=x" -> [xDeg, yDeg] or [xDeg, yDeg, 1(uvlock)]. */
  bsRot?: Record<string, [number, number] | [number, number, 1]>;
}

export interface MeshAssets {
  atlasSize: number;
  atlasUrl: string;
  blocks: Record<string, BlockVisual>;
  textures: Record<string, TextureRect>;
  /** 内容包里没有定义的方块数 */
  missing?: number;
}

export interface RenderPayloadLike {
  cx: number;
  cz: number;
  radius: number;
  palettes: string[];
  /** 与 palettes 平行的方块状态属性 */
  states?: (Record<string, string> | null)[];
  /** 全局生物群系 id 表 */
  biomePalettes?: string[];
  chunks: {
    cx: number;
    cz: number;
    sections: {
      y: number;
      palette: number[];
      data: string;
      biomes?: { palette: number[]; data: string };
    }[];
    entities?: { x: number; y: number; z: number; id: string; snbt: string }[];
  }[];
  stats?: { chunks: number; sections: number; blocks: number };
}

export interface MeshResult {
  opaque: THREE.BufferGeometry;
  transparent: THREE.BufferGeometry;
  /** 内容包没有材质的方块：纯色（hash）几何，用无贴图材质渲染 */
  unknown: THREE.BufferGeometry;
  /** 这些方块 id 在内容包里没有定义（缺素材的模组方块） */
  missing: string[];
  /** 世界坐标下的包围盒（相机适配用） */
  bounds: THREE.Box3;
  /** 几何顶点的局部原点：group.position 要设成它，几何才能落到正确世界位置 */
  origin: [number, number, number];
  /** 方块查询表（鼠标拾取时用）：局部坐标 → 方块 id */
  lookup: {
    ids: Uint16Array;
    w: number;
    h: number;
    d: number;
    palettes: string[];
  };
  stats: {
    blocks: number;
    opaqueFaces: number;
    transparentFaces: number;
    ms: number;
    palette: number;
    chunks: number;
    unknown: number;
  };
}

class Builder {
  pos: number[] = [];
  uv: number[] = [];
  color: number[] = [];
  idx: number[] = [];
  count = 0;

  quad(
    verts: [number, number, number][],
    uvs: [number, number][],
    atlas: { u0: number; v0: number; u1: number; v1: number },
    shade: number,
    tint: [number, number, number],
  ) {
    for (let i = 0; i < 4; i++) {
      this.pos.push(verts[i][0], verts[i][1], verts[i][2]);
      const [fu, fv] = uvs[i];
      this.uv.push(
        atlas.u0 + fu * (atlas.u1 - atlas.u0),
        atlas.v0 + fv * (atlas.v1 - atlas.v0),
      );
      this.color.push(tint[0] * shade, tint[1] * shade, tint[2] * shade);
    }
    const b = this.count;
    this.idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
    this.count += 4;
  }

  get faces(): number {
    return this.count / 4;
  }

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.color, 3));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

function decodeIndices(base64: string): Uint16Array {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Uint16Array(bytes.buffer, 0, bytes.length >> 1);
}

function atlasRect(
  assets: MeshAssets,
  key: string | undefined,
): { u0: number; v0: number; u1: number; v1: number } {
  const e = (key && assets.textures[key]) || assets.textures["__missing"];
  if (!e) return { u0: 0, v0: 0, u1: 1, v1: 1 };
  const S = assets.atlasSize;
  // build-atlas.ts already adds 1px edge-replicated padding around every tile.
  // Using a tiny epsilon (instead of 1.0px) preserves the full 16x16 border pixels
  // (critical for machine frames) while avoiding float rounding bleed at edges.
  const pad = 0.05;
  return {
    u0: (e.x + pad) / S,
    v0: (e.y + pad) / S,
    u1: (e.x + e.w - pad) / S,
    v1: (e.y + e.h - pad) / S,
  };
}

function faceTexture(visual: BlockVisual, face: FaceDir): string | undefined {
  const f = visual.faces;
  if (!f) return undefined;
  if (face === "top") return f.top;
  if (face === "bottom") return f.bottom;
  return f[face] ?? f.side;
}

function parseTint(tint: string | undefined): [number, number, number] {
  if (!tint) return [1, 1, 1];
  const hex = tint.replace("#", "");
  if (hex.length !== 6) return [1, 1, 1];
  const n = Number.parseInt(hex, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** 游戏里不可见的占位方块，直接按空气跳过 */
const HIDDEN_IDS = new Set([
  "minecraft:structure_void",
  "minecraft:barrier",
  "minecraft:light",
  "minecraft:moving_piston",
]);

const FALLBACK_VISUAL: BlockVisual = {
  faces: {
    top: "__missing",
    bottom: "__missing",
    side: "__missing",
    north: "__missing",
    south: "__missing",
    east: "__missing",
    west: "__missing",
  },
};

const FULL = 1e-4;
function isFullElement(el: BlockElement): boolean {
  return (
    el.from[0] <= FULL &&
    el.from[1] <= FULL &&
    el.from[2] <= FULL &&
    el.to[0] >= 16 - FULL &&
    el.to[1] >= 16 - FULL &&
    el.to[2] >= 16 - FULL
  );
}

/**
 * 判断一个方块能否挡住邻居的面（即「完整不透明立方体」）。
 * 只用于面剔除，判错最多是多画/少画一面，不会影响存档。
 */
function isOpaqueCube(visual: BlockVisual | undefined): boolean {
  if (!visual) return false;
  if (visual.cross || visual.transparent) return false;
  if (!visual.elements || visual.elements.length === 0) return true;
  return visual.elements.length === 1 && isFullElement(visual.elements[0]);
}

export interface MeshOptions {
  /** 隐藏内容包里没有定义的方块（模组占位方块，默认显示成品红缺材质） */
  hideUnknown?: boolean;
}

export function buildChunkMesh(
  payload: RenderPayloadLike,
  assets: MeshAssets,
  opts: MeshOptions = {},
): MeshResult {
  const started = performance.now();
  const palettes = payload.palettes;
  const states = payload.states ?? [];

  // 1. 世界包围盒（以区块为单位）
  let minCx = Infinity;
  let maxCx = -Infinity;
  let minCz = Infinity;
  let maxCz = -Infinity;
  let minSecY = Infinity;
  let maxSecY = -Infinity;
  for (const c of payload.chunks) {
    minCx = Math.min(minCx, c.cx);
    maxCx = Math.max(maxCx, c.cx);
    minCz = Math.min(minCz, c.cz);
    maxCz = Math.max(maxCz, c.cz);
    for (const s of c.sections) {
      minSecY = Math.min(minSecY, s.y);
      maxSecY = Math.max(maxSecY, s.y);
    }
  }
  if (!Number.isFinite(minCx)) {
    const empty = new THREE.BufferGeometry();
    return {
      opaque: empty,
      transparent: new THREE.BufferGeometry(),
      unknown: new THREE.BufferGeometry(),
      missing: [],
      bounds: new THREE.Box3(),
      origin: [0, 0, 0],
      lookup: { ids: new Uint16Array(0), w: 0, h: 0, d: 0, palettes },
      stats: {
        blocks: 0,
        opaqueFaces: 0,
        transparentFaces: 0,
        ms: 0,
        palette: palettes.length,
        chunks: 0,
        unknown: 0,
      },
    };
  }

  const W = (maxCx - minCx + 1) * 16;
  const D = (maxCz - minCz + 1) * 16;
  const H = (maxSecY - minSecY + 1) * 16;
  const volume = W * D * H;
  // 0 = 空气；否则是「调色板下标 + 1」
  const ids = new Uint16Array(volume);
  // 4×4×4 生物群系网格（用于草方块 / 草 / 树叶 / 水体按温度与湿度着色）
  const BW = W >> 2;
  const BD = D >> 2;
  const BH = H >> 2;
  const biomeIds = new Uint16Array(BW * BD * BH);
  const biomeColorTable: BiomeColors[] =
    payload.biomePalettes && payload.biomePalettes.length
      ? payload.biomePalettes.map((b) => biomeColorsOf(b))
      : [DEFAULT_BIOME_COLORS];
  const decodeBytes = (b64: string): Uint8Array => {
    const raw = atob(b64);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  };
  let blocks = 0;
  for (const c of payload.chunks) {
    const ox = (c.cx - minCx) * 16;
    const oz = (c.cz - minCz) * 16;
    const box = (c.cx - minCx) * 4;
    const boz = (c.cz - minCz) * 4;
    for (const s of c.sections) {
      const oy = (s.y - minSecY) * 16;
      const boy = (s.y - minSecY) * 4;
      if (s.biomes) {
        const bData = decodeBytes(s.biomes.data);
        for (let bi = 0; bi < 64 && bi < bData.length; bi++) {
          const qx = (bi & 3) + box;
          const qz = ((bi >> 2) & 3) + boz;
          const qy = (bi >> 4) + boy;
          const globalBi = s.biomes.palette[bData[bi]] ?? 0;
          biomeIds[qx + BW * (qz + BD * qy)] = globalBi;
        }
      }
      const indices = decodeIndices(s.data);
      for (let i = 0; i < 4096; i++) {
        const pal = s.palette[indices[i]];
        const id = palettes[pal];
        if (
          !id ||
          HIDDEN_IDS.has(id) ||
          id === "minecraft:air" ||
          id === "minecraft:cave_air" ||
          id === "minecraft:void_air"
        )
          continue;
        const x = (i & 15) + ox;
        const z = ((i >> 4) & 15) + oz;
        const y = (i >> 8) + oy;
        ids[x + W * (z + D * y)] = pal + 1;
        blocks++;
      }
    }
  }

  // 2. 方块属性缓存（每个调色板下标只算一次）
  const visuals: (BlockVisual | undefined)[] = new Array(palettes.length);
  const opaqueCube: boolean[] = new Array(palettes.length);
  const tints: [number, number, number][] = new Array(palettes.length);
  const tintKinds: BiomeTintKind[] = new Array(palettes.length);
  const fixedTints: ([number, number, number] | null)[] = new Array(palettes.length);
  const faceTintMaps: (Partial<Record<FaceDir, [number, number, number]>> | null)[] = new Array(palettes.length);
  let unknownCount = 0;
  /** 缺素材的方块 id（每个 palette 只记一次） */
  const missing = new Set<string>();
  const hashTints: [number, number, number][] = new Array(palettes.length);
  const isCableBusPalette: boolean[] = new Array(palettes.length);
  for (let i = 0; i < palettes.length; i++) {
    const id = palettes[i];
    const isCable = id === "ae2:cable_bus";
    isCableBusPalette[i] = isCable;
    const v = assets.blocks[id];
    if (!v && !isCable) {
      unknownCount++;
      missing.add(id);
    }
    hashTints[i] = ((c) => [c[0] / 255, c[1] / 255, c[2] / 255])(
      hashBlockColor(id),
    );
    visuals[i] = v;
    // 缺素材的方块按「实心」参与面剔除：否则 kubejs 那类整片填充方块会把
    // 几百万个内面全画出来，直接卡死浏览器；ae2:cable_bus 不是实心方块，不能剔除邻居面
    opaqueCube[i] = isCable ? false : v ? isOpaqueCube(v) : true;
    const kind = blockTintKind(id);
    tintKinds[i] = kind;
    const fixed = fixedBlockTint(id);
    fixedTints[i] = fixed ? [fixed[0], fixed[1], fixed[2]] : null;
    // 支持 packs 的 faceTint（例如 grass_block / short_grass / fern 只有 faceTint 没有 tint）
    if (v?.faceTint) {
      const map: Partial<Record<FaceDir, [number, number, number]>> = {};
      for (const f of FACE_LIST) {
        const hex = v.faceTint[f] ?? (f !== "top" && f !== "bottom" ? v.faceTint.side : undefined);
        if (hex) map[f] = parseTint(hex);
      }
      faceTintMaps[i] = map;
    } else {
      faceTintMaps[i] = null;
    }
    tints[i] = v?.tint
      ? parseTint(v.tint)
      : v?.faceTint?.top && v.cross
        ? parseTint(v.faceTint.top)
        : [1, 1, 1];
  }

  const WHITE: [number, number, number] = [1, 1, 1];
  const biomeAt = (x: number, y: number, z: number): BiomeColors => {
    const bi = biomeIds[(x >> 2) + BW * ((z >> 2) + BD * (y >> 2))];
    return biomeColorTable[bi] ?? DEFAULT_BIOME_COLORS;
  };
  const tintForFace = (
    pi: number,
    x: number,
    y: number,
    z: number,
    face: FaceDir,
    texture?: string,
  ): [number, number, number] => {
    const kind = tintKinds[pi];
    if (kind === "grass" || kind === "foliage" || kind === "water") {
      if (!faceReceivesBiomeTint(palettes[pi], face, texture)) return WHITE;
      const c = biomeAt(x, y, z)[kind];
      return [c[0], c[1], c[2]];
    }
    if (kind === "fixed" && fixedTints[pi]) return fixedTints[pi]!;
    const ft = faceTintMaps[pi]?.[face];
    return ft ?? tints[pi];
  };

  const opaque = new Builder();
  const transparent = new Builder();
  const unknownGeo = new Builder();

  const at = (x: number, y: number, z: number): number => {
    if (x < 0 || y < 0 || z < 0 || x >= W || y >= H || z >= D) return 0;
    return ids[x + W * (z + D * y)];
  };
  const isOpaqueAt = (x: number, y: number, z: number): boolean => {
    const p = at(x, y, z);
    return p > 0 && opaqueCube[p - 1];
  };

  /**
   * 缺材质方块（内容包里没有的模组方块）：纯 hash 色、没贴图。
   *
   * 它们往往是「整片填充方块」——逐方块按面发射会变成几十万个小四边形
   * （实测占全部三角形的 3/4），但颜色是纯色，所以可以把同一层里
   * 相邻同色的面贪心合并成一个大四边形：视觉完全一致，几何量差两个数量级。
   */
  const emitFlatQuad = (
    b: Builder,
    face: FaceDir,
    x0: number,
    x1: number,
    y0: number,
    y1: number,
    z0: number,
    z1: number,
    tint: [number, number, number],
  ) => {
    const def = FACES[face];
    const verts = def.verts.map(([vx, vy, vz]) => [vx ? x1 : x0, vy ? y1 : y0, vz ? z1 : z0] as [number, number, number]);
    // matUnknown 不采样贴图，uv 随便给
    b.quad(verts, [[0, 0], [0, 1], [1, 1], [1, 0]], { u0: 0, v0: 0, u1: 0, v1: 0 }, def.shade, tint);
  };

  /** 贪心合并：把一层里相邻同色、同朝向的缺材质面并成矩形。 */
  const emitUnknownGreedy = () => {
    const dims = [W, H, D];
    const axesOf: Record<FaceDir, [number, number, number]> = {
      top: [1, 0, 2],
      bottom: [1, 0, 2],
      east: [0, 2, 1],
      west: [0, 2, 1],
      south: [2, 0, 1],
      north: [2, 0, 1],
    };
    const mask = new Int32Array(Math.max(W, H, D) * Math.max(W, H, D));
    const coord = [0, 0, 0];
    const nb = [0, 0, 0];
    for (const face of FACE_LIST) {
      const [nAxis, aAxis, bAxis] = axesOf[face];
      const dir = FACE_DELTA[face][nAxis]; // +1 / -1
      const N = dims[nAxis];
      const A = dims[aAxis];
      const B = dims[bAxis];
      for (let slice = 0; slice < N; slice++) {
        mask.fill(0, 0, A * B);
        let any = false;
        for (let bi = 0; bi < B; bi++) {
          for (let ai = 0; ai < A; ai++) {
            coord[nAxis] = slice;
            coord[aAxis] = ai;
            coord[bAxis] = bi;
            const p = ids[coord[0] + W * (coord[2] + D * coord[1])];
            if (!p || visuals[p - 1] || isCableBusPalette[p - 1]) continue; // 空气 / 有材质 / ae2:cable_bus
            nb[0] = coord[0];
            nb[1] = coord[1];
            nb[2] = coord[2];
            nb[nAxis] = slice + dir;
            // 越界 = 空气：外表面必须画出来（这正是用户要看的「外壳」）
            if (nb[nAxis] >= 0 && nb[nAxis] < N && isOpaqueAt(nb[0], nb[1], nb[2])) continue;
            mask[ai + A * bi] = p;
            any = true;
          }
        }
        if (!any) continue;
        // 2D 贪心：先向右拉宽，再向下拉同宽同色的行
        for (let bi = 0; bi < B; bi++) {
          for (let ai = 0; ai < A; ai++) {
            const v = mask[ai + A * bi];
            if (!v) continue;
            let w = 1;
            while (ai + w < A && mask[ai + w + A * bi] === v) w++;
            let h = 1;
            grow: while (bi + h < B) {
              for (let k = 0; k < w; k++) {
                if (mask[ai + k + A * (bi + h)] !== v) break grow;
              }
              h++;
            }
            for (let dz = 0; dz < h; dz++) {
              for (let dx = 0; dx < w; dx++) mask[ai + dx + A * (bi + dz)] = 0;
            }
            const lo = [0, 0, 0];
            const hi = [0, 0, 0];
            lo[aAxis] = ai;
            hi[aAxis] = ai + w;
            lo[bAxis] = bi;
            hi[bAxis] = bi + h;
            const plane = dir > 0 ? slice + 1 : slice;
            lo[nAxis] = plane;
            hi[nAxis] = plane;
            emitFlatQuad(unknownGeo, face, lo[0], hi[0], lo[1], hi[1], lo[2], hi[2], hashTints[v - 1]);
          }
        }
      }
    }
  };

  // Minecraft blockstate rotation tables (x applied first, then y).
  // Verified against Create cogwheel/shaft/gearbox & vanilla logs/furnaces.
  const ROT_FACE_X: Record<number, Record<FaceDir, FaceDir>> = {
    90: { top: "north", north: "bottom", bottom: "south", south: "top", east: "east", west: "west" },
    180: { top: "bottom", bottom: "top", north: "south", south: "north", east: "west", west: "east" },
    270: { top: "south", south: "bottom", bottom: "north", north: "top", east: "east", west: "west" },
  };
  const ROT_FACE_Y: Record<number, Record<FaceDir, FaceDir>> = {
    90: { north: "east", east: "south", south: "west", west: "north", top: "top", bottom: "bottom" },
    180: { north: "south", south: "north", east: "west", west: "east", top: "top", bottom: "bottom" },
    270: { north: "west", west: "south", south: "east", east: "north", top: "top", bottom: "bottom" },
  };

  const rotateFaceDir = (face: FaceDir, xDeg: number, yDeg: number): FaceDir => {
    const f1 = ROT_FACE_X[xDeg]?.[face] ?? face;
    return ROT_FACE_Y[yDeg]?.[f1] ?? f1;
  };

  /** Match the most specific variant key in visual.bsRot against blockstate props. */
  const resolveBlockstateRotation = (
    visual: BlockVisual | undefined,
    props: Record<string, string> | null | undefined,
  ): [number, number] => {
    if (!props) return [0, 0];
    const table = visual?.bsRot;
    if (table) {
      let bestScore = -1;
      let best: [number, number] = [0, 0];
      for (const [key, rot] of Object.entries(table)) {
        if (!key) {
          if (bestScore < 0) {
            bestScore = 0;
            best = [rot[0], rot[1]];
          }
          continue;
        }
        const pairs = key.split(",");
        let ok = true;
        for (const pair of pairs) {
          const eq = pair.indexOf("=");
          if (eq <= 0) continue;
          const k = pair.slice(0, eq).trim();
          const v = pair.slice(eq + 1).trim();
          if (props[k] !== v) {
            ok = false;
            break;
          }
        }
        if (ok && pairs.length > bestScore) {
          bestScore = pairs.length;
          best = [rot[0], rot[1]];
        }
      }
      if (bestScore >= 0) return best;
    }
    // Fallback only when bsRot is absent: axis / facing without unsafe half=top shifts.
    if (props.axis === "x") return [90, 90];
    if (props.axis === "z") return [90, 180];
    if (props.facing === "south") return [0, 180];
    if (props.facing === "east") return [0, 90];
    if (props.facing === "west") return [0, 270];
    if (props.facing === "up") return [270, 0];
    if (props.facing === "down") return [90, 0];
    return [0, 0];
  };

  /**
   * Apply Minecraft element.rotation (origin/axis/angle/rescale) in local
   * 0..1 block space, matching FaceBakery.rotateVertex.
   */
  const rotateElementPoint = (
    p: [number, number, number],
    rot: ElementRotation | undefined,
  ): [number, number, number] => {
    if (!rot || !rot.angle) return p;
    const ox = rot.origin[0] / 16;
    const oy = rot.origin[1] / 16;
    const oz = rot.origin[2] / 16;
    let dx = p[0] - ox;
    let dy = p[1] - oy;
    let dz = p[2] - oz;
    const rad = (rot.angle * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const scale = rot.rescale ? 1 / Math.max(Math.abs(cos), 1e-4) : 1;
    if (rot.axis === "x") {
      const ny = dy * cos - dz * sin;
      const nz = dy * sin + dz * cos;
      dy = ny * scale;
      dz = nz * scale;
    } else if (rot.axis === "y") {
      const nx = dx * cos + dz * sin;
      const nz = -dx * sin + dz * cos;
      dx = nx * scale;
      dz = nz * scale;
    } else if (rot.axis === "z") {
      const nx = dx * cos - dy * sin;
      const ny = dx * sin + dy * cos;
      dx = nx * scale;
      dy = ny * scale;
    }
    return [ox + dx, oy + dy, oz + dz];
  };

  /** Apply Minecraft blockstate x/y rotation (x first, then y) around [0.5, 0.5, 0.5]. */
  const rotateBlockLocal = (
    p: [number, number, number],
    xDeg: number,
    yDeg: number,
  ): [number, number, number] => {
    let [lx, ly, lz] = p;
    if (xDeg === 90) {
      const ny = lz;
      const nz = 1 - ly;
      ly = ny;
      lz = nz;
    } else if (xDeg === 180) {
      ly = 1 - ly;
      lz = 1 - lz;
    } else if (xDeg === 270) {
      const ny = 1 - lz;
      const nz = ly;
      ly = ny;
      lz = nz;
    }
    if (yDeg === 90) {
      const nx = 1 - lz;
      const nz = lx;
      lx = nx;
      lz = nz;
    } else if (yDeg === 180) {
      lx = 1 - lx;
      lz = 1 - lz;
    } else if (yDeg === 270) {
      const nx = lz;
      const nz = 1 - lx;
      lx = nx;
      lz = nz;
    }
    return [lx, ly, lz];
  };

  const emitFace = (
    b: Builder,
    face: FaceDir,
    x: number,
    y: number,
    z: number,
    box: [number, number, number, number, number, number],
    texture: string | undefined,
    tint: [number, number, number],
    blockRot: [number, number],
    modelFace?: ElementFace,
    elRot?: ElementRotation,
  ) => {
    const def = FACES[face];
    const [xDeg, yDeg] = blockRot;
    const rotatedDir = xDeg || yDeg ? rotateFaceDir(face, xDeg, yDeg) : face;
    const shade = FACES[rotatedDir].shade;
    const [fx0, fy0, fz0, fx1, fy1, fz1] = box;
    const verts = def.verts.map(([vx, vy, vz]) => {
      let pt: [number, number, number] = [
        fx0 + vx * (fx1 - fx0),
        fy0 + vy * (fy1 - fy0),
        fz0 + vz * (fz1 - fz0),
      ];
      if (elRot) pt = rotateElementPoint(pt, elRot);
      if (xDeg || yDeg) pt = rotateBlockLocal(pt, xDeg, yDeg);
      return [x + pt[0], y + pt[1], z + pt[2]] as [number, number, number];
    });
    const rect = atlasRect(assets, texture);
    let uvs = def.uv;
    if (modelFace) {
      // Minecraft 的 UV 和 flipY=false 的图集都以上左角为原点。
      const defaults: [number, number, number, number] =
        face === "top"
          ? [fx0, fz0, fx1, fz1]
          : face === "bottom"
            ? [fx0, 1 - fz1, fx1, 1 - fz0]
            : face === "south"
              ? [fx0, 1 - fy1, fx1, 1 - fy0]
              : face === "north"
                ? [1 - fx1, 1 - fy1, 1 - fx0, 1 - fy0]
                : face === "east"
                  ? [1 - fz1, 1 - fy1, 1 - fz0, 1 - fy0]
                  : [fz0, 1 - fy1, fz1, 1 - fy0];
      const [u0, v0, u1, v1] = modelFace.uv
        ? modelFace.uv.map((v) => v / 16)
        : defaults;
      const rotation = modelFace.rotation ?? 0;
      const turns =
        rotation === 90 || rotation === 180 || rotation === 270
          ? rotation / 90
          : 0;
      const corners = face === "bottom" ? FACES.top.uv : def.uv;
      uvs = corners.map((_, i) => {
        const [u, v] = corners[(i + turns) % 4];
        return [u ? u1 : u0, v ? v1 : v0];
      });
    }
    b.quad(verts, uvs, rect, shade, tint);
  };

  /** Emit a box [x0,y0,z0,x1,y1,z1] in 0..16 units using either an atlas texture or solid color. */
  const emitStyledBox = (
    x: number,
    y: number,
    z: number,
    box16: [number, number, number, number, number, number],
    texKey: string | undefined,
    fallbackColor: [number, number, number],
    faceTexOverrides?: Partial<Record<FaceDir, string>>,
  ) => {
    const [bx0, by0, bz0, bx1, by1, bz1] = box16;
    const x0 = x + bx0 / 16;
    const y0 = y + by0 / 16;
    const z0 = z + bz0 / 16;
    const x1 = x + bx1 / 16;
    const y1 = y + by1 / 16;
    const z1 = z + bz1 / 16;
    for (const face of FACE_LIST) {
      const fTex = faceTexOverrides?.[face] ?? texKey;
      const hasTex = !!(fTex && assets.textures[fTex]);
      if (hasTex) {
        emitFace(
          opaque,
          face,
          x,
          y,
          z,
          [bx0 / 16, by0 / 16, bz0 / 16, bx1 / 16, by1 / 16, bz1 / 16],
          fTex,
          [1, 1, 1],
          [0, 0],
          { texture: fTex! },
        );
      } else {
        emitFlatQuad(unknownGeo, face, x0, x1, y0, y1, z0, z1, fallbackColor);
      }
    }
  };

  const emitCross = (
    b: Builder,
    x: number,
    y: number,
    z: number,
    texture: string | undefined,
    tint: [number, number, number],
  ) => {
    const rect = atlasRect(assets, texture);
    const a = 0.15;
    const planes: [number, number, number, number][] = [
      [x + a, z + a, x + 1 - a, z + 1 - a],
      [x + 1 - a, z + a, x + a, z + 1 - a],
    ];
    // 草/花这类十字模型：两面都画（DoubleSide 材质），亮度取顶面
    for (const [x0, z0, x1, z1] of planes) {
      const verts: [number, number, number][] = [
        [x0, y, z0],
        [x1, y, z1],
        [x1, y + 1, z1],
        [x0, y + 1, z0],
      ];
      const uvs: [number, number][] = [
        [0, 1],
        [1, 1],
        [1, 0],
        [0, 0],
      ];
      b.quad(verts, uvs, rect, 0.92, tint);
    }
  };

  // 2.5 埋在地下的整段 section 直接跳过
  //
  // 用户的存档常常是一整片实心填充：外壳之外那一大坨方块本身不产生任何面
  // （6 个邻居都被挡住），但每个方块仍要跑 6 次邻居查询 —— 这是主要耗时。
  // 这里先标记「整段都是实心不透明方块」的 section，再跳掉被 6 个实心 section
  // 完全包住的那些：视觉上完全等价，只省计算。
  const SEC_W = Math.ceil(W / 16);
  const SEC_D = Math.ceil(D / 16);
  const SEC_H = Math.ceil(H / 16);
  const sectionSolid = new Uint8Array(SEC_W * SEC_D * SEC_H);
  for (let sy = 0; sy < SEC_H; sy++) {
    for (let sz = 0; sz < SEC_D; sz++) {
      for (let sx = 0; sx < SEC_W; sx++) {
        let solid = 1;
        const y1 = Math.min(H, sy * 16 + 16);
        const z1 = Math.min(D, sz * 16 + 16);
        const x1 = Math.min(W, sx * 16 + 16);
        for (let y = sy * 16; y < y1 && solid; y++) {
          for (let z = sz * 16; z < z1 && solid; z++) {
            const base = W * (z + D * y);
            for (let x = sx * 16; x < x1; x++) {
              const p = ids[base + x];
              if (!p || !opaqueCube[p - 1]) {
                solid = 0;
                break;
              }
            }
          }
        }
        sectionSolid[sx + SEC_W * (sz + SEC_D * sy)] = solid;
      }
    }
  }
  const solidSection = (sx: number, sy: number, sz: number): boolean => {
    if (sx < 0 || sy < 0 || sz < 0 || sx >= SEC_W || sy >= SEC_H || sz >= SEC_D)
      return false;
    return sectionSolid[sx + SEC_W * (sz + SEC_D * sy)] === 1;
  };
  /** 整段被 6 个实心段包住 = 埋在地下，一个面都不会露出来 */
  const buriedSection = (sx: number, sy: number, sz: number): boolean =>
    solidSection(sx, sy, sz) &&
    solidSection(sx - 1, sy, sz) &&
    solidSection(sx + 1, sy, sz) &&
    solidSection(sx, sy - 1, sz) &&
    solidSection(sx, sy + 1, sz) &&
    solidSection(sx, sy, sz - 1) &&
    solidSection(sx, sy, sz + 1);

  // 2.6 Parse AE2 cable_bus block entities once (keyed by local "x,y,z")
  const originX = minCx * 16;
  const originY = minSecY * 16;
  const originZ = minCz * 16;
  const cableBusMap = new Map<string, ParsedCableBus>();
  for (const c of payload.chunks) {
    for (const e of c.entities ?? []) {
      if (e.id !== "ae2:cable_bus") continue;
      const parsed = parseCableBusSnbt(e.snbt);
      if (!parsed) continue;
      const lx = e.x - originX;
      const ly = e.y - originY;
      const lz = e.z - originZ;
      if (lx >= 0 && lx < W && ly >= 0 && ly < H && lz >= 0 && lz < D) {
        cableBusMap.set(`${lx},${ly},${lz}`, parsed);
      }
    }
  }

  // 3. 遍历所有方块（按 section 分组，埋住的整段跳过）
  for (let sy = 0; sy < SEC_H; sy++) {
    for (let sz = 0; sz < SEC_D; sz++) {
      for (let sx = 0; sx < SEC_W; sx++) {
        if (buriedSection(sx, sy, sz)) continue;
        const yEnd = Math.min(H, sy * 16 + 16);
        const zEnd = Math.min(D, sz * 16 + 16);
        const xEnd = Math.min(W, sx * 16 + 16);
        for (let y = sy * 16; y < yEnd; y++) {
          for (let z = sz * 16; z < zEnd; z++) {
            for (let x = sx * 16; x < xEnd; x++) {
              const p = ids[x + W * (z + D * y)];
              if (p === 0) continue;
              const pi = p - 1;
              if (isCableBusPalette[pi]) {
                const bus = cableBusMap.get(`${x},${y},${z}`) ?? {
                  variant: "glass" as const,
                  color: "transparent" as const,
                  parts: {},
                };
                const { core, arm } = AE2_CABLE_RADII[bus.variant];
                const texKey = `ae2:part/cable/${bus.variant}/${bus.color}`;
                const fallbackRgb = AE2_COLOR_RGB[bus.color];
                // Center core box (only draw if cableId is present or no full block hides it)
                emitStyledBox(
                  x,
                  y,
                  z,
                  [8 - core, 8 - core, 8 - core, 8 + core, 8 + core, 8 + core],
                  texKey,
                  fallbackRgb,
                );
                // Six-direction arms & mounted parts
                for (const dir of CABLE_DIRS) {
                  const partId = bus.parts[dir];
                  const [dx, dy, dz] = CABLE_DIR_DELTA[dir];
                  const nx = x + dx;
                  const ny = y + dy;
                  const nz = z + dz;
                  const nbP = at(nx, ny, nz);
                  const nbId = nbP > 0 ? palettes[nbP - 1] : undefined;
                  let connect = !!partId;
                  if (!connect && nbP > 0) {
                    if (isCableBusPalette[nbP - 1]) {
                      const nbBus = cableBusMap.get(`${nx},${ny},${nz}`);
                      connect = !nbBus || cableColorsCompatible(bus.color, nbBus.color);
                    } else if (shouldCableConnectToBlock(nbId)) {
                      connect = true;
                    }
                  }
                  if (connect) {
                    emitStyledBox(x, y, z, armBox(dir, core, arm), texKey, fallbackRgb);
                  }
                  if (partId) {
                    const style = partStyleForId(partId);
                    const plate = sidePlateBox(dir, style.depth, style.halfWidth);
                    const overrides: Partial<Record<FaceDir, string>> = {};
                    const frontFace: FaceDir = dir === "up" ? "top" : dir === "down" ? "bottom" : dir;
                    if (style.frontTex) overrides[frontFace] = style.frontTex;
                    emitStyledBox(x, y, z, plate, style.sideTex, style.color, overrides);
                  }
                }
                continue;
              }
              const visual = visuals[pi];
              if (!visual) {
                // 缺材质的方块统一走 emitUnknownGreedy（合并成大四边形），这里不逐个发射
                continue;
              }
              const visual2 = visual;
              const props = states[pi] ?? null;
              const blockRot = resolveBlockstateRotation(visual2, props);
              const [rxDeg, ryDeg] = blockRot;
              const tint = tints[pi];
              const translucent = !!visual2.transparent;

              if (visual2.cross) {
                // 十字面片（花草、作物）原本不吃邻居剔除：埋在实心方块里也照画 4 个面。
                // 六面都被不透明方块挡住时它一点都看不见，直接跳过。
                if (
                  isOpaqueAt(x + 1, y, z) && isOpaqueAt(x - 1, y, z) &&
                  isOpaqueAt(x, y + 1, z) && isOpaqueAt(x, y - 1, z) &&
                  isOpaqueAt(x, y, z + 1) && isOpaqueAt(x, y, z - 1)
                ) {
                  continue;
                }
                const crossTex =
                  visual2.faces?.side ??
                  visual2.faces?.top ??
                  visual2.faces?.north;
                emitCross(
                  translucent ? transparent : opaque,
                  x,
                  y,
                  z,
                  crossTex,
                  tintForFace(pi, x, y, z, "top", crossTex),
                );
                continue;
              }

              const elements =
                visual2.elements && visual2.elements.length
                  ? visual2.elements
                  : null;
              if (!elements) {
                // 整方块：按旋转后的朝向做邻居剔除与取色
                for (const face of FACE_LIST) {
                  const worldFace = rxDeg || ryDeg ? rotateFaceDir(face, rxDeg, ryDeg) : face;
                  const [dx, dy, dz] = FACE_DELTA[worldFace];
                  if (isOpaqueAt(x + dx, y + dy, z + dz)) continue;
                  if (translucent) {
                    const np = at(x + dx, y + dy, z + dz);
                    if (np === p) continue; // 同种液体/玻璃之间不画内面
                  }
                  const tex = faceTexture(visual2, face);
                  emitFace(
                    translucent ? transparent : opaque,
                    face,
                    x,
                    y,
                    z,
                    [0, 0, 0, 1, 1, 1],
                    tex,
                    tintForFace(pi, x, y, z, face, tex),
                    blockRot,
                  );
                }
                continue;
              }

              // 复杂机器可能有十几个部件，也可能用零厚度的平面画细节。
              for (const el of elements) {
                const [fx0, fy0, fz0] = el.from;
                const [fx1, fy1, fz1] = el.to;
                if (fx1 < fx0 || fy1 < fy0 || fz1 < fz0) continue;
                const full = isFullElement(el) && !el.rotation;
                for (const face of FACE_LIST) {
                  const elementFace =
                    el.faces?.[
                      face === "top" ? "up" : face === "bottom" ? "down" : face
                    ];
                  if (!elementFace) continue;
                  const [dx, dy, dz] = FACE_DELTA[face];
                  if (
                    (!dx && fx0 === fx1) ||
                    (!dy && fy0 === fy1) ||
                    (!dz && fz0 === fz1)
                  )
                    continue;
                  if (full) {
                    const worldFace = rxDeg || ryDeg ? rotateFaceDir(face, rxDeg, ryDeg) : face;
                    const [wdx, wdy, wdz] = FACE_DELTA[worldFace];
                    if (isOpaqueAt(x + wdx, y + wdy, z + wdz)) continue;
                  }
                  const tex = elementFace.texture ?? faceTexture(visual2, face);
                  // 草方块侧边覆层（grass_block_side_overlay）略微外扩 0.001 防止与泥土侧面 Z-fighting
                  const pad = tex && tex.includes("side_overlay") ? 0.001 : 0;
                  const box: [number, number, number, number, number, number] = [
                    fx0 / 16 - pad,
                    fy0 / 16,
                    fz0 / 16 - pad,
                    fx1 / 16 + pad,
                    fy1 / 16,
                    fz1 / 16 + pad,
                  ];
                  emitFace(
                    translucent ? transparent : opaque,
                    face,
                    x,
                    y,
                    z,
                    box,
                    tex,
                    tintForFace(pi, x, y, z, face, tex),
                    blockRot,
                    elementFace,
                    el.rotation,
                  );
                }
              }
            }
          }
        }
      }
    }
  }

  // 缺材质方块：整片贪心合并（hideUnknown 时整层不画）
  if (opts.hideUnknown === false) emitUnknownGreedy();

  // 用真实顶点算包围盒（比 section 范围紧，不然相机为了空气段退得太远）
  const bounds = new THREE.Box3();
  for (const arr of [opaque.pos, transparent.pos, unknownGeo.pos]) {
    for (let i = 0; i < arr.length; i += 3) {
      bounds.expandByPoint(
        new THREE.Vector3(
          arr[i] + originX,
          arr[i + 1] + originY,
          arr[i + 2] + originZ,
        ),
      );
    }
  }
  if (bounds.isEmpty())
    bounds.setFromCenterAndSize(
      new THREE.Vector3(originX + W / 2, originY + H / 2, originZ + D / 2),
      new THREE.Vector3(W, H, D),
    );
  return {
    opaque: opaque.geometry(),
    transparent: transparent.geometry(),
    unknown: unknownGeo.geometry(),
    missing: [...missing],
    bounds,
    origin: [minCx * 16, minSecY * 16, minCz * 16],
    lookup: { ids, w: W, h: H, d: D, palettes },
    stats: {
      blocks,
      opaqueFaces: opaque.faces,
      transparentFaces: transparent.faces,
      ms: Math.round(performance.now() - started),
      palette: palettes.length,
      chunks: payload.chunks.length,
      unknown: unknownCount,
    },
  };
}
