/**
 * 「当前选择」物品栏：把 3D 框选/单选到的方块按 (id + NBT) 分组，
 * 用类似 Minecraft 物品栏的网格展示；相同方块合并计数，带 NBT 的用淡金色底。
 */
import { useMemo, useState } from 'react';
import type { SelectionItem, SelectionSummary } from '../types';
import { ItemIcon } from './ItemIcon';

function countFont(count: number): number {
  const digits = String(count).length;
  if (digits <= 2) return 13;
  if (digits === 3) return 11.5;
  if (digits === 4) return 10;
  if (digits === 5) return 9;
  return 8;
}

export function SelectionGrid({
  summary,
  busy,
  onOpenNbt,
  onFocus,
  onClear,
  onApplyAll,
}: {
  summary: SelectionSummary | null;
  busy: boolean;
  onOpenNbt: (item: SelectionItem) => void;
  onFocus?: () => void;
  onClear?: () => void;
  onApplyAll?: () => void;
}) {
  const [sort, setSort] = useState<'count' | 'nbt'>('count');
  const [filter, setFilter] = useState('');

  const items = useMemo(() => {
    const list = (summary?.items ?? []).slice();
    const q = filter.trim().toLowerCase();
    const filtered = q ? list.filter((it) => it.id.toLowerCase().includes(q) || (it.nbt ?? '').toLowerCase().includes(q)) : list;
    filtered.sort((a, b) => (sort === 'count' ? b.count - a.count : b.nbtLength - a.nbtLength || b.count - a.count));
    return filtered;
  }, [summary, sort, filter]);

  if (!summary || summary.total === 0) {
    return (
      <div className="empty-state">
        在 3D 里左键点一个方块，或按住左键拖出一个立方体区域
        <br />
        <span style={{ fontSize: 11.5 }}>蓝色框 = 框选 · 金色框 = 单选；右键点选区可取消</span>
      </div>
    );
  }

  return (
    <div className="selection-panel">
      <div className="selection-head">
        <span className="hint">
          {summary.total.toLocaleString()} 方块 · {summary.items.length} 类
          {summary.boxes.length ? ` · ${summary.boxes.length} 个框选` : ''}
          {summary.single ? ' · 1 个单选' : ''}
          {summary.truncated ? ' · 已达统计上限' : ''}
        </span>
        <input type="text" placeholder="筛选 id / NBT…" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <label className="hint">
          排序
          <select value={sort} onChange={(e) => setSort(e.target.value as 'count' | 'nbt')}>
            <option value="count">按数量</option>
            <option value="nbt">按 NBT 长度</option>
          </select>
        </label>
        {onFocus ? (
          <button className="tiny" onClick={onFocus} title="相机对准当前选择">
            聚焦
          </button>
        ) : null}
        {onApplyAll ? (
          <button className="tiny" onClick={onApplyAll} disabled={busy} title="给当前选择里所有方块统一加同一段 NBT（会二次确认）">
            批量 NBT
          </button>
        ) : null}
        {onClear ? (
          <button className="tiny ghost" onClick={onClear} title="清空所有框选/单选">
            清空
          </button>
        ) : null}
      </div>
      <div className="selection-grid">
        {items.map((it) => (
          <button
            key={it.key}
            className={`sel-cell ${it.nbt ? 'has-nbt' : ''}`}
            onClick={() => onOpenNbt(it)}
            title={`${it.id}${it.nbt ? ` · NBT ${it.nbt.length} 字符` : ' · 无 NBT'} · ${it.count} 个${it.truncated ? '（坐标已截断）' : ''}`}
          >
            <ItemIcon id={it.id} size={38} />
            {it.count > 1 ? (
              <span className="sel-count" style={{ fontSize: countFont(it.count) }}>
                {it.count}
              </span>
            ) : null}
            {it.nbt ? <span className="sel-nbt">NBT</span> : null}
          </button>
        ))}
        {items.length === 0 ? <div className="empty-state">没有匹配的方块</div> : null}
      </div>
    </div>
  );
}
