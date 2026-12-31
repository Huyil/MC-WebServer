/**
 * 掉落物面板：按 .mca 分行，每行是「物品栏式」的图标网格。
 *
 * - 每个 region 一行（行首是文件名 + 该文件的堆数/总数），
 * - 行内按物品 id 聚合，图标右下角显示数量（和 MC 物品栏一样），
 * - 点图标跳到该物品所在区块（3D 定位）。
 */
import { useMemo, useState } from 'react';
import { ItemIcon } from './ItemIcon';
import { api } from '../api';
import type { DropRecord } from '../types';

/** r.X.Z.mca → 该 region 的世界范围（1.21 世界高度 -64..320） */
function regionBounds(region: string): { x: number; z: number } | null {
  const m = /^r\.(-?\d+)\.(-?\d+)\.mca$/.exec(region);
  if (!m) return null;
  return { x: Number(m[1]) * 512, z: Number(m[2]) * 512 };
}

interface KindCell {
  itemId: string;
  count: number;
  stacks: number;
  /** 第一堆的坐标，点击定位用 */
  first: DropRecord;
}

function groupByKind(drops: DropRecord[]): KindCell[] {
  const map = new Map<string, KindCell>();
  for (const d of drops) {
    const hit = map.get(d.itemId);
    if (hit) {
      hit.count += d.count;
      hit.stacks++;
    } else {
      map.set(d.itemId, { itemId: d.itemId, count: d.count, stacks: 1, first: d });
    }
  }
  return [...map.values()].sort((a, b) => b.count - a.count || a.itemId.localeCompare(b.itemId));
}

export function DropPanel({
  drops,
  busy,
  dim,
  cid,
  onFocus,
  onToast,
}: {
  drops: DropRecord[];
  busy: boolean;
  dim?: string | null;
  cid: string | null;
  onFocus: (d: DropRecord) => void;
  onToast: (msg: string, kind?: 'info' | 'error' | 'success') => void;
}) {
  const [clearing, setClearing] = useState(false);

  /** 发一条命令并回读控制台，拿最后一行当前结果 */
  const send = async (cmd: string) => {
    if (!cid) {
      onToast('需要先连接 MCSM 才能在线清理', 'error');
      return;
    }
    setClearing(true);
    try {
      await api.mcsmCommand(cid, cmd);
      await new Promise((r) => setTimeout(r, 400));
      const log = await api.mcsmLog(cid, 60);
      const tail = log.text
        .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')
        .split('\n')
        .map((l) => l.replace(/^\[\d\d:\d\d:\d\d\]\s*/, '').trim())
        .filter(Boolean)
        .slice(-2)
        .join(' / ');
      onToast(tail || '已发送', 'success');
    } catch (err) {
      onToast(`清理失败：${(err as Error).message}`, 'error');
    } finally {
      setClearing(false);
    }
  };

  const clearRegion = (region: string, itemId?: string) => {
    const b = regionBounds(region);
    if (!b) return;
    const targetDim = dim || 'minecraft:overworld';
    const who = itemId ? itemId.replace(/^minecraft:/, '') : '全部掉落物';
    const sel = [
      'type=item',
      itemId ? `nbt={Item:{id:"${itemId}"}}` : '',
      `x=${b.x}`,
      'y=-64',
      `z=${b.z}`,
      'dx=512',
      'dy=384',
      'dz=512',
    ]
      .filter(Boolean)
      .join(',');
    const cmd = `execute in ${targetDim} run kill @e[${sel}]`;
    if (!window.confirm(`清理 ${targetDim} ${region} 范围内的${who}？\n\n将执行：\n${cmd}\n\n（只删掉落物，不动方块）`)) return;
    void send(cmd);
  };
  /** 按 region 分组，保持出现顺序 */
  const rows = useMemo(() => {
    const map = new Map<string, DropRecord[]>();
    for (const d of drops) {
      const list = map.get(d.region);
      if (list) list.push(d);
      else map.set(d.region, [d]);
    }
    return [...map.entries()].map(([region, list]) => ({
      region,
      list,
      kinds: groupByKind(list),
      stacks: list.length,
      total: list.reduce((s, d) => s + d.count, 0),
    }));
  }, [drops]);

  const grand = useMemo(
    () => ({
      stacks: drops.length,
      total: drops.reduce((s, d) => s + d.count, 0),
      kinds: new Set(drops.map((d) => d.itemId)).size,
      frozen: drops.filter((d) => d.age != null && d.age >= 5900).length,
    }),
    [drops],
  );

  if (busy) return <div className="empty-state">读取 entities/…</div>;
  if (!drops.length) {
    return (
      <div className="empty-state">
        这个 region 没有掉落物
        <br />
        <span style={{ fontSize: 11.5 }}>读的是 entities/r.X.Z.mca 里的 minecraft:item</span>
      </div>
    );
  }

  return (
    <div className="drop-panel scroll">
      <div className="drop-total hint">
        共 {grand.stacks} 堆 / {grand.total} 个 · {grand.kinds} 种
        {grand.frozen ? ` · 冻结 ${grand.frozen}` : ''}
      </div>
      {rows.map((row) => (
        <div key={row.region} className="drop-row">
          <div className="drop-row-head">
            <span className="mono">{row.region}</span>
            <span className="hint">
              {row.stacks} 堆 / {row.total} 个 · {row.kinds.length} 种
            </span>
            <button
              className="tiny"
              style={{ marginLeft: 'auto' }}
              disabled={!cid || clearing}
              onClick={() => clearRegion(row.region)}
              title="kill @e[type=item] 限定在这个 .mca 的 512×384×512 范围"
            >
              清理本区
            </button>
          </div>
          <div className="drop-grid">
            {row.kinds.map((k) => (
              <button
                key={k.itemId}
                className="drop-cell"
                onClick={() => onFocus(k.first)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  clearRegion(row.region, k.itemId);
                }}
                title={`${k.itemId}\n${k.stacks} 堆 / ${k.count} 个\n@ ${k.first.pos.map((n) => Math.round(n)).join(', ')}\n右键：只清理本区这个物品`}
              >
                <ItemIcon id={k.itemId} size={34} />
                <span className="drop-count">{k.count > 999 ? `${(k.count / 1000).toFixed(1)}k` : k.count}</span>
                {k.first.age != null && k.first.age >= 5900 ? <span className="drop-frozen" title="冻结掉落物（Age ≥ 5900）" /> : null}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
