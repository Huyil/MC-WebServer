import * as THREE from 'three';
import { clientAssets } from '../lib/assets';

export interface InscriberExtraData {
  inscriberSmash?: boolean;
  inscriberProgress?: number;
  inscriberTop?: string;
  inscriberBottom?: string;
  inscriberMiddle?: string;
  inscriberOutput?: string;
  inscriberUp?: string;
  inscriberFacing?: string;
}

const texLoader = new THREE.TextureLoader();
const iconTexCache = new Map<string, THREE.Texture>();

function loadItemTexture(itemId: string, onReady: (tex: THREE.Texture) => void): void {
  if (!itemId) return;
  const cached = iconTexCache.get(itemId);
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
      iconTexCache.set(itemId, tex);
      onReady(tex);
    },
    undefined,
    () => {},
  );
}

/**
 * 3D animated overlay for AE2 Inscriber (`ae2:inscriber`), replicating vanilla's
 * dual-plate smashing cycle and floating top / bottom / middle item renders.
 */
export class Ae2InscriberInstance {
  readonly group = new THREE.Group();
  private readonly inner = new THREE.Group();
  private readonly topPlate: THREE.Mesh;
  private readonly bottomPlate: THREE.Mesh;
  private readonly topItem: THREE.Mesh;
  private readonly bottomItem: THREE.Mesh;
  private readonly middleItem: THREE.Mesh;

  private smash = false;
  private progress = 0;
  private animPhase = 0;
  private topItemId = '';
  private bottomItemId = '';
  private middleItemId = '';
  private lastOrientSig = '';
  private disposed = false;

  constructor(wx: number, wy: number, wz: number, extra?: InscriberExtraData) {
    this.group.position.set(wx + 0.5, wy + 0.5, wz + 0.5);
    this.group.add(this.inner);

    const plateMat = new THREE.MeshStandardMaterial({
      color: 0x8ea0b5,
      metalness: 0.65,
      roughness: 0.35,
    });
    const trimMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });

    const plateGeom = new THREE.BoxGeometry(0.62, 0.08, 0.62);
    const trimGeom = new THREE.BoxGeometry(0.64, 0.018, 0.64);

    this.topPlate = new THREE.Mesh(plateGeom, plateMat);
    const topTrim = new THREE.Mesh(trimGeom, trimMat);
    topTrim.position.y = -0.042;
    this.topPlate.add(topTrim);
    this.topPlate.position.y = 0.28;

    this.bottomPlate = new THREE.Mesh(plateGeom, plateMat);
    const botTrim = new THREE.Mesh(trimGeom, trimMat);
    botTrim.position.y = 0.042;
    this.bottomPlate.add(botTrim);
    this.bottomPlate.position.y = -0.28;

    this.inner.add(this.topPlate);
    this.inner.add(this.bottomPlate);

    const itemGeom = new THREE.PlaneGeometry(0.36, 0.36);
    const mkItemMesh = (y: number) => {
      const mat = new THREE.MeshBasicMaterial({
        transparent: true,
        side: THREE.DoubleSide,
        alphaTest: 0.1,
      });
      const m = new THREE.Mesh(itemGeom, mat);
      m.rotation.x = -Math.PI / 2;
      m.position.y = y;
      m.visible = false;
      return m;
    };

    this.topItem = mkItemMesh(0.22);
    this.bottomItem = mkItemMesh(-0.22);
    this.middleItem = mkItemMesh(0.0);
    this.inner.add(this.topItem, this.bottomItem, this.middleItem);

    this.updateExtra(extra);
  }

  private applyOrientation(upDir?: string, facingDir?: string): void {
    const sig = `${upDir ?? 'up'}|${facingDir ?? 'north'}`;
    if (sig === this.lastOrientSig) return;
    this.lastOrientSig = sig;
    this.inner.rotation.set(0, 0, 0);
    switch ((upDir ?? 'up').toLowerCase()) {
      case 'down':
        this.inner.rotation.x = Math.PI;
        break;
      case 'north':
        this.inner.rotation.x = -Math.PI / 2;
        break;
      case 'south':
        this.inner.rotation.x = Math.PI / 2;
        break;
      case 'east':
        this.inner.rotation.z = -Math.PI / 2;
        break;
      case 'west':
        this.inner.rotation.z = Math.PI / 2;
        break;
      default:
        break;
    }
  }

  private setSlotItem(mesh: THREE.Mesh, nextId: string, prevRef: 'top' | 'bottom' | 'middle'): void {
    const cur = prevRef === 'top' ? this.topItemId : prevRef === 'bottom' ? this.bottomItemId : this.middleItemId;
    if (cur === nextId) return;
    if (prevRef === 'top') this.topItemId = nextId;
    else if (prevRef === 'bottom') this.bottomItemId = nextId;
    else this.middleItemId = nextId;

    if (!nextId) {
      mesh.visible = false;
      return;
    }
    loadItemTexture(nextId, (tex) => {
      if (this.disposed) return;
      const mat = mesh.material as THREE.MeshBasicMaterial;
      mat.map = tex;
      mat.needsUpdate = true;
      mesh.visible = true;
    });
  }

  updateExtra(extra?: InscriberExtraData): void {
    if (!extra) return;
    this.smash = Boolean(extra.inscriberSmash);
    this.progress = typeof extra.inscriberProgress === 'number' ? extra.inscriberProgress : 0;
    this.applyOrientation(extra.inscriberUp, extra.inscriberFacing);
    this.setSlotItem(this.topItem, extra.inscriberTop ?? '', 'top');
    this.setSlotItem(this.bottomItem, extra.inscriberBottom ?? '', 'bottom');
    const mid = extra.inscriberMiddle || extra.inscriberOutput || '';
    this.setSlotItem(this.middleItem, mid, 'middle');
  }

  tick(dtSec: number): void {
    const active = this.smash || (this.progress > 0 && this.progress < 100);
    if (active) {
      this.animPhase = (this.animPhase + dtSec * 1.15) % 1;
      // Smooth inward smash curve matching vanilla AE2 Inscriber
      const press = this.animPhase < 0.35
        ? this.animPhase / 0.35
        : this.animPhase < 0.65
          ? 1.0
          : 1.0 - (this.animPhase - 0.65) / 0.35;
      const offset = 0.28 - press * 0.2;
      this.topPlate.position.y = offset;
      this.bottomPlate.position.y = -offset;
      this.topItem.position.y = offset - 0.055;
      this.bottomItem.position.y = -offset + 0.055;
      this.middleItem.rotation.z += dtSec * 0.6;
    } else {
      // Gently retract back to resting position
      this.topPlate.position.y += (0.28 - this.topPlate.position.y) * Math.min(1, dtSec * 8);
      this.bottomPlate.position.y += (-0.28 - this.bottomPlate.position.y) * Math.min(1, dtSec * 8);
      this.topItem.position.y = this.topPlate.position.y - 0.055;
      this.bottomItem.position.y = this.bottomPlate.position.y + 0.055;
      this.middleItem.rotation.z += dtSec * 0.35;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.topPlate.geometry.dispose();
    (this.topPlate.material as THREE.Material).dispose();
    this.topItem.geometry.dispose();
    (this.topItem.material as THREE.Material).dispose();
    (this.bottomItem.material as THREE.Material).dispose();
    (this.middleItem.material as THREE.Material).dispose();
  }
}
