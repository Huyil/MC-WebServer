/**
 * 容器详情：槽位网格 + 单件物品编辑（数量 / NBT）+ 整箱 SNBT 编辑。
 *
 * 所有修改都通过父组件的 `onItemsChange` 走服务端 PATCH，
 * 因此撤销/重做、脏标记、dry-run 都是同一份事实来源。
 */
import { useEffect, useMemo, useState } from 'react';
import type { ContainerDetailView, ItemStackView } from '../types';
import { ItemIcon } from './ItemIcon';
import type { JTag } from './nbt/jtag';
import { NbtTreePanel } from './nbt/NbtTreePanel';
import { itemTooltipProps } from './ItemTooltip';

const ITEM_NBT_PLACEHOLDER = "物品 tag/components（SNBT），留空表示无 NBT。例：{display:{Name:'\"钻石\"'}}";

export function ContainerDetail({
  detail,
  initialTab = 'items',
  selectedSlot,
  onSelectSlot,
  onItemsChange,
  onSnbtChange,
  onTreeChange,
  onPickItem,
  onRender3D,
  busy,
}: {
  detail: ContainerDetailView;
  initialTab?: 'items' | 'tree' | 'raw';
  selectedSlot: number | null;
  onSelectSlot: (slot: number) => void;
  onItemsChange: (items: ItemStackView[]) => void;
  onSnbtChange: (snbt: string) => void;
  onTreeChange: (tree: JTag) => void;
  onPickItem: (slot: number) => void;
  onRender3D?: (cx: number, cz: number) => void;
  busy: boolean;
}) {
  const { record } = detail;
  const [tab, setTab] = useState<'items' | 'tree' | 'raw'>(initialTab);
  const [itemNbtOpen, setItemNbtOpen] = useState(false);
  const [countText, setCountText] = useState('');
  const [nbtText, setNbtText] = useState('');

  const itemsBySlot = useMemo(() => {
    const map = new Map<number, ItemStackView>();
    for (const i of detail.items) map.set(i.slot, i);
    return map;
  }, [detail.items]);

  const selected = selectedSlot !== null ? itemsBySlot.get(selectedSlot) ?? null : null;

  useEffect(() => {
    setCountText(selected ? String(selected.count) : '');
    setNbtText(selected?.dataSnbt ?? '');
  }, [selected?.slot, selected?.count, selected?.dataSnbt, selectedSlot, detail.revision]);

  const applyCount = (next: number) => {
    if (!selected || busy) return;
    const clamped = Math.max(1, Math.min(127, Math.floor(next || 1)));
    onItemsChange(
      detail.items.map((i) => (i.slot === selected.slot ? { ...i, count: clamped } : i)),
    );
  };

  const removeSelected = () => {
    if (!selected || busy) return;
    onItemsChange(detail.items.filter((i) => i.slot !== selected.slot));
  };

  const applyNbt = () => {
    if (!selected || busy) return;
    const trimmed = nbtText.trim();
    onItemsChange(
      detail.items.map((i) =>
        i.slot === selected.slot ? { ...i, dataSnbt: trimmed ? trimmed : null } : i,
      ),
    );
  };

  const slots = Array.from({ length: record.slots }, (_, i) => i);
  return (
    <div className="column" style={{ borderRight: 'none' }}>
      <div className="detail-head">
        <h2>
          {record.customName || record.label}
          <span className="badge mono">{record.id}</span>
        </h2>
        <div className="sub">
          <span>
            {record.dim} · {record.pos.join(', ')}
          </span>
          {onRender3D ? (
            <button className="tiny" onClick={() => onRender3D(record.chunkX, record.chunkZ)} title="3D 查看该容器所在区块">
              3D 查看
            </button>
          ) : null}
          <span>
            {record.slots} 格 / {detail.items.length} 件
          </span>
          <span>格式 {detail.format === 'legacy' ? '1.20.1 (Count/tag)' : '1.20.5+ (count/components)'}</span>
          <span>区块 {record.chunkX},{record.chunkZ}</span>
        </div>
      </div>

      <div className="scroll" style={{ flex: '0 0 auto' }}>
        <div className="item-grid">
          {slots.map((slot) => {
            const item = itemsBySlot.get(slot);
            return (
              <div
                key={slot}
                className={`slot ${item ? 'filled' : 'empty'} ${selectedSlot === slot ? 'selected' : ''}`}
                title={item ? `${item.name ?? item.id} ×${item.count}（槽位 ${slot}）` : `空槽位 ${slot}（点击放入物品）`}
                {...(item
                  ? itemTooltipProps({
                      id: item.id,
                      count: item.count,
                      dataSnbt: item.dataSnbt,
                      customName: item.customName,
                      nameZh: item.name,
                      source: `${record.label} · slot ${slot}`,
                    })
                  : {})}
                onClick={() => {
                  onSelectSlot(slot);
                  if (!item) onPickItem(slot);
                }}
              >
                <span className="num">{slot}</span>
                {item ? (
                  <>
                    <ItemIcon id={item.id} size={30} />
                    {item.count > 1 ? <span className="count">{item.count}</span> : null}
                  </>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>

      <div className="item-editor" style={{ flex: 1, overflow: 'auto' }}>
        <div className="tabs">
          <button className={tab === 'items' ? 'active' : ''} onClick={() => setTab('items')}>
            物品详情
          </button>
          <button className={tab === 'tree' ? 'active' : ''} onClick={() => setTab('tree')}>
            NBT 树
          </button>
          <button className={tab === 'raw' ? 'active' : ''} onClick={() => setTab('raw')}>
            整箱 SNBT
          </button>
        </div>

        {tab === 'items' ? (
          selected ? (
            <>
              <div className="row">
                <ItemIcon id={selected.id} size={36} />
                <div style={{ minWidth: 0 }}>
                  <div className="name">{selected.customName || selected.name || selected.id}</div>
                  {(selected.customName || selected.name) !== selected.id ? <div className="id">{selected.id}</div> : null}
                </div>
              </div>
              <div className="row">
                <span className="hint">槽位 {selected.slot}</span>
                {selected.badges?.map((b) => (
                  <span key={b} className="pill">
                    {b}
                  </span>
                ))}
              </div>
              <div className="row">
                <span className="hint">数量</span>
                <button className="tiny" onClick={() => applyCount((selected.count || 1) - 1)} disabled={busy}>
                  −
                </button>
                <input
                  type="number"
                  style={{ width: 76 }}
                  value={countText}
                  min={1}
                  max={127}
                  onChange={(e) => setCountText(e.target.value)}
                  onBlur={() => applyCount(Number(countText))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') applyCount(Number(countText));
                  }}
                  disabled={busy}
                />
                <button className="tiny" onClick={() => applyCount((selected.count || 1) + 1)} disabled={busy}>
                  ＋
                </button>
                <button className="tiny" onClick={() => applyCount(64)} disabled={busy}>
                  64
                </button>
                <div style={{ flex: 1 }} />
                <button className="tiny" onClick={() => onPickItem(selected.slot)} disabled={busy}>
                  替换物品
                </button>
                <button className="tiny danger" onClick={removeSelected} disabled={busy}>
                  删除
                </button>
              </div>
              <div className="row" style={{ alignItems: 'flex-start' }}>
                <span className="hint" style={{ paddingTop: 4 }}>
                  NBT
                </span>
                <textarea
                  value={nbtText}
                  onChange={(e) => setNbtText(e.target.value)}
                  placeholder={ITEM_NBT_PLACEHOLDER}
                  spellCheck={false}
                  disabled={busy}
                />
              </div>
              <div className="row">
                <button className="primary" onClick={applyNbt} disabled={busy}>
                  写入 NBT
                </button>
                <button onClick={() => setItemNbtOpen((v) => !v)} disabled={busy}>
                  {itemNbtOpen ? '收起 NBT 树' : 'NBT 树编辑'}
                </button>
                {selected.dataSnbt || selected.dataTree ? (
                  <button
                    className="danger"
                    disabled={busy}
                    onClick={() =>
                      onItemsChange(detail.items.map((i) => (i.slot === selected.slot ? { ...i, dataTree: null, dataSnbt: null, clearData: true } : i)))
                    }
                  >
                    清空物品 NBT
                  </button>
                ) : null}
              </div>
              {itemNbtOpen ? (
                <NbtTreePanel
                  value={(selected.dataTree as JTag) ?? { t: 'compound', v: [] }}
                  label="物品 NBT"
                  lockedKeys={[]}
                  maxHeight={300}
                  busy={busy}
                  onApply={(tree) =>
                    onItemsChange(
                      detail.items.map((i) => (i.slot === selected.slot ? { ...i, dataTree: tree, dataSnbt: null } : i)),
                    )
                  }
                />
              ) : null}
            </>
          ) : (
            <div className="empty-state">
              选中一个槽位查看/编辑物品
              <br />
              <span style={{ fontSize: 11.5 }}>点击空槽位可直接从物品目录里挑一个放进去</span>
            </div>
          )
        ) : tab === 'tree' ? (
          <NbtTreePanel
            value={detail.tree as JTag}
            label="容器"
            lockedKeys={detail.lockedKeys}
            onApply={onTreeChange}
            busy={busy}
          />
        ) : (
          <SnbtTab detail={detail} onSnbtChange={onSnbtChange} busy={busy} />
        )}
      </div>
    </div>
  );
}

function SnbtTab({
  detail,
  onSnbtChange,
  busy,
}: {
  detail: ContainerDetailView;
  onSnbtChange: (snbt: string) => void;
  busy: boolean;
}) {
  const [text, setText] = useState(detail.snbt);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => setText(detail.snbt), [detail.snbt]);
  const flash = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice((prev) => (prev === msg ? null : prev)), 2400);
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      flash('已复制整箱 SNBT');
    } catch {
      window.prompt('剪贴板不可用，请手动复制：', text);
    }
  };
  return (
    <>
      <div className="hint">
        这里只做整箱 SNBT 的查看 / 复制。改 NBT 请用上面的「NBT 树」标签页
        （类型保真、可撤销、危险字段保护）；树页面里也有「复制」和「应用」。
        格式按当前存档自动保持，不会混写 Count/tag 与 count/components。
      </div>
      <textarea value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} style={{ minHeight: 260 }} disabled={busy} />
      <div className="row">
        <button className="primary" onClick={() => onSnbtChange(text)} disabled={busy}>
          应用 SNBT
        </button>
        <button onClick={() => setText(detail.snbt)} disabled={busy}>
          还原
        </button>
        <button onClick={() => void copy()} disabled={busy} title="复制整箱 SNBT 到剪贴板">
          复制
        </button>
        <span className="hint">{notice ?? ''}</span>
      </div>
    </>
  );
}
