import * as THREE from 'three';
import type { BlockAtlasIndex } from '../lib/assets';

export interface MekWindExtraData {
  active?: boolean;
  speedRatio?: number;
}

export interface MekTurbineExtraData {
  blades?: number;
  hIndex?: number;
  rotating?: boolean;
}

interface McBoxSpec {
  name: string;
  u: number;
  v: number;
  /** Local box origin in MC ModelPart pixels */
  x: number;
  y: number;
  z: number;
  dx: number;
  dy: number;
  dz: number;
  /** PartPose offset in MC pixels */
  ox: number;
  oy: number;
  oz: number;
  /** PartPose rotation in radians (MC XYZ Euler) */
  rx?: number;
  ry?: number;
  rz?: number;
}

const WIND_TEX_W = 128;
const WIND_TEX_H = 128;

// Exact 21 ModelPartData definitions from mekanism.generators.client.model.ModelWindGenerator (10.7.19.85)
const WIND_STATIC_BOXES: McBoxSpec[] = [
  { name: 'head', u: 20, v: 0, x: -3.5, y: -3.5, z: 0, dx: 7, dy: 7, dz: 9, ox: 0, oy: -48, oz: -4 },
  { name: 'plateConnector2', u: 42, v: 34, x: 0, y: 0, z: 0, dx: 6, dy: 6, dz: 10, ox: -3, oy: 13, oz: -7 },
  { name: 'plateConnector', u: 0, v: 75, x: 0, y: 0, z: 0, dx: 4, dy: 2, dz: 2, ox: -2, oy: 19, oz: -5.5 },
  { name: 'plate', u: 42, v: 25, x: 0, y: 0, z: 0, dx: 8, dy: 8, dz: 1, ox: -4, oy: 12, oz: -8 },
  { name: 'baseRim', u: 26, v: 50, x: 0, y: 0, z: 0, dx: 12, dy: 2, dz: 12, ox: -6, oy: 21, oz: -6 },
  { name: 'base', u: 10, v: 64, x: 0, y: 0, z: 0, dx: 16, dy: 2, dz: 16, ox: -8, oy: 22, oz: -8 },
  { name: 'wire', u: 74, v: 0, x: -1, y: 0, z: -1.1, dx: 2, dy: 65, dz: 2, ox: 0, oy: -46, oz: -1.5, rx: -0.0349066 },
  { name: 'rearPlate1', u: 20, v: 16, x: -2.5, y: -6, z: 0, dx: 5, dy: 6, dz: 3, ox: 0, oy: -44.5, oz: 4, rx: 0.122173 },
  { name: 'rearPlate2', u: 36, v: 16, x: -1.5, y: -5, z: -1, dx: 3, dy: 5, dz: 2, ox: 0, oy: -45, oz: 7, rx: 0.2094395 },
  { name: 'post1a', u: 0, v: 0, x: -2.5, y: 0, z: -2.5, dx: 5, dy: 68, dz: 5, ox: 0, oy: -46, oz: 0, rx: -0.0349066, rz: 0.0349066 },
  { name: 'post1b', u: 0, v: 0, x: -2.5, y: 0, z: -2.5, dx: 5, dy: 68, dz: 5, ox: 0, oy: -46, oz: 0, rx: 0.0349066, rz: -0.0349066 },
  { name: 'post1c', u: 0, v: 0, x: -2.5, y: 0, z: -2.5, dx: 5, dy: 68, dz: 5, ox: 0, oy: -46, oz: 0, rx: 0.0347321, rz: 0.0347321 },
  { name: 'post1d', u: 0, v: 0, x: -2.5, y: 0, z: -2.5, dx: 5, dy: 68, dz: 5, ox: 0, oy: -46, oz: 0, rx: -0.0347321, rz: -0.0347321 },
];

