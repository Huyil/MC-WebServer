/**
 * 3D 区块查看 / 编辑（流式加载）。
 *
 * - **流式**：以相机目标所在区块为中心，按视距（3×3 / 5×5 / 7×7）加载周围区块，
 *   相机平移到新区域时增量补载、远处卸载；不是只加载一个区块。
 * - **编辑**：破坏 / 放置方块，写回走服务端 `PATCH /blocks`，整批改动算一步撤销。
 * - 拾取：射线检测 + 方块查询表 → 「玉」式信息卡 + 白色线框。
 *
 * 渲染全部在浏览器（WebGL / three.js）；服务端只负责解 Anvil/NBT 与下发方块数据。
 */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { api } from '../api';
import type { MeshAssets, MeshResult, RenderPayloadLike } from '../three/mesher';
import { ChunkMesher } from './chunk-mesher';
import { ItemIcon } from '../components/ItemIcon';
import type { CameraState } from '../state/session-store';
import type { SelectionBox, SelectionItem, SelectionSummary } from '../types';
import { cancelSelectionAt } from './selection';
import { summarizeMissing, type MissingAssets } from '../missing-assets';
import { loadPrefs, savePrefs } from '../ui-prefs';

interface Lookup {
  ids: Uint16Array;
  w: number;
  h: number;
  d: number;
  palettes: string[];
  origin: [number, number, number];
}

/** 网格算回来但已经不需要了（换了中心 / 已卸载）：把几何立刻释放掉。 */
function disposeMeshResult(mesh: MeshResult) {
  mesh.opaque.dispose();
  mesh.transparent.dispose();
  mesh.unknown.dispose();
}

function disposeChunk(scene: THREE.Scene, entry: ChunkEntry) {
  scene.remove(entry.solid, entry.water, entry.unknown);
  entry.solid.geometry.dispose();
  entry.water.geometry.dispose();
  entry.unknown.geometry.dispose();
}

function disposeGrid(scene: THREE.Scene) {
  const grid = scene.getObjectByName('groundGrid') as THREE.GridHelper | undefined;
  if (!grid) return;
  scene.remove(grid);
  grid.dispose();
}

interface ChunkEntry {
  key: string;
  cx: number;
  cz: number;
  solid: THREE.Mesh;
  water: THREE.Mesh;
  /** 内容包缺材质的方块：hash 纯色 */
  unknown: THREE.Mesh;
  lookup: Lookup;
  faces: number;
  blocks: number;
  /** 内容包缺材质的方块 id */
  missing: string[];
  /** 方块实体：`x,y,z` → { id, snbt } */
  entities: Map<string, { id: string; snbt: string }>;
}

export interface ChunkViewerHandle {
  /** 给指定坐标写/删 NBT（调用方决定是单个、同组还是全部选择） */
  applyBlockNbtAt: (positions: [number, number, number][], snbt: string | null) => Promise<{ changed: number }>;
  /** 相机看向当前选择（没有选择就看向原点） */
  focusSelection: () => void;
  /** 相机看向某个方块 */
  focusBlock: (x: number, y: number, z: number) => void;
  /** 重新加载已加载区块并重算选择 */
  reload: () => Promise<void>;
  /** 导出当前 3D 画面 PNG 截图 */
  saveScreenshot: () => void;
}

type EditMode = 'off' | 'break' | 'place';

