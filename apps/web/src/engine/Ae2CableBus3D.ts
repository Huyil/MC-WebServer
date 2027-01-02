import * as THREE from 'three';
import { clientAssets, type BlockAtlasIndex, type ModelFaceDir } from '../lib/assets';

export interface CableBusPartData {
  itemId: string;
  kind: 'panel' | 'plate' | 'bus' | 'p2p' | 'fiber';
  online?: boolean;
  powered?: boolean;
  hasChannel?: boolean;
  spin?: number;
}

export interface CableBusExtraData {
  cableItem?: string;
  cableType?: string;
  colorKey?: string;
  colorHex?: string;
  colorDarkHex?: string;
  colorBrightHex?: string;
  colorName?: string;
  connections?: string[];
  /** Official render-state connection type per side (GLASS / COVERED / SMART / DENSE_*). */
  connectionTypes?: Record<string, string>;
  /** Sides whose adjacent grid host is another cable bus (used to pick arm/collar shapes). */
  cableBusAdjacent?: string[];
  /** Sides with attached parts: distance (1..8 px) from the block face where the part starts. */
  attachmentConnections?: Record<string, number>;
  /** Core shape chosen by AE2: GLASS (4px), COVERED (6px) or DENSE (10px). */
  coreType?: string;
  channels?: Record<string, number>;
  usedChannels?: number;
  powered?: boolean;
  parts?: Record<string, CableBusPartData>;
}

type FaceDirName = 'north' | 'south' | 'east' | 'west' | 'up' | 'down';

const FACE_VERTEX_SLOTS: Record<ModelFaceDir, [0 | 1, 0 | 1, 0 | 1][]> = {
  down: [[0, 0, 1], [0, 0, 0], [1, 0, 0], [1, 0, 1]],
  up: [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]],
  north: [[1, 1, 0], [1, 0, 0], [0, 0, 0], [0, 1, 0]],
  south: [[0, 1, 1], [0, 0, 1], [1, 0, 1], [1, 1, 1]],
  west: [[0, 1, 0], [0, 0, 0], [0, 0, 1], [0, 1, 1]],
  east: [[1, 1, 1], [1, 0, 1], [1, 0, 0], [1, 1, 0]],
};

const SHADE_AXES: Array<[[number, number, number], number]> = [
  [[0, -1, 0], 0.52],
  [[0, 1, 0], 1.0],
  [[0, 0, -1], 0.84],
  [[0, 0, 1], 0.84],
  [[-1, 0, 0], 0.72],
  [[1, 0, 0], 0.72],
];

const OPPOSITE_DIR: Record<FaceDirName, FaceDirName> = {
  north: 'south',
  south: 'north',
  east: 'west',
  west: 'east',
  up: 'down',
  down: 'up',
};

const AE_COLOR_DEFAULTS: Record<string, { dark: string; medium: string; bright: string }> = {
  white: { dark: '#4f555e', medium: '#aeb4bd', bright: '#f8fafc' },
  light_gray: { dark: '#4a4e54', medium: '#8e939a', bright: '#cfd4dc' },
  gray: { dark: '#2d3138', medium: '#5a606a', bright: '#8f96a3' },
  black: { dark: '#14171d', medium: '#2a303a', bright: '#545d6e' },
  lime: { dark: '#295717', medium: '#52b82a', bright: '#a9f062' },
  yellow: { dark: '#6b5710', medium: '#d4b31c', bright: '#fde047' },
  orange: { dark: '#733812', medium: '#e07a24', bright: '#fdba74' },
  brown: { dark: '#3b2416', medium: '#73462c', bright: '#a8704e' },
  red: { dark: '#6e161d', medium: '#d12937', bright: '#ff707a' },
  pink: { dark: '#78344c', medium: '#e36f97', bright: '#fbcfe8' },
  magenta: { dark: '#5e1f63', medium: '#b842c2', bright: '#f0abfc' },
  purple: { dark: '#3b216b', medium: '#7c4cc9', bright: '#c4b5fd' },
  blue: { dark: '#192a75', medium: '#3656db', bright: '#93c5fd' },
  light_blue: { dark: '#1c4d7a', medium: '#3ea6e8', bright: '#bae6fd' },
  cyan: { dark: '#154f5e', medium: '#279db8', bright: '#67e8f9' },
  green: { dark: '#184a26', medium: '#2f8a48', bright: '#86efac' },
  transparent: { dark: '#2c1e4a', medium: '#8e6bd6', bright: '#d8b4fe' },
};

const COLOR_PREFIXES = [
  'light_gray',
  'light_blue',
  'magenta',
  'orange',
  'yellow',
  'purple',
  'white',
  'black',
  'brown',
  'green',
  'gray',
  'lime',
  'pink',
  'cyan',
  'blue',
  'red',
];

type CableVariant = 'glass' | 'covered' | 'smart' | 'dense_covered' | 'dense_smart';

interface SharedAtlasMaterials {
  opaque: THREE.MeshBasicMaterial;
  overlay: THREE.MeshBasicMaterial;
}

const sharedMaterialCache = new WeakMap<THREE.Texture, SharedAtlasMaterials>();