// Rotor boxes expressed relative to the rotor hub pivot at MC model space (0, -48, 0)
const WIND_ROTOR_BOXES: McBoxSpec[] = [
  { name: 'bladeCap', u: 22, v: 0, x: -1, y: -1, z: -8, dx: 2, dy: 2, dz: 1, ox: 0, oy: 0, oz: 0 },
  { name: 'bladeCenter', u: 20, v: 25, x: -2, y: -2, z: -7, dx: 4, dy: 4, dz: 3, ox: 0, oy: 0, oz: 0 },
  { name: 'blade1a', u: 20, v: 32, x: -1, y: -32, z: 0, dx: 2, dy: 32, dz: 1, ox: 0, oy: 0, oz: -5.99 },
  { name: 'blade1b', u: 26, v: 32, x: -2, y: -28, z: 0, dx: 2, dy: 28, dz: 1, ox: 0, oy: 0, oz: -6, rz: 0.0349066 },
  { name: 'blade2a', u: 20, v: 32, x: -1, y: 0, z: 0, dx: 2, dy: 32, dz: 1, ox: 0, oy: 0, oz: -6, rz: 1.047198 },
  { name: 'blade2b', u: 26, v: 32, x: 0, y: 0, z: 0, dx: 2, dy: 28, dz: 1, ox: 0, oy: 0, oz: -6.01, rz: 1.082104 },
  { name: 'blade3a', u: 20, v: 32, x: -1, y: 0, z: 0, dx: 2, dy: 32, dz: 1, ox: 0, oy: 0, oz: -6, rz: -1.047198 },
  { name: 'blade3b', u: 26, v: 32, x: 0, y: 0, z: 0, dx: 2, dy: 28, dz: 1, ox: 0, oy: 0, oz: -6.01, rz: -1.012291 },
];

interface AtlasSubRect {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
}

function getAtlasRect(atlas: BlockAtlasIndex | null, key: string): AtlasSubRect | null {
  const entry = atlas?.textures?.[key];
  if (!entry) return null;
  // Atlas JSON stores top-left normalized (u, v, w, h) where v=0 is image top (Three.js v=1)
  return {
    u0: entry.u,
    u1: entry.u + entry.w,
    v0: 1 - (entry.v + entry.h),
    v1: 1 - entry.v,
  };
}

function mapUv(
  px: number,
  py: number,
  texW: number,
  texH: number,
  rect: AtlasSubRect | null,
): [number, number] {
  const nu = px / texW;
  const nv = py / texH;
  if (!rect) return [nu, 1 - nv];
  return [
    rect.u0 + nu * (rect.u1 - rect.u0),
    rect.v1 - nv * (rect.v1 - rect.v0),
  ];
}

function shadeNormal(n: THREE.Vector3): number {
  const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z);
  if (ay >= ax && ay >= az) return n.y >= 0 ? 1.0 : 0.56;
  if (az >= ax) return 0.86;
  return 0.74;
}

/**
 * Builds a Three.js BufferGeometry from Minecraft entity/BER ModelPart box specs
 * using standard vanilla box-UV unfolding. Output coordinates remain in MC model
 * space scaled by 1/16 so wrapping with RenderWindGenerator's translate(0.5, 1.5, 0.5)
 * + facing Y-rot + rotateZ(180°) places the base flush on y=0 and head at y=4.5.
 */
