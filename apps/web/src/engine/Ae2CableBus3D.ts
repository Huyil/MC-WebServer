import * as THREE from 'three';
import { clientAssets } from '../lib/assets';

export interface CableBusPartData {
  itemId: string;
  kind: 'panel' | 'plate' | 'bus' | 'p2p' | 'fiber';
  online?: boolean;
  spin?: number;
}

export interface CableBusExtraData {
  cableItem?: string;
  cableType?: string;
  colorHex?: string;
  colorName?: string;
  connections?: string[];
  parts?: Record<string, CableBusPartData>;
}

const texLoader = new THREE.TextureLoader();
const partTexCache = new Map<string, THREE.Texture>();

function loadPartIconTexture(itemId: string, onReady: (tex: THREE.Texture) => void): void {
  if (!itemId) return;
  const cached = partTexCache.get(itemId);
  if (cached) {
    onReady(cached);
    return;
  }
  const url = clientAssets.getItemIconUrl(itemId);
  if (!url) return;
  texLoader.load(
    url,
    (tex) => {
      tex.magFilter = THREE.NearestFilter;
      tex.minFilter = THREE.NearestFilter;
      tex.colorSpace = THREE.SRGBColorSpace;
      partTexCache.set(itemId, tex);
      onReady(tex);
    },
    undefined,
    () => {},
  );
}

const DIR_VECTORS: Record<string, [number, number, number]> = {
  north: [0, 0, -1],
  south: [0, 0, 1],
  east: [1, 0, 0],
  west: [-1, 0, 0],
  up: [0, 1, 0],
  down: [0, -1, 0],
};

function applyFaceOrientation(group: THREE.Group, face: string, spin = 0): void {
  // Base local orientation faces +Z (south)
  switch (face) {
    case 'south':
      group.rotation.set(0, 0, 0);
      break;
    case 'north':
      group.rotation.set(0, Math.PI, 0);
      break;
    case 'east':
      group.rotation.set(0, Math.PI / 2, 0);
      break;
    case 'west':
      group.rotation.set(0, -Math.PI / 2, 0);
      break;
    case 'up':
      group.rotation.set(-Math.PI / 2, 0, (spin % 4) * (Math.PI / 2));
      break;
    case 'down':
      group.rotation.set(Math.PI / 2, 0, (spin % 4) * (Math.PI / 2));
      break;
    default:
      break;
  }
}

function busAccentColor(itemId: string): number {
  const id = itemId.toLowerCase();
  if (id.includes('import')) return 0x22c55e;
  if (id.includes('export')) return 0xf97316;
  if (id.includes('storage')) return 0x38bdf8;
  if (id.includes('pattern_access')) return 0xa855f7;
  if (id.includes('pattern_encoding')) return 0xfacc15;
  if (id.includes('crafting_terminal')) return 0x38bdf8;
  return 0x60a5fa;
}

/**
 * 3D dynamic renderer for AE2 multipart `ae2:cable_bus` blocks:
 * renders the central cable (glass / covered / smart / dense) with directional arms
 * plus face-attached panels (ME Terminals, Pattern Encoding/Access Terminals, Monitors),
 * flat Pattern Providers / Interfaces, Import/Export/Storage buses, P2P tunnels, and Quartz Fiber.
 */
export class Ae2CableBusInstance {
  readonly group = new THREE.Group();
  private lastSig = '';
  private geoms: THREE.BufferGeometry[] = [];
  private mats: THREE.Material[] = [];
  private disposed = false;

  constructor(wx: number, wy: number, wz: number, extra?: CableBusExtraData) {
    this.group.position.set(wx + 0.5, wy + 0.5, wz + 0.5);
    this.rebuild(extra);
  }

  private trackGeom<T extends THREE.BufferGeometry>(g: T): T {
    this.geoms.push(g);
    return g;
  }

  private trackMat<T extends THREE.Material>(m: T): T {
    this.mats.push(m);
    return m;
  }