function getSharedMaterials(atlasTexture: THREE.Texture): SharedAtlasMaterials {
  let cached = sharedMaterialCache.get(atlasTexture);
  if (cached) return cached;
  const opaque = new THREE.MeshBasicMaterial({
    map: atlasTexture,
    vertexColors: true,
    alphaTest: 0.45,
    side: THREE.FrontSide,
  });
  const overlay = new THREE.MeshBasicMaterial({
    map: atlasTexture,
    vertexColors: true,
    transparent: true,
    alphaTest: 0.05,
    depthWrite: false,
    side: THREE.FrontSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  cached = { opaque, overlay };
  sharedMaterialCache.set(atlasTexture, cached);
  return cached;
}

interface TexRect {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
  wPx: number;
  hPx: number;
}

function lookupPartTex(atlas: BlockAtlasIndex | null, key: string): TexRect | null {
  if (!atlas || !key) return null;
  const entry = atlas.textures[key];
  if (!entry) return null;
  return {
    u0: entry.u,
    v0: 1 - (entry.v + entry.h),
    u1: entry.u + entry.w,
    v1: 1 - entry.v,
    wPx: entry.w * atlas.width,
    hPx: entry.h * atlas.height,
  };
}

function autoFaceUv(dir: ModelFaceDir, f: [number, number, number], t: [number, number, number]): [number, number, number, number] {
  switch (dir) {
    case 'north': return [16 - t[0], 16 - t[1], 16 - f[0], 16 - f[1]];
    case 'south': return [f[0], 16 - t[1], t[0], 16 - f[1]];
    case 'west': return [f[2], 16 - t[1], t[2], 16 - f[1]];
    case 'east': return [16 - t[2], 16 - t[1], 16 - f[2], 16 - f[1]];
    case 'up': return [f[0], f[2], t[0], t[2]];
    case 'down': return [f[0], 16 - t[2], t[0], 16 - f[2]];
  }
}

function rotatePointAxis(
  p: [number, number, number],
  origin: [number, number, number],
  axis: 'x' | 'y' | 'z',
  angleDeg: number,
): [number, number, number] {
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  let x = p[0] - origin[0];
  let y = p[1] - origin[1];
  let z = p[2] - origin[2];
  if (axis === 'x') {
    const ny = y * c - z * s;
    const nz = y * s + z * c;
    y = ny;
    z = nz;
  } else if (axis === 'y') {
    const nx = x * c + z * s;
    const nz = -x * s + z * c;
    x = nx;
    z = nz;
  } else {
    const nx = x * c - y * s;
    const ny = x * s + y * c;
    x = nx;
    y = ny;
  }
  return [x + origin[0], y + origin[1], z + origin[2]];
}

function windingNormal(v: [number, number, number][]): [number, number, number] {
  const ax = v[1][0] - v[0][0], ay = v[1][1] - v[0][1], az = v[1][2] - v[0][2];
  const bx = v[2][0] - v[0][0], by = v[2][1] - v[0][1], bz = v[2][2] - v[0][2];
  let nx = ay * bz - az * by;
  let ny = az * bx - ax * bz;
  let nz = ax * by - ay * bx;
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-9) return [0, 1, 0];
  nx /= len; ny /= len; nz /= len;
  return [nx, ny, nz];
}

function shadeFromNormal(n: [number, number, number]): number {
  let shade = 1.0;
  let best = 0;
  for (const [axis, s] of SHADE_AXES) {
    const d = n[0] * axis[0] + n[1] * axis[1] + n[2] * axis[2];
    if (d >= 0 && d > best) {
      best = d;
      shade = s;
    }
  }
  return shade;
}

function northOrientationAngles(dir: FaceDirName): { rotX: number; rotY: number } {
  switch (dir) {
    case 'north': return { rotX: 0, rotY: 0 };
    case 'south': return { rotX: 0, rotY: 180 };
    case 'east': return { rotX: 0, rotY: 90 };
    case 'west': return { rotX: 0, rotY: 270 };
    case 'up': return { rotX: 270, rotY: 0 };
    case 'down': return { rotX: 90, rotY: 0 };
  }
}

function parseHexRgb(hex: string | undefined, fallback: [number, number, number]): [number, number, number] {
  if (!hex) return fallback;
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
}

interface FaceSpec {
  tex: string;
  uv?: [number, number, number, number];
  rot?: number;
  tint?: [number, number, number];
  fullbright?: boolean;
}

interface BoxSpec {
  from: [number, number, number];
  to: [number, number, number];
  faces: Partial<Record<ModelFaceDir, FaceSpec>>;
}

class CableMeshBuilder {
  positions: number[] = [];
  normals: number[] = [];
  uvs: number[] = [];
  colors: number[] = [];
  indices: number[] = [];

  pushBox(
    atlas: BlockAtlasIndex,
    box: BoxSpec,
    dir: FaceDirName = 'north',
    spin = 0,
  ): void {
    const { rotX, rotY } = northOrientationAngles(dir);
    const spinDeg = (dir === 'up' || dir === 'down') ? ((spin % 4) * 90) : 0;

    for (const [faceDir, face] of Object.entries(box.faces) as Array<[ModelFaceDir, FaceSpec | undefined]>) {
      if (!face) continue;
      const rect = lookupPartTex(atlas, face.tex);
      if (!rect) continue;

      const rawVerts = FACE_VERTEX_SLOTS[faceDir].map(([xs, ys, zs]): [number, number, number] => [
        xs ? box.to[0] : box.from[0],
        ys ? box.to[1] : box.from[1],
        zs ? box.to[2] : box.from[2],
      ]);
      let normal = windingNormal(rawVerts);
      const worldVerts = rawVerts.map((v): [number, number, number] => {
        let p = v;
        if (spinDeg) p = rotatePointAxis(p, [8, 8, 8], 'z', spinDeg);
        if (rotX) p = rotatePointAxis(p, [8, 8, 8], 'x', -rotX);
        if (rotY) p = rotatePointAxis(p, [8, 8, 8], 'y', -rotY);
        return [(p[0] - 8) / 16, (p[1] - 8) / 16, (p[2] - 8) / 16];
      });
      if (spinDeg) normal = rotatePointAxis(normal, [0, 0, 0], 'z', spinDeg);
      if (rotX) normal = rotatePointAxis(normal, [0, 0, 0], 'x', -rotX);
      if (rotY) normal = rotatePointAxis(normal, [0, 0, 0], 'y', -rotY);

      const rawUv = face.uv ?? autoFaceUv(faceDir, box.from, box.to);
      const [ru0, rv0, ru1, rv1] = rawUv;
      const spanU = (Math.abs(ru1 - ru0) / 16) * rect.wPx;
      const spanV = (Math.abs(rv1 - rv0) / 16) * rect.hPx;
      const shrinkU = spanU > 1e-6 ? Math.min(0.05, 0.005 / spanU) : 0;
      const shrinkV = spanV > 1e-6 ? Math.min(0.05, 0.005 / spanV) : 0;
      const su0 = ru0 + (ru1 - ru0) * shrinkU;
      const su1 = ru1 - (ru1 - ru0) * shrinkU;
      const sv0 = rv0 + (rv1 - rv0) * shrinkV;
      const sv1 = rv1 - (rv1 - rv0) * shrinkV;

      const steps = face.rot ? ((Math.round(face.rot / 90) % 4) + 4) % 4 : 0;
      const shade = face.fullbright ? 1.0 : shadeFromNormal(normal);
      const tint = face.tint ?? [1, 1, 1];
      const cr = tint[0] * shade;
      const cg = tint[1] * shade;
      const cb = tint[2] * shade;

      const base = this.positions.length / 3;
      for (let i = 0; i < 4; i++) {
        this.positions.push(worldVerts[i][0], worldVerts[i][1], worldVerts[i][2]);
        this.normals.push(normal[0], normal[1], normal[2]);
        const j = (i + steps) % 4;
        const tu = (j === 0 || j === 1 ? su0 : su1) / 16;
        const tv = (j === 0 || j === 3 ? sv0 : sv1) / 16;
        this.uvs.push(rect.u0 + tu * (rect.u1 - rect.u0), rect.v1 - tv * (rect.v1 - rect.v0));
        this.colors.push(cr, cg, cb);
      }
      this.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }

  /**
   * Official AE2 CubeBuilder-style cube: pixel coordinates 0..16, standard per-face UVs mapped
   * from the box extents into the texture sprite, optional custom UVs / flips / emissive tint.
   */
  pushStdBox(
    atlas: BlockAtlasIndex,
    spec: {
      from: [number, number, number];
      to: [number, number, number];
      texture: string;
      drawFaces?: FaceDirName[];
      color?: [number, number, number];
      emissive?: boolean;
      flipU?: FaceDirName[];
      flipV?: FaceDirName[];
      uvRotation?: Partial<Record<FaceDirName, number>>;
      customUv?: Partial<Record<FaceDirName, [number, number, number, number]>>;
    },
  ): void {
    const rect = lookupPartTex(atlas, spec.texture);
    if (!rect) return;
    const faces = spec.drawFaces ?? (['down', 'up', 'north', 'south', 'west', 'east'] as FaceDirName[]);
    const [x1, y1, z1] = spec.from;
    const [x2, y2, z2] = spec.to;
    const U = (px: number) => rect.u0 + (px / 16) * (rect.u1 - rect.u0);
    const V = (row: number) => rect.v1 - (row / 16) * (rect.v1 - rect.v0);
    for (const faceDir of faces) {
      const rawVerts = FACE_VERTEX_SLOTS[faceDir].map(([xs, ys, zs]): [number, number, number] => [
        xs ? x2 : x1,
        ys ? y2 : y1,
        zs ? z2 : z1,
      ]);
      const normal = windingNormal(rawVerts);
      const shade = spec.emissive ? 1.0 : shadeFromNormal(normal);
      const tint = spec.color ?? [1, 1, 1];
      const cr = tint[0] * shade;
      const cg = tint[1] * shade;
      const cb = tint[2] * shade;
      const custom = spec.customUv?.[faceDir];
      let uvs: Array<[number, number]>;
      if (custom) {
        const [cu1, cv1, cu2, cv2] = custom;
        uvs = rawVerts.map(([x, y, z]) => {
          let fu: number;
          let fv: number;
          if (faceDir === 'north' || faceDir === 'south') {
            fu = (x - x1) / Math.max(1e-6, x2 - x1);
            fv = 1 - (y - y1) / Math.max(1e-6, y2 - y1);
          } else if (faceDir === 'west' || faceDir === 'east') {
            fu = (z - z1) / Math.max(1e-6, z2 - z1);
            fv = 1 - (y - y1) / Math.max(1e-6, y2 - y1);
          } else {
            fu = (x - x1) / Math.max(1e-6, x2 - x1);
            fv = (z - z1) / Math.max(1e-6, z2 - z1);
          }
          return [U(cu1 + fu * (cu2 - cu1)), V(cv1 + fv * (cv2 - cv1))] as [number, number];
        });
      } else {
        uvs = rawVerts.map(([x, y, z]) => {
          switch (faceDir) {
            case 'north': return [U(16 - x), V(16 - y)] as [number, number];
            case 'south': return [U(x), V(16 - y)] as [number, number];
            case 'west': return [U(z), V(16 - y)] as [number, number];
            case 'east': return [U(16 - z), V(16 - y)] as [number, number];
            case 'up': return [U(x), V(z)] as [number, number];
            case 'down': return [U(x), V(z)] as [number, number];
          }
        });
      }
      const rot = spec.uvRotation?.[faceDir] ?? 0;
      let flipU = spec.flipU?.includes(faceDir) ?? false;
      let flipV = spec.flipV?.includes(faceDir) ?? false;
      if (rot === 2) {
        flipU = !flipU;
        flipV = !flipV;
      } else if (rot === 1 || rot === 3) {
        // Only 180-degree rotations are used by AE2's cable builder; approximate others as mirror.
        flipU = !flipU;
        flipV = !flipV;
      }
      let minU = Infinity;
      let maxU = -Infinity;
      let minV = Infinity;
      let maxV = -Infinity;
      for (const [u, v] of uvs) {
        minU = Math.min(minU, u);
        maxU = Math.max(maxU, u);
        minV = Math.min(minV, v);
        maxV = Math.max(maxV, v);
      }
      if (flipU || flipV) {
        uvs = uvs.map(([u, v]) => [flipU ? minU + maxU - u : u, flipV ? minV + maxV - v : v]);
      }
      // Sub-texel shrink toward the face's own UV center to prevent atlas bleeding on cable seams.
      const spanU = (maxU - minU) * atlas.width;
      const spanV = (maxV - minV) * atlas.height;
      const shrinkU = spanU > 1e-6 ? Math.min(0.05, 0.005 / spanU) : 0;
      const shrinkV = spanV > 1e-6 ? Math.min(0.05, 0.005 / spanV) : 0;
      const midU = (minU + maxU) * 0.5;
      const midV = (minV + maxV) * 0.5;
      if (shrinkU > 0 || shrinkV > 0) {
        uvs = uvs.map(([u, v]) => [u + (midU - u) * shrinkU, v + (midV - v) * shrinkV]);
      }
      const base = this.positions.length / 3;
      for (let i = 0; i < 4; i++) {
        this.positions.push((rawVerts[i][0] - 8) / 16, (rawVerts[i][1] - 8) / 16, (rawVerts[i][2] - 8) / 16);
        this.normals.push(normal[0], normal[1], normal[2]);
        this.uvs.push(uvs[i][0], uvs[i][1]);
        this.colors.push(cr, cg, cb);
      }
      this.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }

  hasGeometry(): boolean {
    return this.indices.length > 0;
  }

  toGeometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
    g.setIndex(this.indices);
    g.computeBoundingSphere();
    return g;
  }
}

function resolveColorKey(extra?: CableBusExtraData): string {
  if (extra?.colorKey) {
    const k = extra.colorKey.toLowerCase();
    if (k === 'fluix' || k === 'transparent') return 'transparent';
    if (AE_COLOR_DEFAULTS[k]) return k;
  }
  if (extra?.colorName) {
    const k = extra.colorName.toLowerCase();
    if (k === 'fluix' || k === 'transparent') return 'transparent';
    if (AE_COLOR_DEFAULTS[k]) return k;
  }
  const item = (extra?.cableItem ?? '').toLowerCase();
  const colon = item.indexOf(':');
  const path = colon >= 0 ? item.slice(colon + 1) : item;
  if (path.startsWith('fluix_')) return 'transparent';
  for (const prefix of COLOR_PREFIXES) {
    if (path.startsWith(`${prefix}_`)) return prefix;
  }
  return 'transparent';
}

function resolveCableVariant(extra?: CableBusExtraData): CableVariant {
  const ct = (extra?.cableType ?? '').toUpperCase();
  const item = (extra?.cableItem ?? '').toLowerCase();
  const isDense = ct.includes('DENSE') || item.includes('dense_');
  const isSmart = ct.includes('SMART') || item.includes('smart_');
  const isCovered = ct.includes('COVERED') || item.includes('covered_');
  if (isDense && isSmart) return 'dense_smart';
  if (isDense) return 'dense_covered';
  if (isSmart) return 'smart';
  if (isCovered) return 'covered';
  return 'glass';
}

function asDirName(d: string): FaceDirName | null {
  if (d === 'north' || d === 'south' || d === 'east' || d === 'west' || d === 'up' || d === 'down') {
    return d;
  }
  return null;
}

function firstAvailableTex(atlas: BlockAtlasIndex, candidates: string[]): string | null {
  for (const k of candidates) {
    if (atlas.textures[k]) return k;
  }
  return null;
}

function pickPanelTextures(
  atlas: BlockAtlasIndex,
  itemId: string,
): { dark: string | null; medium: string | null; bright: string | null } {
  const id = itemId.toLowerCase();
  if (id.includes('ex_pattern_access_terminal')) {
    return {
      dark: firstAvailableTex(atlas, ['extendedae:part/ex_pattern_access_terminal_dark', 'ae2:part/pattern_access_terminal_dark']),
      medium: firstAvailableTex(atlas, ['extendedae:part/ex_pattern_access_terminal_medium', 'ae2:part/pattern_access_terminal_medium']),
      bright: firstAvailableTex(atlas, ['extendedae:part/ex_pattern_access_terminal_bright', 'ae2:part/pattern_access_terminal_bright']),
    };
  }
  if (id.includes('crafting_terminal')) {
    return {
      dark: firstAvailableTex(atlas, ['ae2:part/crafting_terminal_dark', 'ae2:part/terminal_dark']),
      medium: firstAvailableTex(atlas, ['ae2:part/crafting_terminal_medium', 'ae2:part/terminal_medium']),
      bright: firstAvailableTex(atlas, ['ae2:part/crafting_terminal_bright', 'ae2:part/terminal_bright']),
    };
  }
  if (id.includes('pattern_encoding_terminal')) {
    return {
      dark: firstAvailableTex(atlas, ['ae2:part/pattern_encoding_terminal_dark', 'ae2:part/terminal_dark']),
      medium: firstAvailableTex(atlas, ['ae2:part/pattern_encoding_terminal_medium', 'ae2:part/terminal_medium']),
      bright: firstAvailableTex(atlas, ['ae2:part/pattern_encoding_terminal_bright', 'ae2:part/terminal_bright']),
    };
  }
  if (id.includes('pattern_access_terminal')) {
    return {
      dark: firstAvailableTex(atlas, ['ae2:part/pattern_access_terminal_dark', 'ae2:part/terminal_dark']),
      medium: firstAvailableTex(atlas, ['ae2:part/pattern_access_terminal_medium', 'ae2:part/terminal_medium']),
      bright: firstAvailableTex(atlas, ['ae2:part/pattern_access_terminal_bright', 'ae2:part/terminal_bright']),
    };
  }
  if (id.includes('conversion_monitor')) {
    return {
      dark: firstAvailableTex(atlas, ['ae2:part/conversion_monitor_dark_locked', 'ae2:part/terminal_dark']),
      medium: firstAvailableTex(atlas, ['ae2:part/conversion_monitor_medium', 'ae2:part/monitor_colored']),
      bright: firstAvailableTex(atlas, ['ae2:part/conversion_monitor_bright', 'ae2:part/monitor_bright']),
    };
  }
  if (id.includes('storage_monitor')) {
    return {
      dark: firstAvailableTex(atlas, ['ae2:part/storage_monitor_dark_locked', 'ae2:part/terminal_dark']),
      medium: firstAvailableTex(atlas, ['ae2:part/storage_monitor_medium', 'ae2:part/monitor_colored']),
      bright: firstAvailableTex(atlas, ['ae2:part/storage_monitor_bright', 'ae2:part/monitor_bright']),
    };
  }
  if (id.includes('monitor') && !id.includes('terminal')) {
    return {
      dark: firstAvailableTex(atlas, ['ae2:part/monitor_colored', 'ae2:part/terminal_dark']),
      medium: firstAvailableTex(atlas, ['ae2:part/monitor_light', 'ae2:part/terminal_medium']),
      bright: firstAvailableTex(atlas, ['ae2:part/monitor_bright', 'ae2:part/terminal_bright']),
    };
  }
  return {
    dark: firstAvailableTex(atlas, ['ae2:part/terminal_dark']),
    medium: firstAvailableTex(atlas, ['ae2:part/terminal_medium']),
    bright: firstAvailableTex(atlas, ['ae2:part/terminal_bright']),
  };
}

function statusOverlayTex(part: CableBusPartData): string {
  const hasChannel = part.hasChannel ?? (part.online !== false);
  const powered = part.powered ?? (part.online !== false);
  if (hasChannel) return 'ae2:part/monitor_sides_status_has_channel';
  if (powered) return 'ae2:part/monitor_sides_status_on';
  return 'ae2:part/monitor_sides_status_off';
}

type OfficialCableType = 'GLASS' | 'COVERED' | 'SMART' | 'DENSE_COVERED' | 'DENSE_SMART';
type PixelBox = [number, number, number, number, number, number];
const ALL_CABLE_FACES: FaceDirName[] = ['down', 'up', 'north', 'south', 'west', 'east'];

interface StdCubeStyle {
  flipU?: FaceDirName[];
  flipV?: FaceDirName[];
  uvRotation?: Partial<Record<FaceDirName, number>>;
  customUv?: Partial<Record<FaceDirName, [number, number, number, number]>>;
}

function ownOfficialCableType(variant: CableVariant): OfficialCableType {
  switch (variant) {
    case 'glass': return 'GLASS';
    case 'covered': return 'COVERED';
    case 'smart': return 'SMART';
    case 'dense_covered': return 'DENSE_COVERED';
    case 'dense_smart': return 'DENSE_SMART';
  }
}

const CABLE_TEXTURE_FOLDERS: Record<OfficialCableType, string> = {
  GLASS: 'glass',
  COVERED: 'covered',
  SMART: 'smart',
  DENSE_COVERED: 'dense_covered',
  DENSE_SMART: 'dense_smart',
};

function pickCableTexture(atlas: BlockAtlasIndex, folder: string, colorKey: string): string | null {
  for (const key of [
    `ae2:part/cable/${folder}/${colorKey}`,
    `ae2:part/cable/${folder}/white`,
    `ae2:part/cable/${folder}/transparent`,
  ]) {
    if (atlas.textures[key]) return key;
  }
  return null;
}

function channelTextureKey(dense: boolean, odd: boolean, channels: number): string {
  const prefix = dense ? 'ae2:part/cable/dense_smart' : 'ae2:part/cable/smart';
  if (odd) {
    const n = channels < 0 ? 0 : Math.min(4, channels);
    return `${prefix}/channels_0${n}`;
  }
  let n: number;
  if (channels < 5) n = 0;
  else if (channels <= 8) n = channels - 4;
  else n = 4;
  return `${prefix}/channels_1${n}`;
}

function exceptFaces(...excluded: FaceDirName[]): FaceDirName[] {
  return ALL_CABLE_FACES.filter((f) => !excluded.includes(f));
}

function bigCoveredBox(facing: FaceDirName): PixelBox {
  switch (facing) {
    case 'down': return [5, 0, 5, 11, 4, 11];
    case 'east': return [12, 5, 5, 16, 11, 11];
    case 'north': return [5, 5, 0, 11, 11, 4];
    case 'south': return [5, 5, 12, 11, 11, 16];
    case 'up': return [5, 12, 5, 11, 16, 11];
    case 'west': return [0, 5, 5, 4, 11, 11];
  }
}

function coveredArmBox(facing: FaceDirName, distanceFromEdge = 0): PixelBox {
  switch (facing) {
    case 'down': return [6, distanceFromEdge, 6, 10, 5, 10];
    case 'east': return [11, 6, 6, 16 - distanceFromEdge, 10, 10];
    case 'north': return [6, 6, distanceFromEdge, 10, 10, 5];
    case 'south': return [6, 6, 11, 10, 10, 16 - distanceFromEdge];
    case 'up': return [6, 11, 6, 10, 16 - distanceFromEdge, 10];
    case 'west': return [distanceFromEdge, 6, 6, 5, 10, 10];
  }
}

function glassArmBox(facing: FaceDirName, distanceFromEdge = 0): PixelBox {
  switch (facing) {
    case 'down': return [6, distanceFromEdge, 6, 10, 6, 10];
    case 'east': return [10, 6, 6, 16 - distanceFromEdge, 10, 10];
    case 'north': return [6, 6, distanceFromEdge, 10, 10, 6];
    case 'south': return [6, 6, 10, 10, 10, 16 - distanceFromEdge];
    case 'up': return [6, 10, 6, 10, 16 - distanceFromEdge, 10];
    case 'west': return [distanceFromEdge, 6, 6, 6, 10, 10];
  }
}

function denseArmBox(facing: FaceDirName): PixelBox {
  switch (facing) {
    case 'down': return [4, 0, 4, 12, 5, 12];
    case 'east': return [11, 4, 4, 16, 12, 12];
    case 'north': return [4, 4, 0, 12, 12, 5];
    case 'south': return [4, 4, 11, 12, 12, 16];
    case 'up': return [4, 11, 4, 12, 16, 12];
    case 'west': return [0, 4, 4, 5, 12, 12];
  }
}

function straightCableBox(facing: FaceDirName, crossMin: number, crossMax: number, extend = 0): PixelBox {
  const lo = -extend;
  const hi = 16 + extend;
  switch (facing) {
    case 'down':
    case 'up': return [crossMin, lo, crossMin, crossMax, hi, crossMax];
    case 'east':
    case 'west': return [lo, crossMin, crossMin, hi, crossMax, crossMax];
    case 'north':
    case 'south': return [crossMin, crossMin, lo, crossMax, crossMax, hi];
  }
}

function straightCableCustomUv(facing: FaceDirName, x: number, y: number): Partial<Record<FaceDirName, [number, number, number, number]>> {
  switch (facing) {
    case 'down':
    case 'up':
      return { north: [x, 0, y, x], east: [x, 0, y, x], south: [x, 0, y, x], west: [x, 0, y, x] };
    case 'east':
    case 'west':
      return { up: [0, x, x, y], down: [0, x, x, y], north: [0, x, x, y], south: [0, x, x, y] };
    case 'north':
    case 'south':
      return { up: [x, 0, y, x], down: [x, 0, y, x], east: [0, x, x, y], west: [0, x, x, y] };
  }
}

function straightCableRotation(facing: FaceDirName): Partial<Record<FaceDirName, number>> {
  switch (facing) {
    case 'down':
    case 'up': return { east: 2 };
    case 'east':
    case 'west': return { south: 2, north: 2 };
    case 'north':
    case 'south': return { east: 2, west: 2 };
  }
}

function mergeCubeStyle(...parts: Array<StdCubeStyle | undefined>): StdCubeStyle {
  const out: StdCubeStyle = { flipU: [], flipV: [], uvRotation: {}, customUv: {} };
  for (const part of parts) {
    if (!part) continue;
    if (part.flipU) out.flipU!.push(...part.flipU);
    if (part.flipV) out.flipV!.push(...part.flipV);
    if (part.uvRotation) Object.assign(out.uvRotation!, part.uvRotation);
    if (part.customUv) Object.assign(out.customUv!, part.customUv);
  }
  return out;
}

function smartConnectionStyle(facing: FaceDirName): StdCubeStyle {
  switch (facing) {
    case 'down': return { flipU: ['east', 'north'] };
    case 'up': return { flipU: ['east', 'north'], flipV: ['down'] };
    case 'south': return { flipU: ['north'] };
    case 'west': return { flipV: ['down'], flipU: ['east'] };
    case 'east': return { flipV: ['down'] };
    default: return {};
  }
}

function constrainedSmartStyle(facing: FaceDirName): StdCubeStyle {
  switch (facing) {
    case 'down':
    case 'up': return { flipU: ['east', 'north'] };
    case 'east':
    case 'west': return { flipV: ['down'] };
    default: return {};
  }
}

function denseSmartConnectionStyle(facing: FaceDirName): StdCubeStyle {
  switch (facing) {
    case 'east':
    case 'west': return { flipV: ['down'] };
    case 'down':
    case 'up': return { flipU: ['north', 'east'] };
    default: return {};
  }
}

function straightSmartStyle(facing: FaceDirName): StdCubeStyle {
  switch (facing) {
    case 'east':
    case 'west': return { flipV: ['down'] };
    case 'down':
    case 'up': return { flipU: ['north'] };
    default: return {};
  }
}

function straightDenseSmartStyle(facing: FaceDirName): StdCubeStyle {
  switch (facing) {
    case 'north': return { flipU: ['north'] };
    case 'west': return { flipV: ['down'], flipU: ['east'] };
    case 'down': return { flipU: ['north'], flipV: ['down'] };
    default: return {};
  }
}

/**
 * Port of AE2's CableBuilder / CableBusBakedModel cable geometry:
 * - core cubes use the authentic core textures and per-extent standard UVs (an isolated cable is
 *   just that core cube, with no connection arms/forks);
 * - connection arms/collars follow the official per-cable-type boxes and hide the outer face that
 *   touches the neighbouring block/cable (no hidden interface faces between adjacent cables);
 * - smart/dense-smart channel lights use the official odd/even channel textures on the arm/collar
 *   layers, tinted with the cable's black/white colour variants and rendered full-bright.
 */
function emitOfficialCable(
  opaque: CableMeshBuilder,
  overlay: CableMeshBuilder,
  atlas: BlockAtlasIndex,
  extra: CableBusExtraData | undefined,
  variant: CableVariant,
  colorKey: string,
  colorDark: [number, number, number],
  colorBright: [number, number, number],
): void {
  const ownType = ownOfficialCableType(variant);
  const ownFolder = CABLE_TEXTURE_FOLDERS[ownType];
  const hasOfficialData = Boolean(extra?.connectionTypes);
  const conns = new Map<FaceDirName, string>();
  for (const raw of extra?.connections ?? []) {
    const d = asDirName(raw);
    if (!d) continue;
    const rawType = extra?.connectionTypes?.[d];
    conns.set(d, typeof rawType === 'string' ? rawType.toUpperCase() : ownType);
  }
  const adjacent = new Set<FaceDirName>();
  if (Array.isArray(extra?.cableBusAdjacent)) {
    for (const raw of extra.cableBusAdjacent) {
      const d = asDirName(raw);
      if (d) adjacent.add(d);
    }
  } else if (!hasOfficialData) {
    for (const d of conns.keys()) adjacent.add(d);
  }
  const attachments = new Map<FaceDirName, number>();
  if (extra?.attachmentConnections && typeof extra.attachmentConnections === 'object') {
    for (const [raw, len] of Object.entries(extra.attachmentConnections)) {
      const d = asDirName(raw);
      if (d && typeof len === 'number' && Number.isFinite(len) && len > 0 && len <= 8) attachments.set(d, Math.floor(len));
    }
  } else {
    for (const raw of Object.keys(extra?.parts ?? {})) {
      const d = asDirName(raw);
      if (d) attachments.set(d, 3);
    }
  }
  const parts = extra?.parts ?? {};
  const hasPartModels = Object.keys(parts).length > 0;
  const isSmart = ownType === 'SMART' || ownType === 'DENSE_SMART';
  const channelsOn = (d: FaceDirName): number => {
    if (!isSmart) return 0;
    const raw = extra?.channels?.[d];
    const n = typeof raw === 'number' && Number.isFinite(raw) ? raw : (extra?.usedChannels ?? 0);
    return Math.max(0, Math.floor(n));
  };
  const texFor = (type: string): string | null => {
    const folder = CABLE_TEXTURE_FOLDERS[type as OfficialCableType] ?? ownFolder;
    return pickCableTexture(atlas, folder, colorKey);
  };
  const rawCore = extra?.coreType?.toUpperCase();
  const coreType = rawCore === 'GLASS' || rawCore === 'COVERED' || rawCore === 'DENSE'
    ? rawCore
    : ownType === 'GLASS'
      ? 'GLASS'
      : ownType.startsWith('DENSE')
        ? 'DENSE'
        : 'COVERED';

  const pushCube = (
    target: CableMeshBuilder,
    box: PixelBox,
    texture: string | null,
    drawFaces: FaceDirName[] | undefined,
    style?: StdCubeStyle,
    tint?: [number, number, number],
    emissive?: boolean,
  ): void => {
    if (!texture) return;
    target.pushStdBox(atlas, {
      from: [box[0], box[1], box[2]],
      to: [box[3], box[4], box[5]],
      texture,
      ...(drawFaces ? { drawFaces } : {}),
      ...(style?.flipU?.length ? { flipU: style.flipU } : {}),
      ...(style?.flipV?.length ? { flipV: style.flipV } : {}),
      ...(style?.uvRotation && Object.keys(style.uvRotation).length ? { uvRotation: style.uvRotation } : {}),
      ...(style?.customUv && Object.keys(style.customUv).length ? { customUv: style.customUv } : {}),
      ...(tint ? { color: tint } : {}),
      ...(emissive ? { emissive: true } : {}),
    });
  };
  const pushChannels = (
    box: PixelBox,
    drawFaces: FaceDirName[] | undefined,
    style: StdCubeStyle | undefined,
    channels: number,
    dense: boolean,
  ): void => {
    const odd = channelTextureKey(dense, true, channels);
    if (atlas.textures[odd]) pushCube(overlay, box, odd, drawFaces, style, colorDark, true);
    const even = channelTextureKey(dense, false, channels);
    if (atlas.textures[even]) pushCube(overlay, box, even, drawFaces, style, colorBright, true);
  };

  const emitCoveredArm = (
    facing: FaceDirName,
    connectionType: string,
    cableBusAdjacent: boolean,
    distanceFromEdge = 0,
    constrained = false,
  ): void => {
    const tex = texFor('COVERED');
    const faces = constrained ? undefined : exceptFaces(facing);
    if (!constrained && connectionType !== 'GLASS' && !cableBusAdjacent) {
      pushCube(opaque, bigCoveredBox(facing), tex, exceptFaces(facing));
    }
    pushCube(opaque, coveredArmBox(facing, distanceFromEdge), tex, faces);
  };

  const emitSmartArm = (
    facing: FaceDirName,
    connectionType: string,
    cableBusAdjacent: boolean,
    channels: number,
    distanceFromEdge = 0,
    constrained = false,
  ): void => {
    const tex = texFor('SMART');
    const style = constrained ? constrainedSmartStyle(facing) : smartConnectionStyle(facing);
    const faces = constrained ? undefined : exceptFaces(facing);
    if (!constrained && connectionType !== 'GLASS' && !cableBusAdjacent) {
      const collar = bigCoveredBox(facing);
      pushCube(opaque, collar, tex, exceptFaces(facing), style);
      pushChannels(collar, exceptFaces(facing), style, channels, false);
    }
    const arm = coveredArmBox(facing, distanceFromEdge);
    pushCube(opaque, arm, tex, faces, style);
    pushChannels(arm, faces, style, channels, false);
  };

  const emitDenseCoveredArm = (
    facing: FaceDirName,
    connectionType: string,
    cableBusAdjacent: boolean,
  ): void => {
    if (connectionType === 'COVERED' || connectionType === 'SMART' || connectionType === 'GLASS') {
      emitCoveredArm(facing, connectionType, cableBusAdjacent);
      return;
    }
    pushCube(opaque, denseArmBox(facing), texFor('DENSE_COVERED'), exceptFaces(facing));
  };

  const emitDenseSmartArm = (
    facing: FaceDirName,
    connectionType: string,
    cableBusAdjacent: boolean,
    channels: number,
  ): void => {
    if (connectionType === 'SMART') {
      emitSmartArm(facing, connectionType, cableBusAdjacent, channels);
      return;
    }
    if (connectionType === 'COVERED' || connectionType === 'GLASS') {
      emitCoveredArm(facing, connectionType, cableBusAdjacent);
      return;
    }
    if (connectionType === 'DENSE_COVERED') {
      emitDenseCoveredArm(facing, connectionType, cableBusAdjacent);
      return;
    }
    const style = denseSmartConnectionStyle(facing);
    const arm = denseArmBox(facing);
    pushCube(opaque, arm, texFor('DENSE_SMART'), exceptFaces(facing), style);
    const scaled = Math.floor((channels + 3) / 4);
    pushChannels(arm, exceptFaces(facing), style, scaled, true);
  };

  // Official straight-line fast path: exactly two opposite connections whose negotiated type
  // equals the cable's own type, and no attachments that require a cable connection.
  const connDirs = Array.from(conns.keys());
  const straight =
    !hasPartModels &&
    connDirs.length === 2 &&
    OPPOSITE_DIR[connDirs[0]] === connDirs[1] &&
    conns.get(connDirs[0]) === ownType &&
    conns.get(connDirs[1]) === ownType;
  if (straight) {
    const facing = connDirs[0];
    // Both ends abut connected neighbours, so their end faces are always hidden; skip them.
    const sideFaces = exceptFaces(facing, OPPOSITE_DIR[facing]);
    const ch = channelsOn(facing);
    if (ownType === 'GLASS') {
      pushCube(opaque, straightCableBox(facing, 6, 10), texFor('GLASS'), sideFaces);
    } else if (ownType === 'COVERED') {
      const style: StdCubeStyle = {
        customUv: straightCableCustomUv(facing, 5, 11),
        uvRotation: straightCableRotation(facing),
      };
      pushCube(opaque, straightCableBox(facing, 5, 11), texFor('COVERED'), sideFaces, style);
    } else if (ownType === 'SMART') {
      const style = mergeCubeStyle(
        straightSmartStyle(facing),
        { customUv: straightCableCustomUv(facing, 5, 11), uvRotation: straightCableRotation(facing) },
      );
      const box = straightCableBox(facing, 5, 11);
      pushCube(opaque, box, texFor('SMART'), sideFaces, style);
      pushChannels(box, sideFaces, style, ch, false);
    } else if (ownType === 'DENSE_COVERED') {
      const style: StdCubeStyle = {
        customUv: straightCableCustomUv(facing, 3, 13),
        uvRotation: straightCableRotation(facing),
      };
      pushCube(opaque, straightCableBox(facing, 3, 13, 0.01), texFor('DENSE_COVERED'), sideFaces, style);
    } else {
      const style = mergeCubeStyle(
        straightDenseSmartStyle(facing),
        { customUv: straightCableCustomUv(facing, 3, 13), uvRotation: straightCableRotation(facing) },
      );
      const box = straightCableBox(facing, 3, 13, 0.01);
      pushCube(opaque, box, texFor('DENSE_SMART'), sideFaces, style);
      pushChannels(box, sideFaces, style, Math.floor((ch + 3) / 4), true);
    }
    return;
  }

  // Core cube: GLASS 4px, COVERED/SMART 6px, DENSE 10px, using AE2's core textures.
  const coreTex = pickCableTexture(
    atlas,
    coreType === 'GLASS' ? 'core/glass' : coreType === 'DENSE' ? 'core/dense_smart' : 'core/covered',
    colorKey,
  );
  if (coreTex) {
    const lo = coreType === 'GLASS' ? 6 : coreType === 'DENSE' ? 3 : 5;
    const hi = coreType === 'GLASS' ? 10 : coreType === 'DENSE' ? 13 : 11;
    pushCube(opaque, [lo, lo, lo, hi, hi, hi], coreTex, undefined);
  }

  // Constrained arms toward attached parts.
  for (const [facing, distance] of attachments) {
    const ch = channelsOn(facing);
    if (ownType === 'GLASS') {
      if (distance < 6) pushCube(opaque, glassArmBox(facing, distance), texFor('GLASS'), undefined);
    } else if (ownType === 'COVERED') {
      if (distance < 5) pushCube(opaque, coveredArmBox(facing, distance), texFor('COVERED'), undefined);
    } else if (ownType === 'SMART') {
      if (distance < 5) emitSmartArm(facing, ownType, false, ch, distance, true);
    }
    // Dense cables intentionally have no constrained arm geometry (same as AE2).
  }

  // In-world connections (arms/collars). The face toward the neighbour is never emitted: it is
  // flush against the adjacent cable/machine and fully occluded.
  for (const [facing, connectionType] of conns) {
    const cableBusAdjacent = adjacent.has(facing);
    const ch = channelsOn(facing);
    if (ownType === 'GLASS') {
      if (connectionType !== 'GLASS' && !cableBusAdjacent) {
        pushCube(opaque, bigCoveredBox(facing), texFor('COVERED'), exceptFaces(facing));
      }
      pushCube(opaque, glassArmBox(facing, 0), texFor('GLASS'), exceptFaces(facing));
    } else if (ownType === 'COVERED') {
      emitCoveredArm(facing, connectionType, cableBusAdjacent);
    } else if (ownType === 'SMART') {
      if (connectionType === 'COVERED' || connectionType === 'GLASS') {
        emitCoveredArm(facing, connectionType, cableBusAdjacent);
      } else {
        emitSmartArm(facing, connectionType, cableBusAdjacent, ch);
      }
    } else if (ownType === 'DENSE_COVERED') {
      emitDenseCoveredArm(facing, connectionType, cableBusAdjacent);
    } else {
      emitDenseSmartArm(facing, connectionType, cableBusAdjacent, ch);
    }
  }
}

function emitPart(
  opaque: CableMeshBuilder,
  overlay: CableMeshBuilder,
  atlas: BlockAtlasIndex,
  face: FaceDirName,
  part: CableBusPartData,
  colorDark: [number, number, number],
  colorMed: [number, number, number],
  colorBright: [number, number, number],
): void {
  const spin = part.spin ?? 0;
  const id = (part.itemId ?? '').toLowerCase();
  const isOnline = part.hasChannel ?? part.online ?? false;
  const statusTex = statusOverlayTex(part);
  const statusCol: [number, number, number] = isOnline ? colorBright : [0.45, 0.45, 0.5];

  if (part.kind === 'panel') {
    // AE2 display_base.json
    opaque.pushBox(atlas, {
      from: [2, 2, 0],
      to: [14, 14, 2],
      faces: {
        north: { tex: 'ae2:part/monitor_front' },
        south: { tex: 'ae2:part/monitor_back' },
        east: { tex: 'ae2:part/monitor_sides' },
        west: { tex: 'ae2:part/monitor_sides' },
        up: { tex: 'ae2:part/monitor_sides' },
        down: { tex: 'ae2:part/monitor_sides' },
      },
    }, face, spin);
    opaque.pushBox(atlas, {
      from: [4, 4, 2],
      to: [12, 12, 3],
      faces: {
        south: { tex: 'ae2:part/monitor_back' },
        east: { tex: 'ae2:part/monitor_sides_status' },
        west: { tex: 'ae2:part/monitor_sides_status' },
        up: { tex: 'ae2:part/monitor_sides_status' },
        down: { tex: 'ae2:part/monitor_sides_status' },
      },
    }, face, spin);
    if (atlas.textures[statusTex]) {
      overlay.pushBox(atlas, {
        from: [4, 4, 2],
        to: [12, 12, 3],
        faces: {
          east: { tex: statusTex, tint: statusCol, fullbright: isOnline },
          west: { tex: statusTex, tint: statusCol, fullbright: isOnline },
          up: { tex: statusTex, tint: statusCol, fullbright: isOnline },
          down: { tex: statusTex, tint: statusCol, fullbright: isOnline },
        },
      }, face, spin);
    }

    const screenTex = pickPanelTextures(atlas, part.itemId);
    const dim = isOnline ? 1.0 : 0.35;
    const layers: Array<{ tex: string | null; col: [number, number, number] }> = [
      { tex: screenTex.dark, col: [colorDark[0] * dim, colorDark[1] * dim, colorDark[2] * dim] },
      { tex: screenTex.medium, col: [colorMed[0] * dim, colorMed[1] * dim, colorMed[2] * dim] },
      { tex: screenTex.bright, col: [colorBright[0] * dim, colorBright[1] * dim, colorBright[2] * dim] },
    ];
    for (const layer of layers) {
      if (!layer.tex) continue;
      overlay.pushBox(atlas, {
        from: [2, 2, 0],
        to: [14, 14, 2],
        faces: {
          north: { tex: layer.tex, tint: layer.col, fullbright: isOnline },
        },
      }, face, spin);
    }
    return;
  }

  if (part.kind === 'plate') {
    let frontTex = 'ae2:part/interface';
    let sidesTex = 'ae2:part/interface_sides';
    let backTex = 'ae2:part/interface_back';
    if (id.includes('ex_pattern_provider')) {
      frontTex = firstAvailableTex(atlas, ['extendedae:part/ex_pattern_provider', 'ae2:part/pattern_provider']) ?? frontTex;
      sidesTex = 'ae2:part/pattern_provider_sides';
      backTex = 'ae2:part/pattern_provider_back';
    } else if (id.includes('pattern_provider')) {
      frontTex = 'ae2:part/pattern_provider';
      sidesTex = 'ae2:part/pattern_provider_sides';
      backTex = 'ae2:part/pattern_provider_back';
    } else if (id.includes('oversize_interface')) {
      frontTex = firstAvailableTex(atlas, ['extendedae:part/oversize_interface', 'ae2:part/interface']) ?? frontTex;
      sidesTex = firstAvailableTex(atlas, ['extendedae:part/oversize_interface_sides', 'ae2:part/interface_sides']) ?? sidesTex;
      backTex = firstAvailableTex(atlas, ['extendedae:part/oversize_interface_back', 'ae2:part/interface_back']) ?? backTex;
    } else if (id.includes('ex_interface')) {
      frontTex = firstAvailableTex(atlas, ['extendedae:part/ex_interface', 'ae2:part/interface']) ?? frontTex;
    } else if (id.includes('annihilation_plane')) {
      frontTex = (isOnline ? firstAvailableTex(atlas, ['ae2:part/annihilation_plane_on', 'ae2:part/annihilation_plane']) : 'ae2:part/annihilation_plane') ?? frontTex;
      sidesTex = 'ae2:part/plane_sides';
      backTex = 'ae2:part/transition_plane_back';
    } else if (id.includes('formation_plane')) {
      frontTex = (isOnline ? firstAvailableTex(atlas, ['ae2:part/formation_plane_on', 'ae2:part/formation_plane']) : 'ae2:part/formation_plane') ?? frontTex;
      sidesTex = 'ae2:part/plane_sides';
      backTex = 'ae2:part/transition_plane_back';
    }

    // AE2 interface_base.json
    opaque.pushBox(atlas, {
      from: [2, 2, 0],
      to: [14, 14, 2],
      faces: {
        north: { tex: frontTex, uv: [2, 2, 14, 14] },
        east: { tex: sidesTex, uv: [14, 2, 16, 14] },
        south: { tex: backTex, uv: [2, 2, 14, 14] },
        west: { tex: sidesTex, uv: [0, 2, 2, 14] },
        up: { tex: sidesTex, uv: [2, 0, 14, 2] },
        down: { tex: sidesTex, uv: [2, 14, 14, 16] },
      },
    }, face, spin);
    opaque.pushBox(atlas, {
      from: [5, 5, 2],
      to: [11, 11, 3],
      faces: {
        east: { tex: 'ae2:part/monitor_sides_status', uv: [13, 5, 14, 11] },
        south: { tex: backTex, uv: [5, 5, 11, 11] },
        west: { tex: 'ae2:part/monitor_sides_status', uv: [2, 5, 3, 11] },
        up: { tex: 'ae2:part/monitor_sides_status', uv: [5, 2, 11, 3] },
        down: { tex: 'ae2:part/monitor_sides_status', uv: [5, 13, 11, 14] },
      },
    }, face, spin);
    if (atlas.textures[statusTex]) {
      overlay.pushBox(atlas, {
        from: [5, 5, 2],
        to: [11, 11, 3],
        faces: {
          east: { tex: statusTex, uv: [13, 5, 14, 11], tint: statusCol, fullbright: isOnline },
          west: { tex: statusTex, uv: [2, 5, 3, 11], tint: statusCol, fullbright: isOnline },
          up: { tex: statusTex, uv: [5, 2, 11, 3], tint: statusCol, fullbright: isOnline },
          down: { tex: statusTex, uv: [5, 13, 11, 14], tint: statusCol, fullbright: isOnline },
        },
      }, face, spin);
    }
    opaque.pushBox(atlas, {
      from: [5, 5, 3],
      to: [11, 11, 4],
      faces: {
        north: { tex: frontTex, uv: [5, 5, 11, 11] },
        east: { tex: sidesTex, uv: [12, 5, 13, 11] },
        south: { tex: backTex, uv: [5, 5, 11, 11] },
        west: { tex: sidesTex, uv: [3, 5, 4, 11] },
        up: { tex: sidesTex, uv: [5, 3, 11, 4] },
        down: { tex: sidesTex, uv: [5, 12, 11, 13] },
      },
    }, face, spin);
    return;
  }

  if (part.kind === 'bus') {
    if (id.includes('storage_bus')) {
      const frontTex = id.includes('mod_storage_bus')
        ? (firstAvailableTex(atlas, ['extendedae:part/mod_storage_bus_base', 'ae2:part/storage_bus']) ?? 'ae2:part/storage_bus')
        : id.includes('tag_storage_bus')
          ? (firstAvailableTex(atlas, ['extendedae:part/tag_storage_bus_base', 'ae2:part/storage_bus']) ?? 'ae2:part/storage_bus')
          : id.includes('precise_storage_bus')
            ? (firstAvailableTex(atlas, ['extendedae:part/precise_storage_bus_base', 'ae2:part/storage_bus']) ?? 'ae2:part/storage_bus')
            : 'ae2:part/storage_bus';
      const sidesTex = 'ae2:part/storage_bus_sides';
      const backTex = 'ae2:part/storage_bus_back';
      // AE2 storage_bus_base.json
      const mkFaces = (includeNorth = true, includeSouth = true) => ({
        ...(includeNorth ? { north: { tex: frontTex } } : {}),
        ...(includeSouth ? { south: { tex: backTex } } : {}),
        east: { tex: sidesTex },
        west: { tex: sidesTex },
        up: { tex: sidesTex },
        down: { tex: sidesTex },
      });
      opaque.pushBox(atlas, { from: [3, 3, 0], to: [13, 13, 1], faces: mkFaces() }, face, spin);
      opaque.pushBox(atlas, { from: [2, 2, 1], to: [14, 14, 2], faces: mkFaces() }, face, spin);
      opaque.pushBox(atlas, { from: [5, 5, 2], to: [11, 11, 3], faces: mkFaces(false, false) }, face, spin);
      opaque.pushBox(atlas, { from: [5, 5, 3], to: [11, 11, 4], faces: mkFaces(false, true) }, face, spin);
      if (atlas.textures[statusTex]) {
        overlay.pushBox(atlas, {
          from: [5, 5, 2],
          to: [11, 11, 3],
          faces: {
            east: { tex: statusTex, tint: statusCol, fullbright: isOnline },
            west: { tex: statusTex, tint: statusCol, fullbright: isOnline },
            up: { tex: statusTex, tint: statusCol, fullbright: isOnline },
            down: { tex: statusTex, tint: statusCol, fullbright: isOnline },
          },
        }, face, spin);
      }
      return;
    }

    const isExport = id.includes('export_bus');
    const frontTex = isExport
      ? (id.includes('ex_export_bus')
          ? (firstAvailableTex(atlas, ['extendedae:part/ex_export_bus', 'ae2:part/export_bus']) ?? 'ae2:part/export_bus')
          : 'ae2:part/export_bus')
      : (id.includes('ex_import_bus')
          ? (firstAvailableTex(atlas, ['extendedae:part/ex_import_bus', 'ae2:part/import_bus']) ?? 'ae2:part/import_bus')
          : 'ae2:part/import_bus');
    const sidesTex = isExport ? 'ae2:part/export_bus_sides' : 'ae2:part/import_bus_sides';
    const backTex = 'ae2:part/monitor_back';

    if (isExport) {
      // AE2 export_bus_base.json
      const mkFaces = () => ({
        north: { tex: frontTex },
        south: { tex: backTex },
        east: { tex: sidesTex },
        west: { tex: sidesTex },
        up: { tex: sidesTex },
        down: { tex: sidesTex },
      });
      opaque.pushBox(atlas, { from: [6, 6, 0], to: [10, 10, 1], faces: mkFaces() }, face, spin);
      opaque.pushBox(atlas, { from: [5, 5, 1], to: [11, 11, 2], faces: mkFaces() }, face, spin);
      opaque.pushBox(atlas, { from: [4, 4, 2], to: [12, 12, 4], faces: mkFaces() }, face, spin);
      opaque.pushBox(atlas, {
        from: [6, 6, 4],
        to: [10, 10, 5],
        faces: {
          south: { tex: backTex },
          east: { tex: 'ae2:part/monitor_sides_status' },
          west: { tex: 'ae2:part/monitor_sides_status' },
          up: { tex: 'ae2:part/monitor_sides_status' },
          down: { tex: 'ae2:part/monitor_sides_status' },
        },
      }, face, spin);
    } else {
      // AE2 import_bus_base.json
      opaque.pushBox(atlas, {
        from: [4, 4, 0],
        to: [12, 12, 2],
        faces: {
          north: { tex: frontTex, uv: [4, 4, 12, 12] },
          east: { tex: sidesTex, uv: [14, 4, 16, 12] },
          south: { tex: sidesTex, uv: [4, 4, 12, 12] },
          west: { tex: sidesTex, uv: [0, 4, 2, 12] },
          up: { tex: sidesTex, uv: [4, 0, 12, 2] },
          down: { tex: sidesTex, uv: [4, 14, 12, 16] },
        },
      }, face, spin);
      opaque.pushBox(atlas, {
        from: [5, 5, 2],
        to: [11, 11, 3],
        faces: {
          north: { tex: frontTex, uv: [5, 5, 11, 11] },
          east: { tex: sidesTex, uv: [13, 5, 14, 11] },
          south: { tex: sidesTex, uv: [5, 5, 11, 11] },
          west: { tex: sidesTex, uv: [2, 5, 3, 11] },
          up: { tex: sidesTex, uv: [5, 2, 11, 3] },
          down: { tex: sidesTex, uv: [5, 13, 11, 14] },
        },
      }, face, spin);
      opaque.pushBox(atlas, {
        from: [6, 6, 3],
        to: [10, 10, 4],
        faces: {
          north: { tex: frontTex, uv: [6, 6, 10, 10] },
          east: { tex: sidesTex, uv: [12, 6, 13, 10] },
          south: { tex: backTex, uv: [6, 6, 10, 10] },
          west: { tex: sidesTex, uv: [3, 6, 4, 10] },
          up: { tex: sidesTex, uv: [6, 3, 10, 4] },
          down: { tex: sidesTex, uv: [6, 12, 10, 13] },
        },
      }, face, spin);
      opaque.pushBox(atlas, {
        from: [6, 6, 4],
        to: [10, 10, 5],
        faces: {
          south: { tex: backTex, uv: [6, 6, 10, 10] },
          east: { tex: 'ae2:part/monitor_sides_status', uv: [11, 6, 12, 10] },
          west: { tex: 'ae2:part/monitor_sides_status', uv: [4, 6, 5, 10] },
          up: { tex: 'ae2:part/monitor_sides_status', uv: [6, 4, 10, 5] },
          down: { tex: 'ae2:part/monitor_sides_status', uv: [6, 11, 10, 12] },
        },
      }, face, spin);
    }
    if (atlas.textures[statusTex]) {
      overlay.pushBox(atlas, {
        from: [6, 6, 4],
        to: [10, 10, 5],
        faces: {
          east: { tex: statusTex, uv: [11, 6, 12, 10], tint: statusCol, fullbright: isOnline },
          west: { tex: statusTex, uv: [4, 6, 5, 10], tint: statusCol, fullbright: isOnline },
          up: { tex: statusTex, uv: [6, 4, 10, 5], tint: statusCol, fullbright: isOnline },
          down: { tex: statusTex, uv: [6, 11, 10, 12], tint: statusCol, fullbright: isOnline },
        },
      }, face, spin);
    }
    return;
  }

  if (part.kind === 'p2p') {
    let typeTex = 'ae2:part/p2p_tunnel_me';
    if (id.includes('fe') || id.includes('energy')) typeTex = 'ae2:part/p2p_tunnel_energy';
    else if (id.includes('fluid')) typeTex = 'ae2:part/p2p_tunnel_fluid';
    else if (id.includes('item')) typeTex = 'ae2:part/p2p_tunnel_item';
    else if (id.includes('redstone')) typeTex = 'ae2:part/p2p_tunnel_redstone';
    else if (id.includes('light')) typeTex = 'ae2:part/p2p_tunnel_light';

    const front = 'ae2:part/p2p_tunnel_front';
    const sides = 'ae2:part/p2p_tunnel_sides';
    const back = 'ae2:part/p2p_tunnel_back';
    const back2 = 'ae2:part/p2p_tunnel_back2';
    // AE2 p2p_tunnel_base.json
    opaque.pushBox(atlas, {
      from: [4, 4, 0],
      to: [12, 12, 2],
      faces: { north: { tex: typeTex, uv: [4, 4, 12, 12] } },
    }, face, spin);
    opaque.pushBox(atlas, {
      from: [2, 2, 1],
      to: [14, 14, 2],
      faces: {
        north: { tex: front, uv: [2, 2, 14, 14] },
        east: { tex: sides, uv: [14, 2, 15, 14] },
        south: { tex: back, uv: [2, 2, 14, 14] },
        west: { tex: sides, uv: [1, 2, 2, 14] },
        up: { tex: sides, uv: [2, 1, 14, 2] },
        down: { tex: sides, uv: [2, 14, 14, 15] },
      },
    }, face, spin);
    opaque.pushBox(atlas, {
      from: [2, 12, 0],
      to: [14, 14, 1],
      faces: {
        north: { tex: front, uv: [2, 2, 14, 4] },
        east: { tex: sides, uv: [15, 2, 16, 4] },
        south: { tex: back, uv: [2, 2, 14, 4] },
        west: { tex: sides, uv: [0, 2, 1, 4] },
        up: { tex: sides, uv: [2, 0, 14, 1] },
        down: { tex: sides, uv: [2, 15, 14, 16] },
      },
    }, face, spin);
    opaque.pushBox(atlas, {
      from: [2, 2, 0],
      to: [14, 4, 1],
      faces: {
        north: { tex: front, uv: [2, 12, 14, 14] },
        east: { tex: sides, uv: [15, 12, 16, 14] },
        south: { tex: back, uv: [2, 12, 14, 14] },
        west: { tex: sides, uv: [0, 12, 1, 14] },
        up: { tex: sides, uv: [2, 0, 14, 1] },
        down: { tex: sides, uv: [2, 15, 14, 16] },
      },
    }, face, spin);
    opaque.pushBox(atlas, {
      from: [12, 4, 0],
      to: [14, 12, 1],
      faces: {
        north: { tex: front, uv: [2, 4, 4, 12] },
        east: { tex: sides, uv: [15, 4, 16, 12] },
        south: { tex: back, uv: [12, 4, 14, 12] },
        west: { tex: sides, uv: [0, 4, 1, 12] },
        up: { tex: sides, uv: [12, 0, 14, 1] },
        down: { tex: sides, uv: [12, 15, 14, 16] },
      },
    }, face, spin);
    opaque.pushBox(atlas, {
      from: [2, 4, 0],
      to: [4, 12, 1],
      faces: {
        north: { tex: front, uv: [12, 4, 14, 12] },
        east: { tex: sides, uv: [15, 4, 16, 12] },
        south: { tex: back, uv: [2, 4, 4, 12] },
        west: { tex: sides, uv: [0, 4, 1, 12] },
        up: { tex: sides, uv: [2, 0, 4, 1] },
        down: { tex: sides, uv: [2, 15, 4, 16] },
      },
    }, face, spin);
    opaque.pushBox(atlas, {
      from: [2, 2, 2],
      to: [14, 14, 3],
      faces: {
        east: { tex: back, uv: [13, 2, 14, 14] },
        south: { tex: back, uv: [2, 2, 14, 14] },
        west: { tex: back, uv: [2, 2, 3, 14] },
        up: { tex: back, uv: [2, 2, 14, 3] },
        down: { tex: back, uv: [2, 13, 14, 14] },
      },
    }, face, spin);
    opaque.pushBox(atlas, {
      from: [5, 5, 3],
      to: [11, 11, 4],
      faces: {
        east: { tex: back2, uv: [10, 5, 11, 11] },
        south: { tex: back2, uv: [5, 5, 11, 11] },
        west: { tex: back2, uv: [5, 5, 6, 11] },
        up: { tex: back2, uv: [5, 5, 11, 6] },
        down: { tex: back2, uv: [5, 10, 11, 11] },
      },
    }, face, spin);
    if (isOnline && atlas.textures['ae2:part/p2p_tunnel_light']) {
      overlay.pushBox(atlas, {
        from: [2, 2, 0],
        to: [14, 14, 1],
        faces: {
          north: { tex: 'ae2:part/p2p_tunnel_light', uv: [2, 2, 14, 14], tint: colorBright, fullbright: true },
        },
      }, face, spin);
    }
    return;
  }

  // Quartz fiber / cable anchor
  if (id.includes('anchor')) {
    opaque.pushBox(atlas, {
      from: [7, 7, 0],
      to: [9, 9, 6],
      faces: {
        north: { tex: 'ae2:part/cable_anchor', uv: [6, 0, 8, 2] },
        east: { tex: 'ae2:part/cable_anchor', uv: [0, 4, 6, 6] },
        south: { tex: 'ae2:part/cable_anchor', uv: [6, 2, 8, 4] },
        west: { tex: 'ae2:part/cable_anchor', uv: [0, 0, 6, 2] },
        up: { tex: 'ae2:part/cable_anchor', uv: [0, 2, 6, 4], rot: 90 },
        down: { tex: 'ae2:part/cable_anchor', uv: [0, 6, 6, 8], rot: 90 },
      },
    }, face, spin);
  } else {
    opaque.pushBox(atlas, {
      from: [6, 6, 0],
      to: [10, 10, 6],
      faces: {
        north: { tex: 'ae2:part/quartz_fiber', uv: [6, 6, 10, 10] },
        south: { tex: 'ae2:part/quartz_fiber', uv: [6, 6, 10, 10] },
        east: { tex: 'ae2:part/quartz_fiber', uv: [10, 6, 16, 10] },
        west: { tex: 'ae2:part/quartz_fiber', uv: [10, 6, 16, 10] },
        up: { tex: 'ae2:part/quartz_fiber', uv: [6, 0, 10, 6] },
        down: { tex: 'ae2:part/quartz_fiber', uv: [6, 10, 10, 16] },
      },
    }, face, spin);
  }
}

/**
 * 3D dynamic renderer for AE2 multipart `ae2:cable_bus` blocks using authentic
 * atlas-baked AE2 textures, smart/dense channel lights, and real part geometries.
 */
export class Ae2CableBusInstance {
  readonly group = new THREE.Group();
  private lastSig = '';
  private geoms: THREE.BufferGeometry[] = [];
  private fallbackMats: THREE.Material[] = [];
  private disposed = false;

  constructor(
    wx: number,
    wy: number,
    wz: number,
    extra?: CableBusExtraData,
    atlasTexture?: THREE.Texture | null,
  ) {
    this.group.position.set(wx + 0.5, wy + 0.5, wz + 0.5);
    this.rebuild(extra, atlasTexture ?? null);
  }

  private trackGeom<T extends THREE.BufferGeometry>(g: T): T {
    this.geoms.push(g);
    return g;
  }

  private trackFallbackMat<T extends THREE.Material>(m: T): T {
    this.fallbackMats.push(m);
    return m;
  }

  private clearChildren(): void {
    while (this.group.children.length > 0) {
      this.group.remove(this.group.children[0]);
    }
    for (const g of this.geoms) g.dispose();
    for (const m of this.fallbackMats) m.dispose();
    this.geoms = [];
    this.fallbackMats = [];
  }

  updateExtra(extra?: CableBusExtraData, atlasTexture?: THREE.Texture | null): void {
    const atlas = clientAssets.blockAtlas;
    const hasPartTex = Boolean(atlasTexture && atlas?.textures['ae2:part/cable/glass/transparent']);
    const sig = `${hasPartTex ? 1 : 0}|${JSON.stringify(extra ?? null)}`;
    if (sig === this.lastSig) return;
    this.lastSig = sig;
    this.rebuild(extra, atlasTexture ?? null);
  }

  private rebuild(extra: CableBusExtraData | undefined, atlasTexture: THREE.Texture | null): void {
    if (this.disposed) return;
    this.clearChildren();

    const atlas = clientAssets.blockAtlas;
    const variant = resolveCableVariant(extra);
    const colorKey = resolveColorKey(extra);
    const palette = AE_COLOR_DEFAULTS[colorKey] ?? AE_COLOR_DEFAULTS.transparent;
    const colorDark = parseHexRgb(extra?.colorDarkHex, parseHexRgb(palette.dark, [0.2, 0.14, 0.32]));
    const colorMed = parseHexRgb(extra?.colorHex, parseHexRgb(palette.medium, [0.55, 0.42, 0.84]));
    const colorBright = parseHexRgb(extra?.colorBrightHex, parseHexRgb(palette.bright, [0.85, 0.72, 1.0]));

    const cableTexKey = `ae2:part/cable/${variant}/${colorKey}`;
    const hasAtlasTex = Boolean(
      atlasTexture &&
      atlas &&
      (atlas.textures[cableTexKey] || atlas.textures[`ae2:part/cable/${variant}/transparent`] || atlas.textures['ae2:part/cable/glass/transparent']),
    );

    if (!hasAtlasTex || !atlasTexture || !atlas) {
      this.rebuildFallback(extra, variant, colorMed);
      return;
    }

    const opaque = new CableMeshBuilder();
    const overlay = new CableMeshBuilder();
    const hasCenterCable = Boolean(extra?.cableItem || extra?.cableType || (extra?.connections?.length ?? 0) > 0);
    if (hasCenterCable) {
      emitOfficialCable(opaque, overlay, atlas, extra, variant, colorKey, colorDark, colorBright);
    }
    const parts = extra?.parts ?? {};

    // Attached face parts
    for (const [rawFace, part] of Object.entries(parts)) {
      const face = asDirName(rawFace);
      if (!face) continue;
      emitPart(opaque, overlay, atlas, face, part, colorDark, colorMed, colorBright);
    }

    const mats = getSharedMaterials(atlasTexture);
    if (opaque.hasGeometry()) {
      const mesh = new THREE.Mesh(this.trackGeom(opaque.toGeometry()), mats.opaque);
      this.group.add(mesh);
    }
    if (overlay.hasGeometry()) {
      const mesh = new THREE.Mesh(this.trackGeom(overlay.toGeometry()), mats.overlay);
      mesh.renderOrder = 1;
      this.group.add(mesh);
    }
  }

  private rebuildFallback(
    extra: CableBusExtraData | undefined,
    variant: CableVariant,
    colorMed: [number, number, number],
  ): void {
    const isDense = variant === 'dense_covered' || variant === 'dense_smart';
    const isCovered = variant !== 'glass';
    const thick = isDense ? 10 / 16 : isCovered ? 6 / 16 : 4 / 16;
    const cableColor = new THREE.Color(colorMed[0], colorMed[1], colorMed[2]);
    const cableMat = this.trackFallbackMat(
      new THREE.MeshBasicMaterial({ color: cableColor }),
    );
    const parts = extra?.parts ?? {};
    const conns = new Set<FaceDirName>();
    for (const d of extra?.connections ?? []) {
      const dn = asDirName(d);
      if (dn) conns.add(dn);
    }
    for (const d of Object.keys(parts)) {
      const dn = asDirName(d);
      if (dn) conns.add(dn);
    }

    const hub = new THREE.Mesh(this.trackGeom(new THREE.BoxGeometry(thick, thick, thick)), cableMat);
    this.group.add(hub);

    const armLen = (1 - thick) * 0.5;
    for (const dir of conns) {
      const vx = dir === 'east' ? 1 : dir === 'west' ? -1 : 0;
      const vy = dir === 'up' ? 1 : dir === 'down' ? -1 : 0;
      const vz = dir === 'south' ? 1 : dir === 'north' ? -1 : 0;
      const gx = vx !== 0 ? armLen : thick * 0.72;
      const gy = vy !== 0 ? armLen : thick * 0.72;
      const gz = vz !== 0 ? armLen : thick * 0.72;
      const arm = new THREE.Mesh(this.trackGeom(new THREE.BoxGeometry(gx, gy, gz)), cableMat);
      arm.position.set(
        vx * (thick * 0.5 + armLen * 0.5),
        vy * (thick * 0.5 + armLen * 0.5),
        vz * (thick * 0.5 + armLen * 0.5),
      );
      this.group.add(arm);
    }

    // Minimal sprite-sheet fallback for unknown/pre-atlas part rendering (no missing getItemIconUrl call)
    const housingMat = this.trackFallbackMat(new THREE.MeshBasicMaterial({ color: 0x334155 }));
    for (const [rawFace, part] of Object.entries(parts)) {
      const face = asDirName(rawFace);
      if (!face) continue;
      const sprite = clientAssets.getIconSprite(part.itemId);
      void sprite;
      const vx = face === 'east' ? 1 : face === 'west' ? -1 : 0;
      const vy = face === 'up' ? 1 : face === 'down' ? -1 : 0;
      const vz = face === 'south' ? 1 : face === 'north' ? -1 : 0;
      const plate = new THREE.Mesh(
        this.trackGeom(new THREE.BoxGeometry(vx ? 0.14 : 0.75, vy ? 0.14 : 0.75, vz ? 0.14 : 0.75)),
        housingMat,
      );
      plate.position.set(vx * 0.43, vy * 0.43, vz * 0.43);
      this.group.add(plate);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.clearChildren();
  }
}
