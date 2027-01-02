import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import type { BlockFace, BlockStateInfo, FunctionalDrawerState, PlayerControlState, Vec3, WorldMobEntity } from '@wmp/protocol';
import { matchesMouseBinding, useGameStore, type CreateScrollItem } from '../store/gameStore';
import {
  CreateScrollOverlayHost,
  computeCreateValueBoardLayout,
  createScrollOverlayStore,
  localCoordToValue,
  valueToLocalCoord,
  type CreateValueBoardLayout,
} from '../components/CreateValueBoard';
import { MobileTouchControls } from '../components/MobileTouchControls';
import { isMobileBrowser, type MobileTouchControlBridge, type MobileTouchMode } from '../lib/mobile-input';
import { canEditWorldAt, worldEditDeniedMessage } from '../lib/guest-build';
import { clientAssets } from '../lib/assets';
import { heldItemIdOf } from '../lib/createFilter';
import { isEmptyBucketItem, raycastBlockWorld, type LocalBox } from '../lib/blockRaycast';
import {
  DEFAULT_MINING_ESTIMATE_MS,
  getBlockIdAt,
  getCachedMiningInfo,
  isAirBlockId,
  isInstantBreakBlock,
  miningCacheKey,
  miningDurationMsForTicks,
  recordMiningInfo,
} from '../lib/miningPrediction';
import { getLocalizedNameFromMap } from '../lib/i18n';
import { readHtml5Drag, registerDropZone, type DragItemPayload } from '../lib/itemDrag';
import { isLikelyInteractiveBlockId, predictPlacedBlockState } from '../lib/worldPrediction';
import { soundManager } from '../lib/sounds';
import {
  clampPitch,
  createVoxelCollider,
  normalizeYaw,
  stepPlayerPhysics,
  PLAYER_EYE_HEIGHT,
  PLAYER_SNEAK_EYE_HEIGHT,
  type ControlInputState,
  type PredictedPlayer,
  type VoxelCollider,
} from '../lib/playerPhysics';
import {
  detectMachineOneShotEvents,
  scanActiveMachineSounds,
  selectNearestAmbientLoops,
  type ActiveMachineSoundSource,
} from '../lib/machineAudio';
import { gatewayClient } from '../lib/ws-client';
import { saveLocalCameraView, type CameraViewState, type LiveCameraState } from '../lib/cameraView';
import {
  disposeWorldBlockMeshes,
  syncWorldBlockMeshes,
  type WorldChunkMeshEntry,
  type WorldMeshMeta,
} from './WorldChunkMeshSync';
import { getBlockMaterial, getItemDropMaterial, isBlockDropItem } from './ProceduralTextures';
import { getBlockDropMesh, pruneBlockDropCache } from './BlockDropMeshes';
import { BlockGhostPreview } from './BlockGhostPreview';
import {
  WorldTextLabel,
  formatCreateRpm,
  getFilterMarkerSprite,
  resolveFilterMarkerSpec,
} from './CreateOverlays3D';
import { PlayerAvatarInstance } from './PlayerAvatar3D';
import { MobEntityInstance } from './MobEntity3D';
import { GeckoBlockInstance } from './GeckoModel3D';
import { Ae2InscriberInstance } from './Ae2Inscriber3D';
import { Ae2CableBusInstance, type CableBusExtraData } from './Ae2CableBus3D';
import { DrawerFaceInstance } from './DrawerFace3D';
import {
  MekanismWindGeneratorInstance,
  MekanismTurbineRotorInstance,
  type MekWindExtraData,
  type MekTurbineExtraData,
} from './MekanismMachine3D';
import {
  CreateKineticInstance,
  KineticAnimationClock,
  buildElementKineticGeometry,
  buildObjKineticGeometry,
  buildStaticObjGeometry,
  isCreateKineticBlock,
  isCreateKineticOverlayBlock,
} from './CreateKinetic3D';

function createItemCardGeometry(size = 0.48, depth = 0.032): THREE.BufferGeometry {
  const zLayers = [-depth / 2, 0, depth / 2];
  const half = size / 2;
  const positions = new Float32Array(zLayers.length * 4 * 3);
  const normals = new Float32Array(zLayers.length * 4 * 3);
  const uvs = new Float32Array(zLayers.length * 4 * 2);
  const indices: number[] = [];

  for (let i = 0; i < zLayers.length; i++) {
    const z = zLayers[i];
    const vBase = i * 4;
    const pOff = vBase * 3;
    const uvOff = vBase * 2;
    positions.set(
      [
        -half, -half, z,
        half, -half, z,
        half, half, z,
        -half, half, z,
      ],
      pOff,
    );
    normals.set([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], pOff);
    uvs.set([0, 0, 1, 0, 1, 1, 0, 1], uvOff);
    indices.push(vBase, vBase + 1, vBase + 2, vBase, vBase + 2, vBase + 3);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

const dropCubeGeo = new THREE.BoxGeometry(0.36, 0.36, 0.36);
const dropItemCardGeo = createItemCardGeometry(0.48, 0.032);
const dropRingGeo = new THREE.RingGeometry(0.24, 0.35, 16);
// Held-item display hosts (any block entity with `heldItem` gets a floating item).
// height = item Y above the block base when no facing offset applies.
// facingOffset = item offset from block center along FACING (0 = ignore facing).
// arcane_pedestal: facing * 0.6, spun 3°/tick; arcane_platform: facing * 0.1;
// display_stand: y+1.0 with a small bob. Unknown hosts use the default spec.
interface DisplayItemSpec {
  height: number;
  bob: number;
  spin: number;
  facingOffset: number;
}
const DEFAULT_DISPLAY_ITEM: DisplayItemSpec = { height: 1.0, bob: 0.05, spin: 1.5, facingOffset: 0 };
const DISPLAY_ITEM_BLOCKS: Record<string, DisplayItemSpec> = {
  'ars_nouveau:arcane_pedestal': { height: 1.1, bob: 0, spin: 1.05, facingOffset: 0.6 },
  'ars_nouveau:arcane_platform': { height: 0.6, bob: 0, spin: 1.05, facingOffset: 0.1 },
  'actuallyadditions:display_stand': { height: 1.0, bob: 0.05, spin: 1.5, facingOffset: 0 },
};
const dropRingMat = new THREE.MeshBasicMaterial({
  color: '#53f2a8',
  side: THREE.DoubleSide,
  transparent: true,
  opacity: 0.78,
});

const FACING_LABEL: Record<BlockFace, string> = {
  north: '北 (North -Z)',
  south: '南 (South +Z)',
  east: '东 (East +X)',
  west: '西 (West -X)',
  up: '上 (Up +Y)',
  down: '下 (Down -Y)',
};

const FACING_VEC: Record<BlockFace, THREE.Vector3> = {
  north: new THREE.Vector3(0, 0, -1),
  south: new THREE.Vector3(0, 0, 1),
  east: new THREE.Vector3(1, 0, 0),
  west: new THREE.Vector3(-1, 0, 0),
  up: new THREE.Vector3(0, 1, 0),
  down: new THREE.Vector3(0, -1, 0),
};

const FACING_ARROW_COLOR = 0xffd059;
const FACING_ARROW_ACTIVE_COLOR = 0x7dffb0;

function vecToHorizontalFacing(v: THREE.Vector3): BlockFace {
  if (Math.abs(v.x) >= Math.abs(v.z)) return v.x >= 0 ? 'east' : 'west';
  return v.z >= 0 ? 'south' : 'north';
}

// Blocks whose FACING is the attachment face (like torches): ground placement must use the
// clicked face (up) rather than the player's horizontal facing, matching vanilla placement.
const ATTACH_FACING_BLOCKS = new Set(['ars_nouveau:arcane_pedestal', 'ars_nouveau:arcane_platform']);

function placementFacing(selectedItem: string | null | undefined, clickedFace: BlockFace, camBackward: THREE.Vector3): BlockFace {
  if (selectedItem && ATTACH_FACING_BLOCKS.has(selectedItem)) return clickedFace;
  return vecToHorizontalFacing(camBackward);
}

const CRACK_STAGE_COUNT = 10;

function makeCrackTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Real Minecraft `destroy_stage_0..9` textures sliced out of the block atlas. The packed atlas
 * stores fully transparent texels with alpha=1 (white RGB), so alpha is snapped to 0/255 after
 * reading the 16×16 tile back. Returns null while the atlas image/index has not loaded yet.
 */
function buildAtlasCrackTextures(): THREE.CanvasTexture[] | null {
  const img = clientAssets.atlasImageEl;
  const atlas = clientAssets.blockAtlas;
  if (!img || !atlas || !img.naturalWidth || !img.naturalHeight) return null;
  const W = img.naturalWidth;
  const H = img.naturalHeight;
  const list: THREE.CanvasTexture[] = [];
  for (let stage = 0; stage < CRACK_STAGE_COUNT; stage++) {
    const canvas = document.createElement('canvas');
    canvas.width = 16;
    canvas.height = 16;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, 16, 16);
    const rect = atlas.textures?.[`minecraft:block/destroy_stage_${stage}`];
    if (rect) {
      try {
        const sx = Math.round(rect.u * W);
        const sy = Math.round(rect.v * H);
        const sw = Math.max(1, Math.round(rect.w * W));
        const sh = Math.max(1, Math.round(rect.h * H));
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, 16, 16);
        // Read back to snap the atlas' alpha=1 "transparent" texels to fully transparent.
        const imageData = ctx.getImageData(0, 0, 16, 16);
        const data = imageData.data;
        for (let i = 0; i < data.length; i += 4) {
          const a = data[i + 3];
          if (a <= 8) {
            data[i] = 0;
            data[i + 1] = 0;
            data[i + 2] = 0;
            data[i + 3] = 0;
          } else {
            data[i + 3] = 255;
          }
        }
        ctx.putImageData(imageData, 0, 0);
      } catch {
        // Cross-origin / tainted canvas: keep the drawn tile (alpha≈1 texels are nearly invisible).
      }
    }
    list.push(makeCrackTexture(canvas));
  }
  return list;
}

function createCrackTextures(): THREE.CanvasTexture[] {
  const atlasTextures = buildAtlasCrackTextures();
  if (atlasTextures) return atlasTextures;
  // Fully transparent placeholders until the atlas is ready; refreshed when assetVersion bumps.
  const list: THREE.CanvasTexture[] = [];
  for (let stage = 0; stage < CRACK_STAGE_COUNT; stage++) {
    const canvas = document.createElement('canvas');
    canvas.width = 16;
    canvas.height = 16;
    list.push(makeCrackTexture(canvas));
  }
  return list;
}

function hashColor(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const hue = (h >>> 0) % 360;
  return new THREE.Color().setHSL(hue / 360, 0.42, 0.54).getHex();
}

function getBlockParticleColor(x: number, y: number, z: number): number {
  const world = useGameStore.getState().world;
  if (!world) return 0xaaaaaa;
  const [sx, sy, sz] = world.size;
  const lx = x - world.origin.x;
  const ly = y - world.origin.y;
  const lz = z - world.origin.z;
  if (lx < 0 || lx >= sx || ly < 0 || ly >= sy || lz < 0 || lz >= sz) return 0xaaaaaa;
  const st = world.palette[world.blocks[lx + sx * (lz + sz * ly)]];
  const id = st?.id ?? 'minecraft:stone';
  if (id.includes('grass')) return 0x5ea142;
  if (id.includes('dirt')) return 0x866043;
  if (id.includes('stone') || id.includes('cobble')) return 0x828282;
  if (id.includes('oak') || id.includes('planks') || id.includes('log')) return 0xa07c49;
  if (id.includes('leaves')) return 0x3e7f2b;
  if (id.includes('sand')) return 0xdad09a;
  if (id.includes('glass')) return 0xb8eaf6;
  return hashColor(id);
}

interface ActiveParticle {
  mesh: THREE.Mesh;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  maxAge: number;
  groundY: number;
}

interface TouchWorldPoint {
  x: number;
  y: number;
}

interface TouchGestureState {
  kind: 'single' | 'pinch' | 'suppress';
  pointerId: number;
  mode: MobileTouchMode | null;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  moved: boolean;
  moving: boolean;
  longPressTimer: number | null;
  longPressTriggered: boolean;
  actionKey: string | null;
  facingActive: boolean;
  pinchIds: [number, number] | null;
  pinchStartDist: number;
  pinchStartRadius: number;
  /** Last midpoint between the two fingers, used for simultaneous two-finger panning. */
  pinchLastMidX: number;
  pinchLastMidY: number;
  /** Last angle of the two-finger line, used for simultaneous twist rotation around the view center. */
  pinchLastAngle: number;
}

const particleBoxGeo = new THREE.BoxGeometry(0.11, 0.11, 0.11);
const ultimineEdgeGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(1.022, 1.022, 1.022));
const ultimineEdgeMat = new THREE.LineBasicMaterial({ color: '#ffd059', transparent: true, opacity: 0.9 });

