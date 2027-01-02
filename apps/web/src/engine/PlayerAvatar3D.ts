import * as THREE from 'three';
import { appPath } from '../lib/base-url';
import type { ItemDef, OnlinePlayerAvatar } from '@wmp/protocol';
import { getBlockMaterial, getItemDropMaterial, isBlockDropItem } from './ProceduralTextures';
import { applyBakedBoxShading } from './entityShading';

const PX = 1 / 16; // 1 MC pixel = 1/16 block

interface LoadedSkinBundle {
  baseTex: THREE.Texture;
  overlayTex: THREE.Texture;
  detectedSlim: boolean;
}

const skinTexCache = new Map<
  string,
  { bundle: LoadedSkinBundle | null; loading: boolean; listeners: Array<(b: LoadedSkinBundle) => void> }
>();

/**
 * Detects an Alex (slim 3px arm) 64x64 skin directly from its pixel alpha layout:
 * on slim skins, right-arm back ends at x=53 leaving cols 54..55 (y=20..31) fully transparent,
 * while the slim right-arm front (x=44..46, y=20..31) is opaque.
 */
function detectSlimFromSkinCanvas(ctx: CanvasRenderingContext2D, origHeight: number): boolean {
  if (origHeight !== 64) return false;
  try {
    const imgData = ctx.getImageData(0, 0, 64, 64).data;
    const alphaAt = (x: number, y: number) => imgData[(y * 64 + x) * 4 + 3];

    // Confirm the right-arm front (44..46, 20..31) actually contains opaque pixels
    let armOpaque = 0;
    for (let y = 20; y < 32; y++) {
      for (let x = 44; x < 47; x++) {
        if (alphaAt(x, y) > 128) armOpaque++;
      }
    }
    if (armOpaque < 18) return false;

    // On slim skins, Steve's extra right-arm back columns (54..55, 20..31) are completely empty (alpha == 0)
    for (let y = 20; y < 32; y++) {
      for (let x = 54; x < 56; x++) {
        if (alphaAt(x, y) > 16) return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Loads a 64x64 player skin into two textures matching vanilla MC's SkinTextureDownloader:
 * - `baseTex`: drawn over solid black (#000) so alpha=0 pixels on the base body never turn transparent
 * - `overlayTex`: preserves PNG alpha for hat/jacket/sleeves/pants overlay cubes
 * Also auto-detects slim (Alex) 3px arm skins when server metadata omits `model: "slim"`.
 */
function loadSkinTexture(
  cacheKey: string,
  src: string,
  fallbackSrc: string | null,
  onLoad: (bundle: LoadedSkinBundle) => void,
): void {
  const existing = skinTexCache.get(cacheKey);
  if (existing) {
    if (existing.bundle) onLoad(existing.bundle);
    else if (existing.loading) existing.listeners.push(onLoad);
    return;
  }
  const entry: { bundle: LoadedSkinBundle | null; loading: boolean; listeners: Array<(b: LoadedSkinBundle) => void> } = {
    bundle: null,
    loading: true,
    listeners: [onLoad],
  };
  skinTexCache.set(cacheKey, entry);

  const img = new Image();
  const isDataUrl = src.startsWith('data:');
  if (!isDataUrl) img.crossOrigin = 'anonymous';
  img.onload = () => {
    // 1. Overlay canvas (preserves original alpha for 2nd layer)
    const overlayCanvas = document.createElement('canvas');
    overlayCanvas.width = 64;
    overlayCanvas.height = 64;
    const oCtx = overlayCanvas.getContext('2d')!;
    oCtx.imageSmoothingEnabled = false;
    oCtx.drawImage(img, 0, 0);
    if (img.height === 32) {
      // Mirror right leg -> left leg and right arm -> left arm for legacy 64x32 skins
      oCtx.save();
      oCtx.translate(32, 48);
      oCtx.scale(-1, 1);
      oCtx.drawImage(img, 0, 16, 16, 16, 0, 0, 16, 16);
      oCtx.restore();
      oCtx.save();
      oCtx.translate(48, 48);
      oCtx.scale(-1, 1);
      oCtx.drawImage(img, 40, 16, 16, 16, 0, 0, 16, 16);
      oCtx.restore();
    }

    const detectedSlim = detectSlimFromSkinCanvas(oCtx, img.height);

    // 2. Base body canvas (filled with opaque black first, matching vanilla setNoAlpha on base layer)
    const baseCanvas = document.createElement('canvas');
    baseCanvas.width = 64;
    baseCanvas.height = 64;
    const bCtx = baseCanvas.getContext('2d')!;
    bCtx.imageSmoothingEnabled = false;
    bCtx.fillStyle = '#000000';
    bCtx.fillRect(0, 0, 64, 64);
    bCtx.drawImage(overlayCanvas, 0, 0);

    const makeTex = (c: HTMLCanvasElement) => {
      const tex = new THREE.CanvasTexture(c);
      tex.magFilter = THREE.NearestFilter;
      tex.minFilter = THREE.NearestFilter;
      tex.generateMipmaps = false;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.needsUpdate = true;
      return tex;
    };

    const bundle: LoadedSkinBundle = {
      baseTex: makeTex(baseCanvas),
      overlayTex: makeTex(overlayCanvas),
      detectedSlim,
    };
    entry.bundle = bundle;
    entry.loading = false;
    for (const cb of entry.listeners) cb(bundle);
    entry.listeners.length = 0;
  };
  let triedDirect = false;
  img.onerror = () => {
    if (!triedDirect && fallbackSrc && fallbackSrc !== src) {
      triedDirect = true;
      img.crossOrigin = 'anonymous';
      img.src = fallbackSrc;
      return;
    }
    entry.loading = false;
    entry.listeners.length = 0;
  };
  img.src = src;
}

/**
 * Sets UV coordinates for one face of a BoxGeometry in MC 64x64 skin pixel space.
 * BoxGeometry face order: +X (right/east), -X (left/west), +Y (top), -Y (bottom), +Z (front), -Z (back).
 */
function setFaceUV(uv: THREE.BufferAttribute, faceIndex: number, x: number, y: number, w: number, h: number) {
  const u0 = x / 64;
  const u1 = (x + w) / 64;
  const vTop = 1 - y / 64;
  const vBot = 1 - (y + h) / 64;
  const i = faceIndex * 4;
  // Standard Three.js BoxGeometry vertex order per face: TL, TR, BL, BR
  uv.setXY(i + 0, u0, vTop);
  uv.setXY(i + 1, u1, vTop);
  uv.setXY(i + 2, u0, vBot);
  uv.setXY(i + 3, u1, vBot);
}

function createSkinBox(
  w: number,
  h: number,
  d: number,
  u: number,
  v: number,
  inflate = 0,
): THREE.BoxGeometry {
  const geo = new THREE.BoxGeometry(w * PX + inflate * 2, h * PX + inflate * 2, d * PX + inflate * 2);
  const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
  // Vanilla Cube layout: the entity's right-hand side is our -X and samples the west column.
  // +X (viewer's right, entity's left side)
  setFaceUV(uv, 0, u + d + w, v + d, d, h);
  // -X (viewer's left, entity's right side)
  setFaceUV(uv, 1, u, v + d, d, h);
  // +Y (top)
  setFaceUV(uv, 2, u + d, v, w, d);
  // -Y (bottom)
  setFaceUV(uv, 3, u + d + w, v, w, d);
  // +Z (front face looking toward +Z)
  setFaceUV(uv, 4, u + d, v + d, w, h);
  // -Z (back)
  setFaceUV(uv, 5, u + d + w + d, v + d, w, h);
  uv.needsUpdate = true;
  return applyBakedBoxShading(geo);
}

function armorColor(itemId: string | null | undefined): number | null {
  if (!itemId) return null;
  const id = itemId.toLowerCase();
  if (id.includes('unobtainium')) return 0xb55cff;
  if (id.includes('vibranium')) return 0x3ee0a8;
  if (id.includes('allthemodium')) return 0xffcc33;
  if (id.includes('mekasuit')) return 0x3be8b0;
  if (id.includes('netherite')) return 0x453d44;
  if (id.includes('diamond')) return 0x48e5e5;
  if (id.includes('gold')) return 0xfcd94c;
  if (id.includes('iron')) return 0xd4dbe4;
  if (id.includes('chainmail')) return 0x9aa4b2;
  if (id.includes('leather')) return 0x8f5b34;
  if (id.includes('copper')) return 0xd97d4f;
  if (id.includes('osmium')) return 0x89c3db;
  if (id.includes('steel')) return 0x707884;
  return 0x7fa2d4;
}

function createNameTag(name: string): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 48;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = 'rgba(9, 14, 26, 0.72)';
  ctx.roundRect(16, 6, 224, 34, 8);
  ctx.fill();
  ctx.strokeStyle = 'rgba(78, 200, 255, 0.55)';
  ctx.lineWidth = 2;
  ctx.roundRect(16, 6, 224, 34, 8);
  ctx.stroke();
  ctx.fillStyle = '#f0f6ff';
  ctx.font = 'bold 20px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(name, 128, 23);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
  sprite.scale.set(1.85, 0.35, 1);
  sprite.position.y = 2.38;
  return sprite;
}

function createHeldMesh(itemId: string, itemMap: Map<string, ItemDef>): THREE.Mesh {
  const isBlk = isBlockDropItem(itemId, itemMap.get(itemId)?.isBlock);
  if (isBlk) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.32, 0.32), getBlockMaterial(itemId));
    mesh.position.set(0, -0.32, 0.22);
    mesh.rotation.set(0.25, 0.65, 0);
    return mesh;
  }
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.46, 0.045), getItemDropMaterial(itemId));
  mesh.position.set(0, -0.3, 0.24);
  mesh.rotation.set(-0.55, Math.PI * 0.5, 0.2);
  return mesh;
}

