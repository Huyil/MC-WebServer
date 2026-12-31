/**
 * 全服掉落物统计：把所有维度 `entities/*.mca` 里的 minecraft:item 汇总成一张表。
 *
 * - 后台任务：先列文件（空 region 只有 8KB 头，直接跳过），再并发解析；
 * - 可选「只看常加载区块」：用 FTB Chunks 的 force_loaded 标记过滤，
 *   这些区块一直在跑，掉落物不会冻结，是真正会堆积卡服的那批；
 * - 点任意一行跳到该区块（地图 / 3D），和右栏「掉落物」面板同一套跳转。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { Modal } from './Modal';
import { ItemIcon } from './ItemIcon';
import type { DimensionInfo, DropScanJob, DropScanResult, DropSummary } from '../types';

function fmtBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${n} B`;
}

function fmtCount(n: number): string {
  return n >= 10000 ? `${(n / 1000).toFixed(1)}k` : n.toLocaleString();
}

type Tab = 'kinds' | 'dims' | 'regions';

export function DropScanDialog({
  worldId,
  dims,
  cid,
  onClose,
  onJump,
  onToast,
}: {
  worldId: string;
  dims: DimensionInfo[];
  cid: string | null;
  onClose: () => void;
  onJump: (t: { dim: string; cx: number; cz: number; mode: 'map' | '3d' }) => void;
  onToast: (msg: string, kind?: 'info' | 'error' | 'success') => void;
}) {
  const [job, setJob] = useState<DropScanJob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [forceOnly, setForceOnly] = useState(false);
  const [tab, setTab] = useState<Tab>('kinds');
  const [query, setQuery] = useState('');
  const [clearing, setClearing] = useState(false);
  const timerRef = useRef<number | null>(null);
  const jobIdRef = useRef<string | null>(null);

  const stopPolling = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const start = useCallback(
    async (opts: { forceLoadedOnly: boolean }) => {
      stopPolling();
      // 换过滤条件时把上一次的任务停掉，别让它在后台继续读盘
      const previous = jobIdRef.current;
      if (previous) void api.cancelDropsJob(previous).catch(() => undefined);
      jobIdRef.current = null;
      setError(null);
      setJob(null);
      try {
        const started = await api.dropsScan(worldId, { forceLoadedOnly: opts.forceLoadedOnly });
        jobIdRef.current = started.jobId;
        timerRef.current = window.setInterval(async () => {
          try {
            const next = await api.dropsJob(started.jobId);
            setJob(next);
            if (next.state !== 'running') stopPolling();
          } catch (err) {
            stopPolling();
            setError((err as Error).message);
          }
        }, 400);
      } catch (err) {
        setError((err as Error).message);
      }
    },
    [worldId, stopPolling],
  );

  useEffect(() => {
    void start({ forceLoadedOnly: false });
    return () => {
      stopPolling();
      // 关掉对话框就取消后台任务，别让它在后台继续读盘
      const id = jobIdRef.current;
      if (id) void api.cancelDropsJob(id).catch(() => undefined);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const result: DropScanResult | null = job?.result ?? null;
  const progress = job?.progress ?? null;
  const running = job?.state === 'running';

  const dimLabel = useCallback(
    (id: string) => dims.find((d) => d.id === id)?.label || id,
    [dims],
  );

  const kinds = useMemo(() => {
    if (!result) return [];
    const q = query.trim().toLowerCase();
    if (!q) return result.summary.kinds;
    return result.summary.kinds.filter((k) => k.itemId.toLowerCase().includes(q));
  }, [result, query]);

  const clearRegion = async (dim: string, region: string, itemId?: string) => {
    if (!cid) {
      onToast('需要先连接 MCSM 才能在线清理', 'error');
      return;
    }
    const m = /^r\.(-?\d+)\.(-?\d+)\.mca$/.exec(region);
    if (!m) return;
    const who = itemId ? itemId.replace(/^minecraft:/, '') : '全部掉落物';
    if (!window.confirm(`清理 ${dim} ${region} 范围内的${who}？\n\n（kill @e[type=item] 只删掉落物，不动方块）`)) return;
    const sel = [
      'type=item',
      itemId ? `nbt={Item:{id:"${itemId}"}}` : '',
      `x=${Number(m[1]) * 512}`,
      'y=-64',
      `z=${Number(m[2]) * 512}`,
      'dx=512',
      'dy=384',
      'dz=512',
    ]
      .filter(Boolean)
      .join(',');
    setClearing(true);
    try {
      await api.mcsmCommand(cid, `kill @e[${sel}]`);
      onToast(`已发送清理命令：${dim} ${region}`, 'success');
    } catch (err) {
      onToast(`清理失败：${(err as Error).message}`, 'error');
    } finally {
      setClearing(false);
    }
  };

  const summary: DropSummary | null = result?.summary ?? null;

  return (
    <Modal
      title="全服掉落物"
      subtitle="扫所有维度的 entities/*.mca，统计 minecraft:item；只读，不会改存档"
      onClose={onClose}
      width={980}
      footer={
        <>
          <span className="hint" style={{ marginRight: 'auto' }}>
            {running && progress
              ? `${progress.phase === 'listing' ? '列文件' : '解析'} ${progress.filesDone}/${progress.filesTotal} · ${progress.stacks} 堆 · ${(progress.elapsedMs / 1000).toFixed(1)}s`
              : result
                ? `${result.files} 个文件（跳过 ${result.skippedFiles} 个空文件）· ${result.chunks} 区块 · ${fmtBytes(result.bytes)} · ${(result.elapsedMs / 1000).toFixed(1)}s`
                : ''}
          </span>
          <label className="hint" title="只统计 FTB Chunks 标记为常加载（force_loaded）的区块：这些区块一直在跑，掉落物不会冻结">
            <input
              type="checkbox"
              checked={forceOnly}
              disabled={running}
              onChange={(e) => {
                setForceOnly(e.target.checked);
                void start({ forceLoadedOnly: e.target.checked });
              }}
            />{' '}
            只看常加载区块
          </label>
          <button className="ghost" onClick={() => void start({ forceLoadedOnly: forceOnly })} disabled={running}>
            重新扫描
          </button>
          <button className="ghost" onClick={onClose}>
            关闭
          </button>
        </>
      }
    >
      {error ? <div className="empty-state">扫描失败：{error}</div> : null}

      {running && !result ? (
        <div className="empty-state">
          <b>{progress?.phase === 'listing' ? '正在列 entities/ 目录…' : '正在解析区块…'}</b>
          <div className="hint" style={{ marginTop: 6 }}>
            {progress
              ? `${progress.dimsDone}/${progress.dimsTotal} 维度 · ${progress.filesDone}/${progress.filesTotal} 文件 · ${progress.stacks} 堆`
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

      {result && summary ? (
        <div className="dscan">
          <div className="dscan-summary">
            <span className="pill good">{fmtCount(summary.total)} 个掉落物</span>
            <span className="pill">{summary.stacks} 堆</span>
            <span className="pill">{summary.kinds.length} 种</span>
            {summary.frozen > 0 ? (
              <span className="pill warn" title="Age ≥ 5900 且还活着：区块卸载导致的冻结掉落物">
                冻结 {summary.frozen}
              </span>
            ) : null}
            {result.forceLoadedOnly ? <span className="pill dirty">仅常加载区块</span> : null}
            {result.errors.length > 0 ? (
              <span className="pill bad" title={result.errors.slice(0, 5).join('\n')}>
                {result.errors.length} 个文件失败
              </span>
            ) : null}
            <span className="hint" style={{ marginLeft: 'auto' }}>
              {result.dims.length} 个维度有掉落物
            </span>
          </div>

          <div className="dscan-tabs view-tabs">
            <button className={tab === 'kinds' ? 'active' : ''} onClick={() => setTab('kinds')}>
              按物品 {summary.kinds.length}
            </button>
            <button className={tab === 'dims' ? 'active' : ''} onClick={() => setTab('dims')}>
              按维度 {result.dims.length}
            </button>
            <button className={tab === 'regions' ? 'active' : ''} onClick={() => setTab('regions')}>
              按区块文件 {result.regions.length}
            </button>
          </div>

          {tab === 'kinds' ? (
            <>
              <input
                className="dscan-filter"
                placeholder="筛选物品 id…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <div className="dscan-kinds">
                {kinds.map((k) => (
                  <div className="dscan-kind" key={k.itemId} title={`${k.itemId}\n${k.stacks} 堆 / ${k.count} 个`}>
                    <ItemIcon id={k.itemId} size={30} />
                    <div className="dscan-kind-text">
                      <div className="dscan-kind-id mono">{k.itemId}</div>
                      <div className="hint">
                        {k.stacks} 堆 · {fmtCount(k.count)} 个
                      </div>
                    </div>
                  </div>
                ))}
                {kinds.length === 0 ? <div className="empty-state">没有匹配的物品</div> : null}
              </div>
            </>
          ) : null}

          {tab === 'dims' ? (
            <div className="dscan-table">
              <div className="dscan-tr dscan-th">
                <span>维度</span>
                <span>堆</span>
                <span>个数</span>
                <span>区块</span>
                <span>文件</span>
                <span>大小</span>
              </div>
              {result.dims.map((d) => (
                <div className="dscan-tr" key={d.dim}>
                  <span className="dscan-dim" title={d.dim}>
                    {dimLabel(d.dim)}
                  </span>
                  <span className="mono">{d.stacks}</span>
                  <span className="mono">{fmtCount(d.items)}</span>
                  <span className="mono">{d.chunks}</span>
                  <span className="mono">{d.files}</span>
                  <span className="mono hint">{fmtBytes(d.bytes)}</span>
                </div>
              ))}
            </div>
          ) : null}

          {tab === 'regions' ? (
            <div className="dscan-table">
              <div className="dscan-tr dscan-th dscan-region-tr">
                <span>维度 / 文件</span>
                <span>堆</span>
                <span>个数</span>
                <span>种类</span>
                <span />
              </div>
              {result.regions.map((r) => (
                <div className="dscan-tr dscan-region-tr" key={`${r.dim}|${r.region}`}>
                  <span className="dscan-dim" title={`${r.dim} / ${r.region}`}>
                    {dimLabel(r.dim)} <span className="mono hint">{r.region}</span>
                    {r.forceLoaded ? <span className="pill dirty" style={{ marginLeft: 6 }}>常加载</span> : null}
                  </span>
                  <span className="mono">{r.stacks}</span>
                  <span className="mono">{fmtCount(r.items)}</span>
                  <span className="mono">{r.kinds}</span>
                  <span className="dscan-actions">
                    <button
                      className="tiny"
                      onClick={() => {
                        // r.X.Z.mca → 该 region 中心区块（X*32+16, Z*32+16）
                        const m = /^r\.(-?\d+)\.(-?\d+)\.mca$/.exec(r.region);
                        if (!m) return;
                        onJump({ dim: r.dim, cx: Number(m[1]) * 32 + 16, cz: Number(m[2]) * 32 + 16, mode: 'map' });
                      }}
                      title="跳到这个 region 的地图"
                    >
                      地图
                    </button>
                    <button
                      className="tiny"
                      disabled={!cid || clearing}
                      onClick={() => void clearRegion(r.dim, r.region)}
                      title="kill @e[type=item] 限定在这个 .mca 的 512×384×512 范围"
                    >
                      清理
                    </button>
                  </span>
                </div>
              ))}
            </div>
          ) : null}

          {result.errors.length > 0 ? (
            <details className="dscan-errors">
              <summary>{result.errors.length} 个文件读取失败</summary>
              <ul>
                {result.errors.slice(0, 20).map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      ) : null}
    </Modal>
  );
}
