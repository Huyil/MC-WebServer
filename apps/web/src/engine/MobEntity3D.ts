import * as THREE from 'three';
import type { WorldMobEntity } from '@wmp/protocol';
import { clientAssets } from '../lib/assets';
import { GeckoBlockInstance } from './GeckoModel3D';
import { applyBakedBoxShading } from './entityShading';

const PX = 1 / 16;

// Minecraft 16 dye colors (for sheep wool / tinted mobs)
const MC_DYE_HEX: number[] = [
  0xf9fffe, // 0 white
  0xf9801d, // 1 orange
  0xc74ebd, // 2 magenta
  0x3ab3da, // 3 light_blue
  0xfed83d, // 4 yellow
  0x80c71f, // 5 lime
  0xf38baa, // 6 pink
  0x474f52, // 7 gray
  0x9d9d97, // 8 light_gray
  0x169c9c, // 9 cyan
  0x8932b8, // 10 purple
  0x3c44aa, // 11 blue
  0x835432, // 12 brown
  0x5e7c16, // 13 green
  0xb02e26, // 14 red
  0x1d1d21, // 15 black
];

function resolveMobColor(color?: number): number | null {
  if (color === undefined || color === null || !Number.isFinite(color)) return null;
  const raw = Math.trunc(color);
  const unsigned = raw < 0 ? raw >>> 0 : raw;
  if (unsigned >= 0 && unsigned < MC_DYE_HEX.length) return MC_DYE_HEX[unsigned];
  // Server sends ARGB (e.g. 0xFFF9FFFE -> negative signed int) or plain 0xRRGGBB.
  if (unsigned > 0xffffff) return unsigned & 0xffffff;
  if (unsigned > 15) return unsigned;
  return null;
}

// Shared nearest-neighbor texture cache keyed by URL
interface CachedEntityTex {
  tex: THREE.Texture | null;
  texW: number;
  texH: number;
  loading: boolean;
  failed: boolean;
  listeners: Array<(tex: THREE.Texture, w: number, h: number) => void>;
}

const entityTexCache = new Map<string, CachedEntityTex>();

function loadEntityTexture(url: string, onLoad: (tex: THREE.Texture, w: number, h: number) => void): void {
  const existing = entityTexCache.get(url);
  if (existing) {
    if (existing.tex) onLoad(existing.tex, existing.texW, existing.texH);
    else if (existing.loading) existing.listeners.push(onLoad);
    return;
  }
  const entry: CachedEntityTex = {
    tex: null,
    texW: 64,
    texH: 64,
    loading: true,
    failed: false,
    listeners: [onLoad],
  };
  entityTexCache.set(url, entry);

  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    const tex = new THREE.Texture(img);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    // Vanilla samples entity sheets with GL_REPEAT: enderman legs and salmon/tropical fins
    // address UVs outside 0..texW and rely on wrapping around the sheet.
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.needsUpdate = true;
    entry.tex = tex;
    entry.texW = img.naturalWidth || 64;
    entry.texH = img.naturalHeight || 64;
    entry.loading = false;
    for (const cb of entry.listeners) cb(tex, entry.texW, entry.texH);
    entry.listeners.length = 0;
  };
  img.onerror = () => {
    entry.loading = false;
    entry.failed = true;
    entry.listeners.length = 0;
  };
  img.src = url;
}

function setFaceUV(
  uv: THREE.BufferAttribute,
  faceIndex: number,
  x: number,
  y: number,
  w: number,
  h: number,
  texW: number,
  texH: number,
  flipV = false,
): void {
  const u0 = x / texW;
  const u1 = (x + w) / texW;
  const vTop = 1 - y / texH;
  const vBot = 1 - (y + h) / texH;
  const i = faceIndex * 4;
  uv.setXY(i + 0, u0, flipV ? vBot : vTop);
  uv.setXY(i + 1, u1, flipV ? vBot : vTop);
  uv.setXY(i + 2, u0, flipV ? vTop : vBot);
  uv.setXY(i + 3, u1, flipV ? vTop : vBot);
}

interface BoxUvSpec {
  geo: THREE.BoxGeometry;
  w: number;
  h: number;
  d: number;
  u: number;
  v: number;
}

function applyBoxUV(spec: BoxUvSpec, texW: number, texH: number, mirror = false): void {
  const { geo, w, h, d, u, v } = spec;
  const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
  // Vanilla Cube layout (ModelPart.Cube) for a model whose front is +Z: the entity's right-hand
  // side is our -X, so -X samples the "west" column and +X the "east" column.
  // +X (viewer right / entity's left)
  setFaceUV(uv, 0, u + d + w, v + d, d, h, texW, texH);
  // -X (viewer left / entity's right)
  setFaceUV(uv, 1, u, v + d, d, h, texW, texH);
  // +Y (top)
  setFaceUV(uv, 2, u + d, v, w, d, texW, texH);
  // -Y (bottom): same strip as the top row, but vanilla winds this face upside down
  setFaceUV(uv, 3, u + d + w, v, w, d, texW, texH, true);
  // +Z (front)
  setFaceUV(uv, 4, u + d, v + d, w, h, texW, texH);
  // -Z (back)
  setFaceUV(uv, 5, u + d + w + d, v + d, w, h, texW, texH);
  if (mirror) {
    // CubeListBuilder.mirror(): flip each face's U within its own UV rectangle.
    for (let face = 0; face < 6; face++) {
      const i = face * 4;
      const swap = (a: number, b: number) => {
        const ua = uv.getX(a);
        uv.setX(a, uv.getX(b));
        uv.setX(b, ua);
      };
      swap(i + 0, i + 1);
      swap(i + 2, i + 3);
    }
  }
  uv.needsUpdate = true;
}

const _mobTargetPos = new THREE.Vector3();

