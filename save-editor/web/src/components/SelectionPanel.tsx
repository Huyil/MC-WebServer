/**
 * 右侧「选定区域」面板：方块数量 / 类型 / 容器，以及填充、移除。
 *
 * 悬浮类型行 → 3D 里高亮同类型方块（由 ChunkViewer 的 highlightId 实现）；
 * 点击类型行 → 如果选区里有该类型的容器，直接打开容器详情。
 */
import { useMemo, useState } from 'react';
import type { SelectionStats } from '../types';
import { ItemIcon } from './ItemIcon';

export function SelectionPanel({
  stats,
  busy,
  selection,
  onHover,
  onPick,
  onClose,
  onFill,
  onRemove,
}: {
  stats: SelectionStats | null;
  busy: string | null;
  selection: { min: [number, number, number]; max: [number, number, number] };
  onHover: (id: string | null) => void;
  onPick: (id: string) => void;
  onClose: () => void;
  onFill: (id: string) => void;
  onRemove: () => void;
}) {
  const [fillId, setFillId] = useState('minecraft:stone');
  const [hover, setHover] = useState<string | null>(null);
  const containersById = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of stats?.containers ?? []) map.set(c.id, (map.get(c.id) ?? 0) + 1);
    return map;
  }, [stats]);

  return (
    <div className="selection-panel">
      <div className="panel-title">
        选定区域
        <button className="ghost tiny" style={{ marginLeft: 'auto' }} onClick={onClose} title="取消选择（右键空白处也可以）">
          ✕
        </button>
      </div>
      <div style={{ padding: '6px 10px' }} className="mono">
        <div className="hint">
          X {selection.min[0]}..{selection.max[0]} · Y {selection.min[1]}..{selection.max[1]} · Z {selection.min[2]}..{selection.max[2]}
        </div>
        <div style={{ marginTop: 4 }}>
          {stats ? (
            <>
              <strong>{stats.blocks.toLocaleString()}</strong> 个方块 · {stats.types.length} 种类型
              <span className="hint"> · {stats.ms}ms</span>
            </>
          ) : (
            <span className="hint">统计中…</span>
          )}
        </div>
      </div>

      <div className="scroll" style={{ flex: 1, minHeight: 0 }}>
        {stats?.types.map((t) => (
          <div
            key={t.id}
            className={`sel-row ${hover === t.id ? 'hover' : ''}`}
            onMouseEnter={() => {
              setHover(t.id);
              onHover(t.id);
            }}
            onMouseLeave={() => {
              setHover(null);
              onHover(null);
            }}
            onClick={() => onPick(t.id)}
            title="点击查看该类型的容器 / NBT；悬浮在 3D 里标记"
          >
            <ItemIcon id={t.id} size={24} />
            <span className="sel-name">{t.id.split(':')[1] ?? t.id}</span>
            <span className="mono hint">{t.id}</span>
            <span className="sel-count">{t.count.toLocaleString()}</span>
            {containersById.get(t.id) ? <span className="badge">容器 {containersById.get(t.id)}</span> : null}
          </div>
        ))}
        {stats && stats.types.length === 0 ? <div className="empty-state">选区内没有方块</div> : null}
      </div>

      <div className="sel-actions">
        <input
          className="mono"
          value={fillId}
          onChange={(e) => setFillId(e.target.value)}
          placeholder="minecraft:stone"
          title="填充/替换使用的方块 id"
        />
        <button className="primary" disabled={!!busy || !stats} onClick={() => onFill(fillId.trim())}>
          填充
        </button>
        <button disabled={!!busy || !stats} onClick={onRemove}>
          移除
        </button>
        <span className="hint">{busy ?? ''}</span>
      </div>
      <div className="hint" style={{ padding: '0 10px 8px' }}>
        填充会覆盖选区内的所有方块；一次操作一条撤销记录。改动先留在会话里，点底部「保存」才写盘。
      </div>
    </div>
  );
}
