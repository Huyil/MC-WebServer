import * as THREE from 'three';
import type { BlockStateInfo, WorldSnapshot } from '@wmp/protocol';
import {
  clientAssets,
  type BakedElement,
  type BlockAtlasIndex,
  type BlockModelRef,
  type BlockStateModels,
  type ModelFaceDir,
  type MultipartWhen,
} from '../lib/assets';
import { isCreateKineticBlock } from './CreateKinetic3D';
import { getCreateFluidPipeAttachments, isCreateFluidPipeBlock } from './CreateFluidPipe';

type FaceDir = 'top' | 'bottom' | 'north' | 'south' | 'east' | 'west';

interface FaceDef {
  delta: [number, number, number];
  verts: [number, number, number][];
  uv: [number, number][];
  shade: number;
  aoU: [number, number, number];
  aoV: [number, number, number];
}

const FACES: Record<FaceDir, FaceDef> = {
  top: {
    delta: [0, 1, 0],
    verts: [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]],
    uv: [[0, 0], [0, 1], [1, 1], [1, 0]],
    shade: 1.0,
    aoU: [1, 0, 0],
    aoV: [0, 0, 1],
  },
  bottom: {
    delta: [0, -1, 0],
    verts: [[0, 0, 1], [0, 0, 0], [1, 0, 0], [1, 0, 1]],
    uv: [[0, 1], [1, 1], [1, 0], [0, 0]],
    shade: 0.52,
    aoU: [1, 0, 0],
    aoV: [0, 0, 1],
  },
  south: {
    delta: [0, 0, 1],
    verts: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]],
    uv: [[0, 1], [1, 1], [1, 0], [0, 0]],
    shade: 0.84,
    aoU: [1, 0, 0],
    aoV: [0, 1, 0],
  },
  north: {
    delta: [0, 0, -1],
    verts: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]],
    uv: [[0, 1], [1, 1], [1, 0], [0, 0]],
    shade: 0.84,
    aoU: [1, 0, 0],
    aoV: [0, 1, 0],
  },
  east: {
    delta: [1, 0, 0],
    verts: [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]],
    uv: [[0, 1], [1, 1], [1, 0], [0, 0]],
    shade: 0.72,
    aoU: [0, 0, 1],
    aoV: [0, 1, 0],
  },
  west: {
    delta: [-1, 0, 0],
    verts: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]],
    uv: [[0, 1], [1, 1], [1, 0], [0, 0]],
    shade: 0.72,
    aoU: [0, 0, 1],
    aoV: [0, 1, 0],
  },
};

const FACE_LIST: FaceDir[] = ['top', 'bottom', 'north', 'south', 'east', 'west'];

function isInvisibleState(id: string, props?: Record<string, string>): boolean {
  if (isAir(id)) return true;
  // Oritech MachineCoreBlock (machine_core_1..7) returns RenderShape.INVISIBLE when used=true
  // inside an assembled multiblock so only the controller's GeckoLib 3D machine model is visible.
  if (id.startsWith('oritech:machine_core') && props?.used === 'true') return true;
  return false;
}
function isAir(id: string): boolean {
  return (
    id === 'minecraft:air' ||
    id === 'minecraft:cave_air' ||
    id === 'minecraft:void_air' ||
    id === 'minecraft:light' ||
    id === 'minecraft:structure_void' ||
    id === 'minecraft:barrier' ||
    id === 'oritech:machine_core_hidden' ||
    id === 'create:water_wheel_structure' ||
    id === 'create:crushing_wheel_controller' ||
    id === 'mekanism:bounding_block' ||
    id === 'mekanism:advanced_bounding_block'
  );
}

function isTranslucent(id: string): boolean {
  return (
    id === 'minecraft:water' ||
    id === 'minecraft:ice' ||
    id === 'minecraft:frosted_ice' ||
    id.includes('glass') ||
    id.includes('slime_block')
  );
}

function isInherentlyWaterlogged(id: string): boolean {
  return (
    id === 'minecraft:seagrass' ||
    id === 'minecraft:tall_seagrass' ||
    id === 'minecraft:kelp' ||
    id === 'minecraft:kelp_plant'
  );
}

function hasWater(st: BlockStateInfo | null): boolean {
  if (!st) return false;
  return st.id === 'minecraft:water' || Boolean(st.waterlogged) || isInherentlyWaterlogged(st.id);
}

function hasLava(st: BlockStateInfo | null): boolean {
  return st?.id === 'minecraft:lava';
}

function getFluidHeight(
  st: BlockStateInfo | null,
  above: BlockStateInfo | null,
  kind: 'water' | 'lava',
): number {
  const isSame = kind === 'water' ? hasWater(st) : hasLava(st);
  if (!isSame || !st) return 0;
  const aboveSame = kind === 'water' ? hasWater(above) : hasLava(above);
  if (aboveSame) return 1.0;

  const isPureFluid = st.id === (kind === 'water' ? 'minecraft:water' : 'minecraft:lava');
  const rawLevel = isPureFluid ? Number.parseInt(st.props?.level ?? '0', 10) : 0;
  const level = Number.isFinite(rawLevel) ? rawLevel : 0;
  if (level >= 8) return 1.0;
  if (level <= 0) return 0.88;
  return Math.max(0.125, (8 - level) / 9);
}

function isCrossBlock(id: string, shape?: string): boolean {
  if (shape === 'cross') return true;
  if (id === 'minecraft:grass_block' || id.includes('packed_mud') || id.includes('mud_bricks')) return false;
  return (
    id === 'minecraft:short_grass' ||
    id === 'minecraft:tall_grass' ||
    id === 'minecraft:seagrass' ||
    id === 'minecraft:tall_seagrass' ||
    id === 'minecraft:kelp' ||
    id === 'minecraft:kelp_plant' ||
    id === 'minecraft:fern' ||
    id === 'minecraft:large_fern' ||
    id === 'minecraft:dead_bush' ||
    id === 'minecraft:sugar_cane' ||
    id.includes('sapling') ||
    id.includes('flower') ||
    id.includes('poppy') ||
    id.includes('dandelion') ||
    id.includes('tulip') ||
    id.includes('orchid') ||
    id.includes('allium') ||
    id.includes('bluet') ||
    id.includes('daisy') ||
    id.includes('cornflower') ||
    id.includes('lily') ||
    id.includes('rose') ||
    id.includes('peony') ||
    id.includes('lilac') ||
    id.includes('mushroom') ||
    id.includes('azalea')
  );
}

function isLantern(id: string): boolean {
  return id.includes('lantern') && !id.includes('sea_lantern') && !id.includes('jack_o_lantern');
}

function isNonOccludingBlockId(id: string, props?: Record<string, string>): boolean {
  return (
    id.includes('leaves') ||
    id.includes('glass') ||
    id.includes('spawner') ||
    id.includes('grate') ||
    id.includes('beacon') ||
    id.includes('slime_block') ||
    id.includes('honey_block') ||
    id.includes('scaffolding') ||
    id.includes('mangrove_roots') ||
    id.includes('vault') ||
    id.includes('cobweb') ||
    id.includes('torch') ||
    id.includes('fence') ||
    (id.includes('slab') && props?.type !== 'double') ||
    id.includes('stairs') ||
    id.includes('carpet') ||
    id.includes('cable') ||
    id.includes('pipe') ||
    id.includes('vine') ||
    id.includes('roots') ||
    id.includes('chain') ||
    id.includes('bars') ||
    id.includes('door') ||
    id.includes('trapdoor') ||
    id.includes('wall')
  );
}

function isCutoutOrNonSolid(
  id: string,
  shape?: string,
  isFullOpaqueModelFn?: (id: string) => boolean,
  props?: Record<string, string>,
): boolean {
  if (isInvisibleState(id, props) || isTranslucent(id) || id === 'minecraft:lava' || isCrossBlock(id, shape) || isLantern(id)) return true;
  if (clientAssets.hasGeckoModel(id)) return true;
  if (isCreateKineticBlock(id) || clientAssets.hasObjModel(id) || id === 'create:belt') return true;
  if (shape && shape !== 'cube') return true;
  if (isNonOccludingBlockId(id, props)) return true;
  if (isFullOpaqueModelFn && isFullOpaqueModelFn(id)) return false;
  if (clientAssets.blockModels?.states[id]) return true;
  return false;
}

function getBiomeTint(id: string, face: FaceDir): [number, number, number] {
  if (id === 'minecraft:grass_block' && face === 'top') return [0.49, 0.78, 0.34];
  if (id.includes('leaves')) return [0.38, 0.68, 0.24];
  if (
    id === 'minecraft:short_grass' ||
    id === 'minecraft:tall_grass' ||
    id === 'minecraft:fern' ||
    id === 'minecraft:large_fern'
  ) {
    return [0.48, 0.76, 0.32];
  }
  if (id === 'minecraft:seagrass' || id === 'minecraft:tall_seagrass' || id === 'minecraft:kelp') {
    return [0.34, 0.66, 0.42];
  }
  if (id === 'minecraft:water') return [0.24, 0.48, 0.92];
  return [1, 1, 1];
}

function getTintColorForModel(id: string): [number, number, number] {
  if (id === 'minecraft:water') return [0.24, 0.48, 0.92];
  if (id.includes('leaves')) return [0.38, 0.68, 0.24];
  if (id === 'minecraft:seagrass' || id === 'minecraft:tall_seagrass' || id === 'minecraft:kelp') {
    return [0.34, 0.66, 0.42];
  }
  return [0.49, 0.78, 0.34];
}

function hashColor(id: string): [number, number, number] {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const c = new THREE.Color().setHSL(((h >>> 0) % 360) / 360, 0.42, 0.52);
  return [c.r, c.g, c.b];
}

interface TexAtlasRect {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
  wPx: number;
  hPx: number;
}

function insetFullTileRect(rect: TexAtlasRect, epsPx = 0.03): { u0: number; v0: number; u1: number; v1: number } {
  const padU = rect.wPx > 0 ? Math.min(0.05, epsPx / rect.wPx) * (rect.u1 - rect.u0) : 0;
  const padV = rect.hPx > 0 ? Math.min(0.05, epsPx / rect.hPx) * (rect.v1 - rect.v0) : 0;
  return {
    u0: rect.u0 + padU,
    v0: rect.v0 + padV,
    u1: rect.u1 - padU,
    v1: rect.v1 - padV,
  };
}

