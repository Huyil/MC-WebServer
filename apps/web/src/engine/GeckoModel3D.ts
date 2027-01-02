import * as THREE from 'three';
import type { GeckoLoadedBundle } from '../lib/assets';

type Vec3Arr = [number, number, number];
type FaceKey = 'north' | 'south' | 'east' | 'west' | 'up' | 'down';

interface GeoFaceUv {
  uv: [number, number];
  uv_size?: [number, number];
}

interface GeoCube {
  origin: Vec3Arr;
  size: Vec3Arr;
  inflate?: number;
  mirror?: boolean;
  rotation?: Vec3Arr;
  pivot?: Vec3Arr;
  uv?: [number, number] | Partial<Record<FaceKey, GeoFaceUv>>;
}

interface GeoBone {
  name: string;
  parent?: string;
  pivot?: Vec3Arr;
  rotation?: Vec3Arr;
  mirror?: boolean;
  cubes?: GeoCube[];
}

interface GeoRoot {
  'minecraft:geometry'?: Array<{
    description?: {
      texture_width?: number;
      texture_height?: number;
    };
    bones?: GeoBone[];
  }>;
}

interface KeyframeEntry {
  time: number;
  pre: Vec3Arr;
  post: Vec3Arr;
  easing: string;
}

interface BoneAnimChannels {
  rotation?: KeyframeEntry[];
  position?: KeyframeEntry[];
  scale?: KeyframeEntry[];
}

export interface ParsedGeckoClip {
  name: string;
  length: number;
  loop: boolean;
  bones: Record<string, BoneAnimChannels>;
}

const DEG2RAD = Math.PI / 180;

// Same baked face constants as the world voxel mesh / skeletal entities (entityShading.ts).
const FACE_SHADE: Record<FaceKey, number> = {
  up: 1.0,
  down: 0.52,
  north: 0.84,
  south: 0.84,
  east: 0.72,
  west: 0.72,
};

function applyEasing(name: string, t: number): number {
  const x = Math.max(0, Math.min(1, t));
  switch (name.toLowerCase()) {
    case 'step':
      return 0;
    case 'easeinquad':
      return x * x;
    case 'easeoutquad':
      return 1 - (1 - x) * (1 - x);
    case 'easeinoutquad':
      return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
    case 'easeincubic':
      return x * x * x;
    case 'easeoutcubic':
      return 1 - Math.pow(1 - x, 3);
    case 'easeinoutcubic':
      return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
    case 'easeinsine':
      return 1 - Math.cos((x * Math.PI) / 2);
    case 'easeoutsine':
      return Math.sin((x * Math.PI) / 2);
    case 'easeinoutsine':
      return -(Math.cos(Math.PI * x) - 1) / 2;
    default:
      return x;
  }
}

function toVec3(raw: unknown, fallback: Vec3Arr = [0, 0, 0]): Vec3Arr {
  if (Array.isArray(raw) && raw.length >= 3) {
    const x = Number(raw[0]);
    const y = Number(raw[1]);
    const z = Number(raw[2]);
    return [Number.isFinite(x) ? x : fallback[0], Number.isFinite(y) ? y : fallback[1], Number.isFinite(z) ? z : fallback[2]];
  }
  return fallback;
}

