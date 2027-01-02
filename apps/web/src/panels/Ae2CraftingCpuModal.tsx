import { useEffect, useMemo, useState } from 'react';
import type { AeCpuJobEntry, AeCpuStatus, AeCpuTaskNode } from '@wmp/protocol';
import { useGameStore } from '../store/gameStore';
import { gatewayClient } from '../lib/ws-client';
import { getLocalizedNameFromMap } from '../lib/i18n';
import { FloatingWindow } from '../components/FloatingWindow';
import { ItemBadge, formatCount } from '../components/ItemBadge';

interface TreeRenderNode {
  id: string;
  labelId: string;
  amount: number;
  remaining?: number;
  children: TreeRenderNode[];
}

type StatusFilter = 'all' | 'active' | 'pending' | 'stored';

function formatElapsed(ms: number | undefined): string {
  if (!ms || !Number.isFinite(ms) || ms <= 0) return '00:00:00';
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatStorageBytes(bytes: number): string {
  const kb = Math.round(bytes / 1024);
  if (kb >= 1_000_000) return `${(kb / 1_000_000).toFixed(2)}G`;
  if (kb >= 10_000) return `${Math.round(kb / 1024)}M`;
  return `${kb}k`;
}

function sortEntries(entries: AeCpuJobEntry[]): AeCpuJobEntry[] {
  return [...entries].sort((a, b) => {
    const pa = a.active > 0 ? 0 : a.pending > 0 ? 1 : 2;
    const pb = b.active > 0 ? 0 : b.pending > 0 ? 1 : 2;
    if (pa !== pb) return pa - pb;
    if (b.active !== a.active) return b.active - a.active;
    if (b.pending !== a.pending) return b.pending - a.pending;
    if (b.stored !== a.stored) return b.stored - a.stored;
    return a.itemId.localeCompare(b.itemId);
  });
}

function buildTaskTree(cpu: AeCpuStatus): TreeRenderNode | null {
  const job = cpu.job;
  if (!job) return null;
  const tasks = job.tasks ?? [];
  if (tasks.length === 0) return null;

  const byOutput = new Map<string, AeCpuTaskNode>();
  for (const t of tasks) byOutput.set(t.outputId, t);

  const buildNode = (itemId: string, amount: number, visited: Set<string>, depth: number): TreeRenderNode => {
    const task = byOutput.get(itemId);
    const nodeKey = `${itemId}:${depth}`;
    if (!task || depth >= 5 || visited.has(itemId)) {
      return { id: nodeKey, labelId: itemId, amount, children: [] };
    }
    const nextVisited = new Set(visited);
    nextVisited.add(itemId);
    return {
      id: nodeKey,
      labelId: itemId,
      amount,
      remaining: task.remaining,
      children: (task.inputs ?? []).slice(0, 8).map((inp) => buildNode(inp.id, inp.amount, nextVisited, depth + 1)),
    };
  };

  return buildNode(job.targetItem, job.targetAmount, new Set(), 0);
}

export function Ae2CraftingCpuModal() {
  const win = useGameStore((s) => s.ae2CpuWindow);
  const ae2 = useGameStore((s) => s.ae2);
  const itemMap = useGameStore((s) => s.itemMap);
  const aeCraftCancel = useGameStore((s) => s.aeCraftCancel);
  const toggleAe2CpuWindow = useGameStore((s) => s.toggleAe2CpuWindow);

  const [viewMode, setViewMode] = useState<'status' | 'tree' | 'cards'>('status');
  const [selectedCpuId, setSelectedCpuId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Auto-poll live AE2 status every 1.5s while the CPU monitor window is open
  useEffect(() => {
    if (!win.open) return;
    const poll = () => {
      void gatewayClient
        .call<typeof ae2>('ae2.status')
        .then((next) => {
          if (next) useGameStore.setState({ ae2: next });
        })
        .catch(() => {});
    };
    poll();
    const timer = window.setInterval(poll, 1500);
    return () => window.clearInterval(timer);
  }, [win.open]);

  const cpus = ae2?.cpus ?? [];
  const activeCpu = useMemo(() => {
    if (selectedCpuId) {
      const hit = cpus.find((c) => c.id === selectedCpuId);
      if (hit) return hit;
    }
    return cpus.find((c) => c.busy) ?? cpus[0] ?? null;
  }, [cpus, selectedCpuId]);

  const sortedEntries = useMemo(() => {
    const raw = activeCpu?.job?.entries ?? [];
    return sortEntries(raw);
  }, [activeCpu?.job?.entries]);

  const entryCounts = useMemo(() => {
    let active = 0;
    let pending = 0;
    let stored = 0;
    for (const en of sortedEntries) {
      if (en.active > 0) active++;
      else if (en.pending > 0) pending++;
      else if (en.stored > 0) stored++;
    }
    return { total: sortedEntries.length, active, pending, stored };
  }, [sortedEntries]);

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return sortedEntries.filter((en) => {
      if (statusFilter === 'active' && en.active <= 0) return false;
      if (statusFilter === 'pending' && !(en.pending > 0 && en.active <= 0)) return false;
      if (statusFilter === 'stored' && !(en.stored > 0 && en.active <= 0 && en.pending <= 0)) return false;
      if (!q) return true;
      const zh = getLocalizedNameFromMap(en.itemId, itemMap).toLowerCase();
      return zh.includes(q) || en.itemId.toLowerCase().includes(q);
    });
  }, [sortedEntries, statusFilter, searchQuery, itemMap]);

  const treeRoot = useMemo(() => (activeCpu ? buildTaskTree(activeCpu) : null), [activeCpu]);

  if (!win.open) return null;

  const busyCount = cpus.filter((c) => c.busy).length;

  const renderTree = (node: TreeRenderNode, depth = 0) => (
    <div
      key={node.id}
      style={{
        paddingLeft: depth > 0 ? 16 : 0,
        borderLeft: depth > 0 ? '1px dashed rgba(148,163,184,0.3)' : 'none',
        marginLeft: depth > 0 ? 6 : 0,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: '3px 6px',
          borderRadius: 5,
          background: depth === 0 ? 'rgba(56,189,248,0.12)' : 'rgba(15,23,42,0.45)',
          marginBottom: 3,
          fontSize: 11.5,
        }}
      >
        <ItemBadge id={node.labelId} size={18} disableTooltip />
        <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {getLocalizedNameFromMap(node.labelId, itemMap)}
        </span>
        <span className="panel-sub">×{formatCount(node.amount)}</span>
        {node.remaining !== undefined && node.remaining > 0 && (
          <span
            className="tag-chip"
            style={{ fontSize: 9.5, padding: '0 5px', background: 'rgba(250,204,21,0.18)', color: '#fde047' }}
          >
            余 {formatCount(node.remaining)}
          </span>
        )}
      </div>
      {node.children.map((ch) => renderTree(ch, depth + 1))}
    </div>
  );

  const renderCpuSidebar = () => (
    <div className="ae2-cpu-sidebar">
      <div className="ae2-cpu-sidebar-title">合成 CPU ({cpus.length})</div>
      <div className="ae2-cpu-sidebar-list">
        {cpus.map((cpu) => {
          const isSelected = activeCpu?.id === cpu.id;
          return (
            <button
              key={cpu.id}
              type="button"
              className={`ae2-cpu-list-item ${isSelected ? 'selected' : ''} ${cpu.busy ? 'busy' : ''}`}
              onClick={() => setSelectedCpuId(cpu.id)}
            >
              <div className="ae2-cpu-list-head">
                <span className="ae2-cpu-list-name" title={cpu.name}>
                  {cpu.name}
                </span>
                <span className={`ae2-cpu-dot ${cpu.job?.suspended ? 'paused' : cpu.busy ? 'busy' : 'idle'}`} />
              </div>
              {cpu.job ? (
                <div className="ae2-cpu-list-job">
                  <ItemBadge id={cpu.job.targetItem} size={22} disableTooltip />
                  <div className="ae2-cpu-list-job-meta">
                    <div className="ae2-cpu-list-job-target">
                      {getLocalizedNameFromMap(cpu.job.targetItem, itemMap)}
                    </div>
                    <div className="panel-sub" style={{ fontSize: 10 }}>
                      {formatCount(cpu.job.remainingAmount || cpu.job.targetAmount)} · {cpu.job.percent}%
                    </div>
                  </div>
                </div>
              ) : (
                <div className="panel-sub" style={{ fontSize: 10 }}>
                  {formatStorageBytes(cpu.storageBytes)} · {cpu.coProcessors}并行 · 空闲
                </div>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );

  const renderStatusGridPane = () => {
    if (!activeCpu) {
      return <div className="empty-hint" style={{ padding: 28 }}>请选择左侧合成 CPU</div>;
    }
    const job = activeCpu.job;
    return (
      <div className="ae2-cpu-main">
        <div className="ae2-cpu-main-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
            {job ? <ItemBadge id={job.targetItem} size={26} /> : null}
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontWeight: 700, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {job ? getLocalizedNameFromMap(job.targetItem, itemMap) : activeCpu.name}
                </span>
                {job && (
                  <span className="ae2-cpu-elapsed">
                    合成状态 - {formatElapsed(job.elapsedMs)}
                  </span>
                )}
              </div>
              <div className="panel-sub" style={{ fontSize: 11 }}>
                {activeCpu.name} · {formatStorageBytes(activeCpu.storageBytes)} 存储 · {activeCpu.coProcessors} 并行
                {job ? ` · ${formatCount(job.craftedAmount)} / ${formatCount(job.targetAmount)} (${job.percent}%)` : ' · 空闲'}
              </div>
            </div>
          </div>
          {job && (
            <span className={`pill ${job.suspended ? 'warn' : 'accent'}`}>
              {job.suspended ? '已暂停' : '合成中'}
            </span>
          )}
        </div>

        {job ? (
          <>
            <div className="progress-track" style={{ marginTop: 0 }}>
              <div className="progress-fill" style={{ width: `${job.percent}%` }} />
            </div>

            <div className="ae2-cpu-filter-bar">
              <div className="ae2-cpu-filter-pills">
                <button
                  type="button"
                  className={`mini-btn ${statusFilter === 'all' ? 'active' : ''}`}
                  onClick={() => setStatusFilter('all')}
                >
                  全部 {entryCounts.total}
                </button>
                <button
                  type="button"
                  className={`mini-btn ${statusFilter === 'active' ? 'active' : ''}`}
                  onClick={() => setStatusFilter('active')}
                >
                  正在合成 {entryCounts.active}
                </button>
                <button
                  type="button"
                  className={`mini-btn ${statusFilter === 'pending' ? 'active' : ''}`}
                  onClick={() => setStatusFilter('pending')}
                >
                  计划合成 {entryCounts.pending}
                </button>
                <button
                  type="button"
                  className={`mini-btn ${statusFilter === 'stored' ? 'active' : ''}`}
                  onClick={() => setStatusFilter('stored')}
                >
                  可用 {entryCounts.stored}
                </button>
              </div>
              <input
                type="text"
                className="text-input sm"
                placeholder="筛选物品…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                style={{ width: 130, flexShrink: 0 }}
              />
            </div>

            <div className="ae2-cpu-status-scroll">
              {filteredEntries.length > 0 ? (
                <div className="ae2-cpu-status-grid">
                  {filteredEntries.map((en) => {
                    const cls =
                      en.active > 0 ? 'is-active' : en.pending > 0 ? 'is-pending' : 'is-stored';
                    const zhName = getLocalizedNameFromMap(en.itemId, itemMap);
                    const lines: string[] = [zhName, en.itemId];
                    if (en.stored > 0) lines.push(`可用数量: ${en.stored.toLocaleString()}`);
                    if (en.active > 0) lines.push(`正在合成: ${en.active.toLocaleString()}`);
                    if (en.pending > 0) lines.push(`计划合成: ${en.pending.toLocaleString()}`);
                    const tooltipText = lines.join('\n');
                    return (
                      <div key={`${en.kind ?? 'item'}:${en.itemId}`} className={`ae2-cpu-entry-cell ${cls}`} title={tooltipText}>
                        <div className="ae2-cpu-entry-lines">
                          {en.stored > 0 && (
                            <div className="ae2-cpu-line stored">可用数量: {formatCount(en.stored)}</div>
                          )}
                          {(en.active > 0 || en.pending > 0) && (
                            <div className={`ae2-cpu-line ${en.active > 0 ? 'active' : 'muted'}`}>
                              正在合成: {formatCount(en.active)}
                            </div>
                          )}
                          {en.pending > 0 && (
                            <div className="ae2-cpu-line pending">计划合成: {formatCount(en.pending)}</div>
                          )}
                        </div>
                        <div className="ae2-cpu-entry-icon">
                          <ItemBadge id={en.itemId} size={30} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : sortedEntries.length === 0 ? (
                <div className="empty-hint" style={{ padding: 24, lineHeight: 1.7 }}>
                  当前合成任务尚未返回物料明细列表。
                  <br />
                  <span style={{ fontSize: 11, color: '#94a3b8' }}>
                    若目标为附属 Mod 合成处理器（如量子计算机），请确认服务端已更新至最新 MC-WebBridge JAR。
                  </span>
                </div>
              ) : (
                <div className="empty-hint" style={{ padding: 24 }}>没有符合当前筛选条件的物品</div>
              )}
            </div>

            <div className="ae2-cpu-footer">
              <div className="panel-sub" style={{ fontSize: 11 }}>
                正在合成 <b style={{ color: '#7dd3fc' }}>{entryCounts.active}</b> · 计划合成{' '}
                <b style={{ color: '#fde047' }}>{entryCounts.pending}</b> · 可用{' '}
                <b>{entryCounts.stored}</b>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="mini-btn"
                  onClick={() => void aeCraftCancel(activeCpu.id, true)}
                  title="暂停或恢复该合成任务 (Suspend)"
                >
                  {job.suspended ? '恢复 (Resume)' : '暂停 (Suspend)'}
                </button>
                <button
                  type="button"
                  className="mini-btn danger"
                  onClick={() => void aeCraftCancel(activeCpu.id, false)}
                >
                  取消
                </button>
              </div>
            </div>
          </>
        ) : (
          <div className="empty-hint" style={{ padding: 48 }}>
            该合成处理器当前空闲，等待合成指令
          </div>
        )}
      </div>
    );
  };

  return (
    <FloatingWindow
      windowId="ae2-cpu"
      x={win.x}
      y={win.y}
      zIndex={win.zIndex}
      width={760}
      className="ae2-cpu-win"
      onClose={() => toggleAe2CpuWindow(false)}
      title={
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <span>⚙ 合成存储器监控 (CPU)</span>
          <span className={`pill ${busyCount > 0 ? 'accent' : 'muted'}`}>
            {busyCount} / {cpus.length} 忙碌
          </span>
        </span>
      }
      subtitle="每 1.5s 自动刷新 · 支持 AE2 合成状态列表 / 树状依赖图 / 卡片总览"
    >
      <div style={{ display: 'flex', gap: 6, marginBottom: 10, alignItems: 'center' }}>
        <div className="tab-row compact" style={{ flexShrink: 0 }}>
          <button
            className={`tab-btn ${viewMode === 'status' ? 'active' : ''}`}
            style={{ whiteSpace: 'nowrap' }}
            onClick={() => setViewMode('status')}
          >
            合成状态列表
          </button>
          <button
            className={`tab-btn ${viewMode === 'tree' ? 'active' : ''}`}
            style={{ whiteSpace: 'nowrap' }}
            onClick={() => setViewMode('tree')}
          >
            树状依赖图
          </button>
          <button
            className={`tab-btn ${viewMode === 'cards' ? 'active' : ''}`}
            style={{ whiteSpace: 'nowrap' }}
            onClick={() => setViewMode('cards')}
          >
            全部 CPU 总览
          </button>
        </div>
        <div style={{ flex: 1 }} />
      </div>

      {cpus.length === 0 ? (
        <div className="empty-hint" style={{ padding: 24 }}>网络中暂无合成 CPU</div>
      ) : viewMode === 'status' ? (
        <div className="ae2-cpu-split">
          {renderCpuSidebar()}
          {renderStatusGridPane()}
        </div>
      ) : viewMode === 'tree' ? (
        <div className="ae2-cpu-split">
          {renderCpuSidebar()}
          <div className="ae2-cpu-main" style={{ maxHeight: 420, overflowY: 'auto' }}>
            {!activeCpu?.job ? (
              <div className="empty-hint" style={{ padding: 24 }}>所选 CPU 当前空闲，无任务树可展示</div>
            ) : treeRoot ? (
              renderTree(treeRoot)
            ) : (
              <div className="empty-hint" style={{ padding: 18 }}>
                当前任务未返回底层步骤树（可在「合成状态列表」查看实时物料进度）
              </div>
            )}
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 420, overflowY: 'auto' }}>
          {cpus.map((cpu) => (
            <div
              key={cpu.id}
              className={`cpu-card ${cpu.busy ? 'busy' : ''}`}
              style={{ cursor: 'pointer' }}
              onClick={() => {
                setSelectedCpuId(cpu.id);
                setViewMode('status');
              }}
            >
              <div className="cpu-head">
                <span className="cpu-name">{cpu.name}</span>
                <span className={`pill ${cpu.job?.suspended ? 'warn' : cpu.busy ? 'accent' : 'muted'}`}>
                  {cpu.job?.suspended ? '已暂停' : cpu.busy ? '合成中' : '空闲'}
                </span>
              </div>
              <div className="cpu-meta">
                {formatStorageBytes(cpu.storageBytes)} 存储 · {cpu.coProcessors} 并行
                {cpu.job ? ` · 已运行 ${formatElapsed(cpu.job.elapsedMs)}` : ''}
              </div>
              {cpu.job ? (
                <div className="cpu-job">
                  <div className="cpu-job-row">
                    <ItemBadge id={cpu.job.targetItem} size={24} />
                    <div className="cpu-job-info">
                      <div>{getLocalizedNameFromMap(cpu.job.targetItem, itemMap)}</div>
                      <div className="panel-sub">
                        {formatCount(cpu.job.craftedAmount)} / {formatCount(cpu.job.targetAmount)} ({cpu.job.percent}%)
                        {cpu.job.entries && cpu.job.entries.length > 0 ? ` · ${cpu.job.entries.length} 项物料` : ''}
                      </div>
                    </div>
                    <button
                      className="mini-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        void aeCraftCancel(cpu.id, true);
                      }}
                      title="暂停或恢复该合成任务"
                    >
                      {cpu.job.suspended ? '恢复' : '暂停'}
                    </button>
                    <button
                      className="mini-btn danger"
                      onClick={(e) => {
                        e.stopPropagation();
                        void aeCraftCancel(cpu.id, false);
                      }}
                    >
                      取消
                    </button>
                  </div>
                  <div className="progress-track">
                    <div className="progress-fill" style={{ width: `${cpu.job.percent}%` }} />
                  </div>
                </div>
              ) : (
                <div className="empty-hint">等待合成指令</div>
              )}
            </div>
          ))}
        </div>
      )}
    </FloatingWindow>
  );
}