function lookupTexRectByKey(
  atlas: BlockAtlasIndex | null,
  texKey: string,
): TexAtlasRect | null {
  if (!atlas) return null;
  let rect = atlas.textures[texKey];
  if (!rect) {
    // Models that reference a vanilla texture without a namespace (e.g. "block/spruce_log_top",
    // used by Create's mixer interior) get baked under the owning mod's namespace
    // ("create:block/spruce_log_top") while the atlas stores the vanilla key
    // ("minecraft:block/spruce_log_top"). Fall back to the namespaced copies so those faces keep
    // their real texture instead of dropping into the untextured `unknown` bucket.
    const colon = texKey.indexOf(':');
    const path = colon >= 0 ? texKey.slice(colon + 1) : texKey;
    rect = atlas.textures[`minecraft:${path}`] ?? atlas.textures[`create:${path}`] ?? atlas.textures[path];
  }
  if (!rect) return null;
  return {
    u0: rect.u,
    v0: 1 - (rect.v + rect.h),
    u1: rect.u + rect.w,
    v1: 1 - rect.v,
    wPx: rect.w * atlas.width,
    hPx: rect.h * atlas.height,
  };
}

function lookupAtlasRect(
  atlas: BlockAtlasIndex | null,
  blockId: string,
  face: FaceDir,
  facing?: string,
): { u0: number; v0: number; u1: number; v1: number } | null {
  if (!atlas) return null;
  const faces = clientAssets.blockFaces[blockId];
  const [ns, name] = blockId.split(':');
  const cands: string[] = [];
  const frontFace = facing === 'south' || facing === 'east' || facing === 'west' || facing === 'north' ? facing : 'north';

  if (faces) {
    const f = face === 'top' ? faces.top : face === 'bottom' ? faces.bottom : faces.side;
    if (f) cands.push(f);
    if (faces.side) cands.push(faces.side);
    if (faces.top) cands.push(faces.top);
  }
  if (ns && name) {
    if (blockId === 'minecraft:water') cands.push('minecraft:block/water_still');
    else if (blockId === 'minecraft:lava') cands.push('minecraft:block/lava_still');
    if (face === 'top') cands.push(`${ns}:block/${name}_top`, `${ns}:block/${name}_end`);
    else if (face === 'bottom') cands.push(`${ns}:block/${name}_bottom`, `${ns}:block/${name}_end`);
    else if (face === frontFace) cands.push(`${ns}:block/${name}_front`, `${ns}:block/${name}_side`);
    else cands.push(`${ns}:block/${name}_side`);
    cands.push(`${ns}:block/${name}`);
  }

  for (const key of cands) {
    const r = lookupTexRectByKey(atlas, key);
    if (r) return insetFullTileRect(r);
  }
  return null;
}

class GeomBuilder {
  positions: number[] = [];
  normals: number[] = [];
  uvs: number[] = [];
  uvBounds: number[] = [];
  colors: number[] = [];
  indices: number[] = [];
  private readonly storeNormals: boolean;
  private readonly storeUvBounds: boolean;

  constructor(storeNormals = true, storeUvBounds = false) {
    this.storeNormals = storeNormals;
    this.storeUvBounds = storeUvBounds;
  }

  pushQuad(
    v0: [number, number, number],
    v1: [number, number, number],
    v2: [number, number, number],
    v3: [number, number, number],
    normal: [number, number, number],
    uv0: [number, number],
    uv1: [number, number],
    uv2: [number, number],
    uv3: [number, number],
    c0: [number, number, number],
    c1: [number, number, number],
    c2: [number, number, number],
    c3: [number, number, number],
    flipDiag = false,
    explicitUvBounds?: [number, number, number, number],
  ) {
    const pos = this.positions;
    const base = pos.length / 3;
    pos.push(
      v0[0], v0[1], v0[2],
      v1[0], v1[1], v1[2],
      v2[0], v2[1], v2[2],
      v3[0], v3[1], v3[2],
    );
    if (this.storeNormals) {
      const nx = normal[0], ny = normal[1], nz = normal[2];
      this.normals.push(nx, ny, nz, nx, ny, nz, nx, ny, nz, nx, ny, nz);
    }
    this.uvs.push(uv0[0], uv0[1], uv1[0], uv1[1], uv2[0], uv2[1], uv3[0], uv3[1]);
    if (this.storeUvBounds) {
      let b0: number, b1: number, b2: number, b3: number;
      if (explicitUvBounds) {
        b0 = explicitUvBounds[0];
        b1 = explicitUvBounds[1];
        b2 = explicitUvBounds[2];
        b3 = explicitUvBounds[3];
      } else {
        b0 = Math.min(uv0[0], uv1[0], uv2[0], uv3[0]);
        b1 = Math.min(uv0[1], uv1[1], uv2[1], uv3[1]);
        b2 = Math.max(uv0[0], uv1[0], uv2[0], uv3[0]);
        b3 = Math.max(uv0[1], uv1[1], uv2[1], uv3[1]);
      }
      this.uvBounds.push(b0, b1, b2, b3, b0, b1, b2, b3, b0, b1, b2, b3, b0, b1, b2, b3);
    }
    this.colors.push(
      c0[0], c0[1], c0[2],
      c1[0], c1[1], c1[2],
      c2[0], c2[1], c2[2],
      c3[0], c3[1], c3[2],
    );
    if (flipDiag) {
      this.indices.push(base, base + 1, base + 3, base + 1, base + 2, base + 3);
    } else {
      this.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }

  pushSubBox(
    wx: number,
    wy: number,
    wz: number,
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    rect: { u0: number; v0: number; u1: number; v1: number } | null,
    tint: [number, number, number],
  ) {
    const u0 = rect?.u0 ?? 0, v0 = rect?.v0 ?? 0, u1 = rect?.u1 ?? 1, v1 = rect?.v1 ?? 1;
    for (const face of FACE_LIST) {
      const def = FACES[face];
      const verts: [number, number, number][] = [];
      const uvs: [number, number][] = [];
      const col: [number, number, number] = [tint[0] * def.shade, tint[1] * def.shade, tint[2] * def.shade];
      for (let vi = 0; vi < 4; vi++) {
        const [vx, vy, vz] = def.verts[vi];
        verts.push([wx + (vx === 0 ? x0 : x1), wy + (vy === 0 ? y0 : y1), wz + (vz === 0 ? z0 : z1)]);
        const [tu, tv] = def.uv[vi];
        uvs.push([tu === 0 ? u0 : u1, tv === 0 ? v1 : v0]);
      }
      this.pushQuad(verts[0], verts[1], verts[2], verts[3], def.delta, uvs[0], uvs[1], uvs[2], uvs[3], col, col, col, col);
    }
  }

  toGeometry(): THREE.BufferGeometry {
    const geom = new THREE.BufferGeometry();
    const vertCount = this.positions.length / 3;
    geom.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    if (this.storeNormals && this.normals.length === this.positions.length) {
      geom.setAttribute('normal', new THREE.Float32BufferAttribute(this.normals, 3));
    }
    geom.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2));
    if (this.storeUvBounds && this.uvBounds.length === vertCount * 4) {
      geom.setAttribute('aUvBounds', new THREE.Float32BufferAttribute(this.uvBounds, 4));
    }
    geom.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
    if (vertCount <= 65535) {
      geom.setIndex(new THREE.Uint16BufferAttribute(this.indices, 1));
    } else {
      geom.setIndex(new THREE.Uint32BufferAttribute(this.indices, 1));
    }
    geom.computeBoundingSphere();
    return geom;
  }
}

// --- Vanilla Minecraft BlockModel + BlockState Spec Helpers ---

function exactCosSinDeg(angleDeg: number): [number, number] {
  const norm = ((angleDeg % 360) + 360) % 360;
  if (norm === 0) return [1, 0];
  if (norm === 90) return [0, 1];
  if (norm === 180) return [-1, 0];
  if (norm === 270) return [0, -1];
  const rad = (angleDeg * Math.PI) / 180;
  return [Math.cos(rad), Math.sin(rad)];
}

function snapBlockCoord(v: number): number {
  if (Math.abs(v) < 1e-5) return 0;
  if (Math.abs(v - 16) < 1e-5) return 16;
  return v;
}

function rotatePointAxis(
  p: [number, number, number],
  origin: [number, number, number],
  axis: 'x' | 'y' | 'z',
  angleDeg: number,
  rescale: boolean,
): [number, number, number] {
  const [c, s] = exactCosSinDeg(angleDeg);
  let x = p[0] - origin[0];
  let y = p[1] - origin[1];
  let z = p[2] - origin[2];

  if (axis === 'x') {
    const ny = y * c - z * s;
    const nz = y * s + z * c;
    y = ny;
    z = nz;
    if (rescale) {
      const k = 1 / Math.max(0.001, Math.abs(c));
      y *= k;
      z *= k;
    }
  } else if (axis === 'y') {
    const nx = x * c + z * s;
    const nz = -x * s + z * c;
    x = nx;
    z = nz;
    if (rescale) {
      const k = 1 / Math.max(0.001, Math.abs(c));
      x *= k;
      z *= k;
    }
  } else {
    const nx = x * c - y * s;
    const ny = x * s + y * c;
    x = nx;
    y = ny;
    if (rescale) {
      const k = 1 / Math.max(0.001, Math.abs(c));
      x *= k;
      y *= k;
    }
  }
  return [x + origin[0], y + origin[1], z + origin[2]];
}

function rotateNormalBlockState(n: [number, number, number], rotX: number, rotY: number): [number, number, number] {
  let [x, y, z] = n;
  if (rotX) {
    const [c, s] = exactCosSinDeg(-rotX);
    const ny = y * c - z * s;
    const nz = y * s + z * c;
    y = ny; z = nz;
  }
  if (rotY) {
    const [c, s] = exactCosSinDeg(-rotY);
    const nx = x * c + z * s;
    const nz = -x * s + z * c;
    x = nx; z = nz;
  }
  return [x, y, z];
}