function buildMcBoxesGeometry(
  boxes: McBoxSpec[],
  texW: number,
  texH: number,
  rect: AtlasSubRect | null,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const q = new THREE.Quaternion();
  const euler = new THREE.Euler(0, 0, 0, 'ZYX');
  const tmpV = new THREE.Vector3();
  const tmpN = new THREE.Vector3();

  for (const b of boxes) {
    const x0 = b.x, y0 = b.y, z0 = b.z;
    const x1 = b.x + b.dx, y1 = b.y + b.dy, z1 = b.z + b.dz;
    const { u, v, dx, dy, dz } = b;
    euler.set(b.rx ?? 0, b.ry ?? 0, b.rz ?? 0, 'ZYX');
    q.setFromEuler(euler);

    // 6 faces in vanilla CubeDefinition box-UV layout: [verts(4), uvRect[u0,v0,u1,v1], normal]
    const faces: Array<{
      verts: [number, number, number][];
      uv: [number, number, number, number];
      normal: [number, number, number];
    }> = [
      // +X (east)
      {
        verts: [[x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0]],
        uv: [u + dz + dx, v + dz, u + dz + dx + dz, v + dz + dy],
        normal: [1, 0, 0],
      },
      // -X (west)
      {
        verts: [[x0, y0, z1], [x0, y0, z0], [x0, y1, z0], [x0, y1, z1]],
        uv: [u, v + dz, u + dz, v + dz + dy],
        normal: [-1, 0, 0],
      },
      // -Y (top in MC model space since Y points down)
      {
        verts: [[x1, y0, z0], [x0, y0, z0], [x0, y0, z1], [x1, y0, z1]],
        uv: [u + dz, v, u + dz + dx, v + dz],
        normal: [0, -1, 0],
      },
      // +Y (bottom in MC model space)
      {
        verts: [[x1, y1, z1], [x0, y1, z1], [x0, y1, z0], [x1, y1, z0]],
        uv: [u + dz + dx, v + dz, u + dz + dx + dx, v],
        normal: [0, 1, 0],
      },
      // -Z (north / front)
      {
        verts: [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]],
        uv: [u + dz, v + dz, u + dz + dx, v + dz + dy],
        normal: [0, 0, -1],
      },
      // +Z (south / back)
      {
        verts: [[x1, y0, z1], [x0, y0, z1], [x0, y1, z1], [x1, y1, z1]],
        uv: [u + dz + dx + dz, v + dz, u + dz + dx + dz + dx, v + dz + dy],
        normal: [0, 0, 1],
      },
    ];

    for (const f of faces) {
      const baseIdx = positions.length / 3;
      tmpN.set(f.normal[0], f.normal[1], f.normal[2]).applyQuaternion(q);
      // After outer rotateZ(180°), Y is flipped to world up for shading
      const shade = shadeNormal(new THREE.Vector3(-tmpN.x, -tmpN.y, tmpN.z));
      const uvCorners: [number, number][] = [
        mapUv(f.uv[0], f.uv[1], texW, texH, rect),
        mapUv(f.uv[2], f.uv[1], texW, texH, rect),
        mapUv(f.uv[2], f.uv[3], texW, texH, rect),
        mapUv(f.uv[0], f.uv[3], texW, texH, rect),
      ];
      for (let i = 0; i < 4; i++) {
        const vv = f.verts[i];
        tmpV.set(vv[0], vv[1], vv[2]).applyQuaternion(q);
        positions.push((tmpV.x + b.ox) / 16, (tmpV.y + b.oy) / 16, (tmpV.z + b.oz) / 16);
        uvs.push(uvCorners[i][0], uvCorners[i][1]);
        colors.push(shade, shade, shade);
      }
      indices.push(baseIdx, baseIdx + 1, baseIdx + 2, baseIdx, baseIdx + 2, baseIdx + 3);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function facingToYawRad(facing?: string): number {
  switch (facing) {
    case 'south': return Math.PI;
    case 'west': return Math.PI / 2;
    case 'east': return -Math.PI / 2;
    default: return 0;
  }
}

export class MekanismWindGeneratorInstance {
  public readonly group = new THREE.Group();
  private readonly modelRoot = new THREE.Group();
  private readonly rotorPivot = new THREE.Group();
  private readonly staticMesh: THREE.Mesh;
  private readonly rotorMesh: THREE.Mesh;
  private readonly material: THREE.MeshBasicMaterial;
  private readonly ownsMaterial = true;
  private active = true;
  private speedRatio = 0.25;
  private angleRad = 0;
  private currentFacing = 'north';

  constructor(
    wx: number,
    wy: number,
    wz: number,
    facing: string | undefined,
    extra: MekWindExtraData | undefined,
    atlasTexture: THREE.Texture | null,
    atlas: BlockAtlasIndex | null,
  ) {
    this.group.position.set(wx + 0.5, wy, wz + 0.5);
    this.modelRoot.position.set(0, 1.5, 0);
    // Flip MC model Y-down space to Three.js Y-up space (matches RenderWindGenerator Axis.ZP 180°)
    this.modelRoot.rotation.z = Math.PI;
    this.group.add(this.modelRoot);

    const rect = getAtlasRect(atlas, 'mekanismgenerators:render/wind_generator');
    const hasTex = Boolean(atlasTexture && rect);
    this.material = new THREE.MeshBasicMaterial({
      map: hasTex ? atlasTexture : null,
      color: hasTex ? 0xffffff : 0xcbd5e1,
      vertexColors: true,
      alphaTest: 0.1,
      side: THREE.DoubleSide,
    });

    const staticGeo = buildMcBoxesGeometry(WIND_STATIC_BOXES, WIND_TEX_W, WIND_TEX_H, rect);
    this.staticMesh = new THREE.Mesh(staticGeo, this.material);
    this.modelRoot.add(this.staticMesh);

    this.rotorPivot.position.set(0, -48 / 16, 0);
    const rotorGeo = buildMcBoxesGeometry(WIND_ROTOR_BOXES, WIND_TEX_W, WIND_TEX_H, rect);
    this.rotorMesh = new THREE.Mesh(rotorGeo, this.material);
    this.rotorPivot.add(this.rotorMesh);
    this.modelRoot.add(this.rotorPivot);

    this.angleRad = ((wx * 31 + wz * 17) % 360) * (Math.PI / 180);
    this.rotorPivot.rotation.z = this.angleRad;
    this.update(facing, extra);
  }

  update(facing: string | undefined, extra: MekWindExtraData | undefined): void {
    const f = facing || 'north';
    if (f !== this.currentFacing) {
      this.currentFacing = f;
      this.group.rotation.y = facingToYawRad(f);
    }
    this.active = extra?.active ?? true;
    this.speedRatio = typeof extra?.speedRatio === 'number' && Number.isFinite(extra.speedRatio)
      ? Math.max(0.05, Math.min(2.5, extra.speedRatio))
      : 0.25;
  }

  tick(dt: number): void {
    if (!this.active) return;
    // Smooth wind turbine spin scaled by Mekanism height speed ratio
    this.angleRad = (this.angleRad + dt * (1.2 + this.speedRatio * 2.2)) % (Math.PI * 2);
    this.rotorPivot.rotation.z = this.angleRad;
  }

  dispose(): void {
    this.staticMesh.geometry.dispose();
    this.rotorMesh.geometry.dispose();
    if (this.ownsMaterial) this.material.dispose();
  }
}

export class MekanismTurbineRotorInstance {
  public readonly group = new THREE.Group();
  private readonly bladesPivot = new THREE.Group();
  private readonly material: THREE.MeshBasicMaterial;
  private bladeMeshes: THREE.Mesh[] = [];
  private bladeCount = -1;
  private rotating = false;
  private angleRad = 0;

  constructor(
    wx: number,
    wy: number,
    wz: number,
    extra: MekTurbineExtraData | undefined,
    atlasTexture: THREE.Texture | null,
    atlas: BlockAtlasIndex | null,
  ) {
    this.group.position.set(wx + 0.5, wy + 0.5, wz + 0.5);
    this.group.add(this.bladesPivot);
    const rect = getAtlasRect(atlas, 'mekanismgenerators:render/turbine');
    const hasTex = Boolean(atlasTexture && rect);
    this.material = new THREE.MeshBasicMaterial({
      map: hasTex ? atlasTexture : null,
      color: hasTex ? 0xffffff : 0x94a3b8,
      side: THREE.DoubleSide,
    });
    this.update(extra);
  }

  update(extra: MekTurbineExtraData | undefined): void {
    this.rotating = Boolean(extra?.rotating);
    const nextBlades = Math.max(0, Math.min(2, extra?.blades ?? 0));
    if (nextBlades === this.bladeCount) return;
    this.bladeCount = nextBlades;
    for (const m of this.bladeMeshes) {
      this.bladesPivot.remove(m);
      m.geometry.dispose();
    }
    this.bladeMeshes = [];
    if (nextBlades <= 0) return;
    const hIndex = Math.max(1, extra?.hIndex ?? 1);
    const span = Math.min(6, 1.5 + hIndex * 0.45);
    const geo = new THREE.BoxGeometry(0.18, 0.08, span);
    const b1 = new THREE.Mesh(geo, this.material);
    b1.position.set(0, -0.18, span / 2 + 0.14);
    b1.rotation.z = 0.28;
    const b2 = new THREE.Mesh(geo.clone(), this.material);
    b2.position.set(0, -0.18, -(span / 2 + 0.14));
    b2.rotation.z = -0.28;
    this.bladesPivot.add(b1, b2);
    this.bladeMeshes.push(b1, b2);
    if (nextBlades >= 2) {
      const b3 = new THREE.Mesh(geo.clone(), this.material);
      b3.position.set(span / 2 + 0.14, 0.18, 0);
      b3.rotation.y = Math.PI / 2;
      b3.rotation.z = 0.28;
      const b4 = new THREE.Mesh(geo.clone(), this.material);
      b4.position.set(-(span / 2 + 0.14), 0.18, 0);
      b4.rotation.y = Math.PI / 2;
      b4.rotation.z = -0.28;
      this.bladesPivot.add(b3, b4);
      this.bladeMeshes.push(b3, b4);
    }
  }

  tick(dt: number): void {
    if (!this.rotating) return;
    this.angleRad = (this.angleRad + dt * 4.5) % (Math.PI * 2);
    this.bladesPivot.rotation.y = this.angleRad;
  }

  dispose(): void {
    for (const m of this.bladeMeshes) m.geometry.dispose();
    this.bladeMeshes = [];
    this.material.dispose();
  }
}