export const ChunkViewer = forwardRef<ChunkViewerHandle, {
  worldId: string;
  dim: string;
  cx: number;
  cz: number;
  label?: string;
  onClose: () => void;
  inline?: boolean;
  active?: boolean;
  focusPosition?: [number, number, number];
  onFocusHandled?: (pos: [number, number, number]) => void;
  onReady?: () => void;
  onEdited?: () => void;
  onUndo?: () => Promise<void> | void;
  atlasUrl?: string;
  initialCamera?: CameraState | null;
  onCameraChange?: (c: CameraState) => void;
  onHoverCoord?: (pos: { x: number; y: number; z: number } | null) => void;
  onSelectionChange?: (summary: SelectionSummary) => void;
  /** 内容包缺素材的模组方块（提示栏） */
  onMissingAssets?: (missing: MissingAssets | null) => void;
}>(function ChunkViewer({
  worldId,
  dim,
  cx,
  cz,
  label,
  onClose,
  inline = false,
  active = true,
  focusPosition,
  onFocusHandled,
  onReady,
  onEdited,
  onUndo,
  atlasUrl = '/api/render/atlas.png',
  initialCamera = null,
  onCameraChange,
  onHoverCoord,
  onSelectionChange,
  onMissingAssets,
}, ref) {
  const hostRef = useRef<HTMLDivElement>(null);
  const rawPrefs = loadPrefs('save-editor.viewer.opts', {
    viewDistance: 2,
    anisotropy: 8,
    textureFilter: 'smooth' as 'sharp' | 'smooth',
    antiMoireV: 0,
    showTransparent: true,
    showUnknown: true,
    fov: 50,
    wasd: false,
    wasdSpeed: 12,
  });
  // 一次性迁移：旧版默认 'sharp'（关 mipmap）在远景会出现明显摩尔纹，升级到抗摩尔纹 'smooth'
  const viewerPrefs = rawPrefs.antiMoireV
    ? rawPrefs
    : { ...rawPrefs, textureFilter: 'smooth' as const, anisotropy: Math.max(8, rawPrefs.anisotropy ?? 4), antiMoireV: 1 };
  const [viewDistance, setViewDistance] = useState(viewerPrefs.viewDistance);
  const [yMinInput, setYMinInput] = useState(-64);
  const [yMaxInput, setYMaxInput] = useState(320);
  const [yRange, setYRange] = useState({ min: -64, max: 320 });
  const [anisotropy, setAnisotropy] = useState(viewerPrefs.anisotropy);
  const [textureFilter, setTextureFilter] = useState<'sharp' | 'smooth'>(viewerPrefs.textureFilter);
  const [fov, setFov] = useState(viewerPrefs.fov);
  const [wasd, setWasd] = useState(viewerPrefs.wasd);
  const [wasdSpeed, setWasdSpeed] = useState(viewerPrefs.wasdSpeed);
  const loadedAtlasUrlRef = useRef<string>('');
  const maxAnisotropyRef = useRef(16);
  const filterRef = useRef<'sharp' | 'smooth'>(viewerPrefs.textureFilter);
  const antiMoireUniformsRef = useRef<{ uAtlasSize: { value: number }; uAntiMoire: { value: number } }>({
    uAtlasSize: { value: 4096 },
    uAntiMoire: { value: viewerPrefs.textureFilter === 'smooth' ? 1 : 0 },
  });
  const [showTransparent, setShowTransparent] = useState(viewerPrefs.showTransparent);
  /** 缺材质（内容包里没有）的模组方块：整片 hash 纯色块，三角面能占到大头，默认不画 */
  const [showUnknown, setShowUnknown] = useState(viewerPrefs.showUnknown ?? true);
  const [editMode, setEditMode] = useState<EditMode>('off');
  const [placeId, setPlaceId] = useState('minecraft:stone');
  const [status, setStatus] = useState<string>('加载中…');
  const [stats, setStats] = useState({ chunks: 0, blocks: 0, faces: 0, ms: 0 });
  const [error, setError] = useState<string | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [jade, setJade] = useState<{ id: string; x: number; y: number; z: number; mx: number; my: number } | null>(null);

  const chunksRef = useRef<Map<string, ChunkEntry>>(new Map());
  /** 建面放 Worker：1.4M 方块同步建面会把主线程卡住 1s+ */
  const mesherRef = useRef<ChunkMesher | null>(null);
  if (!mesherRef.current) mesherRef.current = new ChunkMesher();
  const mesher = mesherRef.current;
  /** 同一套 palette 的材质只拉一次（相邻区块 palette 往往完全相同） */
  const assetsCacheRef = useRef<Map<string, Promise<MeshAssets>>>(new Map());
  const missingRef = useRef<MissingAssets | null>(null);
  const activeRef = useRef(active);
  const viewingRef = useRef({ generation: 0, settled: false, needed: new Set<string>() });
  const requestedAreaRef = useRef<{ cx: number; cz: number; distance: number; min: number; max: number } | null>(null);
  const hoverRef = useRef<{ x: number; y: number; z: number; id: string; nx: number; ny: number; nz: number } | null>(null);
  // ---- 选择（框选多个立方体 + 单选一个方块）
  const boxesRef = useRef<SelectionBox[]>([]);
  const singleRef = useRef<{ x: number; y: number; z: number; id: string; nbt: string | null } | null>(null);
  const [selVersion, setSelVersion] = useState(0);
  const selectionSummaryRef = useRef<SelectionSummary | null>(null);
  const selectionItemsRef = useRef<SelectionItem[]>([]);
  const dragSelRef = useRef<{
    button: number;
    startX: number;
    startY: number;
    anchor: { x: number; y: number; z: number } | null;
    current: { x: number; y: number; z: number } | null;
    active: boolean;
    moved: boolean;
    startTarget: [number, number, number] | null;
  } | null>(null);
  const selectionGroupRef = useRef<THREE.Group | null>(null);
  const rightDragRef = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const lastPointerRef = useRef({ x: 0, y: 0 });
  /** 左键框选中再按右键：自己接管平移（浏览器不会给第二个按键发 pointerdown） */
  const manualPanRef = useRef<{ x: number; y: number } | null>(null);
  const prevButtonsRef = useRef(0);
  const centerRef = useRef({ cx, cz });
  const lastTargetRef = useRef<{ worldId: string; dim: string; cx: number; cz: number } | null>(null);
  const lastViewDistRef = useRef(viewDistance);
  const viewDistanceRef = useRef(viewDistance);
  const editRef = useRef<{ mode: EditMode; placeId: string }>({ mode: 'off', placeId: 'minecraft:stone' });
  const transparentRef = useRef(showTransparent);
  const showUnknownRef = useRef(showUnknown);
  const wasdRef = useRef({ enabled: wasd, speed: wasdSpeed });
  const onCameraChangeRef = useRef(onCameraChange);
  useEffect(() => {
    onCameraChangeRef.current = onCameraChange;
  }, [onCameraChange]);

  const sceneRef = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    matOpaque: THREE.MeshBasicMaterial;
    matTransparent: THREE.MeshBasicMaterial;
    matUnknown: THREE.MeshBasicMaterial;
    texture: THREE.Texture;
    hoverBox: THREE.LineSegments;
    previewBox: THREE.LineSegments;
    selectionGroup: THREE.Group;
    raf: number;
    fitted: boolean;
  } | null>(null);

  useEffect(() => {
    editRef.current = { mode: editMode, placeId };
  }, [editMode, placeId]);
  useEffect(() => {
    viewDistanceRef.current = viewDistance;
  }, [viewDistance]);
  useEffect(() => {
    wasdRef.current = { enabled: wasd, speed: wasdSpeed };
  }, [wasd, wasdSpeed]);
  useEffect(() => {
    showUnknownRef.current = showUnknown;
  }, [showUnknown]);
  useEffect(() => {
    const state = sceneRef.current;
    if (state) {
      state.texture.anisotropy = Math.min(anisotropy, maxAnisotropyRef.current);
      state.texture.needsUpdate = true;
    }
  }, [anisotropy]);

  // 平滑 = 三线性 mipmap + 单元内 4 象限抗摩尔纹采样（消除远景草地/萤石摩尔纹且不串色白边）
  // 锐利 = 关 mipmap 点采样
  useEffect(() => {
    filterRef.current = textureFilter;
    antiMoireUniformsRef.current.uAntiMoire.value = textureFilter === 'smooth' ? 1 : 0;
    const state = sceneRef.current;
    if (!state) return;
    const smooth = textureFilter === 'smooth';
    state.texture.generateMipmaps = smooth;
    state.texture.minFilter = smooth ? THREE.LinearMipmapLinearFilter : THREE.NearestFilter;
    state.texture.magFilter = THREE.NearestFilter;
    state.texture.anisotropy = smooth ? Math.min(Math.max(anisotropy, 1), maxAnisotropyRef.current) : 1;
    state.texture.needsUpdate = true;
  }, [textureFilter, anisotropy]);

  useEffect(() => {
    transparentRef.current = showTransparent;
    for (const entry of chunksRef.current.values()) entry.water.visible = showTransparent;
  }, [showTransparent]);

  useEffect(() => {
    savePrefs('save-editor.viewer.opts', { viewDistance, anisotropy, textureFilter, antiMoireV: 1, showTransparent, showUnknown, fov, wasd, wasdSpeed });
  }, [viewDistance, anisotropy, textureFilter, showTransparent, showUnknown, fov, wasd, wasdSpeed]);

  useEffect(() => {
    const state = sceneRef.current;
    if (!state) return;
    state.camera.fov = Math.max(25, Math.min(100, fov));
    state.camera.updateProjectionMatrix();
  }, [fov]);

  const bumpStats = useCallback(() => {
    let blocks = 0;
    let faces = 0;
    for (const e of chunksRef.current.values()) {
      blocks += e.blocks;
      faces += e.faces;
    }
    setStats((prev) => ({ ...prev, chunks: chunksRef.current.size, blocks, faces }));
  }, []);

  const reportMissing = useCallback(() => {
    const ids = new Set<string>();
    for (const entry of chunksRef.current.values()) for (const id of entry.missing) ids.add(id);
    missingRef.current = summarizeMissing(ids);
    if (activeRef.current) onMissingAssets?.(missingRef.current);
  }, [onMissingAssets]);

  // ------------------------------------------------------------ three 基础
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch (error) {
      // 拿不到 WebGL（驱动崩了 / 上下文用尽）：别让异常冒到 React，整页会一起没掉
      setError(`无法创建 WebGL 上下文：${(error as Error).message || '未知错误'}。请刷新页面，或在浏览器设置里开启硬件加速。`);
      return;
    }
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setClearColor(0x0b0e13, 1);
    host.appendChild(renderer.domElement);
    // 显卡驱动重置会让上下文丢失，浏览器直接显示一片空白/灰
    const onContextLost = (event: Event) => {
      event.preventDefault();
      setStatus('WebGL 上下文丢失，正在恢复…');
    };
    const onContextRestored = () => {
      setStatus('');
      setError(null);
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost, false);
    renderer.domElement.addEventListener('webglcontextrestored', onContextRestored, false);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b0e13);
    const camera = new THREE.PerspectiveCamera(Math.max(25, Math.min(100, fov)), 1, 0.1, 8000);
    camera.position.set(48, 60, 64);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.16;
    controls.maxPolarAngle = Math.PI * 0.495;
    // 水平 XZ 平面平移：上下拖拽沿着地面前后滑行，不会扎进地下或飘到天上
    controls.screenSpacePanning = false;
    // 滚轮缩放以鼠标指向的方块为锚点
    controls.zoomToCursor = true;
    // 左键留给框选；中键长按旋转；右键拖拽平移（走下方带速度曲线的统一处理器）；滚轮缩放
    controls.mouseButtons = {
      LEFT: null,
      MIDDLE: THREE.MOUSE.ROTATE,
      RIGHT: null,
    } as unknown as typeof controls.mouseButtons;
    controls.rotateSpeed = 0.55;
    controls.panSpeed = 1.0;
    controls.zoomSpeed = 1.0;
    controls.enablePan = false;

    loadedAtlasUrlRef.current = atlasUrl;
    const smoothInit = filterRef.current === 'smooth';
    const texture = new THREE.TextureLoader().load(atlasUrl, (loaded) => {
      const w = (loaded.image as { width?: number } | undefined)?.width;
      if (w && w > 0) antiMoireUniformsRef.current.uAtlasSize.value = w;
    });
    texture.flipY = false;
    texture.generateMipmaps = smoothInit;
    texture.magFilter = THREE.NearestFilter;
    texture.minFilter = smoothInit ? THREE.LinearMipmapLinearFilter : THREE.NearestFilter;
    const maxAniso = renderer.capabilities.getMaxAnisotropy();
    maxAnisotropyRef.current = Math.max(1, maxAniso);
    texture.anisotropy = smoothInit ? Math.min(anisotropy, maxAniso) : 1;
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.needsUpdate = true;

    const patchAntiMoire = (mat: THREE.MeshBasicMaterial, cacheKey: string) => {
      mat.customProgramCacheKey = () => cacheKey;
      mat.onBeforeCompile = (shader) => {
        shader.uniforms.uAtlasSize = antiMoireUniformsRef.current.uAtlasSize;
        shader.uniforms.uAntiMoire = antiMoireUniformsRef.current.uAntiMoire;
        shader.fragmentShader = shader.fragmentShader
          .replace(
            '#include <common>',
            `#include <common>
uniform float uAtlasSize;
uniform float uAntiMoire;`,
          )
          .replace(
            '#include <map_fragment>',
            `#ifdef USE_MAP
  vec2 _amDdx = dFdx(vMapUv);
  vec2 _amDdy = dFdy(vMapUv);
  float _amFootPx = max(length(_amDdx), length(_amDdy)) * uAtlasSize;
  vec4 sampledDiffuseColor;
  if (uAntiMoire > 0.5 && _amFootPx > 1.0) {
    // 严格限制在本 18x18 图集单元内做抗摩尔纹采样，杜绝邻格串色与远景闪烁
    float _amScale = min(1.0, (1.5 / uAtlasSize) / max(max(length(_amDdx), length(_amDdy)), 1e-8));
    vec4 _amBase = textureGrad(map, vMapUv, _amDdx * _amScale, _amDdy * _amScale);
    vec2 _amTileBase = floor(vMapUv * uAtlasSize / 18.0) * 18.0 + 1.0;
    float _amGAvg = 3.0 / uAtlasSize;
    vec2 _amGx = vec2(_amGAvg, 0.0);
    vec2 _amGy = vec2(0.0, _amGAvg);
    vec4 _amAvg = (
      textureGrad(map, (_amTileBase + vec2( 4.0,  4.0)) / uAtlasSize, _amGx, _amGy) +
      textureGrad(map, (_amTileBase + vec2(12.0,  4.0)) / uAtlasSize, _amGx, _amGy) +
      textureGrad(map, (_amTileBase + vec2( 4.0, 12.0)) / uAtlasSize, _amGx, _amGy) +
      textureGrad(map, (_amTileBase + vec2(12.0, 12.0)) / uAtlasSize, _amGx, _amGy)
    ) * 0.25;
    float _amBlend = smoothstep(1.2, 4.5, _amFootPx);
    sampledDiffuseColor = mix(_amBase, _amAvg, _amBlend);
  } else {
    sampledDiffuseColor = texture2D(map, vMapUv);
  }
  diffuseColor *= sampledDiffuseColor;
#endif`,
          );
      };
    };

    const matOpaque = new THREE.MeshBasicMaterial({ map: texture, vertexColors: true, alphaTest: 0.5, side: THREE.FrontSide });
    patchAntiMoire(matOpaque, 'mcse-antimoire-opaque-v1');
    const matUnknown = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.FrontSide });
    const matTransparent = new THREE.MeshBasicMaterial({
      map: texture,
      vertexColors: true,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    patchAntiMoire(matTransparent, 'mcse-antimoire-trans-v1');

    const hoverBox = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1.002, 1.002, 1.002)),
      new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthTest: false }),
    );
    hoverBox.visible = false;
    hoverBox.renderOrder = 9;
    scene.add(hoverBox);

    const previewBox = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1.004, 1.004, 1.004)),
      new THREE.LineBasicMaterial({ color: 0x9ecbff, transparent: true, opacity: 0.95, depthTest: false }),
    );
    previewBox.visible = false;
    previewBox.renderOrder = 12;
    scene.add(previewBox);

    const selectionGroup = new THREE.Group();
    selectionGroup.name = 'selectionGroup';
    scene.add(selectionGroup);
    selectionGroupRef.current = selectionGroup;

    const state = {
      renderer,
      scene,
      camera,
      controls,
      matOpaque,
      matTransparent,
      matUnknown,
      texture,
      hoverBox,
      previewBox,
      selectionGroup,
      raf: 0,
      fitted: false,
    };
    sceneRef.current = state;
    if (initialCamera) {
      // 仅当恢复的相机目标在当前目标区块附近（4 区块内）才复用，否则自动对准目标区块
      const targetBlockX = cx * 16 + 8;
      const targetBlockZ = cz * 16 + 8;
      const nearTarget =
        Math.abs(initialCamera.target[0] - targetBlockX) <= 64 &&
        Math.abs(initialCamera.target[2] - targetBlockZ) <= 64;
      if (nearTarget) {
        camera.position.set(...initialCamera.pos);
        controls.target.set(...initialCamera.target);
        controls.update();
        state.fitted = true;
      }
    }
    (window as unknown as Record<string, unknown>).__chunkViewer = state;
    // 自动化/调试：把世界坐标投影成屏幕坐标，并取第一个带 NBT 的方块实体
    (window as unknown as Record<string, unknown>).__chunkViewerProject = (x: number, y: number, z: number) => {
      const v = new THREE.Vector3(x + 0.5, y + 0.5, z + 0.5).project(camera);
      const rect = renderer.domElement.getBoundingClientRect();
      return { x: rect.left + ((v.x + 1) / 2) * rect.width, y: rect.top + ((1 - v.y) / 2) * rect.height, z: v.z };
    };
    (window as unknown as Record<string, unknown>).__chunkViewerUnknownSample = () => {
      for (const entry of chunksRef.current.values()) {
        if (!entry.missing.length) continue;
        const miss = new Set(entry.missing);
        const { w, h, d, ids, palettes, origin } = entry.lookup;
        for (let y = 0; y < h; y += 1) {
          for (let z = 0; z < d; z += 1) {
            for (let x = 0; x < w; x += 1) {
              const pi = ids[x + w * (z + d * y)];
              if (!pi) continue;
              const id = palettes[pi - 1];
              if (id && miss.has(id)) return { x: origin[0] + x, y: origin[1] + y, z: origin[2] + z, id };
            }
          }
        }
      }
      return null;
    };
    (window as unknown as Record<string, unknown>).__chunkViewerEntities = () => {
      const out: { x: number; y: number; z: number; id: string }[] = [];
      for (const entry of chunksRef.current.values()) {
        for (const [key, val] of entry.entities) {
          const [x, y, z] = key.split(',').map(Number);
          out.push({ x, y, z, id: val.id });
        }
      }
      return out;
    };

    return () => {
      ++viewingRef.current.generation;
      viewingRef.current.settled = false;
      requestedAreaRef.current = null;
      cancelAnimationFrame(state.raf);
      controls.dispose();
      for (const entry of chunksRef.current.values()) disposeChunk(scene, entry);
      chunksRef.current.clear();
      assetsCacheRef.current.clear();
      disposeGrid(scene);
      for (const child of selectionGroup.children) {
        if (child instanceof THREE.LineSegments) {
          child.geometry.dispose();
          (child.material as THREE.Material).dispose();
        }
      }
      scene.remove(selectionGroup);
      selectionGroupRef.current = null;
      scene.remove(previewBox);
      previewBox.geometry.dispose();
      (previewBox.material as THREE.Material).dispose();
      hoverBox.geometry.dispose();
      (hoverBox.material as THREE.Material).dispose();
      matOpaque.dispose();
      matTransparent.dispose();
      matUnknown.dispose();
      texture.dispose();
      mesher.dispose();
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
      sceneRef.current = null;
      const debug = window as unknown as Record<string, unknown>;
      if (debug.__chunkViewer === state) {
        delete debug.__chunkViewer;
        delete debug.__chunkViewerProject;
        delete debug.__chunkViewerUnknownSample;
        delete debug.__chunkViewerEntities;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [atlasUrl]);

  useEffect(() => {
    const state = sceneRef.current;
    const host = hostRef.current;
    activeRef.current = active;
    if (!state || !host) return;
    state.controls.enabled = active;
    if (!active) {
      // 切回地图时把在途的区块加载作废：否则它们算完还要在主线程建几何，
      // 把地图的首帧挤到 1s 之后（表现为「切回去卡一下」）。
      ++viewingRef.current.generation;
      viewingRef.current.settled = false;
      for (const [key, entry] of chunksRef.current) {
        if (!viewingRef.current.needed.has(key)) {
          disposeChunk(state.scene, entry);
          chunksRef.current.delete(key);
        }
      }
      return;
    }
    const { camera, controls, renderer, scene } = state;
    onMissingAssets?.(missingRef.current);
    const resize = () => {
      const w = host.clientWidth;
      const h = host.clientHeight;
      if (!w || !h || (renderer.domElement.clientWidth === w && renderer.domElement.clientHeight === h && camera.aspect === w / h)) return;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    // ---- WASD 移动：相机与注视点一起走，相当于「平移视点」而不是绕目标转
    const pressed = new Set<string>();
    const forward = new THREE.Vector3();
    const right = new THREE.Vector3();
    const move = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    let lastMoveAt = performance.now();
    const isTyping = (target: EventTarget | null) => {
      const el = target as HTMLElement | null;
      if (!el) return false;
      const tag = el.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (!wasdRef.current.enabled || isTyping(e.target)) return;
      const code = e.code;
      if (!/^(Key[WASDQE]|Space|ShiftLeft|ShiftRight|ControlLeft|KeyC)$/.test(code)) return;
      pressed.add(code);
      lastMoveAt = performance.now();
      // 空格 = 上升，避免滚动页面
      if (code === 'Space') e.preventDefault();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      pressed.delete(e.code);
    };
    // 失去焦点时清空按键，避免「切回来还在往前走」
    const onBlur = () => pressed.clear();
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);

    const applyMove = () => {
      if (!wasdRef.current.enabled || pressed.size === 0) return false;
      const { speed } = wasdRef.current;
      const now = performance.now();
      const dt = Math.min(0.1, Math.max(0, (now - lastMoveAt) / 1000));
      lastMoveAt = now;
      // 前后按「视线水平方向」走，左右按它的正交方向；Q/E（或空格/Shift）上下
      camera.getWorldDirection(forward);
      forward.y = 0;
      if (forward.lengthSq() < 1e-6) forward.set(0, 0, -1);
      forward.normalize();
      right.crossVectors(forward, up).normalize();
      move.set(0, 0, 0);
      if (pressed.has('KeyW')) move.add(forward);
      if (pressed.has('KeyS')) move.sub(forward);
      if (pressed.has('KeyD')) move.add(right);
      if (pressed.has('KeyA')) move.sub(right);
      if (pressed.has('Space') || pressed.has('KeyE')) move.y += 1;
      if (pressed.has('ShiftLeft') || pressed.has('ShiftRight') || pressed.has('KeyQ')) move.y -= 1;
      if (move.lengthSq() === 0) return false;
      // Shift 加速靠 Shift 已被「下降」占用：改成按住 Control 加速
      const boost = pressed.has('ControlLeft') ? 3 : 1;
      move.normalize().multiplyScalar(speed * boost * dt);
      camera.position.add(move);
      controls.target.add(move);
      state.fitted = true;
      return true;
    };

    const tick = () => {
      state.raf = requestAnimationFrame(tick);
      const moved = applyMove();
      controls.update();
      renderer.render(scene, camera);
      if (moved) {
        onCameraChangeRef.current?.({
          pos: [camera.position.x, camera.position.y, camera.position.z],
          target: [controls.target.x, controls.target.y, controls.target.z],
        });
      }
    };
    resize();
    state.raf = requestAnimationFrame(tick);
    const ro = new ResizeObserver(resize);
    ro.observe(host);
    return () => {
      activeRef.current = false;
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      pressed.clear();
      ro.disconnect();
      cancelAnimationFrame(state.raf);
      state.raf = 0;
    };
  }, [active, atlasUrl, onMissingAssets]);

  useEffect(() => {
    const state = sceneRef.current;
    if (!state || !onCameraChange) return;
    const onChange = () => {
      onCameraChange({
        pos: [state.camera.position.x, state.camera.position.y, state.camera.position.z],
        target: [state.controls.target.x, state.controls.target.y, state.controls.target.z],
      });
    };
    state.controls.addEventListener('end', onChange);
    // 用户一旦手动旋转/平移/缩放，就锁定取景：后续区块加载不能再自动改相机
    const lockFit = () => {
      state.fitted = true;
    };
    state.controls.addEventListener('start', lockFit);
    return () => {
      state.controls.removeEventListener('end', onChange);
      state.controls.removeEventListener('start', lockFit);
    };
  }, [atlasUrl, onCameraChange]);

  const notifiedSceneRef = useRef<typeof sceneRef.current>(null);
  useEffect(() => {
    if (!active || !sceneRef.current || notifiedSceneRef.current === sceneRef.current) return;
    notifiedSceneRef.current = sceneRef.current;
    onReady?.();
  }, [active, atlasUrl, onReady]);

  // ------------------------------------------------------------ 区块加载
  const loadChunk = useCallback(
    async (ncx: number, ncz: number, gen: number): Promise<ChunkEntry | null> => {
      const state = sceneRef.current;
      const isCurrent = () => sceneRef.current === state && gen === viewingRef.current.generation;
      if (!state || !isCurrent()) return null;
      const payload = (await api.renderChunk(worldId, dim, ncx, ncz, 0, yRange.min, yRange.max)) as RenderPayloadLike;
      if (!isCurrent()) return null;
      const cache = assetsCacheRef.current;
      const cacheKey = [...new Set(payload.palettes)].sort().join('|');
      let assets = cache.get(cacheKey);
      if (!assets) {
        assets = Promise.resolve(api.renderAssets(payload.palettes)) as Promise<MeshAssets>;
        cache.set(cacheKey, assets);
        if (cache.size > 64) cache.delete(cache.keys().next().value!);
        const pending = assets;
        void pending.catch(() => { if (cache.get(cacheKey) === pending) cache.delete(cacheKey); });
      }
      const visuals = await assets;
      if (!isCurrent()) return null;
      // 若 assets() 返回了带 manifest 版本号的 atlas.png（首次挂载时 manifest 可能尚未就绪），同步切到新版图集
      if (visuals.atlasUrl && visuals.atlasUrl !== loadedAtlasUrlRef.current) {
        loadedAtlasUrlRef.current = visuals.atlasUrl;
        const nextTex = new THREE.TextureLoader().load(visuals.atlasUrl, (loaded) => {
          const w = (loaded.image as { width?: number } | undefined)?.width;
          if (w && w > 0) antiMoireUniformsRef.current.uAtlasSize.value = w;
        });
        nextTex.flipY = false;
        nextTex.generateMipmaps = state.texture.generateMipmaps;
        nextTex.magFilter = state.texture.magFilter;
        nextTex.minFilter = state.texture.minFilter;
        nextTex.anisotropy = state.texture.anisotropy;
        nextTex.colorSpace = THREE.SRGBColorSpace;
        nextTex.needsUpdate = true;
        const oldTex = state.texture;
        state.texture = nextTex;
        state.matOpaque.map = nextTex;
        state.matOpaque.needsUpdate = true;
        state.matTransparent.map = nextTex;
        state.matTransparent.needsUpdate = true;
        oldTex.dispose();
      }
      // 缺素材的模组方块不隐藏：用 hash 纯色几何（mesh.unknown）显示
      const mesh: MeshResult = await mesher.mesh(payload, visuals, { hideUnknown: !showUnknownRef.current });
      if (!isCurrent()) {
        disposeMeshResult(mesh);
        return null;
      }
      const solid = new THREE.Mesh(mesh.opaque, state.matOpaque);
      solid.position.set(mesh.origin[0], mesh.origin[1], mesh.origin[2]);
      const water = new THREE.Mesh(mesh.transparent, state.matTransparent);
      water.position.copy(solid.position);
      water.renderOrder = 2;
      water.visible = transparentRef.current;
      const unknown = new THREE.Mesh(mesh.unknown, state.matUnknown);
      unknown.position.copy(solid.position);
      unknown.renderOrder = 1;
      const key = `${ncx},${ncz}`;
      solid.userData.chunkKey = key;
      water.userData.chunkKey = key;
      unknown.userData.chunkKey = key;
      const entities = new Map<string, { id: string; snbt: string }>();
      const rawChunk = payload.chunks.find((c) => c.cx === ncx && c.cz === ncz);
      for (const e of rawChunk?.entities ?? []) entities.set(`${e.x},${e.y},${e.z}`, { id: e.id, snbt: e.snbt });
      return {
        key,
        cx: ncx,
        cz: ncz,
        solid,
        water,
        unknown,
        lookup: { ...mesh.lookup, origin: mesh.origin },
        // unknown 面也要算：整片缺素材的模组方块（kubejs 填充等）只走 unknown 几何，
        // 不计进来就会显示「0 面」，看起来像渲染坏了
        faces: mesh.stats.opaqueFaces + mesh.stats.transparentFaces + mesh.stats.unknown,
        blocks: mesh.stats.blocks,
        missing: mesh.missing,
        entities,
      };
    },
    [worldId, dim, yRange],
  );

  const ensureArea = useCallback(
    async (ccx: number, ccz: number) => {
      const state = sceneRef.current;
      if (!state) return;
      const gen = ++viewingRef.current.generation;
      const R = viewDistanceRef.current;
      // 卸载缓冲区（滞回）：比加载半径多保留一圈，避免小范围来回平移/旋转反复销毁与重建区块
      const unloadR = R + Math.max(2, Math.ceil(R / 2));
      // 先加载中心，再向外扩张；并按当前相机视锥优先加载视野内的区块
      const coordinates: [number, number][] = [[ccx, ccz]];
      for (let r = 1; r <= R; r++) {
        for (let d = -r; d <= r; d++) coordinates.push([ccx + d, ccz - r], [ccx + d, ccz + r]);
        for (let d = -r + 1; d < r; d++) coordinates.push([ccx - r, ccz + d], [ccx + r, ccz + d]);
      }
      const needed = new Set(coordinates.map(([x, z]) => `${x},${z}`));
      viewingRef.current.needed = needed;
      viewingRef.current.settled = false;
      for (const [key, entry] of chunksRef.current) {
        if (Math.abs(entry.cx - ccx) <= unloadR && Math.abs(entry.cz - ccz) <= unloadR) continue;
        disposeChunk(state.scene, entry);
        chunksRef.current.delete(key);
      }
      const missing = coordinates.filter(([x, z]) => !chunksRef.current.has(`${x},${z}`));
      if (missing.length > 1) {
        state.camera.updateMatrixWorld();
        const projView = new THREE.Matrix4().multiplyMatrices(state.camera.projectionMatrix, state.camera.matrixWorldInverse);
        const frustum = new THREE.Frustum().setFromProjectionMatrix(projView);
        const box = new THREE.Box3();
        missing.sort((a, b) => {
          box.min.set(a[0] * 16, yRange.min, a[1] * 16);
          box.max.set(a[0] * 16 + 16, yRange.max, a[1] * 16 + 16);
          const aIn = frustum.intersectsBox(box) ? 0 : 1;
          box.min.set(b[0] * 16, yRange.min, b[1] * 16);
          box.max.set(b[0] * 16 + 16, yRange.max, b[1] * 16 + 16);
          const bIn = frustum.intersectsBox(box) ? 0 : 1;
          if (aIn !== bIn) return aIn - bIn;
          const da = (a[0] - ccx) ** 2 + (a[1] - ccz) ** 2;
          const db = (b[0] - ccx) ** 2 + (b[1] - ccz) ** 2;
          return da - db;
        });
      }
      if (missing.length) {
        setStatus(`加载 ${missing.length} 个区块…`);
        const started = performance.now();
        for (let i = 0; i < missing.length && activeRef.current; i += 6) {
          const batch = missing.slice(i, i + 6);
          await Promise.all(batch.map(async ([nx, nz]) => {
            const entry = await loadChunk(nx, nz, gen).catch(() => null);
            if (!entry) return;
            if (gen !== viewingRef.current.generation || chunksRef.current.has(entry.key)) {
              disposeChunk(state.scene, entry);
              return;
            }
            state.scene.add(entry.solid, entry.water, entry.unknown);
            chunksRef.current.set(entry.key, entry);
          }));
          if (gen !== viewingRef.current.generation) return;
          if (!activeRef.current && i + 6 < missing.length) return;
        }
        if (!activeRef.current) return;
        setStats((prev) => ({ ...prev, ms: Math.round(performance.now() - started) }));
      }
      viewingRef.current.settled = true;
      bumpStats();
      reportMissing();
      setStatus('');
      if (!state.fitted && chunksRef.current.size) {
        const box = new THREE.Box3();
        for (const entry of chunksRef.current.values()) {
          // solid / water / unknown 三层都要算：样本世界里整片是缺素材的模组方块，
          // 只按 solid 取景会得到空包围盒，相机停在原点、画面全黑。
          for (const mesh of [entry.solid, entry.water, entry.unknown]) {
            const geo = mesh.geometry as THREE.BufferGeometry;
            const pos = geo.getAttribute('position');
            if (!pos || pos.count === 0) continue;
            geo.computeBoundingBox();
            if (!geo.boundingBox) continue;
            const bb = geo.boundingBox.clone();
            bb.min.add(mesh.position);
            bb.max.add(mesh.position);
            box.union(bb);
          }
        }
        if (box.isEmpty()) {
          state.fitted = true;
          return;
        }
        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        // 让「最宽的一边」大约占画面 70%
        const fitSize = Math.max(size.x, size.z, size.y * 1.15, 24);
        const dist = Math.max(18, (fitSize / (2 * Math.tan((state.camera.fov * Math.PI) / 360))) * 1.15);
        state.camera.position.set(center.x + dist * 0.72, center.y + dist * 0.62, center.z + dist * 0.85);
        state.controls.target.copy(center);
        state.controls.update();
        state.fitted = true;
        onCameraChangeRef.current?.({
          pos: [state.camera.position.x, state.camera.position.y, state.camera.position.z],
          target: [state.controls.target.x, state.controls.target.y, state.controls.target.z],
        });
        // 加一层很淡的地面网格，便于判断高度（先清旧网格防止叠加）
        disposeGrid(state.scene);
        const grid = new THREE.GridHelper(Math.max(64, fitSize * 1.4), Math.round(Math.max(64, fitSize * 1.4) / 16) * 2, 0x27405f, 0x18222f);
        grid.name = 'groundGrid';
        grid.position.set(center.x, box.min.y - 0.02, center.z);
        state.scene.add(grid);
      }
    },
    [loadChunk, bumpStats, reportMissing],
  );

  // 目标区块 / 维度 / 激活状态变化：切到新区块时把相机同步过去并重新取景
  useEffect(() => {
    if (!active) return;
    const state = sceneRef.current;
    if (!state) return;

    const prev = lastTargetRef.current;
    const targetChanged = !prev || prev.worldId !== worldId || prev.dim !== dim || prev.cx !== cx || prev.cz !== cz;
    const distChanged = lastViewDistRef.current !== viewDistance;

    if (targetChanged) {
      lastTargetRef.current = { worldId, dim, cx, cz };
      lastViewDistRef.current = viewDistance;
      centerRef.current = { cx, cz };
      assetsCacheRef.current.clear();

      // 已挂载状态下从地图选了新区块再切回 3D：立即重定位相机并解除旧 fitted 锁
      if (prev !== null && !focusPosition) {
        const targetX = cx * 16 + 8;
        const targetZ = cz * 16 + 8;
        const alreadyNear =
          Math.abs(state.controls.target.x - targetX) <= 24 &&
          Math.abs(state.controls.target.z - targetZ) <= 24;
        if (!alreadyNear) {
          const prevOffset = state.camera.position.clone().sub(state.controls.target);
          const dist = prevOffset.length();
          if (dist < 10 || dist > 200) prevOffset.set(28, 24, 32);
          const nextTarget = new THREE.Vector3(targetX, state.controls.target.y || 64, targetZ);
          state.controls.target.copy(nextTarget);
          state.camera.position.copy(nextTarget).add(prevOffset);
          state.controls.update();
          disposeGrid(state.scene);
          state.fitted = false;
        }
      }

      // 目标区块可能停在「生成到一半」（Status=minecraft:carvers，没有 sections）：
      // 服务端会就近换成有方块的区块，这里把相机中心同步到实际返回的位置。
      void ensureArea(cx, cz).then(() => {
        if (chunksRef.current.has(`${cx},${cz}`)) return;
        const first = chunksRef.current.values().next();
        if (first.done) return;
        const entry = first.value;
        centerRef.current = { cx: entry.cx, cz: entry.cz };
      });
      return;
    }

    if (distChanged || !viewingRef.current.settled) {
      lastViewDistRef.current = viewDistance;
      void ensureArea(centerRef.current.cx, centerRef.current.cz);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [worldId, dim, cx, cz, viewDistance, active]);

  // 外部指定精确方块坐标聚焦（如坐标卡 / 玩家 / 掉落物跳转 3D）
  useEffect(() => {
    if (!active || !focusPosition) return;
    const state = sceneRef.current;
    if (!state) return;
    const [fx, fy, fz] = focusPosition;
    const fcx = Math.floor(fx / 16);
    const fcz = Math.floor(fz / 16);
    const target = new THREE.Vector3(fx + 0.5, fy + 0.5, fz + 0.5);
    const offset = state.camera.position.clone().sub(state.controls.target);
    const len = offset.length();
    if (len < 6 || len > 140) offset.set(18, 15, 21);
    state.controls.target.copy(target);
    state.camera.position.copy(target).add(offset);
    state.controls.update();
    state.fitted = true;
    centerRef.current = { cx: fcx, cz: fcz };
    lastTargetRef.current = { worldId, dim, cx: fcx, cz: fcz };
    onCameraChangeRef.current?.({
      pos: [state.camera.position.x, state.camera.position.y, state.camera.position.z],
      target: [state.controls.target.x, state.controls.target.y, state.controls.target.z],
    });
    void ensureArea(fcx, fcz);
    onFocusHandled?.(focusPosition);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, focusPosition, worldId, dim]);

  // Y 范围变化：清掉现有区块，按新范围重载
  useEffect(() => {
    const state = sceneRef.current;
    if (!state) return;
    if (chunksRef.current.size === 0) return;
    for (const entry of chunksRef.current.values()) {
      entry.solid.geometry.dispose();
      entry.water.geometry.dispose();
      state.scene.remove(entry.solid, entry.water);
    }
    chunksRef.current.clear();
    state.fitted = false;
    void ensureArea(centerRef.current.cx, centerRef.current.cz);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [yRange]);

  // 相机平移 → 换个中心区块增量加载
  useEffect(() => {
    const state = sceneRef.current;
    if (!state) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onChange = () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        const st = sceneRef.current;
        if (!st || !viewingRef.current.settled) return;
        const t = st.controls.target;
        const ccx = Math.floor(t.x / 16);
        const ccz = Math.floor(t.z / 16);
        // 平移滞回：离当前中心至少偏移 >= threshold 个区块才触发补载，避免小范围旋转/微调反复加载卸载
        const threshold = Math.max(2, Math.floor(viewDistanceRef.current / 3));
        if (Math.abs(ccx - centerRef.current.cx) < threshold && Math.abs(ccz - centerRef.current.cz) < threshold) return;
        centerRef.current = { cx: ccx, cz: ccz };
        viewingRef.current.settled = false;
        void ensureArea(ccx, ccz).catch(() => undefined);
      }, 360);
    };
    state.controls.addEventListener('change', onChange);
    return () => {
      state.controls.removeEventListener('change', onChange);
      if (timer) clearTimeout(timer);
    };
  }, [ensureArea]);

  // ------------------------------------------------------------ 拾取
  const pickAt = (clientX: number, clientY: number) => {
    const state = sceneRef.current;
    if (!state) return null;
    const rect = state.renderer.domElement.getBoundingClientRect();
    if (rect.width === 0) return null;
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, state.camera);
    const meshes: THREE.Object3D[] = [];
    for (const entry of chunksRef.current.values()) {
      meshes.push(entry.solid);
      if (entry.unknown.visible) meshes.push(entry.unknown);
      if (entry.water.visible) meshes.push(entry.water);
    }
    const hits = meshes.length ? ray.intersectObjects(meshes, false) : [];
    for (const hit of hits) {
      const key = (hit.object.userData as { chunkKey?: string }).chunkKey;
      const entry = key ? chunksRef.current.get(key) : undefined;
      if (!entry) continue;
      const nrm = hit.face?.normal ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld) : new THREE.Vector3(0, 1, 0);
      const p = hit.point.clone().addScaledVector(nrm, -0.5);
      const wx = Math.floor(p.x);
      const wy = Math.floor(p.y);
      const wz = Math.floor(p.z);
      const lx = wx - entry.lookup.origin[0];
      const ly = wy - entry.lookup.origin[1];
      const lz = wz - entry.lookup.origin[2];
      if (lx < 0 || ly < 0 || lz < 0 || lx >= entry.lookup.w || ly >= entry.lookup.h || lz >= entry.lookup.d) continue;
      const pi = entry.lookup.ids[lx + entry.lookup.w * (lz + entry.lookup.d * ly)];
      if (!pi) continue;
      return {
        entry,
        id: entry.lookup.palettes[pi - 1],
        x: wx,
        y: wy,
        z: wz,
        nx: Math.round(nrm.x),
        ny: Math.round(nrm.y),
        nz: Math.round(nrm.z),
      };
    }
    return null;
  };


  // ------------------------------------------------------------ 选择
  const isAir = (id: string) => id === 'minecraft:air' || id === 'minecraft:cave_air' || id === 'minecraft:void_air';

  const idAt = useCallback((entry: ChunkEntry, x: number, y: number, z: number): string | null => {
    const lx = x - entry.lookup.origin[0];
    const ly = y - entry.lookup.origin[1];
    const lz = z - entry.lookup.origin[2];
    if (lx < 0 || ly < 0 || lz < 0 || lx >= entry.lookup.w || ly >= entry.lookup.h || lz >= entry.lookup.d) return null;
    const pi = entry.lookup.ids[lx + entry.lookup.w * (lz + entry.lookup.d * ly)];
    return pi ? entry.lookup.palettes[pi - 1] ?? null : null;
  }, []);

  const entryAt = useCallback((x: number, z: number): ChunkEntry | undefined => {
    return chunksRef.current.get(`${Math.floor(x / 16)},${Math.floor(z / 16)}`);
  }, []);

  const selectionCenter = useCallback((): [number, number, number] | null => {
    const single = singleRef.current;
    if (single) return [single.x + 0.5, single.y + 0.5, single.z + 0.5];
    const boxes = boxesRef.current;
    if (!boxes.length) return null;
    let min = [Infinity, Infinity, Infinity];
    let max = [-Infinity, -Infinity, -Infinity];
    for (const b of boxes) {
      for (let i = 0; i < 3; i++) {
        min[i] = Math.min(min[i], b.min[i]);
        max[i] = Math.max(max[i], b.max[i]);
      }
    }
    return [(min[0] + max[0] + 1) / 2, (min[1] + max[1] + 1) / 2, (min[2] + max[2] + 1) / 2];
  }, []);

  const rebuildHighlights = useCallback(() => {
    const state = sceneRef.current;
    if (!state) return;
    const group = state.selectionGroup;
    for (const child of [...group.children]) {
      if (child instanceof THREE.LineSegments) {
        child.geometry.dispose();
        (child.material as THREE.Material).dispose();
      }
      group.remove(child);
    }
    const add = (min: [number, number, number], max: [number, number, number], color: number) => {
      const sx = max[0] - min[0] + 1;
      const sy = max[1] - min[1] + 1;
      const sz = max[2] - min[2] + 1;
      const geo = new THREE.EdgesGeometry(new THREE.BoxGeometry(sx + 0.02, sy + 0.02, sz + 0.02));
      const mat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.95, depthTest: false });
      const line = new THREE.LineSegments(geo, mat);
      line.position.set(min[0] + sx / 2, min[1] + sy / 2, min[2] + sz / 2);
      line.renderOrder = 11;
      group.add(line);
    };
    for (const box of boxesRef.current) add(box.min, box.max, 0x4f8cff);
    const single = singleRef.current;
    if (single) add([single.x, single.y, single.z], [single.x, single.y, single.z], 0xf0b429);
  }, []);

  const refreshSelection = useCallback(() => {
    rebuildHighlights();
    const boxes = boxesRef.current;
    const single = singleRef.current;
    const groups = new Map<string, { id: string; nbt: string | null; count: number; positions: [number, number, number][]; truncated: boolean }>();
    const seen = new Set<string>();
    let total = 0;
    let truncated = false;
    let unloaded = 0;
    const MAX_TOTAL = 400_000;
    const MAX_POS = 4000;
    const add = (entry: ChunkEntry, x: number, y: number, z: number) => {
      const id = idAt(entry, x, y, z);
      if (!id || isAir(id)) return;
      const key = `${x},${y},${z}`;
      if (seen.has(key)) return;
      seen.add(key);
      total++;
      if (total > MAX_TOTAL) {
        truncated = true;
        return;
      }
      const nbt = entry.entities.get(key)?.snbt ?? null;
      const gkey = `${id}\u0000${nbt ?? ''}`;
      let g = groups.get(gkey);
      if (!g) {
        g = { id, nbt, count: 0, positions: [], truncated: false };
        groups.set(gkey, g);
      }
      g.count++;
      if (g.positions.length < MAX_POS) g.positions.push([x, y, z]);
      else g.truncated = true;
    };

    for (const box of boxes) {
      for (const entry of chunksRef.current.values()) {
        const ox = entry.lookup.origin[0];
        const oy = entry.lookup.origin[1];
        const oz = entry.lookup.origin[2];
        const x0 = Math.max(box.min[0], ox);
        const x1 = Math.min(box.max[0], ox + entry.lookup.w - 1);
        const y0 = Math.max(box.min[1], oy);
        const y1 = Math.min(box.max[1], oy + entry.lookup.h - 1);
        const z0 = Math.max(box.min[2], oz);
        const z1 = Math.min(box.max[2], oz + entry.lookup.d - 1);
        if (x0 > x1 || y0 > y1 || z0 > z1) continue;
        for (let y = y0; y <= y1 && !truncated; y++) {
          for (let z = z0; z <= z1 && !truncated; z++) {
            for (let x = x0; x <= x1 && !truncated; x++) add(entry, x, y, z);
          }
        }
      }
      // 框选超出已加载区块：提示（不精确）
      const spanX = Math.ceil((box.max[0] - box.min[0] + 1) / 16);
      const spanZ = Math.ceil((box.max[2] - box.min[2] + 1) / 16);
      unloaded += Math.max(0, spanX * spanZ - chunksRef.current.size);
    }
    if (single) {
      const entry = entryAt(single.x, single.z);
      if (entry) {
        const id = idAt(entry, single.x, single.y, single.z) ?? single.id;
        const nbt = entry.entities.get(`${single.x},${single.y},${single.z}`)?.snbt ?? null;
        singleRef.current = { ...single, id, nbt };
        if (id && !isAir(id)) add(entry, single.x, single.y, single.z);
      }
    }
    // 单选也可以单独计数（可能落在框选之外）
    const items: SelectionItem[] = [...groups.values()]
      .map((g) => ({
        key: `${g.id}\u0000${g.nbt ?? ''}`,
        id: g.id,
        count: g.count,
        nbt: g.nbt,
        nbtLength: g.nbt ? g.nbt.length : 0,
        positions: g.positions,
        truncated: g.truncated,
      }))
      .sort((a, b) => b.count - a.count);
    selectionItemsRef.current = items;
    const summary: SelectionSummary = {
      boxes: boxes.map((b) => ({ min: [...b.min] as [number, number, number], max: [...b.max] as [number, number, number] })),
      single: singleRef.current,
      items,
      total,
      unloadedChunks: unloaded,
      truncated,
    };
    selectionSummaryRef.current = summary;
    setSelVersion((v) => v + 1);
    onSelectionChange?.(summary);
    // 注意：选择/取消选择 **不移动相机**（避免“镜头锁定跟随”）；只在开始中键旋转时
    // 把 OrbitControls 的旋转中心悄悄挪到选择中心，屏幕画面保持不变。
  }, [idAt, entryAt, rebuildHighlights, selectionCenter, onSelectionChange]);

  const updatePreview = useCallback((anchor: { x: number; y: number; z: number } | null, current: { x: number; y: number; z: number } | null) => {
    const state = sceneRef.current;
    if (!state) return;
    if (!anchor || !current) {
      state.previewBox.visible = false;
      return;
    }
    const min = [Math.min(anchor.x, current.x), Math.min(anchor.y, current.y), Math.min(anchor.z, current.z)];
    const max = [Math.max(anchor.x, current.x), Math.max(anchor.y, current.y), Math.max(anchor.z, current.z)];
    const sx = max[0] - min[0] + 1;
    const sy = max[1] - min[1] + 1;
    const sz = max[2] - min[2] + 1;
    state.previewBox.visible = true;
    state.previewBox.scale.set(sx, sy, sz);
    state.previewBox.position.set(min[0] + sx / 2, min[1] + sy / 2, min[2] + sz / 2);
  }, []);

  const focusSelection = useCallback(() => {
    const state = sceneRef.current;
    const center = selectionCenter();
    if (!state || !center) return;
    const delta = new THREE.Vector3(center[0] - state.controls.target.x, center[1] - state.controls.target.y, center[2] - state.controls.target.z);
    state.camera.position.add(delta);
    state.controls.target.add(delta);
    state.controls.update();
  }, [selectionCenter]);

  const onHoverCoordRef = useRef(onHoverCoord);
  onHoverCoordRef.current = onHoverCoord;
  // 悬停：Jade + 线框
  useEffect(() => {
    const state = sceneRef.current;
    const host = hostRef.current;
    if (!state || !host) return;
    let raf = 0;
    let last = { x: 0, y: 0 };
    let lastKey = '';
    const update = () => {
      raf = 0;
      const hit = pickAt(last.x, last.y);
      const hostRect = host.getBoundingClientRect();
      if (!hit) {
        setJade(null);
        state.hoverBox.visible = false;
        hoverRef.current = null;
        if (lastKey !== '') {
          lastKey = '';
          onHoverCoordRef.current?.(null);
        }
        return;
      }
      hoverRef.current = { x: hit.x, y: hit.y, z: hit.z, id: hit.id, nx: hit.nx, ny: hit.ny, nz: hit.nz };
      state.hoverBox.visible = true;
      state.hoverBox.position.set(hit.x + 0.5, hit.y + 0.5, hit.z + 0.5);
      setJade({ id: hit.id, x: hit.x, y: hit.y, z: hit.z, mx: last.x - hostRect.left, my: last.y - hostRect.top });
      const key = `${hit.x},${hit.y},${hit.z}`;
      if (key !== lastKey) {
        lastKey = key;
        onHoverCoordRef.current?.({ x: hit.x, y: hit.y, z: hit.z });
      }
    };
    const onMove = (e: PointerEvent) => {
      last = { x: e.clientX, y: e.clientY };
      if (!raf) raf = requestAnimationFrame(update);
    };
    const onLeave = () => {
      setJade(null);
      state.hoverBox.visible = false;
      hoverRef.current = null;
      if (lastKey !== '') {
        lastKey = '';
        onHoverCoordRef.current?.(null);
      }
    };
    state.renderer.domElement.addEventListener('pointermove', onMove);
    state.renderer.domElement.addEventListener('pointerleave', onLeave);
    return () => {
      cancelAnimationFrame(raf);
      state.renderer.domElement.removeEventListener('pointermove', onMove);
      state.renderer.domElement.removeEventListener('pointerleave', onLeave);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 名字缓存（区块集合变化时刷新）
  useEffect(() => {
    const ids = new Set<string>();
    for (const entry of chunksRef.current.values()) for (const id of entry.lookup.palettes) ids.add(id);
    const list = [...ids].slice(0, 600);
    if (!list.length) return;
    void api
      .lookup(list)
      .then((res) => setNames(Object.fromEntries(Object.entries(res.items).map(([id, it]) => [id, it.nameZh || it.name || id]))))
      .catch(() => undefined);
  }, [stats.chunks]);

  /**
   * 水平 XZ 平面平移 + 指针速度曲线 + 缩放微调 + 单帧最大位移硬上限：
   *  - 慢拖（< 80 px/s）：~0.24x，精细定位
   *  - 常规拖拽（~500 px/s）：~0.60x，稳重跟手
   *  - 快速甩动（>= 1100 px/s）：封顶 1.20x，并按距离做单次位移硬限制防止飞出画面
   */
  const panVelRef = useRef<{ lastT: number; smoothPxPerSec: number }>({ lastT: 0, smoothPxPerSec: 0 });
  const panByPixels = useCallback((dx: number, dy: number) => {
    const state = sceneRef.current;
    if (!state) return;
    if (!dx && !dy) return;
    const now = performance.now();
    const vel = panVelRef.current;
    const dt = vel.lastT ? Math.max(4, Math.min(80, now - vel.lastT)) : 16;
    vel.lastT = now;
    const instPxPerSec = (Math.hypot(dx, dy) / dt) * 1000;
    vel.smoothPxPerSec = vel.smoothPxPerSec * 0.7 + instPxPerSec * 0.3;
    const t = Math.max(0, Math.min(1, (vel.smoothPxPerSec - 80) / 1020));
    const accelGain = 0.24 + Math.pow(t, 1.4) * 0.96;

    const cam = state.camera;
    const dist = cam.position.distanceTo(state.controls.target);
    const effDist = Math.max(dist, 14);
    // 远距轻度收敛，避免高空视角轻扫就飞出几十个区块
    const zoomScale = dist > 90 ? Math.max(0.55, 90 / dist) : 1.0;
    const h = state.renderer.domElement.clientHeight || 1;
    const factor = ((2 * effDist * Math.tan((cam.fov * Math.PI) / 360)) / h) * accelGain * zoomScale;
    const right = new THREE.Vector3().setFromMatrixColumn(cam.matrix, 0);
    right.y = 0;
    if (right.lengthSq() > 1e-6) right.normalize();
    const forward = new THREE.Vector3().crossVectors(cam.up, right).normalize();
    const delta = right.multiplyScalar(-dx * factor).add(forward.multiplyScalar(dy * factor));
    // 单次事件位移硬上限：防止鼠标抖动或卡顿恢复时突然瞬移
    const maxStep = Math.max(1.5, Math.min(16, dist * 0.12));
    const stepLen = delta.length();
    if (stepLen > maxStep) delta.multiplyScalar(maxStep / stepLen);
    cam.position.add(delta);
    state.controls.target.add(delta);
    state.controls.update();
    state.fitted = true;
    onCameraChangeRef.current?.({
      pos: [cam.position.x, cam.position.y, cam.position.z],
      target: [state.controls.target.x, state.controls.target.y, state.controls.target.z],
    });
  }, []);

  // ------------------------------------------------------------ 选择交互（左键 / 右键）
  useEffect(() => {
    const state = sceneRef.current;
    if (!state) return;
    const el = state.renderer.domElement;
    const onDown = (e: PointerEvent) => {
      lastPointerRef.current = { x: e.clientX, y: e.clientY };
      if (e.button === 0 && editRef.current.mode === 'off') {
        const hit = pickAt(e.clientX, e.clientY);
        dragSelRef.current = {
          button: 0,
          startX: e.clientX,
          startY: e.clientY,
          anchor: hit ? { x: hit.x, y: hit.y, z: hit.z } : null,
          current: null,
          active: false,
          moved: false,
          startTarget: [state.controls.target.x, state.controls.target.y, state.controls.target.z],
        };
      } else if (e.button === 1) {
        // 中键开始旋转：仅当选择中心在当前视角附近时才把旋转轴切过去，避免远处的选中方块导致甩视角
        const center = selectionCenter();
        if (center) {
          const delta = new THREE.Vector3(
            center[0] - state.controls.target.x,
            center[1] - state.controls.target.y,
            center[2] - state.controls.target.z,
          );
          const dist = state.camera.position.distanceTo(state.controls.target);
          if (delta.lengthSq() > 0.01 && delta.length() <= Math.max(48, dist * 1.2)) {
            state.camera.position.add(delta);
            state.controls.target.add(delta);
            const offset = state.camera.position.clone().sub(state.controls.target);
            if (offset.lengthSq() > 1e-6 && Math.abs(offset.length() - dist) > 1e-3) {
              offset.setLength(dist);
              state.camera.position.copy(state.controls.target).add(offset);
            }
            state.controls.update();
          }
        }
      } else if (e.button === 2) {
        rightDragRef.current = { x: e.clientX, y: e.clientY, moved: false };
        manualPanRef.current = { x: e.clientX, y: e.clientY };
        panVelRef.current = { lastT: performance.now(), smoothPxPerSec: 0 };
      }
    };
    const onMove = (e: PointerEvent) => {
      const prevButtons = prevButtonsRef.current;
      prevButtonsRef.current = e.buttons;
      const d = dragSelRef.current;
      // 统一右键平移入口：普通右键拖拽与左键框选中按右键都走同一条速度曲线
      if ((e.buttons & 2) && !(prevButtons & 2) && !manualPanRef.current) {
        manualPanRef.current = { x: e.clientX, y: e.clientY };
        panVelRef.current = { lastT: performance.now(), smoothPxPerSec: 0 };
      }
      if (manualPanRef.current) {
        if (!(e.buttons & 2)) {
          manualPanRef.current = null;
        } else {
          const mp = manualPanRef.current;
          panByPixels(e.clientX - mp.x, e.clientY - mp.y);
          mp.x = e.clientX;
          mp.y = e.clientY;
          const hit = pickAt(e.clientX, e.clientY);
          if (d?.anchor && hit) {
            d.current = { x: hit.x, y: hit.y, z: hit.z };
            updatePreview(d.anchor, d.current);
          }
        }
      }
      lastPointerRef.current = { x: e.clientX, y: e.clientY };
      if (d && d.button === 0) {
        if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) > 4) d.moved = true;
        if (d.moved && d.anchor) {
          d.active = true;
          const hit = pickAt(e.clientX, e.clientY);
          if (hit) {
            d.current = { x: hit.x, y: hit.y, z: hit.z };
            updatePreview(d.anchor, d.current);
          }
        }
      }
      const r = rightDragRef.current;
      if (r && Math.hypot(e.clientX - r.x, e.clientY - r.y) > 4) r.moved = true;
    };
    const onUp = (e: PointerEvent) => {
      if (e.button === 0) {
        const d = dragSelRef.current;
        dragSelRef.current = null;
        updatePreview(null, null);
        if (!d) return;
        if (d.active && d.anchor && d.current) {
          const min: [number, number, number] = [
            Math.min(d.anchor.x, d.current.x),
            Math.min(d.anchor.y, d.current.y),
            Math.min(d.anchor.z, d.current.z),
          ];
          const max: [number, number, number] = [
            Math.max(d.anchor.x, d.current.x),
            Math.max(d.anchor.y, d.current.y),
            Math.max(d.anchor.z, d.current.z),
          ];
          // 只保留 1 个框选区域：新框选直接替换旧的（配合单选，最多两个选择）
          boxesRef.current = [{ min, max }];
          refreshSelection();
        } else if (!d.moved && d.anchor) {
          const entry = entryAt(d.anchor.x, d.anchor.z);
          const id = entry ? idAt(entry, d.anchor.x, d.anchor.y, d.anchor.z) : null;
          if (id && !isAir(id)) {
            singleRef.current = { ...d.anchor, id, nbt: entry?.entities.get(`${d.anchor.x},${d.anchor.y},${d.anchor.z}`)?.snbt ?? null };
            try {
              refreshSelection();
            } catch (err) {
              console.error('[sel] refresh failed', err);
            }
          }
        }
      } else if (e.button === 2) {
        const r = rightDragRef.current;
        rightDragRef.current = null;
        if (!r || r.moved) return; // 右键拖拽 = 平移，不取消选择
        const hit = pickAt(e.clientX, e.clientY);
        const prevSingle = singleRef.current;
        const res = cancelSelectionAt(
          { boxes: boxesRef.current, single: prevSingle },
          hit ? { x: hit.x, y: hit.y, z: hit.z } : null,
        );
        if (!res.changed) return;
        boxesRef.current = res.next.boxes;
        singleRef.current = res.next.single
          ? prevSingle && prevSingle.x === res.next.single.x && prevSingle.y === res.next.single.y && prevSingle.z === res.next.single.z
            ? prevSingle
            : { ...res.next.single, id: '', nbt: null }
          : null;
        refreshSelection();
      }
    };
    // 右键平移时相机在动：框选落点跟着视图走（起点不变）
    const onChange = () => {
      const d = dragSelRef.current;
      if (!d?.active || !d.anchor) return;
      const hit = pickAt(lastPointerRef.current.x, lastPointerRef.current.y);
      if (hit) {
        d.current = { x: hit.x, y: hit.y, z: hit.z };
        updatePreview(d.anchor, d.current);
      }
    };
    // 第二个按键（右键）不会触发 pointerdown：用 mouse 事件接管「框选中平移」
    const onMouseDown = (e: MouseEvent) => {
      if (e.button === 2 && dragSelRef.current?.active) {
        manualPanRef.current = { x: e.clientX, y: e.clientY };
      }
    };
    const onMouseUp = (e: MouseEvent) => {
      if (e.button === 2) manualPanRef.current = null;
    };
    el.addEventListener('mousedown', onMouseDown);
    el.addEventListener('mouseup', onMouseUp);
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    state.controls.addEventListener('change', onChange);
    return () => {
      el.removeEventListener('mousedown', onMouseDown);
      el.removeEventListener('mouseup', onMouseUp);
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      state.controls.removeEventListener('change', onChange);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshSelection, updatePreview, panByPixels]);

  // ------------------------------------------------------------ 点击编辑
  const pointerDown = useRef<{ x: number; y: number; button: number } | null>(null);
  useEffect(() => {
    const state = sceneRef.current;
    if (!state) return;
    const el = state.renderer.domElement;
    const onDown = (e: PointerEvent) => {
      pointerDown.current = { x: e.clientX, y: e.clientY, button: e.button };
    };
    const onUp = async (e: PointerEvent) => {
      const down = pointerDown.current;
      pointerDown.current = null;
      const mode = editRef.current.mode;
      if (!down || mode === 'off' || down.button !== 0) return;
      if (Math.abs(e.clientX - down.x) > 4 || Math.abs(e.clientY - down.y) > 4) return;
      const hit = pickAt(e.clientX, e.clientY);
      if (!hit) return;
      const edits =
        mode === 'break'
          ? [{ x: hit.x, y: hit.y, z: hit.z, id: 'minecraft:air' }]
          : [{ x: hit.x + hit.nx, y: hit.y + hit.ny, z: hit.z + hit.nz, id: editRef.current.placeId.trim() || 'minecraft:stone' }];
      try {
        setStatus(mode === 'break' ? '破坏方块…' : '放置方块…');
        const res = await api.setBlocks(worldId, dim, hit.entry.cx, hit.entry.cz, edits);
        if (res.changed === 0) {
          setStatus('');
          return;
        }
        onEdited?.();
        const entry = hit.entry;
        disposeChunk(state.scene, entry);
        chunksRef.current.delete(entry.key);
        const reloaded = await loadChunk(entry.cx, entry.cz, ++viewingRef.current.generation);
        if (reloaded) {
          state.scene.add(reloaded.solid, reloaded.water, reloaded.unknown);
          chunksRef.current.set(reloaded.key, reloaded);
        }
        bumpStats();
        if (boxesRef.current.length || singleRef.current) refreshSelection();
        setStatus('');
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        setStatus('');
      }
    };
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointerup', onUp);
    return () => {
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointerup', onUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadChunk, bumpStats, onEdited, worldId, dim]);

  const reloadAll = useCallback(async () => {
    const state = sceneRef.current;
    if (!state) return;
    // 三层都要清：只移除 solid/water 会把缺材质几何留在场景里（越切越卡）
    for (const entry of chunksRef.current.values()) disposeChunk(state.scene, entry);
    chunksRef.current.clear();
    // 保留当前相机：重载/撤销后不应该把视角拉回自动取景
    await ensureArea(centerRef.current.cx, centerRef.current.cz);
    if (boxesRef.current.length || singleRef.current) refreshSelection();
  }, [ensureArea, refreshSelection]);

  useImperativeHandle(ref, () => ({
    applyBlockNbtAt: async (positions, snbt) => {
      const targets: [number, number, number][] = [];
      const seen = new Set<string>();
      for (const [x, y, z] of positions) {
        const key = `${x},${y},${z}`;
        if (seen.has(key)) continue;
        seen.add(key);
        targets.push([x, y, z]);
      }
      if (!targets.length) return { changed: 0 };
      setStatus(`写入 NBT（${targets.length} 个方块）…`);
      try {
        const res = await api.setBlockNbt(worldId, dim, targets, snbt);
        if (!res.changed) {
          setStatus('');
          return { changed: 0 };
        }
        onEdited?.();
        const keys = new Set(targets.map(([x, , z]) => `${Math.floor(x / 16)},${Math.floor(z / 16)}`));
        const state = sceneRef.current;
        for (const key of keys) {
          const entry = chunksRef.current.get(key);
          if (!entry || !state) continue;
          disposeChunk(state.scene, entry);
          chunksRef.current.delete(entry.key);
          const reloaded = await loadChunk(entry.cx, entry.cz, ++viewingRef.current.generation);
          if (reloaded) {
            state.scene.add(reloaded.solid, reloaded.water, reloaded.unknown);
            chunksRef.current.set(reloaded.key, reloaded);
          }
        }
        bumpStats();
        refreshSelection();
        setStatus('');
        return { changed: res.changed };
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        setStatus('');
        return { changed: 0 };
      }
    },
    focusSelection,
    focusBlock: (x, y, z) => {
      const st = sceneRef.current;
      if (!st) return;
      const target = new THREE.Vector3(x + 0.5, y + 0.5, z + 0.5);
      const delta = target.clone().sub(st.controls.target);
      st.camera.position.add(delta);
      st.controls.target.copy(target);
      st.controls.update();
    },
    reload: reloadAll,
    saveScreenshot: () => {
      const state = sceneRef.current;
      if (!state) return;
      state.renderer.render(state.scene, state.camera);
      const a = document.createElement('a');
      a.href = state.renderer.domElement.toDataURL('image/png');
      a.download = `chunk-${centerRef.current.cx}-${centerRef.current.cz}.png`;
      a.click();
    },
  }));

  const infoText =
    `${dim} · 中心 ${centerRef.current.cx},${centerRef.current.cz} · 视距 ${viewDistance * 2 + 1}×${viewDistance * 2 + 1} · Y ` +
    `${yRange.min}..${yRange.max} · ${stats.chunks} 区块 · ${stats.blocks.toLocaleString()} 方块 · ${stats.faces.toLocaleString()} 面` +
    (stats.ms ? ` · ${stats.ms}ms` : '') +
    (selectionSummaryRef.current && selectionSummaryRef.current.total > 0
      ? ` · 选择 ${selectionSummaryRef.current.total.toLocaleString()} 方块 / ${selectionSummaryRef.current.items.length} 类`
      : '');

  const panel = (
    <div className={`viewer ${inline ? 'inline' : ''}`}>
      <header className="viewer-header">
        <div className="viewer-info-bar" title={`3D 区块 ${label ?? ''} ${infoText}`}>
          <span className="viewer-title">3D 区块 {label ? <span className="hint">{label}</span> : null}</span>
          <span className="viewer-sub mono">{infoText}</span>
        </div>
        <div className="viewer-controls-bar">
        <label className="hint" title="以相机目标为中心的水平加载范围">
          视距
          <select value={viewDistance} onChange={(e) => setViewDistance(Number(e.target.value))} style={{ marginLeft: 4 }}>
            {[1, 2, 3, 4, 6, 8, 10, 12].map((n) => (
              <option key={n} value={n}>
                {n * 2 + 1}×{n * 2 + 1}
              </option>
            ))}
          </select>
        </label>
        <label className="hint" title="3D 相机视场角（越小越远摄）">
          视场
          <input
            type="range"
            min={30}
            max={95}
            value={fov}
            onChange={(e) => setFov(Number(e.target.value))}
            style={{ width: 70, margin: '0 2px 0 4px' }}
          />
          <span className="mono">{fov}°</span>
        </label>
        <label className="hint" title="只加载这个高度区间内的 section（-64..320）">
          Y
          <input
            type="number"
            className="mono"
            value={yMinInput}
            onChange={(e) => setYMinInput(Number(e.target.value))}
            style={{ width: 52, height: 20, margin: '0 2px 0 4px', fontSize: 11 }}
          />
          –
          <input
            type="number"
            className="mono"
            value={yMaxInput}
            onChange={(e) => setYMaxInput(Number(e.target.value))}
            style={{ width: 52, height: 20, margin: '0 4px', fontSize: 11 }}
          />
          <button
            className="tiny"
            onClick={() => {
              const lo = Math.max(-64, Math.min(320, Math.min(yMinInput, yMaxInput)));
              const hi = Math.max(-64, Math.min(320, Math.max(yMinInput, yMaxInput)));
              setYMinInput(lo);
              setYMaxInput(hi);
              setYRange({ min: lo, max: hi });
            }}
          >
            应用
          </button>
        </label>
        <label className="hint" title="纹理各向异性过滤（显卡上限）">
          各向异性
          <select value={anisotropy} onChange={(e) => setAnisotropy(Number(e.target.value))} style={{ marginLeft: 4 }}>
            {[1, 2, 4, 8, 16].filter((v) => v <= maxAnisotropyRef.current).map((v) => (
              <option key={v} value={v}>
                {v}×
              </option>
            ))}
          </select>
        </label>
        <label className="hint" title="锐利会关闭 mipmap：远处不再出现图集渗色的白边，代价是轻微闪烁">
          纹理
          <select value={textureFilter} onChange={(e) => setTextureFilter(e.target.value as 'sharp' | 'smooth')} style={{ marginLeft: 4 }}>
            <option value="sharp">锐利</option>
            <option value="smooth">平滑</option>
          </select>
        </label>
        <label className="hint" style={{ display: 'flex', gap: 4, alignItems: 'center' }} title="WASD 平移视点（Space/E 上升，Shift/Q 下降，按住 Ctrl 加速）">
          <input
            type="checkbox"
            checked={wasd}
            onChange={(e) => {
              setWasd(e.target.checked);
              // 勾完焦点还在 checkbox 上：输入框里的键会被 isTyping 拦掉，WASD 立刻失效
              e.currentTarget.blur();
            }}
          />
          WASD
        </label>
        {wasd ? (
          <label className="hint" title="每秒移动的方块数">
            速度
            <select value={wasdSpeed} onChange={(e) => setWasdSpeed(Number(e.target.value))} style={{ marginLeft: 4 }}>
              {[4, 8, 12, 24, 48].map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="hint" style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
          <input type="checkbox" checked={showTransparent} onChange={(e) => setShowTransparent(e.target.checked)} />
          透明层
        </label>
        <label
          className="hint"
          style={{ display: 'flex', gap: 4, alignItems: 'center' }}
          title="内容包里没有材质的模组方块（整片 hash 纯色）。关掉可以省掉大部分三角面"
        >
          <input
            type="checkbox"
            checked={showUnknown}
            onChange={(e) => {
              setShowUnknown(e.target.checked);
              void reloadAll();
            }}
          />
          缺材质
        </label>
        </div>
      </header>
      <div className="canvas-wrap" ref={hostRef}>
        {status ? <div className="viewer-status-pill">{status}</div> : null}
        {error ? (
          <div className="viewer-status error">
            <span>{error}</span>
            <button
              className="tiny"
              onClick={() => {
                setError(null);
                void reloadAll();
              }}
            >
              重试
            </button>
          </div>
        ) : null}
        {jade ? (
          <div className="jade" style={{ left: jade.mx + 16, top: jade.my + 16 }}>
            <div className="jade-head">
              <ItemIcon id={jade.id} size={26} />
              <div>
                <div className="jade-name">{names[jade.id] ?? jade.id}</div>
                <div className="jade-id mono">{jade.id}</div>
              </div>
            </div>
            <div className="jade-meta mono">
              X {jade.x} · Y {jade.y} · Z {jade.z}
            </div>
          </div>
        ) : null}
        <div className="viewer-help">
          左键点选 / 按住拖拽框选 · 中键旋转 · 右键拖拽平移 · 右键点选区取消 · 滚轮缩放
          {wasd ? ' · WASD 移动（Space/E 上升、Shift/Q 下降、Ctrl 加速）' : ''}
        </div>
      </div>
    </div>
  );

  if (inline) return panel;
  return (
    <div className="viewer-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      {panel}
    </div>
  );
});