// Vanilla FaceBakery.calculateFacing picks the nearest axis (ties resolved in Direction enum
// order DOWN, UP, NORTH, SOUTH, WEST, EAST); the diffuse-light shade follows that direction.
const SHADE_AXES: Array<[[number, number, number], number]> = [
  [[0, -1, 0], 0.52],
  [[0, 1, 0], 1.0],
  [[0, 0, -1], 0.84],
  [[0, 0, 1], 0.84],
  [[-1, 0, 0], 0.72],
  [[1, 0, 0], 0.72],
];

function shadeFromNormal(n: [number, number, number]): number {
  let shade = 1.0;
  let bestDot = 0;
  for (const [axis, s] of SHADE_AXES) {
    const d = n[0] * axis[0] + n[1] * axis[1] + n[2] * axis[2];
    if (d >= 0 && d > bestDot) {
      bestDot = d;
      shade = s;
    }
  }
  return shade;
}

function matchPropsClause(clause: Record<string, string>, props: Record<string, string> | undefined): boolean {
  for (const [k, expected] of Object.entries(clause)) {
    const actual = props?.[k];
    if (actual === undefined) return false;
    if (expected.includes('|')) {
      if (!expected.split('|').includes(actual)) return false;
    } else if (actual !== expected) {
      return false;
    }
  }
  return true;
}

function matchWhenClause(when: MultipartWhen, props: Record<string, string> | undefined): boolean {
  if ('OR' in when && Array.isArray(when.OR)) {
    return when.OR.some((c) => matchWhenClause(c, props));
  }
  if ('AND' in when && Array.isArray(when.AND)) {
    return when.AND.every((c) => matchWhenClause(c, props));
  }
  return matchPropsClause(when as Record<string, string>, props);
}

function resolveBlockStateRefs(
  stateDef: BlockStateModels,
  props: Record<string, string> | undefined,
): BlockModelRef[] {
  if (stateDef.multipart) {
    const refs: BlockModelRef[] = [];
    for (const rule of stateDef.multipart) {
      if (!rule.when || matchWhenClause(rule.when, props)) {
        refs.push(...rule.apply);
      }
    }
    return refs;
  }

  if (stateDef.variants) {
    const exactEmpty = stateDef.variants[''];
    const defaultState = !props || Object.keys(props).length === 0;
    if (exactEmpty && defaultState) return exactEmpty;

    // Missing state props must not pick an arbitrary rotated variant (e.g. the arcane
    // pedestal's first variant is facing=east with x/y rotations): prefer unrotated refs on ties.
    // Only applies to the default-state case; provided props keep the original first-match order.
    const rotationPenalty = (refs: BlockModelRef[]): number => (refs.some((r) => r.x || r.y) ? 1 : 0);
    let bestScore = -1;
    let bestPenalty = 2;
    let bestRefs: BlockModelRef[] | null = null;
    for (const [key, refs] of Object.entries(stateDef.variants)) {
      if (!key) {
        if (bestScore < 0) { bestScore = 0; bestRefs = refs; }
        continue;
      }
      const pairs = key.split(',');
      let matched = true;
      let score = 0;
      for (const pair of pairs) {
        const eq = pair.indexOf('=');
        if (eq <= 0) continue;
        const pk = pair.slice(0, eq);
        const pv = pair.slice(eq + 1);
        if (props?.[pk] === pv) {
          score++;
        } else if (props && pk in props) {
          matched = false;
          break;
        }
      }
      if (!matched) continue;
      if (defaultState) {
        const penalty = rotationPenalty(refs);
        if (score > bestScore || (score === bestScore && penalty < bestPenalty)) {
          bestScore = score;
          bestPenalty = penalty;
          bestRefs = refs;
        }
      } else if (score > bestScore) {
        bestScore = score;
        bestRefs = refs;
      }
    }
    if (bestRefs) return bestRefs;
    return Object.values(stateDef.variants)[0] ?? [];
  }

  return [];
}

/**
 * Auto-compute default vanilla UV in 0..16 space from raw element from/to
 * (BlockElement#uvsByFace — deliberately un-normalized, like the vanilla baker).
 */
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

// Vanilla FaceInfo vertex order per declared face direction, as [xSlot, ySlot, zSlot] where
// 0 picks the raw element `from` coordinate and 1 picks `to`. Minecraft does not normalize
// from/to: models intentionally declare from > to on an axis (Create's chute/basin/funnel
// interiors, Mekanism tanks, vanilla spawner, ...) which moves the face to the opposite slot
// and/or flips its winding, so the baked normal points inward. Min/max-normalizing the box
// would emit those inner surfaces on the wrong plane facing outward (back-face culled).
const FACE_VERTEX_SLOTS: Record<ModelFaceDir, [0 | 1, 0 | 1, 0 | 1][]> = {
  down: [[0, 0, 1], [0, 0, 0], [1, 0, 0], [1, 0, 1]],
  up: [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]],
  north: [[1, 1, 0], [1, 0, 0], [0, 0, 0], [0, 1, 0]],
  south: [[0, 1, 1], [0, 0, 1], [1, 0, 1], [1, 1, 1]],
  west: [[0, 1, 0], [0, 0, 0], [0, 0, 1], [0, 1, 1]],
  east: [[1, 1, 1], [1, 0, 1], [1, 0, 0], [1, 1, 0]],
};

/** Vertex positions (in 1/16 block units, raw from/to slots) for a declared face direction. */
function getElementFaceVerts(
  dir: ModelFaceDir,
  f: [number, number, number],
  t: [number, number, number],
): [number, number, number][] {
  return FACE_VERTEX_SLOTS[dir].map(([xs, ys, zs]) => [xs ? t[0] : f[0], ys ? t[1] : f[1], zs ? t[2] : f[2]]);
}

/**
 * Right-handed normal of the quad's winding; identical to vanilla FaceBakery.calculateFacing
 * (cross(v2 - v1, v0 - v1)) and to Three.js' FrontSide winding convention. Derived from the
 * vertices themselves so inverted elements get their true (inward) facing.
 */
function windingNormal(v: [number, number, number][]): [number, number, number] {
  const ax = v[1][0] - v[0][0], ay = v[1][1] - v[0][1], az = v[1][2] - v[0][2];
  const bx = v[2][0] - v[0][0], by = v[2][1] - v[0][1], bz = v[2][2] - v[0][2];
  let nx = ay * bz - az * by;
  let ny = az * bx - ax * bz;
  let nz = ax * by - ay * bx;
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-9) return [0, 1, 0];
  nx /= len; ny /= len; nz /= len;
  // Snap axis-aligned quads to exact unit axes (keeps shade/culling comparisons exact).
  const sx = Math.round(nx), sy = Math.round(ny), sz = Math.round(nz);
  if (Math.abs(nx - sx) < 1e-4 && Math.abs(ny - sy) < 1e-4 && Math.abs(nz - sz) < 1e-4) return [sx, sy, sz];
  return [nx, ny, nz];
}

function isUnitFullCubeElement(el: BakedElement): boolean {
  return (
    !el.rot &&
    el.from[0] === 0 && el.from[1] === 0 && el.from[2] === 0 &&
    el.to[0] === 16 && el.to[1] === 16 && el.to[2] === 16 &&
    Object.keys(el.faces).length >= 6
  );
}

function isFullOpaqueElementModel(
  blockId: string,
  refs: BlockModelRef[] | null,
  models: BakedElement[][] | undefined,
  props?: Record<string, string>,
): boolean {
  if (!refs || !models || refs.length === 0) return false;
  if (isAir(blockId) || isTranslucent(blockId) || isCrossBlock(blockId) || isLantern(blockId) || isNonOccludingBlockId(blockId, props)) {
    return false;
  }
  for (const ref of refs) {
    const els = models[ref.m];
    if (!els) continue;
    for (const el of els) {
      if (isUnitFullCubeElement(el)) return true;
    }
  }
  return false;
}

function flushAxisBit(nx: number, ny: number, nz: number): number {
  if (nx === 1) return 1;
  if (nx === -1) return 2;
  if (ny === 1) return 4;
  if (ny === -1) return 8;
  if (nz === 1) return 16;
  if (nz === -1) return 32;
  return 0;
}

interface BakedCubeFace {
  uvs: [[number, number], [number, number], [number, number], [number, number]];
  tint: [number, number, number];
  hasTex: boolean;
}

type BakedCubeFaces = Partial<Record<FaceDir, BakedCubeFace>>;

function normalToFaceDir(nx: number, ny: number, nz: number): FaceDir | null {
  if (ny === 1) return 'top';
  if (ny === -1) return 'bottom';
  if (nz === -1) return 'north';
  if (nz === 1) return 'south';
  if (nx === 1) return 'east';
  if (nx === -1) return 'west';
  return null;
}

/**
 * Pre-bakes a single-element full opaque cube model into world-aligned face UVs aligned with
 * FACES[dir].verts so chunk meshing can render it with exact integer vertices, smooth 4-corner AO,
 * zero per-block allocations, and Early-Z solid material.
 */
