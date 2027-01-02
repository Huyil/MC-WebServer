import * as THREE from 'three';
import {
  clientAssets,
  type BakedElement,
  type BlockAtlasIndex,
  type BlockModelRef,
  type BlockStateModels,
  type ModelFaceDir,
  type ObjMeshData,
} from '../lib/assets';
import {
  CREATE_PARTIALS,
  type CreatePartialElement,
  type CreatePartialFaceDir,
} from './createPartials.generated';

export const CREATE_KINETIC_BLOCKS = new Set<string>([
  'create:cogwheel',
  'create:large_cogwheel',
  'create:shaft',
  'create:water_wheel',
  'create:large_water_wheel',
  'create:crushing_wheel',
  'create:flywheel',
  'create:hand_crank',
  'create:gantry_shaft',
  'create_enchantment_industry:mechanical_grindstone',
]);

export function isCreateKineticBlock(blockId: string): boolean {
  return CREATE_KINETIC_BLOCKS.has(blockId);
}

/**
 * Create blocks whose blockstate JSON is only the static casing. Flywheel draws their rotating
 * shafts / cogs / machine heads as separate partial models on top of that casing, so the static
 * mesher keeps meshing the casing and WorldCanvas adds an animated overlay instance for these.
 */
export const CREATE_KINETIC_OVERLAY_BLOCKS = new Set<string>([
  'create:gearbox',
  'create:mechanical_press',
  'create:mechanical_mixer',
  'create:belt',
  'create:creative_motor',
  'create:mechanical_drill',
  'create:mechanical_saw',
  'create:mechanical_pump',
  'create:encased_fan',
  'create:millstone',
  'create:andesite_encased_shaft',
  'create:brass_encased_shaft',
  'create:andesite_encased_cogwheel',
  'create:brass_encased_cogwheel',
  'create:andesite_encased_large_cogwheel',
  'create:brass_encased_large_cogwheel',
  'create:clutch',
  'create:gearshift',
]);

export function isCreateKineticOverlayBlock(blockId: string): boolean {
  return CREATE_KINETIC_OVERLAY_BLOCKS.has(blockId);
}

/**
 * Limits kinetic gear/wheel animation updates to a configurable FPS cap
 * so spinning Create contraptions never starve the WebGL main thread.
 */
export class KineticAnimationClock {
  private fpsLimit: number;
  private accum = 0;

  constructor(fpsLimit = 15) {
    this.fpsLimit = Math.max(0, fpsLimit);
  }

  setFps(fps: number): void {
    this.fpsLimit = Math.max(0, fps);
    this.accum = 0;
  }

  getFps(): number {
    return this.fpsLimit;
  }

  consumeStep(dt: number): number {
    if (this.fpsLimit <= 0) return 0;
    const interval = 1 / this.fpsLimit;
    this.accum += Math.max(0, dt);
    if (this.accum < interval) return 0;
    const step = Math.min(0.25, this.accum);
    this.accum = this.accum % interval;
    return step;
  }
}

type Axis = 'x' | 'y' | 'z';

function inferAxis(props?: Record<string, string>, extra?: Record<string, unknown>): Axis {
  const raw = String(extra?.createAxis ?? props?.axis ?? '').toLowerCase();
  if (raw === 'x' || raw === 'y' || raw === 'z') return raw;
  const facing = String(props?.facing ?? '').toLowerCase();
  if (facing === 'east' || facing === 'west') return 'x';
  if (facing === 'north' || facing === 'south') return 'z';
  return 'y';
}

function rotatePointAxis(
  p: [number, number, number],
  origin: [number, number, number],
  axis: Axis,
  angleDeg: number,
  rescale = false,
): [number, number, number] {
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const scale = rescale ? 1 / Math.max(0.5, Math.abs(c)) : 1;
  let x = p[0] - origin[0];
  let y = p[1] - origin[1];
  let z = p[2] - origin[2];
  if (axis === 'x') {
    const ny = y * c - z * s;
    const nz = y * s + z * c;
    y = ny * scale;
    z = nz * scale;
  } else if (axis === 'y') {
    const nx = x * c + z * s;
    const nz = -x * s + z * c;
    x = nx * scale;
    z = nz * scale;
  } else {
    const nx = x * c - y * s;
    const ny = x * s + y * c;
    x = nx * scale;
    y = ny * scale;
  }
  return [x + origin[0], y + origin[1], z + origin[2]];
}

function shadeFromNormal(nx: number, ny: number, nz: number): number {
  const ax = Math.abs(nx);
  const ay = Math.abs(ny);
  const az = Math.abs(nz);
  if (ay >= ax && ay >= az) return ny >= 0 ? 1.0 : 0.56;
  if (az >= ax) return 0.85;
  return 0.74;
}

interface AtlasTexRect {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
  wPx: number;
  hPx: number;
}