  private clearChildren(): void {
    while (this.group.children.length > 0) {
      this.group.remove(this.group.children[0]);
    }
    for (const g of this.geoms) g.dispose();
    for (const m of this.mats) m.dispose();
    this.geoms = [];
    this.mats = [];
  }

  updateExtra(extra?: CableBusExtraData): void {
    const sig = JSON.stringify(extra ?? null);
    if (sig === this.lastSig) return;
    this.lastSig = sig;
    this.rebuild(extra);
  }

  private rebuild(extra?: CableBusExtraData): void {
    if (this.disposed) return;
    this.clearChildren();

    const cableType = (extra?.cableType ?? 'GLASS').toUpperCase();
    const isDense = cableType.includes('DENSE');
    const isSmart = cableType.includes('SMART');
    const isCovered = cableType.includes('COVERED') || isSmart || isDense;
    const thick = isDense ? 10 / 16 : isCovered ? 6 / 16 : 4 / 16;

    const baseColorHex = extra?.colorHex ?? '#6a4fb3';
    const cableColor = new THREE.Color(baseColorHex);
    const cableMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: cableColor,
        roughness: isCovered ? 0.55 : 0.25,
        metalness: isCovered ? 0.15 : 0.35,
        emissive: isSmart || isDense ? cableColor : new THREE.Color(0x000000),
        emissiveIntensity: isSmart || isDense ? 0.28 : 0,
      }),
    );

    const hasCenter = Boolean(extra?.cableItem || (extra?.connections && extra.connections.length > 0));
    const parts = extra?.parts ?? {};
    const hasAnyPart = Object.keys(parts).length > 0;

    if (hasCenter || !hasAnyPart) {
      const hub = new THREE.Mesh(this.trackGeom(new THREE.BoxGeometry(thick, thick, thick)), cableMat);
      this.group.add(hub);

      const conns = new Set<string>(extra?.connections ?? []);
      // Ensure arms also connect to any side with an attached part
      for (const face of Object.keys(parts)) conns.add(face);

      const armLen = (1 - thick) * 0.5;
      for (const dir of conns) {
        const vec = DIR_VECTORS[dir];
        if (!vec) continue;
        const [vx, vy, vz] = vec;
        const gx = vx !== 0 ? armLen : thick * 0.92;
        const gy = vy !== 0 ? armLen : thick * 0.92;
        const gz = vz !== 0 ? armLen : thick * 0.92;
        const arm = new THREE.Mesh(this.trackGeom(new THREE.BoxGeometry(gx, gy, gz)), cableMat);
        arm.position.set(vx * (thick * 0.5 + armLen * 0.5), vy * (thick * 0.5 + armLen * 0.5), vz * (thick * 0.5 + armLen * 0.5));
        this.group.add(arm);

        if (isSmart || isDense) {
          const glowColor = isDense ? 0x38bdf8 : 0x7dd3fc;
          const stripMat = this.trackMat(new THREE.MeshBasicMaterial({ color: glowColor }));
          const sx = vx !== 0 ? armLen * 0.72 : thick * 0.98;
          const sy = vy !== 0 ? armLen * 0.72 : thick * 0.98;
          const sz = vz !== 0 ? armLen * 0.72 : thick * 0.98;
          const strip = new THREE.Mesh(this.trackGeom(new THREE.BoxGeometry(sx, sy, sz)), stripMat);
          strip.position.copy(arm.position);
          this.group.add(strip);
        }
      }
    }

    const metalMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x3b4659,
        metalness: 0.55,
        roughness: 0.42,
      }),
    );
    const frameMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x1e293b,
        metalness: 0.4,
        roughness: 0.5,
      }),
    );

    for (const [face, part] of Object.entries(parts)) {
      const partGroup = new THREE.Group();
      applyFaceOrientation(partGroup, face, part.spin ?? 0);
      const accent = busAccentColor(part.itemId);
      const online = part.online !== false;

      if (part.kind === 'panel') {
        // Rear collar linking panel to cable center
        const collar = new THREE.Mesh(this.trackGeom(new THREE.BoxGeometry(0.36, 0.36, 0.2)), metalMat);
        collar.position.z = 0.28;
        partGroup.add(collar);

        // Beveled dark housing flush with block face (z = +0.5)
        const housing = new THREE.Mesh(this.trackGeom(new THREE.BoxGeometry(0.88, 0.88, 0.14)), frameMat);
        housing.position.z = 0.425;
        partGroup.add(housing);

        // Glowing border ring indicating online channel status
        const borderMat = this.trackMat(
          new THREE.MeshBasicMaterial({ color: online ? accent : 0x334155 }),
        );
        const border = new THREE.Mesh(this.trackGeom(new THREE.BoxGeometry(0.76, 0.76, 0.015)), borderMat);
        border.position.z = 0.498;
        partGroup.add(border);

        // Front screen textured with the terminal/monitor item icon
        const screenMat = this.trackMat(
          new THREE.MeshBasicMaterial({
            color: online ? 0xffffff : 0x777777,
          }),
        );
        const screen = new THREE.Mesh(this.trackGeom(new THREE.PlaneGeometry(0.68, 0.68)), screenMat);
        screen.position.z = 0.508;
        partGroup.add(screen);
        loadPartIconTexture(part.itemId, (tex) => {
          if (this.disposed) return;
          screenMat.map = tex;
          screenMat.needsUpdate = true;
        });
      } else if (part.kind === 'plate') {
        const stem = new THREE.Mesh(this.trackGeom(new THREE.BoxGeometry(0.46, 0.46, 0.22)), metalMat);
        stem.position.z = 0.27;
        partGroup.add(stem);

        const plate = new THREE.Mesh(this.trackGeom(new THREE.BoxGeometry(0.88, 0.88, 0.12)), metalMat);
        plate.position.z = 0.43;
        partGroup.add(plate);

        const iconMat = this.trackMat(new THREE.MeshBasicMaterial({ color: 0xe2e8f0 }));
        const iconFace = new THREE.Mesh(this.trackGeom(new THREE.PlaneGeometry(0.72, 0.72)), iconMat);
        iconFace.position.z = 0.495;
        partGroup.add(iconFace);
        loadPartIconTexture(part.itemId, (tex) => {
          if (this.disposed) return;
          iconMat.map = tex;
          iconMat.needsUpdate = true;
        });
      } else if (part.kind === 'bus') {
        const stem = new THREE.Mesh(this.trackGeom(new THREE.BoxGeometry(0.28, 0.28, 0.28)), metalMat);
        stem.position.z = 0.24;
        partGroup.add(stem);

        const head = new THREE.Mesh(this.trackGeom(new THREE.BoxGeometry(0.5, 0.5, 0.14)), frameMat);
        head.position.z = 0.41;
        partGroup.add(head);

        const rimMat = this.trackMat(new THREE.MeshBasicMaterial({ color: online ? accent : 0x475569 }));
        const rim = new THREE.Mesh(this.trackGeom(new THREE.BoxGeometry(0.38, 0.38, 0.04)), rimMat);
        rim.position.z = 0.485;
        partGroup.add(rim);
      } else if (part.kind === 'fiber') {
        const fMat = this.trackMat(new THREE.MeshBasicMaterial({ color: 0xf8fafc }));
        const fiber = new THREE.Mesh(this.trackGeom(new THREE.BoxGeometry(0.34, 0.34, 0.08)), fMat);
        fiber.position.z = 0.42;
        partGroup.add(fiber);
      } else {
        // p2p / generic part
        const base = new THREE.Mesh(this.trackGeom(new THREE.BoxGeometry(0.56, 0.56, 0.14)), metalMat);
        base.position.z = 0.4;
        partGroup.add(base);
        const coreMat = this.trackMat(new THREE.MeshBasicMaterial({ color: online ? accent : 0x475569 }));
        const core = new THREE.Mesh(this.trackGeom(new THREE.BoxGeometry(0.38, 0.38, 0.06)), coreMat);
        core.position.z = 0.475;
        partGroup.add(core);
      }

      this.group.add(partGroup);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.clearChildren();
  }
}
