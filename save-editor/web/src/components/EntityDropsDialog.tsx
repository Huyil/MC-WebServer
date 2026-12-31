/**
 * 合并后的「实体 / 全服掉落物」中心（取代原独立的「全服掉落物」与「entities/」两个入口）。
 *
 * 能力覆盖：
 *  - 兼容 1.17+/1.21.1 独立 `entities/` 目录与 ≤1.16 内嵌 `region/` 的 `Level.Entities`；
 *  - 自动识别超大外部区块文件 `c.X.Z.mcc`（>1MB 实体溢出告警）；
 *  - 区分掉落物 (`minecraft:item`) / 生物 (`mob`) / 投射物·载具·展示等其它实体 (`other`)；
 *  - 计算并高亮单区块 / 区域过量实体占用，支持自定义告警阈值；
 *  - 同时支持「全服扫描总览」与「单文件浏览」两种视图，一键定位地图/3D，并支持带维度前缀的在线清理。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { Modal } from './Modal';
import { ItemIcon } from './ItemIcon';
import type {
  DimensionInfo,
  DropScanJob,
  DropScanResult,
  EntityCategory,
  ExternalChunkFile,
} from '../types';

interface EntityManifestEntry {
  name: string;
  rx: number;
  rz: number;
  bytes: number;
  mtimeMs: number | null;
}

interface EntityChunkDensity {
  cx: number;
  cz: number;
  total: number;
  drops: number;
  dropItems: number;
  mobs: number;
  other: number;
  frozen: number;
  topId: string;
  topCount: number;
}

interface EntityRegionView {
  dim: string;
  region: string;
  exists: boolean;
  relPath: string | null;
  storageLayout?: 'entities-dir' | 'legacy-region' | 'missing';
  bytes: number;
  chunks: number;
  total: number;
  drops?: number;
  dropItems?: number;
  mobs?: number;
  other?: number;
  frozen?: number;
  kinds: { id: string; category?: EntityCategory; count: number; items?: number }[];
  hotChunks?: EntityChunkDensity[];
  sample: {
    id: string;
    category?: EntityCategory;
    pos: [number, number, number];
    cx?: number;
    cz?: number;
    uuid: string;
    name: string | null;
    passengers: number;
    itemId?: string;
    itemCount?: number;
    age?: number | null;
  }[];
  truncated: boolean;
  ms: number;
  error?: string;
}

function fmtBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${n} B`;
}

function fmtCount(n: number): string {
  return n >= 10000 ? `${(n / 1000).toFixed(1)}k` : n.toLocaleString();
}

function layoutBadge(layout?: string): string {
  if (layout === 'entities-dir') return '独立 entities/';
  if (layout === 'legacy-region') return '旧版内嵌 region/';
  return '无实体目录';
}

function catLabel(c?: EntityCategory): string {
  if (c === 'drop') return '掉落物';
  if (c === 'mob') return '生物';
  return '其它';
}

type Mode = 'scan' | 'browse';
type ScanTab = 'hot' | 'regions' | 'kinds' | 'dims';
type CatFilter = 'all' | EntityCategory;

export function EntityDropsDialog({
  worldId,
  dims,
  currentDim,
  cid,
  onClose,
  onJump,
  onToast,
}: {
  worldId: string;
  dims: DimensionInfo[];
  currentDim: string | null;
  cid: string | null;
  onClose: () => void;
  onJump: (t: { dim: string; x: number; y: number; z: number; mode: 'map' | '3d'; zoom?: number }) => void;
  onToast: (msg: string, kind?: 'info' | 'error' | 'success') => void;
}) {
  const [mode, setMode] = useState<Mode>('scan');

  // ---------- 全服扫描状态
  const [job, setJob] = useState<DropScanJob | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanDim, setScanDim] = useState<string>('__all__');
  const [forceOnly, setForceOnly] = useState(false);
  const [threshold, setThreshold] = useState(100);
  const [scanTab, setScanTab] = useState<ScanTab>('hot');
  const [catFilter, setCatFilter] = useState<CatFilter>('all');
  const [query, setQuery] = useState('');
  const [clearing, setClearing] = useState(false);
  const timerRef = useRef<number | null>(null);
  const jobIdRef = useRef<string | null>(null);

  // ---------- 单文件浏览状态
  const [browseDim, setBrowseDim] = useState(currentDim ?? dims[0]?.id ?? 'minecraft:overworld');
  const [browseLayout, setBrowseLayout] = useState<'entities-dir' | 'legacy-region' | 'empty'>('entities-dir');
  const [files, setFiles] = useState<EntityManifestEntry[]>([]);
  const [extFiles, setExtFiles] = useState<ExternalChunkFile[]>([]);
  const [fileFilter, setFileFilter] = useState('');
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [fileView, setFileView] = useState<EntityRegionView | null>(null);
  const [browseBusy, setBrowseBusy] = useState<string | null>(null);
  const [browseError, setBrowseError] = useState<string | null>(null);
  const [browseCat, setBrowseCat] = useState<CatFilter>('all');
  const pickSeq = useRef(0);

  const dimLabel = useCallback((id: string) => dims.find((d) => d.id === id)?.label || id, [dims]);

  const stopPolling = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const startScan = useCallback(
    async (opts?: { forceLoadedOnly?: boolean; dim?: string; chunkThreshold?: number }) => {
      stopPolling();
      const prev = jobIdRef.current;
      if (prev) void api.cancelDropsJob(prev).catch(() => undefined);
      jobIdRef.current = null;
      setScanError(null);
      setJob(null);
      const useForce = opts?.forceLoadedOnly ?? forceOnly;
      const useDim = opts?.dim ?? scanDim;
      const useThreshold = opts?.chunkThreshold ?? threshold;
      try {
        const started = await api.dropsScan(worldId, {
          dims: useDim === '__all__' ? undefined : [useDim],
          forceLoadedOnly: useForce,
          chunkThreshold: useThreshold,
        });
        jobIdRef.current = started.jobId;
        timerRef.current = window.setInterval(async () => {
          try {
            const next = await api.dropsJob(started.jobId);
            setJob(next);
            if (next.state !== 'running') stopPolling();
          } catch (err) {
            stopPolling();
            setScanError((err as Error).message);
          }
        }, 400);
      } catch (err) {
        setScanError((err as Error).message);
      }
    },
    [worldId, forceOnly, scanDim, threshold, stopPolling],
  );

  // 打开时自动启动一次全服扫描；关闭时取消后台任务
  useEffect(() => {
    void startScan({ forceLoadedOnly: false, dim: '__all__', chunkThreshold: 100 });
    return () => {
      stopPolling();
      const id = jobIdRef.current;
      if (id) void api.cancelDropsJob(id).catch(() => undefined);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 单文件浏览：切维度加载清单
  const pickFile = useCallback(
    async (dimId: string, name: string) => {
      const seq = ++pickSeq.current;
      setSelectedFile(name);
      setFileView(null);
      setBrowseBusy(`解析 ${name}…`);
      setBrowseError(null);
      try {
        const res = (await api.entities(worldId, dimId, name, 300)) as EntityRegionView;
        if (pickSeq.current !== seq) return;
        setFileView(res);
      } catch (err) {
        if (pickSeq.current === seq) setBrowseError((err as Error).message);
      } finally {
        if (pickSeq.current === seq) setBrowseBusy(null);
      }
    },
    [worldId],
  );

  useEffect(() => {
    if (mode !== 'browse') return;
    let alive = true;
    const seq = ++pickSeq.current;
    setBrowseBusy('列 entities/ 目录…');
    setFiles([]);
    setExtFiles([]);
    setSelectedFile(null);
    setFileView(null);
    setBrowseError(null);
    api
      .entityManifest(worldId, browseDim)
      .then((res) => {
        if (!alive || pickSeq.current !== seq) return;
        setBrowseLayout(res.storageLayout ?? 'entities-dir');
        setFiles(res.tiles);
        setExtFiles(res.externalChunks ?? []);
        const biggest = [...res.tiles].sort((a, b) => b.bytes - a.bytes)[0];
        if (biggest && biggest.bytes > 8192) void pickFile(browseDim, biggest.name);
        else if (biggest) void pickFile(browseDim, biggest.name);
      })
      .catch((err) => alive && setBrowseError((err as Error).message))
      .finally(() => alive && setBrowseBusy(null));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, worldId, browseDim]);

  const inspectRegionInBrowse = (dimId: string, regionName: string) => {
    setMode('browse');
    setBrowseDim(dimId);
    setTimeout(() => void pickFile(dimId, regionName), 60);
  };

  /** 在线清理：必须带 `execute in <dim> run` 并回读控制台结果 */
  const sendClear = async (dimId: string, bounds: { x: number; z: number; dx: number; dz: number }, label: string, itemId?: string) => {
    if (!cid) {
      onToast('需要先连接 MCSM 才能在线清理', 'error');
      return;
    }
    const isNetherOrEnd = dimId === 'minecraft:the_nether' || dimId === 'minecraft:the_end';
    const y = isNetherOrEnd ? 0 : -64;
    const dy = isNetherOrEnd ? 256 : 384;
    const sel = [
      'type=item',
      itemId ? `nbt={Item:{id:"${itemId}"}}` : '',
      `x=${bounds.x}`,
      `y=${y}`,
      `z=${bounds.z}`,
      `dx=${bounds.dx}`,
      `dy=${dy}`,
      `dz=${bounds.dz}`,
    ]
      .filter(Boolean)
      .join(',');
    const cmd = `execute in ${dimId} run kill @e[${sel}]`;
    const who = itemId ? itemId.replace(/^minecraft:/, '') : '全部掉落物';
    if (!window.confirm(`清理 ${label} 范围内的${who}？\n\n将执行：\n${cmd}\n\n（只删掉落物，不动方块与其它生物）`)) return;
    setClearing(true);
    try {
      await api.mcsmCommand(cid, cmd);
      await new Promise((r) => setTimeout(r, 450));
      const log = await api.mcsmLog(cid, 60).catch(() => ({ text: '' }));
      const tail = log.text
        .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
        .split('\n')
        .map((l) => l.replace(/^\[\d\d:\d\d:\d\d\]\s*/, '').trim())
        .filter(Boolean)
        .slice(-2)
        .join(' / ');
      onToast(tail || `已发送清理命令：${label}`, 'success');
    } catch (err) {
      onToast(`清理失败：${(err as Error).message}`, 'error');
    } finally {
      setClearing(false);
    }
  };

  const result: DropScanResult | null = job?.result ?? null;
  const progress = job?.progress ?? null;
  const running = job?.state === 'running';
  const ent = result?.entities;

  const filteredHotChunks = useMemo(() => {
    if (!ent) return [];
    const q = query.trim().toLowerCase();
    return ent.hotChunks.filter((c) => {
      if (catFilter === 'drop' && c.drops === 0) return false;
      if (catFilter === 'mob' && c.mobs === 0) return false;
      if (catFilter === 'other' && c.other === 0) return false;
      if (!q) return true;
      return (
        c.topId.toLowerCase().includes(q) ||
        c.region.toLowerCase().includes(q) ||
        c.dim.toLowerCase().includes(q) ||
        `${c.cx},${c.cz}`.includes(q)
      );
    });
  }, [ent, catFilter, query]);

  const filteredRegions = useMemo(() => {
    if (!result) return [];
    const q = query.trim().toLowerCase();
    return result.regions.filter((r) => {
      if (catFilter === 'drop' && r.stacks === 0) return false;
      if (catFilter === 'mob' && (r.mobs ?? 0) === 0) return false;
      if (catFilter === 'other' && (r.other ?? 0) === 0) return false;
      if (!q) return true;
      return r.region.toLowerCase().includes(q) || r.dim.toLowerCase().includes(q);
    });
  }, [result, catFilter, query]);

  const filteredKinds = useMemo(() => {
    const list = ent?.kinds ?? result?.summary.kinds.map((k) => ({ id: k.itemId, category: 'drop' as const, count: k.stacks, items: k.count })) ?? [];
    const q = query.trim().toLowerCase();
    return list.filter((k) => {
      if (catFilter !== 'all' && k.category !== catFilter) return false;
      if (!q) return true;
      return k.id.toLowerCase().includes(q);
    });
  }, [ent, result, catFilter, query]);

  const sortedBrowseFiles = useMemo(() => {
    const q = fileFilter.trim().toLowerCase();
    const out = q ? files.filter((f) => f.name.toLowerCase().includes(q)) : files.slice();
    out.sort((a, b) => b.bytes - a.bytes);
    return out;
  }, [files, fileFilter]);

  const excessAlertsCount = (ent?.excessChunkCount ?? 0) + (ent?.externalChunks.length ?? 0);

  return (
    <Modal
      title="实体 / 全服掉落物"
      subtitle="兼容 1.21.1 独立 entities/ 与旧版 region/ · 区分掉落物与生物/其它实体 · 自动检测过量堆积与 .mcc"
      onClose={onClose}
      width={1060}
      footer={
        <>
          <span className="hint" style={{ marginRight: 'auto' }}>
            {mode === 'scan'
              ? running && progress
                ? `${progress.phase === 'listing' ? '列目录' : '解析'} ${progress.filesDone}/${progress.filesTotal} · ${progress.entitiesTotal ?? progress.stacks} 实体 · ${(progress.elapsedMs / 1000).toFixed(1)}s`
                : result
                  ? `${result.files} 文件（跳过 ${result.skippedFiles} 个空文件）· ${result.chunks} 区块 · ${fmtBytes(result.bytes)} · ${(result.elapsedMs / 1000).toFixed(1)}s`
                  : ''
              : browseBusy ?? (fileView ? `${fileView.total} 实体 · ${fileView.kinds.length} 种 · ${fileView.ms}ms` : '选择一个实体文件')}
          </span>
          {mode === 'scan' ? (
            <>
              <label className="hint" title="单区块实体超过该数量时标记为过量占用告警">
                告警阈值{' '}
                <input
                  type="number"
                  className="no-spin mono"
                  style={{ width: 54, padding: '2px 5px' }}
                  min={10}
                  max={5000}
                  value={threshold}
                  disabled={running}
                  onChange={(e) => setThreshold(Math.max(10, Number(e.target.value) || 100))}
                />
              </label>
              <label className="hint" title="只统计 FTB Chunks 标记为常加载（force_loaded）的区块">
                <input
                  type="checkbox"
                  checked={forceOnly}
                  disabled={running}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setForceOnly(next);
                    void startScan({ forceLoadedOnly: next });
                  }}
                />{' '}
                仅常加载
              </label>
              <button className="primary" onClick={() => void startScan()} disabled={running}>
                {running ? '扫描中…' : '重新扫描'}
              </button>
            </>
          ) : null}
          <button className="ghost" onClick={onClose}>
            关闭
          </button>
        </>
      }
    >
      {/* 顶层模式切换：全服扫描总览 / 单文件 entities/ 浏览 */}
      <div className="ed-mode-bar">
        <div className="view-tabs">
          <button className={mode === 'scan' ? 'active' : ''} onClick={() => setMode('scan')}>
            全服扫描总览
          </button>
          <button className={mode === 'browse' ? 'active' : ''} onClick={() => setMode('browse')}>
            按文件浏览 (entities/)
          </button>
        </div>
        {mode === 'scan' ? (
          <select
            value={scanDim}
            disabled={running}
            onChange={(e) => {
              setScanDim(e.target.value);
              void startScan({ dim: e.target.value });
            }}
            style={{ maxWidth: 240 }}
          >
            <option value="__all__">全部维度 ({dims.length})</option>
            {dims.map((d) => (
              <option key={d.id} value={d.id}>
                {d.label !== d.id ? `${d.label} (${d.id})` : d.id}
              </option>
            ))}
          </select>
        ) : (
          <span className="pill">{layoutBadge(browseLayout)}</span>
        )}
      </div>

      {mode === 'scan' ? (
        <div className="dscan">
          {scanError ? <div className="toast error inline">扫描失败：{scanError}</div> : null}

          {running && !result ? (
            <div className="empty-state">
              <b>{progress?.phase === 'listing' ? '正在枚举各维度 entities/ 与 region/…' : '正在解析实体区块…'}</b>
              <div className="hint" style={{ marginTop: 6 }}>
                {progress
                  ? `${progress.dimsDone}/${progress.dimsTotal} 维度 · ${progress.filesDone}/${progress.filesTotal} 文件 · ${progress.entitiesTotal ?? 0} 实体（${progress.stacks} 堆掉落物）`
                  : ''}
              </div>
              <div className="dscan-bar">
                <div
                  className="dscan-bar-fill"
                  style={{
                    width: `${progress && progress.filesTotal > 0 ? Math.round((progress.filesDone / progress.filesTotal) * 100) : 3}%`,
                  }}
                />
              </div>
              {progress?.currentFile ? (
                <div className="hint mono" style={{ marginTop: 6 }}>
                  {progress.currentDim} / {progress.currentFile}
                </div>
              ) : null}
            </div>
          ) : null}

          {result ? (
            <>
              {/* 汇总卡片 */}
              <div className="ed-kpi-grid">
                <div className="ed-kpi">
                  <span className="hint">实体总数</span>
                  <b className="mono">{fmtCount(ent?.total ?? result.summary.stacks)}</b>
                </div>
                <div className="ed-kpi warn">
                  <span className="hint">掉落物 (item)</span>
                  <b className="mono">
                    {fmtCount(result.summary.stacks)} 堆 <small>({fmtCount(result.summary.total)} 个)</small>
                  </b>
                </div>
                <div className="ed-kpi">
                  <span className="hint">生物 (mob)</span>
                  <b className="mono">{fmtCount(ent?.mobs ?? 0)}</b>
                </div>
                <div className="ed-kpi">
                  <span className="hint">投射物 / 其它</span>
                  <b className="mono">{fmtCount(ent?.other ?? 0)}</b>
                </div>
                <div className={`ed-kpi${excessAlertsCount > 0 ? ' bad' : ''}`}>
                  <span className="hint">过量 / 异常告警</span>
                  <b className="mono">
                    {excessAlertsCount} 处
                    {ent?.externalChunks.length ? ` (含 ${ent.externalChunks.length} 个 .mcc)` : ''}
                  </b>
                </div>
              </div>

              {/* 超大外部区块 .mcc 置顶告警 */}
              {ent && ent.externalChunks.length > 0 ? (
                <div className="ed-mcc-box">
                  <div className="ed-mcc-title">
                    检测到 {ent.externalChunks.length} 个超大外部实体区块（.mcc，单区块超过 1MB，通常是实体严重堆积溢出）
                  </div>
                  {ent.externalChunks.map((f) => (
                    <div key={`${f.dim}|${f.name}`} className="ed-mcc-row">
                      <span className="mono">{dimLabel(f.dim)} / {f.name}</span>
                      <span className="mono hint">区块 {f.cx}, {f.cz} · {fmtBytes(f.bytes)}</span>
                      <span className="dscan-actions" style={{ marginLeft: 'auto' }}>
                        <button
                          className="tiny"
                          onClick={() => onJump({ dim: f.dim, x: f.cx * 16 + 8, y: 64, z: f.cz * 16 + 8, mode: 'map', zoom: 4 })}
                        >
                          地图
                        </button>
                        <button
                          className="tiny"
                          onClick={() => onJump({ dim: f.dim, x: f.cx * 16 + 8, y: 64, z: f.cz * 16 + 8, mode: '3d' })}
                        >
                          3D
                        </button>
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}

              {/* 类别筛选 + 子视图切换 */}
              <div className="ed-filter-bar">
                <div className="view-tabs">
                  <button className={catFilter === 'all' ? 'active' : ''} onClick={() => setCatFilter('all')}>
                    全部
                  </button>
                  <button className={catFilter === 'drop' ? 'active' : ''} onClick={() => setCatFilter('drop')}>
                    仅掉落物
                  </button>
                  <button className={catFilter === 'mob' ? 'active' : ''} onClick={() => setCatFilter('mob')}>
                    仅生物
                  </button>
                  <button className={catFilter === 'other' ? 'active' : ''} onClick={() => setCatFilter('other')}>
                    其它实体
                  </button>
                </div>
                <div className="view-tabs">
                  <button className={scanTab === 'hot' ? 'active' : ''} onClick={() => setScanTab('hot')}>
                    过量 / 热点区块 {filteredHotChunks.length}
                  </button>
                  <button className={scanTab === 'regions' ? 'active' : ''} onClick={() => setScanTab('regions')}>
                    按区域文件 {filteredRegions.length}
                  </button>
                  <button className={scanTab === 'kinds' ? 'active' : ''} onClick={() => setScanTab('kinds')}>
                    按类型 {filteredKinds.length}
                  </button>
                  <button className={scanTab === 'dims' ? 'active' : ''} onClick={() => setScanTab('dims')}>
                    按维度 {result.dims.length}
                  </button>
                </div>
                <input
                  className="ed-search"
                  placeholder="筛选实体 / 物品 id / 文件…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>

              {/* 子视图 1：热点 / 过量区块 */}
              {scanTab === 'hot' ? (
                <div className="dscan-table">
                  <div className="dscan-tr dscan-th ed-hot-tr">
                    <span>维度 / 区块</span>
                    <span>总计</span>
                    <span>掉落物</span>
                    <span>生物 / 其它</span>
                    <span>主要实体</span>
                    <span />
                  </div>
                  {filteredHotChunks.map((c) => {
                    const severe = c.total >= (ent?.threshold ?? 100) * 3;
                    const high = c.total >= (ent?.threshold ?? 100);
                    return (
                      <div className="dscan-tr ed-hot-tr" key={`${c.dim}|${c.cx},${c.cz}`}>
                        <span className="dscan-dim" title={`${c.dim} / ${c.region} · 坐标 ${c.pos.join(', ')}`}>
                          {dimLabel(c.dim)} <span className="mono">{c.cx},{c.cz}</span>
                          {c.forceLoaded ? <span className="pill dirty" style={{ marginLeft: 5 }}>常加载</span> : null}
                        </span>
                        <span>
                          <span className={`pill mono ${severe ? 'bad' : high ? 'warn' : ''}`}>
                            {c.total}
                          </span>
                        </span>
                        <span className="mono">
                          {c.drops > 0 ? `${c.drops}堆 (${fmtCount(c.dropItems)})` : '—'}
                          {c.frozen > 0 ? <span className="hint"> · 冻{c.frozen}</span> : null}
                        </span>
                        <span className="mono">
                          {c.mobs} / {c.other}
                        </span>
                        <span className="ed-top-entity mono" title={c.topId}>
                          <ItemIcon id={c.topId} size={16} />
                          <span className="truncate">{c.topId.replace(/^minecraft:/, '')} ×{c.topCount}</span>
                        </span>
                        <span className="dscan-actions">
                          <button
                            className="tiny"
                            onClick={() => onJump({ dim: c.dim, x: c.pos[0], y: c.pos[1], z: c.pos[2], mode: 'map', zoom: 6 })}
                          >
                            地图
                          </button>
                          <button
                            className="tiny"
                            onClick={() => onJump({ dim: c.dim, x: c.pos[0], y: c.pos[1], z: c.pos[2], mode: '3d' })}
                          >
                            3D
                          </button>
                          {c.drops > 0 ? (
                            <button
                              className="tiny danger"
                              disabled={!cid || clearing}
                              onClick={() =>
                                void sendClear(c.dim, { x: c.cx * 16, z: c.cz * 16, dx: 16, dz: 16 }, `${c.dim} 区块 ${c.cx},${c.cz}`)
                              }
                              title="在线清理该区块掉落物（带维度前缀）"
                            >
                              清掉落
                            </button>
                          ) : null}
                        </span>
                      </div>
                    );
                  })}
                  {filteredHotChunks.length === 0 ? <div className="empty-state">没有匹配的实体区块</div> : null}
                </div>
              ) : null}

              {/* 子视图 2：按区域文件（带占用构成条 + 一键进单文件详情） */}
              {scanTab === 'regions' ? (
                <div className="dscan-table">
                  <div className="dscan-tr dscan-th ed-reg-tr">
                    <span>维度 / 文件</span>
                    <span>总实体 (构成)</span>
                    <span>掉落物</span>
                    <span>生物 / 其它</span>
                    <span>最高单区块</span>
                    <span />
                  </div>
                  {filteredRegions.map((r) => {
                    const tot = Math.max(1, r.totalEntities ?? r.stacks);
                    const dropPct = Math.round((r.stacks / tot) * 100);
                    const mobPct = Math.round(((r.mobs ?? 0) / tot) * 100);
                    const otherPct = Math.max(0, 100 - dropPct - mobPct);
                    const m = /^r\.(-?\d+)\.(-?\d+)\.mca$/.exec(r.region);
                    return (
                      <div className="dscan-tr ed-reg-tr" key={`${r.dim}|${r.region}`}>
                        <span className="dscan-dim" title={`${r.dim} / ${r.relPath ?? r.region}`}>
                          {dimLabel(r.dim)}{' '}
                          <button className="link-btn mono" onClick={() => inspectRegionInBrowse(r.dim, r.region)}>
                            {r.region}
                          </button>
                          {r.forceLoaded ? <span className="pill dirty" style={{ marginLeft: 5 }}>常加载</span> : null}
                          {(r.excessChunks ?? 0) > 0 ? (
                            <span className="pill bad" style={{ marginLeft: 5 }}>
                              过量 {r.excessChunks}
                            </span>
                          ) : null}
                        </span>
                        <span className="ed-comp-cell">
                          <span className="mono">{r.totalEntities ?? r.stacks}</span>
                          <span className="ed-ratio-bar" title={`掉落物 ${dropPct}% · 生物 ${mobPct}% · 其它 ${otherPct}%`}>
                            <i style={{ width: `${dropPct}%`, background: 'var(--amber)' }} />
                            <i style={{ width: `${mobPct}%`, background: 'var(--accent)' }} />
                            <i style={{ width: `${otherPct}%`, background: 'var(--green)' }} />
                          </span>
                        </span>
                        <span className="mono">{r.stacks} 堆 ({fmtCount(r.items)})</span>
                        <span className="mono">{r.mobs ?? 0} / {r.other ?? 0}</span>
                        <span className="mono">
                          <span className={(r.maxChunkEntities ?? 0) >= (ent?.threshold ?? 100) ? 'pill warn' : ''}>
                            {r.maxChunkEntities ?? '—'}
                          </span>
                        </span>
                        <span className="dscan-actions">
                          <button className="tiny" onClick={() => inspectRegionInBrowse(r.dim, r.region)}>
                            详情
                          </button>
                          {m ? (
                            <button
                              className="tiny"
                              onClick={() =>
                                onJump({
                                  dim: r.dim,
                                  x: (Number(m[1]) * 32 + 16) * 16 + 8,
                                  y: 64,
                                  z: (Number(m[2]) * 32 + 16) * 16 + 8,
                                  mode: 'map',
                                  zoom: 2,
                                })
                              }
                            >
                              地图
                            </button>
                          ) : null}
                          {m && r.stacks > 0 ? (
                            <button
                              className="tiny danger"
                              disabled={!cid || clearing}
                              onClick={() =>
                                void sendClear(
                                  r.dim,
                                  { x: Number(m[1]) * 512, z: Number(m[2]) * 512, dx: 512, dz: 512 },
                                  `${r.dim} ${r.region}`,
                                )
                              }
                            >
                              清掉落
                            </button>
                          ) : null}
                        </span>
                      </div>
                    );
                  })}
                  {filteredRegions.length === 0 ? <div className="empty-state">没有匹配的区域文件</div> : null}
                </div>
              ) : null}

              {/* 子视图 3：按类型（掉落物 + 生物 + 其它统一展示） */}
              {scanTab === 'kinds' ? (
                <div className="dscan-kinds">
                  {filteredKinds.slice(0, 300).map((k) => (
                    <div
                      className="dscan-kind"
                      key={`${k.category}|${k.id}`}
                      title={`${k.id}\n类别：${catLabel(k.category)}\n数量：${k.count}${k.category === 'drop' ? ` 堆 / ${k.items} 个` : ''}`}
                    >
                      <ItemIcon id={k.id} size={28} />
                      <div className="dscan-kind-text">
                        <div className="dscan-kind-id mono">{k.id}</div>
                        <div className="hint">
                          <span className={`ed-cat-tag cat-${k.category}`}>{catLabel(k.category)}</span>{' '}
                          {k.category === 'drop' ? `${k.count} 堆 · ${fmtCount(k.items)} 个` : `${fmtCount(k.count)} 个`}
                        </div>
                      </div>
                    </div>
                  ))}
                  {filteredKinds.length === 0 ? <div className="empty-state">没有匹配的实体类型</div> : null}
                </div>
              ) : null}

              {/* 子视图 4：按维度 */}
              {scanTab === 'dims' ? (
                <div className="dscan-table">
                  <div className="dscan-tr dscan-th ed-dim-tr">
                    <span>维度</span>
                    <span>存储结构</span>
                    <span>总实体</span>
                    <span>掉落物</span>
                    <span>生物 / 其它</span>
                    <span>文件 / 大小</span>
                  </div>
                  {result.dims.map((d) => (
                    <div className="dscan-tr ed-dim-tr" key={d.dim}>
                      <span className="dscan-dim" title={d.dim}>
                        {dimLabel(d.dim)}
                      </span>
                      <span className="hint">{layoutBadge(d.storageLayout)}</span>
                      <span className="mono">{fmtCount(d.totalEntities ?? d.stacks)}</span>
                      <span className="mono">{d.stacks} 堆 ({fmtCount(d.items)})</span>
                      <span className="mono">{d.mobs ?? 0} / {d.other ?? 0}</span>
                      <span className="mono hint">
                        {d.files} · {fmtBytes(d.bytes)}
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}

              {result.errors.length > 0 ? (
                <details className="dscan-errors">
                  <summary>{result.errors.length} 个文件读取提示/错误</summary>
                  <ul>
                    {result.errors.slice(0, 20).map((e) => (
                      <li key={e}>{e}</li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </>
          ) : null}
        </div>
      ) : (
        /* ---------- 按文件浏览 (entities/) ---------- */
        <div className="entity-browser">
          <div className="entity-side">
            <select value={browseDim} onChange={(e) => setBrowseDim(e.target.value)} style={{ width: '100%', marginBottom: 6 }}>
              {dims.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label !== d.id ? d.label : d.id.split(':')[1] ?? d.id}
                </option>
              ))}
            </select>
            <input
              type="text"
              placeholder="筛选 r.X.Z.mca…"
              value={fileFilter}
              onChange={(e) => setFileFilter(e.target.value)}
              style={{ width: '100%', marginBottom: 6 }}
            />
            <div className="entity-file-list">
              {extFiles.map((f) => (
                <div
                  key={f.name}
                  className="entity-file mcc-alert"
                  title={`超大外部区块 ${f.name} (${fmtBytes(f.bytes)})，点击跳转到地图`}
                  onClick={() => onJump({ dim: browseDim, x: f.cx * 16 + 8, y: 64, z: f.cz * 16 + 8, mode: 'map', zoom: 4 })}
                >
                  <span className="mono">{f.name}</span>
                  <span className="mono">{fmtBytes(f.bytes)}</span>
                </div>
              ))}
              {sortedBrowseFiles.map((f) => (
                <button
                  key={f.name}
                  className={`entity-file${selectedFile === f.name ? ' active' : ''}${f.bytes > 8192 ? '' : ' empty'}`}
                  onClick={() => void pickFile(browseDim, f.name)}
                  title={`${f.name} · ${fmtBytes(f.bytes)}${f.bytes > 8192 ? '' : '（空文件）'}`}
                >
                  <span className="mono">{f.name}</span>
                  <span className="mono hint">{fmtBytes(f.bytes)}</span>
                </button>
              ))}
              {sortedBrowseFiles.length === 0 && extFiles.length === 0 && !browseBusy ? (
                <div className="empty-state">该维度没有实体文件</div>
              ) : null}
            </div>
          </div>

          <div className="entity-main">
            {browseError ? <div className="toast error inline">{browseError}</div> : null}
            {!fileView ? (
              <div className="empty-state">{browseBusy ?? '选一个实体文件'}</div>
            ) : (
              <>
                <div className="entity-head">
                  <span className="mono">{fileView.relPath ?? fileView.region}</span>
                  <span className="pill">{layoutBadge(fileView.storageLayout)}</span>
                  <span className="hint">
                    {fileView.chunks} 区块 · {fileView.total} 实体（掉落 {fileView.drops ?? 0} · 生物 {fileView.mobs ?? 0} · 其它 {fileView.other ?? 0}）
                  </span>
                </div>

                <div className="view-tabs" style={{ marginBottom: 6 }}>
                  <button className={browseCat === 'all' ? 'active' : ''} onClick={() => setBrowseCat('all')}>
                    全部 ({fileView.total})
                  </button>
                  <button className={browseCat === 'drop' ? 'active' : ''} onClick={() => setBrowseCat('drop')}>
                    掉落物 ({fileView.drops ?? 0})
                  </button>
                  <button className={browseCat === 'mob' ? 'active' : ''} onClick={() => setBrowseCat('mob')}>
                    生物 ({fileView.mobs ?? 0})
                  </button>
                  <button className={browseCat === 'other' ? 'active' : ''} onClick={() => setBrowseCat('other')}>
                    其它 ({fileView.other ?? 0})
                  </button>
                </div>

                {/* 本文件热点区块 Top 5 */}
                {fileView.hotChunks && fileView.hotChunks.length > 0 ? (
                  <div className="ed-inline-hot">
                    <span className="hint">高密度区块：</span>
                    {fileView.hotChunks.slice(0, 6).map((c) => (
                      <button
                        key={`${c.cx},${c.cz}`}
                        className={`tiny ${c.total >= threshold ? 'danger' : ''}`}
                        onClick={() => onJump({ dim: browseDim, x: c.cx * 16 + 8, y: 64, z: c.cz * 16 + 8, mode: '3d' })}
                        title={`区块 ${c.cx},${c.cz}：总计 ${c.total}（掉落 ${c.drops} / 生物 ${c.mobs} / 其它 ${c.other}），最多 ${c.topId}×${c.topCount}`}
                      >
                        {c.cx},{c.cz} ({c.total})
                      </button>
                    ))}
                  </div>
                ) : null}

                <div className="entity-kinds">
                  {fileView.kinds
                    .filter((k) => browseCat === 'all' || k.category === browseCat)
                    .slice(0, 48)
                    .map((k) => (
                      <span key={`${k.category ?? ''}|${k.id}`} className="entity-kind" title={`${k.id} (${catLabel(k.category)})`}>
                        <ItemIcon id={k.id} size={16} />
                        <span className="mono">{k.id.split(':')[1] ?? k.id}</span>
                        <b>{k.count}</b>
                      </span>
                    ))}
                </div>

                <div className="entity-rows">
                  {fileView.sample
                    .filter((e) => browseCat === 'all' || e.category === browseCat)
                    .map((e, i) => (
                      <div
                        key={`${e.uuid || i}`}
                        className="entity-row"
                        onClick={() => onJump({ dim: browseDim, x: e.pos[0], y: e.pos[1], z: e.pos[2], mode: '3d' })}
                        title="点击在 3D 里定位这个实体"
                      >
                        <ItemIcon id={e.itemId ?? e.id} size={18} />
                        <span className={`ed-cat-tag cat-${e.category ?? 'other'}`}>{catLabel(e.category)}</span>
                        <span className="entity-id mono">
                          {e.itemId ? `${e.itemId} ×${e.itemCount ?? 1}` : e.id}
                        </span>
                        {e.name ? <span className="hint">{e.name}</span> : null}
                        {e.passengers ? <span className="badge">骑乘 {e.passengers}</span> : null}
                        <span className="mono hint" style={{ marginLeft: 'auto' }}>
                          {e.pos.join(',')}
                        </span>
                      </div>
                    ))}
                  {fileView.truncated ? (
                    <div className="hint" style={{ padding: '4px 8px' }}>
                      只显示前 {fileView.sample.length} 个样本（共 {fileView.total} 个实体）
                    </div>
                  ) : null}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}
