import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, downloadExport, httpApi, setApi } from './api';
import type {
  AppConfigInfo,
  ContainerDetailView,
  ContainerRecord,
  DropRecord,
  DropSummary,
  DryRunReport,
  ItemStackView,
  RegionInfo,
  RegionView,
  ScanJob,
  WorldSummary,
} from './types';
import { loadAtlas } from './components/ItemIcon';
import { ContainerList } from './components/ContainerList';
import { SelectionGrid } from './components/SelectionGrid';
import { BlockNbtDialog } from './components/BlockNbtDialog';
import { ContainerDetail } from './components/ContainerDetail';
import { ItemPicker } from './components/ItemPicker';
import { DryRunDialog } from './components/DryRunDialog';
import { CoordCard, type CoordPoint, type PointerCoord } from './components/CoordCard';
import { TeamChunksDialog } from './components/TeamChunksDialog';
import { EntityDropsDialog } from './components/EntityDropsDialog';
import { LeftSidebar } from './components/LeftSidebar';
import { DropPanel } from './components/DropPanel';
import { OnlineOps } from './components/OnlineOps';
import { PlayerDialog } from './components/PlayerDialog';
import { ItemTooltipHost } from './components/ItemTooltip';
import { McsmDialog, type McsmOpenContext } from './components/McsmDialog';
import { getServerAuth, saveServerAuth } from './mcsm-credentials';
import type { ChunkViewerHandle } from './three/ChunkViewer';
import { SourceSelector } from './components/SourceSelector';
import { Modal } from './components/Modal';
import { PaneBoundary } from './components/PaneBoundary';
import { LocalEditor } from './local/local-api';
import { openRemoteWorld } from './local/remote';
import {
  clearSession,
  listSources,
  loadSession,
  saveSession,
  saveSessionSync,
  saveSources,
  type CameraState,
  type MapViewState,
  type SavedSession,
  type SavedSource,
} from './state/session-store';
import { makeMcsmSource, normalizeServerBase, normalizeWorldPath, upsertSource } from './state/source-model';
import {
  APP_BUILD_ID,
  APP_VERSION,
  fetchRemoteVersion,
  forceReloadApp,
  isNewerVersion,
  type RemoteVersionInfo,
} from './version';
import type { BlockChange, DimensionInfo, SelectionSummary } from './types';
import { summarizeMissing, type MissingAssets } from './missing-assets';
import type { JTag } from './components/nbt/jtag';
import { chunkIndex } from './util';
/** 3D 预览按需加载：three.js 体积大，不进首屏包 */
const loadChunkViewer = () => import('./three/ChunkViewer').then((m) => ({ default: m.ChunkViewer }));
const ChunkViewer = lazy(loadChunkViewer);
const MapView = lazy(() => import('./map/MapView').then((m) => ({ default: m.MapView })));
import { disposeAllTileStores, getTileStore } from './map/tile-store';
import { ensurePackBase, onPackBaseChange } from './pack/pack-base';

type Toast = { id: number; message: string; kind: 'info' | 'error' | 'success' };

interface ActiveMcsm {
  connectionId: string;
  base: string;
  instanceUuid: string;
  remoteWorld: string;
  label: string;
  daemonName?: string;
}

class McsmNoAuthError extends Error {
  constructor(public readonly base: string) {
    super(`本机未保存 ${base} 的 apikey`);
  }
}

function mergeDims(a: DimensionInfo[], b: DimensionInfo[]): DimensionInfo[] {
  const map = new Map(a.map((d) => [d.id, d]));
  for (const d of b) if (!map.has(d.id)) map.set(d.id, d);
  const rank = (id: string) => (id === 'minecraft:overworld' ? 0 : id === 'minecraft:the_nether' ? 1 : id === 'minecraft:the_end' ? 2 : 3);
  return [...map.values()].sort((x, y) => rank(x.id) - rank(y.id) || x.id.localeCompare(y.id));
}