function bakeFullOpaqueCubeFaces(
  el: BakedElement,
  rotX: number,
  rotY: number,
  blockId: string,
  atlas: BlockAtlasIndex | null,
): BakedCubeFaces | null {
  if (!isUnitFullCubeElement(el)) return null;
  const tintRgb = getTintColorForModel(blockId);
  const fallbackRgb = hashColor(blockId);
  const out: BakedCubeFaces = {};

  for (const [dir, face] of Object.entries(el.faces) as Array<[ModelFaceDir, NonNullable<BakedElement['faces'][ModelFaceDir]>]>) {
    const rawVerts = getElementFaceVerts(dir, el.from, el.to);
    const finalNormal = rotateNormalBlockState(windingNormal(rawVerts), rotX, rotY);
    const nx = Math.round(finalNormal[0]), ny = Math.round(finalNormal[1]), nz = Math.round(finalNormal[2]);
    const faceDir = normalToFaceDir(nx, ny, nz);
    if (!faceDir) return null;

    const rawUv = face.uv ?? autoFaceUv(dir, el.from, el.to);
    const steps = face.rot ? ((Math.round(face.rot / 90) % 4) + 4) % 4 : 0;
    const rect = lookupTexRectByKey(atlas, face.tex);
    const [ru0, rv0, ru1, rv1] = rawUv;
    let su0 = ru0, sv0 = rv0, su1 = ru1, sv1 = rv1;
    if (rect) {
      const spanU = (Math.abs(ru1 - ru0) / 16) * rect.wPx;
      const spanV = (Math.abs(rv1 - rv0) / 16) * rect.hPx;
      const shrinkU = spanU > 1e-6 ? Math.min(0.05, 0.03 / spanU) : 0;
      const shrinkV = spanV > 1e-6 ? Math.min(0.05, 0.03 / spanV) : 0;
      su0 = ru0 + (ru1 - ru0) * shrinkU;
      su1 = ru1 - (ru1 - ru0) * shrinkU;
      sv0 = rv0 + (rv1 - rv0) * shrinkV;
      sv1 = rv1 - (rv1 - rv0) * shrinkV;
    }
    const u0 = rect?.u0 ?? 0, v0 = rect?.v0 ?? 0, u1 = rect?.u1 ?? 1, v1 = rect?.v1 ?? 1;

    // Rotate each of the 4 element vertices into unit [0,1]^3 cube space and pair with its UV
    const rotVerts: Array<{ x: number; y: number; z: number; uv: [number, number] }> = rawVerts.map((v, i) => {
      let p: [number, number, number] = [v[0], v[1], v[2]];
      if (rotX) p = rotatePointAxis(p, [8, 8, 8], 'x', -rotX, false);
      if (rotY) p = rotatePointAxis(p, [8, 8, 8], 'y', -rotY, false);
      const j = (i + steps) % 4;
      const tu = (j === 0 || j === 1 ? su0 : su1) / 16;
      const tv = (j === 0 || j === 3 ? sv0 : sv1) / 16;
      return {
        x: Math.round(snapBlockCoord(p[0]) / 16),
        y: Math.round(snapBlockCoord(p[1]) / 16),
        z: Math.round(snapBlockCoord(p[2]) / 16),
        uv: [u0 + tu * (u1 - u0), v1 - tv * (v1 - v0)],
      };
    });

    // Align UV order to FACES[faceDir].verts
    const targetVerts = FACES[faceDir].verts;
    const alignedUvs: [number, number][] = [];
    for (const tv of targetVerts) {
      const match = rotVerts.find((rv) => rv.x === tv[0] && rv.y === tv[1] && rv.z === tv[2]);
      if (!match) return null;
      alignedUvs.push(match.uv);
    }
    out[faceDir] = {
      uvs: [alignedUvs[0], alignedUvs[1], alignedUvs[2], alignedUvs[3]],
      tint: !rect ? fallbackRgb : face.tint ? tintRgb : [1, 1, 1],
      hasTex: Boolean(rect),
    };
  }
  return out;
}

function emitVanillaModel(
  elements: BakedElement[],
  rotX: number,
  rotY: number,
  wx: number,
  wy: number,
  wz: number,
  lx: number,
  ly: number,
  lz: number,
  blockId: string,
  atlas: BlockAtlasIndex | null,
  solid: GeomBuilder,
  cutout: GeomBuilder,
  transparent: GeomBuilder,
  unknown: GeomBuilder,
  isOccluder?: (lx: number, ly: number, lz: number) => boolean,
  emittedFlushMask?: { bits: number },
  allowSolidLayer = false,
) {
  const trans = isTranslucent(blockId);
  const tintRgb = getTintColorForModel(blockId);
  const fallbackRgb = hashColor(blockId);

  for (const el of elements) {
    const elIsUnitCube = allowSolidLayer && isUnitFullCubeElement(el);
    const dirEntries = Object.entries(el.faces) as Array<[ModelFaceDir, NonNullable<BakedElement['faces'][ModelFaceDir]>]>;
    for (const [dir, face] of dirEntries) {
      // Raw from/to slots in vanilla FaceInfo vertex order; the winding defines the facing.
      const verts = getElementFaceVerts(dir, el.from, el.to);
      let normal = windingNormal(verts);
      if (el.rot) {
        // Rotate the facing together with the quad (vanilla fillNormal uses the rotated quad's facing).
        normal = rotatePointAxis(normal, [0, 0, 0], el.rot.axis, el.rot.angle, false);
      }
      const finalNormal = rotateNormalBlockState(normal, rotX, rotY);

      let flushBit = 0;
      const nx = Math.round(finalNormal[0]);
      const ny = Math.round(finalNormal[1]);
      const nz = Math.round(finalNormal[2]);
      const isAxisAligned = Math.abs(nx) + Math.abs(ny) + Math.abs(nz) === 1;

      // Cull flush boundary faces against solid occluding neighbors (5-8x faster meshing & rendering).
      // Oversized models (e.g. Mekanism digital_miner, advanced_solar_generator) extend outside [0,16],
      // so only cull faces whose rotated vertices all lie strictly inside the unit block bounds.
      if (!trans && !el.rot && isAxisAligned) {
        const bVerts = verts.map((v): [number, number, number] => {
          let p: [number, number, number] = [v[0], v[1], v[2]];
          if (rotX) p = rotatePointAxis(p, [8, 8, 8], 'x', -rotX, false);
          if (rotY) p = rotatePointAxis(p, [8, 8, 8], 'y', -rotY, false);
          return [snapBlockCoord(p[0]), snapBlockCoord(p[1]), snapBlockCoord(p[2])];
        });
        const inUnitBounds = bVerts.every(
          (p) =>
            p[0] >= -0.05 && p[0] <= 16.05 &&
            p[1] >= -0.05 && p[1] <= 16.05 &&
            p[2] >= -0.05 && p[2] <= 16.05,
        );
        let flush = false;
        if (inUnitBounds) {
          if (nx !== 0) flush = bVerts.every((p) => Math.abs(p[0] - (nx > 0 ? 16 : 0)) < 0.01);
          else if (ny !== 0) flush = bVerts.every((p) => Math.abs(p[1] - (ny > 0 ? 16 : 0)) < 0.01);
          else if (nz !== 0) flush = bVerts.every((p) => Math.abs(p[2] - (nz > 0 ? 16 : 0)) < 0.01);
        }
        if (flush) {
          flushBit = flushAxisBit(nx, ny, nz);
          if (isOccluder && isOccluder(lx + nx, ly + ny, lz + nz)) {
            continue;
          }
        }
      }

      // Coplanar multi-layer overlays (e.g. AE2 controller LED layer, grass side overlay):
      // bias outward slightly along the normal and emit into cutout so they never Z-fight the base cube.
      const isCoplanarOverlay = Boolean(flushBit && emittedFlushMask && (emittedFlushMask.bits & flushBit) !== 0);
      if (flushBit && emittedFlushMask) emittedFlushMask.bits |= flushBit;
      const overlayBias = isCoplanarOverlay ? 0.0018 : 0;

      const rawUv = face.uv ?? autoFaceUv(dir, el.from, el.to);
      // Vanilla BlockFaceUV: vertex i samples uv[(i + rotation/90) % 4] (u from slot 0/2, v from 1/3).
      const steps = face.rot ? ((Math.round(face.rot / 90) % 4) + 4) % 4 : 0;

      const rect = lookupTexRectByKey(atlas, face.tex);
      const useSolid = Boolean(rect && !trans && elIsUnitCube && !isCoplanarOverlay);
      const builder = !rect ? unknown : trans ? transparent : useSolid ? solid : cutout;

      const worldVerts: [number, number, number][] = [];
      for (const v of verts) {
        let p: [number, number, number] = [v[0], v[1], v[2]];
        if (el.rot) {
          p = rotatePointAxis(p, el.rot.origin, el.rot.axis, el.rot.angle, Boolean(el.rot.rescale));
        }
        // Vanilla BlockModelRotation applies X then Y around (8, 8, 8), negated for right-handed Three.js
        if (rotX) p = rotatePointAxis(p, [8, 8, 8], 'x', -rotX, false);
        if (rotY) p = rotatePointAxis(p, [8, 8, 8], 'y', -rotY, false);
        if (!el.rot) {
          p = [snapBlockCoord(p[0]), snapBlockCoord(p[1]), snapBlockCoord(p[2])];
        }
        worldVerts.push([
          wx + p[0] / 16 + finalNormal[0] * overlayBias,
          wy + p[1] / 16 + finalNormal[1] * overlayBias,
          wz + p[2] / 16 + finalNormal[2] * overlayBias,
        ]);
      }

      const shade = shadeFromNormal(finalNormal);
      const baseRgb = !rect ? fallbackRgb : face.tint ? tintRgb : [1, 1, 1];
      const col: [number, number, number] = [baseRgb[0] * shade, baseRgb[1] * shade, baseRgb[2] * shade];

      const [ru0, rv0, ru1, rv1] = rawUv;
      let su0 = ru0;
      let sv0 = rv0;
      let su1 = ru1;
      let sv1 = rv1;
      if (rect) {
        // Shrink each face's UV slightly inward toward its own center (paired with fragment-shader
        // centroid + aUvBounds clamping so 4x MSAA can never bleed into adjacent 0-padding atlas tiles).
        const spanU = (Math.abs(ru1 - ru0) / 16) * rect.wPx;
        const spanV = (Math.abs(rv1 - rv0) / 16) * rect.hPx;
        const shrinkU = spanU > 1e-6 ? Math.min(0.05, 0.03 / spanU) : 0;
        const shrinkV = spanV > 1e-6 ? Math.min(0.05, 0.03 / spanV) : 0;
        su0 = ru0 + (ru1 - ru0) * shrinkU;
        su1 = ru1 - (ru1 - ru0) * shrinkU;
        sv0 = rv0 + (rv1 - rv0) * shrinkV;
        sv1 = rv1 - (rv1 - rv0) * shrinkV;
      }

      const u0 = rect?.u0 ?? 0, v0 = rect?.v0 ?? 0, u1 = rect?.u1 ?? 1, v1 = rect?.v1 ?? 1;
      const mappedUvs: [number, number][] = verts.map((_, i) => {
        const j = (i + steps) % 4;
        const tu = (j === 0 || j === 1 ? su0 : su1) / 16;
        const tv = (j === 0 || j === 3 ? sv0 : sv1) / 16;
        return [
          u0 + tu * (u1 - u0),
          v1 - tv * (v1 - v0), // v=0 is top (v1), v=1 is bottom (v0)
        ];
      });

      builder.pushQuad(
        worldVerts[0], worldVerts[1], worldVerts[2], worldVerts[3],
        finalNormal,
        mappedUvs[0], mappedUvs[1], mappedUvs[2], mappedUvs[3],
        col, col, col, col,
      );
    }
  }
}