function lookupAtlasRect(
  atlas: BlockAtlasIndex | null,
  texKey: string,
): AtlasTexRect | null {
  if (!atlas || !texKey) return null;
  const clean = texKey;
  const colonIdx = clean.indexOf(':');
  const rawPath = colonIdx >= 0 ? clean.slice(colonIdx + 1) : clean;
  const shortName = rawPath.split('/').pop() ?? rawPath;
  const entry =
    atlas.textures[clean] ||
    atlas.textures[clean.replace(/^minecraft:/, '')] ||
    atlas.textures[clean.includes(':') ? clean : `minecraft:${clean}`] ||
    atlas.textures[`minecraft:${rawPath}`] ||
    atlas.textures[`minecraft:block/${shortName}`] ||
    atlas.textures[`create:block/${shortName}`] ||
    atlas.textures['minecraft:block/stone'];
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

function shrinkRawUv(
  rawUv: [number, number, number, number],
  rect: AtlasTexRect,
  epsPx = 0.005,
): [number, number, number, number] {
  const [ru0, rv0, ru1, rv1] = rawUv;
  const spanU = (Math.abs(ru1 - ru0) / 16) * rect.wPx;
  const spanV = (Math.abs(rv1 - rv0) / 16) * rect.hPx;
  const shrinkU = spanU > 1e-6 ? Math.min(0.05, epsPx / spanU) : 0;
  const shrinkV = spanV > 1e-6 ? Math.min(0.05, epsPx / spanV) : 0;
  return [
    ru0 + (ru1 - ru0) * shrinkU,
    rv0 + (rv1 - rv0) * shrinkV,
    ru1 - (ru1 - ru0) * shrinkU,
    rv1 - (rv1 - rv0) * shrinkV,
  ];
}

function clampObjUv(t: number, sizePx: number, epsPx = 0.005): number {
  const pad = sizePx > 0 ? Math.min(0.05, epsPx / sizePx) : 0;
  return Math.max(pad, Math.min(1 - pad, t));
}

/** Preserve [0, 1] inclusive UVs so UV=1.0 never wraps back to 0.0 */
function wrapUv01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  if (v >= 0 && v <= 1) return v;
  const m = ((v % 1) + 1) % 1;
  return m === 0 && v > 0 ? 1 : m;
}

function resolveRefs(def: BlockStateModels, props?: Record<string, string>): BlockModelRef[] {
  if (def.variants) {
    if (def.variants['']) return def.variants[''];
    let best: BlockModelRef[] | null = null;
    let bestScore = -1;
    for (const [key, refs] of Object.entries(def.variants)) {
      const pairs = key.split(',').filter(Boolean);
      let ok = true;
      for (const pair of pairs) {
        const [pk, pv] = pair.split('=');
        if (props?.[pk] !== pv) {
          ok = false;
          break;
        }
      }
      if (ok && pairs.length > bestScore) {
        bestScore = pairs.length;
        best = refs;
      }
    }
    if (best) return best;
    return Object.values(def.variants)[0] ?? [];
  }
  return [];
}

function getElementFace(
  dir: ModelFaceDir,
  f: [number, number, number],
  t: [number, number, number],
): { verts: [number, number, number][]; normal: [number, number, number] } {
  const x0 = Math.min(f[0], t[0]);
  const x1 = Math.max(f[0], t[0]);
  const y0 = Math.min(f[1], t[1]);
  const y1 = Math.max(f[1], t[1]);
  const z0 = Math.min(f[2], t[2]);
  const z1 = Math.max(f[2], t[2]);
  switch (dir) {
    case 'up':
      return { verts: [[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]], normal: [0, 1, 0] };
    case 'down':
      return { verts: [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], normal: [0, -1, 0] };
    case 'south':
      return { verts: [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], normal: [0, 0, 1] };
    case 'north':
      return { verts: [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]], normal: [0, 0, -1] };
    case 'east':
      return { verts: [[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]], normal: [1, 0, 0] };
    case 'west':
      return { verts: [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], normal: [-1, 0, 0] };
  }
}

