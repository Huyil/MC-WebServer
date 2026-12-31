import { useEffect, useMemo, useState } from 'react';
import type { AeCpuStatus, AeCpuTaskNode } from '@wmp/protocol';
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

  const [viewMode, setViewMode] = useState<'cards' | 'tree'>('cards');
  const [selectedCpuId, setSelectedCpuId] = useState<string | null>(null);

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

  const treeRoot = useMemo(() => (activeCpu ? buildTaskTree(activeCpu) : null), [activeCpu]);

  if (!win.open) return null;

  const busyCount = cpus.filter((c) => c.busy).length;

  const renderTree = (node: TreeRenderNode, depth = 0) => (
    <div key={node.id} style={{ paddingLeft: depth > 0 ? 16 : 0, borderLeft: depth > 0 ? '1px dashed rgba(148,163,184,0.3)' : 'none', marginLeft: depth > 0 ? 6 : 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '3px 6px', borderRadius: 5, background: depth === 0 ? 'rgba(56,189,248,0.12)' : 'rgba(15,23,42,0.45)', marginBottom: 3, fontSize: 11.5 }}>
        <ItemBadge id={node.labelId} size={18} disableTooltip />
        <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {getLocalizedNameFromMap(node.labelId, itemMap)}
        </span>
        <span className="panel-sub">×{formatCount(node.amount)}</span>
        {node.remaining !== undefined && node.remaining > 0 && (
          <span className="tag-chip" style={{ fontSize: 9.5, padding: '0 5px', background: 'rgba(250,204,21,0.18)', color: '#fde047' }}>
            余 {formatCount(node.remaining)}
          </span>
        )}
      </div>
      {node.children.map((ch) => renderTree(ch, depth + 1))}
    </div>
  );

  return (
    <FloatingWindow
      windowId="ae2-cpu"
      x={win.x}
      y={win.y}
      zIndex={win.zIndex}
      width={520}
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
      subtitle="每 1.5s 自动刷新任务进度 · 可切换卡片进度视图 / 树状依赖图"
    >
      <div style={{ display: 'flex', gap: 6, marginBottom: 10, alignItems: 'center' }}>
        <div className="tab-row compact" style={{ flexShrink: 0 }}>
          <button className={`tab-btn ${viewMode === 'cards' ? 'active' : ''}`} style={{ whiteSpace: 'nowrap' }} onClick={() => setViewMode('cards')}>
            卡片进度视图
          </button>
          <button className={`tab-btn ${viewMode === 'tree' ? 'active' : ''}`} style={{ whiteSpace: 'nowrap' }} onClick={() => setViewMode('tree')}>
            树状依赖图
          </button>
        </div>
        <div style={{ flex: 1 }} />
        {cpus.length > 0 && (
          <select
            className="text-input sm"
            style={{ maxWidth: 200, flexShrink: 0 }}
            value={activeCpu?.id ?? ''}
            onChange={(e) => setSelectedCpuId(e.target.value)}
          >
            {cpus.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.busy ? '合成中' : '空闲'})
              </option>
            ))}
          </select>
        )}
      </div>

      {cpus.length === 0 ? (
        <div className="empty-hint" style={{ padding: 24 }}>网络中暂无合成 CPU</div>
      ) : viewMode === 'cards' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 390, overflowY: 'auto' }}>
          {cpus.map((cpu) => (
            <div key={cpu.id} className={`cpu-card ${cpu.busy ? 'busy' : ''}`}>
              <div className="cpu-head">
                <span className="cpu-name">{cpu.name}</span>
                <span className={`pill ${cpu.busy ? 'accent' : 'muted'}`}>
                  {cpu.job?.suspended ? '已暂停' : cpu.busy ? '合成中' : '空闲'}
                </span>
              </div>
              <div className="cpu-meta">
                {Math.round(cpu.storageBytes / 1024)}k 存储 · {cpu.coProcessors} 并行
              </div>
              {cpu.job ? (
                <div className="cpu-job">
                  <div className="cpu-job-row">
                    <ItemBadge id={cpu.job.targetItem} size={24} />
                    <div className="cpu-job-info">
                      <div>{getLocalizedNameFromMap(cpu.job.targetItem, itemMap)}</div>
                      <div className="panel-sub">
                        {formatCount(cpu.job.craftedAmount)} / {formatCount(cpu.job.targetAmount)} ({cpu.job.percent}%)
                      </div>
                    </div>
                    <button
                      className="mini-btn"
                      onClick={() => void aeCraftCancel(cpu.id, true)}
                      title="暂停或恢复该合成任务"
                    >
                      {cpu.job.suspended ? '恢复' : '暂停'}
                    </button>
                    <button className="mini-btn danger" onClick={() => void aeCraftCancel(cpu.id, false)}>
                      取消
                    </button>
                  </div>
                  <div className="progress-track">
                    <div className="progress-fill" style={{ width: `${cpu.job.percent}%` }} />
                  </div>
                  {cpu.job.entries && cpu.job.entries.length > 0 && (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 4, marginTop: 6 }}>
                      {cpu.job.entries.slice(0, 12).map((en) => (
                        <div
                          key={en.itemId}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 4,
                            padding: '3px 5px',
                            borderRadius: 5,
                            background: en.active > 0 ? 'rgba(56,189,248,0.16)' : en.pending > 0 ? 'rgba(250,204,21,0.12)' : 'rgba(15,23,42,0.55)',
                            border: '1px solid rgba(148,163,184,0.18)',
                            fontSize: 10,
                          }}
                        >
                          <ItemBadge id={en.itemId} size={16} disableTooltip />
                          <div style={{ minWidth: 0, overflow: 'hidden' }}>
                            <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {getLocalizedNameFromMap(en.itemId, itemMap)}
                            </div>
                            <div className="panel-sub" style={{ fontSize: 9 }}>
                              {en.active > 0 ? `缺${formatCount(en.active)}` : en.pending > 0 ? `产${formatCount(en.pending)}` : `存${formatCount(en.stored)}`}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="empty-hint">等待合成指令</div>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div style={{ maxHeight: 390, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
          {!activeCpu?.job ? (
            <div className="empty-hint" style={{ padding: 24 }}>所选 CPU 当前空闲，无任务树可展示</div>
          ) : treeRoot ? (
            renderTree(treeRoot)
          ) : (
            <div className="empty-hint" style={{ padding: 18 }}>
              当前任务未返回底层步骤树（可在「卡片进度视图」查看实时进度）
            </div>
          )}
        </div>
      )}
    </FloatingWindow>
  );
}