export interface BuiltWorldMeshes {
  opaque: THREE.BufferGeometry;
  transparent: THREE.BufferGeometry;
  unknown: THREE.BufferGeometry;
  centroid: THREE.Vector3;
  nonAirCount: number;
}

interface WorldMeshOutput {
  /** Solid opaque full cubes rendered without alphaTest (Early-Z enabled). */
  solid: GeomBuilder;
  /** Cutout blocks and overlays rendered with alphaTest: 0.45. */
  opaque: GeomBuilder;
  transparent: GeomBuilder;
  unknown: GeomBuilder;
}

interface WorldMeshStats {
  sumX: number;
  sumY: number;
  sumZ: number;
  nonAirCount: number;
}

type FaceRect = { u0: number; v0: number; u1: number; v1: number };
type FaceRectMap = Partial<Record<FaceDir, FaceRect | null>>;

/**
 * Per-snapshot meshing context (palette tables, atlas lookups, neighbour tests).
 * `meshRegion` emits exactly the same geometry as the original whole-world loop, but only for
 * the requested local x/z rectangle, so WorldCanvas can rebuild individual 16x16 chunks.
 */
class WorldMeshContext {
  readonly sx: number;
  readonly sy: number;
  readonly sz: number;
  readonly origin: WorldSnapshot['origin'];
  readonly palette: WorldSnapshot['palette'];
  readonly blocks: WorldSnapshot['blocks'];
  readonly atlas: BlockAtlasIndex | null;
  readonly blockModels: typeof clientAssets.blockModels;
  private readonly paletteModelRefs: (BlockModelRef[] | null)[];
  private readonly paletteFullOpaque: boolean[];
  private readonly paletteBakedCube: (BakedCubeFaces | null)[];
  private readonly paletteIsCutout: Uint8Array;
  private readonly paletteRects: FaceRectMap[];
  private readonly waterRect: FaceRect | null;
  private readonly waterTint: [number, number, number];
  private readonly lavaRect: FaceRect | null;
  private readonly lavaTint: [number, number, number];

  constructor(world: WorldSnapshot) {
    const [sx, sy, sz] = world.size;
    this.sx = sx;
    this.sy = sy;
    this.sz = sz;
    this.origin = world.origin;
    this.palette = world.palette;
    this.blocks = world.blocks;
    const atlas = clientAssets.blockAtlas;
    const blockModels = clientAssets.blockModels;
    this.atlas = atlas;
    this.blockModels = blockModels;
    const { palette } = world;

    this.paletteModelRefs = palette.map((st) => {
      if (!blockModels) return null;
      const def = blockModels.states[st.id];
      if (!def) return null;
      const refs = resolveBlockStateRefs(def, st.props);
      return refs.length > 0 ? refs : null;
    });

    this.paletteFullOpaque = palette.map((st, idx) =>
      isFullOpaqueElementModel(st.id, this.paletteModelRefs[idx], blockModels?.models, st.props),
    );

    // Pre-bake single-element full opaque cubes once per palette entry for zero-allocation AO meshing.
    this.paletteBakedCube = palette.map((st, idx) => {
      if (!this.paletteFullOpaque[idx] || !blockModels) return null;
      const refs = this.paletteModelRefs[idx];
      if (!refs || refs.length !== 1) return null;
      const els = blockModels.models[refs[0].m];
      if (!els || els.length !== 1) return null;
      return bakeFullOpaqueCubeFaces(els[0], refs[0].x ?? 0, refs[0].y ?? 0, st.id, atlas);
    });

    // Precompute occluder lookup once per palette entry instead of string-checking on every neighbor query.
    this.paletteIsCutout = new Uint8Array(palette.length);
    for (let idx = 0; idx < palette.length; idx++) {
      const st = palette[idx];
      this.paletteIsCutout[idx] = !st || isCutoutOrNonSolid(st.id, st.shape, () => this.paletteFullOpaque[idx], st.props) ? 1 : 0;
    }

    this.paletteRects = palette.map((st) => {
      const map: FaceRectMap = {};
      for (const f of FACE_LIST) map[f] = lookupAtlasRect(atlas, st.id, f, st.props?.facing);
      return map;
    });

    this.waterRect = lookupAtlasRect(atlas, 'minecraft:water', 'top');
    this.waterTint = getBiomeTint('minecraft:water', 'top');
    this.lavaRect = lookupAtlasRect(atlas, 'minecraft:lava', 'top');
    const lavaTint: [number, number, number] = this.lavaRect ? [1, 1, 1] : [0.95, 0.36, 0.08];
    this.lavaTint = lavaTint;
  }

  private at(lx: number, ly: number, lz: number): BlockStateInfo | null {
    const { sx, sy, sz, palette, blocks } = this;
    if (lx < 0 || lx >= sx || ly < 0 || ly >= sy || lz < 0 || lz >= sz) return null;
    return palette[blocks[lx + sx * (lz + sz * ly)]] ?? null;
  }

  private isIdxCutout(pIdx: number): boolean {
    return this.paletteIsCutout[pIdx] !== 0;
  }

  private isOccluder(lx: number, ly: number, lz: number): boolean {
    const { sx, sy, sz, blocks } = this;
    if (lx < 0 || lx >= sx || ly < 0 || ly >= sy || lz < 0 || lz >= sz) return false;
    return this.paletteIsCutout[blocks[lx + sx * (lz + sz * ly)]] === 0;
  }

  private emitFluidVolume(
    out: WorldMeshOutput,
    wx: number,
    wy: number,
    wz: number,
    lx: number,
    ly: number,
    lz: number,
    kind: 'water' | 'lava',
  ) {
    const { transparent, opaque, unknown } = out;
    const at = (x: number, y: number, z: number): BlockStateInfo | null => this.at(x, y, z);
    const isOccluder = (x: number, y: number, z: number): boolean => this.isOccluder(x, y, z);
    const waterRect = this.waterRect;
    const lavaRect = this.lavaRect;
    const waterTint = this.waterTint;
    const lavaTint = this.lavaTint;
    const st = at(lx, ly, lz);
    const above = at(lx, ly + 1, lz);
    const y1 = getFluidHeight(st, above, kind);
    const rect = kind === 'water' ? waterRect : lavaRect;
    const tint = kind === 'water' ? waterTint : lavaTint;
    const u0 = rect?.u0 ?? 0, v0 = rect?.v0 ?? 0, u1 = rect?.u1 ?? 1, v1 = rect?.v1 ?? 1;
    const target = !rect ? unknown : kind === 'water' ? transparent : opaque;

    for (const face of FACE_LIST) {
      const def = FACES[face];
      const [dx, dy, dz] = def.delta;
      const nx = lx + dx;
      const ny = ly + dy;
      const nz = lz + dz;
      const neighbor = at(nx, ny, nz);
      const neighborSame = kind === 'water' ? hasWater(neighbor) : hasLava(neighbor);

      let y0 = 0;
      if (face === 'top') {
        if (neighborSame) continue;
        if (y1 >= 1.0 - 1e-4 && isOccluder(nx, ny, nz)) continue;
      } else if (face === 'bottom') {
        if (neighborSame) continue;
        if (isOccluder(nx, ny, nz)) continue;
      } else {
        if (neighborSame) {
          const neighborHeight = getFluidHeight(neighbor, at(nx, ny + 1, nz), kind);
          if (neighborHeight >= y1 - 1e-4) continue;
          y0 = neighborHeight;
        } else if (isOccluder(nx, ny, nz)) {
          continue;
        }
      }

      const verts: [number, number, number][] = [];
      const uvs: [number, number][] = [];
      const col: [number, number, number] = [tint[0] * def.shade, tint[1] * def.shade, tint[2] * def.shade];
      const isSide = face !== 'top' && face !== 'bottom';
      for (let vi = 0; vi < 4; vi++) {
        const [vx, vy, vz] = def.verts[vi];
        const py = vy === 0 ? y0 : y1;
        verts.push([wx + vx, wy + py, wz + vz]);
        const [tu, tv] = def.uv[vi];
        if (isSide) {
          uvs.push([tu === 0 ? u0 : u1, v0 + py * (v1 - v0)]);
        } else {
          uvs.push([tu === 0 ? u0 : u1, tv === 0 ? v1 : v0]);
        }
      }
      target.pushQuad(verts[0], verts[1], verts[2], verts[3], def.delta, uvs[0], uvs[1], uvs[2], uvs[3], col, col, col, col);
    }
  }