function lerpAngleRad(cur: number, target: number, t: number): number {
  const diff = ((target - cur + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
  return cur + diff * t;
}

type MobArchetype =
  | 'biped'
  | 'creeper'
  | 'quadruped'
  | 'chicken'
  | 'bee'
  | 'spider'
  | 'slime'
  | 'blaze'
  | 'ghast'
  | 'phantom'
  | 'fish'
  | 'aquatic'
  | 'generic';

const FISH_TYPES = new Set(['cod', 'salmon', 'tropical_fish', 'pufferfish']);
const AQUATIC_TYPES = new Set(['squid', 'glow_squid', 'dolphin', 'tadpole']);

const BIPED_TYPES = new Set([
  'zombie',
  'husk',
  'drowned',
  'zombie_villager',
  'skeleton',
  'stray',
  'wither_skeleton',
  'bogged',
  'villager',
  'wandering_trader',
  'witch',
  'pillager',
  'vindicator',
  'evoker',
  'illusioner',
  'piglin',
  'piglin_brute',
  'zombified_piglin',
  'enderman',
  'iron_golem',
  'snow_golem',
  'breeze',
]);

const QUADRUPED_TYPES = new Set([
  'cow',
  'mooshroom',
  'pig',
  'sheep',
  'wolf',
  'cat',
  'ocelot',
  'fox',
  'horse',
  'donkey',
  'mule',
  'skeleton_horse',
  'zombie_horse',
  'llama',
  'trader_llama',
  'goat',
  'hoglin',
  'zoglin',
  'polar_bear',
  'panda',
  'camel',
  'sniffer',
  'armadillo',
  'rabbit',
]);

function classifyMob(entityType: string): { archetype: MobArchetype; shortName: string } {
  const lower = entityType.toLowerCase();
  const shortName = lower.includes(':') ? lower.slice(lower.indexOf(':') + 1) : lower;
  if (BIPED_TYPES.has(shortName)) return { archetype: 'biped', shortName };
  if (shortName === 'creeper') return { archetype: 'creeper', shortName };
  if (QUADRUPED_TYPES.has(shortName)) return { archetype: 'quadruped', shortName };
  if (shortName === 'chicken' || shortName === 'parrot') return { archetype: 'chicken', shortName };
  if (shortName === 'bee' || shortName.includes('bee')) return { archetype: 'bee', shortName };
  if (shortName === 'spider' || shortName === 'cave_spider') return { archetype: 'spider', shortName };
  if (shortName === 'slime' || shortName === 'magma_cube') return { archetype: 'slime', shortName };
  if (shortName === 'blaze') return { archetype: 'blaze', shortName };
  if (shortName === 'ghast') return { archetype: 'ghast', shortName };
  if (shortName === 'phantom') return { archetype: 'phantom', shortName };
  if (FISH_TYPES.has(shortName)) return { archetype: 'fish', shortName };
  if (AQUATIC_TYPES.has(shortName)) return { archetype: 'aquatic', shortName };
  return { archetype: 'generic', shortName };
}

function defaultFallbackColor(shortName: string, hostile?: boolean): number {
  switch (shortName) {
    case 'zombie':
    case 'zombie_villager':
      return 0x5d8b47;
    case 'husk':
      return 0xa49468;
    case 'drowned':
      return 0x5aa69f;
    case 'skeleton':
    case 'stray':
      return 0xcfcfcf;
    case 'wither_skeleton':
      return 0x3b3b3f;
    case 'creeper':
      return 0x4ca83e;
    case 'enderman':
      return 0x1e1a24;
    case 'iron_golem':
      return 0xd6d2c9;
    case 'snow_golem':
      return 0xeef6fa;
    case 'villager':
    case 'wandering_trader':
      return 0x9c6e4d;
    case 'witch':
      return 0x543866;
    case 'pillager':
    case 'vindicator':
    case 'evoker':
      return 0x7b838a;
    case 'piglin':
    case 'piglin_brute':
    case 'zombified_piglin':
      return 0xc98a73;
    case 'cow':
      return 0x594233;
    case 'mooshroom':
      return 0xa82a2a;
    case 'pig':
      return 0xf0a5a8;
    case 'sheep':
      return 0xe8e8e5;
    case 'wolf':
      return 0xc7c4be;
    case 'cat':
    case 'ocelot':
      return 0xd9a85b;
    case 'fox':
      return 0xd96b27;
    case 'horse':
    case 'donkey':
    case 'mule':
      return 0x8a5e3c;
    case 'llama':
    case 'trader_llama':
      return 0xd8c39e;
    case 'goat':
      return 0xdad5cc;
    case 'polar_bear':
      return 0xeef2f5;
    case 'panda':
      return 0xdedede;
    case 'chicken':
      return 0xf2f2ee;
    case 'spider':
      return 0x3c3430;
    case 'cave_spider':
      return 0x1e4a52;
    case 'slime':
      return 0x73c95b;
    case 'magma_cube':
      return 0x591e14;
    case 'blaze':
      return 0xe8a825;
    case 'ghast':
      return 0xeaeaea;
    case 'phantom':
      return 0x4a4f8a;
    case 'cod':
      return 0x9c7a52;
    case 'salmon':
      return 0xc45a4a;
    case 'tropical_fish':
      return 0xf08a3c;
    case 'pufferfish':
      return 0xe0b23c;
    case 'squid':
      return 0x6c7c94;
    case 'glow_squid':
      return 0x3ad6c8;
    case 'dolphin':
      return 0x8fa9b8;
    case 'tadpole':
      return 0x6b5a45;
    default:
      if (shortName.includes('bee')) return 0xe8b92c;
      return hostile ? 0xc85555 : 0x4ea8b8;
  }
}

/** A part that sways around one local axis (fish tails, puffer fins, squid tentacles, dolphin tail). */
interface SwayPart {
  pivot: THREE.Group;
  axis: 'x' | 'y' | 'z';
  base: number;
  amp: number;
  speed: number;
  phase: number;
}

// Flat vanilla fins are authored with a zero dimension; BoxGeometry needs a sliver of thickness.
const FIN_EPSILON = 0.02;

const hitBoxMat = new THREE.MeshBasicMaterial({
  transparent: true,
  opacity: 0,
  depthWrite: false,
  colorWrite: false,
});

interface SkeletalRig {
  group: THREE.Group;
  headPivot?: THREE.Group;
  legs: THREE.Group[]; // alternating pairs: even = +phase, odd = -phase
  arms: THREE.Group[]; // alternating pairs
  wings: THREE.Group[]; // left/right flapping
  orbitParts: THREE.Object3D[]; // blaze rods, etc.
  swayParts: SwayPart[]; // fish tails, fins, squid tentacles
  bounceRoot?: THREE.Group;
  zombieArms?: boolean;
  geometries: THREE.BufferGeometry[];
  materials: THREE.MeshBasicMaterial[];
  uvSpecs: BoxUvSpec[];
  texturedMaterials: THREE.MeshBasicMaterial[];
  baseColors: Map<THREE.MeshBasicMaterial, number>;
  /** Resting head pitch (radians) for models such as horses and hoglins whose head group is pre-tilted. */
  headBaseX?: number;
  /** Vanilla PhantomModel parts (wings/tail animate independently of generic biped/quadruped limbs). */
  phantom?: {
    leftWingBase: THREE.Group;
    leftWingTip: THREE.Group;
    rightWingBase: THREE.Group;
    rightWingTip: THREE.Group;
    tailBase: THREE.Group;
    tailTip: THREE.Group;
    head: THREE.Group;
  };
}

export class MobEntityInstance {
  readonly root = new THREE.Group();
  readonly hitMesh: THREE.Mesh;
  mob: WorldMobEntity;

  private readonly modelGroup = new THREE.Group();
  private readonly hoverRing: THREE.Mesh;
  private readonly labelSprite: THREE.Sprite;
  private readonly labelCanvas: HTMLCanvasElement;
  private readonly labelTex: THREE.CanvasTexture;
  private lastLabelKey = '';

  private rig: SkeletalRig | null = null;
  private geckoInstance: GeckoBlockInstance | null = null;
  private geckoOrigColors = new Map<THREE.Material, number>();
  private disposed = false;

  private goalPos = new THREE.Vector3();
  private goalVelocity = new THREE.Vector3();
  private lastUpdateAt = 0;
  private goalYaw = 0;
  private goalHeadYaw = 0;
  private goalPitch = 0;
  private curYaw = 0;
  private curHeadYaw = 0;
  private curPitch = 0;
  private initialized = false;

  private moveSpeed = 0;
  private walkPhase = 0;
  private wingPhase = 0;
  private swayPhase = 0;
  private hurtFlashRemaining = 0;
  private hurtTintActive = false;
  private hovered = false;

  constructor(mob: WorldMobEntity) {
    this.mob = mob;
    this.root.add(this.modelGroup);

    // Invisible raycast hitbox slightly padded for comfortable clicking
    const hw = Math.max(0.55, (mob.width || 0.6) * 1.15);
    const hh = Math.max(0.55, (mob.height || 1.2) * 1.05);
    const hitGeo = new THREE.BoxGeometry(hw, hh, hw);
    this.hitMesh = new THREE.Mesh(hitGeo, hitBoxMat);
    this.hitMesh.position.y = hh * 0.5;
    this.hitMesh.userData = { mobEntityId: mob.entityId };
    this.root.add(this.hitMesh);

    // Ground hover highlight ring
    const ringInner = Math.max(0.32, (mob.width || 0.6) * 0.52);
    const ringOuter = ringInner + 0.1;
    this.hoverRing = new THREE.Mesh(
      new THREE.RingGeometry(ringInner, ringOuter, 24),
      new THREE.MeshBasicMaterial({
        color: mob.hostile ? '#ff6b6b' : '#53f2a8',
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
      }),
    );
    this.hoverRing.rotation.x = -Math.PI / 2;
    this.hoverRing.position.y = 0.03;
    this.hoverRing.visible = false;
    this.root.add(this.hoverRing);

    // Compact overhead Name + HP sprite (shown on hover or when damaged)
    this.labelCanvas = document.createElement('canvas');
    this.labelCanvas.width = 256;
    this.labelCanvas.height = 64;
    this.labelTex = new THREE.CanvasTexture(this.labelCanvas);
    this.labelTex.colorSpace = THREE.SRGBColorSpace;
    this.labelSprite = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: this.labelTex, transparent: true, depthTest: false }),
    );
    this.labelSprite.scale.set(1.65, 0.41, 1);
    this.labelSprite.visible = false;
    this.root.add(this.labelSprite);

    // Build Tier 2 / Tier 3 skeletal model immediately (also serves as placeholder while Tier 1 GeckoLib loads)
    this.buildSkeletalModel(mob);

    // Tier 1: upgrade seamlessly to GeckoLib 3D entity model if available
    if (clientAssets.hasGeckoEntity(mob.type)) {
      void clientAssets.loadGeckoEntityBundle(mob.type).then((bundle) => {
        if (this.disposed || !bundle) return;
        this.mountGeckoModel(bundle);
      });
    }

    this.update(mob);
  }

  private disposeRig(): void {
    if (!this.rig) return;
    this.modelGroup.remove(this.rig.group);
    for (const g of this.rig.geometries) g.dispose();
    for (const m of this.rig.materials) m.dispose();
    this.rig = null;
  }

  private mountGeckoModel(bundle: NonNullable<Awaited<ReturnType<typeof clientAssets.loadGeckoEntityBundle>>>): void {
    this.disposeRig();
    const inst = new GeckoBlockInstance(bundle);
    // Align Bedrock north (-Z) front to MC entity yaw=0 (+Z)
    inst.root.rotation.y = Math.PI;

    // Normalize scale cleanly against mob height if model bounds are extreme
    const box = new THREE.Box3().setFromObject(inst.root);
    const size = new THREE.Vector3();
    box.getSize(size);
    const targetH = Math.max(0.4, this.mob.height || 1.2);
    if (size.y > 0.05) {
      const ratio = targetH / size.y;
      if (ratio < 0.35 || ratio > 2.8) {
        inst.root.scale.setScalar(ratio);
      }
    }
    const babyScale = this.mob.baby ? 0.55 : 1;
    inst.root.scale.multiplyScalar(babyScale);

    // Cache original material colors for hurt tinting
    this.geckoOrigColors.clear();
    inst.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.material && !Array.isArray(obj.material)) {
        const mat = obj.material as THREE.MeshBasicMaterial;
        if (mat.color) this.geckoOrigColors.set(mat, mat.color.getHex());
      }
    });

    this.geckoInstance = inst;
    this.modelGroup.add(inst.root);
  }

  private buildSkeletalModel(mob: WorldMobEntity): void {
    const { archetype, shortName } = classifyMob(mob.type);
    const fallbackHex = defaultFallbackColor(shortName, mob.hostile);
    const texUrl = clientAssets.getEntityTextureUrl(mob.type);

    const group = new THREE.Group();
    const geometries: THREE.BufferGeometry[] = [];
    const materials: THREE.MeshBasicMaterial[] = [];
    const uvSpecs: BoxUvSpec[] = [];
    const texturedMaterials: THREE.MeshBasicMaterial[] = [];
    const baseColors = new Map<THREE.MeshBasicMaterial, number>();
    const legs: THREE.Group[] = [];
    const arms: THREE.Group[] = [];
    const wings: THREE.Group[] = [];
    const orbitParts: THREE.Object3D[] = [];
    const swayParts: SwayPart[] = [];
    let sheepWoolMat: THREE.MeshBasicMaterial | null = null;
    let headPivot: THREE.Group | undefined;
    let bounceRoot: THREE.Group | undefined;
    let zombieArms = false;
    let headBaseX = 0;
    let phantomRig: SkeletalRig['phantom'];

    // All mob materials use baked per-face vertex shading with MeshBasicMaterial (same light
    // range as the vertex-colored world mesh). Scene lights + MeshLambertMaterial made every
    // mob noticeably darker/cooler than surrounding blocks after three.js r155's lighting change.
    const makeMat = (
      hex: number,
      opts?: { textured?: boolean; transparent?: boolean; opacity?: number; doubleSide?: boolean },
    ): THREE.MeshBasicMaterial => {
      const mat = new THREE.MeshBasicMaterial({
        color: hex,
        vertexColors: true,
        // Entity sheets (phantom, pig, zombie, ...) are RGBA with transparent backgrounds;
        // without alphaTest those texels render as opaque black (vanilla cutout rendering).
        alphaTest: 0.1,
        ...(opts?.transparent ? { transparent: true, opacity: opts.opacity ?? 0.7 } : {}),
        ...(opts?.doubleSide ? { side: THREE.DoubleSide } : {}),
      });
      materials.push(mat);
      baseColors.set(mat, hex);
      if (opts?.textured !== false) texturedMaterials.push(mat);
      return mat;
    };

    const makeBox = (
      w: number,
      h: number,
      d: number,
      u: number,
      v: number,
      mat: THREE.MeshBasicMaterial,
      texW = 64,
      texH = 64,
      mirror = false,
      inflate = 0,
    ): THREE.Mesh => {
      // Zero-thickness vanilla fins keep their authored w/h/d for UVs but get a sliver of
      // geometry thickness so the two textured sides do not collapse into degenerate triangles.
      // `inflate` mirrors CubeDeformation: geometry grows on every side, UV layout stays on w/h/d.
      const geo = new THREE.BoxGeometry(
        (Math.max(w, FIN_EPSILON) + inflate * 2) * PX,
        (Math.max(h, FIN_EPSILON) + inflate * 2) * PX,
        (Math.max(d, FIN_EPSILON) + inflate * 2) * PX,
      );
      const spec: BoxUvSpec = { geo, w, h, d, u, v };
      applyBoxUV(spec, texW, texH, mirror);
      applyBakedBoxShading(geo);
      geometries.push(geo);
      uvSpecs.push(spec);
      return new THREE.Mesh(geo, mat);
    };

    const mainMat = makeMat(fallbackHex, { textured: true });

    // Places a vanilla-model cuboid exactly as CubeListBuilder.addBox(...).texOffs(u,v) does:
    // `origin`/`size` are the addBox arguments, `pivot`/`rot` the PartPose offset/rotation.
    // Vanilla model space is y-down with -Z forward and feet at y=24; ours is y-up with +Z forward,
    // so local offsets are negated in Y/Z and top-level pivots are measured up from y=24px.
    const addVanillaPart = (
      parent: THREE.Object3D,
      origin: [number, number, number],
      size: [number, number, number],
      uv: [number, number],
      pivot: [number, number, number],
      opts?: {
        rot?: [number, number, number];
        mat?: THREE.MeshBasicMaterial;
        texW?: number;
        texH?: number;
        child?: boolean;
        mirror?: boolean;
        inflate?: number;
      },
    ): THREE.Group => {
      const [w, h, d] = size;
      const [u, v] = uv;
      const [rx, ry, rz] = opts?.rot ?? [0, 0, 0];
      const holder = new THREE.Group();
      holder.position.set(
        pivot[0] * PX,
        (opts?.child ? -pivot[1] : 24 - pivot[1]) * PX,
        -pivot[2] * PX,
      );
      // Conjugating a vanilla rotation into our mirrored frame keeps X angles and flips Y/Z.
      holder.rotation.set(rx, -ry, -rz);
      const mesh = makeBox(w, h, d, u, v, opts?.mat ?? mainMat, opts?.texW ?? 64, opts?.texH ?? 64, Boolean(opts?.mirror), opts?.inflate ?? 0);
      mesh.position.set(
        (origin[0] + w * 0.5) * PX,
        -(origin[1] + h * 0.5) * PX,
        -(origin[2] + d * 0.5) * PX,
      );
      holder.add(mesh);
      parent.add(holder);
      return holder;
    };

    if (archetype === 'biped') {
      const isEnderman = shortName === 'enderman';
      const isGolem = shortName === 'iron_golem';
      const isSkeleton =
        shortName === 'skeleton' ||
        shortName === 'stray' ||
        shortName === 'wither_skeleton' ||
        shortName === 'bogged';
      const isVillager =
        shortName === 'villager' ||
        shortName === 'wandering_trader' ||
        shortName === 'witch' ||
        shortName === 'pillager' ||
        shortName === 'vindicator' ||
        shortName === 'evoker' ||
        shortName === 'illusioner';
      zombieArms =
        shortName === 'zombie' ||
        shortName === 'husk' ||
        shortName === 'drowned' ||
        shortName === 'zombie_villager';

      const legW = isGolem ? 6 : isSkeleton || isEnderman ? 2 : 4;
      const legH = isEnderman ? 30 : isGolem ? 16 : 12;
      const legD = isGolem ? 5 : isSkeleton || isEnderman ? 2 : 4;
      const bodyW = isGolem ? 18 : 8;
      const bodyH = isGolem ? 12 : 12;
      const bodyD = isGolem ? 11 : isVillager ? 6 : 4;
      const armW = isGolem ? 4 : isSkeleton || isEnderman ? 2 : 4;
      const armH = isEnderman ? 30 : isGolem ? 30 : 12;
      const armD = isGolem ? 6 : isSkeleton || isEnderman ? 2 : 4;
      const headW = 8;
      const headH = isVillager || isGolem ? 10 : 8;
      const headD = 8;

      const hipY = legH * PX;
      const shoulderY = (legH + bodyH - 2) * PX;
      const neckY = (legH + bodyH) * PX;

      const rLegP = new THREE.Group();
      rLegP.position.set(-(isGolem ? 4.5 : 2) * PX, hipY, 0);
      const rLeg = makeBox(legW, legH, legD, 0, 16, mainMat);
      rLeg.position.y = -(legH * 0.5) * PX;
      rLegP.add(rLeg);

      const lLegP = new THREE.Group();
      lLegP.position.set((isGolem ? 4.5 : 2) * PX, hipY, 0);
      const lLeg = makeBox(legW, legH, legD, 0, 16, mainMat);
      lLeg.position.y = -(legH * 0.5) * PX;
      lLegP.add(lLeg);
      legs.push(rLegP, lLegP);
      group.add(rLegP, lLegP);

      const torso = makeBox(bodyW, bodyH, bodyD, 16, 16, mainMat);
      torso.position.y = (legH + bodyH * 0.5) * PX;
      group.add(torso);

      headPivot = new THREE.Group();
      headPivot.position.set(0, neckY, 0);
      const head = makeBox(headW, headH, headD, 0, 0, mainMat);
      head.position.y = headH * 0.5 * PX;
      headPivot.add(head);
      group.add(headPivot);

      const rArmP = new THREE.Group();
      rArmP.position.set(-(bodyW * 0.5 + armW * 0.5) * PX, shoulderY, 0);
      const rArm = makeBox(armW, armH, armD, 40, 16, mainMat);
      rArm.position.y = -(armH * 0.5 - 2) * PX;
      rArmP.add(rArm);

      const lArmP = new THREE.Group();
      lArmP.position.set((bodyW * 0.5 + armW * 0.5) * PX, shoulderY, 0);
      const lArm = makeBox(armW, armH, armD, 40, 16, mainMat);
      lArm.position.y = -(armH * 0.5 - 2) * PX;
      lArmP.add(lArm);
      arms.push(rArmP, lArmP);
      group.add(rArmP, lArmP);

      if (shortName === 'wither_skeleton') {
        group.scale.setScalar(1.2);
      }
    } else if (archetype === 'creeper') {
      const legH = 6;
      const bodyH = 12;
      const legOffsets: Array<[number, number]> = [
        [-2, 4],
        [2, 4],
        [-2, -4],
        [2, -4],
      ];
      for (const [lx, lz] of legOffsets) {
        const lp = new THREE.Group();
        lp.position.set(lx * PX, legH * PX, lz * PX);
        const leg = makeBox(4, legH, 4, 0, 16, mainMat, 64, 32);
        leg.position.y = -(legH * 0.5) * PX;
        lp.add(leg);
        legs.push(lp);
        group.add(lp);
      }
      const torso = makeBox(8, bodyH, 4, 16, 16, mainMat, 64, 32);
      torso.position.y = (legH + bodyH * 0.5) * PX;
      group.add(torso);

      headPivot = new THREE.Group();
      headPivot.position.set(0, (legH + bodyH) * PX, 0);
      const head = makeBox(8, 8, 8, 0, 0, mainMat, 64, 32);
      head.position.y = 4 * PX;
      headPivot.add(head);
      group.add(headPivot);
    } else if (archetype === 'quadruped') {
      const PI = Math.PI;
      const isSheep = shortName === 'sheep';
      const woolColor = isSheep ? resolveMobColor(mob.color) : null;
      const bodyMat = mainMat;

      type PartOpts = { rot?: [number, number, number]; mat?: THREE.MeshBasicMaterial; child?: boolean; mirror?: boolean; inflate?: number };
      const add = (
        tw: number,
        th: number,
        parent: THREE.Object3D,
        origin: [number, number, number],
        size: [number, number, number],
        uv: [number, number],
        pivot: [number, number, number],
        opts: PartOpts = {},
      ): THREE.Group => addVanillaPart(parent, origin, size, uv, pivot, { texW: tw, texH: th, ...opts });

      if (shortName === 'pig') {
        // PigModel -> QuadrupedModel.createBodyMesh(6), plus snout (16,16)
        const head = add(64, 32, group, [-4, -4, -8], [8, 8, 8], [0, 0], [0, 12, -6]);
        add(64, 32, head, [-2, 0, -9], [4, 3, 1], [16, 16], [0, 0, 0], { child: true });
        headPivot = head;
        add(64, 32, group, [-5, -10, -7], [10, 16, 8], [28, 8], [0, 11, 2], { rot: [PI / 2, 0, 0] });
        for (const [lx, lz] of [[-3, 7], [3, 7], [3, -5], [-3, -5]] as Array<[number, number]>) {
          legs.push(add(64, 32, group, [-2, 0, -2], [4, 6, 4], [0, 16], [lx, 18, lz]));
        }
      } else if (shortName === 'cow' || shortName === 'mooshroom') {
        // CowModel: head with two horns, body + udder, four 12px legs
        const head = add(64, 32, group, [-4, -4, -6], [8, 8, 6], [0, 0], [0, 4, -8]);
        add(64, 32, head, [-5, -5, -4], [1, 3, 1], [22, 0], [0, 0, 0], { child: true });
        add(64, 32, head, [4, -5, -4], [1, 3, 1], [22, 0], [0, 0, 0], { child: true });
        headPivot = head;
        const body = add(64, 32, group, [-6, -10, -7], [12, 18, 10], [18, 4], [0, 5, 2], { rot: [PI / 2, 0, 0] });
        add(64, 32, body, [-2, 2, -8], [4, 6, 1], [52, 0], [0, 0, 0], { child: true });
        for (const [lx, lz] of [[-4, 7], [4, 7], [4, -6], [-4, -6]] as Array<[number, number]>) {
          legs.push(add(64, 32, group, [-2, 0, -2], [4, 12, 4], [0, 16], [lx, 12, lz]));
        }
      } else if (isSheep) {
        // SheepModel base = sheep.png (sheared skin). A woolly sheep additionally renders the
        // SheepFurModel layer (sheep_fur.png, inflated cubes tinted by the dye color); a sheared
        // sheep hides that layer entirely and shows the base skin.
        const head = add(64, 32, group, [-3, -4, -6], [6, 6, 8], [0, 0], [0, 6, -8]);
        headPivot = head;
        const body = add(64, 32, group, [-4, -10, -7], [8, 16, 6], [28, 8], [0, 5, 2], { rot: [PI / 2, 0, 0] });
        const legHolders: THREE.Group[] = [];
        for (const [lx, lz] of [[-3, 7], [3, 7], [3, -5], [-3, -5]] as Array<[number, number]>) {
          const leg = add(64, 32, group, [-2, 0, -2], [4, 12, 4], [0, 16], [lx, 12, lz]);
          legs.push(leg);
          legHolders.push(leg);
        }
        if (!mob.sheared) {
          const furMat = makeMat(woolColor ?? 0xffffff, { textured: true });
          sheepWoolMat = furMat;
          // SheepFurModel cubes share the base pivots; attach them as children so the wool follows
          // the animated head and legs. CubeDeformation inflate matches vanilla.
          add(64, 32, head, [-3, -4, -4], [6, 6, 6], [0, 0], [0, 0, 0], { child: true, mat: furMat, inflate: 0.6 });
          add(64, 32, body, [-4, -10, -7], [8, 16, 6], [28, 8], [0, 0, 0], { child: true, mat: furMat, inflate: 1.75 });
          for (const leg of legHolders) {
            add(64, 32, leg, [-2, 0, -2], [4, 6, 4], [0, 16], [0, 0, 0], { child: true, mat: furMat, inflate: 0.5 });
          }
        }
      } else if (shortName === 'wolf') {
        // WolfModel: head with real_head ears/muzzle, two-part body, tail
        const head = add(64, 32, group, [-2, -3, -2], [6, 6, 4], [0, 0], [-1, 13.5, -7]);
        add(64, 32, head, [-2, -5, 0], [2, 2, 1], [16, 14], [0, 0, 0], { child: true });
        add(64, 32, head, [2, -5, 0], [2, 2, 1], [16, 14], [0, 0, 0], { child: true });
        add(64, 32, head, [-0.5, -0.001, -5], [3, 3, 4], [0, 10], [0, 0, 0], { child: true });
        headPivot = head;
        add(64, 32, group, [-3, -2, -3], [6, 9, 6], [18, 14], [0, 14, 2], { rot: [PI / 2, 0, 0] });
        add(64, 32, group, [-3, -3, -3], [8, 6, 7], [21, 0], [-1, 14, -3], { rot: [PI / 2, 0, 0] });
        for (const [lx, lz] of [[-2.5, 7], [0.5, 7], [0.5, -4], [-2.5, -4]] as Array<[number, number]>) {
          legs.push(add(64, 32, group, [0, 0, -1], [2, 8, 2], [0, 18], [lx, 16, lz]));
        }
        add(64, 32, group, [0, 0, -1], [2, 8, 2], [9, 18], [-1, 12, 8], { rot: [PI / 5, 0, 0] });
      } else if (shortName === 'ocelot' || shortName === 'cat') {
        // OcelotModel (shared by CatModel)
        const head = add(64, 32, group, [-2.5, -2, -3], [5, 4, 5], [0, 0], [0, 15, -9]);
        add(64, 32, head, [-1.5, -0.001, -4], [3, 2, 2], [0, 24], [0, 0, 0], { child: true });
        add(64, 32, head, [-2, -3, 0], [1, 1, 2], [0, 10], [0, 0, 0], { child: true });
        add(64, 32, head, [1, -3, 0], [1, 1, 2], [6, 10], [0, 0, 0], { child: true });
        headPivot = head;
        add(64, 32, group, [-2, 3, -8], [4, 16, 6], [20, 0], [0, 12, -10], { rot: [PI / 2, 0, 0] });
        add(64, 32, group, [-0.5, 0, 0], [1, 8, 1], [0, 15], [0, 15, 8], { rot: [0.9, 0, 0] });
        add(64, 32, group, [-0.5, 0, 0], [1, 8, 1], [4, 15], [0, 20, 14]);
        legs.push(
          add(64, 32, group, [-1, 0, 1], [2, 6, 2], [8, 13], [1.1, 18, 5]),
          add(64, 32, group, [-1, 0, 1], [2, 6, 2], [8, 13], [-1.1, 18, 5]),
          add(64, 32, group, [-1, 0, 0], [2, 10, 2], [40, 0], [-1.2, 14.1, -5]),
          add(64, 32, group, [-1, 0, 0], [2, 10, 2], [40, 0], [1.2, 14.1, -5]),
        );
      } else if (shortName === 'fox') {
        // FoxModel (48x32 texture)
        const head = add(48, 32, group, [-3, -2, -5], [8, 6, 6], [1, 5], [-1, 16.5, -3]);
        add(48, 32, head, [-3, -4, -4], [2, 2, 1], [8, 1], [0, 0, 0], { child: true });
        add(48, 32, head, [3, -4, -4], [2, 2, 1], [15, 1], [0, 0, 0], { child: true });
        add(48, 32, head, [-1, 2.01, -8], [4, 2, 3], [6, 18], [0, 0, 0], { child: true });
        headPivot = head;
        const body = add(48, 32, group, [-3, 3.999, -3.5], [6, 11, 6], [24, 15], [0, 16, -6], { rot: [PI / 2, 0, 0] });
        add(48, 32, body, [2, 0, -1], [4, 9, 5], [30, 0], [-4, 15, -1], { child: true, rot: [-0.05235988, 0, 0] });
        legs.push(
          add(48, 32, group, [2, 0.5, -1], [2, 6, 2], [13, 24], [-5, 17.5, 7]),
          add(48, 32, group, [2, 0.5, -1], [2, 6, 2], [4, 24], [-1, 17.5, 7]),
          add(48, 32, group, [2, 0.5, -1], [2, 6, 2], [4, 24], [-1, 17.5, 0]),
          add(48, 32, group, [2, 0.5, -1], [2, 6, 2], [13, 24], [-5, 17.5, 0]),
        );
      } else if (shortName === 'rabbit') {
        // RabbitModel
        add(64, 32, group, [-1, 5.5, -3.7], [2, 1, 7], [26, 24], [3, 17.5, 3.7]);
        add(64, 32, group, [-1, 5.5, -3.7], [2, 1, 7], [8, 24], [-3, 17.5, 3.7]);
        add(64, 32, group, [-1, 0, 0], [2, 4, 5], [30, 15], [3, 17.5, 3.7], { rot: [-PI / 9, 0, 0] });
        add(64, 32, group, [-1, 0, 0], [2, 4, 5], [16, 15], [-3, 17.5, 3.7], { rot: [-PI / 9, 0, 0] });
        add(64, 32, group, [-3, -2, -10], [6, 5, 10], [0, 0], [0, 19, 8], { rot: [-PI / 9, 0, 0] });
        add(64, 32, group, [-1, 0, -1], [2, 7, 2], [8, 15], [3, 17, -1], { rot: [-PI / 18, 0, 0] });
        add(64, 32, group, [-1, 0, -1], [2, 7, 2], [0, 15], [-3, 17, -1], { rot: [-PI / 18, 0, 0] });
        const head = add(64, 32, group, [-2.5, -4, -5], [5, 4, 5], [32, 0], [0, 16, -1]);
        add(64, 32, head, [-2.5, -9, -1], [2, 5, 1], [52, 0], [0, 0, 0], { child: true, rot: [0, -PI / 12, 0] });
        add(64, 32, head, [0.5, -9, -1], [2, 5, 1], [58, 0], [0, 0, 0], { child: true, rot: [0, PI / 12, 0] });
        add(64, 32, head, [-0.5, -2.5, -5.5], [1, 1, 1], [32, 9], [0, 0, 0], { child: true });
        headPivot = head;
        add(64, 32, group, [-1.5, -1.5, 0], [3, 3, 2], [52, 6], [0, 20, 7], { rot: [-0.3490659, 0, 0] });
      } else if (shortName === 'polar_bear') {
        // PolarBearModel (128x64 texture)
        const head = add(128, 64, group, [-3.5, -3, -3], [7, 7, 7], [0, 0], [0, 10, -16]);
        add(128, 64, head, [-2.5, 1, -6], [5, 3, 3], [0, 44], [0, 0, 0], { child: true });
        add(128, 64, head, [-4.5, -4, -1], [2, 2, 1], [26, 0], [0, 0, 0], { child: true });
        add(128, 64, head, [2.5, -4, -1], [2, 2, 1], [26, 0], [0, 0, 0], { child: true });
        headPivot = head;
        const body = add(128, 64, group, [-5, -13, -7], [14, 14, 11], [0, 19], [-2, 9, 12], { rot: [PI / 2, 0, 0] });
        add(128, 64, body, [-4, -25, -7], [12, 12, 10], [39, 0], [0, 0, 0], { child: true });
        legs.push(
          add(128, 64, group, [-2, 0, -2], [4, 10, 8], [50, 22], [-4.5, 14, 6]),
          add(128, 64, group, [-2, 0, -2], [4, 10, 8], [50, 22], [4.5, 14, 6]),
          add(128, 64, group, [-2, 0, -2], [4, 10, 6], [50, 40], [3.5, 14, -8]),
          add(128, 64, group, [-2, 0, -2], [4, 10, 6], [50, 40], [-3.5, 14, -8]),
        );
      } else if (shortName === 'panda') {
        // PandaModel (64x64 texture)
        const head = add(64, 64, group, [-6.5, -5, -4], [13, 10, 9], [0, 6], [0, 11.5, -17]);
        add(64, 64, head, [-3.5, 0, -6], [7, 5, 2], [45, 16], [0, 0, 0], { child: true });
        add(64, 64, head, [3.5, -8, -1], [5, 4, 1], [52, 25], [0, 0, 0], { child: true });
        add(64, 64, head, [-8.5, -8, -1], [5, 4, 1], [52, 25], [0, 0, 0], { child: true });
        headPivot = head;
        add(64, 64, group, [-9.5, -13, -6.5], [19, 26, 13], [0, 25], [0, 10, 0], { rot: [PI / 2, 0, 0] });
        for (const [lx, lz] of [[-5.5, 9], [5.5, 9], [5.5, -9], [-5.5, -9]] as Array<[number, number]>) {
          legs.push(add(64, 64, group, [-3, 0, -3], [6, 9, 6], [40, 0], [lx, 15, lz]));
        }
      } else if (shortName === 'goat') {
        // GoatModel (64x64 texture): head group with ears, goatee, horns and tilted nose
        const head = add(64, 64, group, [-6, -11, -10], [3, 2, 1], [2, 61], [1, 14, 0]);
        add(64, 64, head, [2, -11, -10], [3, 2, 1], [2, 61], [0, 0, 0], { child: true, mirror: true });
        add(64, 64, head, [-0.5, -3, -14], [0, 7, 5], [23, 52], [0, 0, 0], { child: true });
        add(64, 64, head, [-0.01, -16, -10], [2, 7, 2], [12, 55], [0, 0, 0], { child: true });
        add(64, 64, head, [-2.99, -16, -10], [2, 7, 2], [12, 55], [0, 0, 0], { child: true });
        add(64, 64, head, [-3, -4, -8], [5, 7, 10], [34, 46], [0, -8, -8], { child: true, rot: [0.9599, 0, 0] });
        headPivot = head;
        const body = add(64, 64, group, [-4, -17, -7], [9, 11, 16], [1, 1], [0, 24, 0]);
        add(64, 64, body, [-5, -18, -8], [11, 14, 11], [0, 28], [0, 0, 0], { child: true });
        legs.push(
          add(64, 64, group, [0, 4, 0], [3, 6, 3], [49, 29], [-3, 14, 4]),
          add(64, 64, group, [0, 4, 0], [3, 6, 3], [36, 29], [1, 14, 4]),
          add(64, 64, group, [0, 0, 0], [3, 10, 3], [49, 2], [1, 14, -6]),
          add(64, 64, group, [0, 0, 0], [3, 10, 3], [35, 2], [-3, 14, -6]),
        );
      } else if (shortName === 'llama' || shortName === 'trader_llama') {
        // LlamaModel (128x64); chest overlay is omitted because the bridge does not send chested state
        const head = add(128, 64, group, [-2, -14, -10], [4, 4, 9], [0, 0], [0, 7, -6]);
        add(128, 64, head, [-4, -16, -6], [8, 18, 6], [0, 14], [0, 0, 0], { child: true });
        add(128, 64, head, [-4, -19, -4], [3, 3, 2], [17, 0], [0, 0, 0], { child: true });
        add(128, 64, head, [1, -19, -4], [3, 3, 2], [17, 0], [0, 0, 0], { child: true });
        headPivot = head;
        add(128, 64, group, [-6, -10, -7], [12, 18, 10], [29, 0], [0, 5, 2], { rot: [PI / 2, 0, 0] });
        for (const [lx, lz] of [[-3.5, 6], [3.5, 6], [3.5, -5], [-3.5, -5]] as Array<[number, number]>) {
          legs.push(add(128, 64, group, [-2, 0, -2], [4, 14, 4], [29, 29], [lx, 10, lz]));
        }
      } else if (shortName === 'camel') {
        // CamelModel (128x128); saddle/reins/bridle overlays omitted (no equipped state in protocol)
        const body = add(128, 128, group, [-7.5, -12, -23.5], [15, 12, 27], [0, 25], [0, 4, 9.5]);
        add(128, 128, body, [-4.5, -5, -5.5], [9, 5, 11], [74, 0], [0, -12, -10], { child: true });
        add(128, 128, body, [-1.5, 0, 0], [3, 14, 0], [122, 0], [0, -9, 3.5], { child: true });
        const head = add(128, 128, body, [-3.5, -7, -15], [7, 8, 19], [60, 24], [0, -3, -19.5], { child: true });
        add(128, 128, head, [-3.5, -21, -15], [7, 14, 7], [21, 0], [0, 0, 0], { child: true });
        add(128, 128, head, [-2.5, -21, -21], [5, 5, 6], [50, 0], [0, 0, 0], { child: true });
        add(128, 128, head, [-0.5, 0.5, -1], [3, 1, 2], [45, 0], [2.5, -21, -9.5], { child: true });
        add(128, 128, head, [-2.5, 0.5, -1], [3, 1, 2], [67, 0], [-2.5, -21, -9.5], { child: true });
        headPivot = head;
        legs.push(
          add(128, 128, group, [-2.5, 2, -2.5], [5, 21, 5], [94, 16], [-4.9, 1, 9.5]),
          add(128, 128, group, [-2.5, 2, -2.5], [5, 21, 5], [58, 16], [4.9, 1, 9.5]),
          add(128, 128, group, [-2.5, 2, -2.5], [5, 21, 5], [0, 0], [4.9, 1, -10.5]),
          add(128, 128, group, [-2.5, 2, -2.5], [5, 21, 5], [0, 26], [-4.9, 1, -10.5]),
        );
      } else if (shortName === 'hoglin' || shortName === 'zoglin') {
        // HoglinModel (128x64): body + mane, forward-tilted head with ears and horns, four legs
        headBaseX = 0.87266463;
        const body = add(128, 64, group, [-8, -7, -13], [16, 14, 26], [1, 1], [0, 7, 0]);
        add(128, 64, body, [0, 0, -9], [0, 10, 19], [90, 33], [0, -14, -5], { child: true });
        const head = add(128, 64, group, [-7, -3, -19], [14, 6, 19], [61, 1], [0, 2, -12], { rot: [headBaseX, 0, 0] });
        add(128, 64, head, [-6, -1, -2], [6, 1, 4], [1, 1], [-6, -2, -3], { child: true, rot: [0, 0, -2 * PI / 9] });
        add(128, 64, head, [0, -1, -2], [6, 1, 4], [1, 6], [6, -2, -3], { child: true, rot: [0, 0, 2 * PI / 9] });
        add(128, 64, head, [-1, -11, -1], [2, 11, 2], [10, 13], [-7, 2, -12], { child: true });
        add(128, 64, head, [-1, -11, -1], [2, 11, 2], [1, 13], [7, 2, -12], { child: true });
        headPivot = head;
        legs.push(
          add(128, 64, group, [-2.5, 0, -2.5], [5, 11, 5], [21, 45], [-5, 13, 10]),
          add(128, 64, group, [-2.5, 0, -2.5], [5, 11, 5], [0, 45], [5, 13, 10]),
          add(128, 64, group, [-3, 0, -3], [6, 14, 6], [41, 42], [4, 10, -8.5]),
          add(128, 64, group, [-3, 0, -3], [6, 14, 6], [66, 42], [-4, 10, -8.5]),
        );
      } else if (shortName === 'horse' || shortName === 'donkey' || shortName === 'mule' || shortName === 'skeleton_horse' || shortName === 'zombie_horse') {
        // HorseModel (64x64) shared by horse/donkey/mule/skeleton_horse/zombie_horse; tack overlays omitted
        headBaseX = PI / 6;
        const body = add(64, 64, group, [-5, -8, -17], [10, 10, 22], [0, 32], [0, 11, 5]);
        add(64, 64, body, [-1.5, 0, 0], [3, 14, 4], [42, 36], [0, -5, 2], { child: true, rot: [PI / 6, 0, 0] });
        const neck = add(64, 64, group, [-2.05, -6, -2], [4, 12, 7], [0, 35], [0, 4, -12], { rot: [PI / 6, 0, 0] });
        const head = add(64, 64, neck, [-3, -11, -2], [6, 5, 7], [0, 13], [0, 0, 0], { child: true });
        add(64, 64, head, [0.55, -13, 4], [2, 3, 1], [19, 16], [0, 0, 0], { child: true });
        add(64, 64, head, [-2.55, -13, 4], [2, 3, 1], [19, 16], [0, 0, 0], { child: true });
        add(64, 64, neck, [-1, -11, 5.01], [2, 16, 2], [56, 36], [0, 0, 0], { child: true });
        add(64, 64, neck, [-2, -11, -7], [4, 5, 5], [0, 25], [0, 0, 0], { child: true });
        headPivot = neck;
        legs.push(
          add(64, 64, group, [-1, -1.01, -1], [4, 11, 4], [48, 21], [-4, 14, 7]),
          add(64, 64, group, [-3, -1.01, -1], [4, 11, 4], [48, 21], [4, 14, 7], { mirror: true }),
          add(64, 64, group, [-3, -1.01, -1.9], [4, 11, 4], [48, 21], [4, 14, -12], { mirror: true }),
          add(64, 64, group, [-1, -1.01, -1.9], [4, 11, 4], [48, 21], [-4, 14, -12]),
        );
      } else {
        // Generic fallback for the remaining exotic quadrupeds (sniffer, armadillo, ...)
        const isSmall = shortName === 'armadillo';
        const legH = isSmall ? 6 : 10;
        const legW = isSmall ? 2 : 4;
        const bodyW = isSmall ? 6 : 10;
        const bodyH = isSmall ? 6 : 8;
        const bodyL = isSmall ? 12 : 16;
        const headW = isSmall ? 6 : 8;
        const headH = isSmall ? 6 : 8;
        const headD = isSmall ? 6 : 8;

        const lxOff = (bodyW * 0.5 - legW * 0.5) * PX;
        const lzOff = (bodyL * 0.5 - legW * 0.7) * PX;
        for (const [lx, lz] of [[-lxOff, lzOff], [lxOff, lzOff], [lxOff, -lzOff], [-lxOff, -lzOff]] as Array<[number, number]>) {
          const lp = new THREE.Group();
          lp.position.set(lx, legH * PX, lz);
          const leg = makeBox(legW, legH, legW, 0, 16, mainMat, 64, 32);
          leg.position.y = -(legH * 0.5) * PX;
          lp.add(leg);
          legs.push(lp);
          group.add(lp);
        }
        const body = makeBox(bodyW, bodyH, bodyL, 28, 8, bodyMat, 64, 32);
        body.position.y = (legH + bodyH * 0.5) * PX;
        group.add(body);
        headPivot = new THREE.Group();
        headPivot.position.set(0, (legH + bodyH * 0.75) * PX, (bodyL * 0.5 + 1) * PX);
        const head = makeBox(headW, headH, headD, 0, 0, mainMat, 64, 32);
        head.position.set(0, 0, headD * 0.35 * PX);
        headPivot.add(head);
        group.add(headPivot);
      }
    } else if (archetype === 'chicken') {
      // Vanilla ChickenModel (64x32). Parrot also lands here but has its own texture sheet.
      const PI = Math.PI;
      if (shortName === 'chicken') {
        const head = addVanillaPart(group, [-2, -6, -2], [4, 6, 3], [0, 0], [0, 15, -4], { texW: 64, texH: 32 });
        addVanillaPart(head, [-2, -4, -4], [4, 2, 2], [14, 0], [0, 0, 0], { texW: 64, texH: 32, child: true });
        addVanillaPart(head, [-1, -2, -3], [2, 2, 2], [14, 4], [0, 0, 0], { texW: 64, texH: 32, child: true });
        headPivot = head;
        addVanillaPart(group, [-3, -4, -3], [6, 8, 6], [0, 9], [0, 16, 0], { texW: 64, texH: 32, rot: [PI / 2, 0, 0] });
        legs.push(
          addVanillaPart(group, [-1, 0, -3], [3, 5, 3], [26, 0], [-2, 19, 1], { texW: 64, texH: 32 }),
          addVanillaPart(group, [-1, 0, -3], [3, 5, 3], [26, 0], [1, 19, 1], { texW: 64, texH: 32 }),
        );
        wings.push(
          addVanillaPart(group, [0, 0, -3], [1, 4, 6], [24, 13], [-4, 13, 0], { texW: 64, texH: 32 }),
          addVanillaPart(group, [-1, 0, -3], [1, 4, 6], [24, 13], [4, 13, 0], { texW: 64, texH: 32 }),
        );
      } else {
        // Parrot approximation kept on the old compact model.
        const legH = 5;
        for (const lx of [-1.5, 1.5]) {
          const lp = new THREE.Group();
          lp.position.set(lx * PX, legH * PX, 0);
          const leg = makeBox(2, legH, 2, 26, 0, mainMat, 64, 32);
          leg.position.y = -(legH * 0.5) * PX;
          lp.add(leg);
          legs.push(lp);
          group.add(lp);
        }
        const body = makeBox(6, 6, 8, 0, 9, mainMat, 64, 32);
        body.position.y = (legH + 3) * PX;
        group.add(body);
        headPivot = new THREE.Group();
        headPivot.position.set(0, (legH + 5) * PX, 4 * PX);
        const head = makeBox(4, 6, 3, 0, 0, mainMat, 64, 32);
        head.position.y = 2 * PX;
        const beakMat = makeMat(0xe5a42e, { textured: false });
        const beak = makeBox(2, 1.5, 2, 14, 0, beakMat, 64, 32);
        beak.position.set(0, 1.5 * PX, 2.2 * PX);
        headPivot.add(head, beak);
        group.add(headPivot);
      }
    } else if (archetype === 'bee') {
      bounceRoot = new THREE.Group();
      group.add(bounceRoot);

      const body = makeBox(7, 7, 10, 0, 0, mainMat, 64, 64);
      body.position.y = 6 * PX;
      bounceRoot.add(body);

      // Antennae
      const antMat = makeMat(0x222226, { textured: false });
      for (const sx of [-1.5, 1.5]) {
        const ant = makeBox(1, 1, 3, 0, 0, antMat, 64, 64);
        ant.position.set(sx * PX, 8.5 * PX, 6 * PX);
        bounceRoot.add(ant);
      }

      // Flapping translucent wings
      const wingMat = makeMat(0xe8f6ff, { textured: false, transparent: true, opacity: 0.72, doubleSide: true });
      for (const side of [-1, 1]) {
        const wp = new THREE.Group();
        wp.position.set(side * 2 * PX, 9.8 * PX, 0.5 * PX);
        const wingGeo = applyBakedBoxShading(new THREE.BoxGeometry(9 * PX, 0.4 * PX, 6 * PX));
        geometries.push(wingGeo);
        const wing = new THREE.Mesh(wingGeo, wingMat);
        wing.position.set(side * 4.5 * PX, 0, 0);
        wp.add(wing);
        wings.push(wp);
        bounceRoot.add(wp);
      }
    } else if (archetype === 'spider') {
      const sScale = shortName === 'cave_spider' ? 0.7 : 1;
      group.scale.setScalar(sScale);

      headPivot = new THREE.Group();
      headPivot.position.set(0, 7 * PX, 5 * PX);
      const head = makeBox(8, 8, 8, 32, 4, mainMat, 64, 32);
      headPivot.add(head);
      group.add(headPivot);

      const thorax = makeBox(6, 6, 6, 0, 0, mainMat, 64, 32);
      thorax.position.set(0, 7 * PX, 0);
      const abdomen = makeBox(10, 8, 12, 0, 12, mainMat, 64, 32);
      abdomen.position.set(0, 8 * PX, -8 * PX);
      group.add(thorax, abdomen);

      // 8 spider legs (4 left, 4 right)
      const zSpread = [-3, -1, 1, 3];
      for (let i = 0; i < 4; i++) {
        for (const side of [-1, 1]) {
          const lp = new THREE.Group();
          lp.position.set(side * 3.5 * PX, 6.5 * PX, zSpread[i] * PX);
          lp.rotation.y = side * (0.42 - i * 0.28);
          lp.rotation.z = -side * 0.55;
          const leg = makeBox(14, 2, 2, 18, 0, mainMat, 64, 32);
          leg.position.set(side * 7 * PX, 0, 0);
          lp.add(leg);
          legs.push(lp);
          group.add(lp);
        }
      }
    } else if (archetype === 'slime') {
      bounceRoot = new THREE.Group();
      group.add(bounceRoot);

      const sz = Math.max(0.45, Math.min(2.6, mob.width || 1.0));
      const coreMat = makeMat(fallbackHex, { textured: true });
      const coreGeo = applyBakedBoxShading(new THREE.BoxGeometry(sz * 0.76, sz * 0.76, sz * 0.76));
      geometries.push(coreGeo);
      const core = new THREE.Mesh(coreGeo, coreMat);
      core.position.y = sz * 0.5;
      bounceRoot.add(core);

      const outerMat = makeMat(fallbackHex, { textured: true, transparent: true, opacity: 0.45 });
      const outerGeo = applyBakedBoxShading(new THREE.BoxGeometry(sz, sz, sz));
      geometries.push(outerGeo);
      const outer = new THREE.Mesh(outerGeo, outerMat);
      outer.position.y = sz * 0.5;
      bounceRoot.add(outer);
    } else if (archetype === 'blaze') {
      headPivot = new THREE.Group();
      headPivot.position.set(0, 1.35, 0);
      const head = makeBox(8, 8, 8, 0, 0, mainMat, 64, 32);
      headPivot.add(head);
      group.add(headPivot);

      const rodMat = makeMat(0xffd24c, { textured: false });
      for (let i = 0; i < 4; i++) {
        const rod = makeBox(2, 8, 2, 0, 16, rodMat, 64, 32);
        const angle = (i * Math.PI) / 2;
        rod.position.set(Math.cos(angle) * 0.45, 0.75 + (i % 2) * 0.25, Math.sin(angle) * 0.45);
        orbitParts.push(rod);
        group.add(rod);
      }
    } else if (archetype === 'ghast') {
      bounceRoot = new THREE.Group();
      group.add(bounceRoot);

      const sz = Math.max(1.2, Math.min(4.2, mob.width || 3.8));
      const bodyGeo = applyBakedBoxShading(new THREE.BoxGeometry(sz, sz, sz));
      geometries.push(bodyGeo);
      const body = new THREE.Mesh(bodyGeo, mainMat);
      body.position.y = sz * 0.65;
      bounceRoot.add(body);

      for (let i = 0; i < 6; i++) {
        const tGeo = applyBakedBoxShading(new THREE.BoxGeometry(sz * 0.12, sz * 0.45, sz * 0.12));
        geometries.push(tGeo);
        const tentacle = new THREE.Mesh(tGeo, mainMat);
        const angle = (i / 6) * Math.PI * 2;
        tentacle.position.set(Math.cos(angle) * sz * 0.28, sz * 0.18, Math.sin(angle) * sz * 0.28);
        orbitParts.push(tentacle);
        bounceRoot.add(tentacle);
      }
    } else if (archetype === 'fish') {
      // Vanilla 1.21.1 fish models (CodModel, SalmonModel, TropicalFishModelA, PufferfishMidModel).
      // All four sheets are 32×32 and the models are tiny (2–8px bodies) with flat 0-thickness fins.
      const T = 32;
      const Q = Math.PI / 4;
      if (shortName === 'cod') {
        addVanillaPart(group, [-1, -2, 0], [2, 4, 7], [0, 0], [0, 22, 0], { texW: T, texH: T });
        addVanillaPart(group, [-1, -2, -3], [2, 4, 3], [11, 0], [0, 22, 0], { texW: T, texH: T });
        addVanillaPart(group, [-1, -2, -1], [2, 3, 1], [0, 0], [0, 22, -3], { texW: T, texH: T });
        addVanillaPart(group, [-2, 0, -1], [2, 0, 2], [22, 1], [-1, 23, 0], { texW: T, texH: T, rot: [0, 0, -Q] });
        addVanillaPart(group, [0, 0, -1], [2, 0, 2], [22, 4], [1, 23, 0], { texW: T, texH: T, rot: [0, 0, Q] });
        const tail = addVanillaPart(group, [0, -2, 0], [0, 4, 4], [22, 3], [0, 22, 7], { texW: T, texH: T });
        swayParts.push({ pivot: tail, axis: 'y', base: 0, amp: 0.45, speed: 12, phase: 0 });
        addVanillaPart(group, [0, -1, -1], [0, 1, 6], [20, -6], [0, 20, 0], { texW: T, texH: T });
      } else if (shortName === 'salmon') {
        const bodyFront = addVanillaPart(group, [-1.5, -2.5, 0], [3, 5, 8], [0, 0], [0, 20, 0], { texW: T, texH: T });
        addVanillaPart(bodyFront, [0, 0, 0], [0, 2, 3], [2, 1], [0, -4.5, 5], { texW: T, texH: T, child: true });
        const bodyBack = addVanillaPart(group, [-1.5, -2.5, 0], [3, 5, 8], [0, 13], [0, 20, 8], { texW: T, texH: T });
        addVanillaPart(bodyBack, [0, -2.5, 0], [0, 5, 6], [20, 10], [0, 0, 8], { texW: T, texH: T, child: true });
        addVanillaPart(bodyBack, [0, 0, 0], [0, 2, 4], [0, 2], [0, -4.5, -1], { texW: T, texH: T, child: true });
        swayParts.push({ pivot: bodyBack, axis: 'y', base: 0, amp: 0.25, speed: 12, phase: 0 });
        addVanillaPart(group, [-1, -2, -3], [2, 4, 3], [22, 0], [0, 20, 0], { texW: T, texH: T });
        addVanillaPart(group, [-2, 0, 0], [2, 0, 2], [-4, 0], [-1.5, 21.5, 0], { texW: T, texH: T, rot: [0, 0, -Q] });
        addVanillaPart(group, [0, 0, 0], [2, 0, 2], [0, 0], [1.5, 21.5, 0], { texW: T, texH: T, rot: [0, 0, Q] });
      } else if (shortName === 'tropical_fish') {
        // Manifest maps tropical_fish to tropical_a.png, which vanilla only uses with model A (small).
        addVanillaPart(group, [-1, -1.5, -3], [2, 3, 6], [0, 0], [0, 22, 0], { texW: T, texH: T });
        const tail = addVanillaPart(group, [0, -1.5, 0], [0, 3, 6], [22, -6], [0, 22, 3], { texW: T, texH: T });
        swayParts.push({ pivot: tail, axis: 'y', base: 0, amp: 0.45, speed: 12, phase: 0 });
        addVanillaPart(group, [-2, -1, 0], [2, 2, 0], [2, 16], [-1, 22.5, 0], { texW: T, texH: T, rot: [0, Q, 0] });
        addVanillaPart(group, [0, -1, 0], [2, 2, 0], [2, 12], [1, 22.5, 0], { texW: T, texH: T, rot: [0, -Q, 0] });
        addVanillaPart(group, [0, -3, 0], [0, 3, 6], [10, -5], [0, 20.5, -3], { texW: T, texH: T });
      } else {
        // Pufferfish: the puff state is not part of the mob packet, so render the mid (inflated) model.
        addVanillaPart(group, [-2.5, -5, -2.5], [5, 5, 5], [12, 22], [0, 22, 0], { texW: T, texH: T });
        const rightBlue = addVanillaPart(group, [-2, 0, 0], [2, 0, 2], [24, 0], [-2.5, 17, -1.5], { texW: T, texH: T });
        const leftBlue = addVanillaPart(group, [0, 0, 0], [2, 0, 2], [24, 3], [2.5, 17, -1.5], { texW: T, texH: T });
        // Vanilla: right.zRot = -0.2 + 0.4 sin(0.2t), left = -right; mirrored frame flips the sign.
        swayParts.push({ pivot: rightBlue, axis: 'z', base: 0.2, amp: -0.4, speed: 4, phase: 0 });
        swayParts.push({ pivot: leftBlue, axis: 'z', base: -0.2, amp: 0.4, speed: 4, phase: 0 });
        addVanillaPart(group, [-2.5, -1, 0], [5, 1, 1], [15, 16], [0, 17, -2.5], { texW: T, texH: T, rot: [Q, 0, 0] });
        addVanillaPart(group, [-2.5, -1, -1], [5, 1, 1], [10, 16], [0, 17, 2.5], { texW: T, texH: T, rot: [-Q, 0, 0] });
        addVanillaPart(group, [-1, -5, 0], [1, 5, 1], [8, 16], [-2.5, 22, -2.5], { texW: T, texH: T, rot: [0, -Q, 0] });
        addVanillaPart(group, [-1, -5, 0], [1, 5, 1], [8, 16], [-2.5, 22, 2.5], { texW: T, texH: T, rot: [0, Q, 0] });
        addVanillaPart(group, [0, -5, 0], [1, 5, 1], [4, 16], [2.5, 22, 2.5], { texW: T, texH: T, rot: [0, -Q, 0] });
        addVanillaPart(group, [0, -5, 0], [1, 5, 1], [0, 16], [2.5, 22, -2.5], { texW: T, texH: T, rot: [0, Q, 0] });
        addVanillaPart(group, [0, 0, 0], [1, 1, 1], [8, 22], [0.5, 22, 2.5], { texW: T, texH: T, rot: [Q, 0, 0] });
        addVanillaPart(group, [-2.5, 0, 0], [5, 1, 1], [17, 21], [0, 22, -2.5], { texW: T, texH: T, rot: [-Q, 0, 0] });
      }
    } else if (archetype === 'aquatic') {
      // SquidModel / DolphinModel / TadpoleModel from vanilla 1.21.1.
      if (shortName === 'squid' || shortName === 'glow_squid') {
        addVanillaPart(group, [-6, -8, -6], [12, 16, 12], [0, 0], [0, 8, 0], { texW: 64, texH: 32 });
        for (let k = 0; k < 8; k++) {
          const a = (k * Math.PI * 2) / 8;
          const ry = (k * Math.PI * -2) / 8 + Math.PI / 2;
          const tentacle = addVanillaPart(
            group,
            [-1, 0, -1],
            [2, 18, 2],
            [48, 0],
            [Math.cos(a) * 5, 15, Math.sin(a) * 5],
            { texW: 64, texH: 32, rot: [0, ry, 0] },
          );
          swayParts.push({ pivot: tentacle, axis: 'x', base: 0.18, amp: 0.22, speed: 5, phase: k * 0.8 });
        }
      } else if (shortName === 'dolphin') {
        const body = addVanillaPart(group, [-4, -7, 0], [8, 7, 13], [22, 0], [0, 22, -5], { texW: 64, texH: 64 });
        addVanillaPart(body, [-0.5, 0, 8], [1, 4, 5], [51, 0], [0, 0, 0], {
          texW: 64,
          texH: 64,
          rot: [Math.PI / 3, 0, 0],
          child: true,
        });
        addVanillaPart(body, [-0.5, -4, 0], [1, 4, 7], [48, 20], [2, -2, 4], {
          texW: 64,
          texH: 64,
          rot: [Math.PI / 3, 0, (Math.PI * 2) / 3],
          child: true,
        });
        addVanillaPart(body, [-0.5, -4, 0], [1, 4, 7], [48, 20], [-2, -2, 4], {
          texW: 64,
          texH: 64,
          rot: [Math.PI / 3, 0, (-Math.PI * 2) / 3],
          child: true,
        });
        const tail = addVanillaPart(body, [-2, -2.5, 0], [4, 5, 11], [0, 19], [0, -2.5, 11], {
          texW: 64,
          texH: 64,
          rot: [-0.10471976, 0, 0],
          child: true,
        });
        swayParts.push({ pivot: tail, axis: 'x', base: -0.10471976, amp: 0.1, speed: 6, phase: 0 });
        const tailFin = addVanillaPart(tail, [-5, -0.5, 0], [10, 1, 6], [19, 20], [0, 0, 9], {
          texW: 64,
          texH: 64,
          child: true,
        });
        swayParts.push({ pivot: tailFin, axis: 'x', base: 0, amp: 0.2, speed: 6, phase: 0 });
        const head = addVanillaPart(body, [-4, -3, -3], [8, 7, 6], [0, 0], [0, -4, -3], {
          texW: 64,
          texH: 64,
          child: true,
        });
        addVanillaPart(head, [-1, 2, -7], [2, 2, 4], [0, 13], [0, 0, 0], { texW: 64, texH: 64, child: true });
      } else {
        // Tadpole (16×16 sheet): body plus a flat tail fin.
        addVanillaPart(group, [-1.5, -1, 0], [3, 2, 3], [0, 0], [0, 22, -3], { texW: 16, texH: 16 });
        const tail = addVanillaPart(group, [0, -1, 0], [0, 2, 7], [0, 0], [0, 22, 0], { texW: 16, texH: 16 });
        swayParts.push({ pivot: tail, axis: 'y', base: 0, amp: 0.25, speed: 6, phase: 0 });
      }
    } else if (archetype === 'phantom') {
      // Vanilla 1.21.1 PhantomModel: 5x3x9 body, 7x3x5 head, two-piece 6x2x9 + 13x1x9 wings and a
      // two-piece tail. Vanilla model space is y-down around y=0 facing -Z; addVanillaPart's
      // 24px feet offset does not apply here, so map directly with a small lift above the origin.
      const PH_Y = 3.2;
      const addPhantomPart = (
        parent: THREE.Object3D,
        origin: [number, number, number],
        size: [number, number, number],
        uv: [number, number],
        pivot: [number, number, number],
        opts?: { rot?: [number, number, number]; child?: boolean; mirror?: boolean },
      ): THREE.Group => {
        const [w, h, d] = size;
        const [u, v] = uv;
        const [rx, ry, rz] = opts?.rot ?? [0, 0, 0];
        const holder = new THREE.Group();
        holder.position.set(
          pivot[0] * PX,
          (opts?.child ? -pivot[1] : PH_Y - pivot[1]) * PX,
          -pivot[2] * PX,
        );
        holder.rotation.set(rx, -ry, -rz);
        const mesh = makeBox(w, h, d, u, v, mainMat, 64, 64, Boolean(opts?.mirror));
        mesh.position.set(
          (origin[0] + w * 0.5) * PX,
          -(origin[1] + h * 0.5) * PX,
          -(origin[2] + d * 0.5) * PX,
        );
        holder.add(mesh);
        parent.add(holder);
        return holder;
      };

      const body = addPhantomPart(group, [-3, -2, -8], [5, 3, 9], [0, 8], [0, 0, 0], { rot: [-0.1, 0, 0] });
      const tailBase = addPhantomPart(body, [-2, 0, 0], [3, 2, 6], [3, 20], [0, -2, 1], { child: true });
      const tailTip = addPhantomPart(tailBase, [-1, 0, 0], [1, 1, 6], [4, 29], [0, 0.5, 6], { child: true });
      const leftWingBase = addPhantomPart(body, [0, 0, 0], [6, 2, 9], [23, 12], [2, -2, -8], { rot: [0, 0, 0.1], child: true });
      const leftWingTip = addPhantomPart(leftWingBase, [0, 0, 0], [13, 1, 9], [16, 24], [6, 0, 0], { rot: [0, 0, 0.1], child: true });
      const rightWingBase = addPhantomPart(body, [-6, 0, 0], [6, 2, 9], [23, 12], [-3, -2, -8], { rot: [0, 0, -0.1], child: true, mirror: true });
      const rightWingTip = addPhantomPart(rightWingBase, [-13, 0, 0], [13, 1, 9], [16, 24], [-6, 0, 0], { rot: [0, 0, -0.1], child: true, mirror: true });
      const head = addPhantomPart(body, [-4, -2, -5], [7, 3, 5], [0, 0], [0, 1, -7], { rot: [0.2, 0, 0], child: true });
      phantomRig = { leftWingBase, leftWingTip, rightWingBase, rightWingTip, tailBase, tailTip, head };
    } else {
      // Tier 3: Generic stylized 3D hitbox model sized to mob.width x mob.height
      const w = Math.max(0.38, Math.min(3.5, mob.width || 0.75));
      const h = Math.max(0.45, Math.min(4.2, mob.height || 1.2));
      bounceRoot = new THREE.Group();
      group.add(bounceRoot);

      const legH = Math.min(0.42, h * 0.26);
      const bodyH = Math.max(0.22, h - legH);
      const bodyGeo = applyBakedBoxShading(new THREE.BoxGeometry(w * 0.88, bodyH, w * 0.88));
      geometries.push(bodyGeo);
      const body = new THREE.Mesh(bodyGeo, mainMat);
      body.position.y = legH + bodyH * 0.5;
      bounceRoot.add(body);

      const footMat = makeMat(mob.hostile ? 0x7c3030 : 0x2f6975, { textured: false });
      for (const sx of [-1, 1]) {
        const lp = new THREE.Group();
        lp.position.set(sx * w * 0.22, legH, 0);
        const lg = applyBakedBoxShading(new THREE.BoxGeometry(w * 0.3, legH, w * 0.34));
        geometries.push(lg);
        const lm = new THREE.Mesh(lg, footMat);
        lm.position.y = -legH * 0.5;
        lp.add(lm);
        legs.push(lp);
        bounceRoot.add(lp);
      }

      // Front eyes so facing direction is immediately readable
      const eyeMat = makeMat(mob.hostile ? 0xffe45c : 0xeef8ff, { textured: false });
      const eyeSize = Math.max(0.06, Math.min(0.16, w * 0.16));
      const eyeGeo = applyBakedBoxShading(new THREE.BoxGeometry(eyeSize, eyeSize, 0.04));
      geometries.push(eyeGeo);
      const eyeY = legH + bodyH * 0.72;
      const eyeZ = w * 0.44 + 0.015;
      const eyeL = new THREE.Mesh(eyeGeo, eyeMat);
      eyeL.position.set(-w * 0.18, eyeY, eyeZ);
      const eyeR = new THREE.Mesh(eyeGeo, eyeMat);
      eyeR.position.set(w * 0.18, eyeY, eyeZ);
      bounceRoot.add(eyeL, eyeR);
    }

    // Fish/squid models are authored floating in water (squid tentacles hang below the feet
    // plane); rest their lowest point on the ground so they never sink into terrain.
    if (archetype === 'fish' || archetype === 'aquatic') {
      const bounds = new THREE.Box3().setFromObject(group);
      if (Number.isFinite(bounds.min.y)) group.position.y -= bounds.min.y;
    }

    if (mob.baby) {
      group.scale.multiplyScalar(0.55);
    }

    this.rig = {
      group,
      headPivot,
      legs,
      arms,
      wings,
      orbitParts,
      swayParts,
      bounceRoot,
      zombieArms,
      geometries,
      materials,
      uvSpecs,
      texturedMaterials,
      baseColors,
      ...(headBaseX !== 0 ? { headBaseX } : {}),
      ...(phantomRig ? { phantom: phantomRig } : {}),
    };
    this.modelGroup.add(group);

    // Load real extracted entity texture asynchronously (shared & cached per URL)
    if (texUrl) {
      const rigRef = this.rig;
      const sheepWool = shortName === 'sheep' ? sheepWoolMat : null;
      const woolTint = shortName === 'sheep' ? (resolveMobColor(this.mob.color) ?? 0xffffff) : 0xffffff;
      loadEntityTexture(texUrl, (tex, texW, texH) => {
        if (this.disposed || this.rig !== rigRef) return;
        for (const spec of rigRef.uvSpecs) {
          applyBoxUV(spec, texW, texH);
        }
        for (const mat of rigRef.texturedMaterials) {
          if (mat === sheepWool) continue;
          mat.map = tex;
          rigRef.baseColors.set(mat, 0xffffff);
          if (!this.hurtTintActive) mat.color.setHex(0xffffff);
          mat.needsUpdate = true;
        }
        if (sheepWool) {
          // Sheep wool uses the separate sheep_fur texture, tinted by dye color (default white).
          const furUrl = clientAssets.getEntityTextureUrl('minecraft:sheep#fur');
          if (furUrl) {
            loadEntityTexture(furUrl, (furTex, fw, fh) => {
              if (this.disposed || this.rig !== rigRef) return;
              for (const spec of rigRef.uvSpecs) applyBoxUV(spec, fw, fh);
              sheepWool.map = furTex;
              rigRef.baseColors.set(sheepWool, woolTint);
              if (!this.hurtTintActive) sheepWool.color.setHex(woolTint);
              sheepWool.needsUpdate = true;
            });
          }
        }
      });
    }
  }

  private redrawLabel(): void {
    const { name, hp, maxHp, hostile } = this.mob;
    const hpRounded = Math.max(0, Math.round(hp * 10) / 10);
    const maxRounded = Math.max(1, Math.round(maxHp * 10) / 10);
    const key = `${name}|${hpRounded}|${maxRounded}|${hostile ? 1 : 0}`;
    if (key === this.lastLabelKey) return;
    this.lastLabelKey = key;

    const ctx = this.labelCanvas.getContext('2d')!;
    const W = this.labelCanvas.width;
    const H = this.labelCanvas.height;
    ctx.clearRect(0, 0, W, H);

    // Pill background
    ctx.fillStyle = 'rgba(10, 15, 28, 0.8)';
    ctx.beginPath();
    ctx.roundRect(10, 4, W - 20, H - 8, 10);
    ctx.fill();
    ctx.strokeStyle = hostile ? 'rgba(255, 107, 107, 0.7)' : 'rgba(83, 242, 168, 0.65)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Name text
    ctx.fillStyle = '#f1f5f9';
    ctx.font = 'bold 18px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const displayName = name.length > 18 ? `${name.slice(0, 17)}…` : name;
    ctx.fillText(displayName, W * 0.5, 22);

    // HP bar
    const ratio = Math.max(0, Math.min(1, hp / Math.max(1, maxHp)));
    const barX = 24;
    const barY = 37;
    const barW = W - 48;
    const barH = 14;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.beginPath();
    ctx.roundRect(barX, barY, barW, barH, 4);
    ctx.fill();

    ctx.fillStyle = ratio > 0.5 ? '#4ade80' : ratio > 0.25 ? '#facc15' : '#f87171';
    if (ratio > 0) {
      ctx.beginPath();
      ctx.roundRect(barX, barY, Math.max(6, barW * ratio), barH, 4);
      ctx.fill();
    }

    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 11px system-ui, sans-serif';
    ctx.fillText(`${hpRounded} / ${maxRounded}`, W * 0.5, barY + barH * 0.5 + 0.5);

    this.labelTex.needsUpdate = true;
  }

  private updateLabelVisibility(): void {
    const damaged = this.mob.maxHp > 0 && this.mob.hp < this.mob.maxHp - 0.01;
    const show = this.hovered || damaged;
    this.labelSprite.visible = show;
    if (show) {
      this.redrawLabel();
      const scaleY = this.mob.baby ? 0.55 : 1;
      const topY = Math.max(0.65, (this.mob.height || 1.2) * scaleY) + 0.42;
      this.labelSprite.position.y = topY;
    }
  }

  private applyHurtTint(active: boolean): void {
    if (this.hurtTintActive === active) return;
    this.hurtTintActive = active;
    if (this.rig) {
      for (const mat of this.rig.materials) {
        const base = this.rig.baseColors.get(mat) ?? 0xffffff;
        mat.color.setHex(active ? 0xff4d4d : base);
      }
    }
    if (this.geckoInstance) {
      for (const [mat, origHex] of this.geckoOrigColors.entries()) {
        const m = mat as THREE.MeshBasicMaterial;
        if (m.color) m.color.setHex(active ? 0xff5555 : origHex);
      }
    }
  }

  update(mob: WorldMobEntity): void {
    const prev = this.mob;
    this.mob = mob;
    if (
      this.initialized &&
      !this.geckoInstance &&
      (Boolean(prev?.sheared) !== Boolean(mob.sheared) || prev?.color !== mob.color)
    ) {
      // Sheep wool overlay is conditionally built; rebuild when sheared/dye state changes.
      this.disposeRig();
      this.buildSkeletalModel(mob);
    }
    const now = performance.now();
    if (this.initialized && this.lastUpdateAt > 0) {
      const elapsed = Math.max(0.016, Math.min(1.5, (now - this.lastUpdateAt) / 1000));
      this.goalVelocity.set(
        (mob.x - this.goalPos.x) / elapsed,
        (mob.y - this.goalPos.y) / elapsed,
        (mob.z - this.goalPos.z) / elapsed,
      );
      // Ignore teleports / despawn-respawn jumps; let the lerp snap instead of flying.
      if (this.goalVelocity.lengthSq() > 400) this.goalVelocity.set(0, 0, 0);
    }
    this.goalPos.set(mob.x, mob.y, mob.z);
    this.lastUpdateAt = now;
    this.goalYaw = (-(mob.yaw ?? 0) * Math.PI) / 180;
    this.goalHeadYaw = (-(mob.headYaw ?? mob.yaw ?? 0) * Math.PI) / 180;
    this.goalPitch = ((mob.pitch ?? 0) * Math.PI) / 180;

    if (!this.initialized) {
      this.root.position.copy(this.goalPos);
      this.curYaw = this.goalYaw;
      this.curHeadYaw = this.goalHeadYaw;
      this.curPitch = this.goalPitch;
      this.modelGroup.rotation.y = this.curYaw;
      this.initialized = true;
    }

    if ((mob.hurtTime ?? 0) > 0) {
      this.hurtFlashRemaining = Math.max(this.hurtFlashRemaining, 0.28);
    }

    this.updateLabelVisibility();
  }

  setHovered(hovered: boolean): void {
    if (this.hovered === hovered) return;
    this.hovered = hovered;
    this.hoverRing.visible = hovered;
    this.updateLabelVisibility();
  }

  flashHurt(): void {
    this.hurtFlashRemaining = 0.32;
    this.applyHurtTint(true);
  }

  /** Smooth position & yaw interpolation at full render framerate */
  tickPosition(dt: number): void {
    const smooth = Math.min(1, dt * 12);
    const prevX = this.root.position.x;
    const prevZ = this.root.position.z;
    // Extrapolate from the last server update using its measured velocity, so 10 Hz mob
    // updates still glide smoothly between packets instead of stepping once per packet.
    const sinceUpdate = this.lastUpdateAt > 0 ? Math.min(0.4, Math.max(0, (performance.now() - this.lastUpdateAt) / 1000)) : 0;
    const targetX = this.goalPos.x + this.goalVelocity.x * sinceUpdate;
    const targetY = this.goalPos.y + this.goalVelocity.y * sinceUpdate;
    const targetZ = this.goalPos.z + this.goalVelocity.z * sinceUpdate;
    this.root.position.lerp(_mobTargetPos.set(targetX, targetY, targetZ), smooth);

    const instantSpeed = Math.hypot(this.root.position.x - prevX, this.root.position.z - prevZ) / Math.max(0.001, dt);
    this.moveSpeed = this.moveSpeed * 0.78 + instantSpeed * 0.22;

    this.curYaw = lerpAngleRad(this.curYaw, this.goalYaw, smooth);
    this.curHeadYaw = lerpAngleRad(this.curHeadYaw, this.goalHeadYaw, smooth);
    this.curPitch += (this.goalPitch - this.curPitch) * smooth;

    this.modelGroup.rotation.y = this.curYaw;

    if (this.hurtFlashRemaining > 0) {
      this.hurtFlashRemaining = Math.max(0, this.hurtFlashRemaining - dt);
      this.applyHurtTint(true);
    } else if (this.hurtTintActive) {
      this.applyHurtTint(false);
    }
  }

  /** Skeletal limb / wing / GeckoLib animation throttled by Animation FPS */
  tickAnim(animStep: number): void {
    if (this.geckoInstance) {
      this.geckoInstance.tick(animStep);
      return;
    }
    const rig = this.rig;
    if (!rig) return;

    if (rig.headPivot) {
      const relYaw = lerpAngleRad(0, this.curHeadYaw - this.curYaw, 1);
      rig.headPivot.rotation.y = Math.max(-1.2, Math.min(1.2, relYaw));
      rig.headPivot.rotation.x = (rig.headBaseX ?? 0) + Math.max(-0.9, Math.min(0.9, this.curPitch));
    }

    const walkAmp = Math.min(0.75, this.moveSpeed * 0.18);
    if (walkAmp > 0.03) {
      this.walkPhase += animStep * (5.5 + Math.min(6, this.moveSpeed * 1.4));
      for (let i = 0; i < rig.legs.length; i++) {
        const dir = i % 2 === 0 ? 1 : -1;
        rig.legs[i].rotation.x = Math.sin(this.walkPhase) * walkAmp * dir;
      }
      for (let i = 0; i < rig.arms.length; i++) {
        const dir = i % 2 === 0 ? -1 : 1;
        rig.arms[i].rotation.x = (rig.zombieArms ? -Math.PI * 0.42 : 0) + Math.sin(this.walkPhase) * walkAmp * 0.65 * dir;
      }
    } else {
      for (const leg of rig.legs) leg.rotation.x *= 0.72;
      for (const arm of rig.arms) {
        const restX = rig.zombieArms ? -Math.PI * 0.42 : 0;
        arm.rotation.x += (restX - arm.rotation.x) * 0.3;
      }
    }

    // Vanilla PhantomModel flap: f = ageInTicks * 7.448451° (20 ticks/s), wings ±16°, tail ±5°.
    if (rig.phantom) {
      this.wingPhase += animStep * 2.600;
      const f = this.wingPhase;
      const flap = Math.cos(f) * 16 * (Math.PI / 180);
      rig.phantom.leftWingBase.rotation.z = -flap;
      rig.phantom.leftWingTip.rotation.z = -flap;
      rig.phantom.rightWingBase.rotation.z = flap;
      rig.phantom.rightWingTip.rotation.z = flap;
      const tail = -(5 + Math.cos(f * 2) * 5) * (Math.PI / 180);
      rig.phantom.tailBase.rotation.x = tail;
      rig.phantom.tailTip.rotation.x = tail;
      rig.phantom.head.rotation.x = 0.2 + Math.max(-0.5, Math.min(0.5, this.curPitch));
    }

    // Flapping wings (chicken / bee)
    if (rig.wings.length > 0) {
      this.wingPhase += animStep * (this.moveSpeed > 0.3 ? 18 : 10);
      const flap = Math.sin(this.wingPhase) * 0.55;
      for (let i = 0; i < rig.wings.length; i++) {
        const side = i % 2 === 0 ? -1 : 1;
        rig.wings[i].rotation.z = side * (0.25 + flap);
      }
    }

    // Orbiting / hovering parts (blaze rods, ghast tentacles)
    if (rig.orbitParts.length > 0) {
      this.wingPhase += animStep * 2.4;
      for (let i = 0; i < rig.orbitParts.length; i++) {
        const p = rig.orbitParts[i];
        const angle = this.wingPhase + (i / rig.orbitParts.length) * Math.PI * 2;
        const r = Math.hypot(p.position.x, p.position.z) || 0.45;
        p.position.x = Math.cos(angle) * r;
        p.position.z = Math.sin(angle) * r;
      }
    }

    // Swimming sway: fish tails, puffer fins, squid tentacles, dolphin tail
    if (rig.swayParts.length > 0) {
      this.swayPhase += animStep;
      for (const part of rig.swayParts) {
        part.pivot.rotation[part.axis] = part.base + Math.sin(this.swayPhase * part.speed + part.phase) * part.amp;
      }
    }

    // Subtle hover/bounce for bees, slimes, ghasts, generic mobs
    if (rig.bounceRoot) {
      if (rig.wings.length > 0) {
        rig.bounceRoot.position.y = Math.sin(this.wingPhase * 0.4) * 0.06;
      } else if (walkAmp > 0.03) {
        rig.bounceRoot.position.y = Math.abs(Math.sin(this.walkPhase)) * 0.12;
      } else {
        rig.bounceRoot.position.y *= 0.8;
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    this.disposeRig();
    if (this.geckoInstance) {
      this.modelGroup.remove(this.geckoInstance.root);
      this.geckoInstance.dispose();
      this.geckoInstance = null;
    }
    this.geckoOrigColors.clear();
    this.hitMesh.geometry.dispose();
    this.hoverRing.geometry.dispose();
    (this.hoverRing.material as THREE.Material).dispose();
    this.labelTex.dispose();
    this.labelSprite.material.dispose();
    this.root.clear();
  }
}