export function App() {
  const [config, setConfig] = useState<AppConfigInfo | null>(null);
  const [pathInput, setPathInput] = useState('');
  const [world, setWorld] = useState<WorldSummary | null>(null);
  const [dim, setDim] = useState<string | null>(null);
  const [regions, setRegions] = useState<RegionInfo[]>([]);
  const [regionName, setRegionName] = useState<string | null>(null);
  const [regionView, setRegionView] = useState<RegionView | null>(null);
  const regionRead = useRef(0);
  const [chunkIndexSel, setChunkIndexSel] = useState<number | null>(null);
  const [containers, setContainers] = useState<ContainerRecord[]>([]);
  const [containerQuery, setContainerQuery] = useState('');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [detail, setDetail] = useState<ContainerDetailView | null>(null);
  const [selectedSlot, setSelectedSlot] = useState<number | null>(null);
  const [picker, setPicker] = useState<{ slot: number } | null>(null);
  const [initialTab, setInitialTab] = useState<'items' | 'tree' | 'raw'>('items');
  const [dryRun, setDryRun] = useState<DryRunReport | null>(null);
  const [showMcsm, setShowMcsm] = useState(false);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [mcsmDialogMode, setMcsmDialogMode] = useState<'connect' | 'switch'>('connect');
  const [mcsmInitial, setMcsmInitial] = useState<{ base?: string; worldPath?: string; instanceUuid?: string } | null>(null);
  const [localMode, setLocalMode] = useState(false);
  /** 远程（MCSM 按需）模式：地图不能整世界拼接 */
  const [remoteMode, setRemoteMode] = useState(false);
  /** 同 remoteMode 的同步镜像：openPath 里立刻要用，不能等 setState 生效 */
  const remoteRef = useRef(false);
  const setRemote = useCallback((value: boolean) => {
    remoteRef.current = value;
    setRemoteMode(value);
  }, []);
  /** 统一来源模型：本地文件夹 / MCSM 都在这一个下拉里切换 */
  const [sources, setSources] = useState<SavedSource[]>([]);
  const [sourceId, setSourceId] = useState<string | null>(null);
  const [savedSession, setSavedSession] = useState<SavedSession | null>(null);
  const [initialMap, setInitialMap] = useState<MapViewState | null>(null);
  const [initialCamera, setInitialCamera] = useState<CameraState | null>(null);
  const handleRef = useRef<FileSystemDirectoryHandle | null>(null);
  const mapViewRef = useRef<MapViewState | null>(null);
  const cameraRef = useRef<CameraState | null>(null);
  const [mcsm, setMcsmRaw] = useState<ActiveMcsm | null>(null);
  const mcsmRef = useRef<ActiveMcsm | null>(null);
  const setMcsm = useCallback((next: ActiveMcsm | null | ((prev: ActiveMcsm | null) => ActiveMcsm | null)) => {
    setMcsmRaw((prev) => {
      const value = typeof next === 'function' ? next(prev) : next;
      mcsmRef.current = value;
      return value;
    });
  }, []);
  /** 世界打开序号：切换实例时自增，拦截上一个世界仍在后台跑的维度回调 */
  const openSeqRef = useRef(0);
  /** 后台发现的自定义维度（openPath 完成前先存这里） */
  const pendingDimsRef = useRef<DimensionInfo[]>([]);
  const [job, setJob] = useState<ScanJob | null>(null);
  const [centerView, setCenterView] = useState<'map' | '3d'>('map');
  /** MCSM 连接被面板清理：显示常驻提示条，而不是只弹一次 toast */
  const [connectionLost, setConnectionLost] = useState(false);
  /** 地图瓦片刷新：只重烘受影响的 region，不再整屏重下 */
  const [mapRefresh, setMapRefresh] = useState<{ names: string[]; nonce: number } | null>(null);
  /** 左栏点「合并后的区块组」→ 地图取景到这一组 */
  const [mapFit, setMapFit] = useState<{ names: string[]; nonce: number } | null>(null);
  const [retained3d, setRetained3d] = useState<{ key: string; cx: number; cz: number } | null>(null);
  const [focus3d, setFocus3d] = useState<{ key: string; pos: [number, number, number] } | null>(null);
  /** 3D 当前选择 / 已修改 / 右栏标签 */
  const [selection, setSelection] = useState<SelectionSummary | null>(null);
  const [changes, setChanges] = useState<BlockChange[]>([]);
  const [rightTab, setRightTab] = useState<'selection' | 'modified' | 'container' | 'drops'>('selection');
  const [drops, setDrops] = useState<DropRecord[]>([]);
  const [dropSummary, setDropSummary] = useState<DropSummary | null>(null);
  const [dropsBusy, setDropsBusy] = useState(false);
  const [showTeamChunks, setShowTeamChunks] = useState(false);
  const [showEntityDrops, setShowEntityDrops] = useState(false);
  const [showPlayers, setShowPlayers] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [missingMenuOpen, setMissingMenuOpen] = useState(false);
  const [pointerCoord, setPointerCoord] = useState<PointerCoord | null>(null);
  const [centerCoord, setCenterCoord] = useState<CoordPoint | null>(null);
  const [remoteVer, setRemoteVer] = useState<RemoteVersionInfo | null>(null);
  const [verDismissed, setVerDismissed] = useState(false);
  const [autoRestoring, setAutoRestoring] = useState<string | null>(null);
  const autoRestoreCancelled = useRef(false);
  const autoRestoreTried = useRef(false);
  const [teamDialogId, setTeamDialogId] = useState<string | null>(null);
  const [teamView, setTeamView] = useState<import('./types').TeamChunksView | null>(null);
  const [teamLoading, setTeamLoading] = useState(false);
  const [teamError, setTeamError] = useState<string | null>(null);
  const [teamReloadSeq, setTeamReloadSeq] = useState(0);
  const [jumpFocus, setJumpFocus] = useState<{ x: number; z: number; nonce: number; zoom?: number } | null>(null);
  const [nbtTarget, setNbtTarget] = useState<import('./components/BlockNbtDialog').BlockNbtTarget | null>(null);
  /** 方块编辑面板的执行方式：在线（命令）/ 离线（改 .mca） */
  const [applyMode, setApplyMode] = useState<import('./components/OnlineOps').ApplyMode>('offline');
  /** 素材根目录版本（切到别的 MC 版本时自增，让图集/3D 重新解析） */
  const [packRev, setPackRev] = useState(0);
  /** 内容包缺素材的模组（地图/3D 上报） */
  const [missingAssets, setMissingAssets] = useState<MissingAssets | null>(null);
  const viewerRef = useRef<ChunkViewerHandle>(null);
  useEffect(() => onPackBaseChange(() => setPackRev((n) => n + 1)), []);
  // 素材按 MC 版本分目录：优先当前存档版本，找不到回退最高版本
  useEffect(() => {
    void ensurePackBase(world?.meta.versionName ?? null);
  }, [world?.meta.versionName]);
    const [busy, setBusy] = useState<string | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastSeq = useRef(0);

  const toast = useCallback((message: string, kind: Toast['kind'] = 'info') => {
    const id = ++toastSeq.current;
    setToasts((prev) => [...prev.slice(-3), { id, message, kind }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), kind === 'error' ? 9000 : 4000);
  }, []);

  const fail = useCallback(
    (err: unknown) => {
      const message = err instanceof ApiError ? err.message : (err as Error)?.message ?? String(err);
      toast(message, 'error');
    },
    [toast],
  );

  /** 方块改动后只刷新受影响的 .mca 瓦片（地图与 3D 共用同一份 store）。 */
  const refreshMapTiles = useCallback((names: Iterable<string>) => {
    const list = [...new Set(names)];
    if (!list.length) return;
    setMapRefresh((prev) => ({ names: list, nonce: (prev?.nonce ?? 0) + 1 }));
  }, []);

  const checkUpdate = useCallback(
    async (manual = false) => {
      const next = await fetchRemoteVersion();
      if (!next) {
        if (manual) toast(`当前版本 v${APP_VERSION} (${APP_BUILD_ID})`, 'info');
        return;
      }
      if (isNewerVersion(next)) {
        setRemoteVer(next);
        setVerDismissed(false);
        if (manual) toast(`发现新版本 v${next.version} (${next.buildId})，请强制刷新更新资源`, 'info');
      } else if (manual) {
        toast(`已是最新版本 v${APP_VERSION} (${APP_BUILD_ID})`, 'success');
      }
    },
    [toast],
  );

  useEffect(() => {
    const first = window.setTimeout(() => void checkUpdate(false), 2500);
    const interval = window.setInterval(() => void checkUpdate(false), 5 * 60 * 1000);
    const onVis = () => {
      if (document.visibilityState === 'visible') void checkUpdate(false);
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [checkUpdate]);

  useEffect(() => {
    if (!moreMenuOpen) return;
    const close = () => setMoreMenuOpen(false);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [moreMenuOpen]);

  useEffect(() => {
    if (!missingMenuOpen) return;
    const close = () => setMissingMenuOpen(false);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [missingMenuOpen]);

  // ---------------------------------------------------------------- 初始化

  useEffect(() => {
    void (async () => {
      const [sessionVal, kept] = await Promise.all([
        loadSession().catch(() => null),
        listSources().catch(() => [] as SavedSource[]),
      ]);
      setSources(kept);
      if (sessionVal) setSavedSession(sessionVal);

      // F5 刷新 / 重载自动保留现场（URL 没指定 ?world= 时）
      const params = new URLSearchParams(location.search);
      const hasUrlWorld = Boolean(params.get('world') ?? params.get('path'));
      if (!hasUrlWorld && sessionVal && !autoRestoreTried.current) {
        autoRestoreTried.current = true;
        void autoRestoreOnBoot(sessionVal, kept);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void loadAtlas();
    api
      .config()
      .then((c) => {
        setConfig(c);
        const guess = c.allowedRoots?.[0] ?? '';
        setPathInput((prev) => prev || guess);
        const params = new URLSearchParams(location.search);
        const auto = params.get('world') ?? params.get('path');
        if (auto) void openPath(auto, params);
      })
      .catch(fail);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const dims = world?.dims ?? [];

  const refreshWorld = useCallback(async (worldId: string) => {
    const next = await api.world(worldId);
    setWorld(next);
    return next;
  }, []);



  /** 统一来源模型：把当前来源写进下拉（IndexedDB v2），按服务器地址 + 实例 UUID + 世界路径严格去重。 */
  const persistSource = useCallback(async (source: SavedSource) => {
    setSourceId(source.id);
    try {
      const prev = await listSources();
      const next = upsertSource(prev, source);
      await saveSources(next);
      setSources(next);
    } catch {
      /* 无 IndexedDB（隐私模式）时只影响“记住来源” */
    }
  }, []);

  /**
   * 获取指向指定「服务器地址 + 实例 UUID」的可用 MCSM 连接：
   *  1) 优先复用同服务器现有连接或来源记录的 connectionId，并显式调用 mcsmSelect 切到目标实例；
   *  2) 连接过期或不同服务器时，用该服务器独立缓存的 apikey 自动静默建连并选中目标实例；
   *  3) 未缓存该服 apikey 时抛出 McsmNoAuthError，引导用户输入。
   */
  const ensureMcsmConnection = useCallback(
    async (target: { base: string; instanceUuid: string; preferredCid?: string }): Promise<{ connectionId: string; base: string }> => {
      const normBase = normalizeServerBase(target.base);
      const uuid = target.instanceUuid.trim();
      if (!normBase || !uuid) throw new Error('MCSM 来源信息不完整，请重新连接');

      const candidates: string[] = [];
      const cur = mcsmRef.current;
      if (cur?.connectionId && normalizeServerBase(cur.base) === normBase) {
        candidates.push(cur.connectionId);
      }
      if (target.preferredCid && !candidates.includes(target.preferredCid)) {
        candidates.push(target.preferredCid);
      }

      for (const cid of candidates) {
        try {
          const res = await httpApi.mcsmSelect(cid, uuid);
          const actualBase = normalizeServerBase(res.config.base);
          if (!actualBase || actualBase === normBase) {
            return { connectionId: cid, base: actualBase || normBase };
          }
        } catch {
          /* 连接已过期或不属于该实例，尝试下一个或重连 */
        }
      }

      const auth = getServerAuth(normBase);
      if (!auth) throw new McsmNoAuthError(normBase);
      const conn = await httpApi.mcsmConnect({ base: auth.base, apikey: auth.apikey, insecure: auth.insecure });
      await httpApi.mcsmSelect(conn.connectionId, uuid);
      const canonicalBase = normalizeServerBase(conn.config.base || normBase);
      saveServerAuth({ base: canonicalBase, apikey: auth.apikey, insecure: auth.insecure });
      return { connectionId: conn.connectionId, base: canonicalBase };
    },
    [],
  );

  /** 切来源前把上一个世界的所有派生状态与瓦片缓存清掉，避免串档。 */
  const resetWorld = useCallback(() => {
    regionRead.current++;
    disposeAllTileStores();
    setWorld(null);
    setDim(null);
    setRegions([]);
    setRegionName(null);
    setRegionView(null);
    setContainers([]);
    setSelectedKey(null);
    setDetail(null);
    setChunkIndexSel(null);
    setJob(null);
    setInitialMap(null);
    setInitialCamera(null);
    setMcsm(null);
    setSelection(null);
    setChanges([]);
    setMissingAssets(null);
    setRightTab('selection');
    mapViewRef.current = null;
    cameraRef.current = null;
  }, [setMcsm]);

  const forgetSource = useCallback(
    async (id: string) => {
      try {
        const next = (await listSources()).filter((s) => s.id !== id);
        await saveSources(next);
        setSources(next);
      } catch {
        /* ignore */
      }
      if (id === sourceId) setSourceId(null);
    },
    [sourceId],
  );

  /** 本地文件夹来源：saved 有 handle 直接复用，否则弹系统选择框。 */
  const openLocal = useCallback(async (saved?: SavedSource, params?: URLSearchParams) => {
    openSeqRef.current++;
    setBusy(saved ? '恢复文件夹权限…' : '等待选择文件夹…');
    try {
      let editor: LocalEditor;
      if (saved?.handle) {
        const handle = saved.handle;
        const request = (handle as unknown as { requestPermission?: (o: { mode: string }) => Promise<PermissionState> })
          .requestPermission;
        const perm = request ? await request.call(handle, { mode: 'readwrite' }) : 'granted';
        if (perm !== 'granted') throw new Error('没有拿到文件夹写入权限（请重新选择文件夹）');
        editor = await LocalEditor.fromHandle(handle, saved.label);
      } else {
        editor = await LocalEditor.pick();
      }
      editor.activate();
      handleRef.current = editor.rootHandle;
      resetWorld();
      setLocalMode(true);
      setRemote(false);
      await openPath('local', params);
      // 同一个文件夹重复打开时复用旧来源 id（浏览器支持 isSameEntry 时）
      let sourceIdToUse = saved?.id;
      if (!sourceIdToUse && editor.rootHandle) {
        const isSame = (editor.rootHandle as unknown as { isSameEntry?: (h: unknown) => Promise<boolean> }).isSameEntry;
        if (isSame) {
          for (const old of await listSources().catch(() => [])) {
            if (old.kind !== 'local' || !old.handle) continue;
            try {
              if (await isSame.call(editor.rootHandle, old.handle)) {
                sourceIdToUse = old.id;
                break;
              }
            } catch {
              /* 权限/句柄失效：忽略 */
            }
          }
        }
      }
      await persistSource({
        id: sourceIdToUse ?? `local:${crypto.randomUUID()}`,
        kind: 'local',
        label: editor.summary.meta.label || saved?.label || '本地世界',
        handle: editor.rootHandle,
        addedAt: Date.now(),
      });
      toast('已进入本地模式：存档不会上传到服务器', 'success');
    } catch (err) {
      // 系统选择框被用户取消：不算错误
      if ((err as Error)?.name === 'AbortError') return;
      fail(err);
    } finally {
      setBusy(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** MCSM 来源：先按「服务器地址 + 实例 UUID」绑定/自动重连，再按需打开目标实例世界。 */
  const openMcsm = useCallback(async (source: SavedSource, params?: URLSearchParams) => {
    if (!source.base || !source.instanceUuid || !source.worldPath) {
      toast('该来源记录不完整，请重新连接 MCSM 服务器', 'error');
      setMcsmDialogMode('connect');
      setMcsmInitial({ base: source.base, worldPath: source.worldPath, instanceUuid: source.instanceUuid });
      setShowMcsm(true);
      return;
    }
    const seq = ++openSeqRef.current;
    setBusy(`切换实例 ${source.label}…`);
    try {
      setApi(httpApi);
      setLocalMode(false);
      const { connectionId: cid, base } = await ensureMcsmConnection({
        base: source.base,
        instanceUuid: source.instanceUuid,
        preferredCid: source.connectionId,
      });
      if (openSeqRef.current !== seq) return;
      pendingDimsRef.current = [];
      const worldPath = normalizeWorldPath(source.worldPath);
      const editor = await openRemoteWorld({
        connectionId: cid,
        base,
        instanceUuid: source.instanceUuid,
        worldPath,
        label: source.label,
        isStale: () => openSeqRef.current !== seq,
        onDimension: (d) => {
          if (openSeqRef.current !== seq) return;
          pendingDimsRef.current = mergeDims(pendingDimsRef.current, [d]);
          setWorld((prev) => (prev ? { ...prev, dims: mergeDims(prev.dims, [d]) } : prev));
        },
      });
      if (openSeqRef.current !== seq) return;
      editor.activate();
      (window as unknown as Record<string, unknown>).__localEditor = editor;
      handleRef.current = null;
      resetWorld();
      setMcsm({
        connectionId: cid,
        base,
        instanceUuid: source.instanceUuid,
        remoteWorld: worldPath,
        label: source.label,
        daemonName: source.daemonName,
      });
      setConnectionLost(false);
      autoReconnectFailures.current = 0;
      autoReconnectBlocked.current = false;
      setLocalMode(true);
      setRemote(true);
      setPathInput(source.label);
      await openPath('local', params);
      if (openSeqRef.current !== seq) return;
      await persistSource(
        makeMcsmSource({
          base,
          instanceUuid: source.instanceUuid,
          worldPath,
          label: source.label,
          daemonName: source.daemonName,
          connectionId: cid,
        }),
      );
      toast(`已切换到 ${source.label}`, 'success');
    } catch (err) {
      if (openSeqRef.current !== seq) return;
      resetWorld();
      setLocalMode(false);
      setRemote(false);
      setSourceId(null);
      if (err instanceof McsmNoAuthError) {
        toast(`本机未保存 ${source.base} 的 apikey，请先连接一次`, 'info');
      } else {
        toast(`切换实例失败：${(err as Error).message}`, 'error');
      }
      setMcsmDialogMode('connect');
      setMcsmInitial({ base: source.base, worldPath: source.worldPath, instanceUuid: source.instanceUuid });
      setShowMcsm(true);
    } finally {
      if (openSeqRef.current === seq) setBusy(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pickSource = useCallback(
    async (source: SavedSource, params?: URLSearchParams) => {
      if (source.kind === 'local') await openLocal(source, params);
      else await openMcsm(source, params);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const openPath = useCallback(
    async (target: string, params?: URLSearchParams) => {
      setBusy('打开存档…');
      try {
        const opened = await api.open(target);
        regionRead.current++;
        setWorld({ ...opened, dims: mergeDims(opened.dims, pendingDimsRef.current) });
        setPathInput(opened.meta.sourcePath);
        setDim(null);
        setRegions([]);
        setRegionName(null);
        setRegionView(null);
        setContainers([]);
        setSelectedKey(null);
        setDetail(null);
        const tab = params?.get('tab');
        if (tab === 'tree' || tab === 'raw') setInitialTab(tab);
        const wantedDim = params?.get('dim');
        const firstDim = (wantedDim && opened.dims.some((d) => d.id === wantedDim) ? wantedDim : opened.dims[0]?.id) ?? null;
        if (firstDim) await selectDim(firstDim, opened, params);
        toast(`已打开 ${opened.meta.label}（${opened.dims.length} 个维度）`, 'success');
      } catch (err) {
        fail(err);
      } finally {
        setBusy(null);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // 自动化 / 演示：用 OPFS 当“选中的文件夹”
  useEffect(() => {
    (window as unknown as Record<string, unknown>).__openLocalOpfs = async (label?: string) => {
      const root = await navigator.storage.getDirectory();
      const editor = await LocalEditor.fromHandle(root, label ?? 'OPFS 世界');
      editor.activate();
      // 调试/自动化：暴露 LocalEditor（含 packRef），浏览器验收直接驱动按需加载
      (window as unknown as Record<string, unknown>).__localEditor = editor;
      handleRef.current = editor.rootHandle;
      setLocalMode(true);
      setRemote(false);
      await openPath('local');
      await persistSource({
        id: 'local:opfs',
        kind: 'local',
        label: label ?? 'OPFS 世界',
        handle: editor.rootHandle,
        addedAt: Date.now(),
      });
      return editor.summary;
    };
  }, [openPath]);

  const selectDim = useCallback(
    async (
      dimId: string,
      worldOverride?: WorldSummary,
      params?: URLSearchParams,
      opts: { auto?: boolean } = {},
    ): Promise<RegionInfo[]> => {
      const w = worldOverride ?? world;
      if (!w) return [];
      const read = ++regionRead.current;
      setDim(dimId);
      setRegionName(null);
      setRegionView(null);
      // 关键：清单必须和 dim 同步清空。否则切维度的那一瞬间，
      // 地图会拿「上一个维度的 region 清单」去画新维度（下界显示成 1060 块）。
      setRegions([]);
      setContainers([]);
      setSelectedKey(null);
      setDetail(null);
      setChunkIndexSel(null);
      setBusy('列 region…');
      try {
        const res = await api.regions(w.worldId, dimId);
        if (regionRead.current !== read) return [];
        setRegions(res.regions);
        const size = res.regions.reduce((n, r) => n + r.sizeBytes, 0);
        setWorld((prev) =>
          prev
            ? {
                ...prev,
                dims: prev.dims.map((d) => (d.id === dimId ? { ...d, regionCount: res.regions.length, sizeBytes: size } : d)),
              }
            : prev,
        );
        const wantedRegion = params?.get('region');
        if (wantedRegion && res.regions.some((r) => r.name === wantedRegion)) {
          await selectRegion(wantedRegion, w, dimId, params);
        } else if (!wantedRegion && res.regions.length > 0 && !remoteRef.current && opts.auto !== false) {
          // 本地保留容器浏览器的默认选区；远程总览只读取文件名清单。
          let target = res.regions[0];
          const spawn = w.meta.spawn;
          if (spawn && dimId === 'minecraft:overworld') {
            const name = `r.${Math.floor(spawn[0] / 512)}.${Math.floor(spawn[2] / 512)}.mca`;
            target = res.regions.find((r) => r.name === name) ?? target;
          }
          if (res.regions.length > 1) {
            // 出生点文件不存在就退回最大的 region
            const biggest = [...res.regions].sort((a, b) => b.sizeBytes - a.sizeBytes)[0];
            if (target === res.regions[0] && target.sizeBytes < biggest.sizeBytes) target = biggest;
          }
          await selectRegion(target.name, w, dimId, params);
        }
        return res.regions;
      } catch (err) {
        fail(err);
        return [];
      } finally {
        setBusy(null);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [world, remoteMode],
  );

  const selectRegion = useCallback(
    async (name: string, worldOverride?: WorldSummary, dimOverride?: string, params?: URLSearchParams,
      mapChunk?: number) => {
      const w = worldOverride ?? world;
      const d = dimOverride ?? dim;
      if (!w || !d) return;
      const read = ++regionRead.current;
      setRegionName(name);
      setRegionView(null);
      setContainers([]);
      setSelectedKey(null);
      setDetail(null);
      setChunkIndexSel(mapChunk ?? null);
      // A map pick already has the terrain. Fetch editor details without blocking map interactions.
      if (mapChunk === undefined) setBusy(`读取 ${name}…`);
      else setBusy(null);
      try {
        let view = await api.region(w.worldId, d, name);
        if (regionRead.current !== read) return;
        setRegionView(view);
        if (!view.scanned) {
          if (mapChunk === undefined) setBusy(`扫描 ${name}…`);
          await api.scan(w.worldId, d, [name], true);
          if (regionRead.current !== read) return;
          view = await api.region(w.worldId, d, name);
          if (regionRead.current !== read) return;
          setRegionView(view);
        }
        const list = await api.containers(w.worldId, { dim: d, region: name });
        if (regionRead.current !== read) return;
        setContainers(list.containers);
        const wantedContainer = params?.get('container');
        if (wantedContainer) {
          const hit = list.containers.find((c) => c.key === wantedContainer);
          if (hit) await selectContainer(hit, w, d);
        }
      } catch (err) {
        if (regionRead.current === read) fail(err);
      } finally {
        if (mapChunk === undefined && regionRead.current === read) setBusy(null);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [world, dim],
  );

  const selectContainer = useCallback(
    async (c: ContainerRecord, worldOverride?: WorldSummary, _dim?: string) => {
      const w = worldOverride ?? world;
      if (!w) return;
      setSelectedKey(c.key);
      setRightTab('container');
      setBusy('读取容器…');
      try {
        const d = await api.container(w.worldId, c.key);
        setDetail(d);
        const firstItem = d.items[0];
        setSelectedSlot(firstItem ? firstItem.slot : null);
      } catch (err) {
        fail(err);
      } finally {
        setBusy(null);
      }
    },
    [world, fail],
  );

  // ---------------------------------------------------------------- 编辑

  const applyChanged = useCallback(
    async (result: { revision: number; canUndo: boolean; canRedo: boolean; dirtyChunks: number }) => {
      setWorld((prev) => (prev ? { ...prev, revision: result.revision, canUndo: result.canUndo, canRedo: result.canRedo, dirtyChunks: result.dirtyChunks } : prev));
      if (world && selectedKey) {
        const d = await api.container(world.worldId, selectedKey);
        setDetail(d);
      }
      if (world && dim && regionName) {
        const [view, list] = await Promise.all([
          api.region(world.worldId, dim, regionName),
          api.containers(world.worldId, { dim, region: regionName }),
        ]);
        setRegionView(view);
        setContainers(list.containers);
      }
    },
    [world, selectedKey, dim, regionName],
  );

  const patchItems = useCallback(
    async (items: ItemStackView[]) => {
      if (!world || !selectedKey || !detail) return;
      setBusy('写入中…');
      try {
        const res = await api.setItems(world.worldId, selectedKey, items, detail.revision);
        await applyChanged(res);
      } catch (err) {
        fail(err);
      } finally {
        setBusy(null);
      }
    },
    [world, selectedKey, detail, applyChanged, fail],
  );

  const patchTree = useCallback(
    async (tree: JTag) => {
      if (!world || !selectedKey || !detail) return;
      setBusy('写入中…');
      try {
        const res = await api.setTree(world.worldId, selectedKey, tree, detail.revision);
        await applyChanged(res);
        toast(`NBT 树已写入（${res.changes.length} 处物品变化）`, 'success');
      } catch (err) {
        fail(err);
      } finally {
        setBusy(null);
      }
    },
    [world, selectedKey, detail, applyChanged, fail, toast],
  );

  const patchSnbt = useCallback(
    async (snbt: string) => {
      if (!world || !selectedKey || !detail) return;
      setBusy('写入中…');
      try {
        const res = await api.setSnbt(world.worldId, selectedKey, snbt, detail.revision);
        await applyChanged(res);
        toast(`SNBT 已应用（${res.changes.length} 处变化）`, 'success');
      } catch (err) {
        fail(err);
      } finally {
        setBusy(null);
      }
    },
    [world, selectedKey, detail, applyChanged, fail, toast],
  );

  const doUndo = useCallback(async () => {
    if (!world) return;
    setBusy('撤销…');
    try {
      const res = await api.undo(world.worldId);
      await applyChanged(res);
      if (res.containerKey) {
        const d = await api.container(world.worldId, res.containerKey);
        setSelectedKey(res.containerKey);
        setDetail(d);
      }
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  }, [world, applyChanged, fail]);

  const doRedo = useCallback(async () => {
    if (!world) return;
    setBusy('重做…');
    try {
      const res = await api.redo(world.worldId);
      await applyChanged(res);
      if (res.containerKey) {
        const d = await api.container(world.worldId, res.containerKey);
        setSelectedKey(res.containerKey);
        setDetail(d);
      }
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  }, [world, applyChanged, fail]);

  // ---------------------------------------------------------------- 扫描 / 导出

  const scanDim = useCallback(async () => {
    if (!world || !dim) return;
    setBusy('启动维度扫描…');
    try {
      const started = await api.scanDim(world.worldId, dim);
      toast(`开始扫描 ${started.total} 个 region（可继续操作，不影响）`, 'info');
      let current: ScanJob = {
        id: started.jobId,
        state: 'running',
        total: started.total,
        scanned: 0,
        failed: 0,
        containers: 0,
        errors: [],
      };
      setJob(current);
      const timer = setInterval(async () => {
        try {
          current = await api.job(started.jobId);
          setJob(current);
          if (current.state !== 'running') {
            clearInterval(timer);
            setBusy(null);
            toast(`维度扫描完成：${current.scanned}/${current.total} region，发现 ${current.containers} 个容器`, current.failed ? 'error' : 'success');
            if (dim && regionName) {
              const list = await api.containers(world.worldId, { dim, region: regionName });
              setContainers(list.containers);
            }
          }
        } catch {
          clearInterval(timer);
          setBusy(null);
        }
      }, 700);
    } catch (err) {
      fail(err);
      setBusy(null);
    }
  }, [world, dim, regionName, fail, toast]);

  const openDryRun = useCallback(async () => {
    if (!world) return;
    setBusy('dry-run…');
    try {
      const report = await api.dryRun(world.worldId);
      setDryRun(report);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  }, [world, fail]);

  const writeBack = useCallback(async () => {
    if (!world) return;
    const ok = window.confirm(
      remoteMode
        ? '写回 MCSM 实例？\n\n· 请确认服务器已停服 / 已 save-all flush\n· 每个 region 会先在实例内 files/copy 生成 .bak（只保留第一份）\n· 上传后回读校验'
        : '写回本地存档？\n\n· 会先在同目录生成 .bak（只保留第一份）\n· 原子替换，写后回读校验\n\n请确认服务器已停服 / 已 save-all flush。',
    );
    if (!ok) return;
    setBusy('写回中…');
    try {
      const report = await api.writeBack(world.worldId);
      setDryRun(null);
      await refreshWorld(world.worldId);
      if (dim && regionName) {
        const view = await api.region(world.worldId, dim, regionName);
        setRegionView(view);
        const list = await api.containers(world.worldId, { dim, region: regionName });
        setContainers(list.containers);
      }
      const verified = report.verified.filter((v) => !v.ok);
      toast(
        `已写回 ${report.regions.length} 个 region 到${remoteMode ? ' MCSM（实例内已留 .bak）' : '本地'}，回读校验 ${
          verified.length === 0 ? '全部通过' : `${verified.length} 个失败`
        }`,
        verified.length ? 'error' : 'success',
      );
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  }, [world, dim, regionName, remoteMode, refreshWorld, fail, toast]);

  const exportRegion = useCallback(
    async (name: string) => {
      if (!world || !dim) return;
      try {
        const url = `/api/world/${encodeURIComponent(world.worldId)}/export/region/${encodeURIComponent(dim)}/${encodeURIComponent(name)}`;
        await downloadExport(url);
        toast(`已导出 ${name}`, 'success');
      } catch (err) {
        fail(err);
      }
    },
    [world, dim, fail, toast],
  );

  const exportZip = useCallback(async () => {
    if (!world) return;
    try {
      await downloadExport(`/api/world/${encodeURIComponent(world.worldId)}/export/zip`);
      toast('已导出修改过的 region zip', 'success');
    } catch (err) {
      fail(err);
    }
  }, [world, fail, toast]);

  const uploadMcsm = useCallback(async () => {
    if (!world || !mcsm) return;
    // 浏览器直连模式：存档在浏览器里，没有服务端路径可给 /upload，走同一条写回通道
    if (remoteMode) {
      await writeBack();
      return;
    }
    const report = dryRun ?? (await api.dryRun(world.worldId));
    setBusy('上传中…');
    try {
      const regions = report.regions;
      let uploaded = 0;
      for (const r of regions) {
        const local = `${world.meta.sourcePath}/${r.relPath}`;
        const remote = `${mcsm.remoteWorld.replace(/\/$/, '')}/${r.relPath.replace(/^world\//, '')}`;
        const dir = remote.slice(0, remote.lastIndexOf('/'));
        await api.mcsmBackup(mcsm.connectionId, remote);
        await api.mcsmUpload(mcsm.connectionId, local, dir);
        uploaded++;
      }
      toast(`已上传 ${uploaded} 个 region（实例内已留 .bak）`, 'success');
      setDryRun(null);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  }, [world, mcsm, remoteMode, dryRun, writeBack, fail, toast]);

  // ---------------------------------------------------------------- 选择 / 过滤

  const visibleContainers = useMemo(() => {
    const q = containerQuery.trim().toLowerCase();
    let list = containers;
    if (chunkIndexSel !== null) {
      list = list.filter((c) => chunkIndex(c.chunkX, c.chunkZ) === chunkIndexSel);
    }
    if (q) {
      list = list.filter(
        (c) =>
          c.label.toLowerCase().includes(q) ||
          c.id.toLowerCase().includes(q) ||
          (c.customName ?? '').toLowerCase().includes(q) ||
          c.preview.some((p) => p.id.toLowerCase().includes(q) || (p.name ?? '').toLowerCase().includes(q)),
      );
    }
    return list;
  }, [containers, containerQuery, chunkIndexSel]);

  // regionName 一设置就要用它的坐标渲染地图，不能等 regionView 回来才更新，
  // 否则会先按 (0,0) 拉错一个 region（多下 512×512 区块）。
  const regionCoords = (() => {
    const m = /^r\.(-?\d+)\.(-?\d+)\.mca$/.exec(regionName ?? '');
    return m ? { rx: Number(m[1]), rz: Number(m[2]) } : { rx: 0, rz: 0 };
  })();

  const chunkInfo = useMemo(() => {
    if (chunkIndexSel === null) return null;
    const lx = chunkIndexSel & 31;
    const lz = chunkIndexSel >> 5;
    // regionView 可能还没回来（远程模式按需下载，或者刚切维度）：
    // 这时用左栏当前 region 的坐标兜底，否则 3D 面板会一直是空的。
    const baseRx = regionView?.rx ?? regionCoords.rx;
    const baseRz = regionView?.rz ?? regionCoords.rz;
    const cx = baseRx * 32 + lx;
    const cz = baseRz * 32 + lz;
    const brief = regionView?.chunks?.find((c) => c.index === chunkIndexSel);
    const count = regionView?.containerCounts[String(chunkIndexSel)] ?? 0;
    return { cx, cz, brief, count };
  }, [chunkIndexSel, regionView, regionCoords.rx, regionCoords.rz]);

  const selectedDimInfo = dims.find((d) => d.id === dim);

  const atlas3d = useMemo(() => (world && dim ? api.renderAtlasUrl() : null), [world?.worldId, dim, packRev]);
  const viewer3dKey = world && dim ? JSON.stringify([world.worldId, dim, atlas3d]) : null;
  const target3dCx = chunkInfo?.cx ?? null;
  const target3dCz = chunkInfo?.cz ?? null;
  const active3dTarget = centerView === '3d' && viewer3dKey !== null && target3dCx !== null && target3dCz !== null;
  const mounted3d = active3dTarget
    ? { key: viewer3dKey, cx: target3dCx, cz: target3dCz }
    : viewer3dKey && retained3d?.key === viewer3dKey ? retained3d : null;
  useEffect(() => {
    if (retained3d?.key === viewer3dKey) {
      if (active3dTarget && (retained3d.cx !== target3dCx || retained3d.cz !== target3dCz)) {
        setRetained3d({ key: viewer3dKey, cx: target3dCx, cz: target3dCz });
      }
    } else if (retained3d) {
      setRetained3d(null);
      setSelection(null);
    }
  }, [active3dTarget, viewer3dKey, target3dCx, target3dCz, retained3d]);
  const onViewerReady = useCallback(() => {
    if (viewer3dKey && target3dCx !== null && target3dCz !== null) {
      setRetained3d({ key: viewer3dKey, cx: target3dCx, cz: target3dCz });
    }
  }, [viewer3dKey, target3dCx, target3dCz]);

  const switchToMap = useCallback(
    (syncFrom3d = false) => {
      setFocus3d(null);
      if (syncFrom3d && centerView === '3d' && cameraRef.current) {
        const [tx, , tz] = cameraRef.current.target;
        if (Number.isFinite(tx) && Number.isFinite(tz)) {
          const cx = Math.floor(tx / 16);
          const cz = Math.floor(tz / 16);
          const rx = Math.floor(cx / 32);
          const rz = Math.floor(cz / 32);
          const name = `r.${rx}.${rz}.mca`;
          const lx = ((cx % 32) + 32) % 32;
          const lz = ((cz % 32) + 32) % 32;
          const idx = lx + lz * 32;
          if (regions.some((r) => r.name === name)) {
            if (name !== regionName) {
              void selectRegion(name, undefined, undefined, undefined, idx);
            } else if (chunkIndexSel !== idx) {
              setChunkIndexSel(idx);
            }
          }
          setJumpFocus({
            x: Math.round(tx),
            z: Math.round(tz),
            nonce: Date.now(),
            zoom: mapViewRef.current ? Math.max(mapViewRef.current.zoom, 1) : 4,
          });
        }
      }
      setCenterView('map');
    },
    [centerView, regions, regionName, chunkIndexSel, selectRegion],
  );
  const focus3dBlock = useCallback((id: string, d: string, x: number, y: number, z: number) => {
    setInitialCamera(null);
    setFocus3d({ key: JSON.stringify([id, d, api.renderAtlasUrl()]), pos: [x, y, z] });
    setCenterView('3d');
  }, []);
  const onViewerFocusHandled = useCallback((pos: [number, number, number]) => {
    setFocus3d((prev) => prev?.pos === pos ? null : prev);
  }, []);
  const onViewerCameraChange = useCallback((c: CameraState) => {
    cameraRef.current = c;
    const nx = Math.round(c.target[0]);
    const ny = Math.round(c.target[1]);
    const nz = Math.round(c.target[2]);
    setCenterCoord((prev) => (prev && prev.x === nx && prev.y === ny && prev.z === nz ? prev : { x: nx, y: ny, z: nz }));
  }, []);
  const onViewerSelectionChange = useCallback((sel: SelectionSummary) => {
    setSelection(sel);
    if (sel.total > 0) setRightTab('selection');
  }, []);

  /** 右栏坐标卡「选定」坐标：优先 3D 单选方块，其次框选中心；无选定时为 null（自动显示指针/视图中心）。 */
  const selectedCoord = useMemo<CoordPoint | null>(() => {
    if (selection?.single) {
      return { x: selection.single.x, y: selection.single.y, z: selection.single.z };
    }
    if (selection?.boxes.length) {
      const b = selection.boxes[selection.boxes.length - 1];
      return {
        x: Math.round((b.min[0] + b.max[0]) / 2),
        y: Math.round((b.min[1] + b.max[1]) / 2),
        z: Math.round((b.min[2] + b.max[2]) / 2),
      };
    }
    return null;
  }, [selection]);

  /** 坐标跳转：切维度 → 切到目标 region（若存在）→ 地图居中 / 3D 定位 */
  const doJump = useCallback(
    async (t: { dim: string; x: number; y: number; z: number; mode: 'map' | '3d'; zoom?: number }) => {
      if (!world) return;
      const name = `r.${Math.floor(t.x / 512)}.${Math.floor(t.z / 512)}.mca`;
      setBusy(`跳转 ${t.dim} ${t.x},${t.y},${t.z}…`);
      try {
        // 清理旧的恢复视角，避免跨维度 MapView 重建时与 jumpFocus 打架
        setInitialMap(null);
        let dimRegions = regions;
        // 切维度时不要自动打开出生点 region（否则远程会白下两个 .mca）
        if (t.dim !== dim) {
          dimRegions = await selectDim(t.dim, world, undefined, { auto: false });
        }
        const regionExists = dimRegions.length === 0 || dimRegions.some((r) => r.name === name);
        if (regionExists && (name !== regionName || t.dim !== dim)) {
          await selectRegion(name, world, t.dim);
        }
        if (t.mode === '3d') {
          if (!regionExists) {
            toast(`该坐标所属 ${name} 尚未生成，已切到 2D 地图定位`, 'info');
            switchToMap();
            setJumpFocus({ x: t.x, z: t.z, nonce: Date.now(), zoom: t.zoom ?? 4 });
            return;
          }
          const cx = Math.floor(t.x / 16);
          const cz = Math.floor(t.z / 16);
          setChunkIndexSel((cx & 31) + (cz & 31) * 32);
          focus3dBlock(world.worldId, t.dim, t.x, t.y, t.z);
        } else {
          switchToMap();
          setJumpFocus({ x: t.x, z: t.z, nonce: Date.now(), zoom: t.zoom ?? 4 });
          if (!regionExists) toast(`已定位到 ${t.x}, ${t.z}（该区域暂无 ${name} 文件）`, 'info');
        }
      } catch (err) {
        fail(err);
      } finally {
        setBusy(null);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dim, regionName, regions, world, selectDim, selectRegion, fail, focus3dBlock, switchToMap, toast],
  );

  const openMcsmRemote = useCallback(
    async (ctx: McsmOpenContext) => {
      const seq = ++openSeqRef.current;
      const base = normalizeServerBase(ctx.base);
      const worldPath = normalizeWorldPath(ctx.worldPath);
      setBusy(`打开 ${ctx.label}…`);
      try {
        // 从本地模式切回 MCSM 时，api 还指向 LocalEditor（它没有 mcsmRegions）
        setApi(httpApi);
        await httpApi.mcsmSelect(ctx.connectionId, ctx.instanceUuid);
        if (openSeqRef.current !== seq) return;
        pendingDimsRef.current = [];
        const editor = await openRemoteWorld({
          connectionId: ctx.connectionId,
          base,
          instanceUuid: ctx.instanceUuid,
          worldPath,
          label: ctx.label,
          isStale: () => openSeqRef.current !== seq,
          onDimension: (d) => {
            if (openSeqRef.current !== seq) return;
            pendingDimsRef.current = mergeDims(pendingDimsRef.current, [d]);
            setWorld((prev) => (prev ? { ...prev, dims: mergeDims(prev.dims, [d]) } : prev));
          },
        });
        if (openSeqRef.current !== seq) return;
        editor.activate();
        (window as unknown as Record<string, unknown>).__localEditor = editor;
        handleRef.current = null;
        resetWorld();
        setMcsm({
          connectionId: ctx.connectionId,
          base,
          instanceUuid: ctx.instanceUuid,
          remoteWorld: worldPath,
          label: ctx.label,
          daemonName: ctx.daemonName,
        });
        setConnectionLost(false);
        autoReconnectFailures.current = 0;
        autoReconnectBlocked.current = false;
        setLocalMode(true);
        setRemote(true);
        setPathInput(ctx.label);
        await openPath('local');
        if (openSeqRef.current !== seq) return;
        await persistSource(
          makeMcsmSource({
            base,
            instanceUuid: ctx.instanceUuid,
            worldPath,
            label: ctx.label,
            daemonName: ctx.daemonName,
            connectionId: ctx.connectionId,
          }),
        );
        toast('已按需打开：只下载用到的 region（中位 ~0.7MB）', 'success');
      } catch (err) {
        if (openSeqRef.current === seq) fail(err);
      } finally {
        if (openSeqRef.current === seq) setBusy(null);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  /** 原地重连：只换 MCSM connectionId，按当前服务器地址与实例 UUID 重建，不动当前视角。 */
  const reconnectMcsm = useCallback(async () => {
    const cur = mcsmRef.current;
    if (!cur) return;
    const auth = getServerAuth(cur.base);
    if (!auth) {
      toast(`本机没有缓存 ${cur.base} 的 apikey，请先在连接框里重连一次`, 'error');
      setMcsmDialogMode('connect');
      setMcsmInitial({ base: cur.base, worldPath: cur.remoteWorld, instanceUuid: cur.instanceUuid });
      setShowMcsm(true);
      return;
    }
    setBusy('重连 MCSM…');
    try {
      const res = await httpApi.mcsmConnect({ base: auth.base, apikey: auth.apikey, insecure: auth.insecure });
      await httpApi.mcsmSelect(res.connectionId, cur.instanceUuid);
      const canonicalBase = normalizeServerBase(res.config.base || cur.base);
      (api as unknown as { rebindRemote?: (id: string) => void }).rebindRemote?.(res.connectionId);
      setMcsm((prev) => (prev ? { ...prev, connectionId: res.connectionId, base: canonicalBase } : prev));
      saveServerAuth({ base: canonicalBase, apikey: auth.apikey, insecure: auth.insecure });
      void persistSource(
        makeMcsmSource({
          base: canonicalBase,
          instanceUuid: cur.instanceUuid,
          worldPath: cur.remoteWorld,
          label: cur.label,
          daemonName: cur.daemonName,
          connectionId: res.connectionId,
        }),
      );
      autoReconnectFailures.current = 0;
      autoReconnectBlocked.current = false;
      setConnectionLost(false);
      toast('已重连，当前视角/坐标保持不变', 'success');
    } catch (err) {
      fail(err);
      setMcsmDialogMode('connect');
      setMcsmInitial({ base: cur.base, worldPath: cur.remoteWorld, instanceUuid: cur.instanceUuid });
      setShowMcsm(true);
    } finally {
      setBusy(null);
    }
  }, [persistSource, setMcsm, toast, fail]);

  /** 刷新当前 region：丢缓存重下，但不动地图缩放/平移与 3D 相机。 */
  const refreshRegion = useCallback(async () => {
    if (!world || !dim || !regionName) return;
    setBusy('重新下载当前 region…');
    try {
      await api.invalidateRegion?.(world.worldId, dim, regionName).catch(() => undefined);
      // 地图：只重下这一块（store.reload），视角不动。
      // 这里**不要**再 setMapRefresh —— MapView 收到 refreshKey 会把视野内所有
      // 已就绪瓦片都重下一遍，等于同一个 region 下了两次。
      const store = getTileStore(world.worldId, dim);
      if (store) await store.reload(regionName);
      await viewerRef.current?.reload();
      toast(`已重新下载并渲染 ${regionName}`, 'success');
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  }, [world, dim, regionName, toast, fail]);

  const onMcsmOpenedLocalAware = useCallback(
    async (summary: WorldSummary, ctx: McsmOpenContext) => {
      if (localMode) {
        setApi(httpApi);
        setLocalMode(false);
      }
      onMcsmOpened(summary, ctx);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [localMode],
  );

  /**
   * F5 刷新 / 页面重载时自动保留现场（不退回选择服务器实例页）：
   *  - MCSM 来源：按服务器地址独立凭据静默重连并精确选中 instanceUuid，恢复上次维度/region/区块/视角；
   *  - 本地文件夹：浏览器若仍保持 granted 权限则直接恢复，否则保留一键「恢复上次」横条。
   */
  const autoRestoreOnBoot = useCallback(
    async (session: SavedSession, knownSources: SavedSource[]) => {
      autoRestoreCancelled.current = false;
      const params = new URLSearchParams();
      if (session.dim) params.set('dim', session.dim);
      if (session.region) params.set('region', session.region);
      const source = session.sourceId ? knownSources.find((s) => s.id === session.sourceId) : undefined;

      // 1) MCSM 来源：必须具备完整 v2 目标（base + instanceUuid + worldPath）
      const target =
        session.mcsm && session.mcsm.base && session.mcsm.instanceUuid && session.mcsm.worldPath
          ? session.mcsm
          : source?.kind === 'mcsm' && source.base && source.instanceUuid && source.worldPath
            ? {
                base: source.base,
                instanceUuid: source.instanceUuid,
                worldPath: source.worldPath,
                label: source.label,
                daemonName: source.daemonName,
              }
            : null;

      if (target) {
        const seq = ++openSeqRef.current;
        const worldPath = normalizeWorldPath(target.worldPath);
        setAutoRestoring(`${target.label}${session.dim ? ` · ${session.dim}` : ''}${session.region ? ` · ${session.region}` : ''}`);
        try {
          setInitialMap(session.map ?? null);
          setInitialCamera(session.camera ?? null);
          if (session.rightTab) setRightTab(session.rightTab);

          const { connectionId: cid, base } = await ensureMcsmConnection({
            base: target.base,
            instanceUuid: target.instanceUuid,
            preferredCid: source?.connectionId,
          });
          if (autoRestoreCancelled.current || openSeqRef.current !== seq) return;

          setApi(httpApi);
          pendingDimsRef.current = [];
          const editor = await openRemoteWorld({
            connectionId: cid,
            base,
            instanceUuid: target.instanceUuid,
            worldPath,
            label: target.label,
            isStale: () => autoRestoreCancelled.current || openSeqRef.current !== seq,
            onDimension: (d) => {
              if (openSeqRef.current !== seq) return;
              pendingDimsRef.current = mergeDims(pendingDimsRef.current, [d]);
              setWorld((prev) => (prev ? { ...prev, dims: mergeDims(prev.dims, [d]) } : prev));
            },
          });
          if (autoRestoreCancelled.current || openSeqRef.current !== seq) return;
          editor.activate();
          (window as unknown as Record<string, unknown>).__localEditor = editor;
          handleRef.current = null;
          resetWorld();
          setInitialMap(session.map ?? null);
          setInitialCamera(session.camera ?? null);
          if (session.rightTab) setRightTab(session.rightTab);
          setMcsm({
            connectionId: cid,
            base,
            instanceUuid: target.instanceUuid,
            remoteWorld: worldPath,
            label: target.label,
            daemonName: target.daemonName,
          });
          setConnectionLost(false);
          setLocalMode(true);
          setRemote(true);
          setPathInput(target.label);
          await openPath('local', params);
          if (autoRestoreCancelled.current || openSeqRef.current !== seq) return;
          await persistSource(
            makeMcsmSource({
              base,
              instanceUuid: target.instanceUuid,
              worldPath,
              label: target.label,
              daemonName: target.daemonName,
              connectionId: cid,
            }),
          );
          if (session.chunkIndex !== null) setChunkIndexSel(session.chunkIndex);
          if (session.centerView === '3d') setCenterView('3d');
          toast(`已恢复上次现场：${target.label}`, 'success');
        } catch {
          // 静默回退：保留底部手动「恢复上次」横条，不强弹错误窗打扰用户
        } finally {
          setAutoRestoring(null);
        }
        return;
      }

      // 2) 本地文件夹：仅当浏览器已授权（queryPermission === 'granted'）才自动静默恢复
      const handle = source?.handle ?? session.handle;
      if (handle) {
        try {
          const query = (handle as unknown as { queryPermission?: (o: { mode: string }) => Promise<PermissionState> }).queryPermission;
          const perm = query ? await query.call(handle, { mode: 'readwrite' }) : 'prompt';
          if (perm !== 'granted') return;
          setAutoRestoring(session.label);
          setInitialMap(session.map ?? null);
          setInitialCamera(session.camera ?? null);
          if (session.rightTab) setRightTab(session.rightTab);
          const editor = await LocalEditor.fromHandle(handle, session.label);
          if (autoRestoreCancelled.current) return;
          editor.activate();
          handleRef.current = editor.rootHandle;
          if (session.sourceId) setSourceId(session.sourceId);
          setLocalMode(true);
          setRemote(false);
          await openPath('local', params);
          if (session.chunkIndex !== null) setChunkIndexSel(session.chunkIndex);
          if (session.centerView === '3d') setCenterView('3d');
          toast(`已恢复本地现场：${session.label}`, 'success');
        } catch {
          /* 回退手动恢复按钮 */
        } finally {
          setAutoRestoring(null);
        }
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const restoreSession = useCallback(async () => {
    if (!savedSession) return;
    setBusy('恢复上次会话…');
    const params = new URLSearchParams();
    if (savedSession.dim) params.set('dim', savedSession.dim);
    if (savedSession.region) params.set('region', savedSession.region);
    try {
      setInitialMap(savedSession.map ?? null);
      setInitialCamera(savedSession.camera ?? null);
      if (savedSession.rightTab) setRightTab(savedSession.rightTab);
      const source = savedSession.sourceId ? sources.find((s) => s.id === savedSession.sourceId) : undefined;
      if (source?.kind === 'mcsm' || savedSession.mcsm) {
        await autoRestoreOnBoot(savedSession, sources);
        return;
      } else if (source) {
        await pickSource(source, params);
      } else if (savedSession.handle) {
        const handle = savedSession.handle;
        const request = (handle as unknown as { requestPermission?: (o: { mode: string }) => Promise<PermissionState> }).requestPermission;
        const perm = request ? await request.call(handle, { mode: 'readwrite' }) : 'granted';
        if (perm !== 'granted') throw new Error('没有拿到文件夹写入权限');
        const editor = await LocalEditor.fromHandle(handle, savedSession.label);
        editor.activate();
        handleRef.current = editor.rootHandle;
        if (savedSession.sourceId) setSourceId(savedSession.sourceId);
        setLocalMode(true);
        setRemote(false);
        await openPath('local', params);
      } else {
        throw new Error('没有可恢复的来源（文件夹句柄或 MCSM 连接已失效）');
      }
      if (savedSession.chunkIndex !== null) setChunkIndexSel(savedSession.chunkIndex);
      if (savedSession.centerView === '3d') setCenterView('3d');
      toast('已恢复上次的存档位置', 'success');
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedSession, sources, pickSource, openPath, autoRestoreOnBoot, toast, fail]);

  // 记“看到哪里了”：状态变化立即同步备份，F5 / 关闭页前同步刷盘，避免丢失最后操作
  const sessionSnapshotRef = useRef<SavedSession | null>(null);
  useEffect(() => {
    if (!world) return;
    const snapshot = (): SavedSession => ({
      savedAt: Date.now(),
      label: world.meta.label,
      dim,
      region: regionName,
      chunkIndex: chunkIndexSel,
      centerView,
      rightTab,
      map: mapViewRef.current,
      camera: cameraRef.current,
      handle: handleRef.current ?? undefined,
      sourceId: sourceId ?? undefined,
      mcsm: mcsm
        ? {
            base: mcsm.base,
            instanceUuid: mcsm.instanceUuid,
            worldPath: mcsm.remoteWorld,
            label: mcsm.label || world.meta.label,
            daemonName: mcsm.daemonName,
          }
        : null,
    });
    const flushAsync = () => {
      const value = snapshot();
      sessionSnapshotRef.current = value;
      void saveSession(value).catch(() => undefined);
    };
    const flushSync = () => {
      const value = snapshot();
      sessionSnapshotRef.current = value;
      saveSessionSync(value);
      void saveSession(value).catch(() => undefined);
    };
    // 关键状态变动立刻写一次（确保跳完坐标立刻 F5 也能保留）
    const immediate = window.setTimeout(flushAsync, 200);
    const timer = window.setInterval(flushAsync, 3000);
    const onVis = () => {
      if (document.visibilityState === 'hidden') flushSync();
    };
    window.addEventListener('pagehide', flushSync);
    window.addEventListener('beforeunload', flushSync);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearTimeout(immediate);
      window.clearInterval(timer);
      window.removeEventListener('pagehide', flushSync);
      window.removeEventListener('beforeunload', flushSync);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [world, dim, regionName, chunkIndexSel, centerView, rightTab, sourceId, mcsm]);

  const onMcsmOpened = useCallback(
    (opened: WorldSummary, ctx: McsmOpenContext) => {
      openSeqRef.current++;
      const base = normalizeServerBase(ctx.base);
      const worldPath = normalizeWorldPath(ctx.worldPath);
      setMcsm({
        connectionId: ctx.connectionId,
        base,
        instanceUuid: ctx.instanceUuid,
        remoteWorld: worldPath,
        label: ctx.label || opened.meta.label,
        daemonName: ctx.daemonName,
      });
      setRemote(false);
      void persistSource(
        makeMcsmSource({
          base,
          instanceUuid: ctx.instanceUuid,
          worldPath,
          label: ctx.label || opened.meta.label,
          daemonName: ctx.daemonName,
          connectionId: ctx.connectionId,
        }),
      );
      setWorld(opened);
      setPathInput(opened.meta.sourcePath);
      setDim(null);
      setRegions([]);
      setRegionName(null);
      setRegionView(null);
      setContainers([]);
      setSelectedKey(null);
      setDetail(null);
      const first = opened.dims[0];
      if (first) void selectDim(first.id, opened);
    },
    [persistSource, selectDim, setMcsm, setRemote],
  );

  // 右栏「掉落物」：切到该标签、或换 region 时读一次 entities/
  useEffect(() => {
    if (rightTab !== 'drops' || !world || !dim || !regionName) return;
    let alive = true;
    setDropsBusy(true);
    api
      .drops(world.worldId, dim, regionName)
      .then((res) => {
        if (!alive) return;
        setDrops(res.drops);
        setDropSummary(res.summary);
      })
      .catch((err) => {
        if (!alive) return;
        setDrops([]);
        setDropSummary(null);
        fail(err);
      })
      .finally(() => {
        if (alive) setDropsBusy(false);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rightTab, world?.worldId, dim, regionName]);

  // FTB Chunks 队伍列表（左栏）：只在切换世界或手动重试时拉取，不随方块 revision 反复重下
  useEffect(() => {
    if (!world) {
      setTeamView(null);
      setTeamLoading(false);
      setTeamError(null);
      return;
    }
    let alive = true;
    setTeamLoading(true);
    setTeamError(null);
    void api
      .teamChunks(world.worldId)
      .then((v) => {
        if (alive) setTeamView(v);
      })
      .catch((err) => {
        if (alive) {
          setTeamView(null);
          setTeamError((err as Error)?.message ?? '读取失败');
        }
      })
      .finally(() => {
        if (alive) setTeamLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [world?.worldId, teamReloadSeq]);

  /**
   * MCSM 连接过期（服务端 30 分钟无操作会清理连接）：**自动重连**，不打断视角。
   *
   * 之前是弹对话框让用户重新填 apikey；但凭据本来就缓存在 localStorage，
   * 挂机一段时间后连接失效是常态，自动重连才符合「下载/编辑不中断」的预期。
   * 连续失败才退回手动对话框。
   */
  const autoReconnecting = useRef(false);
  const autoReconnectFailures = useRef(0);
  /**
   * 连续失败到上限后**停止**自动重连，等用户手动处理。
   * 之前没有这个闸：连接被面板清理后，每个待加载的 region 都会广播一次
   * mcsm-connection-lost，于是「重连 → 失败 → 再重连」无限循环。
   */
  const autoReconnectBlocked = useRef(false);
  const autoReconnect = useCallback(async (): Promise<boolean> => {
    if (autoReconnecting.current || autoReconnectBlocked.current) return false;
    const cur = mcsmRef.current;
    if (!cur || !remoteRef.current) return false;
    const auth = getServerAuth(cur.base);
    if (!auth) {
      // 没有缓存凭据：重连必然失败，直接停下来让用户手动连
      autoReconnectBlocked.current = true;
      toast(`MCSM 连接已断开，本机没有缓存 ${cur.base} 的 apikey：请重新连接`, 'error');
      setMcsmDialogMode('connect');
      setMcsmInitial({ base: cur.base, worldPath: cur.remoteWorld, instanceUuid: cur.instanceUuid });
      setShowMcsm(true);
      return false;
    }
    autoReconnecting.current = true;
    try {
      toast('MCSM 连接已失效，正在自动重连…', 'info');
      const res = await httpApi.mcsmConnect({ base: auth.base, apikey: auth.apikey, insecure: auth.insecure });
      await httpApi.mcsmSelect(res.connectionId, cur.instanceUuid);
      const canonicalBase = normalizeServerBase(res.config.base || cur.base);
      (api as unknown as { rebindRemote?: (id: string) => void }).rebindRemote?.(res.connectionId);
      setMcsm((prev) => (prev ? { ...prev, connectionId: res.connectionId, base: canonicalBase } : prev));
      saveServerAuth({ base: canonicalBase, apikey: auth.apikey, insecure: auth.insecure });
      void persistSource(
        makeMcsmSource({
          base: canonicalBase,
          instanceUuid: cur.instanceUuid,
          worldPath: cur.remoteWorld,
          label: cur.label,
          daemonName: cur.daemonName,
          connectionId: res.connectionId,
        }),
      );
      autoReconnectFailures.current = 0;
      autoReconnectBlocked.current = false;
      setConnectionLost(false);
      toast('已自动重连 MCSM（视角/缓存保持不变）', 'success');
      return true;
    } catch (err) {
      autoReconnectFailures.current++;
      if (autoReconnectFailures.current >= 3) {
        autoReconnectBlocked.current = true;
        toast(`自动重连失败 ${autoReconnectFailures.current} 次：${(err as Error).message}。已停止自动重试，请手动重连`, 'error');
        setMcsmDialogMode('connect');
        setMcsmInitial({ base: cur.base, worldPath: cur.remoteWorld, instanceUuid: cur.instanceUuid });
        setShowMcsm(true);
      } else {
        toast(`自动重连失败，稍后重试：${(err as Error).message}`, 'error');
      }
      return false;
    } finally {
      autoReconnecting.current = false;
    }
  }, [persistSource, setMcsm, toast]);

  useEffect(() => {
    let last = 0;
    const onLost = () => {
      setConnectionLost(true);
      if (autoReconnectBlocked.current) return;
      if (Date.now() - last < 3000) return;
      last = Date.now();
      void autoReconnect();
    };
    window.addEventListener('mcsm-connection-lost', onLost);
    return () => window.removeEventListener('mcsm-connection-lost', onLost);
  }, [autoReconnect]);

  /**
   * 心跳：挂机时连接会被面板清理，光等报错太被动。
   * 远程模式下每 4 分钟 ping 一次，失败就自动重连（不重下任何 region）。
   */
  useEffect(() => {
    if (!remoteMode || !mcsm?.connectionId) return;
    const timer = setInterval(
      () => {
        void api
          .mcsmInstances(mcsm.connectionId)
          .catch(() => autoReconnect())
          .then(() => undefined);
      },
      4 * 60 * 1000,
    );
    return () => clearInterval(timer);
  }, [remoteMode, mcsm?.connectionId, autoReconnect]);

  // 当前会话的方块改动（右栏「已修改」）：切标签 / 修订变化时刷新
  useEffect(() => {
    if (!world) {
      setChanges([]);
      return;
    }
    let alive = true;
    void api
      .changes(world.worldId)
      .then((res) => {
        if (alive) setChanges(res.blocks);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [world?.worldId, world?.revision, rightTab]);

  /**
   * 当前选择里的全部坐标（按 id+NBT 分组展开）。
   * NBT 页面的「全部」范围用它 —— 允许把 NBT 写到同组所有方块上，
   * 而不是像以前那样只对「还没有 NBT 的方块」生效。
   */
  const selectionPositions = useMemo<[number, number, number][]>(() => {
    if (!selection) return [];
    const out: [number, number, number][] = [];
    const seen = new Set<string>();
    for (const it of selection.items) {
      for (const p of it.positions) {
        const key = p.join(',');
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(p);
      }
    }
    const s = selection.single;
    if (s) {
      const key = `${s.x},${s.y},${s.z}`;
      if (!seen.has(key)) out.push([s.x, s.y, s.z]);
    }
    return out;
  }, [selection]);

  // ---------------------------------------------------------------- 方块编辑（在线 / 离线）

  /** 改动落地后刷新：世界修订、已修改列表、地图瓦片、容器列表。 */
  const afterBlockEdit = useCallback(async () => {
    if (!world) return;
    await refreshWorld(world.worldId).catch(() => undefined);
    const updated = await api.changes(world.worldId).catch(() => null);
    if (updated) {
      setChanges(updated.blocks);
      refreshMapTiles(
        updated.blocks
          .filter((b) => b.dim === dim)
          .map((b) => `r.${Math.floor(b.x / 512)}.${Math.floor(b.z / 512)}.mca`),
      );
    }
    if (dim && regionName) {
      void api
        .containers(world.worldId, { dim, region: regionName })
        .then((list) => setContainers(list.containers))
        .catch(() => undefined);
    }
  }, [world, dim, regionName, refreshWorld, refreshMapTiles]);

  /** 离线：直接把方块写进 .mca（本地/VFS 立即生效；MCSM 模式留在会话里等「保存」上传）。 */
  const offlineSetBlocks = useCallback(
    async (edits: { x: number; y: number; z: number; id: string }[], label: string) => {
      if (!world || !dim) throw new Error('没有打开世界');
      if (!edits.length) return;
      // 按区块分组：服务端接口一次只接受一个 chunk
      const byChunk = new Map<string, { cx: number; cz: number; edits: typeof edits }>();
      for (const e of edits) {
        const cx = Math.floor(e.x / 16);
        const cz = Math.floor(e.z / 16);
        const key = `${cx},${cz}`;
        const bucket = byChunk.get(key) ?? { cx, cz, edits: [] };
        bucket.edits.push(e);
        byChunk.set(key, bucket);
      }
      setBusy(label + '…');
      try {
        for (const bucket of byChunk.values()) {
          await api.setBlocks(world.worldId, dim, bucket.cx, bucket.cz, bucket.edits, undefined, label);
        }
        await afterBlockEdit();
        toast(`${label}：${edits.length} 个方块（待保存）`, 'success');
      } catch (err) {
        fail(err);
        throw err;
      } finally {
        setBusy(null);
      }
    },
    [world, dim, afterBlockEdit, toast, fail],
  );

  /** 离线：填充/清空一个框选区域。 */
  const offlineFill = useCallback(
    async (box: { min: [number, number, number]; max: [number, number, number] }, id: string) => {
      if (!world || !dim) throw new Error('没有打开世界');
      const [x0, y0, z0] = box.min;
      const [x1, y1, z1] = box.max;
      const volume = (Math.abs(x1 - x0) + 1) * (Math.abs(y1 - y0) + 1) * (Math.abs(z1 - z0) + 1);
      if (volume > 4096) {
        // 服务端一次最多 4096 个方块：分批，按 Y 层切
        setBusy(`填充 ${volume} 个方块…`);
        try {
          let done = 0;
          for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y++) {
            const edits: { x: number; y: number; z: number; id: string }[] = [];
            for (let z = Math.min(z0, z1); z <= Math.max(z0, z1); z++) {
              for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++) edits.push({ x, y, z, id });
            }
            const byChunk = new Map<string, { cx: number; cz: number; edits: typeof edits }>();
            for (const e of edits) {
              const cx = Math.floor(e.x / 16);
              const cz = Math.floor(e.z / 16);
              const key = `${cx},${cz}`;
              const bucket = byChunk.get(key) ?? { cx, cz, edits: [] };
              bucket.edits.push(e);
              byChunk.set(key, bucket);
            }
            for (const bucket of byChunk.values()) {
              await api.setBlocks(world.worldId, dim, bucket.cx, bucket.cz, bucket.edits, undefined, '填充区域');
              done += bucket.edits.length;
            }
          }
          await afterBlockEdit();
          toast(`已填充 ${done} 个方块（待保存）`, 'success');
        } catch (err) {
          fail(err);
          throw err;
        } finally {
          setBusy(null);
        }
        return;
      }
      const edits: { x: number; y: number; z: number; id: string }[] = [];
      for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y++) {
        for (let z = Math.min(z0, z1); z <= Math.max(z0, z1); z++) {
          for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++) edits.push({ x, y, z, id });
        }
      }
      await offlineSetBlocks(edits, '填充区域');
    },
    [world, dim, offlineSetBlocks, afterBlockEdit, toast, fail],
  );

  /** 离线：批量写/删方块实体 NBT。 */
  const offlineSetBlockNbt = useCallback(
    async (positions: [number, number, number][], snbt: string | null) => {
      if (!world || !dim) throw new Error('没有打开世界');
      if (!positions.length) throw new Error('没有方块坐标');
      setBusy('写入 NBT…');
      try {
        const res = await api.setBlockNbt(world.worldId, dim, positions, snbt, undefined);
        await afterBlockEdit();
        toast(snbt ? `已写入 ${res.changed} 个方块 NBT（待保存）` : `已删除 ${res.changed} 个方块 NBT`, 'success');
        return { changed: res.changed };
      } catch (err) {
        fail(err);
        throw err;
      } finally {
        setBusy(null);
      }
    },
    [world, dim, afterBlockEdit, toast, fail],
  );

  /** 在线：走实例命令写 NBT（data merge block）。 */
  const onlineSetBlockNbt = useCallback(
    async (positions: [number, number, number][], snbt: string | null) => {
      const cid = mcsm?.connectionId;
      if (!cid) throw new Error('未连接 MCSM：在线写入需要实例命令');
      if (!positions.length) throw new Error('没有方块坐标');
      setBusy('在线写入 NBT…');
      try {
        let changed = 0;
        for (const [x, y, z] of positions) {
          if (snbt === null) {
            // 原版没有「删 NBT」命令：写 air 再写回方块是唯一干净的做法，
            // 这里保守起见只提示，不动方块，避免误删容器内容。
            toast(`原版命令不支持删除方块实体 NBT（${x},${y},${z}），请改用离线修改`, 'error');
            continue;
          }
          await api.mcsmCommand(cid, `data merge block ${Math.round(x)} ${Math.round(y)} ${Math.round(z)} ${snbt}`);
          changed++;
        }
        if (changed) toast(`已在线写入 ${changed} 个方块 NBT`, 'success');
        return { changed };
      } catch (err) {
        fail(err);
        throw err;
      } finally {
        setBusy(null);
      }
    },
    [mcsm, toast, fail],
  );

  /**
   * 框选区域的「局部更新」：按选区涉及的 region 重新下载，而不是整维度重拉。
   * 在线（MCSM）模式下这尤其重要 —— 服务器上改了几个方块，只需重下那 1~4 个 .mca。
   */
  const refreshSelectionRegions = useCallback(async () => {
    if (!world || !dim || !selection) {
      toast('先框选一块区域', 'info');
      return;
    }
    const names = new Set<string>();
    const push = (x: number, z: number) => names.add(`r.${Math.floor(x / 512)}.${Math.floor(z / 512)}.mca`);
    for (const b of selection.boxes) {
      // 必须遍历整个范围，不能只取两个角：框选跨越 2×2 区域时，
      // 只取 min/max 会漏掉另外两个 region（它们的方块也在选区里）。
      const rx0 = Math.floor(Math.min(b.min[0], b.max[0]) / 512);
      const rx1 = Math.floor(Math.max(b.min[0], b.max[0]) / 512);
      const rz0 = Math.floor(Math.min(b.min[2], b.max[2]) / 512);
      const rz1 = Math.floor(Math.max(b.min[2], b.max[2]) / 512);
      for (let rz = rz0; rz <= rz1; rz++) for (let rx = rx0; rx <= rx1; rx++) names.add(`r.${rx}.${rz}.mca`);
    }
    if (selection.single) push(selection.single.x, selection.single.z);
    if (!names.size) {
      toast('选区里没有坐标', 'error');
      return;
    }
    setBusy(`重新下载 ${names.size} 个 region…`);
    try {
      const store = getTileStore(world.worldId, dim);
      for (const name of names) {
        if (!store?.get(name)) continue;
        await store.reload(name);
      }
      await viewerRef.current?.reload();
      toast(`已按选区重下 ${names.size} 个 region（其余区块不受影响）`, 'success');
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  }, [world, dim, selection, toast, fail]);

  /** 读取方块信息：在线用命令 + KubeJS 探针，离线直接读 .mca。 */
  const readBlockInfo = useCallback(
    async (positions: [number, number, number][], mode: 'online' | 'offline'): Promise<string | null> => {
      if (!world || !dim || !positions.length) return null;
      const [x, y, z] = positions[0];
      if (mode === 'offline') {
        // 离线：用 region-stats 读这一格（体积 1 的选区）
        const stats = await api.regionStats(world.worldId, dim, [x, y, z], [x, y, z]);
        const top = stats.types[0];
        return top ? `${top.id} · ${stats.blocks} 个方块 · ${stats.types.length} 种类型` : '该坐标是空气 / 没有方块';
      }
      const cid = mcsm?.connectionId;
      if (!cid) throw new Error('未连接 MCSM：在线读取需要实例命令');
      await api.mcsmCommand(cid, `seprobe ${Math.round(x)} ${Math.round(y)} ${Math.round(z)}`);
      await new Promise((r) => setTimeout(r, 450));
      const log = await api.mcsmLog(cid, 120);
      const lines = log.text.split('\n').filter((l) => l.includes('[SE]'));
      const last = lines.length ? lines[lines.length - 1] : '';
      const at = last.indexOf('[SE]');
      if (at >= 0) {
        try {
          const info = JSON.parse(last.slice(at + 4));
          if (info?.error) return `探针报错：${info.error}`;
          const props =
            info.properties && Object.keys(info.properties).length
              ? ` [${Object.entries(info.properties)
                  .map(([k, v]) => `${k}=${v}`)
                  .join(',')}]`
              : '';
          const nbt = info.nbt ? ` · NBT ${String(info.nbt).slice(0, 120)}…` : ' · 无方块实体';
          return `${info.id}${props}${nbt}`;
        } catch {
          /* 落到原版命令 */
        }
      }
      // 没装探针：退回原版能做的（读方块实体 NBT）
      await api.mcsmCommand(cid, `data get block ${Math.round(x)} ${Math.round(y)} ${Math.round(z)}`);
      await new Promise((r) => setTimeout(r, 400));
      const log2 = await api.mcsmLog(cid, 40);
      const tail = log2.text
        .split('\n')
        .map((l) => l.replace(/^\[\d\d:\d\d:\d\d\]\s*/, '').trim())
        .filter(Boolean)
        .slice(-2)
        .join(' / ');
      return tail ? `服务器：${tail.slice(0, 240)}` : '服务器没有返回内容（区块可能未加载）';
    },
    [world, dim, mcsm],
  );

  const clearSelection = useCallback(() => {
    // 通过重载/刷新由 ChunkViewer 自带的按钮或右键完成；这里只清空右栏数据
    setSelection(null);
    setRightTab('container' === rightTab ? 'selection' : rightTab);
  }, [rightTab]);

  return (
    <div className="app">
      <header className="header">
        <div className="brand">
          <span className="dot" />
          存档编辑器
          <small>Minecraft Java · NBT/Anvil</small>
        </div>
        {world ? (
          <>
            <span className="pill good">{world.meta.versionName || '未知版本'}</span>
            <span className="pill">DataVersion {world.meta.dataVersion}</span>
            <span className="pill">{world.meta.storageKind === 'dir' ? '目录' : world.meta.storageKind === 'zip' ? 'zip' : '单文件'}</span>
            {world.dirtyChunks > 0 ? <span className="pill dirty">{world.dirtyChunks} 个脏 chunk</span> : null}
            {world.meta.canWrite ? null : <span className="pill warn">只读</span>}
          </>
        ) : (
          <span className="hint">打开一个世界目录 / zip / .mca 开始</span>
        )}
        <div className="spacer" />
        {config && config.pack.itemCount > 0 ? (
          <span className="pill" title="内容包">
            物品库 {config.pack.itemCount.toLocaleString()}
            {config.pack.atlas ? ' · 图标✓' : ' · 无图标'}
          </span>
        ) : null}
        <button
          className="version-pill mono"
          onClick={() => void checkUpdate(true)}
          title={`当前前端版本 v${APP_VERSION} (${APP_BUILD_ID})\n点击检查更新；资源未同步时请按 Ctrl+Shift+R 强制刷新`}
        >
          v{APP_VERSION} · {APP_BUILD_ID}
        </button>
      </header>

      {remoteVer && isNewerVersion(remoteVer) && !verDismissed ? (
        <div className="update-banner" role="alert">
          <span>
            检测到新版本 <b className="mono">v{remoteVer.version} ({remoteVer.buildId})</b>（当前{' '}
            <span className="mono">v{APP_VERSION} ({APP_BUILD_ID})</span>），请按 <kbd>Ctrl+Shift+R</kbd> 强制刷新以更新资源
          </span>
          <button className="tiny primary" onClick={forceReloadApp}>
            立即刷新更新
          </button>
          <button className="tiny ghost" onClick={() => setVerDismissed(true)}>
            稍后
          </button>
        </div>
      ) : null}

      {autoRestoring && !world ? (
        <div className="restore-bar">
          <span className="hint">
            正在自动恢复上次现场：<strong>{autoRestoring}</strong>…
          </span>
          <button
            className="ghost"
            onClick={() => {
              autoRestoreCancelled.current = true;
              setAutoRestoring(null);
            }}
          >
            取消
          </button>
        </div>
      ) : null}

      {busy && !world ? (
        <div className="busy-overlay" role="status" aria-live="polite">
          <div className="busy-spinner" />
          <div className="busy-text">{busy}</div>
          <div className="busy-hint">
            首次打开要读 region 清单（普通用户密钥受面板限速，约 20~30 秒）；5 分钟内再次打开走缓存
          </div>
        </div>
      ) : null}

      {savedSession && !world ? (
        <div className="restore-bar">
          <span className="hint">
            上次打开：<strong>{savedSession.label}</strong>
            {savedSession.dim ? ` · ${savedSession.dim}` : ''}
            {savedSession.region ? ` · ${savedSession.region}` : ''}
            <span style={{ marginLeft: 8 }}>
              {new Date(savedSession.savedAt).toLocaleString()}
            </span>
          </span>
          <button className="primary" onClick={() => void restoreSession()} disabled={!!busy}>
            恢复上次
          </button>
          <button className="ghost" onClick={() => { void clearSession(); setSavedSession(null); }}>
            忘记
          </button>
        </div>
      ) : null}

      <div className="main">
        {/* 左：维度 / 队伍 / MCA */}
        <div className="column left-col">
          <LeftSidebar
            dims={dims}
            dim={dim}
            onDim={(id) => void selectDim(id)}
            regions={regions}
            regionName={regionName}
            onPickRegion={(name) => void selectRegion(name)}
            onFitCluster={(names) => {
              setCenterView('map');
              setMapFit((prev) => ({ names, nonce: (prev?.nonce ?? 0) + 1 }));
            }}
            teamView={teamView}
            teamLoading={teamLoading}
            teamError={teamError}
            onRetryTeams={() => setTeamReloadSeq((n) => n + 1)}
            onOpenTeams={() => {
              setTeamDialogId(null);
              setShowTeamChunks(true);
            }}
            onOpenTeam={(id) => {
              setTeamDialogId(id);
              setShowTeamChunks(true);
            }}
            busy={!!busy}
          />
        </div>

        {/* 中：地图 / 3D */}
        <div className="column" style={{ flex: 1, minWidth: 0 }}>
          <div className="panel-title center-panel-title">
            <div className="view-tabs">
              <button
                className={centerView === 'map' ? 'active' : ''}
                onClick={() => switchToMap(true)}
                title="按方块顶面颜色上色的 2D 地图（从 3D 切回时自动跟随当前 3D 镜头位置）"
              >
                地图
              </button>
              <button
                className={centerView === '3d' ? 'active' : ''}
                onClick={() => {
                  setInitialCamera(null);
                  if (chunkIndexSel === null) {
                    // 未显式选中区块时，优先跟随当前 2D 地图中心所在区块；其次选当前 region 容器最多的区块
                    if (mapViewRef.current) {
                      const cx = Math.floor(mapViewRef.current.pan.x / 16);
                      const cz = Math.floor(mapViewRef.current.pan.y / 16);
                      const rx = Math.floor(cx / 32);
                      const rz = Math.floor(cz / 32);
                      const name = `r.${rx}.${rz}.mca`;
                      const lx = ((cx % 32) + 32) % 32;
                      const lz = ((cz % 32) + 32) % 32;
                      const index = lx + lz * 32;
                      if (name !== regionName) {
                        void selectRegion(name, undefined, undefined, undefined, index);
                      } else {
                        setChunkIndexSel(index);
                      }
                    } else {
                      const entries = Object.entries(regionView?.containerCounts ?? {}).sort((a, b) => b[1] - a[1]);
                      if (entries.length) setChunkIndexSel(Number(entries[0][0]));
                      else setChunkIndexSel(16 + 16 * 32);
                    }
                  }
                  setCenterView('3d');
                }}
                onPointerEnter={() => { if (world && dim) void loadChunkViewer().catch(() => undefined); }}
                title="3D 渲染选中区块（或当前地图中心区块）及其周围区块"
              >
                3D
              </button>
            </div>
            {regionView ? (
              <span className="count">
                {regionView.region} · {regionView.scanned ? `${regionView.containers?.length ?? 0} 容器` : '未扫描'}
              </span>
            ) : regions.length ? (
              <span className="count">
                region 总览 · {regions.length}
                {remoteMode ? ' · 远程按需' : ''}
              </span>
            ) : null}
            {chunkInfo ? (
              <span className="count" title="当前 3D/地图选中的区块；固定在这一行，不再挤动布局">
                chunk {chunkInfo.cx},{chunkInfo.cz} · {chunkInfo.count} 容器
              </span>
            ) : null}
            <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 4 }}>
              {centerView === '3d' ? (
                <button
                  type="button"
                  className="tiny"
                  onClick={() => viewerRef.current?.saveScreenshot()}
                  disabled={!world || !dim}
                  title="保存当前 3D 视角为 PNG 截图"
                >
                  保存截图
                </button>
              ) : null}
              {missingAssets ? (
                <div className="missing-wrap" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    className={`tiny missing-btn ${missingMenuOpen ? 'active' : ''}`}
                    onClick={() => setMissingMenuOpen((v) => !v)}
                    title="查看当前内容包缺失材质的模组清单"
                  >
                    缺素材 {missingAssets.total} ▾
                  </button>
                  {missingMenuOpen ? (
                    <div className="missing-menu" role="menu">
                      <div className="missing-menu-head">
                        <span>
                          缺素材 <b>{missingAssets.total}</b> 种 · 共 {missingAssets.mods.length} 个模组
                        </span>
                      </div>
                      <div className="missing-menu-list">
                        {missingAssets.mods.map((m) => (
                          <div key={m.mod} className="missing-menu-item">
                            <span className="mono">{m.mod}</span>
                            <span className="pill">{m.count}</span>
                          </div>
                        ))}
                      </div>
                      <div className="missing-menu-foot">
                        <span className="hint">地图/3D 暂用 hash 色块代替；补上内容包后重新打开即可显示真实材质</span>
                        <button
                          type="button"
                          className="tiny ghost"
                          onClick={() => {
                            setMissingAssets(null);
                            setMissingMenuOpen(false);
                          }}
                        >
                          忽略
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}
              <button
                className="tiny"
                onClick={async () => {
                  if (!world || !dim || !regionName) return;
                  setBusy('重新扫描…');
                  try {
                    await api.scan(world.worldId, dim, [regionName], true);
                    const view = await api.region(world.worldId, dim, regionName);
                    setRegionView(view);
                    const list = await api.containers(world.worldId, { dim, region: regionName });
                    setContainers(list.containers);
                    toast('已重新扫描', 'success');
                  } catch (err) {
                    fail(err);
                  } finally {
                    setBusy(null);
                  }
                }}
                disabled={!regionName || !!busy}
              >
                扫描本 region
              </button>
              <button className="tiny" onClick={() => void scanDim()} disabled={!dim || !!busy}>
                扫描整维度
              </button>
            </div>
          </div>

          {/*
            地图与 3D 常驻挂载：用 CSS 隐藏切换，而不是条件渲染。
            条件渲染会把 canvas / WebGL 场景整个销毁重建 —— 这正是「来回切页卡顿、
            重新下载 region」的根因。两者共用 tile-store 与 core 的 chunkCache，
            隐藏期间暂停重绘（active=false），但数据不丢。
          */}
          {connectionLost && remoteMode ? (
            <div className="conn-lost-bar">
              <span>
                MCSM 连接已断开（面板会清理闲置连接），当前读不到新的 region
              </span>
              <button className="tiny" onClick={() => void reconnectMcsm()} disabled={!!busy}>
                重连
              </button>
              <button className="tiny" onClick={() => setShowMcsm(true)}>
                重新连接…
              </button>
            </div>
          ) : null}
          <div className="center-pane-stack">
            <div className="center-pane" style={{ display: centerView === 'map' ? 'flex' : 'none' }}>
              <PaneBoundary name="地图" hint="试试切回 3D 再切回来，或刷新页面">
              {world && dim && regions.length ? (
                <Suspense fallback={<div className="empty-state">加载地图…</div>}>
                  <MapView
                    key={JSON.stringify([world.worldId, dim])}
                    worldId={world.worldId}
                    dim={dim}
                    regions={regions}
                    remote={remoteMode}
                    focusRegion={regionName}
                    containers={containers}
                    teams={teamView?.teams ?? []}
                    dirtyChunks={regionView?.dirtyChunks ?? []}
                    selectedChunk={chunkIndexSel}
                    focus={jumpFocus}
                    onSelectChunk={(name, i) => {
                      setInitialCamera(null);
                      if (name === regionName) setChunkIndexSel((prev) => (prev === i ? null : i));
                      else void selectRegion(name, undefined, undefined, undefined, i);
                    }}
                    initialView={initialMap}
                    onViewChange={(v) => {
                      mapViewRef.current = v;
                      const nx = Math.round(v.pan.x);
                      const ny = world?.meta.spawn?.[1] ?? 64;
                      const nz = Math.round(v.pan.y);
                      setCenterCoord((prev) => (prev && prev.x === nx && prev.z === nz ? prev : { x: nx, y: ny, z: nz }));
                    }}
                    onHoverCoord={setPointerCoord}
                    refresh={mapRefresh}
                    fit={mapFit}
                    active={centerView === 'map'}
                  />
                </Suspense>
              ) : (
                <div className="empty-state">
                  {dim ? '该维度还没有 region' : '先选择左侧维度'}
                  <br />
                  <span style={{ fontSize: 11.5 }}>底图按 .mca 文件名 hash 上色；放大或单击才下载对应文件</span>
                </div>
              )}
              </PaneBoundary>
            </div>
            <div className="center-pane viewer-pane" style={{ display: centerView === '3d' ? 'flex' : 'none' }}>
              <PaneBoundary name="3D 视图" hint="多半是显卡/WebGL 出问题：先切回地图，或刷新页面重试">
              {mounted3d && world && dim ? (
                <Suspense fallback={<div className="empty-state">加载 3D 渲染器…</div>}>
                  <ChunkViewer
                    key={mounted3d.key}
                    ref={viewerRef}
                    inline
                    active={centerView === '3d'}
                    worldId={world.worldId}
                    dim={dim}
                    cx={mounted3d.cx}
                    cz={mounted3d.cz}
                    label={`chunk ${mounted3d.cx},${mounted3d.cz}`}
                    atlasUrl={atlas3d ?? undefined}
                    onClose={() => switchToMap(true)}
                    initialCamera={initialCamera}
                    focusPosition={focus3d?.key === mounted3d.key ? focus3d.pos : undefined}
                    onFocusHandled={onViewerFocusHandled}
                    onReady={onViewerReady}
                    onCameraChange={onViewerCameraChange}
                    onHoverCoord={setPointerCoord}
                    onSelectionChange={onViewerSelectionChange}
                    onMissingAssets={setMissingAssets}
                    onEdited={() => {
                      refreshMapTiles([`r.${Math.floor(mounted3d.cx / 32)}.${Math.floor(mounted3d.cz / 32)}.mca`]);
                      // 方块改动后重新取一次 world 摘要（脏 chunk / 撤销可用性）。
                      // LocalEditor.world() 走的是 session 的实时 getter，所以这里
                      // 拿到的一定是改动之后的状态。
                      if (world) void refreshWorld(world.worldId);
                    }}
                    onUndo={async () => {
                      await doUndo();
                      refreshMapTiles([`r.${Math.floor(mounted3d.cx / 32)}.${Math.floor(mounted3d.cz / 32)}.mca`]);
                    }}
                  />
                </Suspense>
              ) : (
                <div className="empty-state">
                  先在「地图」里点一个已下载的区块
                  <br />
                  <span style={{ fontSize: 11.5 }}>或用容器详情里的「3D 查看」直接定位</span>
                </div>
              )}
              </PaneBoundary>
            </div>
          </div>

        </div>

        {/* 右：服务器/来源聚焦卡 + 实时坐标卡 + 当前选择 / 已修改 / 本区实体 / 更多(容器) */}
        <div className="column right-col">
          <div className={`server-card${remoteMode || mcsm ? ' is-remote' : ''}`}>
            <SourceSelector
              sources={sources}
              currentId={sourceId}
              busy={busy}
              onSelect={(source) => void pickSource(source)}
              onAddLocal={() => void openLocal()}
              onAddMcsm={() => {
                setMcsmDialogMode('connect');
                setMcsmInitial(null);
                setShowMcsm(true);
              }}
              onForget={(id) => setConfirmRemoveId(id)}
            />
            {world ? (
              <div className="server-card-path mono" title={world.meta.sourcePath}>
                {world.meta.sourcePath}
              </div>
            ) : null}
            <div className="server-card-actions">
              <button
                type="button"
                className="server-btn entities"
                onClick={() => setShowEntityDrops(true)}
                disabled={!world}
                title="合并视图：全服掉落物 + entities/ 实体浏览（区分掉落物与生物/其它、过量告警、.mcc 检测）"
              >
                实体 / 掉落物
              </button>
              <button
                type="button"
                className="server-btn players"
                onClick={() => setShowPlayers(true)}
                disabled={!world}
                title="玩家数据：背包 / 护甲 / 副手 / 末影箱 / 饰品 / 完整 NBT（支持物品图标渲染与在线/离线双模式）"
              >
                玩家数据
              </button>
              {remoteMode ? (
                <>
                  <button
                    type="button"
                    className="server-btn refresh"
                    onClick={() => void refreshRegion()}
                    disabled={!!busy || !regionName}
                    title="重新下载当前 region 并重绘；地图缩放/3D 相机不变"
                  >
                    刷新
                  </button>
                  <button
                    type="button"
                    className="server-btn reconnect"
                    onClick={() => void reconnectMcsm()}
                    disabled={!!busy || !mcsm}
                    title="重新获取 MCSM 连接（不重建世界、不动当前视角）"
                  >
                    重连
                  </button>
                </>
              ) : null}
              {mcsm ? (
                <button
                  type="button"
                  className="server-btn switch"
                  onClick={() => {
                    setMcsmDialogMode('switch');
                    setMcsmInitial(null);
                    setShowMcsm(true);
                  }}
                  title="复用当前 MCSM 服务器连接，直接回到实例列表切换同服实例（不用重新输入 apikey）"
                >
                  切换实例
                </button>
              ) : null}
            </div>
          </div>

          <CoordCard
            dims={dims}
            currentDim={dim}
            selectedCoord={selectedCoord}
            pointerCoord={pointerCoord}
            centerCoord={centerCoord}
            defaultY={world?.meta.spawn?.[1] ?? 64}
            disabled={!world || dims.length === 0}
            onJump={(t) => void doJump(t)}
            onClearSelection={clearSelection}
          />

          <div className="right-panel">
            <div className="tabs right-tabs">
              <button className={rightTab === 'selection' ? 'active' : ''} onClick={() => setRightTab('selection')}>
                当前选择{selection && selection.total ? ` (${selection.total.toLocaleString()})` : ''}
              </button>
              <button className={rightTab === 'modified' ? 'active' : ''} onClick={() => setRightTab('modified')}>
                已修改{changes.length ? ` (${changes.length})` : ''}
              </button>
              <button className={rightTab === 'drops' ? 'active' : ''} onClick={() => setRightTab('drops')}>
                本区实体{dropSummary ? ` (${dropSummary.stacks})` : ''}
              </button>
              <div className="right-more-wrap" onClick={(e) => e.stopPropagation()}>
                <button
                  className={rightTab === 'container' ? 'active' : ''}
                  onClick={() => setMoreMenuOpen((v) => !v)}
                  title="二级菜单：容器（后续将升级为非空 NBT 方块统计与合并物品栏）"
                >
                  更多 ▾
                </button>
                {moreMenuOpen ? (
                  <div className="right-more-menu">
                    <button
                      className={rightTab === 'container' ? 'active' : ''}
                      onClick={() => {
                        setRightTab('container');
                        setMoreMenuOpen(false);
                      }}
                    >
                      <span>容器（原栏目）</span>
                      <span className="hint mono">{visibleContainers.length}</span>
                    </button>
                    <button
                      onClick={() => {
                        setRightTab('selection');
                        setMoreMenuOpen(false);
                        toast('非空 NBT 方块同 NBT 合并视图规划中；3D 框选已支持按 (方块ID+NBT) 合并展示', 'info');
                      }}
                    >
                      <span>非空 NBT 方块</span>
                      <span className="hint">规划中</span>
                    </button>
                  </div>
                ) : null}
              </div>
              <button
                type="button"
                className="tiny right-clear-btn"
                style={{ marginLeft: 'auto' }}
                onClick={clearSelection}
                disabled={!selection?.total && !selectedCoord}
                title="清空当前单选 / 框选"
              >
                清空选择
              </button>
            </div>
            {rightTab === 'selection' ? (
              <>
                <OnlineOps
                  cid={mcsm?.connectionId ?? null}
                  selection={selection}
                  busy={!!busy}
                  mode={applyMode}
                  onModeChange={setApplyMode}
                  actions={{
                    offlineSetBlocks: offlineSetBlocks,
                    offlineFill: offlineFill,
                    openNbt: (positions, id) => {
                      const single = selection?.single ?? null;
                      const pos: [number, number, number] | null =
                        single && positions.some((p) => p[0] === single.x && p[1] === single.y && p[2] === single.z)
                          ? [single.x, single.y, single.z]
                          : (positions[0] ?? null);
                      setNbtTarget({
                        id,
                        pos,
                        positions,
                        snbt: single?.nbt ?? selection?.items.find((it) => it.id === id)?.nbt ?? null,
                      });
                    },
                    readInfo: readBlockInfo,
                    refreshSelectionRegions: refreshSelectionRegions,
                  }}
                  onToast={toast}
                />
                <SelectionGrid
                  summary={selection}
                  busy={!!busy}
                  onOpenNbt={(item) =>
                    setNbtTarget({
                      id: item.id,
                      pos: item.positions[0] ?? null,
                      positions: item.positions,
                      snbt: item.nbt,
                    })
                  }
                  onFocus={() => viewerRef.current?.focusSelection()}
                />
              </>
            ) : rightTab === 'modified' ? (
              <div className="change-list scroll">
                {changes.length === 0 ? (
                  <div className="empty-state">
                    还没有方块改动
                    <br />
                    <span style={{ fontSize: 11.5 }}>破坏/放置方块、写 NBT 后会出现在这里（撤销后自动消失）</span>
                  </div>
                ) : (
                  changes.map((c, i) => (
                    <div
                      key={`${c.x},${c.y},${c.z},${i}`}
                      className="change-row"
                      onClick={() => {
                        if (world && dim) focus3dBlock(world.worldId, dim, c.x, c.y, c.z);
                      }}
                      title="点击在 3D 里看向这个方块"
                    >
                      <span className="mono">
                        {c.x},{c.y},{c.z}
                      </span>
                      <span className="hint mono">
                        {c.beforeId || '—'} → {c.afterId || '—'}
                      </span>
                      {c.afterNbt ? <span className="badge nbt">NBT</span> : null}
                    </div>
                  ))
                )}
              </div>
            ) : rightTab === 'drops' ? (
              <DropPanel
                drops={drops}
                busy={dropsBusy}
                dim={dim}
                cid={mcsm?.connectionId ?? null}
                onToast={toast}
                onFocus={(d) => {
                  setChunkIndexSel(chunkIndex(d.cx, d.cz));
                  if (world && dim) focus3dBlock(world.worldId, dim, d.pos[0], d.pos[1], d.pos[2]);
                }}
              />
            ) : (
              <div className="right-container-view">
                <div className="right-container-list">
                  <div className="panel-title">
                    容器 <span className="count">{visibleContainers.length}</span>
                    {job?.state === 'running' ? (
                      <span className="count" style={{ color: 'var(--accent)' }}>
                        扫描 {job.scanned}/{job.total}
                      </span>
                    ) : null}
                  </div>
                  <ContainerList
                    containers={visibleContainers}
                    selectedKey={selectedKey}
                    onSelect={(c) => void selectContainer(c)}
                    chunkFilter={chunkInfo ? { cx: chunkInfo.cx, cz: chunkInfo.cz } : null}
                    onClearChunk={() => setChunkIndexSel(null)}
                    query={containerQuery}
                    onQuery={setContainerQuery}
                  />
                </div>
                {detail ? (
                  <ContainerDetail
                    detail={detail}
                    initialTab={initialTab}
                    selectedSlot={selectedSlot}
                    onSelectSlot={setSelectedSlot}
                    onItemsChange={(items) => void patchItems(items)}
                    onSnbtChange={(snbt) => void patchSnbt(snbt)}
                    onTreeChange={(tree) => void patchTree(tree)}
                    onPickItem={(slot) => setPicker({ slot })}
                    onRender3D={(cx, cz) => {
                      setChunkIndexSel(chunkIndex(cx, cz));
                      setCenterView('3d');
                    }}
                    busy={!!busy}
                  />
                ) : (
                  <div className="empty-state">
                    从上面的容器列表选一个容器
                    <br />
                    <span style={{ fontSize: 11.5 }}>后续该二级栏目将升级为「非空 NBT 方块统计与合并查看」</span>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      <footer className="footer">
        <div className="status">
          <span>
            修订 <b>{world?.revision ?? '—'}</b>
          </span>
          <span>
            脏 chunk <b style={{ color: world && world.dirtyChunks > 0 ? 'var(--purple)' : undefined }}>{world?.dirtyChunks ?? 0}</b>
          </span>
          <span>
            {regionName ? `region ${regionName}` : '未选 region'}
            {dim ? ` · ${dim}` : ''}
          </span>
          {selectedDimInfo ? <span>{selectedDimInfo.regionCount} region / {(selectedDimInfo.sizeBytes / 1024 / 1024).toFixed(0)} MiB</span> : null}
        </div>
        <button onClick={() => void doUndo()} disabled={!world?.canUndo || !!busy} title="撤销 (Ctrl+Z)">
          撤销
        </button>
        <button onClick={() => void doRedo()} disabled={!world?.canRedo || !!busy} title="重做 (Ctrl+Shift+Z)">
          重做
        </button>
        <button onClick={() => void openDryRun()} disabled={!world || !!busy}>
          dry-run
        </button>
        <button onClick={() => void exportZip()} disabled={!world || !world.dirtyChunks || !!busy}>
          导出 zip
        </button>
        <button onClick={() => void openDryRun()} disabled={!world || !world.dirtyChunks || !!busy}>
          写回…
        </button>
        <button className="primary" onClick={() => void writeBack()} disabled={!world || !world.dirtyChunks || !!busy} title="直接写回本地（备份 + 回读校验）">
          保存
        </button>
      </footer>

      {picker && detail ? (
        <ItemPicker
          slot={picker.slot}
          format={detail.format}
          onClose={() => setPicker(null)}
          onPick={(item, count) => {
            const existing = detail.items.find((i) => i.slot === picker.slot);
            const next = existing
              ? detail.items.map((i) => (i.slot === picker.slot ? { ...i, id: item.id, count, dataSnbt: null, dataTree: null, clearData: true } : i))
              : [...detail.items, { slot: picker.slot, id: item.id, count, format: detail.format, clearData: true }];
            setPicker(null);
            void patchItems(next);
          }}
        />
      ) : null}

      {dryRun ? (
        <DryRunDialog
          report={dryRun}
          onClose={() => setDryRun(null)}
          onExportRegion={(name) => void exportRegion(name)}
          onExportZip={() => void exportZip()}
          onWriteBack={() => void writeBack()}
          onUploadMcsm={() => void uploadMcsm()}
          mcsmReady={!!mcsm}
          busy={!!busy}
        />
      ) : null}

      {showPlayers && world ? (
        <PlayerDialog
          worldId={world.worldId}
          cid={mcsm?.connectionId ?? null}
          onClose={() => setShowPlayers(false)}
          onJump={(t) => {
            if (!dims.some((d) => d.id === t.dim)) {
              toast(`存档里没有维度 ${t.dim}`, 'error');
              return;
            }
            setShowPlayers(false);
            void doJump({ dim: t.dim, x: t.x, y: t.y, z: t.z, mode: t.mode });
          }}
          onToast={toast}
        />
      ) : null}
      {showEntityDrops && world ? (
        <EntityDropsDialog
          worldId={world.worldId}
          dims={dims}
          currentDim={dim}
          cid={mcsm?.connectionId ?? null}
          onClose={() => setShowEntityDrops(false)}
          onToast={toast}
          onJump={(t) => {
            if (!dims.some((d) => d.id === t.dim)) {
              toast(`存档里没有维度 ${t.dim}（没有 region 目录），无法跳转`, 'error');
              return;
            }
            setShowEntityDrops(false);
            void doJump(t);
          }}
        />
      ) : null}
      {showTeamChunks && world ? (
        <TeamChunksDialog
          worldId={world.meta.id}
          dims={dims}
          spawnY={world.meta.spawn?.[1] ?? 64}
          initialTeamId={teamDialogId}
          onClose={() => setShowTeamChunks(false)}
          onJump={(t) => {
            if (!dims.some((d) => d.id === t.dim)) {
              toast(`存档里没有维度 ${t.dim}（没有 region 目录），无法跳转`, 'error');
              return;
            }
            // 领地都是成片的：直接给 4 像素/方块，省得再手动放大
            void doJump({ ...t, zoom: 4 });
          }}
        />
      ) : null}
      {showMcsm ? (
        <McsmDialog
          initial={mcsmInitial ?? undefined}
          resume={
            mcsmDialogMode === 'switch' && mcsm
              ? { connectionId: mcsm.connectionId, base: mcsm.base, instanceUuid: mcsm.instanceUuid }
              : undefined
          }
          onClose={() => {
            setShowMcsm(false);
            setMcsmInitial(null);
          }}
          onOpened={onMcsmOpenedLocalAware}
          onOpenedRemote={openMcsmRemote}
          allowPull={!config?.bridgeOnly}
          toast={toast}
        />
      ) : null}

      {/* 在线通道只取决于有没有 MCSM 连接：MCSM 模式下 localMode 也是 true
          （走 LocalEditor + 远程 storage），用它判断会让远程模式永远用不了在线操作。 */}
      {nbtTarget && world && dim ? (
        <BlockNbtDialog
          target={nbtTarget}
          dim={dim}
          cid={mcsm?.connectionId ?? null}
          canOnline={!!mcsm?.connectionId}
          onClose={() => setNbtTarget(null)}
          onApply={async (positions, snbt) => {
            const res = await offlineSetBlockNbt(positions, snbt);
            return res;
          }}
          onOnlineApply={async (positions, snbt) => onlineSetBlockNbt(positions, snbt)}
        />
      ) : null}

      {confirmRemoveId ? (() => {
        const target = sources.find((s) => s.id === confirmRemoveId) ?? null;
        return (
          <Modal
            title="确认移除来源"
            subtitle="只从来源下拉列表移除记录，不会删除任何存档或服务器文件"
            onClose={() => setConfirmRemoveId(null)}
            width={420}
            footer={
              <>
                <button className="ghost" onClick={() => setConfirmRemoveId(null)}>
                  取消
                </button>
                <button
                  className="danger"
                  onClick={() => {
                    const id = confirmRemoveId;
                    setConfirmRemoveId(null);
                    void forgetSource(id);
                  }}
                >
                  确认移除
                </button>
              </>
            }
          >
            <div style={{ fontSize: 13, lineHeight: 1.6 }}>
              确定要从来源列表中移除 <strong>{target?.label ?? confirmRemoveId}</strong> 吗？
              {target?.kind === 'mcsm' && target.base ? (
                <div className="hint mono" style={{ marginTop: 6 }}>
                  {target.base}
                  {target.worldPath ? ` · ${target.worldPath}` : ''}
                </div>
              ) : null}
            </div>
          </Modal>
        );
      })() : null}

      <ItemTooltipHost />
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`}>
          {t.message}
        </div>
      ))}
    </div>
  );
}