  meshRegion(
    out: WorldMeshOutput,
    lx0: number,
    lx1: number,
    lz0: number,
    lz1: number,
    offX = 0,
    offY = 0,
    offZ = 0,
    enableGreedy = false,
  ): WorldMeshStats {
    const { sx, sy, sz, origin, palette, blocks, atlas, blockModels, paletteModelRefs, paletteBakedCube, paletteFullOpaque, paletteRects } = this;
    const { solid, opaque, transparent, unknown } = out;
    const at = (x: number, y: number, z: number): BlockStateInfo | null => this.at(x, y, z);
    const isIdxCutout = (pIdx: number): boolean => this.isIdxCutout(pIdx);
    const isOccluder = (x: number, y: number, z: number): boolean => this.isOccluder(x, y, z);
    const emitFluidVolume = (
      wx: number,
      wy: number,
      wz: number,
      lx: number,
      ly: number,
      lz: number,
      kind: 'water' | 'lava',
    ) => this.emitFluidVolume(out, wx, wy, wz, lx, ly, lz, kind);

  let sumX = 0;
  let sumY = 0;
  let sumZ = 0;
  let nonAirCount = 0;
  const aoCurve = [1.0, 0.82, 0.68, 0.56];
  const regW = lx1 - lx0;
  const regD = lz1 - lz0;

  // Per-face 2D greedy-meshing slices for flat uniform-AO solid cube faces (eliminates internal
  // triangle edges on floors/walls/ceilings and cuts triangle counts 5x-15x on bases & terrain).
  const greedySlices: Record<FaceDir, Map<number, Int32Array>> | null = enableGreedy
    ? {
        top: new Map(),
        bottom: new Map(),
        north: new Map(),
        south: new Map(),
        east: new Map(),
        west: new Map(),
      }
    : null;

  const setGreedyCell = (face: FaceDir, sliceCoord: number, u: number, v: number, uSize: number, vSize: number, keyVal: number) => {
    const map = greedySlices![face];
    let grid = map.get(sliceCoord);
    if (!grid) {
      grid = new Int32Array(uSize * vSize);
      map.set(sliceCoord, grid);
    }
    grid[v * uSize + u] = keyVal;
  };

  for (let ly = 0; ly < sy; ly++) {
    const worldY = origin.y + ly;
    const wy = worldY - offY;
    for (let lz = lz0; lz < lz1; lz++) {
      const worldZ = origin.z + lz;
      const wz = worldZ - offZ;
      for (let lx = lx0; lx < lx1; lx++) {
        const pIdx = blocks[lx + sx * (lz + sz * ly)];
        if (pIdx === 0) continue;
        const st = palette[pIdx];
        if (!st || isInvisibleState(st.id, st.props)) continue;

        const worldX = origin.x + lx;
        const wx = worldX - offX;
        sumX += worldX + 0.5;
        sumY += worldY + 0.5;
        sumZ += worldZ + 0.5;
        nonAirCount++;

        // Dynamic GeckoLib 3D models (e.g. Oritech machines) are rendered separately in WorldCanvas
        if (clientAssets.hasGeckoModel(st.id)) continue;

        // Dynamic Create kinetic / OBJ models are rendered separately in WorldCanvas with FPS-capped rotation
        if (isCreateKineticBlock(st.id) || clientAssets.hasObjModel(st.id)) continue;

        // Dynamic AE2 multipart cable_bus (cables + attached panels/terminals/buses) is rendered in WorldCanvas
        if (st.id === 'ae2:cable_bus') continue;
        // Mekanism Wind Generator uses a full 5-block BER Java model with animated rotor blades in WorldCanvas
        if (st.id === 'mekanismgenerators:wind_generator') continue;
        // Turbine Rotor blades are rendered by the dedicated Mekanism 3D instance as well.
        if (st.id === 'mekanismgenerators:turbine_rotor') continue;

        // Synthesize Create conveyor belt geometry (its vanilla blockstate points to empty particle.json)
        if (st.id === 'create:belt' && st.props?.casing !== 'true') {
          const rawBeltRect = lookupTexRectByKey(atlas, 'create:block/belt');
          const rect = rawBeltRect ? insetFullTileRect(rawBeltRect) : null;
          const target = rect ? opaque : unknown;
          const tint: [number, number, number] = rect ? [1, 1, 1] : [0.22, 0.24, 0.28];
          const facing = st.props?.facing ?? 'north';
          const slope = st.props?.slope ?? 'horizontal';
          if (slope === 'vertical') {
            if (facing === 'east' || facing === 'west') {
              target.pushSubBox(wx, wy, wz, 0.19, 0, 0.06, 0.81, 1, 0.94, rect, tint);
            } else {
              target.pushSubBox(wx, wy, wz, 0.06, 0, 0.19, 0.94, 1, 0.81, rect, tint);
            }
          } else if (slope === 'upward' || slope === 'downward') {
            target.pushSubBox(wx, wy, wz, 0.06, 0.18, 0.06, 0.94, 0.82, 0.94, rect, tint);
          } else {
            if (facing === 'east' || facing === 'west') {
              target.pushSubBox(wx, wy, wz, 0, 0.19, 0.06, 1, 0.81, 0.94, rect, tint);
            } else {
              target.pushSubBox(wx, wy, wz, 0.06, 0.19, 0, 0.94, 0.81, 1, rect, tint);
            }
          }
          continue;
        }

        // Pure water block
        if (st.id === 'minecraft:water') {
          emitFluidVolume(wx, wy, wz, lx, ly, lz, 'water');
          continue;
        }

        // Pure lava block
        if (st.id === 'minecraft:lava') {
          emitFluidVolume(wx, wy, wz, lx, ly, lz, 'lava');
          continue;
        }

        // Waterlogged block or underwater plant: emit water volume alongside the block itself
        if (st.waterlogged || isInherentlyWaterlogged(st.id)) {
          emitFluidVolume(wx, wy, wz, lx, ly, lz, 'water');
        }

        // 1a. Pre-baked single-element full opaque cube fast path (exact integer vertices + smooth 4-corner AO + Early-Z solid)
        const bakedCube = paletteBakedCube[pIdx];
        if (bakedCube) {
          for (const face of FACE_LIST) {
            const def = FACES[face];
            const [dx, dy, dz] = def.delta;
            if (isOccluder(lx + dx, ly + dy, lz + dz)) continue;
            const bf = bakedCube[face];
            if (!bf) continue;
            const builder = bf.hasTex ? solid : unknown;
            const tint = bf.tint;
            const worldVerts: [number, number, number][] = [];
            const vertCols: [number, number, number][] = [];
            const aos: number[] = [];
            for (let vi = 0; vi < 4; vi++) {
              const [vx, vy, vz] = def.verts[vi];
              worldVerts.push([wx + vx, wy + vy, wz + vz]);
              const su = (def.aoU[0] ? (vx ? 1 : -1) : 0) + (def.aoU[2] ? (vz ? 1 : -1) : 0);
              const sv = (def.aoV[1] ? (vy ? 1 : -1) : 0) + (def.aoV[2] ? (vz ? 1 : -1) : 0);
              const s1 = isOccluder(lx + dx + def.aoU[0] * su, ly + dy + def.aoU[1] * su, lz + dz + def.aoU[2] * su) ? 1 : 0;
              const s2 = isOccluder(lx + dx + def.aoV[0] * sv, ly + dy + def.aoV[1] * sv, lz + dz + def.aoV[2] * sv) ? 1 : 0;
              const c = s1 && s2
                ? 1
                : isOccluder(
                    lx + dx + def.aoU[0] * su + def.aoV[0] * sv,
                    ly + dy + def.aoU[1] * su + def.aoV[1] * sv,
                    lz + dz + def.aoU[2] * su + def.aoV[2] * sv,
                  ) ? 1 : 0;
              const ao = aoCurve[s1 && s2 ? 3 : s1 + s2 + c];
              aos.push(ao);
              const shade = def.shade * ao;
              vertCols.push([tint[0] * shade, tint[1] * shade, tint[2] * shade]);
            }
            const flipDiag = aos[0] + aos[2] < aos[1] + aos[3];
            builder.pushQuad(
              worldVerts[0], worldVerts[1], worldVerts[2], worldVerts[3],
              def.delta,
              bf.uvs[0], bf.uvs[1], bf.uvs[2], bf.uvs[3],
              vertCols[0], vertCols[1], vertCols[2], vertCols[3],
              flipDiag,
            );
          }
          continue;
        }

        // 1b. Vanilla-faithful BlockModel elements + BlockState rotation / multipart (covers lanterns, slabs, stairs, fences, walls, grass/flowers, torches, multipart solid blocks like ae2:controller, etc.)
        const modelRefs = paletteModelRefs[pIdx];
        if (modelRefs && blockModels) {
          const allowSolid = paletteFullOpaque[pIdx];
          const emittedFlushMask = { bits: 0 };
          for (const ref of modelRefs) {
            const elements = blockModels.models[ref.m];
            if (elements && elements.length > 0) {
              emitVanillaModel(
                elements,
                ref.x ?? 0,
                ref.y ?? 0,
                wx,
                wy,
                wz,
                lx,
                ly,
                lz,
                st.id,
                atlas,
                solid,
                opaque,
                transparent,
                unknown,
                isOccluder,
                emittedFlushMask,
                allowSolid,
              );
            }
          }
          if (isCreateFluidPipeBlock(st.id)) {
            const attachments = getCreateFluidPipeAttachments(
              st.id,
              st.props,
              (dx, dy, dz) => at(lx + dx, ly + dy, lz + dz),
            );
            for (const attachEls of attachments) {
              emitVanillaModel(
                attachEls,
                0,
                0,
                wx,
                wy,
                wz,
                lx,
                ly,
                lz,
                st.id,
                atlas,
                solid,
                opaque,
                transparent,
                unknown,
                isOccluder,
              );
            }
          }
          continue;
        }

        // 2. Cross-shaped plant fallback (when block-models.json isn't loaded yet)
        if (isCrossBlock(st.id, st.shape)) {
          const rect = paletteRects[pIdx].south ?? paletteRects[pIdx].top;
          const target = rect ? opaque : unknown;
          const tint = rect ? getBiomeTint(st.id, 'south') : hashColor(st.id);
          const col: [number, number, number] = [tint[0] * 0.94, tint[1] * 0.94, tint[2] * 0.94];
          const u0 = rect?.u0 ?? 0, v0 = rect?.v0 ?? 0, u1 = rect?.u1 ?? 1, v1 = rect?.v1 ?? 1;
          const h = 0.92;
          target.pushQuad(
            [wx + 0.14, wy, wz + 0.14], [wx + 0.86, wy, wz + 0.86], [wx + 0.86, wy + h, wz + 0.86], [wx + 0.14, wy + h, wz + 0.14],
            [0, 1, 0], [u0, v0], [u1, v0], [u1, v1], [u0, v1], col, col, col, col,
          );
          target.pushQuad(
            [wx + 0.86, wy, wz + 0.86], [wx + 0.14, wy, wz + 0.14], [wx + 0.14, wy + h, wz + 0.14], [wx + 0.86, wy + h, wz + 0.86],
            [0, 1, 0], [u0, v0], [u1, v0], [u1, v1], [u0, v1], col, col, col, col,
          );
          target.pushQuad(
            [wx + 0.86, wy, wz + 0.14], [wx + 0.14, wy, wz + 0.86], [wx + 0.14, wy + h, wz + 0.86], [wx + 0.86, wy + h, wz + 0.14],
            [0, 1, 0], [u0, v0], [u1, v0], [u1, v1], [u0, v1], col, col, col, col,
          );
          target.pushQuad(
            [wx + 0.14, wy, wz + 0.86], [wx + 0.86, wy, wz + 0.14], [wx + 0.86, wy + h, wz + 0.14], [wx + 0.14, wy + h, wz + 0.86],
            [0, 1, 0], [u0, v0], [u1, v0], [u1, v1], [u0, v1], col, col, col, col,
          );
          continue;
        }

        // 3. Lantern fallback
        if (isLantern(st.id)) {
          const rect = paletteRects[pIdx].south ?? paletteRects[pIdx].top;
          const target = rect ? opaque : unknown;
          const tint: [number, number, number] = rect ? [1, 1, 1] : [0.95, 0.78, 0.32];
          const hanging = st.props?.hanging === 'true';
          const yOff = hanging ? 0.0625 : 0;
          target.pushSubBox(wx, wy, wz, 5 / 16, yOff, 5 / 16, 11 / 16, yOff + 7 / 16, 11 / 16, rect ?? null, tint);
          target.pushSubBox(wx, wy, wz, 6 / 16, yOff + 7 / 16, 6 / 16, 10 / 16, yOff + 9 / 16, 10 / 16, rect ?? null, tint);
          continue;
        }

        const trans = isTranslucent(st.id);

        // 4. Full cube / simple slab / torch / cable / dirt_path fast path with smooth 4-corner AO
        let x0 = 0, y0 = 0, z0 = 0, x1 = 1, y1 = 1, z1 = 1;
        if (st.shape === 'slab_bottom') y1 = 0.5;
        else if (st.shape === 'slab_top') y0 = 0.5;
        else if (st.shape === 'fluid') y1 = 0.88;
        else if (st.shape === 'torch') { x0 = 0.43; x1 = 0.57; y1 = 0.62; z0 = 0.43; z1 = 0.57; }
        else if (st.shape === 'cable') { x0 = 0.31; x1 = 0.69; y0 = 0.31; y1 = 0.69; z0 = 0.31; z1 = 0.69; }
        else if (st.id === 'minecraft:dirt_path' || st.id === 'minecraft:farmland') y1 = 15 / 16;
        const isFullBox = x0 === 0 && y0 === 0 && z0 === 0 && x1 === 1 && y1 === 1 && z1 === 1;

        for (const face of FACE_LIST) {
          const def = FACES[face];
          const [dx, dy, dz] = def.delta;
          const neighbor = at(lx + dx, ly + dy, lz + dz);
          if (neighbor) {
            const nCutout = isIdxCutout(blocks[(lx + dx) + sx * ((lz + dz) + sz * (ly + dy))]);
            if (isFullBox && !trans && !nCutout) continue;
            if (trans && (neighbor.id === st.id || !nCutout)) continue;
          }

          const rect = paletteRects[pIdx][face];
          const isSolidCube = isFullBox && !trans && !isNonOccludingBlockId(st.id, st.props);
          const builder = !rect ? unknown : trans ? transparent : isSolidCube ? solid : opaque;
          const tint = rect ? getBiomeTint(st.id, face) : hashColor(st.id);

          const u0 = rect?.u0 ?? 0;
          const v0 = rect?.v0 ?? 0;
          const u1 = rect?.u1 ?? 1;
          const v1 = rect?.v1 ?? 1;

          const aoLevels: number[] = [0, 0, 0, 0];
          if (isFullBox && !trans) {
            for (let vi = 0; vi < 4; vi++) {
              const [vx, vy, vz] = def.verts[vi];
              const su = (def.aoU[0] ? (vx ? 1 : -1) : 0) + (def.aoU[2] ? (vz ? 1 : -1) : 0);
              const sv = (def.aoV[1] ? (vy ? 1 : -1) : 0) + (def.aoV[2] ? (vz ? 1 : -1) : 0);
              const s1 = isOccluder(lx + dx + def.aoU[0] * su, ly + dy + def.aoU[1] * su, lz + dz + def.aoU[2] * su) ? 1 : 0;
              const s2 = isOccluder(lx + dx + def.aoV[0] * sv, ly + dy + def.aoV[1] * sv, lz + dz + def.aoV[2] * sv) ? 1 : 0;
              const c = s1 && s2
                ? 1
                : isOccluder(
                    lx + dx + def.aoU[0] * su + def.aoV[0] * sv,
                    ly + dy + def.aoU[1] * su + def.aoV[1] * sv,
                    lz + dz + def.aoU[2] * su + def.aoV[2] * sv,
                  ) ? 1 : 0;
              aoLevels[vi] = s1 && s2 ? 3 : s1 + s2 + c;
            }
          }

          // Defer uniform-AO solid full-cube faces to 2D greedy rectangle merging when enabled.
          if (
            greedySlices &&
            isSolidCube &&
            rect &&
            aoLevels[0] === aoLevels[1] &&
            aoLevels[1] === aoLevels[2] &&
            aoLevels[2] === aoLevels[3]
          ) {
            const keyVal = (pIdx << 3) | (aoLevels[0] + 1);
            const rx = lx - lx0;
            const rz = lz - lz0;
            if (face === 'top' || face === 'bottom') {
              setGreedyCell(face, ly, rx, rz, regW, regD, keyVal);
            } else if (face === 'south' || face === 'north') {
              setGreedyCell(face, rz, rx, ly, regW, sy, keyVal);
            } else {
              setGreedyCell(face, rx, rz, ly, regD, sy, keyVal);
            }
            continue;
          }

          const worldVerts: [number, number, number][] = [];
          const vertUvs: [number, number][] = [];
          const vertCols: [number, number, number][] = [];
          const aos: number[] = [];

          for (let vi = 0; vi < 4; vi++) {
            const [vx, vy, vz] = def.verts[vi];
            const px = wx + (vx === 0 ? x0 : x1);
            const py = wy + (vy === 0 ? y0 : y1);
            const pz = wz + (vz === 0 ? z0 : z1);
            worldVerts.push([px, py, pz]);

            const [tu, tv] = def.uv[vi];
            vertUvs.push([tu === 0 ? u0 : u1, tv === 0 ? v1 : v0]);

            const ao = aoCurve[aoLevels[vi]];
            aos.push(ao);
            const shade = def.shade * ao;
            vertCols.push([tint[0] * shade, tint[1] * shade, tint[2] * shade]);
          }

          const flipDiag = aos[0] + aos[2] < aos[1] + aos[3];
          builder.pushQuad(
            worldVerts[0], worldVerts[1], worldVerts[2], worldVerts[3],
            def.delta,
            vertUvs[0], vertUvs[1], vertUvs[2], vertUvs[3],
            vertCols[0], vertCols[1], vertCols[2], vertCols[3],
            flipDiag,
          );
        }
      }
    }
  }

  // Emit 2D greedy-merged rectangles for flat uniform-AO solid cube faces.
  if (greedySlices) {
    const baseOffX = origin.x + lx0 - offX;
    const baseOffY = origin.y - offY;
    const baseOffZ = origin.z + lz0 - offZ;

    for (const face of FACE_LIST) {
      const def = FACES[face];
      const uSize = face === 'east' || face === 'west' ? regD : regW;
      const vSize = face === 'top' || face === 'bottom' ? regD : sy;
      const slices = greedySlices[face];

      for (const [sliceCoord, grid] of slices) {
        for (let v = 0; v < vSize; v++) {
          for (let u = 0; u < uSize; u++) {
            const keyVal = grid[v * uSize + u];
            if (keyVal === 0) continue;

            // Expand width along u
            let w = 1;
            while (u + w < uSize && grid[v * uSize + u + w] === keyVal) w++;

            // Expand height along v while entire width matches
            let h = 1;
            outer: while (v + h < vSize) {
              const rowOff = (v + h) * uSize + u;
              for (let k = 0; k < w; k++) {
                if (grid[rowOff + k] !== keyVal) break outer;
              }
              h++;
            }

            // Clear merged cells
            for (let dv = 0; dv < h; dv++) {
              const rowOff = (v + dv) * uSize + u;
              for (let du = 0; du < w; du++) grid[rowOff + du] = 0;
            }

            const pIdx = keyVal >>> 3;
            const aoLevel = (keyVal & 7) - 1;
            const st = palette[pIdx];
            const rect = paletteRects[pIdx][face];
            if (!st || !rect) continue;

            const tint = getBiomeTint(st.id, face);
            const shade = def.shade * aoCurve[aoLevel];
            const col: [number, number, number] = [tint[0] * shade, tint[1] * shade, tint[2] * shade];
            const isTiled = w > 1 || h > 1;
            // Swapped [u1, v0, u0, v1] (x > z) signals tiled+clamped mode in the fragment shader;
            // 1x1 quads keep standard [u0, v0, u1, v1] clamp mode.
            const bounds: [number, number, number, number] = isTiled
              ? [rect.u1, rect.v0, rect.u0, rect.v1]
              : [rect.u0, rect.v0, rect.u1, rect.v1];

            let v0: [number, number, number];
            let v1: [number, number, number];
            let v2: [number, number, number];
            let v3: [number, number, number];
            let uv0: [number, number];
            let uv1: [number, number];
            let uv2: [number, number];
            let uv3: [number, number];

            if (face === 'top') {
              const x0 = baseOffX + u, z0 = baseOffZ + v, y = baseOffY + sliceCoord + 1;
              v0 = [x0, y, z0];
              v1 = [x0, y, z0 + h];
              v2 = [x0 + w, y, z0 + h];
              v3 = [x0 + w, y, z0];
              if (isTiled) {
                uv0 = [0, 0]; uv1 = [0, h]; uv2 = [w, h]; uv3 = [w, 0];
              } else {
                uv0 = [rect.u0, rect.v1]; uv1 = [rect.u0, rect.v0]; uv2 = [rect.u1, rect.v0]; uv3 = [rect.u1, rect.v1];
              }
            } else if (face === 'bottom') {
              const x0 = baseOffX + u, z0 = baseOffZ + v, y = baseOffY + sliceCoord;
              v0 = [x0, y, z0 + h];
              v1 = [x0, y, z0];
              v2 = [x0 + w, y, z0];
              v3 = [x0 + w, y, z0 + h];
              if (isTiled) {
                uv0 = [0, w]; uv1 = [h, w]; uv2 = [h, 0]; uv3 = [0, 0];
              } else {
                uv0 = [rect.u0, rect.v0]; uv1 = [rect.u1, rect.v0]; uv2 = [rect.u1, rect.v1]; uv3 = [rect.u0, rect.v1];
              }
            } else if (face === 'south') {
              const x0 = baseOffX + u, y0 = baseOffY + v, z = baseOffZ + sliceCoord + 1;
              v0 = [x0, y0, z];
              v1 = [x0 + w, y0, z];
              v2 = [x0 + w, y0 + h, z];
              v3 = [x0, y0 + h, z];
              if (isTiled) {
                uv0 = [0, h]; uv1 = [w, h]; uv2 = [w, 0]; uv3 = [0, 0];
              } else {
                uv0 = [rect.u0, rect.v0]; uv1 = [rect.u1, rect.v0]; uv2 = [rect.u1, rect.v1]; uv3 = [rect.u0, rect.v1];
              }
            } else if (face === 'north') {
              const x0 = baseOffX + u, y0 = baseOffY + v, z = baseOffZ + sliceCoord;
              v0 = [x0 + w, y0, z];
              v1 = [x0, y0, z];
              v2 = [x0, y0 + h, z];
              v3 = [x0 + w, y0 + h, z];
              if (isTiled) {
                uv0 = [0, h]; uv1 = [w, h]; uv2 = [w, 0]; uv3 = [0, 0];
              } else {
                uv0 = [rect.u0, rect.v0]; uv1 = [rect.u1, rect.v0]; uv2 = [rect.u1, rect.v1]; uv3 = [rect.u0, rect.v1];
              }
            } else if (face === 'east') {
              const z0 = baseOffZ + u, y0 = baseOffY + v, x = baseOffX + sliceCoord + 1;
              v0 = [x, y0, z0 + w];
              v1 = [x, y0, z0];
              v2 = [x, y0 + h, z0];
              v3 = [x, y0 + h, z0 + w];
              if (isTiled) {
                uv0 = [0, h]; uv1 = [w, h]; uv2 = [w, 0]; uv3 = [0, 0];
              } else {
                uv0 = [rect.u0, rect.v0]; uv1 = [rect.u1, rect.v0]; uv2 = [rect.u1, rect.v1]; uv3 = [rect.u0, rect.v1];
              }
            } else {
              const z0 = baseOffZ + u, y0 = baseOffY + v, x = baseOffX + sliceCoord;
              v0 = [x, y0, z0];
              v1 = [x, y0, z0 + w];
              v2 = [x, y0 + h, z0 + w];
              v3 = [x, y0 + h, z0];
              if (isTiled) {
                uv0 = [0, h]; uv1 = [w, h]; uv2 = [w, 0]; uv3 = [0, 0];
              } else {
                uv0 = [rect.u0, rect.v0]; uv1 = [rect.u1, rect.v0]; uv2 = [rect.u1, rect.v1]; uv3 = [rect.u0, rect.v1];
              }
            }

            solid.pushQuad(v0, v1, v2, v3, def.delta, uv0, uv1, uv2, uv3, col, col, col, col, false, bounds);
          }
        }
      }
    }
  }

  return { sumX, sumY, sumZ, nonAirCount };
  }
}