export function buildElementKineticGeometry(
  blockId: string,
  props: Record<string, string> | undefined,
  atlas: BlockAtlasIndex | null,
): THREE.BufferGeometry | null {
  const bm = clientAssets.blockModels;
  const def = bm?.states[blockId];
  if (!bm || !def) return null;
  const refs = resolveRefs(def, props);
  if (refs.length === 0) return null;

  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  for (const ref of refs) {
    const elements: BakedElement[] = bm.models[ref.m] ?? [];
    const rotX = ref.x ?? 0;
    const rotY = ref.y ?? 0;
    for (const el of elements) {
      for (const [dir, face] of Object.entries(el.faces) as Array<[ModelFaceDir, NonNullable<BakedElement['faces'][ModelFaceDir]>]>) {
        const rect = lookupAtlasRect(atlas, face.tex);
        if (!rect) continue;
        const { verts, normal } = getElementFace(dir, el.from, el.to);
        const fNorm = rotatePointAxis(
          rotatePointAxis(normal, [0, 0, 0], 'x', -rotX, false),
          [0, 0, 0],
          'y',
          -rotY,
          false,
        );
        const shade = shadeFromNormal(fNorm[0], fNorm[1], fNorm[2]);

        const rawUv = shrinkRawUv(face.uv ?? [0, 0, 16, 16], rect);
        let cornerUvs: [number, number][] = [
          [rawUv[0] / 16, rawUv[3] / 16],
          [rawUv[2] / 16, rawUv[3] / 16],
          [rawUv[2] / 16, rawUv[1] / 16],
          [rawUv[0] / 16, rawUv[1] / 16],
        ];
        if (face.rot) {
          const steps = ((Math.round(face.rot / 90) % 4) + 4) % 4;
          if (steps > 0) {
            cornerUvs = [
              cornerUvs[(0 + steps) % 4],
              cornerUvs[(1 + steps) % 4],
              cornerUvs[(2 + steps) % 4],
              cornerUvs[(3 + steps) % 4],
            ];
          }
        }

        const baseVert = positions.length / 3;
        for (let i = 0; i < 4; i++) {
          let p: [number, number, number] = [verts[i][0], verts[i][1], verts[i][2]];
          if (el.rot) {
            p = rotatePointAxis(p, el.rot.origin, el.rot.axis, el.rot.angle, Boolean(el.rot.rescale));
          }
          if (rotX) p = rotatePointAxis(p, [8, 8, 8], 'x', -rotX, false);
          if (rotY) p = rotatePointAxis(p, [8, 8, 8], 'y', -rotY, false);
          // Centered at local (0, 0, 0) so rotation around block center is exact
          positions.push((p[0] - 8) / 16, (p[1] - 8) / 16, (p[2] - 8) / 16);
          const [u, v] = cornerUvs[i];
          uvs.push(rect.u0 + u * (rect.u1 - rect.u0), rect.v1 - v * (rect.v1 - rect.v0));
          colors.push(shade, shade, shade);
        }
        indices.push(baseVert, baseVert + 1, baseVert + 2, baseVert, baseVert + 2, baseVert + 3);
      }
    }
  }

  if (positions.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export function buildObjKineticGeometry(
  objMesh: ObjMeshData,
  axis: Axis,
  atlas: BlockAtlasIndex | null,
): THREE.BufferGeometry | null {
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  // Create OBJ wheels are authored around the Y axis by default (or centered around (0.5, 0.5, 0.5)).
  // Measure bounding box to center accurately at (0, 0, 0).
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;
  for (const part of objMesh.parts) {
    for (let i = 0; i < part.positions.length; i += 3) {
      const x = part.positions[i];
      const y = part.positions[i + 1];
      const z = part.positions[i + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
  }
  const cx = Number.isFinite(minX) ? (minX + maxX) / 2 : 0.5;
  const cy = Number.isFinite(minY) ? (minY + maxY) / 2 : 0.5;
  const cz = Number.isFinite(minZ) ? (minZ + maxZ) / 2 : 0.5;

  // Detect natural thin axis (wheel axle axis)
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const spanZ = maxZ - minZ;
  const naturalAxis: Axis = spanY <= spanX && spanY <= spanZ ? 'y' : spanX <= spanZ ? 'x' : 'z';

  const rotForAxis = (p: [number, number, number]): [number, number, number] => {
    if (naturalAxis === axis) return p;
    if (naturalAxis === 'y' && axis === 'x') return rotatePointAxis(p, [0, 0, 0], 'z', -90);
    if (naturalAxis === 'y' && axis === 'z') return rotatePointAxis(p, [0, 0, 0], 'x', 90);
    if (naturalAxis === 'z' && axis === 'y') return rotatePointAxis(p, [0, 0, 0], 'x', -90);
    if (naturalAxis === 'z' && axis === 'x') return rotatePointAxis(p, [0, 0, 0], 'y', 90);
    if (naturalAxis === 'x' && axis === 'y') return rotatePointAxis(p, [0, 0, 0], 'z', 90);
    if (naturalAxis === 'x' && axis === 'z') return rotatePointAxis(p, [0, 0, 0], 'y', -90);
    return p;
  };

  for (const part of objMesh.parts) {
    const rect = lookupAtlasRect(atlas, part.tex);
    const baseVert = positions.length / 3;
    const vCount = part.positions.length / 3;

    for (let i = 0; i < vCount; i++) {
      const lx = part.positions[i * 3] - cx;
      const ly = part.positions[i * 3 + 1] - cy;
      const lz = part.positions[i * 3 + 2] - cz;
      const rp = rotForAxis([lx, ly, lz]);
      positions.push(rp[0], rp[1], rp[2]);

      const nx = part.normals[i * 3] ?? 0;
      const ny = part.normals[i * 3 + 1] ?? 1;
      const nz = part.normals[i * 3 + 2] ?? 0;
      const rn = rotForAxis([nx, ny, nz]);
      const shade = shadeFromNormal(rn[0], rn[1], rn[2]);
      colors.push(shade, shade, shade);

      // Wrap UVs into [0, 1] safely before mapping into the packed texture atlas
      const uWrap = wrapUv01(part.uvs[i * 2] ?? 0);
      const vWrap = wrapUv01(part.uvs[i * 2 + 1] ?? 0);
      if (rect) {
        const uC = clampObjUv(uWrap, rect.wPx);
        const vC = clampObjUv(vWrap, rect.hPx);
        uvs.push(rect.u0 + uC * (rect.u1 - rect.u0), rect.v1 - vC * (rect.v1 - rect.v0));
      } else {
        uvs.push(0, 0);
      }
    }
    for (const idx of part.indices) {
      indices.push(baseVert + idx);
    }
  }

  if (positions.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export function buildStaticObjGeometry(
  objMesh: ObjMeshData,
  props: Record<string, string> | undefined,
  atlas: BlockAtlasIndex | null,
): THREE.BufferGeometry | null {
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const facing = String(props?.facing ?? '').toLowerCase();
  const yawDeg =
    facing === 'east' ? -90 : facing === 'south' ? 180 : facing === 'west' ? 90 : 0;

  for (const part of objMesh.parts) {
    const rect = lookupAtlasRect(atlas, part.tex);
    const baseVert = positions.length / 3;
    const vCount = part.positions.length / 3;

    for (let i = 0; i < vCount; i++) {
      const lx = part.positions[i * 3] - 0.5;
      const ly = part.positions[i * 3 + 1] - 0.5;
      const lz = part.positions[i * 3 + 2] - 0.5;
      const rp = yawDeg !== 0 ? rotatePointAxis([lx, ly, lz], [0, 0, 0], 'y', yawDeg) : ([lx, ly, lz] as [number, number, number]);
      positions.push(rp[0], rp[1], rp[2]);

      const nx = part.normals[i * 3] ?? 0;
      const ny = part.normals[i * 3 + 1] ?? 1;
      const nz = part.normals[i * 3 + 2] ?? 0;
      const rn = yawDeg !== 0 ? rotatePointAxis([nx, ny, nz], [0, 0, 0], 'y', yawDeg) : ([nx, ny, nz] as [number, number, number]);
      const shade = shadeFromNormal(rn[0], rn[1], rn[2]);
      colors.push(shade, shade, shade);

      const uWrap = wrapUv01(part.uvs[i * 2] ?? 0);
      const vWrap = wrapUv01(part.uvs[i * 2 + 1] ?? 0);
      if (rect) {
        const uC = clampObjUv(uWrap, rect.wPx);
        const vC = clampObjUv(vWrap, rect.hPx);
        uvs.push(rect.u0 + uC * (rect.u1 - rect.u0), rect.v1 - vC * (rect.v1 - rect.v0));
      } else {
        uvs.push(0, 0);
      }
    }
    for (const idx of part.indices) {
      indices.push(baseVert + idx);
    }
  }

  if (positions.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

// ---------------------------------------------------------------------------
// Flywheel-style rotating partial overlays (casing stays in the static mesher)
// ---------------------------------------------------------------------------

type DirName = 'north' | 'south' | 'east' | 'west' | 'up' | 'down';

const DIR_AXIS: Record<DirName, Axis> = {
  north: 'z',
  south: 'z',
  east: 'x',
  west: 'x',
  up: 'y',
  down: 'y',
};
const DIR_SIGN: Record<DirName, number> = { south: 1, east: 1, up: 1, north: -1, west: -1, down: -1 };
const AXIS_POS_DIR: Record<Axis, DirName> = { x: 'east', y: 'up', z: 'south' };
const AXIS_NEG_DIR: Record<Axis, DirName> = { x: 'west', y: 'down', z: 'north' };

function asDir(v: unknown): DirName | null {
  const s = typeof v === 'string' ? v.toLowerCase() : '';
  return s === 'north' || s === 'south' || s === 'east' || s === 'west' || s === 'up' || s === 'down'
    ? s
    : null;
}

function oppositeDir(d: DirName): DirName {
  switch (d) {
    case 'north': return 'south';
    case 'south': return 'north';
    case 'east': return 'west';
    case 'west': return 'east';
    case 'up': return 'down';
    default: return 'up';
  }
}

const AXIS_VEC: Record<Axis, THREE.Vector3> = {
  x: new THREE.Vector3(1, 0, 0),
  y: new THREE.Vector3(0, 1, 0),
  z: new THREE.Vector3(0, 0, 1),
};
const SPIN_TMP = new THREE.Quaternion();

function quatAxisDeg(axis: Axis, deg: number): THREE.Quaternion {
  return new THREE.Quaternion().setFromAxisAngle(AXIS_VEC[axis], (deg * Math.PI) / 180);
}

/** Rotation mapping a partial authored pointing +Z (south) onto a world direction. */
function quatSouthTo(dir: DirName): THREE.Quaternion {
  switch (dir) {
    case 'north': return quatAxisDeg('y', 180);
    case 'east': return quatAxisDeg('y', 90);
    case 'west': return quatAxisDeg('y', -90);
    case 'up': return quatAxisDeg('x', -90);
    case 'down': return quatAxisDeg('x', 90);
    default: return new THREE.Quaternion();
  }
}

/** Rotation mapping a partial authored along +Y (up) onto a world axis. */
function quatUpToAxis(axis: Axis): THREE.Quaternion {
  if (axis === 'x') return quatAxisDeg('z', -90);
  if (axis === 'z') return quatAxisDeg('x', 90);
  return new THREE.Quaternion();
}

function axisProp(props?: Record<string, string>): Axis {
  const a = String(props?.axis ?? '').toLowerCase();
  return a === 'x' || a === 'z' ? a : 'y';
}

/** Build geometry (centered on the block center, in blocks) from an extracted Create partial model. */
function buildPartialGeometry(partialKey: string, atlas: BlockAtlasIndex | null): THREE.BufferGeometry | null {
  const elements: CreatePartialElement[] | undefined = CREATE_PARTIALS[partialKey];
  if (!elements || !atlas) return null;
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  for (const el of elements) {
    for (const [dir, face] of Object.entries(el.faces) as Array<
      [CreatePartialFaceDir, NonNullable<CreatePartialElement['faces'][CreatePartialFaceDir]>]
    >) {
      const rect = lookupAtlasRect(atlas, face.tex);
      if (!rect) continue;
      const { verts, normal } = getElementFace(dir, el.from, el.to);
      const fNorm = el.rot
        ? rotatePointAxis(normal, [0, 0, 0], el.rot.axis, -el.rot.angle, false)
        : normal;
      const shade = shadeFromNormal(fNorm[0], fNorm[1], fNorm[2]);

      const rawUv = shrinkRawUv(face.uv ?? [0, 0, 16, 16], rect);
      let cornerUvs: [number, number][] = [
        [rawUv[0] / 16, rawUv[3] / 16],
        [rawUv[2] / 16, rawUv[3] / 16],
        [rawUv[2] / 16, rawUv[1] / 16],
        [rawUv[0] / 16, rawUv[1] / 16],
      ];
      if (face.rot) {
        const steps = ((Math.round(face.rot / 90) % 4) + 4) % 4;
        if (steps > 0) {
          cornerUvs = [
            cornerUvs[(0 + steps) % 4],
            cornerUvs[(1 + steps) % 4],
            cornerUvs[(2 + steps) % 4],
            cornerUvs[(3 + steps) % 4],
          ];
        }
      }

      const baseVert = positions.length / 3;
      for (let i = 0; i < 4; i++) {
        let p: [number, number, number] = [verts[i][0], verts[i][1], verts[i][2]];
        if (el.rot) {
          p = rotatePointAxis(p, el.rot.origin, el.rot.axis, el.rot.angle, Boolean(el.rot.rescale));
        }
        positions.push((p[0] - 8) / 16, (p[1] - 8) / 16, (p[2] - 8) / 16);
        const [u, v] = cornerUvs[i];
        uvs.push(rect.u0 + u * (rect.u1 - rect.u0), rect.v1 - v * (rect.v1 - rect.v0));
        colors.push(shade, shade, shade);
      }
      indices.push(baseVert, baseVert + 1, baseVert + 2, baseVert, baseVert + 2, baseVert + 3);
    }
  }

  if (positions.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

// --- Belt scrolling texture (tileable crop of the atlas) -------------------

let beltScrollBase: THREE.CanvasTexture | null = null;
let beltScrollSource: HTMLImageElement | null = null;

function getBeltScrollTexture(): THREE.CanvasTexture | null {
  const img = clientAssets.atlasImageEl;
  const atlas = clientAssets.blockAtlas;
  const entry = atlas?.textures['create:block/belt_scroll'];
  if (!img || !entry || !img.complete || !img.naturalWidth || !img.naturalHeight) return null;
  if (beltScrollBase && beltScrollSource === img) return beltScrollBase;
  try {
    const sx = Math.round(entry.u * img.naturalWidth);
    const sy = Math.round(entry.v * img.naturalHeight);
    const w = Math.max(1, Math.round(entry.w * img.naturalWidth));
    const h = Math.max(1, Math.round(entry.h * img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const c2d = canvas.getContext('2d');
    if (!c2d) return null;
    c2d.imageSmoothingEnabled = false;
    c2d.drawImage(img, sx, sy, w, h, 0, 0, w, h);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    beltScrollBase = tex;
    beltScrollSource = img;
    return tex;
  } catch {
    return null;
  }
}

function buildBeltOverlayGeometry(props?: Record<string, string>): THREE.BufferGeometry | null {
  const facing = asDir(props?.facing) ?? 'north';
  const horizontalFacing: DirName =
    facing === 'east' || facing === 'west' || facing === 'north' || facing === 'south' ? facing : 'north';
  const slope = String(props?.slope ?? 'horizontal');
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const pushQuad = (
    p0: [number, number, number], p1: [number, number, number],
    p2: [number, number, number], p3: [number, number, number],
    uv0: [number, number], uv1: [number, number], uv2: [number, number], uv3: [number, number],
  ): void => {
    const base = positions.length / 3;
    positions.push(...p0, ...p1, ...p2, ...p3);
    uvs.push(uv0[0], uv0[1], uv1[0], uv1[1], uv2[0], uv2[1], uv3[0], uv3[1]);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  const halfW = 0.44;
  const axis = DIR_AXIS[horizontalFacing];
  if (slope === 'vertical') {
    // The mesher's vertical belt slab spans full height; scroll both large faces.
    const yBot = -0.5;
    const yTop = 0.5;
    for (const s of [-1, 1]) {
      const off = s * 0.315;
      if (axis === 'x') {
        pushQuad(
          [off, yBot, halfW], [off, yBot, -halfW], [off, yTop, -halfW], [off, yTop, halfW],
          [0, 0], [1, 0], [1, 1], [0, 1],
        );
      } else {
        pushQuad(
          [halfW, yBot, off], [-halfW, yBot, off], [-halfW, yTop, off], [halfW, yTop, off],
          [0, 0], [1, 0], [1, 1], [0, 1],
        );
      }
    }
  } else {
    // horizontal / upward / downward / sideways: scrolling strip on the slab's top surface
    const y = 0.315;
    const sign = DIR_SIGN[horizontalFacing];
    if (axis === 'x') {
      const xb = -sign * 0.5;
      const xf = sign * 0.5;
      pushQuad(
        [xb, y, halfW], [xb, y, -halfW], [xf, y, -halfW], [xf, y, halfW],
        [0, 0], [1, 0], [1, 1], [0, 1],
      );
    } else {
      const zb = -sign * 0.5;
      const zf = sign * 0.5;
      pushQuad(
        [halfW, y, zb], [-halfW, y, zb], [-halfW, y, zf], [halfW, y, zf],
        [0, 0], [1, 0], [1, 1], [0, 1],
      );
    }
  }
  if (positions.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

// --- Overlay rig ------------------------------------------------------------

type RotorRole = 'rotor' | 'pressHead' | 'mixerHead' | 'mixerPole';
type RotorMode = 'plain' | 'gearbox' | 'clutch' | 'gearshift' | 'fan';

interface OverlayRotor {
  mesh: THREE.Mesh;
  axis: Axis;
  role: RotorRole;
  mode: RotorMode;
  dir: DirName | null;
  angle: number;
  baseQuat: THREE.Quaternion;
}

interface OverlayBelt {
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
  material: THREE.MeshBasicMaterial;
  texture: THREE.Texture;
}

interface OverlayRig {
  root: THREE.Group;
  rotors: OverlayRotor[];
  belt: OverlayBelt | null;
  headKind: 'press' | 'mixer' | null;
}

function buildCreateOverlayRig(
  blockId: string,
  props: Record<string, string> | undefined,
  material: THREE.Material,
  atlas: BlockAtlasIndex | null,
): OverlayRig | null {
  const root = new THREE.Group();
  const rotors: OverlayRotor[] = [];
  let belt: OverlayBelt | null = null;
  let headKind: 'press' | 'mixer' | null = null;

  const addPart = (
    partial: string,
    baseQuat: THREE.Quaternion,
    axis: Axis,
    opts: { role?: RotorRole; mode?: RotorMode; dir?: DirName } = {},
  ): OverlayRotor | null => {
    const geo = buildPartialGeometry(partial, atlas);
    if (!geo) return null;
    const mesh = new THREE.Mesh(geo, material);
    mesh.quaternion.copy(baseQuat);
    root.add(mesh);
    const rotor: OverlayRotor = {
      mesh,
      axis,
      role: opts.role ?? 'rotor',
      mode: opts.mode ?? 'plain',
      dir: opts.dir ?? null,
      angle: 0,
      baseQuat: baseQuat.clone(),
    };
    rotors.push(rotor);
    return rotor;
  };

  switch (blockId) {
    case 'create:gearbox': {
      const ax = axisProp(props);
      for (const d of ['north', 'south', 'east', 'west', 'up', 'down'] as DirName[]) {
        if (DIR_AXIS[d] === ax) continue;
        addPart('shaft_half', quatSouthTo(d), DIR_AXIS[d], { mode: 'gearbox', dir: d });
      }
      break;
    }
    case 'create:mechanical_press': {
      // MechanicalPressBlock.getRotationAxis(state) = HORIZONTAL_FACING.getAxis(): the shaft runs
      // through the casing along the facing axis (X for east/west, Z for north/south) and shows
      // through the front/back shaft openings. PressVisual is a ShaftVisual (SHAFT partial only).
      const facing = asDir(props?.facing) ?? 'south';
      const shaftAxis: Axis = facing === 'east' || facing === 'west' ? 'x' : 'z';
      addPart('shaft', quatUpToAxis(shaftAxis), shaftAxis);
      addPart('mechanical_press/head', quatSouthTo(facing), 'y', { role: 'pressHead' });
      headKind = 'press';
      break;
    }
    case 'create:mechanical_mixer': {
      addPart('cogwheel_shaftless', quatUpToAxis('y'), 'y');
      addPart('mechanical_mixer/head', quatUpToAxis('y'), 'y', { role: 'mixerHead' });
      addPart('mechanical_mixer/pole', quatUpToAxis('y'), 'y', { role: 'mixerPole' });
      headKind = 'mixer';
      break;
    }
    case 'create:creative_motor': {
      const facing = asDir(props?.facing) ?? 'north';
      addPart('shaft_half', quatSouthTo(facing), DIR_AXIS[facing]);
      break;
    }
    case 'create:mechanical_drill': {
      const facing = asDir(props?.facing) ?? 'north';
      addPart('mechanical_drill/head', quatSouthTo(facing), DIR_AXIS[facing]);
      break;
    }
    case 'create:mechanical_pump': {
      const facing = asDir(props?.facing) ?? 'north';
      addPart('mechanical_pump/cog', quatSouthTo(facing), DIR_AXIS[facing]);
      break;
    }
    case 'create:encased_fan': {
      // FanVisual: shaft half and propeller both point away from the facing direction.
      const facing = asDir(props?.facing) ?? 'north';
      const back = oppositeDir(facing);
      addPart('shaft_half', quatSouthTo(back), DIR_AXIS[facing]);
      addPart('encased_fan/propeller', quatSouthTo(back), DIR_AXIS[facing], { mode: 'fan' });
      break;
    }
    case 'create:mechanical_saw': {
      const facing = asDir(props?.facing) ?? 'north';
      if (facing === 'east' || facing === 'west' || facing === 'north' || facing === 'south') {
        const shaftDir = oppositeDir(facing);
        addPart('shaft_half', quatSouthTo(shaftDir), DIR_AXIS[shaftDir]);
      } else {
        const ax: Axis = props?.axis_along_first === 'true' ? 'x' : 'z';
        addPart('shaft', quatUpToAxis(ax), ax);
      }
      break;
    }
    case 'create:millstone': {
      addPart('millstone/inner', quatUpToAxis('y'), 'y');
      break;
    }
    case 'create:andesite_encased_shaft':
    case 'create:brass_encased_shaft': {
      const ax = axisProp(props);
      addPart('shaft', quatUpToAxis(ax), ax);
      break;
    }
    case 'create:andesite_encased_cogwheel':
    case 'create:brass_encased_cogwheel':
    case 'create:andesite_encased_large_cogwheel':
    case 'create:brass_encased_large_cogwheel': {
      const ax = axisProp(props);
      const large = blockId.endsWith('_large_cogwheel');
      addPart(large ? 'large_cogwheel_shaftless' : 'cogwheel_shaftless', quatUpToAxis(ax), ax);
      if (props?.top_shaft === 'true') {
        const d = AXIS_POS_DIR[ax];
        addPart('shaft_half', quatSouthTo(d), ax, { dir: d });
      }
      if (props?.bottom_shaft === 'true') {
        const d = AXIS_NEG_DIR[ax];
        addPart('shaft_half', quatSouthTo(d), ax, { dir: d });
      }
      break;
    }
    case 'create:clutch':
    case 'create:gearshift': {
      const ax = axisProp(props);
      const mode: RotorMode = blockId === 'create:clutch' ? 'clutch' : 'gearshift';
      for (const d of [AXIS_POS_DIR[ax], AXIS_NEG_DIR[ax]]) {
        addPart('shaft_half', quatSouthTo(d), ax, { mode, dir: d });
      }
      break;
    }
    case 'create:belt': {
      if (props?.casing === 'true') break;
      const base = getBeltScrollTexture();
      const geo = buildBeltOverlayGeometry(props);
      if (base && geo) {
        const tex = base.clone();
        tex.needsUpdate = true;
        const mat = new THREE.MeshBasicMaterial({
          map: tex,
          side: THREE.DoubleSide,
          alphaTest: 0.05,
        });
        const mesh = new THREE.Mesh(geo, mat);
        root.add(mesh);
        belt = { mesh, geometry: geo, material: mat, texture: tex };
      }
      break;
    }
    default:
      return null;
  }

  if (rotors.length === 0 && !belt) return null;
  return { root, rotors, belt, headKind };
}

export class CreateKineticInstance {
  readonly mesh: THREE.Object3D;
  readonly blockId: string;
  axis: Axis;
  speedRpm = 0;
  private angle = 0;
  private readonly phaseOffset: number;
  private readonly legacyGeometry: THREE.BufferGeometry | null;
  private readonly overlay: OverlayRig | null;
  // Working-animation state (mechanical press / mixer) from bridge `extra`.
  private workRunning = false;
  private workTicks = 0;
  private workPrevTicks = 0;
  private workTickSpeed = 1;
  private workClock = 0;
  private workHeadMode = 1;
  private workHeadOffset = 0;
  private sourceFacing: DirName | null = null;
  private powered = false;

  /**
   * Pass a BufferGeometry for full-dynamic blocks (cogwheel/shaft/OBJ). Pass `null` together with
   * `overlayAtlas` for overlay blocks, which synthesize their rotating parts from partial models.
   */
  constructor(
    blockId: string,
    geometry: THREE.BufferGeometry | null,
    material: THREE.Material,
    wx: number,
    wy: number,
    wz: number,
    props?: Record<string, string>,
    extra?: Record<string, unknown>,
    overlayAtlas?: BlockAtlasIndex | null,
  ) {
    this.blockId = blockId;
    this.axis = inferAxis(props, extra);
    this.overlay = geometry ? null : buildCreateOverlayRig(blockId, props, material, overlayAtlas ?? null);
    this.legacyGeometry = geometry;

    if (this.overlay) {
      this.mesh = this.overlay.root;
      this.phaseOffset = 0;
    } else {
      const legacyMesh = new THREE.Mesh(geometry ?? new THREE.BufferGeometry(), material);
      this.mesh = legacyMesh;
      // Interlock adjacent cogwheel teeth cleanly
      if (blockId === 'create:cogwheel' || blockId === 'create:large_cogwheel') {
        const teeth = blockId === 'create:large_cogwheel' ? 16 : 8;
        this.phaseOffset = ((wx + wy + wz) & 1) === 1 ? Math.PI / teeth : 0;
      } else {
        this.phaseOffset = 0;
      }
    }
    this.mesh.position.set(wx + 0.5, wy + 0.5, wz + 0.5);

    this.setState(props, extra);
    if (this.overlay) this.applyOverlay(0);
    else this.applyRotation();
  }

  /** False when an overlay/geometry could not be built yet (e.g. atlas texture not loaded). */
  isUsable(): boolean {
    if (this.overlay) return true;
    return this.legacyGeometry !== null;
  }

  setState(props?: Record<string, string>, extra?: Record<string, unknown>): void {
    this.axis = inferAxis(props, extra);
    const spd = Number(extra?.createSpeed ?? 0);
    this.speedRpm = Number.isFinite(spd) ? spd : 0;
    this.powered = props?.powered === 'true';
    this.sourceFacing = asDir(extra?.createSource);

    const running = extra?.createRunning === true || extra?.createRunning === 'true';
    const ticksRaw = Number(extra?.createRunningTicks ?? 0);
    const prevRaw = Number(extra?.createPrevTicks ?? 0);
    const ticks = Number.isFinite(ticksRaw) ? ticksRaw : 0;
    const prev = Number.isFinite(prevRaw) ? prevRaw : 0;
    if (running !== this.workRunning || ticks !== this.workTicks || prev !== this.workPrevTicks) {
      this.workClock = 0;
    }
    this.workRunning = running;
    this.workTicks = ticks;
    this.workPrevTicks = prev;
    const tickSpeedRaw = Number(extra?.createTickSpeed ?? 1);
    this.workTickSpeed = Number.isFinite(tickSpeedRaw) && tickSpeedRaw > 0 ? tickSpeedRaw : 1;
    const modeRaw = Number(extra?.createHeadMode ?? 1);
    this.workHeadMode = Number.isFinite(modeRaw) ? modeRaw : 1;
    const hoRaw = Number(extra?.createHeadOffset ?? 0);
    this.workHeadOffset = Number.isFinite(hoRaw) ? hoRaw : 0;
  }

  /** Whether this instance currently has anything to animate (used by the render-loop cap). */
  needsTick(): boolean {
    if (this.workRunning) return true;
    return this.speedRpm !== 0;
  }

  stepAngle(dt: number): void {
    if (this.overlay) {
      this.applyOverlay(dt);
      return;
    }
    if (this.speedRpm === 0) return;
    // 1 RPM = 2*PI / 60 = PI / 30 rad/s
    this.angle += this.speedRpm * (Math.PI / 30) * dt;
    this.applyRotation();
  }

  private applyRotation(): void {
    const r = this.angle + this.phaseOffset;
    this.mesh.rotation.set(
      this.axis === 'x' ? r : 0,
      this.axis === 'y' ? r : 0,
      this.axis === 'z' ? r : 0,
    );
  }

  private rotorFactor(rotor: OverlayRotor): number {
    switch (rotor.mode) {
      case 'gearbox': {
        if (this.speedRpm === 0 || !this.sourceFacing || !rotor.dir) return 1;
        const src = this.sourceFacing;
        const d = rotor.dir;
        if (DIR_AXIS[src] === DIR_AXIS[d]) return src === d ? 1 : -1;
        if (DIR_SIGN[src] === DIR_SIGN[d]) return -1;
        return 1;
      }
      case 'clutch':
        return this.sourceFacing && rotor.dir && rotor.dir !== this.sourceFacing && this.powered ? 0 : 1;
      case 'gearshift':
        return this.sourceFacing && rotor.dir && rotor.dir !== this.sourceFacing && this.powered ? -1 : 1;
      default:
        return 1;
    }
  }

  private applyOverlay(dt: number): void {
    const rig = this.overlay;
    if (!rig) return;
    if (this.workRunning && dt > 0) this.workClock += dt;

    let headOffset = 0;
    let headRpm = 0;
    if (rig.headKind === 'press') {
      if (this.workRunning) {
        // Create PressingBehaviour.getRenderedHeadOffset (decompiled 6.0.10):
        // runningTicks advances by getRunningTickSpeed() every game tick (30 at 256 RPM) through
        // 0..240, then the press finishes. i = abs(runningTicks):
        //   i < 160  -> clamp((ticks / 240 * 2)^3, 0, 1)   (rapidly pushes the head down)
        //   i >= 160 -> clamp((240 - ticks) / 240 * 3, 0, 1) (retracts)
        let t = this.workTicks + this.workClock * 20 * this.workTickSpeed;
        t = ((t % 240) + 240) % 240;
        let off: number;
        if (t < 160) {
          off = Math.min(1, Math.max(0, Math.pow((t / 240) * 2, 3)));
        } else {
          off = Math.min(1, Math.max(0, ((240 - t) / 240) * 3));
        }
        headOffset = off * this.workHeadMode;
      } else {
        headOffset = 0;
      }
    } else if (rig.headKind === 'mixer') {
      const ticks = Math.max(0, Math.min(40, this.workTicks + this.workClock * 20 * this.workTickSpeed));
      let off = 0;
      if (this.workRunning) {
        if (ticks < 20) {
          const f = ticks / 20;
          off = (2 - Math.cos(f * Math.PI * 2)) / 2 - 0.5;
        } else if (ticks <= 20) {
          off = 1;
        } else {
          const i = 40 - ticks;
          const f = i / 20;
          off = (2 - Math.cos(f * Math.PI * 2)) / 2 - 0.5;
        }
      }
      headOffset = off + 0.4375;
      // MechanicalMixerBlockEntity.getRenderedHeadRotationSpeed, in RPM-equivalent units.
      let hs: number;
      if (this.workRunning) {
        hs = ticks < 15 ? this.speedRpm : ticks <= 20 ? this.speedRpm * 2 : this.speedRpm;
      } else {
        hs = this.speedRpm / 2;
      }
      headRpm = hs * 2;
    } else if (this.workHeadOffset !== 0) {
      headOffset = this.workHeadOffset;
    }

    for (const rotor of rig.rotors) {
      switch (rotor.role) {
        case 'pressHead':
          rotor.mesh.position.y = -headOffset;
          break;
        case 'mixerPole':
          rotor.mesh.position.y = -headOffset;
          break;
        case 'mixerHead': {
          rotor.mesh.position.y = -headOffset;
          if (headRpm !== 0 && dt > 0) rotor.angle += headRpm * (Math.PI / 30) * dt;
          SPIN_TMP.setFromAxisAngle(AXIS_VEC[rotor.axis], rotor.angle);
          rotor.mesh.quaternion.copy(SPIN_TMP).multiply(rotor.baseQuat);
          break;
        }
        default: {
          let rpm = this.speedRpm * this.rotorFactor(rotor);
          if (rotor.mode === 'fan') {
            // FanVisual.getFanSpeed(): speed * 5, clamped to ±(80..1280) RPM-equivalent.
            const base = this.speedRpm * 5;
            rpm = base > 0 ? Math.min(1280, Math.max(80, base)) : base < 0 ? Math.max(-1280, Math.min(-80, base)) : 0;
          }
          if (rpm !== 0 && dt > 0) rotor.angle += rpm * (Math.PI / 30) * dt;
          SPIN_TMP.setFromAxisAngle(AXIS_VEC[rotor.axis], rotor.angle);
          rotor.mesh.quaternion.copy(SPIN_TMP).multiply(rotor.baseQuat);
        }
      }
    }

    if (rig.belt && this.speedRpm !== 0 && dt > 0) {
      const tex = rig.belt.texture;
      // BeltBlockEntity.getBeltMovementSpeed(): rpm / 480 blocks per tick → rpm / 24 blocks per second.
      let next = tex.offset.y - (this.speedRpm / 24) * dt;
      next = ((next % 1) + 1) % 1;
      tex.offset.y = next;
    }
  }

  dispose(): void {
    if (this.overlay) {
      for (const rotor of this.overlay.rotors) rotor.mesh.geometry.dispose();
      if (this.overlay.belt) {
        this.overlay.belt.geometry.dispose();
        this.overlay.belt.material.dispose();
        this.overlay.belt.texture.dispose();
      }
      return;
    }
    this.legacyGeometry?.dispose();
  }
}