function parseChannel(raw: unknown, defaultVec: Vec3Arr): KeyframeEntry[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  // Format 1: direct [x, y, z]
  if (Array.isArray(raw)) {
    const v = toVec3(raw, defaultVec);
    return [{ time: 0, pre: v, post: v, easing: 'linear' }];
  }
  if (typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  // Format 2: { vector: [x, y, z] }
  if ('vector' in obj) {
    const v = toVec3(obj.vector, defaultVec);
    return [{ time: 0, pre: v, post: v, easing: 'linear' }];
  }
  // Format 3: keyframe map { "0.0": [x,y,z] | { vector, easing, pre, post }, ... }
  const out: KeyframeEntry[] = [];
  for (const [k, val] of Object.entries(obj)) {
    const time = Number(k);
    if (!Number.isFinite(time)) continue;
    if (Array.isArray(val)) {
      const v = toVec3(val, defaultVec);
      out.push({ time, pre: v, post: v, easing: 'linear' });
    } else if (val && typeof val === 'object') {
      const kv = val as Record<string, unknown>;
      const vec = kv.vector !== undefined ? toVec3(kv.vector, defaultVec) : undefined;
      const pre = kv.pre !== undefined ? toVec3(kv.pre, vec ?? defaultVec) : (vec ?? defaultVec);
      const post = kv.post !== undefined ? toVec3(kv.post, vec ?? pre) : (vec ?? pre);
      const easing = typeof kv.easing === 'string' ? kv.easing : 'linear';
      out.push({ time, pre, post, easing });
    }
  }
  out.sort((a, b) => a.time - b.time);
  return out.length > 0 ? out : undefined;
}

export function parseGeckoAnimations(animJson: unknown): Record<string, ParsedGeckoClip> {
  const result: Record<string, ParsedGeckoClip> = {};
  if (!animJson || typeof animJson !== 'object') return result;
  const anims = (animJson as { animations?: Record<string, unknown> }).animations;
  if (!anims || typeof anims !== 'object') return result;

  for (const [name, rawClip] of Object.entries(anims)) {
    if (!rawClip || typeof rawClip !== 'object') continue;
    const rc = rawClip as Record<string, unknown>;
    const rawBones = (rc.bones && typeof rc.bones === 'object' ? rc.bones : {}) as Record<string, Record<string, unknown>>;
    const bones: Record<string, BoneAnimChannels> = {};
    let maxKeyTime = 0;

    for (const [bName, ch] of Object.entries(rawBones)) {
      if (!ch || typeof ch !== 'object') continue;
      const rot = parseChannel(ch.rotation, [0, 0, 0]);
      const pos = parseChannel(ch.position, [0, 0, 0]);
      const scl = parseChannel(ch.scale, [1, 1, 1]);
      for (const arr of [rot, pos, scl]) {
        if (arr && arr.length > 0) {
          maxKeyTime = Math.max(maxKeyTime, arr[arr.length - 1].time);
        }
      }
      if (rot || pos || scl) {
        bones[bName] = { rotation: rot, position: pos, scale: scl };
      }
    }

    const declaredLen = Number(rc.animation_length);
    const length = Number.isFinite(declaredLen) && declaredLen > 0 ? declaredLen : maxKeyTime;
    const loop = rc.loop === true || rc.loop === 'loop';
    result[name] = { name, length, loop, bones };
  }
  return result;
}

export function sampleChannel(frames: KeyframeEntry[] | undefined, time: number, fallback: Vec3Arr): Vec3Arr {
  if (!frames || frames.length === 0) return fallback;
  if (frames.length === 1 || time <= frames[0].time) return frames[0].post;
  const last = frames[frames.length - 1];
  if (time >= last.time) return last.pre;

  for (let i = 0; i < frames.length - 1; i++) {
    const a = frames[i];
    const b = frames[i + 1];
    if (time >= a.time && time <= b.time) {
      const span = b.time - a.time;
      if (span <= 1e-6) return b.post;
      const rawT = (time - a.time) / span;
      const easing = b.easing !== 'linear' ? b.easing : a.easing;
      const t = applyEasing(easing, rawT);
      return [
        a.post[0] + (b.pre[0] - a.post[0]) * t,
        a.post[1] + (b.pre[1] - a.post[1]) * t,
        a.post[2] + (b.pre[2] - a.post[2]) * t,
      ];
    }
  }
  return last.pre;
}

function uvRect(
  u: number,
  v: number,
  w: number,
  h: number,
  texW: number,
  texH: number,
): [number, number, number, number] {
  // With flipY = true on Three.js Canvas/Image Texture, image top is V = 1 and bottom is V = 0
  const u0 = u / texW;
  const u1 = (u + w) / texW;
  const vTop = 1 - v / texH;
  const vBot = 1 - (v + h) / texH;
  return [u0, vTop, u1, vBot];
}

function buildBoneGeometry(
  cubes: GeoCube[],
  bonePivot: Vec3Arr,
  boneMirror: boolean,
  texW: number,
  texH: number,
): THREE.BufferGeometry | null {
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const qRot = new THREE.Quaternion();
  const euler = new THREE.Euler(0, 0, 0, 'ZYX');
  const tmpV = new THREE.Vector3();
  const pivotLocal = new THREE.Vector3();

  const pushFace = (
    face: FaceKey,
    verts: Vec3Arr[],
    faceUv: [number, number, number, number],
    hasCubeRot: boolean,
  ) => {
    const [u0, vTop, u1, vBot] = faceUv;
    const baseVert = positions.length / 3;
    const shade = FACE_SHADE[face];
    const cornerUvs: Array<[number, number]> = [
      [u0, vBot],
      [u1, vBot],
      [u1, vTop],
      [u0, vTop],
    ];
    for (let i = 0; i < 4; i++) {
      let [x, y, z] = verts[i];
      if (hasCubeRot) {
        tmpV.set(x, y, z).sub(pivotLocal).applyQuaternion(qRot).add(pivotLocal);
        x = tmpV.x;
        y = tmpV.y;
        z = tmpV.z;
      }
      positions.push(x, y, z);
      uvs.push(cornerUvs[i][0], cornerUvs[i][1]);
      colors.push(shade, shade, shade);
    }
    indices.push(baseVert, baseVert + 1, baseVert + 2, baseVert, baseVert + 2, baseVert + 3);
  };

  for (const cube of cubes) {
    const inf = cube.inflate ?? 0;
    const [ox, oy, oz] = cube.origin;
    const [sx, sy, sz] = cube.size;
    const mirror = cube.mirror ?? boneMirror;

    // Bedrock +X points west relative to facing north; negate X to match Three.js/MC coordinates
    const bx0 = -(ox + sx + inf - bonePivot[0]) / 16;
    const bx1 = -(ox - inf - bonePivot[0]) / 16;
    const by0 = (oy - inf - bonePivot[1]) / 16;
    const by1 = (oy + sy + inf - bonePivot[1]) / 16;
    const bz0 = (oz - inf - bonePivot[2]) / 16;
    const bz1 = (oz + sz + inf - bonePivot[2]) / 16;

    const hasCubeRot = Boolean(cube.rotation && (cube.rotation[0] || cube.rotation[1] || cube.rotation[2]));
    if (hasCubeRot) {
      const cp = cube.pivot ?? bonePivot;
      pivotLocal.set(-(cp[0] - bonePivot[0]) / 16, (cp[1] - bonePivot[1]) / 16, (cp[2] - bonePivot[2]) / 16);
      const r = cube.rotation!;
      euler.set(-r[0] * DEG2RAD, -r[1] * DEG2RAD, r[2] * DEG2RAD, 'ZYX');
      qRot.setFromEuler(euler);
    }

    const resolveFaceUv = (face: FaceKey): [number, number, number, number] | null => {
      if (!cube.uv) return [0, 1, 1, 0];
      if (Array.isArray(cube.uv)) {
        const [u, v] = cube.uv;
        const w = Math.max(0, sx);
        const h = Math.max(0, sy);
        const d = Math.max(0, sz);
        switch (face) {
          case 'north': {
            const rect = uvRect(u + d, v + d, w, h, texW, texH);
            return mirror ? [rect[2], rect[1], rect[0], rect[3]] : rect;
          }
          case 'south': {
            const rect = uvRect(u + d + w + d, v + d, w, h, texW, texH);
            return mirror ? [rect[2], rect[1], rect[0], rect[3]] : rect;
          }
          case 'west': {
            const rect = uvRect(mirror ? u + d + w : u, v + d, d, h, texW, texH);
            return mirror ? [rect[2], rect[1], rect[0], rect[3]] : rect;
          }
          case 'east': {
            const rect = uvRect(mirror ? u : u + d + w, v + d, d, h, texW, texH);
            return mirror ? [rect[2], rect[1], rect[0], rect[3]] : rect;
          }
          case 'up': {
            const rect = uvRect(u + d, v, w, d, texW, texH);
            return mirror ? [rect[2], rect[1], rect[0], rect[3]] : rect;
          }
          case 'down': {
            const rect = uvRect(u + d + w, v, w, d, texW, texH);
            return mirror ? [rect[2], rect[3], rect[0], rect[1]] : [rect[0], rect[3], rect[2], rect[1]];
          }
        }
      } else {
        const fDef = cube.uv[face];
        if (!fDef) return null;
        const [fu, fv] = fDef.uv;
        const [fw, fh] = fDef.uv_size ?? [0, 0];
        if (fw === 0 && fh === 0) return null;
        // Handles negative uv_size natively (e.g. down face [16, -14])
        return uvRect(fu, fv, fw, fh, texW, texH);
      }
    };

    const faces: Array<{ key: FaceKey; verts: Vec3Arr[] }> = [
      // Ordered bottom-left, bottom-right, top-right, top-left when looking at the face
      { key: 'north', verts: [[bx1, by0, bz0], [bx0, by0, bz0], [bx0, by1, bz0], [bx1, by1, bz0]] },
      { key: 'south', verts: [[bx0, by0, bz1], [bx1, by0, bz1], [bx1, by1, bz1], [bx0, by1, bz1]] },
      { key: 'west', verts: [[bx0, by0, bz0], [bx0, by0, bz1], [bx0, by1, bz1], [bx0, by1, bz0]] },
      { key: 'east', verts: [[bx1, by0, bz1], [bx1, by0, bz0], [bx1, by1, bz0], [bx1, by1, bz1]] },
      { key: 'up', verts: [[bx0, by1, bz1], [bx1, by1, bz1], [bx1, by1, bz0], [bx0, by1, bz0]] },
      { key: 'down', verts: [[bx0, by0, bz0], [bx1, by0, bz0], [bx1, by0, bz1], [bx0, by0, bz1]] },
    ];

    for (const f of faces) {
      const fUv = resolveFaceUv(f.key);
      if (!fUv) continue;
      pushFace(f.key, f.verts, fUv, hasCubeRot);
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

interface BoneNode {
  name: string;
  group: THREE.Group;
  basePos: Vec3Arr;
  baseRot: Vec3Arr; // radians
}

function facingToYaw(facing: string): number {
  switch (facing.toLowerCase()) {
    case 'south':
      return Math.PI;
    case 'east':
      return -Math.PI / 2;
    case 'west':
      return Math.PI / 2;
    case 'north':
    default:
      return 0;
  }
}

export class GeckoBlockInstance {
  readonly root = new THREE.Group();
  readonly blockId: string;
  private readonly bones = new Map<string, BoneNode>();
  private readonly clips: Record<string, ParsedGeckoClip>;
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly textures: THREE.Texture[] = [];

  private currentClip: string | null = null;
  private clipTime = 0;
  private clipOneShot = false;
  private animSpeed = 1;
  private prevAssembled: boolean | null = null;
  private desiredIdleClip = 'idle';
  private isWorking = false;

  constructor(bundle: GeckoLoadedBundle) {
    this.blockId = bundle.blockId;
    this.clips = parseGeckoAnimations(bundle.animation);

    const geoRoot = bundle.geo as GeoRoot;
    const mg = geoRoot['minecraft:geometry']?.[0];
    const texW = mg?.description?.texture_width ?? 64;
    const texH = mg?.description?.texture_height ?? 64;
    const rawBones = mg?.bones ?? [];

    const tex = new THREE.Texture(bundle.textureImg);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.flipY = true;
    tex.needsUpdate = true;
    this.textures.push(tex);

    const baseMat = new THREE.MeshBasicMaterial({
      map: tex,
      vertexColors: true,
      alphaTest: 0.1,
      side: THREE.DoubleSide,
    });
    this.materials.push(baseMat);

    let glowMat: THREE.MeshBasicMaterial | null = null;
    if (bundle.glowmaskImg) {
      const glowTex = new THREE.Texture(bundle.glowmaskImg);
      glowTex.colorSpace = THREE.SRGBColorSpace;
      glowTex.magFilter = THREE.NearestFilter;
      glowTex.minFilter = THREE.NearestFilter;
      glowTex.generateMipmaps = false;
      glowTex.flipY = true;
      glowTex.needsUpdate = true;
      this.textures.push(glowTex);

      glowMat = new THREE.MeshBasicMaterial({
        map: glowTex,
        blending: THREE.AdditiveBlending,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      });
      this.materials.push(glowMat);
    }

    const pivotMap = new Map<string, Vec3Arr>();
    for (const b of rawBones) {
      pivotMap.set(b.name, b.pivot ?? [0, 0, 0]);
    }

    // Pass 1: create groups + geometries
    for (const b of rawBones) {
      const pivot = b.pivot ?? [0, 0, 0];
      const parentPivot = b.parent ? (pivotMap.get(b.parent) ?? [0, 0, 0]) : [0, 0, 0];
      const localX = -(pivot[0] - parentPivot[0]) / 16;
      const localY = (pivot[1] - parentPivot[1]) / 16;
      const localZ = (pivot[2] - parentPivot[2]) / 16;
      const rot = b.rotation ?? [0, 0, 0];
      const baseRot: Vec3Arr = [-rot[0] * DEG2RAD, -rot[1] * DEG2RAD, rot[2] * DEG2RAD];

      const group = new THREE.Group();
      group.name = b.name;
      group.position.set(localX, localY, localZ);
      group.rotation.order = 'ZYX';
      group.rotation.set(baseRot[0], baseRot[1], baseRot[2]);

      if (b.cubes && b.cubes.length > 0) {
        const geom = buildBoneGeometry(b.cubes, pivot, Boolean(b.mirror), texW, texH);
        if (geom) {
          this.geometries.push(geom);
          const mesh = new THREE.Mesh(geom, baseMat);
          group.add(mesh);
          if (glowMat) {
            const gMesh = new THREE.Mesh(geom, glowMat);
            gMesh.renderOrder = 3;
            group.add(gMesh);
          }
        }
      }

      this.bones.set(b.name, {
        name: b.name,
        group,
        basePos: [localX, localY, localZ],
        baseRot,
      });
    }

    // Pass 2: assemble parent-child hierarchy
    for (const b of rawBones) {
      const node = this.bones.get(b.name);
      if (!node) continue;
      const parentNode = b.parent ? this.bones.get(b.parent) : undefined;
      if (parentNode) parentNode.group.add(node.group);
      else this.root.add(node.group);
    }

    if (this.clips.idle) this.currentClip = 'idle';
    else {
      const first = Object.keys(this.clips)[0];
      if (first) this.currentClip = first;
    }
    this.applyClipPose();
  }

  private hasClip(name: string): boolean {
    return Boolean(this.clips[name]);
  }

  private pickClip(candidates: string[]): string | null {
    for (const c of candidates) {
      if (this.clips[c]) return c;
    }
    return null;
  }

  setState(props?: Record<string, string>, extra?: Record<string, string | number | boolean>): void {
    const facing = String(
      extra?.facing ?? props?.facing ?? props?.horizontal_facing ?? props?.target_direction ?? 'north',
    );
    this.root.rotation.y = facingToYaw(facing);

    const speed = Number(extra?.animSpeed);
    this.animSpeed = Number.isFinite(speed) && speed > 0 ? speed : 1;

    const assembled = props?.assembled !== 'false' && extra?.assembled !== false;
    const working = extra?.working === true || extra?.working === 'true';
    const open = props?.open === 'true' || extra?.open === true;
    this.isWorking = working;

    let nextClip: string | null = null;
    let oneShot = false;

    if (this.hasClip('door_open') || this.hasClip('door_close')) {
      nextClip = open ? this.pickClip(['door_open', 'idle']) : this.pickClip(['door_close', 'idle']);
      oneShot = true;
    } else if (this.hasClip('extend') && this.hasClip('retract')) {
      nextClip = open ? this.pickClip(['extend', 'idle']) : this.pickClip(['retract', 'idle']);
      oneShot = true;
    } else if (!assembled && this.hasClip('packaged')) {
      nextClip = 'packaged';
    } else if (this.prevAssembled === false && assembled && (this.hasClip('deploy') || this.hasClip('setup'))) {
      nextClip = this.pickClip(['deploy', 'setup']);
      oneShot = true;
      this.desiredIdleClip = working
        ? (this.pickClip(['working', 'work', 'stabilized', 'idle']) ?? 'idle')
        : (this.pickClip(['idle']) ?? 'idle');
    } else if (working) {
      nextClip = this.pickClip(['working', 'work', 'stabilized', 'idle']);
    } else {
      nextClip = this.pickClip(['idle', ...Object.keys(this.clips)]);
    }

    this.prevAssembled = assembled;
    if (nextClip && nextClip !== this.currentClip) {
      this.currentClip = nextClip;
      this.clipTime = 0;
      this.clipOneShot = oneShot;
      this.applyClipPose();
    }
  }

  tick(dt: number): void {
    if (!this.currentClip) return;
    const clip = this.clips[this.currentClip];
    if (!clip) return;
    if (clip.length <= 0) {
      this.applyClipPose();
      return;
    }

    this.clipTime += dt * this.animSpeed;
    if (clip.loop && !this.clipOneShot) {
      this.clipTime %= clip.length;
    } else if (this.clipTime >= clip.length) {
      if (this.clipOneShot && (this.currentClip === 'deploy' || this.currentClip === 'setup')) {
        const follow = this.isWorking
          ? this.pickClip(['working', 'work', 'stabilized', 'idle'])
          : this.pickClip([this.desiredIdleClip, 'idle']);
        if (follow && follow !== this.currentClip) {
          this.currentClip = follow;
          this.clipTime = 0;
          this.clipOneShot = false;
        } else {
          this.clipTime = clip.length;
        }
      } else {
        this.clipTime = clip.length;
      }
    }
    this.applyClipPose();
  }

  private applyClipPose(): void {
    const clip = this.currentClip ? this.clips[this.currentClip] : null;
    for (const [bName, node] of this.bones) {
      const ch = clip?.bones[bName];
      if (!ch) {
        node.group.position.set(node.basePos[0], node.basePos[1], node.basePos[2]);
        node.group.rotation.set(node.baseRot[0], node.baseRot[1], node.baseRot[2]);
        node.group.scale.set(1, 1, 1);
        continue;
      }
      if (ch.rotation) {
        const r = sampleChannel(ch.rotation, this.clipTime, [0, 0, 0]);
        node.group.rotation.set(
          node.baseRot[0] - r[0] * DEG2RAD,
          node.baseRot[1] - r[1] * DEG2RAD,
          node.baseRot[2] + r[2] * DEG2RAD,
        );
      } else {
        node.group.rotation.set(node.baseRot[0], node.baseRot[1], node.baseRot[2]);
      }

      if (ch.position) {
        const p = sampleChannel(ch.position, this.clipTime, [0, 0, 0]);
        node.group.position.set(
          node.basePos[0] - p[0] / 16,
          node.basePos[1] + p[1] / 16,
          node.basePos[2] + p[2] / 16,
        );
      } else {
        node.group.position.set(node.basePos[0], node.basePos[1], node.basePos[2]);
      }

      if (ch.scale) {
        const s = sampleChannel(ch.scale, this.clipTime, [1, 1, 1]);
        node.group.scale.set(s[0], s[1], s[2]);
      } else {
        node.group.scale.set(1, 1, 1);
      }
    }
  }

  dispose(): void {
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    for (const t of this.textures) t.dispose();
    this.geometries.length = 0;
    this.materials.length = 0;
    this.textures.length = 0;
    this.root.clear();
  }
}