/** Builds the whole snapshot as one set of geometries (used for dropped-item block meshes and fallbacks). */
export function buildWorldMeshes(world: WorldSnapshot): BuiltWorldMeshes {
  const ctx = new WorldMeshContext(world);
  const opaqueBuilder = new GeomBuilder(true);
  const out: WorldMeshOutput = {
    solid: opaqueBuilder,
    opaque: opaqueBuilder,
    transparent: new GeomBuilder(true),
    unknown: new GeomBuilder(true),
  };
  const stats = ctx.meshRegion(out, 0, ctx.sx, 0, ctx.sz);
  const centroid =
    stats.nonAirCount > 0
      ? new THREE.Vector3(stats.sumX / stats.nonAirCount, stats.sumY / stats.nonAirCount, stats.sumZ / stats.nonAirCount)
      : new THREE.Vector3(world.spawn.x + 0.5, world.spawn.y + 0.5, world.spawn.z + 0.5);

  return {
    opaque: opaqueBuilder.toGeometry(),
    transparent: out.transparent.toGeometry(),
    unknown: out.unknown.toGeometry(),
    centroid,
    nonAirCount: stats.nonAirCount,
  };
}

export const WORLD_CHUNK_SIZE = 16;

export interface WorldChunkInfo {
  /** Stable local chunk key: `${cx},${cz}`. */
  key: string;
  cx: number;
  cz: number;
  /** Local x/z bounds [x0, x1) / [z0, z1) inside the snapshot. */
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}