export function WorldCanvas() {
  const containerRef = useRef<HTMLDivElement>(null);
  const touchUiEnabledRef = useRef(isMobileBrowser());
  const touchBridgeRef = useRef<MobileTouchControlBridge | null>(null);
  const world = useGameStore((s) => s.world);
  const worldVersion = useGameStore((s) => s.worldVersion);
  const droppedItems = useGameStore((s) => s.droppedItems);
  const mobs = useGameStore((s) => s.mobs);
  const showMobs = useGameStore((s) => s.showMobs);
  const onlinePlayers = useGameStore((s) => s.onlinePlayers);
  const playerControlMode = useGameStore((s) => s.playerControlMode);
  const itemMap = useGameStore((s) => s.itemMap);
  const assetVersion = useGameStore((s) => s.assetVersion);
  const showGhostPreview = useGameStore((s) => s.showGhostPreview);
  const ultimineEnabled = useGameStore((s) => s.ultimineEnabled);
  const ultimineHeld = useGameStore((s) => s.ultimineHeld);
  const player = useGameStore((s) => s.player);
  const cameraTargetRequest = useGameStore((s) => s.cameraTargetRequest);
  const cameraViewRequest = useGameStore((s) => s.cameraViewRequest);
  const cameraFov = useGameStore((s) => s.cameraFov);
  const jade = useGameStore((s) => s.jade);

  const [facingHud, setFacingHud] = useState<BlockFace | null>(null);
  const [facingHudTouch, setFacingHudTouch] = useState(false);
  const [worldAssetsPending, setWorldAssetsPending] = useState(false);
  const [assetGateTimedOut, setAssetGateTimedOut] = useState(false);
  const [miningHud, setMiningHud] = useState<{ progress: number; secLeft: number; canHarvest: boolean } | null>(null);
  const [hoveredMobHud, setHoveredMobHud] = useState<{ mob: WorldMobEntity; x: number; y: number } | null>(null);
  const machineSoundSourcesRef = useRef<ActiveMachineSoundSource[]>([]);
  const machineOneShotStateRef = useRef<
    Map<string, { pressRunning: boolean; pressTicks: number; inscriberSmash: boolean }>
  >(new Map());
  const [dropPrompt, setDropPrompt] = useState<{
    itemId: string;
    max: number;
    qty: number;
    x: number;
    y: number;
    worldPos?: { x: number; y: number; z: number };
  } | null>(null);

  const ghostEnabledRef = useRef(showGhostPreview);
  ghostEnabledRef.current = showGhostPreview;
  const ultimineEnabledRef = useRef(ultimineEnabled || ultimineHeld);
  ultimineEnabledRef.current = ultimineEnabled || ultimineHeld;
  const showMobsRef = useRef(showMobs);
  showMobsRef.current = showMobs;

  const sceneRef = useRef<{
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    renderer: THREE.WebGLRenderer;
    worldGroup: THREE.Group;
    geckoGroup: THREE.Group;
    geckoInstances: Map<string, { blockId: string; instance: GeckoBlockInstance | null; disposed: boolean }>;
    kineticGroup: THREE.Group;
    kineticInstances: Map<string, { blockId: string; axisSig: string; instance: CreateKineticInstance | null; disposed: boolean }>;
    kineticMaterial: THREE.MeshBasicMaterial | null;
    kineticClock: KineticAnimationClock;
    inscriberGroup: THREE.Group;
    inscriberInstances: Map<string, Ae2InscriberInstance>;
    cableBusGroup: THREE.Group;
    cableBusInstances: Map<string, Ae2CableBusInstance>;
    mekMachineGroup: THREE.Group;
    mekMachineInstances: Map<string, MekanismWindGeneratorInstance | MekanismTurbineRotorInstance>;
    drawerFaceGroup: THREE.Group;
    drawerFaceInstances: Map<string, DrawerFaceInstance>;
    dropsGroup: THREE.Group;
    displayItemGroup: THREE.Group;
    filterMarkerGroup: THREE.Group;
    kineticLabel: WorldTextLabel;
    mobsGroup: THREE.Group;
    mobInstances: Map<number, MobEntityInstance>;
    mobPickMeshes: THREE.Mesh[];
    playersGroup: THREE.Group;
    playerAvatars: Map<string, PlayerAvatarInstance>;
    pickTargets: THREE.Object3D[];
    dropPickMeshes: THREE.Object3D[];
    hoverBox: THREE.LineSegments;
    ghostBox: THREE.Group;
    facingArrow: THREE.ArrowHelper;
    spectatorMarker: THREE.Group;
    target: THREE.Vector3;
    spherical: { radius: number; theta: number; phi: number };
    updateCamera: (immediate?: boolean) => void;
    raycastVoxel: (clientX: number, clientY: number) => { x: number; y: number; z: number; nx: number; ny: number; nz: number; face: BlockFace; point: THREE.Vector3; fluid?: boolean } | null;
    refreshCrackTextures: () => void;
    atlasTexture: THREE.Texture | null;
    atlasImageEl: HTMLImageElement | null;
    worldSolidMaterial: THREE.MeshBasicMaterial | null;
    worldOpaqueMaterial: THREE.MeshBasicMaterial | null;
    worldTransparentMaterial: THREE.MeshBasicMaterial | null;
    worldUnknownMaterial: THREE.MeshBasicMaterial | null;
    worldChunks: Map<string, WorldChunkMeshEntry>;
    worldMeshMeta: WorldMeshMeta | null;
  } | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const touchUiEnabled = touchUiEnabledRef.current;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#131c2e');
    scene.fog = new THREE.FogExp2('#131c2e', 0.0045);

    const camera = new THREE.PerspectiveCamera(useGameStore.getState().cameraFov, el.clientWidth / Math.max(1, el.clientHeight), 0.2, 450);
    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(el.clientWidth, el.clientHeight);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    el.appendChild(renderer.domElement);

    const hemi = new THREE.HemisphereLight('#d6ecff', '#25314a', 1.2);
    scene.add(hemi);
    const sun = new THREE.DirectionalLight('#fff6e0', 1.1);
    sun.position.set(24, 48, 20);
    scene.add(sun);

    const worldGroup = new THREE.Group();
    const geckoGroup = new THREE.Group();
    const kineticGroup = new THREE.Group();
    const inscriberGroup = new THREE.Group();
    const cableBusGroup = new THREE.Group();
    const mekMachineGroup = new THREE.Group();
    const drawerFaceGroup = new THREE.Group();
    const dropsGroup = new THREE.Group();
    const displayItemGroup = new THREE.Group();
    const filterMarkerGroup = new THREE.Group();
    const kineticLabel = new WorldTextLabel();
    const mobsGroup = new THREE.Group();
    mobsGroup.visible = useGameStore.getState().showMobs;
    const playersGroup = new THREE.Group();
    scene.add(worldGroup);
    scene.add(geckoGroup);
    scene.add(kineticGroup);
    scene.add(inscriberGroup);
    scene.add(cableBusGroup);
    scene.add(mekMachineGroup);
    scene.add(drawerFaceGroup);
    scene.add(dropsGroup);
    scene.add(displayItemGroup);
    scene.add(filterMarkerGroup);
    scene.add(kineticLabel.sprite);
    scene.add(mobsGroup);
    scene.add(playersGroup);

    const buildHoverOutlineGeo = (boxes: readonly LocalBox[] | undefined): THREE.BufferGeometry => {
      const list: readonly LocalBox[] = boxes && boxes.length > 0 ? boxes : [[0, 0, 0, 1, 1, 1]];
      const pad = 0.004;
      const verts = new Float32Array(list.length * 24 * 3);
      let o = 0;
      const seg = (ax: number, ay: number, az: number, bx: number, by: number, bz: number) => {
        verts[o++] = ax; verts[o++] = ay; verts[o++] = az;
        verts[o++] = bx; verts[o++] = by; verts[o++] = bz;
      };
      for (const b of list) {
        const x0 = b[0] - 0.5 - pad;
        const y0 = b[1] - 0.5 - pad;
        const z0 = b[2] - 0.5 - pad;
        const x1 = b[3] - 0.5 + pad;
        const y1 = b[4] - 0.5 + pad;
        const z1 = b[5] - 0.5 + pad;
        // bottom loop
        seg(x0, y0, z0, x1, y0, z0);
        seg(x1, y0, z0, x1, y0, z1);
        seg(x1, y0, z1, x0, y0, z1);
        seg(x0, y0, z1, x0, y0, z0);
        // top loop
        seg(x0, y1, z0, x1, y1, z0);
        seg(x1, y1, z0, x1, y1, z1);
        seg(x1, y1, z1, x0, y1, z1);
        seg(x0, y1, z1, x0, y1, z0);
        // vertical pillars
        seg(x0, y0, z0, x0, y1, z0);
        seg(x1, y0, z0, x1, y1, z0);
        seg(x1, y0, z1, x1, y1, z1);
        seg(x0, y0, z1, x0, y1, z1);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(verts, 3));
      return g;
    };

    let lastHoverBoxSig = 'full';
    const hoverGeo = buildHoverOutlineGeo(undefined);
    const hoverBox = new THREE.LineSegments(
      hoverGeo,
      new THREE.LineBasicMaterial({ color: '#64d9ff', transparent: true, opacity: 0.96 }),
    );
    hoverBox.renderOrder = 2;
    hoverBox.visible = false;
    scene.add(hoverBox);

    const updateHoverBoxForHit = (
      hit: { x: number; y: number; z: number; boxes?: LocalBox[]; partSide?: BlockFace },
      color: string,
    ) => {
      const boxes = hit.boxes && hit.boxes.length > 0 ? hit.boxes : undefined;
      const sig = boxes
        ? boxes.map((b) => `${Math.round(b[0] * 1000)},${Math.round(b[1] * 1000)},${Math.round(b[2] * 1000)},${Math.round(b[3] * 1000)},${Math.round(b[4] * 1000)},${Math.round(b[5] * 1000)}`).join(';')
        : 'full';
      if (sig !== lastHoverBoxSig) {
        lastHoverBoxSig = sig;
        const oldGeo = hoverBox.geometry;
        hoverBox.geometry = buildHoverOutlineGeo(boxes);
        oldGeo.dispose();
      }
      hoverBox.position.set(hit.x + 0.5, hit.y + 0.5, hit.z + 0.5);
      (hoverBox.material as THREE.LineBasicMaterial).color.set(color);
      hoverBox.visible = true;
    };

    // Touch target highlight: a translucent face fill plus crisp edges, tinted by the active
    // mobile action so the finger-targeted block stays obvious without a mouse cursor.
    const touchHighlightFill = new THREE.Mesh(
      new THREE.BoxGeometry(1.008, 1.008, 1.008),
      new THREE.MeshBasicMaterial({
        color: '#64d9ff',
        transparent: true,
        opacity: 0.24,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }),
    );
    const touchHighlightEdges = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1.022, 1.022, 1.022)),
      new THREE.LineBasicMaterial({ color: '#64d9ff', transparent: true, opacity: 1 }),
    );
    touchHighlightFill.visible = false;
    touchHighlightEdges.visible = false;
    touchHighlightFill.renderOrder = 6;
    touchHighlightEdges.renderOrder = 7;
    scene.add(touchHighlightFill);
    scene.add(touchHighlightEdges);

    const ghostPreview = new BlockGhostPreview();
    const ghostBox = ghostPreview.group;
    ghostBox.visible = false;
    scene.add(ghostBox);

    const facingArrow = new THREE.ArrowHelper(
      new THREE.Vector3(0, 0, -1),
      new THREE.Vector3(0, 0, 0),
      1.15,
      0xffd059,
      0.34,
      0.24,
    );
    facingArrow.visible = false;
    scene.add(facingArrow);

    const makeVerticalFacingArrow = (dir: THREE.Vector3) => {
      const arrow = new THREE.ArrowHelper(dir, new THREE.Vector3(0, 0, 0), 0.58, FACING_ARROW_COLOR, 0.28, 0.22);
      arrow.visible = false;
      arrow.renderOrder = 20;
      for (const part of [arrow.line, arrow.cone]) {
        part.renderOrder = 20;
        const mat = part.material as THREE.Material;
        mat.depthTest = false;
        mat.transparent = true;
      }
      scene.add(arrow);
      return arrow;
    };
    const upArrow = makeVerticalFacingArrow(new THREE.Vector3(0, 1, 0));
    const downArrow = makeVerticalFacingArrow(new THREE.Vector3(0, -1, 0));

    // Invisible hit spheres sized around the arrows for reliable hover picking
    const facingArrowHitGeo = new THREE.SphereGeometry(0.38, 12, 10);
    const facingArrowHitMat = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      depthWrite: false,
      colorWrite: false,
    });
    const makeFacingArrowHit = (facing: BlockFace) => {
      const mesh = new THREE.Mesh(facingArrowHitGeo, facingArrowHitMat);
      mesh.visible = false;
      mesh.userData.facing = facing;
      scene.add(mesh);
      return mesh;
    };
    const upArrowHit = makeFacingArrowHit('up');
    const downArrowHit = makeFacingArrowHit('down');

    // Crack overlays: a pool of inflated cubes sharing one material, so the stage texture advances
    // on every mined block (single target or all Ultimine targets) at the same time.
    let crackTextures = createCrackTextures();
    let crackStage = 0;
    const crackMat = new THREE.MeshBasicMaterial({
      map: crackTextures[0],
      transparent: true,
      depthWrite: false,
      alphaTest: 0.05,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      side: THREE.FrontSide,
    });
    const crackGeo = new THREE.BoxGeometry(1.004, 1.004, 1.004);
    const crackMeshes: THREE.Mesh[] = [];
    const ensureCrackMeshes = (count: number) => {
      while (crackMeshes.length < count) {
        const mesh = new THREE.Mesh(crackGeo, crackMat);
        mesh.renderOrder = 5;
        mesh.visible = false;
        scene.add(mesh);
        crackMeshes.push(mesh);
      }
    };
    ensureCrackMeshes(1);
    const hideCrackOverlays = () => {
      for (const mesh of crackMeshes) mesh.visible = false;
    };
    const showCrackOverlays = (targets: Vec3[]) => {
      ensureCrackMeshes(Math.max(1, targets.length));
      for (let i = 0; i < crackMeshes.length; i++) {
        const mesh = crackMeshes[i];
        const p = targets[i];
        if (!p) {
          mesh.visible = false;
          continue;
        }
        mesh.position.set(p.x + 0.5, p.y + 0.5, p.z + 0.5);
        mesh.visible = true;
      }
    };
    const setCrackStage = (stage: number) => {
      const clamped = Math.max(0, Math.min(CRACK_STAGE_COUNT - 1, stage));
      crackStage = clamped;
      const nextTex = crackTextures[clamped];
      if (crackMat.map !== nextTex) {
        crackMat.map = nextTex;
        crackMat.needsUpdate = true;
      }
    };
    const refreshCrackTextures = () => {
      const next = createCrackTextures();
      const prev = crackTextures;
      crackTextures = next;
      setCrackStage(crackStage);
      for (const tex of prev) tex.dispose();
    };

    const ultimineGroup = new THREE.Group();
    scene.add(ultimineGroup);

    const particlesGroup = new THREE.Group();
    scene.add(particlesGroup);
    const activeParticles: ActiveParticle[] = [];

    // Create Mechanical Belt pending-connection 3D particles & outline preview (mirrors Create's BeltConnectorHandler)
    const beltPreviewGroup = new THREE.Group();
    beltPreviewGroup.visible = false;
    scene.add(beltPreviewGroup);

    const makeBeltDustTexture = (): THREE.CanvasTexture => {
      const c = document.createElement('canvas');
      c.width = 16;
      c.height = 16;
      const g = c.getContext('2d');
      if (g) {
        g.clearRect(0, 0, 16, 16);
        g.fillStyle = 'rgba(255,255,255,0.28)';
        g.fillRect(1, 1, 14, 14);
        g.fillStyle = 'rgba(255,255,255,0.72)';
        g.fillRect(3, 3, 10, 10);
        g.fillStyle = 'rgba(255,255,255,1)';
        g.fillRect(4, 4, 8, 8);
      }
      const tex = new THREE.CanvasTexture(c);
      tex.magFilter = THREE.NearestFilter;
      tex.minFilter = THREE.NearestFilter;
      tex.needsUpdate = true;
      return tex;
    };
    const beltDustTex = makeBeltDustTexture();
    const beltBoxEdgesGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(1.03, 1.03, 1.03));
    const beltFirstBoxMat = new THREE.LineBasicMaterial({
      color: '#4ce680',
      transparent: true,
      opacity: 0.9,
      depthTest: true,
    });
    const beltFirstBox = new THREE.LineSegments(beltBoxEdgesGeo, beltFirstBoxMat);
    beltFirstBox.renderOrder = 8;
    beltPreviewGroup.add(beltFirstBox);

    const beltSecondBoxMat = new THREE.LineBasicMaterial({
      color: '#4ce680',
      transparent: true,
      opacity: 0.85,
      depthTest: true,
    });
    const beltSecondBox = new THREE.LineSegments(beltBoxEdgesGeo, beltSecondBoxMat);
    beltSecondBox.renderOrder = 8;
    beltSecondBox.visible = false;
    beltPreviewGroup.add(beltSecondBox);

    const BELT_ORIGIN_PARTICLE_COUNT = 18;
    const beltOriginPositions = new Float32Array(BELT_ORIGIN_PARTICLE_COUNT * 3);
    const beltOriginGeo = new THREE.BufferGeometry();
    beltOriginGeo.setAttribute('position', new THREE.BufferAttribute(beltOriginPositions, 3));
    const beltOriginMat = new THREE.PointsMaterial({
      color: '#4ce680',
      map: beltDustTex,
      size: 0.24,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
      alphaTest: 0.05,
    });
    const beltOriginPoints = new THREE.Points(beltOriginGeo, beltOriginMat);
    beltOriginPoints.renderOrder = 9;
    beltOriginPoints.frustumCulled = false;
    beltPreviewGroup.add(beltOriginPoints);

    const BELT_MAX_PATH_PARTICLES = 180;
    const beltPathPositions = new Float32Array(BELT_MAX_PATH_PARTICLES * 3);
    const beltPathGeo = new THREE.BufferGeometry();
    beltPathGeo.setAttribute('position', new THREE.BufferAttribute(beltPathPositions, 3));
    beltPathGeo.setDrawRange(0, 0);
    const beltPathMat = new THREE.PointsMaterial({
      color: '#4ce680',
      map: beltDustTex,
      size: 0.26,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
      alphaTest: 0.05,
    });
    const beltPathPoints = new THREE.Points(beltPathGeo, beltPathMat);
    beltPathPoints.renderOrder = 9;
    beltPathPoints.frustumCulled = false;
    beltPreviewGroup.add(beltPathPoints);

    const beltEdgeLinePos = new Float32Array(8 * 3);
    const beltEdgeLineGeo = new THREE.BufferGeometry();
    beltEdgeLineGeo.setAttribute('position', new THREE.BufferAttribute(beltEdgeLinePos, 3));
    const beltEdgeLineMat = new THREE.LineBasicMaterial({
      color: '#4ce680',
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    });
    const beltEdgeLines = new THREE.LineSegments(beltEdgeLineGeo, beltEdgeLineMat);
    beltEdgeLines.renderOrder = 8;
    beltEdgeLines.frustumCulled = false;
    beltEdgeLines.visible = false;
    beltPreviewGroup.add(beltEdgeLines);

    const isBeltReplaceableId = (id: string | undefined): boolean => {
      if (!id) return true;
      return (
        id === 'minecraft:air' ||
        id === 'minecraft:cave_air' ||
        id === 'minecraft:void_air' ||
        id === 'minecraft:water' ||
        id === 'minecraft:short_grass' ||
        id === 'minecraft:tall_grass' ||
        id === 'minecraft:fern' ||
        id === 'minecraft:snow'
      );
    };

    const faceNormalOf = (face: BlockFace | undefined): [number, number, number] => {
      switch (face) {
        case 'east': return [1, 0, 0];
        case 'west': return [-1, 0, 0];
        case 'up': return [0, 1, 0];
        case 'down': return [0, -1, 0];
        case 'south': return [0, 0, 1];
        case 'north': return [0, 0, -1];
        default: return [0, 0, 0];
      }
    };

    const updateBeltPreview = (sec: number) => {
      const st = useGameStore.getState();
      const first = st.player?.beltFirstShaft;
      if (!st.enteredWorld || !first || heldItemIdOf(st.player) !== 'create:belt_connector') {
        beltPreviewGroup.visible = false;
        return;
      }
      const firstState = worldStateAt(first.x, first.y, first.z);
      const firstAxis = (firstState?.props?.axis as 'x' | 'y' | 'z' | undefined) ?? null;
      if (!firstState || firstState.id !== 'create:shaft' || !firstAxis) {
        beltPreviewGroup.visible = false;
        return;
      }
      beltPreviewGroup.visible = true;
      beltFirstBox.position.set(first.x + 0.5, first.y + 0.5, first.z + 0.5);
      beltFirstBoxMat.opacity = 0.72 + 0.24 * Math.sin(sec * 5.0);

      // Orbiting emerald dust particles around the first shaft
      for (let i = 0; i < BELT_ORIGIN_PARTICLE_COUNT; i++) {
        const ang = (i / BELT_ORIGIN_PARTICLE_COUNT) * Math.PI * 2 + sec * 1.45;
        const axial = Math.sin(sec * 2.1 + i * 1.7) * 0.38;
        const rad = 0.34 + 0.08 * Math.sin(sec * 3.3 + i * 2.3);
        const u = Math.cos(ang) * rad;
        const v = Math.sin(ang) * rad;
        let ox = 0, oy = 0, oz = 0;
        if (firstAxis === 'x') { ox = axial; oy = u; oz = v; }
        else if (firstAxis === 'y') { ox = u; oy = axial; oz = v; }
        else { ox = u; oy = v; oz = axial; }
        beltOriginPositions[i * 3] = first.x + 0.5 + ox;
        beltOriginPositions[i * 3 + 1] = first.y + 0.5 + oy;
        beltOriginPositions[i * 3 + 2] = first.z + 0.5 + oz;
      }
      (beltOriginGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;

      const hover = lastHoverVoxel;
      if (!hover) {
        beltSecondBox.visible = false;
        beltEdgeLines.visible = false;
        beltPathGeo.setDrawRange(0, 0);
        return;
      }
      const hoverState = worldStateAt(hover.x, hover.y, hover.z);
      let tx = hover.x;
      let ty = hover.y;
      let tz = hover.z;
      if (hoverState?.id !== 'create:shaft') {
        const [nx, ny, nz] = faceNormalOf(hover.face);
        tx += nx;
        ty += ny;
        tz += nz;
      }
      const rawDx = tx - first.x;
      const rawDy = ty - first.y;
      const rawDz = tz - first.z;
      if (rawDx === 0 && rawDy === 0 && rawDz === 0) {
        beltSecondBox.visible = false;
        beltEdgeLines.visible = false;
        beltPathGeo.setDrawRange(0, 0);
        return;
      }

      // Check exact Create BeltConnectorItem.canConnect rules on actual target cell
      const targetState = worldStateAt(tx, ty, tz);
      const targetIsSameAxisShaft =
        targetState?.id === 'create:shaft' && targetState.props?.axis === firstAxis;
      const zeroOnAxis =
        (firstAxis === 'x' && rawDx === 0) ||
        (firstAxis === 'y' && rawDy === 0) ||
        (firstAxis === 'z' && rawDz === 0);
      const maxLen = Math.max(Math.abs(rawDx), Math.abs(rawDy), Math.abs(rawDz));
      const zeroCount = (rawDx === 0 ? 1 : 0) + (rawDy === 0 ? 1 : 0) + (rawDz === 0 ? 1 : 0);
      const isStraight = zeroCount === 2;
      const isDiagonal =
        firstAxis !== 'y' &&
        rawDy !== 0 &&
        ((firstAxis === 'x' && Math.abs(rawDz) === Math.abs(rawDy) && rawDx === 0) ||
          (firstAxis === 'z' && Math.abs(rawDx) === Math.abs(rawDy) && rawDz === 0));
      let canConnect = targetIsSameAxisShaft && zeroOnAxis && maxLen >= 1 && maxLen <= 20 && (isStraight || isDiagonal);
      if (canConnect) {
        const sx = Math.sign(rawDx);
        const sy = Math.sign(rawDy);
        const sz = Math.sign(rawDz);
        for (let step = 1; step < maxLen; step++) {
          const mid = worldStateAt(first.x + sx * step, first.y + sy * step, first.z + sz * step);
          const okMid =
            isBeltReplaceableId(mid?.id) ||
            (mid?.id === 'create:shaft' && mid.props?.axis === firstAxis);
          if (!okMid) {
            canConnect = false;
            break;
          }
        }
      }

      // Project visual end point onto the plane perpendicular to firstAxis (like Create's BeltConnectorHandler)
      const projX = firstAxis === 'x' ? first.x : tx;
      const projY = firstAxis === 'y' ? first.y : ty;
      const projZ = firstAxis === 'z' ? first.z : tz;
      const pdx = projX - first.x;
      const pdy = projY - first.y;
      const pdz = projZ - first.z;
      const dist = Math.hypot(pdx, pdy, pdz);
      if (dist < 0.5 || dist > 26) {
        beltSecondBox.visible = false;
        beltEdgeLines.visible = false;
        beltPathGeo.setDrawRange(0, 0);
        return;
      }

      const toneColor = canConnect ? '#4ce680' : '#f25c54';
      beltSecondBoxMat.color.set(toneColor);
      beltPathMat.color.set(toneColor);
      beltEdgeLineMat.color.set(toneColor);

      beltSecondBox.position.set(tx + 0.5, ty + 0.5, tz + 0.5);
      beltSecondBox.visible = true;

      // Basis vectors: dir along projected belt, axisVec along shaft, perp = axisVec x dir
      const invLen = 1 / dist;
      const dirX = pdx * invLen;
      const dirY = pdy * invLen;
      const dirZ = pdz * invLen;
      const axX = firstAxis === 'x' ? 1 : 0;
      const axY = firstAxis === 'y' ? 1 : 0;
      const axZ = firstAxis === 'z' ? 1 : 0;
      let perpX = axY * dirZ - axZ * dirY;
      let perpY = axZ * dirX - axX * dirZ;
      let perpZ = axX * dirY - axY * dirX;
      const perpLen = Math.hypot(perpX, perpY, perpZ) || 1;
      perpX = (perpX / perpLen) * 0.38;
      perpY = (perpY / perpLen) * 0.38;
      perpZ = (perpZ / perpLen) * 0.38;

      const s0x = first.x + 0.5;
      const s0y = first.y + 0.5;
      const s0z = first.z + 0.5;
      const s1x = projX + 0.5;
      const s1y = projY + 0.5;
      const s1z = projZ + 0.5;

      // Dual upper/lower + left/right belt rail lines
      const lat = 0.34;
      const rails: Array<[number, number]> = [
        [1, lat],
        [1, -lat],
        [-1, lat],
        [-1, -lat],
      ];
      for (let r = 0; r < 4; r++) {
        const [pSign, aOff] = rails[r];
        const base = r * 6;
        beltEdgeLinePos[base] = s0x + perpX * pSign + axX * aOff;
        beltEdgeLinePos[base + 1] = s0y + perpY * pSign + axY * aOff;
        beltEdgeLinePos[base + 2] = s0z + perpZ * pSign + axZ * aOff;
        beltEdgeLinePos[base + 3] = s1x + perpX * pSign + axX * aOff;
        beltEdgeLinePos[base + 4] = s1y + perpY * pSign + axY * aOff;
        beltEdgeLinePos[base + 5] = s1z + perpZ * pSign + axZ * aOff;
      }
      (beltEdgeLineGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      beltEdgeLines.visible = true;

      // Flowing dust particles along both belt strands (upper forward, lower backward)
      const perStrand = Math.max(6, Math.min(Math.floor(BELT_MAX_PATH_PARTICLES / 2), Math.ceil(dist * 5)));
      const speed = canConnect ? 0.55 : 0.22;
      let idx = 0;
      for (let strand = 0; strand < 2; strand++) {
        const pSign = strand === 0 ? 1 : -1;
        for (let i = 0; i < perStrand; i++) {
          const rawT = i / perStrand + (strand === 0 ? sec * speed : -sec * speed);
          const frac = ((rawT % 1) + 1) % 1;
          const lateral = Math.sin(i * 2.7 + strand * 1.9) * 0.32;
          const jitter = Math.sin(sec * 6.0 + i * 3.1) * 0.03;
          const px = s0x + pdx * frac + perpX * pSign + axX * lateral + dirX * jitter;
          const py = s0y + pdy * frac + perpY * pSign + axY * lateral + dirY * jitter;
          const pz = s0z + pdz * frac + perpZ * pSign + axZ * lateral + dirZ * jitter;
          beltPathPositions[idx * 3] = px;
          beltPathPositions[idx * 3 + 1] = py;
          beltPathPositions[idx * 3 + 2] = pz;
          idx++;
        }
      }
      beltPathGeo.setDrawRange(0, idx);
      (beltPathGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    };

    // Standing Spectator body marker when logged in
    const spectatorMarker = new THREE.Group();
    const specOrb = new THREE.Mesh(
      new THREE.SphereGeometry(0.28, 14, 14),
      new THREE.MeshBasicMaterial({ color: '#4ee6e0', transparent: true, opacity: 0.42 }),
    );
    specOrb.position.y = 1.1;
    const specRing = new THREE.Mesh(
      new THREE.RingGeometry(0.38, 0.5, 24),
      new THREE.MeshBasicMaterial({ color: '#4ee6e0', side: THREE.DoubleSide, transparent: true, opacity: 0.65 }),
    );
    specRing.rotation.x = -Math.PI / 2;
    specRing.position.y = 0.05;
    spectatorMarker.add(specOrb);
    spectatorMarker.add(specRing);
    spectatorMarker.visible = false;
    scene.add(spectatorMarker);

    const spawnBreakParticles = (bx: number, by: number, bz: number, count = 14, colorOverride?: number) => {
      const color = colorOverride ?? getBlockParticleColor(bx, by, bz);
      const maxParticles = 240;
      for (let i = 0; i < count; i++) {
        if (activeParticles.length >= maxParticles) {
          const oldest = activeParticles.shift()!;
          particlesGroup.remove(oldest.mesh);
          (oldest.mesh.material as THREE.Material).dispose();
        }
        const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 1 });
        const mesh = new THREE.Mesh(particleBoxGeo, mat);
        mesh.position.set(
          bx + 0.15 + Math.random() * 0.7,
          by + 0.15 + Math.random() * 0.7,
          bz + 0.15 + Math.random() * 0.7,
        );
        const s = 0.65 + Math.random() * 0.65;
        mesh.scale.setScalar(s);
        particlesGroup.add(mesh);
        activeParticles.push({
          mesh,
          vx: (Math.random() - 0.5) * 3.4,
          vy: 1.6 + Math.random() * 2.8,
          vz: (Math.random() - 0.5) * 3.4,
          age: 0,
          maxAge: 0.45 + Math.random() * 0.35,
          groundY: by + 0.05,
        });
      }
    };

    const target = new THREE.Vector3(8.5, 64.5, 8.5);
    const goalTarget = new THREE.Vector3(8.5, 64.5, 8.5);
    const spherical = { radius: 28, theta: Math.PI * 0.25, phi: Math.PI * 0.34 };
    const goalSpherical = { radius: 28, theta: Math.PI * 0.25, phi: Math.PI * 0.34 };

    const updateCamera = (immediate = false) => {
      if (immediate) {
        target.copy(goalTarget);
        spherical.radius = goalSpherical.radius;
        spherical.theta = goalSpherical.theta;
        spherical.phi = goalSpherical.phi;
      }
      const sinPhi = Math.sin(spherical.phi);
      camera.position.set(
        target.x + spherical.radius * sinPhi * Math.sin(spherical.theta),
        target.y + spherical.radius * Math.cos(spherical.phi),
        target.z + spherical.radius * sinPhi * Math.cos(spherical.theta),
      );
      camera.lookAt(target);
    };
    updateCamera(true);

    const state = {
      scene,
      camera,
      renderer,
      worldGroup,
      geckoGroup,
      geckoInstances: new Map<string, { blockId: string; instance: GeckoBlockInstance | null; disposed: boolean }>(),
      kineticGroup,
      kineticInstances: new Map<string, { blockId: string; axisSig: string; instance: CreateKineticInstance | null; disposed: boolean }>(),
      kineticMaterial: null as THREE.MeshBasicMaterial | null,
      kineticClock: new KineticAnimationClock(useGameStore.getState().kineticFps),
      inscriberGroup,
      inscriberInstances: new Map<string, Ae2InscriberInstance>(),
      cableBusGroup,
      cableBusInstances: new Map<string, Ae2CableBusInstance>(),
      mekMachineGroup,
      mekMachineInstances: new Map<string, MekanismWindGeneratorInstance | MekanismTurbineRotorInstance>(),
      drawerFaceGroup,
      drawerFaceInstances: new Map<string, DrawerFaceInstance>(),
      dropsGroup,
      displayItemGroup,
      filterMarkerGroup,
      kineticLabel,
      mobsGroup,
      mobInstances: new Map<number, MobEntityInstance>(),
      mobPickMeshes: [] as THREE.Mesh[],
      playersGroup,
      playerAvatars: new Map<string, PlayerAvatarInstance>(),
      pickTargets: [] as THREE.Object3D[],
      dropPickMeshes: [] as THREE.Object3D[],
      hoverBox,
      ghostBox,
      facingArrow,
      spectatorMarker,
      target: goalTarget,
      spherical: goalSpherical,
      updateCamera: (immediate = true) => updateCamera(immediate),
      refreshCrackTextures,
      raycastVoxel: (() => null) as (clientX: number, clientY: number) => { x: number; y: number; z: number; nx: number; ny: number; nz: number; face: BlockFace; point: THREE.Vector3; fluid?: boolean } | null,
      atlasTexture: null as THREE.Texture | null,
      atlasImageEl: null as HTMLImageElement | null,
      worldSolidMaterial: null as THREE.MeshBasicMaterial | null,
      worldOpaqueMaterial: null as THREE.MeshBasicMaterial | null,
      worldTransparentMaterial: null as THREE.MeshBasicMaterial | null,
      worldUnknownMaterial: null as THREE.MeshBasicMaterial | null,
      worldChunks: new Map<string, WorldChunkMeshEntry>(),
      worldMeshMeta: null as WorldMeshMeta | null,
    };
    sceneRef.current = state;
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let midAction: 'pan' | 'rotate' | 'vpan' | null = null;
    let midMovedPx = 0;
    let lastWheelAt = 0;
    let midDownAt = 0;
    let midDownStartX = 0;
    let midDownStartY = 0;
    let midDownOnDom = false;
    let midDownMatchedPick = false;
    let midDownHitKey: string | null = null;
    let midWheelDuringPress = false;
    let standalonePickDown: {
      button: number;
      startX: number;
      startY: number;
      downAt: number;
      hitKey: string | null;
    } | null = null;
    let lastX = 0;
    let lastY = 0;
    let lastInspectKey = '';
    let lastInspectTs = 0;
    let lastHoverKey = '';
    let lastHoverPartKey = '';
    let lastHoverVoxel: {
      x: number;
      y: number;
      z: number;
      face?: BlockFace;
      hit?: { x: number; y: number; z: number };
      partSide?: BlockFace;
      partItemId?: string;
    } | null = null;
    let lastUltimineKey = '';
    let ultimineReqSeq = 0;

    // --- Web player entity control runtime (mirrors store.playerControlMode inside the effect) ---
    const controlRef = {
      mode: 'off' as 'off' | 'follow' | 'firstPerson',
      pred: {
        x: 0, y: 0, z: 0,
        vx: 0, vy: 0, vz: 0,
        yaw: 0, pitch: 0,
        onGround: true, sneaking: false, inWater: false,
      } as PredictedPlayer,
      orbitBefore: null as { radius: number; theta: number; phi: number } | null,
      collider: null as VoxelCollider | null,
      colliderBlocks: null as number[] | null,
      colliderPalette: null as unknown[] | null,
      seq: 0,
      history: new Map<number, { x: number; y: number; z: number }>(),
      lastAckedSeq: -1,
      tickAccum: 0,
      stepDistAccum: 0,
      prevOnGround: true,
      prevVy: 0,
      prevFootX: 0,
      prevFootZ: 0,
      lastInputSig: '',
      lastInputSentAt: 0,
      lastAimUpdate: 0,
      server: { controlling: false, uuid: '', x: 0, y: 0, z: 0, yaw: 0, pitch: 0, seq: -1 },
    };
    const cameraBackwardVec = () => {
      if (useGameStore.getState().playerControlMode === 'firstPerson') {
        const yawRad = (controlRef.pred.yaw * Math.PI) / 180;
        // Opposite of the first-person look direction: directional blocks face the player.
        return new THREE.Vector3(Math.sin(yawRad), 0, -Math.cos(yawRad));
      }
      return new THREE.Vector3(Math.sin(goalSpherical.theta), 0, Math.cos(goalSpherical.theta));
    };
    // --- Placement ghost preview: predicts the held block's real state/shape at the target cell ---
    interface GhostRequest {
      tx: number;
      ty: number;
      tz: number;
      face: BlockFace;
      facing: BlockFace;
      localY?: number;
      clickedState?: BlockStateInfo | null;
      clicked?: { x: number; y: number; z: number } | null;
    }
    let ghostRequest: GhostRequest | null = null;
    let ghostLastEnv = '';
    const worldStateAt = (x: number, y: number, z: number): BlockStateInfo | null => {
      const world = useGameStore.getState().world;
      if (!world) return null;
      const [sx, sy, sz] = world.size;
      const lx = x - world.origin.x;
      const ly = y - world.origin.y;
      const lz = z - world.origin.z;
      if (lx < 0 || lx >= sx || ly < 0 || ly >= sy || lz < 0 || lz >= sz) return null;
      return world.palette[world.blocks[lx + sx * (lz + sz * ly)]] ?? null;
    };
    const ghostEnvSig = (): string => {
      const store = useGameStore.getState();
      return `${ghostEnabledRef.current ? 1 : 0}|${heldItemIdOf(store.player) ?? ''}|${store.assetVersion}|${state.atlasTexture?.uuid ?? ''}|${clientAssets.blockModels?.models.length ?? 0}`;
    };
    const applyGhostRequest = (req: GhostRequest | null) => {
      ghostRequest = req;
      if (!req || !ghostEnabledRef.current) {
        ghostBox.visible = false;
        ghostLastEnv = ghostEnvSig();
        return;
      }
      const store = useGameStore.getState();
      const heldId = heldItemIdOf(store.player);
      if (heldId === 'create:belt_connector') {
        ghostBox.visible = false;
        ghostLastEnv = ghostEnvSig();
        return;
      }
      let predicted: BlockStateInfo | null = null;
      if (heldId) {
        predicted = predictPlacedBlockState(heldId, req.face, req.facing, {
          localY: req.localY,
          clickedState: req.clickedState ?? null,
          allowReplaceClicked: true,
        });
        if (!predicted && store.itemMap.get(heldId)?.isBlock) predicted = { id: heldId };
      }
      let gx = req.tx;
      let gy = req.ty;
      let gz = req.tz;
      // Vanilla double slab: clicking the matching half-slab's exposed half upgrades the clicked
      // cell itself instead of placing into the adjacent cell.
      if (
        predicted &&
        req.clicked &&
        req.clickedState &&
        predicted.id === req.clickedState.id &&
        predicted.props?.type === 'double' &&
        req.clickedState.props?.type !== 'double'
      ) {
        gx = req.clicked.x;
        gy = req.clicked.y;
        gz = req.clicked.z;
      }
      ghostBox.position.set(gx + 0.5, gy + 0.5, gz + 0.5);
      if (!predicted) {
        ghostBox.visible = false;
        ghostLastEnv = ghostEnvSig();
        return;
      }
      ghostBox.visible = true;
      ghostLastEnv = ghostEnvSig();
      ghostPreview.update(predicted, state.atlasTexture);
    };
    const setGhostFromHit = (hit: {
      x: number;
      y: number;
      z: number;
      nx: number;
      ny: number;
      nz: number;
      face: BlockFace;
      point: THREE.Vector3;
      fluid?: boolean;
    }) => {
      if (!ghostEnabledRef.current || hit.fluid) {
        applyGhostRequest(null);
        return;
      }
      const store = useGameStore.getState();
      const heldId = heldItemIdOf(store.player);
      const facing = placementFacing(heldId, hit.face, cameraBackwardVec());
      const clickedState = worldStateAt(hit.x, hit.y, hit.z);
      const localY = hit.point ? hit.point.y - hit.y : undefined;
      applyGhostRequest({
        tx: hit.x + hit.nx,
        ty: hit.y + hit.ny,
        tz: hit.z + hit.nz,
        face: hit.face,
        facing,
        ...(localY !== undefined ? { localY } : {}),
        clickedState,
        clicked: { x: hit.x, y: hit.y, z: hit.z },
      });
    };
    const setGhostForTarget = (tx: number, ty: number, tz: number, face: BlockFace, facing: BlockFace) => {
      if (!ghostEnabledRef.current) {
        applyGhostRequest(null);
        return;
      }
      const normal = FACING_VEC[face];
      const clicked = { x: tx - Math.round(normal.x), y: ty - Math.round(normal.y), z: tz - Math.round(normal.z) };
      applyGhostRequest({
        tx,
        ty,
        tz,
        face,
        facing,
        clickedState: worldStateAt(clicked.x, clicked.y, clicked.z),
        clicked,
      });
    };

    const restoreOrbitBehindPrediction = () => {
      const p = controlRef.pred;
      const yawRad = (p.yaw * Math.PI) / 180;
      const pitchRad = (p.pitch * Math.PI) / 180;
      const orbit = controlRef.orbitBefore;
      goalTarget.set(p.x, p.y + 1.2, p.z);
      target.copy(goalTarget);
      goalSpherical.radius = Math.max(5, Math.min(130, orbit?.radius ?? 10));
      goalSpherical.theta = Math.PI - yawRad;
      goalSpherical.phi = Math.max(0.18, Math.min(Math.PI * 0.49, Math.PI / 2 - pitchRad));
      spherical.radius = goalSpherical.radius;
      spherical.theta = goalSpherical.theta;
      spherical.phi = goalSpherical.phi;
      updateCamera(true);
    };
    const reconcileControlState = (cs: PlayerControlState) => {
      controlRef.server = {
        controlling: Boolean(cs.controlling),
        uuid: cs.uuid || '',
        x: Number(cs.x) || 0,
        y: Number(cs.y) || 0,
        z: Number(cs.z) || 0,
        yaw: Number(cs.yaw) || 0,
        pitch: Number(cs.pitch) || 0,
        seq: typeof cs.seq === 'number' ? cs.seq : -1,
      };
      if (!cs.controlling || controlRef.mode !== 'firstPerson') return;
      const seq = typeof cs.seq === 'number' ? cs.seq : -1;
      if (seq < 0 || seq <= controlRef.lastAckedSeq) return;
      controlRef.lastAckedSeq = seq;
      const predictedAtSeq = controlRef.history.get(seq);
      for (const key of controlRef.history.keys()) {
        if (key <= seq) controlRef.history.delete(key);
      }
      if (!predictedAtSeq) return;
      const p = controlRef.pred;
      const ex = (Number(cs.x) || 0) - predictedAtSeq.x;
      const ey = (Number(cs.y) || 0) - predictedAtSeq.y;
      const ez = (Number(cs.z) || 0) - predictedAtSeq.z;
      const err = Math.hypot(ex, ey, ez);
      if (err > 2.5) {
        p.x = Number(cs.x) || 0;
        p.y = Number(cs.y) || 0;
        p.z = Number(cs.z) || 0;
        p.vx = 0;
        p.vy = 0;
        p.vz = 0;
        p.onGround = true;
      } else if (err > 0.008) {
        const k = 0.22;
        p.x += ex * k;
        p.y += ey * k;
        p.z += ez * k;
        if (Math.abs(ey) > 0.15) p.vy = 0;
      }
    };

    // Camera recentering: the loaded world snapshot follows the camera target when it pans away.
    // Only user panning arms it (teleports/spawn centering update worldCenter themselves).
    let lastPanInputAt = performance.now();
    let lastRecenterAttemptAt = performance.now();
    let recenterInFlight = false;
    let recenterFailBackoffUntil = 0;
    let panDirty = false;
    let lastSeenCenterKey = '';

    // Background throttling: hidden tab OR unfocused window counts as background.
    let pageHidden = document.hidden;
    let windowFocused = document.hasFocus();
    let lastBgRenderTs = 0;

    const clearUltimineOutlines = () => {
      ultimineReqSeq++;
      lastUltiminePreview = null;
      while (ultimineGroup.children.length > 0) {
        ultimineGroup.remove(ultimineGroup.children[0]);
      }
      lastUltimineKey = '';
    };

    // Active survival mining state
    let mining: {
      x: number;
      y: number;
      z: number;
      face: BlockFace;
      startedAt: number;
      durationMs: number;
      canHarvest: boolean;
      lastChipAt: number;
      ultimine: boolean;
      /** Positions currently showing the crack overlay (primary block, or every Ultimine target). */
      targets: Vec3[];
      blockId: string;
      cacheKey: string;
      inspectResolved: boolean;
      lastHudAt: number;
    } | null = null;
    let miningToken = 0;
    let continueTimer: number | null = null;
    // Incremented whenever a touch break target changes or ends, invalidating stale auto-continue work.
    let touchBreakSeq = 0;
    // Latest Ultimine preview response, reused for crack overlays and optimistic removal.
    let lastUltiminePreview: { key: string; positions: Vec3[] } | null = null;
    // Last block the server reported unbreakable, so holding the button does not spam retries/toasts.
    let lastUnbreakableKey = '';

    const miningKeyOf = (p: { x: number; y: number; z: number }) => `${p.x},${p.y},${p.z}`;

    const cancelMining = () => {
      miningToken++;
      mining = null;
      if (continueTimer !== null) {
        window.clearTimeout(continueTimer);
        continueTimer = null;
      }
      hideCrackOverlays();
      setMiningHud(null);
    };

    const requestUltiminePreview = (hit: { x: number; y: number; z: number; face: BlockFace }) => {
      const uKey = `${hit.x},${hit.y},${hit.z}:${hit.face}`;
      if (uKey === lastUltimineKey) return;
      lastUltimineKey = uKey;
      const seq = ++ultimineReqSeq;
      void useGameStore
        .getState()
        .previewUltimine(hit.x, hit.y, hit.z, hit.face)
        .then((res) => {
          if (seq !== ultimineReqSeq) return;
          const positions = Array.isArray(res?.positions) ? res.positions : [];
          lastUltiminePreview = { key: uKey, positions };
          if (ultimineEnabledRef.current) {
            while (ultimineGroup.children.length > 0) {
              ultimineGroup.remove(ultimineGroup.children[0]);
            }
            for (const p of positions) {
              const outline = new THREE.LineSegments(ultimineEdgeGeo, ultimineEdgeMat);
              outline.position.set(p.x + 0.5, p.y + 0.5, p.z + 0.5);
              ultimineGroup.add(outline);
            }
          }
          // Preview arrived while this block is already being mined with Ultimine: light up every target.
          if (
            positions.length > 0 &&
            mining &&
            mining.ultimine &&
            mining.x === hit.x &&
            mining.y === hit.y &&
            mining.z === hit.z
          ) {
            mining.targets = positions.map((p) => ({ x: p.x, y: p.y, z: p.z }));
            showCrackOverlays(mining.targets);
          }
        });
    };

    const breakInCreative = async (
      hit: { x: number; y: number; z: number; face: BlockFace },
      useUltimine: boolean,
    ): Promise<Vec3[]> => {
      const store = useGameStore.getState();
      const targets: Vec3[] = [{ x: hit.x, y: hit.y, z: hit.z }];
      if (useUltimine) {
        const uKey = `${hit.x},${hit.y},${hit.z}:${hit.face}`;
        if (lastUltiminePreview?.key === uKey && lastUltiminePreview.positions.length > 0) {
          targets.splice(0, targets.length, ...lastUltiminePreview.positions.map((p) => ({ x: p.x, y: p.y, z: p.z })));
        }
        requestUltiminePreview(hit);
      }
      const particleColors = new Map<string, number>();
      for (const t of targets) particleColors.set(miningKeyOf(t), getBlockParticleColor(t.x, t.y, t.z));
      const pending = store.breakBlock(hit.x, hit.y, hit.z, {
        face: hit.face,
        ultimine: useUltimine,
        optimisticPositions: useUltimine ? targets : undefined,
      });
      clearUltimineOutlines();
      const broken = await pending;
      for (const p of broken.slice(0, 16)) {
        spawnBreakParticles(p.x, p.y, p.z, broken.length > 1 ? 7 : 16, particleColors.get(miningKeyOf(p)));
      }
      return broken;
    };

    const scheduleAutoContinue = () => {
      if (continueTimer !== null) window.clearTimeout(continueTimer);
      const scheduledSeq = touchBreakSeq;
      continueTimer = window.setTimeout(() => {
        continueTimer = null;
        if (activeBreakButton === null || mining) return;
        if (activeBreakButton === 'touch' && scheduledSeq !== touchBreakSeq) return;
        const st = useGameStore.getState();
        if (!st.player || st.chatOpen) return;
        const hit = raycastVoxel(lastX, lastY);
        if (!hit) {
          if (activeBreakButton === 'touch') hideTouchHighlight();
          return;
        }
        const useUltimine = ultimineEnabledRef.current || (activeBreakButton === 'touch' && touchGesture?.mode === 'ultimine');
        if (activeBreakButton === 'touch') showTouchHighlight(hit, useUltimine ? 'ultimine' : 'break');
        if (st.player.creative) {
          if (activeBreakButton !== 'touch') return;
          void breakInCreative(hit, useUltimine).then((broken) => {
            if (broken.length > 0 && activeBreakButton === 'touch' && scheduledSeq === touchBreakSeq) {
              scheduleAutoContinue();
            }
          });
          return;
        }
        startSurvivalMining(hit, useUltimine);
      }, 30);
    };

    const completeMining = async (m: NonNullable<typeof mining>) => {
      const store = useGameStore.getState();
      miningToken++;
      if (mining === m) mining = null;
      hideCrackOverlays();
      setMiningHud(null);
      // Capture particle colors before the optimistic removal turns the cells into air.
      const particleColors = new Map<string, number>();
      for (const t of m.targets) particleColors.set(miningKeyOf(t), getBlockParticleColor(t.x, t.y, t.z));
      const ultimineTargets = m.ultimine ? m.targets.slice() : undefined;
      // breakBlock applies the optimistic local removal synchronously (before its first await).
      const pending = store.breakBlock(m.x, m.y, m.z, {
        face: m.face,
        ultimine: m.ultimine,
        optimisticPositions: ultimineTargets,
      });
      clearUltimineOutlines();
      // Hold-to-mine: line up the next block under the cursor right away using the updated snapshot.
      scheduleAutoContinue();
      const broken = await pending;
      // breakBlock resolves [] only when the server rejected the break (or observer mode):
      // stop any hold-to-mine chain that already lined up the next block.
      if (broken.length === 0 && mining) cancelMining();
      for (const p of broken.slice(0, 16)) {
        spawnBreakParticles(p.x, p.y, p.z, broken.length > 1 ? 7 : 16, particleColors.get(miningKeyOf(p)));
      }
    };

    const startSurvivalMining = (hit: { x: number; y: number; z: number; face: BlockFace }, useUltimine: boolean) => {
      const store = useGameStore.getState();
      const world = store.world;
      if (!world) return;
      const blockId = getBlockIdAt(world, hit.x, hit.y, hit.z);
      if (!blockId || isAirBlockId(blockId)) return;
      if (continueTimer !== null) {
        window.clearTimeout(continueTimer);
        continueTimer = null;
      }
      const toolId = heldItemIdOf(store.player) ?? '';
      const cacheKey = miningCacheKey(blockId, toolId);
      const cached = getCachedMiningInfo(blockId, toolId);
      const token = ++miningToken;
      const now = performance.now();
      const hitKey = miningKeyOf(hit);

      const targets: Vec3[] = [{ x: hit.x, y: hit.y, z: hit.z }];
      if (useUltimine) {
        const uKey = `${hit.x},${hit.y},${hit.z}:${hit.face}`;
        if (lastUltiminePreview?.key === uKey && lastUltiminePreview.positions.length > 0) {
          targets.splice(0, targets.length, ...lastUltiminePreview.positions.map((p) => ({ x: p.x, y: p.y, z: p.z })));
        }
        requestUltiminePreview(hit);
      }

      const completeInstant = (canHarvest: boolean) => {
        void completeMining({
          x: hit.x,
          y: hit.y,
          z: hit.z,
          face: hit.face,
          startedAt: now,
          durationMs: 0,
          canHarvest,
          lastChipAt: now,
          ultimine: useUltimine,
          targets,
          blockId,
          cacheKey,
          inspectResolved: true,
          lastHudAt: now,
        });
      };

      if (cached) {
        if (cached.destroyTicks < 0) {
          lastUnbreakableKey = hitKey;
          store.pushToast('info', '该方块无法破坏');
          return;
        }
        if (cached.destroyTicks <= 1) {
          completeInstant(cached.canHarvest);
          return;
        }
      } else if (isInstantBreakBlock(blockId)) {
        completeInstant(true);
        return;
      }

      const durationMs = cached
        ? miningDurationMsForTicks(cached.destroyTicks) || DEFAULT_MINING_ESTIMATE_MS
        : DEFAULT_MINING_ESTIMATE_MS;
      const canHarvest = cached?.canHarvest ?? true;
      mining = {
        x: hit.x,
        y: hit.y,
        z: hit.z,
        face: hit.face,
        startedAt: now,
        durationMs,
        canHarvest,
        lastChipAt: now,
        ultimine: useUltimine,
        targets,
        blockId,
        cacheKey,
        inspectResolved: Boolean(cached),
        lastHudAt: 0,
      };
      setCrackStage(0);
      showCrackOverlays(targets);
      setMiningHud({ progress: 0, secLeft: durationMs / 1000, canHarvest });

      // Refine the estimated duration with the server's real destroyTicks for this tool. A cache hit
      // (hover prefetch or an earlier break with the same tool) already has the authoritative value.
      if (cached) return;
      void store.fetchInspect(hit.x, hit.y, hit.z).then((info) => {
        if (!info) return;
        if (info.state?.id === blockId) {
          recordMiningInfo(blockId, toolId, {
            destroyTicks: info.destroyTicks ?? 20,
            canHarvest: info.canHarvest !== false,
            hardness: info.hardness,
          });
        }
        if (token !== miningToken || !mining) return;
        const ticks = info.destroyTicks ?? 20;
        if (ticks < 0) {
          lastUnbreakableKey = hitKey;
          cancelMining();
          useGameStore.getState().pushToast('info', '该方块无法破坏');
          return;
        }
        const actualCanHarvest = info.canHarvest !== false;
        mining.canHarvest = actualCanHarvest;
        mining.inspectResolved = true;
        mining.lastHudAt = 0;
        if (ticks <= 1) {
          const done = mining;
          mining = null;
          void completeMining(done);
          return;
        }
        mining.durationMs = miningDurationMsForTicks(ticks);
      });
    };

    // Camera panning keys (rebindable via store keybindings) + Hold-to-trigger Ultimine (~ / `) state
    const pressedKeys = new Set<string>();
    const isUltimineKey = (e: KeyboardEvent) => {
      const configured = useGameStore.getState().keybindings.toggleUltimine;
      if (configured === '`') {
        return e.code === 'Backquote' || e.key === '`' || e.key === '~';
      }
      return configured !== '' && e.key.toLowerCase() === configured.toLowerCase();
    };
    const onWasdDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const keyState = useGameStore.getState();
      if (e.key === 'Escape' && keyState.playerControlMode !== 'off') {
        e.preventDefault();
        void keyState.exitPlayerControl();
        return;
      }
      if (keyState.chatOpen) return;
      if (keyState.playerControlMode === 'firstPerson' && (e.key === ' ' || e.key.startsWith('Arrow'))) {
        e.preventDefault();
      }
      const k = e.key.toLowerCase();
      // Track every physical key; the render loop matches them against panForward/Backward/Left/Right.
      pressedKeys.add(k);
      if (isUltimineKey(e)) {
        useGameStore.getState().setUltimineHeld(true);
      }
      const pickKey = useGameStore.getState().keybindings.pickBlock;
      if (pickKey && k === pickKey.toLowerCase() && lastHoverVoxel) {
        void useGameStore.getState().pickBlockAt(
          lastHoverVoxel.x,
          lastHoverVoxel.y,
          lastHoverVoxel.z,
          lastHoverVoxel.face || lastHoverVoxel.hit || lastHoverVoxel.partSide || lastHoverVoxel.partItemId
            ? {
                face: lastHoverVoxel.face,
                hit: lastHoverVoxel.hit,
                ...(lastHoverVoxel.partSide ? { partSide: lastHoverVoxel.partSide } : {}),
                ...(lastHoverVoxel.partItemId ? { partItemId: lastHoverVoxel.partItemId } : {}),
              }
            : undefined,
        );
      }
    };
    const onWasdUp = (e: KeyboardEvent) => {
      pressedKeys.delete(e.key.toLowerCase());
      if (isUltimineKey(e)) {
        useGameStore.getState().setUltimineHeld(false);
        if (!useGameStore.getState().ultimineEnabled) {
          clearUltimineOutlines();
        }
      }
    };
    const onWindowBlur = () => {
      windowFocused = false;
      pressedKeys.clear();
      useGameStore.getState().setUltimineHeld(false);
      resetTouchInteraction?.();
      activeBreakButton = null;
      standalonePickDown = null;
      cancelMining();
      cancelRightHold();
      if (facingDrag) {
        endFacingDrag();
        activeMouseButton = null;
        applyGhostRequest(null);
      }
    };
    const onWindowFocus = () => {
      windowFocused = true;
      lastBgRenderTs = 0;
    };
    const onVisibilityChange = () => {
      pageHidden = document.hidden;
      if (!pageHidden) {
        windowFocused = document.hasFocus();
        lastBgRenderTs = 0;
      }
    };

    // Shift + Right-drag directional placement state
    let facingDrag: {
      tx: number;
      ty: number;
      tz: number;
      face: BlockFace;
      startX: number;
      startY: number;
      facing: BlockFace;
    } | null = null;

    const hideFacingArrows = () => {
      upArrow.visible = false;
      downArrow.visible = false;
      upArrowHit.visible = false;
      downArrowHit.visible = false;
    };

    const showFacingArrows = () => {
      if (!facingDrag) return;
      const { tx, ty, tz } = facingDrag;
      upArrow.position.set(tx + 0.5, ty + 1.03, tz + 0.5);
      downArrow.position.set(tx + 0.5, ty - 0.03, tz + 0.5);
      upArrowHit.position.set(tx + 0.5, ty + 1.34, tz + 0.5);
      downArrowHit.position.set(tx + 0.5, ty - 0.34, tz + 0.5);
      upArrow.visible = true;
      downArrow.visible = true;
      upArrowHit.visible = true;
      downArrowHit.visible = true;
    };

    const applyFacing = (nextFacing: BlockFace) => {
      if (!facingDrag) return;
      facingDrag.facing = nextFacing;
      if (ghostRequest) applyGhostRequest({ ...ghostRequest, facing: nextFacing });
      facingArrow.setDirection(FACING_VEC[nextFacing]);
      facingArrow.visible = nextFacing !== 'up' && nextFacing !== 'down';
      const upSelected = nextFacing === 'up';
      const downSelected = nextFacing === 'down';
      upArrow.setColor(upSelected ? FACING_ARROW_ACTIVE_COLOR : FACING_ARROW_COLOR);
      downArrow.setColor(downSelected ? FACING_ARROW_ACTIVE_COLOR : FACING_ARROW_COLOR);
      upArrow.scale.setScalar(upSelected ? 1.18 : 1);
      downArrow.scale.setScalar(downSelected ? 1.18 : 1);
      setFacingHud(nextFacing);
    };

    const endFacingDrag = () => {
      if (!facingDrag) return;
      facingDrag = null;
      hideFacingArrows();
      facingArrow.visible = false;
      dom.style.cursor = 'default';
      setFacingHud(null);
    };

    const setPointer = (clientX: number, clientY: number) => {
      if (useGameStore.getState().playerControlMode === 'firstPerson') {
        // First-person aim is always the screen-center crosshair, independent of the OS cursor.
        pointer.x = 0;
        pointer.y = 0;
        raycaster.setFromCamera(pointer, camera);
        return;
      }
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
    };

    const raycastDrop = (clientX: number, clientY: number) => {
      if (!state.dropPickMeshes.length) return null;
      setPointer(clientX, clientY);
      const hits = raycaster.intersectObjects(state.dropPickMeshes, false);
      if (!hits.length) return null;
      return hits[0].object.userData as { entityId: number; itemId: string; count: number; x: number; y: number; z: number };
    };

    const raycastFacingArrow = (clientX: number, clientY: number): BlockFace | null => {
      if (!facingDrag) return null;
      setPointer(clientX, clientY);
      const hits = raycaster.intersectObjects([upArrowHit, downArrowHit], false);
      if (!hits.length) return null;
      return (hits[0].object.userData.facing as BlockFace | undefined) ?? null;
    };

    let hoveredMobId: number | null = null;
    const updateHoveredMob = (id: number | null, clientX?: number, clientY?: number) => {
      if (hoveredMobId !== id) {
        if (hoveredMobId !== null) {
          state.mobInstances.get(hoveredMobId)?.setHovered(false);
        }
        hoveredMobId = id;
        if (id !== null) {
          state.mobInstances.get(id)?.setHovered(true);
        }
      }
      if (id !== null && clientX !== undefined && clientY !== undefined) {
        const inst = state.mobInstances.get(id);
        if (inst) {
          setHoveredMobHud({
            mob: inst.mob,
            x: Math.min(window.innerWidth - 230, Math.max(12, clientX + 16)),
            y: Math.min(window.innerHeight - 110, Math.max(12, clientY - 12)),
          });
        } else {
          setHoveredMobHud(null);
        }
      } else {
        setHoveredMobHud(null);
      }
    };

    const raycastMob = (clientX: number, clientY: number): number | null => {
      if (!showMobsRef.current || !state.mobPickMeshes.length) return null;
      setPointer(clientX, clientY);
      const hits = raycaster.intersectObjects(state.mobPickMeshes, false);
      if (!hits.length) return null;
      const id = hits[0].object.userData?.mobEntityId;
      return typeof id === 'number' ? id : null;
    };

    const raycastVoxel = (clientX: number, clientY: number) => {
      const st = useGameStore.getState();
      const world = st.world;
      if (!world) return null;
      setPointer(clientX, clientY);
      // Shape-aware targeting: partial blocks only intercept where their real selection boxes
      // are, and pure fluids are passed through unless an empty bucket is held to scoop them.
      const targetFluids = isEmptyBucketItem(heldItemIdOf(st.player));
      const hit = raycastBlockWorld(world, raycaster.ray.origin, raycaster.ray.direction, { targetFluids });
      if (!hit) return null;
      return {
        ...hit,
        point: new THREE.Vector3(hit.point.x, hit.point.y, hit.point.z),
      };
    };
    state.raycastVoxel = raycastVoxel;

    const clearHover = () => {
      if (facingDrag) {
        hideFacingArrows();
        return;
      }
      hoverBox.visible = false;
      applyGhostRequest(null);
      clearUltimineOutlines();
      updateHoveredMob(null);
      dom.style.cursor = 'default';
      if (lastInspectKey) {
        lastInspectKey = '';
        useGameStore.getState().clearJade();
      }
      if (lastHoverKey || lastHoverPartKey) {
        lastHoverKey = '';
        lastHoverPartKey = '';
        lastHoverVoxel = null;
        useGameStore.getState().setHoverPos(null);
        useGameStore.getState().setHoverPart(null);
      }
    };

    let activeMouseButton: number | null = null;
    let activeBreakButton: number | 'touch' | null = null;
    let suppressUseClick = false;

    interface RightHoldState {
      button: number;
      pointerId: number;
      hit: { x: number; y: number; z: number; nx: number; ny: number; nz: number; face: BlockFace };
      startX: number;
      startY: number;
      active: boolean;
      timer: number;
      items: CreateScrollItem[];
      activeIdx: number;
      startVal: number;
      curVal: number;
      dirty: boolean;
      lastSendTs: number;
      lastSoundTs: number;
      boardLayout: CreateValueBoardLayout | null;
      virtualX: number;
      virtualY: number;
      cursorOffsetX: number;
      cursorOffsetY: number;
      pointerLocked: boolean;
    }
    const playCreateSliderTick = (rh: RightHoldState, item: CreateScrollItem, val: number) => {
      const now = performance.now();
      if (now - rh.lastSoundTs < 35) return;
      rh.lastSoundTs = now;
      const signed = item.min < 0 && item.max > 0;
      const ratio = signed
        ? Math.max(0, Math.min(1, Math.abs(val) / Math.max(1, item.max)))
        : Math.max(0, Math.min(1, (val - item.min) / Math.max(1, item.max - item.min)));
      const pitch = 0.72 + ratio * 0.72 + (signed && val < 0 ? -0.06 : 0);
      soundManager.playEvent('minecraft:ui.button.click', {
        volume: 0.28,
        pitch,
        pitchJitter: 0,
      });
    };
    let rightHold: RightHoldState | null = null;
    const cancelRightHold = () => {
      if (rightHold) {
        window.clearTimeout(rightHold.timer);
        try {
          renderer.domElement.releasePointerCapture(rightHold.pointerId);
        } catch {}
        rightHold = null;
      }
      createScrollOverlayStore.set(null);
    };

    const onPointerDown = (e: PointerEvent) => {
      if (touchUiEnabled && e.pointerType === 'touch') return;
      lastX = e.clientX;
      lastY = e.clientY;
      const store = useGameStore.getState();
      const mb = store.mouseBindings;
      suppressUseClick = false;

      // First-person gameplay captures the mouse. If the browser dropped pointer lock, the next
      // canvas click only re-acquires it instead of mining/using a block.
      if (store.playerControlMode === 'firstPerson' && e.target === dom && document.pointerLockElement !== dom) {
        e.preventDefault();
        // This click only re-acquires pointer lock; the following pointerup must not place/use.
        suppressUseClick = true;
        lockMouse();
        return;
      }

      // Helper: raycast crosshair center when pointer-locked in first-person, else cursor coords
      const raycastPickAt = (cx: number, cy: number) => {
        if (store.playerControlMode === 'firstPerson' && document.pointerLockElement === dom) {
          const rect = dom.getBoundingClientRect();
          return raycastVoxel(rect.left + rect.width * 0.5, rect.top + rect.height * 0.5);
        }
        return raycastVoxel(cx, cy);
      };

      // Customizable camera Rotate / Vertical Y-Pan / Horizontal Pan (hold & drag)
      if (store.playerControlMode !== 'firstPerson' && matchesMouseBinding(e, mb.mouseRotate)) {
        e.preventDefault();
        midMovedPx = 0;
        midAction = 'rotate';
        activeMouseButton = e.button;
        midDownAt = performance.now();
        midDownStartX = e.clientX;
        midDownStartY = e.clientY;
        midDownOnDom = e.target === dom;
        midDownMatchedPick = matchesMouseBinding(e, mb.mousePick);
        midWheelDuringPress = false;
        const downHit = midDownOnDom && midDownMatchedPick ? raycastPickAt(e.clientX, e.clientY) : null;
        midDownHitKey = downHit ? `${downHit.x},${downHit.y},${downHit.z}` : null;
        return;
      }
      if (store.playerControlMode !== 'firstPerson' && matchesMouseBinding(e, mb.mouseVerticalPan)) {
        e.preventDefault();
        midMovedPx = 0;
        midAction = 'vpan';
        activeMouseButton = e.button;
        midDownAt = performance.now();
        midDownStartX = e.clientX;
        midDownStartY = e.clientY;
        midDownOnDom = e.target === dom;
        midDownMatchedPick = matchesMouseBinding(e, mb.mousePick);
        midWheelDuringPress = false;
        const downHit = midDownOnDom && midDownMatchedPick ? raycastPickAt(e.clientX, e.clientY) : null;
        midDownHitKey = downHit ? `${downHit.x},${downHit.y},${downHit.z}` : null;
        return;
      }
      if (store.playerControlMode !== 'firstPerson' && matchesMouseBinding(e, mb.mousePan)) {
        e.preventDefault();
        midMovedPx = 0;
        midAction = 'pan';
        activeMouseButton = e.button;
        midDownAt = performance.now();
        midDownStartX = e.clientX;
        midDownStartY = e.clientY;
        midDownOnDom = e.target === dom;
        midDownMatchedPick = matchesMouseBinding(e, mb.mousePick);
        midWheelDuringPress = false;
        const downHit = midDownOnDom && midDownMatchedPick ? raycastPickAt(e.clientX, e.clientY) : null;
        midDownHitKey = downHit ? `${downHit.x},${downHit.y},${downHit.z}` : null;
        return;
      }

      // Standalone Pick Block binding (default Alt+middle in free cam, or plain middle in first-person)
      const isFirstPersonMiddlePick =
        store.playerControlMode === 'firstPerson' &&
        e.button === 1 &&
        !e.ctrlKey &&
        !e.shiftKey &&
        !e.altKey;
      if (e.target === dom && (matchesMouseBinding(e, mb.mousePick) || isFirstPersonMiddlePick)) {
        e.preventDefault();
        const downHit = raycastPickAt(e.clientX, e.clientY);
        midWheelDuringPress = false;
        standalonePickDown = {
          button: e.button,
          startX: e.clientX,
          startY: e.clientY,
          downAt: performance.now(),
          hitKey: downHit ? `${downHit.x},${downHit.y},${downHit.z}` : null,
        };
        return;
      }

      // Create belt connector: Shift + Right-Click cancels pending first shaft (must run before mouseFacingDrag)
      if (
        e.button === 2 &&
        e.shiftKey &&
        e.target === dom &&
        heldItemIdOf(store.player) === 'create:belt_connector' &&
        store.player?.beltFirstShaft
      ) {
        e.preventDefault();
        suppressUseClick = true;
        void store.useHeldItem({ shift: true });
        return;
      }

      // Customizable Facing-drag placement (skips block use!)
      if (store.playerControlMode === 'off' && matchesMouseBinding(e, mb.mouseFacingDrag) && e.target === dom) {
        e.preventDefault();
        const hit = raycastVoxel(e.clientX, e.clientY);
        if (!hit) return;
        const tx = hit.x + hit.nx;
        const ty = hit.y + hit.ny;
        const tz = hit.z + hit.nz;
        const camBackward = cameraBackwardVec();
        const selectedItem = store.player?.hotbar?.[store.player.selectedHotbar ?? 0];
        const initFacing = placementFacing(selectedItem, hit.face, camBackward);
        facingDrag = { tx, ty, tz, face: hit.face, startX: e.clientX, startY: e.clientY, facing: initFacing };
        activeMouseButton = e.button;
        setGhostForTarget(tx, ty, tz, hit.face, initFacing);
        facingArrow.position.set(tx + 0.5, ty + 0.55, tz + 0.5);
        showFacingArrows();
        applyFacing(initFacing);
        dom.style.cursor = 'default';
        return;
      }

      // RTS command: Alt + right-click ground/block walks the real entity there via server A*.
      // Plain right-click always stays placement/use; no avatar selection step is required.
      if (matchesMouseBinding(e, mb.mouseMovePlayer) && e.target === dom && store.playerControlMode !== 'firstPerson') {
        e.preventDefault();
        suppressUseClick = true;
        const hit = raycastVoxel(e.clientX, e.clientY);
        if (hit) {
          void store.moveControlledPlayerTo({ x: hit.x + hit.nx, y: hit.y + hit.ny, z: hit.z + hit.nz });
        }
        return;
      }

      // Right-click long-press detection for Create ScrollValueBehaviour floating parameter popup
      if (matchesMouseBinding(e, mb.mouseUseOrPlace) && e.target === dom) {
        // If clicking on a mob, skip Create scroll hold so short right-click interacts with the mob
        if (raycastMob(e.clientX, e.clientY) !== null) {
          return;
        }
        const hit = raycastVoxel(e.clientX, e.clientY);
        if (hit) {
          cancelRightHold();
          const startX = e.clientX;
          const startY = e.clientY;
          const btn = e.button;
          const rh: RightHoldState = {
            button: btn,
            pointerId: e.pointerId,
            hit,
            startX,
            startY,
            active: false,
            timer: window.setTimeout(() => {
              if (rightHold !== rh) return;
              void store.getCreateScroll(hit.x, hit.y, hit.z).then((items) => {
                if (rightHold !== rh || items.length === 0) return;
                const domRect = renderer.domElement.getBoundingClientRect();
                const layout = computeCreateValueBoardLayout(
                  items[0],
                  items[0].value,
                  useGameStore.getState().vanillaGuiScale,
                  startX,
                  startY,
                  { left: domRect.left, top: domRect.top, width: domRect.width, height: domRect.height },
                );
                rh.active = true;
                rh.items = items;
                rh.activeIdx = 0;
                rh.startVal = items[0].value;
                rh.curVal = items[0].value;
                rh.boardLayout = layout;
                rh.virtualX = layout.left + layout.initCursorLocalX * layout.effectiveScale;
                rh.virtualY = layout.top + layout.initCursorLocalY * layout.effectiveScale;
                rh.cursorOffsetX = rh.virtualX - lastX;
                rh.cursorOffsetY = rh.virtualY - lastY;
                try {
                  renderer.domElement.setPointerCapture(rh.pointerId);
                } catch {}
                rh.pointerLocked = false;
                createScrollOverlayStore.set({
                  x: layout.left,
                  y: layout.top,
                  items,
                  activeIdx: 0,
                  curVal: items[0].value,
                  boardLayout: layout,
                  pointerLocked: false,
                });
              });
            }, 260),
            items: [],
            activeIdx: 0,
            startVal: 0,
            curVal: 0,
            dirty: false,
            lastSendTs: 0,
            lastSoundTs: 0,
            boardLayout: null,
            virtualX: startX,
            virtualY: startY,
            cursorOffsetX: 0,
            cursorOffsetY: 0,
            pointerLocked: false,
          };
          rightHold = rh;
        }
        return;
      }

      // Customizable Break / Pickup drop / Attack mob
      if (matchesMouseBinding(e, mb.mouseBreak) && e.target === dom) {
        const dropHit = raycastDrop(e.clientX, e.clientY);
        if (dropHit) {
          void store.pickupItem(dropHit.entityId);
          return;
        }
        const mobHitId = raycastMob(e.clientX, e.clientY);
        if (mobHitId !== null) {
          const mobInst = state.mobInstances.get(mobHitId);
          mobInst?.flashHurt();
          const mp = mobInst?.mob;
          soundManager.playEvent('minecraft:entity.player.attack.strong', {
            volume: 0.65,
            ...(mp ? { position: { x: mp.x, y: mp.y, z: mp.z } } : {}),
          });
          void store.attackEntity(mobHitId);
          return;
        }
        const hit = raycastVoxel(e.clientX, e.clientY);
        if (!hit) return;
        activeBreakButton = e.button;
        lastUnbreakableKey = '';
        const useUltimine = ultimineEnabledRef.current;

        if (store.player?.creative) {
          void breakInCreative(hit, useUltimine);
          return;
        }

        // Survival mode: start immediately from local knowledge (instant-break set / inspect cache);
        // the inspect RPC only refines the duration afterwards.
        cancelMining();
        startSurvivalMining(hit, useUltimine);
        return;
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      if (touchUiEnabled && e.pointerType === 'touch') return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;

      // First-person mouse look: pointer-locked movement drives the local camera immediately.
      // Alt+middle drag also works as a fallback when pointer lock is unavailable.
      if (useGameStore.getState().playerControlMode === 'firstPerson') {
        if (document.pointerLockElement === dom) {
          const sens = 0.15;
          controlRef.pred.yaw = normalizeYaw(controlRef.pred.yaw + (e.movementX || 0) * sens);
          controlRef.pred.pitch = clampPitch(controlRef.pred.pitch + (e.movementY || 0) * sens);
        } else if (midAction === 'rotate') {
          controlRef.pred.yaw = normalizeYaw(controlRef.pred.yaw + dx * 0.22);
          controlRef.pred.pitch = clampPitch(controlRef.pred.pitch + dy * 0.22);
        }
      }

      if (rightHold?.active) {
        const curItem = rightHold.items[rightHold.activeIdx];
        if (curItem) {
          let nextVal: number;
          const L = rightHold.boardLayout;
          if (L && useGameStore.getState().uiRenderMode === 'vanilla') {
            const rawX = e.clientX + rightHold.cursorOffsetX;
            const clampedX = Math.max(L.barLeftScreen, Math.min(L.barRightScreen, rawX));
            if (rawX !== clampedX) rightHold.cursorOffsetX = clampedX - e.clientX;
            const rawY = e.clientY + rightHold.cursorOffsetY;
            const clampedY = Math.max(L.barTopScreen, Math.min(L.barBottomScreen, rawY));
            if (rawY !== clampedY) rightHold.cursorOffsetY = clampedY - e.clientY;
            rightHold.virtualX = clampedX;
            rightHold.virtualY = clampedY;
            const localX = (rightHold.virtualX - L.left) / L.effectiveScale;
            const localY = (rightHold.virtualY - L.top) / L.effectiveScale;
            nextVal = localCoordToValue(L, curItem, localX, localY);
          } else if (curItem.min < 0 && curItem.max > 0) {
            // Signed range (e.g. Creative Motor): |value| = speed, sign = rotation direction
            const maxMag = Math.max(1, curItem.max);
            const startMag = Math.max(1, Math.abs(rightHold.startVal));
            const pxPerUnit = maxMag <= 16 ? 24 : maxMag <= 64 ? 6 : 2.2;
            const deltaMag = Math.round((e.clientX - rightHold.startX) / pxPerUnit);
            const nextMag = Math.max(1, Math.min(maxMag, startMag + deltaMag));
            const startRow = rightHold.startVal < 0 ? 0 : 1;
            const dy = e.clientY - rightHold.startY;
            const row = dy < -14 ? 0 : dy > 14 ? 1 : startRow;
            nextVal = row === 0 ? -nextMag : nextMag;
          } else {
            const span = Math.max(1, curItem.max - curItem.min);
            const pxPerUnit = span <= 16 ? 24 : span <= 64 ? 6 : 2.2;
            const deltaVal = Math.round((e.clientX - rightHold.startX) / pxPerUnit);
            nextVal = Math.max(curItem.min, Math.min(curItem.max, rightHold.startVal + deltaVal));
          }
          if (nextVal !== rightHold.curVal) {
            rightHold.curVal = nextVal;
            rightHold.dirty = true;
            playCreateSliderTick(rightHold, curItem, nextVal);
            const rhSnap = rightHold;
            createScrollOverlayStore.update((prev) => (prev ? { ...prev, curVal: nextVal } : prev));
            const now = performance.now();
            if (now - rhSnap.lastSendTs > 120) {
              rhSnap.lastSendTs = now;
              void useGameStore
                .getState()
                .setCreateScroll(rhSnap.hit.x, rhSnap.hit.y, rhSnap.hit.z, curItem.index, nextVal)
                .then((updated) => {
                  if (!updated || rightHold !== rhSnap) return;
                  rhSnap.items = rhSnap.items.map((it) => (it.index === updated.index ? updated : it));
                  createScrollOverlayStore.update((prev) => (prev ? { ...prev, items: rhSnap.items } : prev));
                });
            }
          }
        }
        return;
      }

      if (standalonePickDown && Math.hypot(e.clientX - standalonePickDown.startX, e.clientY - standalonePickDown.startY) > 5) {
        standalonePickDown = null;
      }

      if (midAction) {
        midMovedPx += Math.hypot(dx, dy);
        if (useGameStore.getState().playerControlMode === 'firstPerson') {
          return;
        }
        if (midAction === 'rotate' && midMovedPx > 3) {
          goalSpherical.theta -= dx * 0.007;
          goalSpherical.phi = Math.max(0.18, Math.min(Math.PI * 0.49, goalSpherical.phi - dy * 0.007));
        } else if (midAction === 'vpan' && midMovedPx > 3) {
          const panSpeed = goalSpherical.radius * 0.00145;
          goalTarget.y += dy * panSpeed;
        } else if (midAction === 'pan' && midMovedPx > 3) {
          const panSpeed = goalSpherical.radius * 0.00145;
          const forward = new THREE.Vector3(-Math.sin(goalSpherical.theta), 0, -Math.cos(goalSpherical.theta));
          const right = new THREE.Vector3(Math.cos(goalSpherical.theta), 0, -Math.sin(goalSpherical.theta));
          goalTarget.addScaledVector(right, -dx * panSpeed);
          goalTarget.addScaledVector(forward, dy * panSpeed);
          lastPanInputAt = performance.now();
          panDirty = true;
        }
        return;
      }

      if (facingDrag) {
        if (e.target === dom) {
          showFacingArrows();
          const arrowFacing = raycastFacingArrow(e.clientX, e.clientY);
          dom.style.cursor = arrowFacing ? 'pointer' : 'default';
          if (arrowFacing) {
            if (arrowFacing !== facingDrag.facing) applyFacing(arrowFacing);
            return;
          }
        }
        const totalDx = e.clientX - facingDrag.startX;
        const totalDy = e.clientY - facingDrag.startY;
        if (Math.hypot(totalDx, totalDy) > 10) {
          let nextFacing: BlockFace;
          if (e.ctrlKey && Math.abs(totalDy) > Math.abs(totalDx)) {
            nextFacing = totalDy < 0 ? 'up' : 'down';
          } else {
            const forward = new THREE.Vector3(-Math.sin(goalSpherical.theta), 0, -Math.cos(goalSpherical.theta));
            const right = new THREE.Vector3(Math.cos(goalSpherical.theta), 0, -Math.sin(goalSpherical.theta));
            const dragWorld = new THREE.Vector3()
              .addScaledVector(right, totalDx)
              .addScaledVector(forward, -totalDy);
            nextFacing = vecToHorizontalFacing(dragWorld);
          }
          if (nextFacing !== facingDrag.facing) {
            applyFacing(nextFacing);
          }
        }
        return;
      }

      if (e.target !== dom) {
        clearHover();
        return;
      }

      const dropHit = raycastDrop(e.clientX, e.clientY);
      if (dropHit) {
        dom.style.cursor = 'pointer';
        hoverBox.visible = false;
        applyGhostRequest(null);
        updateHoveredMob(null);
        const dKey = `d:${dropHit.entityId}`;
        if (dKey !== lastHoverKey) {
          lastHoverKey = dKey;
          useGameStore.getState().setHoverPos({ x: dropHit.x, y: dropHit.y, z: dropHit.z });
        }
        return;
      }

      const mobHitId = raycastMob(e.clientX, e.clientY);
      if (mobHitId !== null) {
        dom.style.cursor = 'pointer';
        hoverBox.visible = false;
        applyGhostRequest(null);
        clearUltimineOutlines();
        updateHoveredMob(mobHitId, e.clientX, e.clientY);
        if (lastInspectKey) {
          lastInspectKey = '';
          useGameStore.getState().clearJade();
        }
        const inst = state.mobInstances.get(mobHitId);
        const mKey = `m:${mobHitId}`;
        if (inst && mKey !== lastHoverKey) {
          lastHoverKey = mKey;
          useGameStore.getState().setHoverPos({ x: inst.mob.x, y: inst.mob.y, z: inst.mob.z });
        }
        return;
      }
      if (hoveredMobId !== null) {
        updateHoveredMob(null);
      }
      dom.style.cursor = 'default';

      const hit = raycastVoxel(e.clientX, e.clientY);
      if (!hit) {
        clearHover();
        return;
      }

      lastHoverVoxel = {
        x: hit.x,
        y: hit.y,
        z: hit.z,
        face: hit.face,
        hit: hit.point ? { x: hit.point.x - hit.x, y: hit.point.y - hit.y, z: hit.point.z - hit.z } : undefined,
        ...(hit.partSide ? { partSide: hit.partSide } : {}),
        ...(hit.partItemId ? { partItemId: hit.partItemId } : {}),
      };
      updateHoverBoxForHit(hit, hit.partSide ? '#7ce8ff' : '#64d9ff');

      setGhostFromHit(hit);

      const key = `${hit.x},${hit.y},${hit.z}`;
      const partKey = `${key}|${hit.partSide ?? ''}|${hit.partItemId ?? ''}`;
      if (key !== lastHoverKey) {
        lastHoverKey = key;
        useGameStore.getState().setHoverPos({ x: hit.x + 0.5, y: hit.y + 1, z: hit.z + 0.5 });
      }
      if (partKey !== lastHoverPartKey) {
        lastHoverPartKey = partKey;
        useGameStore.getState().setHoverPart(
          hit.partItemId || hit.partSide
            ? { x: hit.x, y: hit.y, z: hit.z, ...(hit.partSide ? { side: hit.partSide } : {}), ...(hit.partItemId ? { itemId: hit.partItemId } : {}) }
            : null,
        );
      }
      if (mining && (mining.x !== hit.x || mining.y !== hit.y || mining.z !== hit.z)) {
        // Cursor moved onto another block: reset progress there (vanilla behaviour) and keep
        // mining while the break button is still held.
        cancelMining();
        if (activeBreakButton !== null) startSurvivalMining(hit, ultimineEnabledRef.current);
      } else if (!mining && activeBreakButton !== null && key !== lastUnbreakableKey) {
        const st = useGameStore.getState();
        if (st.player && !st.player.creative && !st.chatOpen) startSurvivalMining(hit, ultimineEnabledRef.current);
      }
      const now = performance.now();
      if (key !== lastInspectKey && now - lastInspectTs > 60) {
        lastInspectKey = key;
        lastInspectTs = now;
        void useGameStore.getState().inspectBlock(hit.x, hit.y, hit.z);
      }
      if (ultimineEnabledRef.current) {
        requestUltiminePreview(hit);
      } else if (ultimineGroup.children.length > 0) {
        clearUltimineOutlines();
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      if (touchUiEnabled && e.pointerType === 'touch') return;
      const store = useGameStore.getState();
      const mb = store.mouseBindings;

      // Finish camera pan/rotate; only trigger Pick Block on an unambiguous short click on the same voxel
      if (midAction && e.button === activeMouseButton) {
        const wasClick = midMovedPx < 5;
        const holdMs = performance.now() - midDownAt;
        const dist = Math.hypot(e.clientX - midDownStartX, e.clientY - midDownStartY);
        const recentWheel = midWheelDuringPress || (performance.now() - lastWheelAt < 300);
        const canPick =
          midDownOnDom &&
          e.target === dom &&
          midDownMatchedPick &&
          matchesMouseBinding(e, mb.mousePick) &&
          !recentWheel &&
          midMovedPx < 4 &&
          dist < 4 &&
          holdMs < 220;
        const downKey = midDownHitKey;
        midAction = null;
        activeMouseButton = null;
        midDownOnDom = false;
        midDownMatchedPick = false;
        midDownHitKey = null;
        midWheelDuringPress = false;
        if (canPick && downKey) {
          const hit = raycastVoxel(e.clientX, e.clientY);
          if (hit && `${hit.x},${hit.y},${hit.z}` === downKey) {
            const hitLocal = hit.point ? { x: hit.point.x - hit.x, y: hit.point.y - hit.y, z: hit.point.z - hit.z } : undefined;
            void store.pickBlockAt(hit.x, hit.y, hit.z, {
              face: hit.face,
              ...(hitLocal ? { hit: hitLocal } : {}),
              ...(hit.partSide ? { partSide: hit.partSide } : {}),
              ...(hit.partItemId ? { partItemId: hit.partItemId } : {}),
            });
          }
        } else if (wasClick && e.target === dom && matchesMouseBinding(e, mb.mouseUseOrPlace)) {
          const hit = raycastVoxel(e.clientX, e.clientY);
          if (hit) {
            const camBackward = cameraBackwardVec();
            const selectedItem = store.player?.hotbar?.[store.player.selectedHotbar ?? 0];
            const facing = placementFacing(selectedItem, hit.face, camBackward);
            const hitLocal = hit.point ? { x: hit.point.x - hit.x, y: hit.point.y - hit.y, z: hit.point.z - hit.z } : undefined;
            void store.smartRightClick(hit.x, hit.y, hit.z, hit.nx, hit.ny, hit.nz, hit.face, facing, {
              ...(hitLocal ? { hit: hitLocal } : {}),
              ...(hit.partSide ? { partSide: hit.partSide } : {}),
              ...(e.shiftKey ? { shift: true } : {}),
              look: { x: raycaster.ray.direction.x, y: raycaster.ray.direction.y, z: raycaster.ray.direction.z },
            });
          }
        }
        return;
      }

      // Guarded standalone Pick Block binding (requires matching pointerdown, no wheel/drag, same voxel)
      if (standalonePickDown && e.button === standalonePickDown.button) {
        const sp = standalonePickDown;
        standalonePickDown = null;
        const recentWheel = midWheelDuringPress || (performance.now() - lastWheelAt < 300);
        midWheelDuringPress = false;
        const dist = Math.hypot(e.clientX - sp.startX, e.clientY - sp.startY);
        const holdMs = performance.now() - sp.downAt;
        if (
          e.target === dom &&
          !recentWheel &&
          dist < 5 &&
          holdMs < 350 &&
          sp.hitKey
        ) {
          const hit =
            store.playerControlMode === 'firstPerson' && document.pointerLockElement === dom
              ? (() => {
                  const rect = dom.getBoundingClientRect();
                  return raycastVoxel(rect.left + rect.width * 0.5, rect.top + rect.height * 0.5);
                })()
              : raycastVoxel(e.clientX, e.clientY);
          if (hit && `${hit.x},${hit.y},${hit.z}` === sp.hitKey) {
            const hitLocal = hit.point ? { x: hit.point.x - hit.x, y: hit.point.y - hit.y, z: hit.point.z - hit.z } : undefined;
            void store.pickBlockAt(hit.x, hit.y, hit.z, {
              face: hit.face,
              ...(hitLocal ? { hit: hitLocal } : {}),
              ...(hit.partSide ? { partSide: hit.partSide } : {}),
              ...(hit.partItemId ? { partItemId: hit.partItemId } : {}),
            });
          }
        }
        return;
      }

      // Finish facing-drag directional placement
      if (facingDrag && e.button === activeMouseButton) {
        const { tx, ty, tz, face, facing } = facingDrag;
        endFacingDrag();
        activeMouseButton = null;
        dom.style.cursor = 'default';
        applyGhostRequest(null);
        void store.placeBlock(tx, ty, tz, face, facing, true);
        return;
      }

      // Release right-click: if Create scroll popup was active, commit final value and dismiss immediately!
      if (rightHold && e.button === rightHold.button) {
        const rh = rightHold;
        cancelRightHold();
        if (rh.active) {
          const curItem = rh.items[rh.activeIdx];
          if (curItem && rh.dirty) {
            void store.setCreateScroll(rh.hit.x, rh.hit.y, rh.hit.z, curItem.index, rh.curVal);
            soundManager.playEvent('create:confirm_2', {
              volume: 0.45,
              position: { x: rh.hit.x + 0.5, y: rh.hit.y + 0.5, z: rh.hit.z + 0.5 },
            });
          }
          return;
        }
      }

      if (suppressUseClick && e.button === 2) {
        suppressUseClick = false;
        return;
      }

      // Plain Use / Place (directional blocks face toward the player just like vanilla MC)
      if (matchesMouseBinding(e, mb.mouseUseOrPlace) && e.target === dom) {
        if (suppressUseClick) {
          suppressUseClick = false;
          return;
        }
        const mobHitId = raycastMob(e.clientX, e.clientY);
        if (mobHitId !== null) {
          void store.interactEntity(mobHitId);
          return;
        }
        const hit = raycastVoxel(e.clientX, e.clientY);
        if (hit) {
          const camBackward = cameraBackwardVec();
          const selectedItem = store.player?.hotbar?.[store.player.selectedHotbar ?? 0];
          const facing = placementFacing(selectedItem, hit.face, camBackward);
          const hitLocal = hit.point ? { x: hit.point.x - hit.x, y: hit.point.y - hit.y, z: hit.point.z - hit.z } : undefined;
          void store.smartRightClick(hit.x, hit.y, hit.z, hit.nx, hit.ny, hit.nz, hit.face, facing, {
            ...(hitLocal ? { hit: hitLocal } : {}),
            ...(hit.partSide ? { partSide: hit.partSide } : {}),
            ...(e.shiftKey ? { shift: true } : {}),
            look: { x: raycaster.ray.direction.x, y: raycaster.ray.direction.y, z: raycaster.ray.direction.z },
          });
        } else {
          void store.useHeldItem({ ...(e.shiftKey ? { shift: true } : {}) });
        }
        return;
      }

      // Release break button cancels any in-progress survival mining
      if (e.button === activeBreakButton || e.button === mb.mouseBreak.button) {
        activeBreakButton = null;
        cancelMining();
      }
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      lastWheelAt = performance.now();
      if (midAction || standalonePickDown) midWheelDuringPress = true;
      if (useGameStore.getState().playerControlMode === 'firstPerson') return;
      if (rightHold?.active) {
        const curItem = rightHold.items[rightHold.activeIdx];
        if (curItem) {
          const step = e.shiftKey ? 16 : 1;
          let nextVal: number;
          if (curItem.min < 0 && curItem.max > 0) {
            const maxMag = Math.max(1, curItem.max);
            const mag = Math.max(1, Math.min(maxMag, Math.abs(rightHold.curVal) - Math.sign(e.deltaY) * step));
            const flip = e.ctrlKey || e.metaKey;
            const sign = (rightHold.curVal < 0 ? -1 : 1) * (flip ? -1 : 1);
            nextVal = sign * mag;
          } else {
            nextVal = Math.max(curItem.min, Math.min(curItem.max, rightHold.curVal - Math.sign(e.deltaY) * step));
          }
          if (nextVal !== rightHold.curVal) {
            rightHold.curVal = nextVal;
            rightHold.startVal = nextVal;
            rightHold.startX = lastX;
            rightHold.startY = lastY;
            rightHold.dirty = true;
            if (rightHold.boardLayout) {
              const c = valueToLocalCoord(rightHold.boardLayout, curItem, nextVal);
              rightHold.virtualX = rightHold.boardLayout.left + c.x * rightHold.boardLayout.effectiveScale;
              rightHold.virtualY = rightHold.boardLayout.top + c.y * rightHold.boardLayout.effectiveScale;
              rightHold.cursorOffsetX = rightHold.virtualX - lastX;
              rightHold.cursorOffsetY = rightHold.virtualY - lastY;
            }
            playCreateSliderTick(rightHold, curItem, nextVal);
            const rhSnap = rightHold;
            createScrollOverlayStore.update((prev) => (prev ? { ...prev, curVal: nextVal } : prev));
            void useGameStore
              .getState()
              .setCreateScroll(rhSnap.hit.x, rhSnap.hit.y, rhSnap.hit.z, curItem.index, nextVal)
              .then((updated) => {
                if (!updated || rightHold !== rhSnap) return;
                rhSnap.items = rhSnap.items.map((it) => (it.index === updated.index ? updated : it));
                createScrollOverlayStore.update((prev) => (prev ? { ...prev, items: rhSnap.items } : prev));
              });
          }
        }
        return;
      }
      goalSpherical.radius = Math.max(5, Math.min(130, goalSpherical.radius * (1 + Math.sign(e.deltaY) * 0.1)));
    };

    const onAuxClick = (e: MouseEvent) => {
      if (e.button === 1) e.preventDefault();
    };
    const onContext = (e: MouseEvent) => e.preventDefault();

    const dom = renderer.domElement;
    const lockMouse = () => {
      try {
        const result = dom.requestPointerLock?.() as unknown as Promise<void> | undefined;
        if (result && typeof result.catch === 'function') result.catch(() => {});
      } catch {}
    };
    const onPointerLockChange = () => {
      const locked = document.pointerLockElement === dom;
      useGameStore.getState().setPointerLocked(locked);
      if (!locked && useGameStore.getState().playerControlMode === 'firstPerson') {
        // Esc / Alt-Tab released the mouse: stop moving and cancel held actions; the HUD then
        // shows "click to resume". Pressing V (or Esc again) exits first person.
        pressedKeys.clear();
        activeBreakButton = null;
        cancelMining();
        cancelRightHold();
        controlRef.pred.vx = 0;
        controlRef.pred.vz = 0;
        controlRef.lastInputSig = '';
      }
    };
    const onPointerLockError = () => {
      useGameStore.getState().setPointerLocked(false);
      if (useGameStore.getState().playerControlMode === 'firstPerson') {
        useGameStore.getState().pushToast('info', '鼠标锁定失败：点击画面继续控制视角，或按 V 退出第一视角');
      }
    };

    // Mobile touch gestures. Left-hand mode buttons live in MobileTouchControls; the right hand
    // drives the canvas. Every touch pointer is tracked separately so a held button never leaks
    // into a world break/place action.
    const TOUCH_DRAG_SLOP = 9;
    const TOUCH_LONG_PRESS_MS = 380;
    const TOUCH_PLACE_HOLD_MS = 320;
    const touchWorld = new Map<number, TouchWorldPoint>();
    const touchIgnored = new Set<number>();
    let touchGesture: TouchGestureState | null = null;
    let touchHeldMode: MobileTouchMode | null = null;
    let touchObserveLatched = false;
    let touchFacingActive = false;
    let resetTouchInteraction: (() => void) | null = null;

    type TouchHighlightTone = 'default' | 'place' | 'break' | 'ultimine';
    const TOUCH_HIGHLIGHT_COLORS: Record<TouchHighlightTone, string> = {
      default: '#64d9ff',
      place: '#6ee7a8',
      break: '#ff7a6e',
      ultimine: '#ffbe50',
    };
    const highlightToneForMode = (mode: MobileTouchMode | null): TouchHighlightTone =>
      mode === 'place' ? 'place' : mode === 'break' ? 'break' : mode === 'ultimine' ? 'ultimine' : 'default';

    const clearTouchHover = () => {
      hoverBox.visible = false;
      if (lastInspectKey) {
        lastInspectKey = '';
        useGameStore.getState().clearJade();
      }
      if (lastHoverKey || lastHoverPartKey) {
        lastHoverKey = '';
        lastHoverPartKey = '';
        lastHoverVoxel = null;
        useGameStore.getState().setHoverPos(null);
        useGameStore.getState().setHoverPart(null);
      }
    };

    const hideTouchHighlight = () => {
      touchHighlightFill.visible = false;
      touchHighlightEdges.visible = false;
      clearTouchHover();
    };

    /** Touch equivalent of mouse hover: thin selection box + Jade top HUD for the finger target. */
    const updateTouchHover = (x: number, y: number, tone: TouchHighlightTone) => {
      const hit = raycastVoxel(x, y);
      if (!hit) {
        clearTouchHover();
        return null;
      }
      lastHoverVoxel = {
        x: hit.x,
        y: hit.y,
        z: hit.z,
        face: hit.face,
        hit: hit.point ? { x: hit.point.x - hit.x, y: hit.point.y - hit.y, z: hit.point.z - hit.z } : undefined,
        ...(hit.partSide ? { partSide: hit.partSide } : {}),
        ...(hit.partItemId ? { partItemId: hit.partItemId } : {}),
      };
      updateHoverBoxForHit(hit, TOUCH_HIGHLIGHT_COLORS[tone]);
      const key = `${hit.x},${hit.y},${hit.z}`;
      const partKey = `${key}|${hit.partSide ?? ''}|${hit.partItemId ?? ''}`;
      if (key !== lastHoverKey) {
        lastHoverKey = key;
        useGameStore.getState().setHoverPos({ x: hit.x + 0.5, y: hit.y + 1, z: hit.z + 0.5 });
      }
      if (partKey !== lastHoverPartKey) {
        lastHoverPartKey = partKey;
        useGameStore.getState().setHoverPart(
          hit.partItemId || hit.partSide
            ? { x: hit.x, y: hit.y, z: hit.z, ...(hit.partSide ? { side: hit.partSide } : {}), ...(hit.partItemId ? { itemId: hit.partItemId } : {}) }
            : null,
        );
      }
      const now = performance.now();
      if (key !== lastInspectKey && now - lastInspectTs > 60) {
        lastInspectKey = key;
        lastInspectTs = now;
        void useGameStore.getState().inspectBlock(hit.x, hit.y, hit.z);
      }
      return hit;
    };

    const showTouchHighlight = (hit: { x: number; y: number; z: number; boxes?: LocalBox[] } | null, tone: TouchHighlightTone) => {
      if (!hit) {
        hideTouchHighlight();
        return;
      }
      const color = TOUCH_HIGHLIGHT_COLORS[tone];
      let minX = 0, minY = 0, minZ = 0, maxX = 1, maxY = 1, maxZ = 1;
      if (hit.boxes && hit.boxes.length > 0) {
        minX = Infinity; minY = Infinity; minZ = Infinity;
        maxX = -Infinity; maxY = -Infinity; maxZ = -Infinity;
        for (const b of hit.boxes) {
          if (b[0] < minX) minX = b[0];
          if (b[1] < minY) minY = b[1];
          if (b[2] < minZ) minZ = b[2];
          if (b[3] > maxX) maxX = b[3];
          if (b[4] > maxY) maxY = b[4];
          if (b[5] > maxZ) maxZ = b[5];
        }
      }
      const sx = Math.max(0.05, maxX - minX);
      const sy = Math.max(0.05, maxY - minY);
      const sz = Math.max(0.05, maxZ - minZ);
      const px = hit.x + (minX + maxX) * 0.5;
      const py = hit.y + (minY + maxY) * 0.5;
      const pz = hit.z + (minZ + maxZ) * 0.5;
      touchHighlightFill.position.set(px, py, pz);
      touchHighlightFill.scale.set(sx, sy, sz);
      touchHighlightEdges.position.set(px, py, pz);
      touchHighlightEdges.scale.set(sx, sy, sz);
      const fillMat = touchHighlightFill.material as THREE.MeshBasicMaterial;
      fillMat.color.set(color);
      fillMat.opacity = tone === 'default' ? 0.2 : 0.26;
      (touchHighlightEdges.material as THREE.LineBasicMaterial).color.set(color);
      touchHighlightFill.visible = true;
      touchHighlightEdges.visible = true;
    };

    const refreshTouchHighlightAt = (x: number, y: number, mode: MobileTouchMode | null) => {
      if (mode === 'rotate' || mode === 'pan') {
        hideTouchHighlight();
        return;
      }
      const tone = highlightToneForMode(mode);
      const hit = raycastVoxel(x, y);
      showTouchHighlight(hit, tone);
      updateTouchHover(x, y, tone);
    };

    const effectiveTouchMode = (): MobileTouchMode | null =>
      touchHeldMode ?? (touchObserveLatched ? 'observe' : null);

    const abortTouchGesture = (opts?: { ignorePointers?: boolean }) => {
      const g = touchGesture;
      if (g && g.longPressTimer !== null) {
        window.clearTimeout(g.longPressTimer);
        g.longPressTimer = null;
      }
      touchGesture = null;
      hideTouchHighlight();
      touchBreakSeq++;
      if (touchFacingActive) {
        touchFacingActive = false;
        setFacingHudTouch(false);
        if (facingDrag) endFacingDrag();
        applyGhostRequest(null);
      }
      if (activeBreakButton === 'touch') {
        activeBreakButton = null;
        cancelMining();
      }
      if (opts?.ignorePointers) {
        for (const id of touchWorld.keys()) touchIgnored.add(id);
      }
    };

    const startTouchBreakAt = (x: number, y: number, forceUltimine = false): boolean => {
      const st = useGameStore.getState();
      if (!st.enteredWorld || !st.player || st.chatOpen) return false;
      const hit = raycastVoxel(x, y);
      if (!hit) {
        hideTouchHighlight();
        return false;
      }
      const useUltimine = forceUltimine || ultimineEnabledRef.current;
      const breakTone: TouchHighlightTone = useUltimine ? 'ultimine' : 'break';
      showTouchHighlight(hit, breakTone);
      updateTouchHover(x, y, breakTone);
      const breakSeq = ++touchBreakSeq;
      if (touchGesture?.kind === 'single') touchGesture.actionKey = miningKeyOf(hit);
      activeBreakButton = 'touch';
      lastX = x;
      lastY = y;
      lastUnbreakableKey = '';
      cancelMining();
      if (st.player.creative) {
        void breakInCreative(hit, useUltimine).then((broken) => {
          if (broken.length > 0 && breakSeq === touchBreakSeq && activeBreakButton === 'touch') {
            scheduleAutoContinue();
          }
        });
        return true;
      }
      startSurvivalMining(hit, useUltimine);
      return true;
    };

    const attackTouchMob = (mobHitId: number) => {
      const st = useGameStore.getState();
      const mobInst = state.mobInstances.get(mobHitId);
      mobInst?.flashHurt();
      const mp = mobInst?.mob;
      soundManager.playEvent('minecraft:entity.player.attack.strong', {
        volume: 0.65,
        ...(mp ? { position: { x: mp.x, y: mp.y, z: mp.z } } : {}),
      });
      void st.attackEntity(mobHitId);
    };

    const performTouchUseOnly = (x: number, y: number) => {
      const st = useGameStore.getState();
      if (!st.enteredWorld || st.chatOpen) return;
      const dropHit = raycastDrop(x, y);
      if (dropHit) {
        void st.pickupItem(dropHit.entityId);
        return;
      }
      const mobHitId = raycastMob(x, y);
      if (mobHitId !== null) {
        void st.interactEntity(mobHitId);
        return;
      }
      const hit = raycastVoxel(x, y);
      if (!hit) {
        void st.useHeldItem();
        return;
      }
      const hitLocal = hit.point ? { x: hit.point.x - hit.x, y: hit.point.y - hit.y, z: hit.point.z - hit.z } : undefined;
      void st.useBlock(hit.x, hit.y, hit.z, hit.face, false, {
        ...(hitLocal ? { hit: hitLocal } : {}),
        ...(hit.partSide ? { partSide: hit.partSide } : {}),
        look: { x: raycaster.ray.direction.x, y: raycaster.ray.direction.y, z: raycaster.ray.direction.z },
      });
    };

    const performBedrockTap = (x: number, y: number) => {
      const st = useGameStore.getState();
      if (!st.enteredWorld || st.chatOpen) return;
      const dropHit = raycastDrop(x, y);
      if (dropHit) {
        void st.pickupItem(dropHit.entityId);
        return;
      }
      const mobHitId = raycastMob(x, y);
      if (mobHitId !== null) {
        void st.interactEntity(mobHitId);
        return;
      }
      const hit = raycastVoxel(x, y);
      if (!hit) {
        void st.useHeldItem();
        return;
      }
      const camBackward = cameraBackwardVec();
      const selectedItem = st.player?.hotbar?.[st.player.selectedHotbar ?? 0];
      const facing = placementFacing(selectedItem, hit.face, camBackward);
      const heldId = heldItemIdOf(st.player);
      const heldIsBlock = Boolean(heldId && isBlockDropItem(heldId, st.itemMap.get(heldId)?.isBlock));
      const blockId = st.world ? getBlockIdAt(st.world, hit.x, hit.y, hit.z) : null;
      const hasBlockEntity = Boolean(st.world?.blockEntities?.[`${hit.x},${hit.y},${hit.z}`]);
      const interactive =
        isLikelyInteractiveBlockId(blockId) ||
        hasBlockEntity ||
        Boolean(blockId && /^(?:create|ae2|fluxnetworks):/.test(blockId));
      // Bedrock touch: tapping plain terrain with a block in hand places it directly. Interactive
      // blocks still take priority so chests / machines stay usable while holding building blocks.
      if (heldIsBlock && !interactive) {
        void st.placeBlock(hit.x + hit.nx, hit.y + hit.ny, hit.z + hit.nz, hit.face, facing);
        return;
      }
      const hitLocal = hit.point ? { x: hit.point.x - hit.x, y: hit.point.y - hit.y, z: hit.point.z - hit.z } : undefined;
      void st.smartRightClick(hit.x, hit.y, hit.z, hit.nx, hit.ny, hit.nz, hit.face, facing, {
        ...(hitLocal ? { hit: hitLocal } : {}),
        ...(hit.partSide ? { partSide: hit.partSide } : {}),
        look: { x: raycaster.ray.direction.x, y: raycaster.ray.direction.y, z: raycaster.ray.direction.z },
      });
    };

    const performTouchPlaceOnce = (x: number, y: number) => {
      const st = useGameStore.getState();
      if (!st.enteredWorld || !st.player || st.chatOpen) return;
      const heldId = heldItemIdOf(st.player);
      if (!heldId || !isBlockDropItem(heldId, st.itemMap.get(heldId)?.isBlock)) {
        st.pushToast('info', '请先在快捷栏选择要放置的方块');
        return;
      }
      const hit = raycastVoxel(x, y);
      if (!hit) return;
      const tx = hit.x + hit.nx;
      const ty = hit.y + hit.ny;
      const tz = hit.z + hit.nz;
      const auth = st.authInfo;
      if (!canEditWorldAt(auth, tx, tz, st.world?.dimension)) {
        st.pushToast('info', worldEditDeniedMessage(auth));
        return;
      }
      const camBackward = cameraBackwardVec();
      const selectedItem = st.player.hotbar?.[st.player.selectedHotbar ?? 0];
      const facing = placementFacing(selectedItem, hit.face, camBackward);
      void st.placeBlock(tx, ty, tz, hit.face, facing);
    };

    const startTouchPlaceDirection = (g: TouchGestureState) => {
      if (g.facingActive || touchGesture !== g) return;
      const st = useGameStore.getState();
      if (!st.enteredWorld || !st.player || st.chatOpen) return;
      const heldId = heldItemIdOf(st.player);
      if (!heldId || !isBlockDropItem(heldId, st.itemMap.get(heldId)?.isBlock)) return;
      const hit = raycastVoxel(g.lastX, g.lastY);
      if (!hit) return;
      if (facingDrag) endFacingDrag();
      const camBackward = cameraBackwardVec();
      const selectedItem = st.player.hotbar?.[st.player.selectedHotbar ?? 0];
      const initFacing = placementFacing(selectedItem, hit.face, camBackward);
      const tx = hit.x + hit.nx;
      const ty = hit.y + hit.ny;
      const tz = hit.z + hit.nz;
      facingDrag = { tx, ty, tz, face: hit.face, startX: g.lastX, startY: g.lastY, facing: initFacing };
      g.facingActive = true;
      touchFacingActive = true;
      setFacingHudTouch(true);
      setGhostForTarget(tx, ty, tz, hit.face, initFacing);
      facingArrow.position.set(tx + 0.5, ty + 0.55, tz + 0.5);
      showFacingArrows();
      applyFacing(initFacing);
      dom.style.cursor = 'default';
    };

    const updateTouchPlaceFacing = (x: number, y: number) => {
      if (!touchFacingActive || !facingDrag) return;
      showFacingArrows();
      const arrowFacing = raycastFacingArrow(x, y);
      if (arrowFacing) {
        if (arrowFacing !== facingDrag.facing) applyFacing(arrowFacing);
        return;
      }
      const totalDx = x - facingDrag.startX;
      const totalDy = y - facingDrag.startY;
      if (Math.hypot(totalDx, totalDy) <= 10) return;
      const forward = new THREE.Vector3(-Math.sin(goalSpherical.theta), 0, -Math.cos(goalSpherical.theta));
      const right = new THREE.Vector3(Math.cos(goalSpherical.theta), 0, -Math.sin(goalSpherical.theta));
      const dragWorld = new THREE.Vector3().addScaledVector(right, totalDx).addScaledVector(forward, -totalDy);
      const nextFacing = vecToHorizontalFacing(dragWorld);
      if (nextFacing !== facingDrag.facing) applyFacing(nextFacing);
    };

    const updateTouchBreakTarget = (g: TouchGestureState, x: number, y: number) => {
      const hit = raycastVoxel(x, y);
      if (!hit) {
        hideTouchHighlight();
        if (g.actionKey !== null) {
          touchBreakSeq++;
          g.actionKey = null;
          lastX = x;
          lastY = y;
          cancelMining();
        }
        return;
      }
      lastX = x;
      lastY = y;
      const breakTone: TouchHighlightTone =
        g.mode === 'ultimine' || (g.mode === null && ultimineEnabledRef.current) ? 'ultimine' : 'break';
      showTouchHighlight(hit, breakTone);
      updateTouchHover(x, y, breakTone);
      if (miningKeyOf(hit) === g.actionKey) return;
      startTouchBreakAt(x, y, g.mode === 'ultimine');
    };

    const suppressTouchGesture = (): TouchGestureState => ({
      kind: 'suppress',
      pointerId: -1,
      mode: null,
      startX: 0,
      startY: 0,
      lastX: 0,
      lastY: 0,
      moved: false,
      moving: false,
      longPressTimer: null,
      longPressTriggered: false,
      actionKey: null,
      facingActive: false,
      pinchIds: null,
      pinchStartDist: 1,
      pinchStartRadius: goalSpherical.radius,
      pinchLastMidX: 0,
      pinchLastMidY: 0,
      pinchLastAngle: 0,
    });

    const beginTouchPinch = () => {
      const ids = Array.from(touchWorld.keys()).filter((id) => !touchIgnored.has(id));
      if (ids.length < 2) return;
      const [a, b] = ids;
      const pa = touchWorld.get(a)!;
      const pb = touchWorld.get(b)!;
      abortTouchGesture();
      touchGesture = {
        kind: 'pinch',
        pointerId: -1,
        mode: null,
        startX: 0,
        startY: 0,
        lastX: 0,
        lastY: 0,
        moved: true,
        moving: false,
        longPressTimer: null,
        longPressTriggered: false,
        actionKey: null,
        facingActive: false,
        pinchIds: [a, b],
        pinchStartDist: Math.max(1, Math.hypot(pa.x - pb.x, pa.y - pb.y)),
        pinchStartRadius: goalSpherical.radius,
        pinchLastMidX: (pa.x + pb.x) / 2,
        pinchLastMidY: (pa.y + pb.y) / 2,
        pinchLastAngle: Math.atan2(pb.y - pa.y, pb.x - pa.x),
      };
    };

    const beginSingleTouch = (id: number, x: number, y: number) => {
      const st = useGameStore.getState();
      if (!st.enteredWorld || !st.player || st.chatOpen) {
        touchIgnored.add(id);
        touchGesture = suppressTouchGesture();
        return;
      }
      const mode = effectiveTouchMode();
      const g: TouchGestureState = {
        kind: 'single',
        pointerId: id,
        mode,
        startX: x,
        startY: y,
        lastX: x,
        lastY: y,
        moved: false,
        moving: false,
        longPressTimer: null,
        longPressTriggered: false,
        actionKey: null,
        facingActive: false,
        pinchIds: null,
        pinchStartDist: 1,
        pinchStartRadius: goalSpherical.radius,
        pinchLastMidX: 0,
        pinchLastMidY: 0,
        pinchLastAngle: 0,
      };
      touchGesture = g;
      hideTouchHighlight();

      if (mode === 'break' || mode === 'ultimine') {
        const dropHit = raycastDrop(x, y);
        if (dropHit) {
          void st.pickupItem(dropHit.entityId);
          return;
        }
        const mobHitId = raycastMob(x, y);
        if (mobHitId !== null) {
          attackTouchMob(mobHitId);
          return;
        }
        startTouchBreakAt(x, y, mode === 'ultimine');
        return;
      }
      if (mode === 'place') {
        refreshTouchHighlightAt(x, y, mode);
        g.longPressTimer = window.setTimeout(() => {
          g.longPressTimer = null;
          if (touchGesture !== g || g.moved || g.kind !== 'single' || !touchWorld.has(g.pointerId)) return;
          if (effectiveTouchMode() !== 'place') return;
          startTouchPlaceDirection(g);
        }, TOUCH_PLACE_HOLD_MS);
        return;
      }
      if (mode === null) {
        const dropHit = raycastDrop(x, y);
        const mobHitId = raycastMob(x, y);
        if (!dropHit && mobHitId === null && raycastVoxel(x, y)) {
          refreshTouchHighlightAt(x, y, mode);
          g.longPressTimer = window.setTimeout(() => {
            g.longPressTimer = null;
            if (touchGesture !== g || g.moved || g.kind !== 'single' || !touchWorld.has(g.pointerId)) return;
            if (effectiveTouchMode() !== null) return;
            const cur = useGameStore.getState();
            if (!cur.enteredWorld || !cur.player || cur.chatOpen) return;
            g.longPressTriggered = startTouchBreakAt(g.startX, g.startY);
          }, TOUCH_LONG_PRESS_MS);
        }
        return;
      }
      if (mode === 'observe') refreshTouchHighlightAt(x, y, mode);
    };

    const onTouchPointerDown = (e: PointerEvent) => {
      if (!touchUiEnabled || e.pointerType !== 'touch') return;
      e.preventDefault();
      const id = e.pointerId;
      touchWorld.set(id, { x: e.clientX, y: e.clientY });
      if (touchGesture && (touchGesture.kind === 'pinch' || touchGesture.kind === 'suppress')) {
        touchIgnored.add(id);
        return;
      }
      if (touchGesture) {
        beginTouchPinch();
        return;
      }
      beginSingleTouch(id, e.clientX, e.clientY);
    };

    const onTouchPointerMove = (e: PointerEvent) => {
      if (!touchUiEnabled || e.pointerType !== 'touch') return;
      const p = touchWorld.get(e.pointerId);
      if (!p) return;
      p.x = e.clientX;
      p.y = e.clientY;
      if (touchIgnored.has(e.pointerId)) return;
      const g = touchGesture;
      if (!g || g.kind === 'suppress') return;

      if (g.kind === 'pinch') {
        if (!g.pinchIds) return;
        const pa = touchWorld.get(g.pinchIds[0]);
        const pb = touchWorld.get(g.pinchIds[1]);
        if (!pa || !pb) return;
        if (e.cancelable) e.preventDefault();
        const dist = Math.max(1, Math.hypot(pa.x - pb.x, pa.y - pb.y));
        goalSpherical.radius = Math.max(5, Math.min(130, g.pinchStartRadius * (g.pinchStartDist / dist)));
        // Midpoint travel pans independently of the distance change, so pinch-zoom and two-finger
        // drag can happen together in one gesture without the fingers fighting each other.
        const midX = (pa.x + pb.x) / 2;
        const midY = (pa.y + pb.y) / 2;
        const dx = midX - g.pinchLastMidX;
        const dy = midY - g.pinchLastMidY;
        g.pinchLastMidX = midX;
        g.pinchLastMidY = midY;
        // Twist: the line between fingers changing angle orbits the camera around goalTarget,
        // which is the view center (never around the finger midpoint or world origin).
        const angle = Math.atan2(pb.y - pa.y, pb.x - pa.x);
        let deltaAngle = angle - g.pinchLastAngle;
        while (deltaAngle > Math.PI) deltaAngle -= Math.PI * 2;
        while (deltaAngle < -Math.PI) deltaAngle += Math.PI * 2;
        g.pinchLastAngle = angle;
        if (deltaAngle !== 0) {
          // Match the on-screen twist direction: clockwise fingers rotate the view clockwise.
          goalSpherical.theta += deltaAngle;
        }
        if (dx !== 0 || dy !== 0) {
          const panSpeed = goalSpherical.radius * 0.00145;
          const forward = new THREE.Vector3(-Math.sin(goalSpherical.theta), 0, -Math.cos(goalSpherical.theta));
          const right = new THREE.Vector3(Math.cos(goalSpherical.theta), 0, -Math.sin(goalSpherical.theta));
          goalTarget.addScaledVector(right, -dx * panSpeed);
          goalTarget.addScaledVector(forward, dy * panSpeed);
          lastPanInputAt = performance.now();
          panDirty = true;
        }
        return;
      }
      if (g.pointerId !== e.pointerId) return;
      if (e.cancelable) e.preventDefault();

      // Break / place buttons never move the camera. The finger itself is the cursor: break
      // retargets whatever block lies under it, while place only edits the facing preview.
      if (g.mode === 'break' || g.mode === 'ultimine') {
        g.lastX = e.clientX;
        g.lastY = e.clientY;
        updateTouchBreakTarget(g, e.clientX, e.clientY);
        return;
      }
      if (g.mode === 'place') {
        g.lastX = e.clientX;
        g.lastY = e.clientY;
        if (g.facingActive) {
          g.moved = true;
          updateTouchPlaceFacing(e.clientX, e.clientY);
          return;
        }
        refreshTouchHighlightAt(e.clientX, e.clientY, 'place');
        if (!g.moved && Math.hypot(e.clientX - g.startX, e.clientY - g.startY) > TOUCH_DRAG_SLOP) {
          g.moved = true;
          if (g.longPressTimer !== null) {
            window.clearTimeout(g.longPressTimer);
            g.longPressTimer = null;
          }
        }
        return;
      }

      if (g.longPressTriggered) {
        // Bedrock long-press mining: once the long press has started mining, the same finger
        // becomes a block cursor. Dragging retargets other blocks and keeps breaking; it must
        // never orbit the camera. (Moving before the long press fires still rotates normally.)
        g.moved = true;
        g.moving = true;
        g.lastX = e.clientX;
        g.lastY = e.clientY;
        updateTouchBreakTarget(g, e.clientX, e.clientY);
        return;
      }

      if (!g.moved) {
        if (Math.hypot(e.clientX - g.startX, e.clientY - g.startY) <= TOUCH_DRAG_SLOP) return;
        g.moved = true;
        hideTouchHighlight();
        g.lastX = g.startX;
        g.lastY = g.startY;
        if (g.longPressTimer !== null) {
          window.clearTimeout(g.longPressTimer);
          g.longPressTimer = null;
        }
      }
      const dx = e.clientX - g.lastX;
      const dy = e.clientY - g.lastY;
      g.lastX = e.clientX;
      g.lastY = e.clientY;

      if (g.mode === 'lift') {
        // Lift/lower: slide up to raise the camera target on Y, slide down to lower it.
        const panSpeed = goalSpherical.radius * 0.00145;
        goalTarget.y = Math.max(-64, Math.min(320, goalTarget.y - dy * panSpeed));
        lastPanInputAt = performance.now();
      } else if (g.mode === 'pan') {
        const panSpeed = goalSpherical.radius * 0.00145;
        const forward = new THREE.Vector3(-Math.sin(goalSpherical.theta), 0, -Math.cos(goalSpherical.theta));
        const right = new THREE.Vector3(Math.cos(goalSpherical.theta), 0, -Math.sin(goalSpherical.theta));
        goalTarget.addScaledVector(right, -dx * panSpeed);
        goalTarget.addScaledVector(forward, dy * panSpeed);
        lastPanInputAt = performance.now();
        panDirty = true;
      } else {
        goalSpherical.theta -= dx * 0.007;
        goalSpherical.phi = Math.max(0.18, Math.min(Math.PI * 0.49, goalSpherical.phi - dy * 0.007));
      }

    };

    const onTouchPointerUp = (e: PointerEvent, cancelled: boolean) => {
      if (!touchUiEnabled || e.pointerType !== 'touch') return;
      const id = e.pointerId;
      if (!touchWorld.has(id)) {
        touchIgnored.delete(id);
        return;
      }
      touchWorld.delete(id);
      touchIgnored.delete(id);
      const g = touchGesture;
      if (!g) return;

      if (g.kind === 'suppress') {
        if (touchWorld.size === 0) touchGesture = null;
        return;
      }
      if (g.kind === 'pinch') {
        const other = g.pinchIds?.find((pid) => pid !== id);
        abortTouchGesture();
        if (other !== undefined && touchWorld.has(other)) touchIgnored.add(other);
        touchGesture = touchWorld.size > 0 ? suppressTouchGesture() : null;
        return;
      }
      if (g.pointerId !== id) return;

      const wasMoved = g.moved;
      const wasLongPress = g.longPressTriggered;
      const mode = g.mode;
      const sx = g.startX;
      const sy = g.startY;
      let facingPlacement: { tx: number; ty: number; tz: number; face: BlockFace; facing: BlockFace } | null = null;
      if (mode === 'place' && g.facingActive && facingDrag) {
        facingPlacement = {
          tx: facingDrag.tx,
          ty: facingDrag.ty,
          tz: facingDrag.tz,
          face: facingDrag.face,
          facing: facingDrag.facing,
        };
        touchFacingActive = false;
        setFacingHudTouch(false);
        endFacingDrag();
        applyGhostRequest(null);
      }
      abortTouchGesture();
      if (cancelled) return;
      if (mode === 'place') {
        if (facingPlacement) {
          void useGameStore
            .getState()
            .placeBlock(facingPlacement.tx, facingPlacement.ty, facingPlacement.tz, facingPlacement.face, facingPlacement.facing, true);
          return;
        }
        if (!wasMoved && !wasLongPress) performTouchPlaceOnce(sx, sy);
        return;
      }
      if (wasMoved || wasLongPress) return;
      if (mode === 'observe') performTouchUseOnly(sx, sy);
      else if (mode === null) performBedrockTap(sx, sy);
    };

    const onTouchPointerUpEvent = (e: PointerEvent) => onTouchPointerUp(e, false);
    const onTouchPointerCancelEvent = (e: PointerEvent) => onTouchPointerUp(e, true);

    const touchBridge: MobileTouchControlBridge = {
      press: (mode) => {
        abortTouchGesture({ ignorePointers: true });
        touchHeldMode = mode;
      },
      release: (mode) => {
        if (touchHeldMode !== mode) return;
        abortTouchGesture({ ignorePointers: true });
        touchHeldMode = null;
      },
      setObserveLatched: (latched) => {
        abortTouchGesture({ ignorePointers: true });
        touchObserveLatched = latched;
      },
      orbitBy: (dx, dy) => {
        // Dragging a held 放置/破坏 button orbits around goalTarget, i.e. the view center.
        goalSpherical.theta -= dx * 0.007;
        goalSpherical.phi = Math.max(0.18, Math.min(Math.PI * 0.49, goalSpherical.phi - dy * 0.007));
      },
    };
    resetTouchInteraction = () => {
      abortTouchGesture();
      touchWorld.clear();
      touchIgnored.clear();
      touchHeldMode = null;
    };
    if (touchUiEnabled) {
      touchBridgeRef.current = touchBridge;
      dom.addEventListener('pointerdown', onTouchPointerDown);
      window.addEventListener('pointermove', onTouchPointerMove, { passive: false });
      window.addEventListener('pointerup', onTouchPointerUpEvent);
      window.addEventListener('pointercancel', onTouchPointerCancelEvent);
    }

    dom.addEventListener('pointerdown', onPointerDown);
    dom.addEventListener('pointerleave', clearHover);
    dom.addEventListener('auxclick', onAuxClick);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('keydown', onWasdDown);
    window.addEventListener('keyup', onWasdUp);
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('focus', onWindowFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);
    dom.addEventListener('wheel', onWheel, { passive: false });
    dom.addEventListener('contextmenu', onContext);
    document.addEventListener('pointerlockchange', onPointerLockChange);
    document.addEventListener('pointerlockerror', onPointerLockError);
    const offPlayerMoved = gatewayClient.onEvent((event, payload) => {
      if (event !== 'player.moved' || !payload) return;
      reconcileControlState(payload as PlayerControlState);
    });

    const resizeObserver = new ResizeObserver(() => {
      const w = el.clientWidth;
      const h = Math.max(1, el.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    resizeObserver.observe(el);

    // First-person crosshair targeting: refreshes hover box / Jade / mining target from the screen
    // center every ~50 ms so looking around or strafing updates the aimed block without mouse move.
    const updateFirstPersonAim = () => {
      const hit = raycastVoxel(0, 0);
      if (!hit) {
        hoverBox.visible = false;
        applyGhostRequest(null);
        if (lastInspectKey) {
          lastInspectKey = '';
          useGameStore.getState().clearJade();
        }
        if (lastHoverKey || lastHoverPartKey) {
          lastHoverKey = '';
          lastHoverPartKey = '';
          lastHoverVoxel = null;
          useGameStore.getState().setHoverPos(null);
          useGameStore.getState().setHoverPart(null);
        }
        return;
      }
      lastHoverVoxel = {
        x: hit.x,
        y: hit.y,
        z: hit.z,
        face: hit.face,
        hit: hit.point ? { x: hit.point.x - hit.x, y: hit.point.y - hit.y, z: hit.point.z - hit.z } : undefined,
        ...(hit.partSide ? { partSide: hit.partSide } : {}),
        ...(hit.partItemId ? { partItemId: hit.partItemId } : {}),
      };
      updateHoverBoxForHit(hit, hit.partSide ? '#7ce8ff' : '#64d9ff');
      setGhostFromHit(hit);
      const key = `${hit.x},${hit.y},${hit.z}`;
      const partKey = `${key}|${hit.partSide ?? ''}|${hit.partItemId ?? ''}`;
      if (key !== lastHoverKey) {
        lastHoverKey = key;
        useGameStore.getState().setHoverPos({ x: hit.x + 0.5, y: hit.y + 1, z: hit.z + 0.5 });
      }
      if (partKey !== lastHoverPartKey) {
        lastHoverPartKey = partKey;
        useGameStore.getState().setHoverPart(
          hit.partItemId || hit.partSide
            ? { x: hit.x, y: hit.y, z: hit.z, ...(hit.partSide ? { side: hit.partSide } : {}), ...(hit.partItemId ? { itemId: hit.partItemId } : {}) }
            : null,
        );
      }
      if (mining && (mining.x !== hit.x || mining.y !== hit.y || mining.z !== hit.z)) {
        cancelMining();
        if (activeBreakButton !== null) startSurvivalMining(hit, ultimineEnabledRef.current);
      } else if (!mining && activeBreakButton !== null && key !== lastUnbreakableKey) {
        const st = useGameStore.getState();
        if (st.player && !st.player.creative && !st.chatOpen) startSurvivalMining(hit, ultimineEnabledRef.current);
      }
      const now = performance.now();
      if (key !== lastInspectKey && now - lastInspectTs > 60) {
        lastInspectKey = key;
        lastInspectTs = now;
        void useGameStore.getState().inspectBlock(hit.x, hit.y, hit.z);
      }
      if (ultimineEnabledRef.current) {
        requestUltiminePreview(hit);
      } else if (ultimineGroup.children.length > 0) {
        clearUltimineOutlines();
      }
    };

    let raf = 0;
    let lastFrameTime = performance.now();
    const renderLoop = (t: number) => {
      raf = requestAnimationFrame(renderLoop);
      const frameStore = useGameStore.getState();
      // Placement ghost depends on the held item, predicted state and loaded model shards/atlas:
      // rebuild it whenever any of those change (hotbar switch, model shard finished loading, ...).
      if (ghostRequest) {
        const ghostEnv = `${ghostEnabledRef.current ? 1 : 0}|${heldItemIdOf(frameStore.player) ?? ''}|${frameStore.assetVersion}|${state.atlasTexture?.uuid ?? ''}|${clientAssets.blockModels?.models.length ?? 0}`;
        if (ghostEnv !== ghostLastEnv) {
          ghostLastEnv = ghostEnv;
          applyGhostRequest(ghostRequest);
        }
      }
      // Background FPS cap: while the tab is hidden or the window unfocused, skip whole frames
      // (panning, animation stepping, camera sync and rendering) until the target interval elapses.
      // backgroundFps === 0 keeps the original uncapped behaviour. lastFrameTime only advances on
      // frames that actually run, and dt is clamped to 0.05s, so resuming never jumps.
      if (pageHidden || !windowFocused) {
        const bgFps = frameStore.backgroundFps;
        if (bgFps > 0) {
          if (lastBgRenderTs !== 0 && t - lastBgRenderTs < 1000 / bgFps - 0.5) return;
          lastBgRenderTs = t;
        } else {
          lastBgRenderTs = 0;
        }
      } else {
        lastBgRenderTs = 0;
      }
      const dt = Math.min(0.05, Math.max(0.001, (t - lastFrameTime) * 0.001));
      lastFrameTime = t;

      // --- Web player entity control: mode transitions, first-person prediction & camera follow ---
      const pcMode = frameStore.playerControlMode;
      if (pcMode !== controlRef.mode) {
        const prevMode = controlRef.mode;
        controlRef.mode = pcMode;
        if (pcMode === 'firstPerson') {
          if (prevMode !== 'firstPerson') {
            controlRef.orbitBefore = { radius: goalSpherical.radius, theta: goalSpherical.theta, phi: goalSpherical.phi };
            const ownUuid = frameStore.player?.uuid ?? '';
            const ownAvatar = frameStore.onlinePlayers.find((pl) => pl.uuid === ownUuid);
            const srv = controlRef.server;
            const useServer = srv.controlling && srv.uuid === ownUuid;
            const sx = useServer ? srv.x : ownAvatar?.x ?? frameStore.player?.position.x ?? target.x;
            const sy = useServer ? srv.y : ownAvatar?.y ?? frameStore.player?.position.y ?? target.y;
            const sz = useServer ? srv.z : ownAvatar?.z ?? frameStore.player?.position.z ?? target.z;
            const look = useServer
              ? { yaw: srv.yaw, pitch: srv.pitch }
              : ownAvatar
                ? { yaw: ownAvatar.yaw, pitch: ownAvatar.pitch }
                : { yaw: 0, pitch: 0 };
            controlRef.pred = {
              x: sx, y: sy, z: sz,
              vx: 0, vy: 0, vz: 0,
              yaw: normalizeYaw(look.yaw),
              pitch: clampPitch(look.pitch),
              onGround: true,
              sneaking: false,
              inWater: false,
            };
            controlRef.history.clear();
            controlRef.seq = 0;
            controlRef.lastAckedSeq = -1;
            controlRef.tickAccum = 0;
            controlRef.stepDistAccum = 0;
            controlRef.prevOnGround = true;
            controlRef.prevVy = 0;
            controlRef.prevFootX = sx;
            controlRef.prevFootZ = sz;
            controlRef.lastInputSig = '';
            controlRef.lastInputSentAt = 0;
            controlRef.lastAimUpdate = 0;
            controlRef.collider = null;
            controlRef.colliderBlocks = null;
            controlRef.colliderPalette = null;
            goalTarget.set(sx, sy + 1.2, sz);
            target.copy(goalTarget);
            panDirty = true;
            lastPanInputAt = performance.now();
          }
        } else if (pcMode === 'off') {
          if (prevMode === 'firstPerson') restoreOrbitBehindPrediction();
          controlRef.history.clear();
          controlRef.lastAckedSeq = -1;
          controlRef.lastInputSig = '';
          if (document.pointerLockElement === dom) {
            try { document.exitPointerLock?.(); } catch {}
          }
        }
      }

      if (controlRef.mode === 'firstPerson') {
        const p = controlRef.pred;
        // When the browser releases pointer lock (Esc / UI panel), gameplay input pauses until the
        // player clicks the canvas again; gravity still settles locally.
        const fpLocked = document.pointerLockElement === dom;
        // Arrow keys rotate the view as a fallback / accessibility option.
        const turnSpeed = 110 * dt;
        if (fpLocked && pressedKeys.has('arrowleft')) p.yaw = normalizeYaw(p.yaw - turnSpeed);
        if (fpLocked && pressedKeys.has('arrowright')) p.yaw = normalizeYaw(p.yaw + turnSpeed);
        if (fpLocked && pressedKeys.has('arrowup')) p.pitch = clampPitch(p.pitch - turnSpeed * 0.75);
        if (fpLocked && pressedKeys.has('arrowdown')) p.pitch = clampPitch(p.pitch + turnSpeed * 0.75);

        const kb = frameStore.keybindings;
        const keyDown = (name: string) => fpLocked && name !== '' && pressedKeys.has(name.toLowerCase());
        const forward = (keyDown(kb.panForward) ? 1 : 0) - (keyDown(kb.panBackward) ? 1 : 0);
        const strafe = (keyDown(kb.panRight) ? 1 : 0) - (keyDown(kb.panLeft) ? 1 : 0);
        const input: ControlInputState = {
          forward,
          strafe,
          jump: fpLocked && pressedKeys.has(' '),
          sneak: fpLocked && pressedKeys.has('shift'),
          sprint: fpLocked && pressedKeys.has('control'),
        };
        const worldNow = frameStore.world;
        if (worldNow && (controlRef.collider === null || controlRef.colliderBlocks !== worldNow.blocks || controlRef.colliderPalette !== worldNow.palette)) {
          controlRef.collider = createVoxelCollider(worldNow);
          controlRef.colliderBlocks = worldNow.blocks;
          controlRef.colliderPalette = worldNow.palette;
        }
        if (controlRef.collider) {
          controlRef.tickAccum += dt;
          let guard = 0;
          while (controlRef.tickAccum >= 0.05 && guard++ < 3) {
            controlRef.tickAccum -= 0.05;
            const prevOnGround = p.onGround;
            const prevVy = p.vy;
            const prevX = p.x;
            const prevZ = p.z;
            stepPlayerPhysics(controlRef.collider, p, input);
            // First-person footsteps & landing sounds based on the block directly underfoot
            if (worldNow && frameStore.enteredWorld) {
              const bx = Math.floor(p.x);
              const by = Math.floor(p.y - 0.08);
              const bz = Math.floor(p.z);
              const lx = bx - worldNow.origin.x;
              const ly = by - worldNow.origin.y;
              const lz = bz - worldNow.origin.z;
              const [wsx, wsy, wsz] = worldNow.size;
              const groundId =
                lx >= 0 && lx < wsx && ly >= 0 && ly < wsy && lz >= 0 && lz < wsz
                  ? worldNow.palette[worldNow.blocks[lx + wsx * (lz + wsz * ly)]]?.id ?? 'minecraft:stone'
                  : 'minecraft:stone';
              if (!prevOnGround && p.onGround && prevVy < -0.22) {
                controlRef.stepDistAccum = 0;
                soundManager.playFootstepSound(groundId, {
                  volume: Math.min(0.45, 0.22 + Math.abs(prevVy) * 0.25),
                  pitch: 0.78,
                });
              } else if (p.onGround && !p.sneaking) {
                const moved = Math.hypot(p.x - prevX, p.z - prevZ);
                if (moved > 0.005) {
                  controlRef.stepDistAccum += moved;
                  const stride = input.sprint ? 1.55 : 1.85;
                  if (controlRef.stepDistAccum >= stride) {
                    controlRef.stepDistAccum -= stride;
                    soundManager.playFootstepSound(groundId, {
                      volume: input.sprint ? 0.26 : 0.18,
                      pitch: input.sprint ? 1.04 : 0.94,
                    });
                  }
                }
              }
            }
            controlRef.prevOnGround = p.onGround;
            controlRef.prevVy = p.vy;
            controlRef.prevFootX = p.x;
            controlRef.prevFootZ = p.z;
            controlRef.seq++;
            controlRef.history.set(controlRef.seq, { x: p.x, y: p.y, z: p.z });
            if (controlRef.history.size > 160) {
              const oldest = controlRef.history.keys().next().value;
              if (typeof oldest === 'number') controlRef.history.delete(oldest);
            }
            // Send immediately when keys/look change; otherwise a 4 Hz heartbeat keeps the
            // server input fresh without spamming 20 packets per second while standing still.
            const yawRounded = Math.round(p.yaw * 100) / 100;
            const pitchRounded = Math.round(p.pitch * 100) / 100;
            const sig = `${forward}|${strafe}|${input.jump ? 1 : 0}|${input.sneak ? 1 : 0}|${input.sprint ? 1 : 0}|${yawRounded}|${pitchRounded}`;
            const nowInput = performance.now();
            if (sig !== controlRef.lastInputSig || nowInput - controlRef.lastInputSentAt >= 250) {
              controlRef.lastInputSig = sig;
              controlRef.lastInputSentAt = nowInput;
              void gatewayClient
                .call('player.input', {
                  seq: controlRef.seq,
                  forward,
                  strafe,
                  jump: input.jump,
                  sneak: input.sneak,
                  sprint: input.sprint,
                  yaw: yawRounded,
                  pitch: pitchRounded,
                })
                .catch(() => {});
            }
          }
        }
        // Keep the orbit target co-located with the predicted player for recenter/autosave/audio.
        goalTarget.set(p.x, p.y + 1.2, p.z);
        target.copy(goalTarget);
        panDirty = true;
        lastPanInputAt = performance.now();
      }

      // Camera panning via the rebindable panForward/panBackward/panLeft/panRight keybindings
      if (controlRef.mode === 'off' && frameStore.wasdPan && pressedKeys.size > 0) {
        const kb = frameStore.keybindings;
        const forwardKey = kb.panForward ? kb.panForward.toLowerCase() : '';
        const backwardKey = kb.panBackward ? kb.panBackward.toLowerCase() : '';
        const leftKey = kb.panLeft ? kb.panLeft.toLowerCase() : '';
        const rightKey = kb.panRight ? kb.panRight.toLowerCase() : '';
        const panForward = forwardKey !== '' && pressedKeys.has(forwardKey);
        const panBackward = backwardKey !== '' && pressedKeys.has(backwardKey);
        const panLeft = leftKey !== '' && pressedKeys.has(leftKey);
        const panRight = rightKey !== '' && pressedKeys.has(rightKey);
        if (panForward || panBackward || panLeft || panRight) {
          const speed = goalSpherical.radius * 0.85 * dt;
          const forward = new THREE.Vector3(-Math.sin(goalSpherical.theta), 0, -Math.cos(goalSpherical.theta));
          const right = new THREE.Vector3(Math.cos(goalSpherical.theta), 0, -Math.sin(goalSpherical.theta));
          if (panForward) goalTarget.addScaledVector(forward, speed);
          if (panBackward) goalTarget.addScaledVector(forward, -speed);
          if (panRight) goalTarget.addScaledVector(right, speed);
          if (panLeft) goalTarget.addScaledVector(right, -speed);
          lastPanInputAt = performance.now();
          panDirty = true;
        }
      }

      // Survival mining progress + crack stage + chip particles
      if (mining) {
        const nowMs = performance.now();
        const elapsed = nowMs - mining.startedAt;
        const pct = Math.min(1, elapsed / mining.durationMs);
        setCrackStage(Math.min(CRACK_STAGE_COUNT - 1, Math.floor(pct * CRACK_STAGE_COUNT)));
        if (nowMs - mining.lastChipAt > 140) {
          mining.lastChipAt = nowMs;
          spawnBreakParticles(mining.x, mining.y, mining.z, 2);
          const w = useGameStore.getState().world;
          if (w) {
            const [sx, sy, sz] = w.size;
            const lx = mining.x - w.origin.x, ly = mining.y - w.origin.y, lz = mining.z - w.origin.z;
            if (lx >= 0 && lx < sx && ly >= 0 && ly < sy && lz >= 0 && lz < sz) {
              const bid = w.palette[w.blocks[lx + sx * (lz + sz * ly)]]?.id ?? 'minecraft:stone';
              soundManager.playBlockSound(bid, 'hit', { position: { x: mining.x + 0.5, y: mining.y + 0.5, z: mining.z + 0.5 } });
            }
          }
        }
        // Throttle HUD state updates (~12/s) instead of re-rendering React every frame.
        if (nowMs - mining.lastHudAt >= 80 || pct >= 1) {
          mining.lastHudAt = nowMs;
          setMiningHud({
            progress: pct,
            secLeft: Math.max(0, (mining.durationMs - elapsed) / 1000),
            canHarvest: mining.canHarvest,
          });
        }
        if (pct >= 1) {
          const done = mining;
          mining = null;
          void completeMining(done);
        }
      }

      // 3D particle simulation
      for (let i = activeParticles.length - 1; i >= 0; i--) {
        const p = activeParticles[i];
        p.age += dt;
        if (p.age >= p.maxAge) {
          particlesGroup.remove(p.mesh);
          (p.mesh.material as THREE.Material).dispose();
          activeParticles.splice(i, 1);
          continue;
        }
        p.vy -= 14 * dt;
        p.mesh.position.x += p.vx * dt;
        p.mesh.position.y += p.vy * dt;
        p.mesh.position.z += p.vz * dt;
        if (p.mesh.position.y < p.groundY) {
          p.mesh.position.y = p.groundY;
          p.vy = -p.vy * 0.28;
          p.vx *= 0.65;
          p.vz *= 0.65;
        }
        p.mesh.rotation.x += dt * 4;
        p.mesh.rotation.y += dt * 5;
        const fade = 1 - p.age / p.maxAge;
        (p.mesh.material as THREE.MeshBasicMaterial).opacity = fade;
      }

      const damp = 0.24;
      if (controlRef.mode === 'firstPerson') {
        const p = controlRef.pred;
        const eye = p.sneaking ? PLAYER_SNEAK_EYE_HEIGHT : PLAYER_EYE_HEIGHT;
        const yawRad = (p.yaw * Math.PI) / 180;
        const pitchRad = (p.pitch * Math.PI) / 180;
        const cp = Math.cos(pitchRad);
        camera.position.set(p.x, p.y + eye, p.z);
        camera.lookAt(
          p.x - Math.sin(yawRad) * cp,
          p.y + eye - Math.sin(pitchRad),
          p.z + Math.cos(yawRad) * cp,
        );
        camera.updateMatrixWorld();
        target.set(p.x, p.y + 1.2, p.z);
      } else {
        target.lerp(goalTarget, damp);
        spherical.radius += (goalSpherical.radius - spherical.radius) * damp;
        spherical.theta += (goalSpherical.theta - spherical.theta) * damp;
        spherical.phi += (goalSpherical.phi - spherical.phi) * damp;
        updateCamera(false);
      }
      if (controlRef.mode === 'firstPerson' && document.pointerLockElement === dom) {
        const aimNow = performance.now();
        if (aimNow - controlRef.lastAimUpdate >= 50) {
          controlRef.lastAimUpdate = aimNow;
          updateFirstPersonAim();
        }
      }

      // Local view autosave (goal pose is what the user is steering toward, including FOV).
      // Never overwrite the saved free-camera view while first-person gameplay owns the camera.
      const viewNow = performance.now();
      if (controlRef.mode !== 'firstPerson' && viewNow - lastViewSaveTs > 650) {
        lastViewSaveTs = viewNow;
        const stNow = useGameStore.getState();
        if (stNow.enteredWorld) {
        const view: Omit<CameraViewState, 'updatedAt'> = {
          x: goalTarget.x,
          y: goalTarget.y,
          z: goalTarget.z,
          radius: goalSpherical.radius,
          theta: goalSpherical.theta,
          phi: goalSpherical.phi,
          fov: camera.fov,
          ...(stNow.world?.dimension ? { dimension: stNow.world.dimension } : {}),
        };
        const scope = stNow.activeServer || gatewayClient.getServer();
        const key = `${scope}|${view.x.toFixed(2)},${view.y.toFixed(2)},${view.z.toFixed(2)},${view.radius.toFixed(2)},${view.theta.toFixed(3)},${view.phi.toFixed(3)},${view.fov.toFixed(1)},${view.dimension ?? ''}`;
        if (key !== lastViewSaveKey) {
          lastViewSaveKey = key;
          const saved = saveLocalCameraView(scope, view);
          if (saved) useGameStore.setState({ cameraView: saved });
        }
        }
      }

      // Live camera pose for the minimap (throttled ~10 Hz, only when the pose actually changes).
      if (viewNow - lastLiveCamTs > 90) {
        lastLiveCamTs = viewNow;
        const stLive = useGameStore.getState();
        if (stLive.enteredWorld) {
          let cam: LiveCameraState;
          if (controlRef.mode === 'firstPerson') {
            const p = controlRef.pred;
            const yawRad = (p.yaw * Math.PI) / 180;
            cam = {
              x: p.x,
              y: p.y + 1.62,
              z: p.z,
              dirX: -Math.sin(yawRad),
              dirZ: Math.cos(yawRad),
              mode: 'firstPerson',
              ...(stLive.world?.dimension ? { dimension: stLive.world.dimension } : {}),
            };
          } else {
            cam = {
              x: goalTarget.x,
              y: goalTarget.y,
              z: goalTarget.z,
              dirX: -Math.sin(goalSpherical.theta),
              dirZ: -Math.cos(goalSpherical.theta),
              mode: 'orbit',
              ...(stLive.world?.dimension ? { dimension: stLive.world.dimension } : {}),
            };
          }
          const liveKey = `${cam.x.toFixed(2)},${cam.z.toFixed(2)},${cam.dirX.toFixed(3)},${cam.dirZ.toFixed(3)},${cam.mode},${cam.dimension ?? ''}`;
          if (liveKey !== lastLiveCamKey) {
            lastLiveCamKey = liveKey;
            stLive.setLiveCamera(cam);
          }
        }
      }

      // Pan the loaded world snapshot along with the camera: once the target drifts past the
      // threshold, fetch a snapshot centered on it. Debounced 350ms after the last pan input, or
      // at most once every 1.2s while continuously panning. The camera target is never moved here.
      const centerKey = frameStore.worldCenter
        ? `${frameStore.worldCenter.x},${frameStore.worldCenter.z},${frameStore.worldCenter.dimension ?? ''}`
        : '';
      if (centerKey !== lastSeenCenterKey) {
        // worldCenter moved (recenter completed, teleport, spawn, logout): re-arm on next pan input.
        lastSeenCenterKey = centerKey;
        panDirty = false;
      }
      const rwCheck = frameStore.world;
      const outOfSnapshot = rwCheck
        ? goalTarget.x < rwCheck.origin.x + 2 ||
          goalTarget.x > rwCheck.origin.x + rwCheck.size[0] - 2 ||
          goalTarget.z < rwCheck.origin.z + 2 ||
          goalTarget.z > rwCheck.origin.z + rwCheck.size[2] - 2
        : false;
      if ((panDirty || outOfSnapshot) && frameStore.world && frameStore.connected && !frameStore.loading && frameStore.enteredWorld && !recenterInFlight) {
        const rw = frameStore.world;
        const wc = frameStore.worldCenter;
        const centerMismatch = Boolean(wc?.dimension && wc.dimension !== rw.dimension);
        const nowMs = performance.now();
        if ((!centerMismatch || outOfSnapshot) && nowMs >= recenterFailBackoffUntil) {
          const cx = wc ? wc.x : rw.origin.x + rw.size[0] / 2;
          const cz = wc ? wc.z : rw.origin.z + rw.size[2] / 2;
          const radius = frameStore.worldRadius;
          // ~40% of the loaded radius (min 24 blocks), but never past the snapshot's own edge.
          const threshold = Math.min(Math.max(24, radius * 0.4), Math.max(8, radius - 4));
          const dx = goalTarget.x - cx;
          const dz = goalTarget.z - cz;
          if (outOfSnapshot || dx * dx + dz * dz >= threshold * threshold) {
            const idleMs = nowMs - lastPanInputAt;
            const sinceAttemptMs = nowMs - lastRecenterAttemptAt;
            if (outOfSnapshot || idleMs >= 350 || sinceAttemptMs >= 1200) {
              const reqX = Math.floor(goalTarget.x);
              const reqZ = Math.floor(goalTarget.z);
              const beforeVersion = frameStore.worldVersion;
              lastRecenterAttemptAt = nowMs;
              recenterInFlight = true;
              void frameStore
                .recenterWorld(reqX, reqZ, wc?.dimension ?? rw.dimension)
                .then(() => {
                  const after = useGameStore.getState();
                  const succeeded =
                    after.worldVersion > beforeVersion &&
                    after.worldCenter !== null &&
                    Math.abs(after.worldCenter.x - reqX) <= 1 &&
                    Math.abs(after.worldCenter.z - reqZ) <= 1;
                  recenterInFlight = false;
                  lastRecenterAttemptAt = performance.now();
                  if (!succeeded) recenterFailBackoffUntil = performance.now() + 4000;
                })
                .catch(() => {
                  recenterInFlight = false;
                  lastRecenterAttemptAt = performance.now();
                  recenterFailBackoffUntil = performance.now() + 4000;
                });
            }
          }
        }
      }

      const sec = t * 0.001;
      for (const child of state.dropsGroup.children) {
        const itemMesh = child.userData.itemMesh as THREE.Object3D | undefined;
        const baseY = child.userData.baseY as number | undefined;
        const phase = (child.userData.phase as number | undefined) ?? 0;
        if (itemMesh && baseY !== undefined) {
          itemMesh.position.y = baseY + Math.sin(sec * 2.6 + phase) * 0.1;
          itemMesh.rotation.y = sec * 1.4 + phase;
        }
      }
      for (const child of state.displayItemGroup.children) {
        const itemMesh = child.userData.itemMesh as THREE.Object3D | undefined;
        const baseY = child.userData.baseY as number | undefined;
        const phase = (child.userData.phase as number | undefined) ?? 0;
        const bob = (child.userData.bob as number | undefined) ?? 0;
        const spin = (child.userData.spin as number | undefined) ?? 1;
        if (itemMesh && baseY !== undefined) {
          child.position.y = baseY + (bob ? Math.sin(sec * 2.6 + phase) * bob : 0);
          itemMesh.rotation.y = sec * spin + phase;
        }
      }
      // Smoothly interpolate & animate persistent 3D MC client player avatars
      for (const avatar of state.playerAvatars.values()) {
        avatar.tick(dt);
      }
      // Smoothly interpolate mob positions & yaw at full frame rate
      if (showMobsRef.current) {
        for (const inst of state.mobInstances.values()) {
          inst.tickPosition(dt);
        }
      }
      // Tick in-game moving models (Create + addons kinetic rotations, GeckoLib machine & mob animations)
      // strictly under the dedicated model animation FPS cap without affecting camera/UI/player FPS.
      const animFps = useGameStore.getState().kineticFps;
      if (state.kineticClock.getFps() !== animFps) state.kineticClock.setFps(animFps);
      const animStep = state.kineticClock.consumeStep(dt);
      if (animStep > 0) {
        for (const entry of state.geckoInstances.values()) {
          entry.instance?.tick(animStep);
        }
        if (showMobsRef.current) {
          for (const inst of state.mobInstances.values()) {
            inst.tickAnim(animStep);
          }
        }
        let stepped = 0;
        for (const entry of state.kineticInstances.values()) {
          const inst = entry.instance;
          if (!inst || !inst.needsTick()) continue;
          inst.stepAngle(animStep);
          if (++stepped >= 300) break;
        }
        for (const ins of state.inscriberInstances.values()) {
          ins.tick(animStep);
        }
        for (const mm of state.mekMachineInstances.values()) {
          mm.tick(animStep);
        }
      }

      // Throttled camera sync (tamed further in direct cross-province mode to lower PPS)
      const isDirect = gatewayClient.isDirectMode();
      const canSyncCam = !isDirect || Boolean(useGameStore.getState().authInfo?.loggedIn);
      const minInterval = isDirect ? 500 : 220;
      const moveThresh = isDirect ? 0.16 : 0.04;
      const yawThresh = isDirect ? 10 : 6;
      if (canSyncCam && controlRef.mode !== 'firstPerson' && t - lastCamSyncTs > minInterval && useGameStore.getState().connected) {
        const yawDeg = (-goalSpherical.theta * 180) / Math.PI;
        const pitchDeg = ((goalSpherical.phi - Math.PI * 0.5) * 180) / Math.PI;
        const moved = Number.isFinite(lastCamSyncPos.x) ? lastCamSyncPos.distanceToSquared(target) : Infinity;
        const turned = Number.isFinite(lastCamSyncYaw) ? Math.abs(yawDeg - lastCamSyncYaw) : Infinity;
        if (moved > moveThresh || turned > yawThresh) {
          lastCamSyncTs = t;
          lastCamSyncPos.copy(target);
          lastCamSyncYaw = yawDeg;
          const dim = useGameStore.getState().world?.dimension;
          void gatewayClient
            .call('world.cameraSync', {
              x: Math.round(target.x * 100) / 100,
              y: Math.round((target.y + 1.2) * 100) / 100,
              z: Math.round(target.z * 100) / 100,
              yaw: Math.round(yawDeg * 10) / 10,
              pitch: Math.round(pitchDeg * 10) / 10,
              radius: Math.round(goalSpherical.radius * 100) / 100,
              fov: Math.round(camera.fov * 10) / 10,
              ...(dim ? { dimension: dim } : {}),
            })
            .catch(() => {});
        }
      }

      // Feed the audio listener with the camera pose (right + forward vectors) so positional SFX
      // pan left/right and damp behind-the-head frequencies accurately in both orbit and first-person.
      {
        const m = camera.matrixWorld.elements;
        soundManager.setListener(
          { x: camera.position.x, y: camera.position.y, z: camera.position.z },
          { x: m[0], z: m[2] },
          { x: -m[8], z: -m[10] },
        );
        if (t - lastAmbientSyncTs >= 250) {
          lastAmbientSyncTs = t;
          if (frameStore.enteredWorld && !document.hidden) {
            const isFp = controlRef.mode === 'firstPerson';
            const focusPos = isFp
              ? { x: camera.position.x, y: camera.position.y, z: camera.position.z }
              : { x: target.x, y: target.y, z: target.z };
            const maxDist = isFp ? 18 : 26;
            const zoomGain = isFp
              ? 1
              : Math.max(0.25, Math.min(1, 36 / Math.max(12, spherical.radius)));
            const loops = selectNearestAmbientLoops(
              machineSoundSourcesRef.current,
              focusPos,
              4,
              maxDist,
              zoomGain,
            );
            soundManager.syncAmbientLoops(loops);
          } else {
            soundManager.syncAmbientLoops([]);
          }
        }
      }
      updateBeltPreview(sec);
      renderer.render(scene, camera);
    };
    let lastAmbientSyncTs = 0;
    let lastCamSyncTs = 0;
    let lastViewSaveTs = 0;
    let lastViewSaveKey = '';
    let lastLiveCamTs = 0;
    let lastLiveCamKey = '';
    const lastCamSyncPos = new THREE.Vector3(NaN, NaN, NaN);
    let lastCamSyncYaw = NaN;
    raf = requestAnimationFrame(renderLoop);

    return () => {
      cancelAnimationFrame(raf);
      resizeObserver.disconnect();
      dom.removeEventListener('pointerdown', onPointerDown);
      dom.removeEventListener('pointerleave', clearHover);
      dom.removeEventListener('auxclick', onAuxClick);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('keydown', onWasdDown);
      window.removeEventListener('keyup', onWasdUp);
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('focus', onWindowFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      cancelRightHold();
      ghostPreview.dispose();
      soundManager.stopAllAmbientLoops();
      dom.removeEventListener('wheel', onWheel);
      dom.removeEventListener('contextmenu', onContext);
      document.removeEventListener('pointerlockchange', onPointerLockChange);
      document.removeEventListener('pointerlockerror', onPointerLockError);
      offPlayerMoved();
      if (touchUiEnabled) {
        dom.removeEventListener('pointerdown', onTouchPointerDown);
        window.removeEventListener('pointermove', onTouchPointerMove);
        window.removeEventListener('pointerup', onTouchPointerUpEvent);
        window.removeEventListener('pointercancel', onTouchPointerCancelEvent);
        abortTouchGesture();
        touchWorld.clear();
        touchIgnored.clear();
        if (touchBridgeRef.current === touchBridge) touchBridgeRef.current = null;
      }
      for (const ct of crackTextures) ct.dispose();
      crackMat.dispose();
      crackGeo.dispose();
      beltDustTex.dispose();
      beltBoxEdgesGeo.dispose();
      beltFirstBoxMat.dispose();
      beltSecondBoxMat.dispose();
      beltOriginGeo.dispose();
      beltOriginMat.dispose();
      beltPathGeo.dispose();
      beltPathMat.dispose();
      beltEdgeLineGeo.dispose();
      beltEdgeLineMat.dispose();
      facingArrowHitGeo.dispose();
      facingArrowHitMat.dispose();
      for (const p of activeParticles) (p.mesh.material as THREE.Material).dispose();
      for (const entry of state.geckoInstances.values()) {
        entry.disposed = true;
        entry.instance?.dispose();
      }
      state.geckoInstances.clear();
      for (const entry of state.kineticInstances.values()) {
        entry.disposed = true;
        entry.instance?.dispose();
      }
      state.kineticInstances.clear();
      for (const ins of state.inscriberInstances.values()) {
        ins.dispose();
      }
      state.inscriberInstances.clear();
      for (const cb of state.cableBusInstances.values()) {
        cb.dispose();
      }
      state.cableBusInstances.clear();
      for (const mm of state.mekMachineInstances.values()) {
        mm.dispose();
      }
      state.mekMachineInstances.clear();
      for (const df of state.drawerFaceInstances.values()) {
        df.dispose();
      }
      state.drawerFaceInstances.clear();
      for (const inst of state.mobInstances.values()) {
        inst.dispose();
      }
      state.mobInstances.clear();
      state.mobPickMeshes = [];
      state.kineticLabel.dispose();
      state.kineticMaterial?.dispose();
      disposeWorldBlockMeshes(state);
      renderer.dispose();
      dom.remove();
      sceneRef.current = null;
    };
  }, []);

  const centeredRef = useRef(false);

  // Immediately hide ghost box when user toggles preview off
  useEffect(() => {
    if (!showGhostPreview && sceneRef.current) {
      sceneRef.current.ghostBox.visible = false;
    }
  }, [showGhostPreview]);

  // Crack overlays use the real destroy_stage_* tiles from the block atlas; rebuild them once the
  // atlas image/index finishes loading (assetVersion bumps on every asset notification).
  useEffect(() => {
    sceneRef.current?.refreshCrackTextures();
  }, [assetVersion]);

  // Smoothly fly camera when login spawn or teleport event fires
  useEffect(() => {
    const ctx = sceneRef.current;
    if (!ctx || !cameraTargetRequest) return;
    ctx.target.set(cameraTargetRequest.x + 0.5, cameraTargetRequest.y + 0.5, cameraTargetRequest.z + 0.5);
  }, [cameraTargetRequest]);

  // Restore a saved camera view (local snapshot or server fallback) directly without any teleport RPC.
  useEffect(() => {
    const ctx = sceneRef.current;
    if (!ctx || !cameraViewRequest) return;
    const v = cameraViewRequest.view;
    ctx.target.set(v.x, v.y, v.z);
    ctx.spherical.radius = v.radius;
    ctx.spherical.theta = v.theta;
    ctx.spherical.phi = v.phi;
    ctx.camera.fov = v.fov;
    ctx.camera.updateProjectionMatrix();
    ctx.updateCamera(true);
    const st = useGameStore.getState();
    if (st.cameraFov !== v.fov) st.setCameraFov(v.fov);
  }, [cameraViewRequest]);

  useEffect(() => {
    const ctx = sceneRef.current;
    if (!ctx) return;
    ctx.camera.fov = cameraFov;
    ctx.camera.updateProjectionMatrix();
  }, [cameraFov]);

  // Persist the complete view locally so the next launch resumes here instead of teleporting to spawn.
  useEffect(() => {
    const flush = () => {
      const ctx = sceneRef.current;
      if (!ctx) return;
      const st = useGameStore.getState();
      if (!st.enteredWorld || st.playerControlMode === 'firstPerson') return;
      const view: Omit<CameraViewState, 'updatedAt'> = {
        x: ctx.target.x,
        y: ctx.target.y,
        z: ctx.target.z,
        radius: ctx.spherical.radius,
        theta: ctx.spherical.theta,
        phi: ctx.spherical.phi,
        fov: ctx.camera.fov,
        ...(st.world?.dimension ? { dimension: st.world.dimension } : {}),
      };
      saveLocalCameraView(st.activeServer || gatewayClient.getServer(), view);
    };
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, []);

  // Update standing Spectator body marker for logged-in account (hidden while driving the avatar)
  useEffect(() => {
    const ctx = sceneRef.current;
    if (!ctx) return;
    if (player?.loggedIn && playerControlMode === 'off') {
      ctx.spectatorMarker.visible = true;
      ctx.spectatorMarker.position.set(player.position.x, player.position.y, player.position.z);
    } else {
      ctx.spectatorMarker.visible = false;
    }
  }, [player?.loggedIn, player?.position.x, player?.position.y, player?.position.z, playerControlMode]);

  // Safety valve for the initial cold-start asset gate: if the asset CDN is unreachable or
  // very slow, unblock fallback rendering after 6s instead of waiting indefinitely.
  useEffect(() => {
    if (!worldAssetsPending || assetGateTimedOut) return;
    const timer = window.setTimeout(() => {
      setAssetGateTimedOut(true);
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [worldAssetsPending, assetGateTimedOut]);

  // World block meshes: rebuilt incrementally (per 16x16 chunk) only when block content or
  // mesh-relevant assets actually change. Block-entity-only world replacements (e.g. useBlock on a
  // door/chest) keep the same `blocks` reference and skip geometry work entirely.
  useEffect(() => {
    const ctx = sceneRef.current;
    if (!ctx || !world) {
      setWorldAssetsPending(false);
      return;
    }
    // Cold-start first-frame gate: before the very first mesh is built, wait for core world
    // assets (atlas + blockFaces + gecko/obj manifests + initial palette model shards) to settle
    // so we bake the accurate world in ONE pass instead of flashing wrong fallback cubes.
    if (!ctx.worldMeshMeta && !assetGateTimedOut) {
      const paletteIds = world.palette.map((p) => p.id);
      if (!clientAssets.isWorldRenderReady(paletteIds)) {
        setWorldAssetsPending(true);
        return;
      }
    }
    setWorldAssetsPending(false);
    const result = syncWorldBlockMeshes(ctx, world);
    // Only the very first full build centers the camera; recentered snapshots never move the target.
    if (result.centroid && !centeredRef.current) {
      centeredRef.current = true;
      ctx.target.copy(result.centroid);
      ctx.updateCamera();
    }
  }, [world, assetVersion, assetGateTimedOut]);

  // Keep cached active machine sound index in sync with world updates & trigger stroke one-shots
  useEffect(() => {
    const ctx = sceneRef.current;
    if (!world) {
      machineSoundSourcesRef.current = [];
      machineOneShotStateRef.current.clear();
      return;
    }
    machineSoundSourcesRef.current = scanActiveMachineSounds(world);
    if (ctx && useGameStore.getState().enteredWorld) {
      const isFp = useGameStore.getState().playerControlMode === 'firstPerson';
      const pos = isFp ? ctx.camera.position : ctx.target;
      detectMachineOneShotEvents(
        machineOneShotStateRef.current,
        world,
        { x: pos.x, y: pos.y, z: pos.z },
        isFp ? 20 : 28,
      );
    }
  }, [world, worldVersion]);

  // Sync animated/3D block-entity instances (GeckoLib, Create kinetic/OBJ, AE2 inscriber/cables).
  // Kept separate from the block-mesh effect so block-entity-only updates never trigger remeshing.
  useEffect(() => {
    const ctx = sceneRef.current;
    if (!ctx || !world || !ctx.worldMeshMeta) return;

    // Sync animated/3D block-entity instances (GeckoLib, Create kinetic/OBJ, AE2 inscriber/cables, Mekanism BERs)
    // in a SINGLE pass over world.blocks using a palette bitmask (avoids 5x full 3D array scans per delta).
    const [sx, sy, sz] = world.size;
    const { origin, palette, blocks, blockEntities } = world;

    if (ctx.atlasTexture) {
      if (!ctx.kineticMaterial) {
        ctx.kineticMaterial = new THREE.MeshBasicMaterial({
          map: ctx.atlasTexture,
          vertexColors: true,
          alphaTest: 0.45,
          side: THREE.DoubleSide,
          // Rotating parts often end flush with the casing face (press top, encased shaft ends);
          // bias them forward so they win the depth test against the static model instead of z-fighting.
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
        });
      } else if (ctx.kineticMaterial.map !== ctx.atlasTexture) {
        ctx.kineticMaterial.map = ctx.atlasTexture;
        ctx.kineticMaterial.needsUpdate = true;
      }
    }

    const DYN_GECKO = 1;
    const DYN_KINETIC = 2;
    const DYN_INSCRIBER = 4;
    const DYN_CABLE_BUS = 8;
    const DYN_MEK_WIND = 16;
    const DYN_MEK_ROTOR = 32;

    const dynMask = new Uint8Array(palette.length);
    let anyDyn = 0;
    for (let i = 1; i < palette.length; i++) {
      const id = palette[i]?.id;
      if (!id) continue;
      let m = 0;
      if (clientAssets.hasGeckoModel(id)) m |= DYN_GECKO;
      if (ctx.kineticMaterial && (isCreateKineticBlock(id) || isCreateKineticOverlayBlock(id) || clientAssets.hasObjModel(id))) {
        m |= DYN_KINETIC;
      }
      if (id === 'ae2:inscriber') m |= DYN_INSCRIBER;
      else if (id === 'ae2:cable_bus') m |= DYN_CABLE_BUS;
      else if (id === 'mekanismgenerators:wind_generator') m |= DYN_MEK_WIND;
      else if (id === 'mekanismgenerators:turbine_rotor') m |= DYN_MEK_ROTOR;
      dynMask[i] = m;
      anyDyn |= m;
    }

    const activeGeckoKeys = new Set<string>();
    const activeKineticKeys = new Set<string>();
    const activeInscriberKeys = new Set<string>();
    const activeCableKeys = new Set<string>();
    const activeMekKeys = new Set<string>();

    if (anyDyn !== 0) {
      const kMat = ctx.kineticMaterial;
      const atlasIdx = clientAssets.blockAtlas;
      for (let ly = 0; ly < sy; ly++) {
        const wy = origin.y + ly;
        const yOff = sz * ly;
        for (let lz = 0; lz < sz; lz++) {
          const wz = origin.z + lz;
          const rowOff = sx * (lz + yOff);
          for (let lx = 0; lx < sx; lx++) {
            const pIdx = blocks[lx + rowOff];
            if (pIdx === 0) continue;
            const mask = dynMask[pIdx];
            if (mask === 0) continue;
            const st = palette[pIdx];
            const wx = origin.x + lx;
            const key = `${wx},${wy},${wz}`;
            const be = blockEntities?.[key];

            if ((mask & DYN_GECKO) !== 0) {
              activeGeckoKeys.add(key);
              const existing = ctx.geckoInstances.get(key);
              if (existing && existing.blockId === st.id) {
                existing.instance?.setState(st.props, be?.extra);
              } else {
                if (existing) {
                  existing.disposed = true;
                  if (existing.instance) {
                    ctx.geckoGroup.remove(existing.instance.root);
                    existing.instance.dispose();
                  }
                  ctx.geckoInstances.delete(key);
                }
                const slot: { blockId: string; instance: GeckoBlockInstance | null; disposed: boolean } = {
                  blockId: st.id,
                  instance: null,
                  disposed: false,
                };
                ctx.geckoInstances.set(key, slot);
                const propsSnap = st.props;
                const extraSnap = be?.extra;
                void clientAssets.loadGeckoBundle(st.id).then((bundle) => {
                  if (!bundle || slot.disposed || ctx.geckoInstances.get(key) !== slot) return;
                  const inst = new GeckoBlockInstance(bundle);
                  inst.root.position.set(wx + 0.5, wy, wz + 0.5);
                  inst.setState(propsSnap, extraSnap);
                  slot.instance = inst;
                  ctx.geckoGroup.add(inst.root);
                });
              }
            }

            if ((mask & DYN_KINETIC) !== 0 && kMat) {
              activeKineticKeys.add(key);
              const overlayBlock = isCreateKineticOverlayBlock(st.id);
              const axisSig = overlayBlock
                ? `ov|${st.props?.axis ?? st.props?.facing ?? 'y'}|${JSON.stringify(st.props ?? {})}`
                : String(be?.extra?.createAxis ?? st.props?.axis ?? st.props?.facing ?? 'y');
              const existing = ctx.kineticInstances.get(key);
              if (existing && existing.blockId === st.id && existing.axisSig === axisSig) {
                existing.instance?.setState(st.props, be?.extra);
              } else {
                if (existing) {
                  existing.disposed = true;
                  if (existing.instance) {
                    ctx.kineticGroup.remove(existing.instance.mesh);
                    existing.instance.dispose();
                  }
                  ctx.kineticInstances.delete(key);
                }
                const slot: { blockId: string; axisSig: string; instance: CreateKineticInstance | null; disposed: boolean } = {
                  blockId: st.id,
                  axisSig,
                  instance: null,
                  disposed: false,
                };
                ctx.kineticInstances.set(key, slot);
                const propsSnap = st.props;
                const extraSnap = be?.extra;
                if (clientAssets.hasObjModel(st.id)) {
                  const axisNorm = (['x', 'y', 'z'].includes(axisSig)
                    ? axisSig
                    : axisSig === 'east' || axisSig === 'west'
                      ? 'x'
                      : axisSig === 'north' || axisSig === 'south'
                        ? 'z'
                        : 'y') as 'x' | 'y' | 'z';
                  void clientAssets.loadObjMesh(st.id).then((objData) => {
                    if (!objData || slot.disposed || ctx.kineticInstances.get(key) !== slot) return;
                    const geom = isCreateKineticBlock(st.id)
                      ? buildObjKineticGeometry(objData, axisNorm, clientAssets.blockAtlas)
                      : buildStaticObjGeometry(objData, propsSnap, clientAssets.blockAtlas);
                    if (!geom) return;
                    const inst = new CreateKineticInstance(st.id, geom, kMat, wx, wy, wz, propsSnap, extraSnap);
                    slot.instance = inst;
                    ctx.kineticGroup.add(inst.mesh);
                  });
                } else if (overlayBlock) {
                  const inst = new CreateKineticInstance(st.id, null, kMat, wx, wy, wz, propsSnap, extraSnap, atlasIdx);
                  if (inst.isUsable()) {
                    slot.instance = inst;
                    ctx.kineticGroup.add(inst.mesh);
                  } else {
                    ctx.kineticInstances.delete(key);
                  }
                } else {
                  const geom = buildElementKineticGeometry(st.id, propsSnap, atlasIdx);
                  if (geom) {
                    const inst = new CreateKineticInstance(st.id, geom, kMat, wx, wy, wz, propsSnap, extraSnap);
                    slot.instance = inst;
                    ctx.kineticGroup.add(inst.mesh);
                  }
                }
              }
            }

            if ((mask & DYN_INSCRIBER) !== 0) {
              activeInscriberKeys.add(key);
              const existing = ctx.inscriberInstances.get(key);
              if (existing) {
                existing.updateExtra(be?.extra as any);
              } else {
                const inst = new Ae2InscriberInstance(wx, wy, wz, be?.extra as any);
                ctx.inscriberInstances.set(key, inst);
                ctx.inscriberGroup.add(inst.group);
              }
            }

            if ((mask & DYN_CABLE_BUS) !== 0) {
              activeCableKeys.add(key);
              const cbData = be?.extra?.cableBus as CableBusExtraData | undefined;
              const existing = ctx.cableBusInstances.get(key);
              if (existing) {
                existing.updateExtra(cbData, ctx.atlasTexture);
              } else {
                const inst = new Ae2CableBusInstance(wx, wy, wz, cbData, ctx.atlasTexture);
                ctx.cableBusInstances.set(key, inst);
                ctx.cableBusGroup.add(inst.group);
              }
            }

            if ((mask & DYN_MEK_WIND) !== 0) {
              activeMekKeys.add(key);
              const windData = be?.extra?.mekWind as MekWindExtraData | undefined;
              const facing = st.props?.facing;
              const existing = ctx.mekMachineInstances.get(key);
              if (existing instanceof MekanismWindGeneratorInstance) {
                existing.update(facing, windData);
              } else {
                if (existing) {
                  ctx.mekMachineGroup.remove(existing.group);
                  existing.dispose();
                }
                const inst = new MekanismWindGeneratorInstance(
                  wx, wy, wz, facing, windData, ctx.atlasTexture, atlasIdx,
                );
                ctx.mekMachineInstances.set(key, inst);
                ctx.mekMachineGroup.add(inst.group);
              }
            } else if ((mask & DYN_MEK_ROTOR) !== 0) {
              activeMekKeys.add(key);
              const rotorData = be?.extra?.mekTurbine as MekTurbineExtraData | undefined;
              const existing = ctx.mekMachineInstances.get(key);
              if (existing instanceof MekanismTurbineRotorInstance) {
                existing.update(rotorData);
              } else {
                if (existing) {
                  ctx.mekMachineGroup.remove(existing.group);
                  existing.dispose();
                }
                const inst = new MekanismTurbineRotorInstance(
                  wx, wy, wz, rotorData, ctx.atlasTexture, atlasIdx,
                );
                ctx.mekMachineInstances.set(key, inst);
                ctx.mekMachineGroup.add(inst.group);
              }
            }
          }
        }
      }
    }

    for (const [key, entry] of ctx.geckoInstances) {
      if (!activeGeckoKeys.has(key)) {
        entry.disposed = true;
        if (entry.instance) {
          ctx.geckoGroup.remove(entry.instance.root);
          entry.instance.dispose();
        }
        ctx.geckoInstances.delete(key);
      }
    }
    for (const [key, entry] of ctx.kineticInstances) {
      if (!activeKineticKeys.has(key)) {
        entry.disposed = true;
        if (entry.instance) {
          ctx.kineticGroup.remove(entry.instance.mesh);
          entry.instance.dispose();
        }
        ctx.kineticInstances.delete(key);
      }
    }
    for (const [key, inst] of ctx.inscriberInstances) {
      if (!activeInscriberKeys.has(key)) {
        ctx.inscriberGroup.remove(inst.group);
        inst.dispose();
        ctx.inscriberInstances.delete(key);
      }
    }
    for (const [key, inst] of ctx.cableBusInstances) {
      if (!activeCableKeys.has(key)) {
        ctx.cableBusGroup.remove(inst.group);
        inst.dispose();
        ctx.cableBusInstances.delete(key);
      }
    }
    for (const [key, inst] of ctx.mekMachineInstances) {
      if (!activeMekKeys.has(key)) {
        ctx.mekMachineGroup.remove(inst.group);
        inst.dispose();
        ctx.mekMachineInstances.delete(key);
      }
    }

  }, [world, worldVersion, assetVersion, assetGateTimedOut]);

  // Rebuild floating held-item stacks & Create filter markers without remeshing the world
  useEffect(() => {
    const ctx = sceneRef.current;
    if (!ctx || !world || !ctx.worldMeshMeta) return;

    const [sx, sy, sz] = world.size;
    const { origin, palette, blocks, blockEntities } = world;

    // Floating held-item stacks for any block entity carrying `heldItem` (reuses drop item meshes)
    while (ctx.displayItemGroup.children.length > 0) {
      ctx.displayItemGroup.remove(ctx.displayItemGroup.children[0]);
    }
    for (const [key, be] of Object.entries(blockEntities ?? {})) {
      const heldId = be?.heldItem;
      if (!heldId) continue;
      const parts = key.split(',');
      if (parts.length !== 3) continue;
      const bx = Number(parts[0]);
      const by = Number(parts[1]);
      const bz = Number(parts[2]);
      if (!Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(bz)) continue;
      const lx = bx - origin.x;
      const ly = by - origin.y;
      const lz = bz - origin.z;
      if (lx < 0 || lx >= sx || ly < 0 || ly >= sy || lz < 0 || lz >= sz) continue;
      const st = palette[blocks[lx + sx * (lz + sz * ly)]];
      if (!st || st.id === 'minecraft:air') continue;
      const spec = DISPLAY_ITEM_BLOCKS[st.id] ?? DEFAULT_DISPLAY_ITEM;
      let px = bx + 0.5;
      let py = by + spec.height;
      let pz = bz + 0.5;
      if (spec.facingOffset) {
        const dir = FACING_VEC[(st.props?.facing ?? 'up') as BlockFace] ?? FACING_VEC.up;
        px = bx + 0.5 + dir.x * spec.facingOffset;
        py = by + 0.5 + dir.y * spec.facingOffset;
        pz = bz + 0.5 + dir.z * spec.facingOffset;
      }
      const group = new THREE.Group();
      group.position.set(px, py, pz);
      const isBlock = isBlockDropItem(heldId, itemMap.get(heldId)?.isBlock);
      let itemMesh: THREE.Mesh;
      if (isBlock) {
        const blockMesh = getBlockDropMesh(heldId, ctx.atlasTexture);
        if (blockMesh) {
          itemMesh = new THREE.Mesh(blockMesh.geometry, blockMesh.material);
          itemMesh.scale.setScalar(0.36);
        } else {
          itemMesh = new THREE.Mesh(dropCubeGeo, getBlockMaterial(heldId));
        }
      } else {
        itemMesh = new THREE.Mesh(dropItemCardGeo, getItemDropMaterial(heldId));
      }
      group.add(itemMesh);
      group.userData = {
        itemMesh,
        baseY: py,
        bob: spec.bob,
        spin: spec.spin,
        phase: ((Math.abs(bx) * 7 + Math.abs(by) * 13 + Math.abs(bz) * 3) % 31) * 0.2,
      };
      ctx.displayItemGroup.add(group);
    }

    // Functional Storage 3D drawer front-face item icons & counts
    const activeDrawerKeys = new Set<string>();
    for (const [key, be] of Object.entries(blockEntities ?? {})) {
      const drawerData = be?.extra?.drawer as FunctionalDrawerState | undefined;
      if (!drawerData) continue;
      const parts = key.split(',');
      if (parts.length !== 3) continue;
      const bx = Number(parts[0]);
      const by = Number(parts[1]);
      const bz = Number(parts[2]);
      if (!Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(bz)) continue;
      const lx = bx - origin.x;
      const ly = by - origin.y;
      const lz = bz - origin.z;
      if (lx < 0 || lx >= sx || ly < 0 || ly >= sy || lz < 0 || lz >= sz) continue;
      const st = palette[blocks[lx + sx * (lz + sz * ly)]];
      if (!st || st.id === 'minecraft:air') continue;
      activeDrawerKeys.add(key);
      const facing = (drawerData.facing || st.props?.subfacing || st.props?.facing || st.props?.horizontal_facing || 'north') as BlockFace;
      const stateWithFacing: FunctionalDrawerState = { ...drawerData, facing };
      const existing = ctx.drawerFaceInstances.get(key);
      if (existing) {
        existing.update(stateWithFacing);
      } else {
        const inst = new DrawerFaceInstance(bx, by, bz, stateWithFacing);
        ctx.drawerFaceInstances.set(key, inst);
        ctx.drawerFaceGroup.add(inst.mesh);
      }
    }
    for (const [key, inst] of ctx.drawerFaceInstances) {
      if (!activeDrawerKeys.has(key)) {
        ctx.drawerFaceGroup.remove(inst.mesh);
        inst.dispose();
        ctx.drawerFaceInstances.delete(key);
      }
    }

    // Create filtering-behaviour markers: small billboarded filter item above/on the host block
    while (ctx.filterMarkerGroup.children.length > 0) {
      ctx.filterMarkerGroup.remove(ctx.filterMarkerGroup.children[0]);
    }
    for (const [key, be] of Object.entries(blockEntities ?? {})) {
      const filterId = be?.filterItem;
      if (!filterId) continue;
      const parts = key.split(',');
      if (parts.length !== 3) continue;
      const bx = Number(parts[0]);
      const by = Number(parts[1]);
      const bz = Number(parts[2]);
      if (!Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(bz)) continue;
      const lx = bx - origin.x;
      const ly = by - origin.y;
      const lz = bz - origin.z;
      if (lx < 0 || lx >= sx || ly < 0 || ly >= sy || lz < 0 || lz >= sz) continue;
      const st = palette[blocks[lx + sx * (lz + sz * ly)]];
      if (!st || st.id === 'minecraft:air') continue;
      const spec = resolveFilterMarkerSpec(st.id);
      let px = bx + 0.5;
      let pz = bz + 0.5;
      if (spec.facingOffset) {
        const dir = FACING_VEC[(st.props?.facing ?? 'up') as BlockFace] ?? FACING_VEC.up;
        px += dir.x * spec.facingOffset;
        pz += dir.z * spec.facingOffset;
      }
      const sprite = getFilterMarkerSprite(filterId, spec.scale);
      sprite.position.set(px, by + spec.y, pz);
      ctx.filterMarkerGroup.add(sprite);
    }
  }, [world, worldVersion, assetVersion, itemMap, assetGateTimedOut]);

  // Create kinetic speed label (goggles-style "128 RPM") for the hovered kinetic block
  useEffect(() => {
    const ctx = sceneRef.current;
    if (!ctx) return;
    const label = ctx.kineticLabel;
    if (!jade?.pos) {
      label.sprite.visible = false;
      return;
    }
    const key = `${jade.pos.x},${jade.pos.y},${jade.pos.z}`;
    const jadeExtra = jade.blockEntity?.extra as Record<string, unknown> | undefined;
    const worldExtra = world?.blockEntities?.[key]?.extra as Record<string, unknown> | undefined;
    const extra = jadeExtra?.createSpeed !== undefined ? jadeExtra : (worldExtra ?? jadeExtra);
    const rawSpeed = extra?.createSpeed;
    const speed = typeof rawSpeed === 'number' ? rawSpeed : Number(rawSpeed);
    if (rawSpeed === undefined || rawSpeed === null || !Number.isFinite(speed)) {
      label.sprite.visible = false;
      return;
    }
    const lines = [{ text: formatCreateRpm(speed), color: '#ffffff' }];
    if (extra?.overStressed === true) lines.push({ text: 'Overstressed', color: '#ff5555' });
    label.setLines(lines);
    label.sprite.position.set(jade.pos.x + 0.5, jade.pos.y + 1.35, jade.pos.z + 0.5);
    label.sprite.visible = true;
  }, [jade, world]);

  // Render online MC client players with persistent 64x64 skin UV avatars, gaze ray, armor & held items
  useEffect(() => {
    const ctx = sceneRef.current;
    if (!ctx) return;

    const activeIds = new Set<string>();
    for (const p of onlinePlayers) {
      activeIds.add(p.uuid);
      const existing = ctx.playerAvatars.get(p.uuid);
      if (existing) {
        existing.update(p, itemMap);
      } else {
        const inst = new PlayerAvatarInstance(p, itemMap);
        ctx.playerAvatars.set(p.uuid, inst);
        ctx.playersGroup.add(inst.group);
      }
    }

    for (const [uuid, inst] of ctx.playerAvatars.entries()) {
      if (!activeIds.has(uuid)) {
        ctx.playersGroup.remove(inst.group);
        inst.dispose();
        ctx.playerAvatars.delete(uuid);
      }
    }
  }, [onlinePlayers, itemMap, assetVersion]);

  // First-person gameplay hides the local player's own avatar so the camera never looks from inside it.
  useEffect(() => {
    const ctx = sceneRef.current;
    if (!ctx) return;
    const ownUuid = player?.loggedIn ? player.uuid : null;
    for (const [uuid, inst] of ctx.playerAvatars.entries()) {
      const isOwn = Boolean(ownUuid && uuid === ownUuid);
      inst.group.visible = !(isOwn && playerControlMode === 'firstPerson');
    }
  }, [playerControlMode, player?.loggedIn, player?.uuid, onlinePlayers]);

  // Sync interactive 3D world mobs & show/hide visibility toggle
  useEffect(() => {
    const ctx = sceneRef.current;
    if (!ctx) return;

    ctx.mobsGroup.visible = showMobs;
    if (!showMobs) {
      setHoveredMobHud(null);
    }

    const activeIds = new Set<number>();
    for (const mob of mobs) {
      activeIds.add(mob.entityId);
      const existing = ctx.mobInstances.get(mob.entityId);
      if (existing && existing.mob.type === mob.type && Boolean(existing.mob.baby) === Boolean(mob.baby)) {
        existing.update(mob);
      } else {
        if (existing) {
          ctx.mobsGroup.remove(existing.root);
          existing.dispose();
        }
        const inst = new MobEntityInstance(mob);
        ctx.mobInstances.set(mob.entityId, inst);
        ctx.mobsGroup.add(inst.root);
      }
    }

    for (const [id, inst] of ctx.mobInstances.entries()) {
      if (!activeIds.has(id)) {
        ctx.mobsGroup.remove(inst.root);
        inst.dispose();
        ctx.mobInstances.delete(id);
      }
    }

    ctx.mobPickMeshes = Array.from(ctx.mobInstances.values(), (inst) => inst.hitMesh);

    // Refresh floating HUD if currently hovering an entity whose HP updated or died
    setHoveredMobHud((prev) => {
      if (!prev || !showMobs) return null;
      const inst = ctx.mobInstances.get(prev.mob.entityId);
      if (!inst) return null;
      return { ...prev, mob: inst.mob };
    });
  }, [mobs, showMobs, assetVersion]);

  useEffect(() => {
    const ctx = sceneRef.current;
    if (!ctx) return;

    while (ctx.dropsGroup.children.length > 0) {
      ctx.dropsGroup.remove(ctx.dropsGroup.children[0]);
    }
    ctx.dropPickMeshes = [];

    for (const drop of droppedItems) {
      const group = new THREE.Group();
      group.position.set(drop.x, drop.y, drop.z);

      const isBlock = isBlockDropItem(drop.itemId, itemMap.get(drop.itemId)?.isBlock);
      const baseItemY = isBlock ? 0.24 : 0.3;
      let itemMesh: THREE.Mesh;
      if (isBlock) {
        const blockMesh = getBlockDropMesh(drop.itemId, ctx.atlasTexture);
        if (blockMesh) {
          itemMesh = new THREE.Mesh(blockMesh.geometry, blockMesh.material);
          itemMesh.scale.setScalar(0.36);
        } else {
          itemMesh = new THREE.Mesh(dropCubeGeo, getBlockMaterial(drop.itemId));
        }
      } else {
        itemMesh = new THREE.Mesh(dropItemCardGeo, getItemDropMaterial(drop.itemId));
      }
      itemMesh.position.y = baseItemY;
      itemMesh.userData = {
        entityId: drop.entityId,
        itemId: drop.itemId,
        count: drop.count,
        x: drop.x,
        y: drop.y,
        z: drop.z,
      };
      group.add(itemMesh);

      // Ring stays stationary on the ground while only itemMesh bobs & spins
      const ring = new THREE.Mesh(dropRingGeo, dropRingMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.04;
      group.add(ring);

      group.userData = { itemMesh, baseY: baseItemY, phase: (drop.entityId % 31) * 0.4 };
      ctx.dropsGroup.add(group);
      ctx.dropPickMeshes.push(itemMesh);
    }

    const activeBlockMeshIds = new Set<string>();
    for (const drop of droppedItems) {
      if (isBlockDropItem(drop.itemId, itemMap.get(drop.itemId)?.isBlock)) activeBlockMeshIds.add(drop.itemId);
    }
    const curWorld = useGameStore.getState().world;
    if (curWorld) {
      for (const be of Object.values(curWorld.blockEntities ?? {})) {
        const held = be?.heldItem;
        if (held && isBlockDropItem(held, itemMap.get(held)?.isBlock)) activeBlockMeshIds.add(held);
      }
    }
    pruneBlockDropCache(activeBlockMeshIds);
  }, [droppedItems, assetVersion, itemMap]);

  const executeWorldItemDrop = (payload: DragItemPayload, clientX: number, clientY: number, shiftKey: boolean) => {
    if ((payload.source !== 'inventory' && payload.source !== 'hotbar') || !payload.itemId) return;
    const store = useGameStore.getState();
    const have = store.player?.inventory[payload.itemId] ?? 0;
    if (have <= 0) return;
    const hit = sceneRef.current?.raycastVoxel(clientX, clientY);
    const worldPos = hit
      ? {
          x: hit.x + hit.nx + 0.5,
          y: hit.y + hit.ny + (hit.ny < 0 ? 0.2 : 0.35),
          z: hit.z + hit.nz + 0.5,
        }
      : store.player?.position
        ? { x: store.player.position.x, y: store.player.position.y + 0.6, z: store.player.position.z }
        : undefined;
    if (shiftKey && have > 1) {
      setDropPrompt({
        itemId: payload.itemId,
        max: have,
        qty: Math.min(have, 64),
        x: Math.min(window.innerWidth - 260, Math.max(16, clientX)),
        y: Math.min(window.innerHeight - 180, Math.max(16, clientY)),
        worldPos,
      });
    } else {
      void store.dropInventoryItem(payload.itemId, Math.min(have, 64), worldPos);
    }
  };

  const worldDropRef = useRef(executeWorldItemDrop);
  worldDropRef.current = executeWorldItemDrop;
  useEffect(() => {
    return registerDropZone('world', (payload, ctx) => {
      worldDropRef.current(payload, ctx.clientX, ctx.clientY, ctx.shiftKey);
    });
  }, []);

  const handleWorldDrop = (e: React.DragEvent<HTMLDivElement>) => {
    const payload = readHtml5Drag(e);
    if (!payload) return;
    e.preventDefault();
    executeWorldItemDrop(payload, e.clientX, e.clientY, e.shiftKey);
  };

  return (
    <>
      <div
        ref={containerRef}
        data-drop-zone="world"
        className="world-canvas"
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('application/x-wmp-item')) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
          }
        }}
        onDrop={handleWorldDrop}
      />
      {dropPrompt && (
        <div
          className="drop-qty-popover"
          style={{ left: dropPrompt.x, top: dropPrompt.y }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="drop-qty-title">
            丢弃 {getLocalizedNameFromMap(dropPrompt.itemId, itemMap)}
          </div>
          <div className="drop-qty-row">
            <input
              type="range"
              min={1}
              max={dropPrompt.max}
              value={dropPrompt.qty}
              onChange={(e) => setDropPrompt({ ...dropPrompt, qty: Number(e.target.value) })}
              style={{ flex: 1 }}
            />
            <span className="drop-qty-val">{dropPrompt.qty}</span>
          </div>
          <div className="drop-qty-quick">
            <button className="mini-btn" onClick={() => setDropPrompt({ ...dropPrompt, qty: 1 })}>1</button>
            <button className="mini-btn" onClick={() => setDropPrompt({ ...dropPrompt, qty: Math.max(1, Math.min(dropPrompt.max, 32)) })}>半组</button>
            <button className="mini-btn" onClick={() => setDropPrompt({ ...dropPrompt, qty: Math.max(1, Math.min(dropPrompt.max, 64)) })}>1组</button>
            <button className="mini-btn" onClick={() => setDropPrompt({ ...dropPrompt, qty: dropPrompt.max })}>全部</button>
          </div>
          <div className="drop-qty-actions">
            <button className="mini-btn" onClick={() => setDropPrompt(null)}>取消</button>
            <button
              className="primary-btn sm"
              onClick={() => {
                const dp = dropPrompt;
                setDropPrompt(null);
                void useGameStore.getState().dropInventoryItem(dp.itemId, dp.qty, dp.worldPos);
              }}
            >
              丢弃 ×{dropPrompt.qty}
            </button>
          </div>
        </div>
      )}
      <CreateScrollOverlayHost />
      {worldAssetsPending && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            pointerEvents: 'none',
            zIndex: 12,
          }}
        >
          <div
            style={{
              padding: '10px 18px',
              borderRadius: 10,
              background: 'rgba(12, 18, 34, 0.88)',
              border: '1px solid rgba(148, 163, 184, 0.28)',
              boxShadow: '0 10px 28px rgba(0, 0, 0, 0.45)',
              color: '#e2e8f0',
              fontSize: 13,
              fontWeight: 500,
              letterSpacing: '0.02em',
            }}
          >
            正在加载方块贴图与模型…
          </div>
        </div>
      )}
      {facingHud && (
        <div className={`facing-hud${facingHudTouch ? ' touch' : ''}`}>
          {facingHudTouch ? (
            <>
              放置方向：<b>{FACING_LABEL[facingHud]}</b>（拖动手指调整朝向 · 松开放置一次）
            </>
          ) : (
            <>
              放置朝向：<b>{FACING_LABEL[facingHud]}</b>（拖拽选水平 · 鼠标移到上下箭头选上下 · 松开右键放置）
            </>
          )}
        </div>
      )}
      {hoveredMobHud && showMobs && (() => {
        const m = hoveredMobHud.mob;
        const hpVal = Math.max(0, Math.round(m.hp * 10) / 10);
        const maxHpVal = Math.max(1, Math.round(m.maxHp * 10) / 10);
        const pct = Math.max(0, Math.min(100, Math.round((m.hp / Math.max(1, m.maxHp)) * 100)));
        const barColor = pct > 50 ? '#4ade80' : pct > 25 ? '#facc15' : '#f87171';
        return (
          <div
            style={{
              position: 'fixed',
              left: hoveredMobHud.x,
              top: hoveredMobHud.y,
              zIndex: 9998,
              pointerEvents: 'none',
              minWidth: 196,
              padding: '7px 10px',
              borderRadius: 9,
              background: 'rgba(12, 18, 34, 0.92)',
              border: `1px solid ${m.hostile ? 'rgba(255, 107, 107, 0.65)' : 'rgba(83, 242, 168, 0.55)'}`,
              boxShadow: '0 8px 20px rgba(0,0,0,0.45)',
              color: '#e2e8f0',
              fontSize: 12,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <span style={{ fontWeight: 700, color: '#f8fafc' }}>{m.name}</span>
              <span
                style={{
                  fontSize: 10,
                  padding: '1px 5px',
                  borderRadius: 4,
                  background: m.hostile ? 'rgba(248, 113, 113, 0.2)' : 'rgba(74, 222, 128, 0.18)',
                  color: m.hostile ? '#fca5a5' : '#86efac',
                }}
              >
                {m.hostile ? '敌对' : '友好'}
              </span>
            </div>
            <div style={{ fontSize: 10, color: '#94a3b8', marginTop: 1 }}>{m.type}</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 5 }}>
              <div style={{ flex: 1, height: 6, borderRadius: 3, background: 'rgba(255,255,255,0.14)', overflow: 'hidden' }}>
                <div style={{ width: `${pct}%`, height: '100%', background: barColor }} />
              </div>
              <span style={{ fontSize: 11, fontWeight: 600, color: '#f1f5f9', minWidth: 52, textAlign: 'right' }}>
                {hpVal}/{maxHpVal}
              </span>
            </div>
            <div style={{ fontSize: 10, color: '#64748b', marginTop: 4 }}>
              左键攻击 · 右键交互
            </div>
          </div>
        );
      })()}
      {miningHud && (
        <div className="mining-hud">
          <div className="mining-hud-row">
            <span>{miningHud.canHarvest ? '挖掘中' : '工具不匹配（无掉落）'}</span>
            <span>{Math.round(miningHud.progress * 100)}% · {miningHud.secLeft.toFixed(1)}s</span>
          </div>
          <div className="mining-bar-track">
            <div
              className={`mining-bar-fill ${miningHud.canHarvest ? '' : 'wrong-tool'}`}
              style={{ width: `${Math.round(miningHud.progress * 100)}%` }}
            />
          </div>
        </div>
      )}
      {touchUiEnabledRef.current && <MobileTouchControls bridgeRef={touchBridgeRef} />}
    </>
  );
}