function lerpAngleRad(cur: number, target: number, t: number): number {
  let diff = ((target - cur + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
  return cur + diff * t;
}

export class PlayerAvatarInstance {
  readonly group = new THREE.Group();
  private readonly bodyPivot = new THREE.Group();
  private readonly headPivot = new THREE.Group();
  private readonly rightArmPivot = new THREE.Group();
  private readonly leftArmPivot = new THREE.Group();
  private readonly rightLegPivot = new THREE.Group();
  private readonly leftLegPivot = new THREE.Group();
  private readonly elytraGroup = new THREE.Group();
  private readonly mainhandAnchor = new THREE.Group();
  private readonly offhandAnchor = new THREE.Group();
  private readonly gazeLine: THREE.Line;

  private readonly skinMat: THREE.MeshBasicMaterial;
  private readonly overlayMat: THREE.MeshBasicMaterial;
  private rArmMesh: THREE.Mesh | null = null;
  private rSleeveMesh: THREE.Mesh | null = null;
  private lArmMesh: THREE.Mesh | null = null;
  private lSleeveMesh: THREE.Mesh | null = null;
  private isSlimModel = false;
  private serverSlim = false;
  private detectedSkinSlim = false;
  private readonly armorHeadMesh: THREE.Mesh;
  private readonly armorChestMesh: THREE.Mesh;
  private readonly armorLegsMesh: THREE.Mesh;
  private readonly armorFeetL: THREE.Mesh;
  private readonly armorFeetR: THREE.Mesh;
  private readonly nameTag: THREE.Sprite;

  private loadedSkinKey = '';
  private currentHeld = '';
  private currentOffhand = '';
  private currentArmorKey = '';
  private walkPhase = 0;
  private swingPhase = 0;

  private goalPos = new THREE.Vector3();
  private goalBodyYaw = 0;
  private goalHeadYaw = 0;
  private goalPitch = 0;
  private sneaking = false;
  private elytraFlying = false;
  private swinging = false;
  private curBodyYaw = 0;
  private curHeadYaw = 0;
  private curPitch = 0;
  private initialized = false;

  constructor(data: OnlinePlayerAvatar, itemMap: Map<string, ItemDef>) {
    this.serverSlim = Boolean(data.slim);

    // Baked per-face vertex shading (entityShading.ts) instead of scene lights: matches the
    // unlit vertex-colored world mesh and avoids three.js r155+ Lambert darkening/cool tint.
    // Base body layer is strictly OPAQUE (no alphaTest) so black/alpha-0 pixels never become holes.
    this.skinMat = new THREE.MeshBasicMaterial({ color: 0xe6d3c2, vertexColors: true });
    this.overlayMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      transparent: true,
      alphaTest: 0.1,
      side: THREE.DoubleSide,
      visible: false,
    });

    // Body pivot at hips/root so sneak & elytra tilt naturally
    this.group.add(this.bodyPivot);

    // Legs (pivoted at hip y = 12px)
    const rLegGeo = createSkinBox(4, 12, 4, 0, 16);
    const rLeg = new THREE.Mesh(rLegGeo, this.skinMat);
    rLeg.position.y = -6 * PX;
    const rPants = new THREE.Mesh(createSkinBox(4, 12, 4, 0, 32, 0.014), this.overlayMat);
    rPants.position.y = -6 * PX;
    this.rightLegPivot.position.set(-2 * PX, 12 * PX, 0);
    this.rightLegPivot.add(rLeg, rPants);

    const lLegGeo = createSkinBox(4, 12, 4, 16, 48);
    const lLeg = new THREE.Mesh(lLegGeo, this.skinMat);
    lLeg.position.y = -6 * PX;
    const lPants = new THREE.Mesh(createSkinBox(4, 12, 4, 0, 48, 0.014), this.overlayMat);
    lPants.position.y = -6 * PX;
    this.leftLegPivot.position.set(2 * PX, 12 * PX, 0);
    this.leftLegPivot.add(lLeg, lPants);

    this.bodyPivot.add(this.rightLegPivot, this.leftLegPivot);

    // Torso (y = 12..24px)
    const torso = new THREE.Mesh(createSkinBox(8, 12, 4, 16, 16), this.skinMat);
    torso.position.y = 18 * PX;
    const jacket = new THREE.Mesh(createSkinBox(8, 12, 4, 16, 32, 0.016), this.overlayMat);
    jacket.position.y = 18 * PX;
    this.bodyPivot.add(torso, jacket);

    // Head (pivoted at neck y = 24px)
    const head = new THREE.Mesh(createSkinBox(8, 8, 8, 0, 0), this.skinMat);
    head.position.y = 4 * PX;
    const hat = new THREE.Mesh(createSkinBox(8, 8, 8, 32, 0, 0.032), this.overlayMat);
    hat.position.y = 4 * PX;
    this.headPivot.position.set(0, 24 * PX, 0);
    this.headPivot.add(head, hat);

    // Gaze sightline ray (shows exact look direction)
    const rayGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 4 * PX, 4.2 * PX),
      new THREE.Vector3(0, 4 * PX, 1.85),
    ]);
    this.gazeLine = new THREE.Line(
      rayGeo,
      new THREE.LineBasicMaterial({ color: 0x4ec8ff, transparent: true, opacity: 0.45 }),
    );
    this.headPivot.add(this.gazeLine);
    this.bodyPivot.add(this.headPivot);

    // Arms (built dynamically via rebuildArms so server slim updates & PNG auto-detection both apply)
    this.rightArmPivot.add(this.mainhandAnchor);
    this.leftArmPivot.add(this.offhandAnchor);
    this.rebuildArms(this.serverSlim, true);

    this.bodyPivot.add(this.rightArmPivot, this.leftArmPivot);

    // Armor overlay meshes (baked face shading, same as skin)
    const makeArmorMat = () => new THREE.MeshBasicMaterial({ color: 0xffffff, vertexColors: true, transparent: true, opacity: 0.88 });
    const armorBox = (w: number, h: number, d: number) => applyBakedBoxShading(new THREE.BoxGeometry(w, h, d));
    this.armorHeadMesh = new THREE.Mesh(armorBox(0.56, 0.56, 0.56), makeArmorMat());
    this.armorHeadMesh.position.y = 4 * PX;
    this.armorHeadMesh.visible = false;
    this.headPivot.add(this.armorHeadMesh);

    this.armorChestMesh = new THREE.Mesh(armorBox(0.57, 0.78, 0.33), makeArmorMat());
    this.armorChestMesh.position.y = 18 * PX;
    this.armorChestMesh.visible = false;
    this.bodyPivot.add(this.armorChestMesh);

    this.armorLegsMesh = new THREE.Mesh(armorBox(0.55, 0.45, 0.3), makeArmorMat());
    this.armorLegsMesh.position.y = 10.5 * PX;
    this.armorLegsMesh.visible = false;
    this.bodyPivot.add(this.armorLegsMesh);

    this.armorFeetR = new THREE.Mesh(armorBox(0.29, 0.24, 0.29), makeArmorMat());
    this.armorFeetR.position.y = -10.5 * PX;
    this.armorFeetR.visible = false;
    this.rightLegPivot.add(this.armorFeetR);

    this.armorFeetL = new THREE.Mesh(armorBox(0.29, 0.24, 0.29), makeArmorMat());
    this.armorFeetL.position.y = -10.5 * PX;
    this.armorFeetL.visible = false;
    this.leftLegPivot.add(this.armorFeetL);

    // Elytra wings decoration
    const wingMat = new THREE.MeshBasicMaterial({ color: 0x9aa4b8, vertexColors: true, side: THREE.DoubleSide });
    const wingGeo = applyBakedBoxShading(new THREE.BoxGeometry(0.42, 0.88, 0.04));
    const wingL = new THREE.Mesh(wingGeo, wingMat);
    wingL.position.set(0.22, -0.35, 0);
    wingL.rotation.z = 0.22;
    const wingR = new THREE.Mesh(wingGeo, wingMat);
    wingR.position.set(-0.22, -0.35, 0);
    wingR.rotation.z = -0.22;
    this.elytraGroup.position.set(0, 22.5 * PX, -2.6 * PX);
    this.elytraGroup.add(wingL, wingR);
    this.elytraGroup.visible = false;
    this.bodyPivot.add(this.elytraGroup);

    // Floating Name Tag
    this.nameTag = createNameTag(data.name);
    this.group.add(this.nameTag);

    this.update(data, itemMap);
  }

  private rebuildArms(slim: boolean, force = false): void {
    if (!force && slim === this.isSlimModel && this.rArmMesh) return;
    this.isSlimModel = slim;

    for (const [pivot, mesh] of [
      [this.rightArmPivot, this.rArmMesh],
      [this.rightArmPivot, this.rSleeveMesh],
      [this.leftArmPivot, this.lArmMesh],
      [this.leftArmPivot, this.lSleeveMesh],
    ] as const) {
      if (mesh) {
        pivot.remove(mesh);
        mesh.geometry.dispose();
      }
    }

    // Vanilla PlayerModel: both body types pivot at x = ±5px; the cube is offset inward
    // so classic 4px arms span ±4..±8px while slim (Alex) 3px arms span ±4..±7px.
    // Slim arms also attach 0.5px lower (PartPose y=2.5 vs 2.0 in y-down model space).
    const armW = slim ? 3 : 4;
    const armPivotY = (slim ? 21.5 : 22) * PX;
    const armInset = (armW / 2 - 1) * PX;

    const rArm = new THREE.Mesh(createSkinBox(armW, 12, 4, 40, 16), this.skinMat);
    rArm.position.set(-armInset, -4 * PX, 0);
    const rSleeve = new THREE.Mesh(createSkinBox(armW, 12, 4, 40, 32, 0.015), this.overlayMat);
    rSleeve.position.copy(rArm.position);
    this.rightArmPivot.position.set(-5 * PX, armPivotY, 0);
    this.rightArmPivot.add(rArm, rSleeve);
    this.rArmMesh = rArm;
    this.rSleeveMesh = rSleeve;

    const lArm = new THREE.Mesh(createSkinBox(armW, 12, 4, 32, 48), this.skinMat);
    lArm.position.set(armInset, -4 * PX, 0);
    const lSleeve = new THREE.Mesh(createSkinBox(armW, 12, 4, 48, 48, 0.015), this.overlayMat);
    lSleeve.position.copy(lArm.position);
    this.leftArmPivot.position.set(5 * PX, armPivotY, 0);
    this.leftArmPivot.add(lArm, lSleeve);
    this.lArmMesh = lArm;
    this.lSleeveMesh = lSleeve;
  }

  update(data: OnlinePlayerAvatar, itemMap: Map<string, ItemDef>): void {
    this.goalPos.set(data.x, data.y, data.z);
    if (Boolean(data.slim) !== this.serverSlim) {
      this.serverSlim = Boolean(data.slim);
      this.rebuildArms(this.serverSlim || this.detectedSkinSlim);
    }
    // MC yaw=0 faces +Z; Three.js +Z matches yaw=0 directly with negative sign
    const bodyDeg = data.bodyYaw ?? data.yaw ?? 0;
    const headDeg = data.headYaw ?? data.yaw ?? 0;
    this.goalBodyYaw = (-bodyDeg * Math.PI) / 180;
    this.goalHeadYaw = (-headDeg * Math.PI) / 180;
    this.goalPitch = (data.pitch * Math.PI) / 180;
    this.sneaking = Boolean(data.sneaking);
    this.elytraFlying = Boolean(data.elytraFlying);
    this.swinging = Boolean(data.swinging);

    if (!this.initialized) {
      this.group.position.copy(this.goalPos);
      this.curBodyYaw = this.goalBodyYaw;
      this.curHeadYaw = this.goalHeadYaw;
      this.curPitch = this.goalPitch;
      this.initialized = true;
    }

    // Prefer the bridge-provided embedded PNG (data URL): static deployments have no /api/skin
    // proxy and the skin CDN does not send CORS headers, so a cross-origin WebGL texture fails.
    const embedded = data.skinData && data.skinData.startsWith('data:image/') ? data.skinData : null;
    const texKey = embedded ? `${data.skinUrl || data.uuid || data.name}#embedded` : (data.skinUrl || '');
    if (texKey && texKey !== this.loadedSkinKey) {
      this.loadedSkinKey = texKey;
      const applySkin = (bundle: LoadedSkinBundle) => {
        this.skinMat.map = bundle.baseTex;
        this.skinMat.color.setHex(0xffffff);
        this.skinMat.needsUpdate = true;
        this.overlayMat.map = bundle.overlayTex;
        this.overlayMat.visible = true;
        this.overlayMat.needsUpdate = true;
        this.detectedSkinSlim = bundle.detectedSlim;
        this.rebuildArms(this.serverSlim || this.detectedSkinSlim);
      };
      if (embedded) {
        loadSkinTexture(texKey, embedded, null, applySkin);
      } else if (data.skinUrl) {
        loadSkinTexture(texKey, appPath(`api/skin?url=${encodeURIComponent(data.skinUrl)}`), data.skinUrl, applySkin);
      }
    }

    // Mainhand held item
    const nextHeld = data.heldItem || '';
    if (nextHeld !== this.currentHeld) {
      this.currentHeld = nextHeld;
      while (this.mainhandAnchor.children.length > 0) this.mainhandAnchor.remove(this.mainhandAnchor.children[0]);
      if (nextHeld) this.mainhandAnchor.add(createHeldMesh(nextHeld, itemMap));
    }

    // Offhand item
    const nextOff = data.offhandItem || '';
    if (nextOff !== this.currentOffhand) {
      this.currentOffhand = nextOff;
      while (this.offhandAnchor.children.length > 0) this.offhandAnchor.remove(this.offhandAnchor.children[0]);
      if (nextOff) {
        const m = createHeldMesh(nextOff, itemMap);
        m.scale.setScalar(0.85);
        this.offhandAnchor.add(m);
      }
    }

    // Armor + Elytra decorations
    const a = data.armor;
    const armorKey = `${a?.head || ''}|${a?.chest || ''}|${a?.legs || ''}|${a?.feet || ''}`;
    if (armorKey !== this.currentArmorKey) {
      this.currentArmorKey = armorKey;
      const hc = armorColor(a?.head);
      this.armorHeadMesh.visible = hc !== null;
      if (hc !== null) (this.armorHeadMesh.material as THREE.MeshBasicMaterial).color.setHex(hc);

      const hasElytra = Boolean(a?.chest && a.chest.toLowerCase().includes('elytra'));
      this.elytraGroup.visible = hasElytra;
      const cc = hasElytra ? null : armorColor(a?.chest);
      this.armorChestMesh.visible = cc !== null;
      if (cc !== null) (this.armorChestMesh.material as THREE.MeshBasicMaterial).color.setHex(cc);

      const lc = armorColor(a?.legs);
      this.armorLegsMesh.visible = lc !== null;
      if (lc !== null) (this.armorLegsMesh.material as THREE.MeshBasicMaterial).color.setHex(lc);

      const fc = armorColor(a?.feet);
      this.armorFeetL.visible = fc !== null;
      this.armorFeetR.visible = fc !== null;
      if (fc !== null) {
        (this.armorFeetL.material as THREE.MeshBasicMaterial).color.setHex(fc);
        (this.armorFeetR.material as THREE.MeshBasicMaterial).color.setHex(fc);
      }
    }
  }

  tick(dt: number): void {
    const smooth = Math.min(1, dt * 12);
    const prevX = this.group.position.x;
    const prevZ = this.group.position.z;
    this.group.position.lerp(this.goalPos, smooth);
    const speed = Math.hypot(this.group.position.x - prevX, this.group.position.z - prevZ) / Math.max(0.001, dt);

    this.curBodyYaw = lerpAngleRad(this.curBodyYaw, this.goalBodyYaw, smooth);
    this.curHeadYaw = lerpAngleRad(this.curHeadYaw, this.goalHeadYaw, smooth);
    this.curPitch += (this.goalPitch - this.curPitch) * smooth;

    this.group.rotation.y = this.curBodyYaw;
    this.headPivot.rotation.y = this.curHeadYaw - this.curBodyYaw;
    this.headPivot.rotation.x = this.curPitch;

    if (this.elytraFlying) {
      this.bodyPivot.rotation.x = Math.PI * 0.42;
      this.bodyPivot.position.y = 0.4;
    } else if (this.sneaking) {
      this.bodyPivot.rotation.x = 0.34;
      this.bodyPivot.position.y = -0.14;
    } else {
      this.bodyPivot.rotation.x = 0;
      this.bodyPivot.position.y = 0;
    }

    const walkAmp = Math.min(0.75, speed * 0.14);
    if (walkAmp > 0.04) {
      this.walkPhase += dt * (6 + Math.min(6, speed));
      this.rightLegPivot.rotation.x = Math.sin(this.walkPhase) * walkAmp;
      this.leftLegPivot.rotation.x = -Math.sin(this.walkPhase) * walkAmp;
      this.leftArmPivot.rotation.x = Math.sin(this.walkPhase) * walkAmp * 0.7;
    } else {
      this.rightLegPivot.rotation.x *= 0.82;
      this.leftLegPivot.rotation.x *= 0.82;
      this.leftArmPivot.rotation.x *= 0.82;
    }

    if (this.swinging) {
      this.swingPhase += dt * 18;
      this.rightArmPivot.rotation.x = -1.1 + Math.sin(this.swingPhase) * 0.85;
    } else if (walkAmp > 0.04) {
      this.rightArmPivot.rotation.x = -Math.sin(this.walkPhase) * walkAmp * 0.7;
    } else {
      this.rightArmPivot.rotation.x *= 0.82;
    }

    this.gazeLine.visible = !this.elytraFlying;
  }

  dispose(): void {
    for (const mesh of [this.rArmMesh, this.rSleeveMesh, this.lArmMesh, this.lSleeveMesh]) {
      mesh?.geometry.dispose();
    }
    this.nameTag.material.map?.dispose();
    this.nameTag.material.dispose();
    this.skinMat.dispose();
    this.overlayMat.dispose();
  }
}