export interface WorldChunkGeometry extends WorldMeshStats {
  key: string;
  cx: number;
  cz: number;
  hash: number;
  /** World-space origin applied to chunk meshes so vertex buffers stay in exact local Float32 space. */
  offsetX: number;
  offsetY: number;
  offsetZ: number;
  solid: THREE.BufferGeometry;
  opaque: THREE.BufferGeometry;
  transparent: THREE.BufferGeometry;
  unknown: THREE.BufferGeometry;
}

/** Splits the snapshot into 16x16-column chunks spanning the full snapshot height. */
export function listWorldChunks(world: WorldSnapshot): WorldChunkInfo[] {
  const [sx, , sz] = world.size;
  const chunks: WorldChunkInfo[] = [];
  for (let cz = 0; cz * WORLD_CHUNK_SIZE < sz; cz++) {
    for (let cx = 0; cx * WORLD_CHUNK_SIZE < sx; cx++) {
      const x0 = cx * WORLD_CHUNK_SIZE;
      const z0 = cz * WORLD_CHUNK_SIZE;
      chunks.push({
        key: `${cx},${cz}`,
        cx,
        cz,
        x0,
        x1: Math.min(sx, x0 + WORLD_CHUNK_SIZE),
        z0,
        z1: Math.min(sz, z0 + WORLD_CHUNK_SIZE),
      });
    }
  }
  return chunks;
}

/**
 * FNV-1a content hash of the blocks a chunk's geometry depends on: its own columns plus a
 * 1-column horizontal border (face culling / AO read neighbours one block outside the chunk).
 * Palette index semantics must stay stable for hashes to be comparable — callers only reuse
 * hashes when the palette is a compatible extension of the previous one.
 */
export function hashWorldChunk(
  world: WorldSnapshot,
  chunk: Pick<WorldChunkInfo, 'x0' | 'x1' | 'z0' | 'z1'>,
): number {
  const [sx, sy, sz] = world.size;
  const blocks = world.blocks;
  const x0 = Math.max(0, chunk.x0 - 1);
  const x1 = Math.min(sx, chunk.x1 + 1);
  const z0 = Math.max(0, chunk.z0 - 1);
  const z1 = Math.min(sz, chunk.z1 + 1);
  let h = 2166136261;
  for (let ly = 0; ly < sy; ly++) {
    const yOff = sz * ly;
    for (let lz = z0; lz < z1; lz++) {
      const rowBase = sx * (lz + yOff);
      for (let lx = x0; lx < x1; lx++) {
        h ^= blocks[rowBase + lx] | 0;
        h = Math.imul(h, 16777619);
      }
    }
  }
  h ^= h >>> 16;
  h = Math.imul(h, 2246822507);
  h ^= h >>> 13;
  h = Math.imul(h, 3266489909);
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * Builds chunk geometries for one snapshot. The context (palette tables/atlas lookups) is shared
 * across all chunks built by the same mesher instance, so rebuilding a few chunks is cheap.
 */
export class WorldChunkMesher {
  private readonly ctx: WorldMeshContext;

  constructor(world: WorldSnapshot) {
    this.ctx = new WorldMeshContext(world);
  }

  build(chunk: WorldChunkInfo, hash: number): WorldChunkGeometry {
    // World chunks render with MeshBasicMaterial + custom per-tile UV clamp/tiling shader (no normals needed).
    const out: WorldMeshOutput = {
      solid: new GeomBuilder(false, true),
      opaque: new GeomBuilder(false, true),
      transparent: new GeomBuilder(false, true),
      unknown: new GeomBuilder(false, false),
    };
    const offsetX = this.ctx.origin.x + chunk.x0;
    const offsetY = this.ctx.origin.y;
    const offsetZ = this.ctx.origin.z + chunk.z0;
    const stats = this.ctx.meshRegion(out, chunk.x0, chunk.x1, chunk.z0, chunk.z1, offsetX, offsetY, offsetZ, true);
    return {
      key: chunk.key,
      cx: chunk.cx,
      cz: chunk.cz,
      hash,
      offsetX,
      offsetY,
      offsetZ,
      solid: out.solid.toGeometry(),
      opaque: out.opaque.toGeometry(),
      transparent: out.transparent.toGeometry(),
      unknown: out.unknown.toGeometry(),
      ...stats,
    };
  }
}

export interface WorldChunkDiff {
  /** Chunks whose border-inclusive content hash changed (or that are new). */
  dirty: Set<string>;
  /** Chunk keys that disappeared from the snapshot. */
  removed: string[];
  /** True when any chunk was added, removed or had its content changed. */
  changed: boolean;
}

/**
 * Compares per-chunk content hashes between two snapshots of the same layout/palette.
 * Because `hashWorldChunk` includes the 1-column border, a changed block only dirties the
 * chunk(s) whose geometry actually reads it (1 chunk when interior, 2-4 at chunk borders).
 */
export function diffWorldChunkHashes(
  prev: Map<string, number> | null | undefined,
  next: Map<string, number>,
): WorldChunkDiff {
  const dirty = new Set<string>();
  const removed: string[] = [];
  if (!prev) {
    for (const key of next.keys()) dirty.add(key);
    return { dirty, removed, changed: next.size > 0 };
  }
  for (const [key, hash] of next) {
    if (!prev.has(key) || prev.get(key) !== hash) dirty.add(key);
  }
  for (const key of prev.keys()) {
    if (!next.has(key)) removed.push(key);
  }
  return { dirty, removed, changed: dirty.size > 0 || removed.length > 0 };
}
