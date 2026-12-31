/**
 * 玩家背包/末影箱/饰品里「单件物品」的 NBT 编辑器。
 *
 * 和方块 NBT 页面同一套交互：左侧物品图标 + 基本信息，右侧 NBT 树，
 * 底部 复制 / 删除 NBT / 保存。保存只是把结果写回**本地草稿**
 * （物品列表在 PlayerEditor 的 state 里），真正落盘仍要点「保存玩家数据」。
 *
 * 为什么需要它：玩家背包里最有价值的信息几乎都在物品 NBT 里 ——
 * AE2 无线终端的绑定网络、附魔、自定义名、Create 的过滤配置。
 * 没有这个入口，玩家数据编辑就只是个「移动物品」工具。
 */
import { useEffect, useState } from 'react';
import { ItemIcon } from './ItemIcon';
import { Modal } from './Modal';
import { NbtTreeEditor } from './nbt/NbtTreeEditor';
import { countNodes, toSnbtJ } from './nbt/ops';
import type { JTag } from './nbt/jtag';
import { itemTooltipProps } from './ItemTooltip';

const EMPTY: JTag = { t: 'compound', v: [] };

export function PlayerItemNbtDialog({
  itemId,
  count,
  slot,
  areaLabel,
  tree,
  onClose,
  onApply,
}: {
  itemId: string;
  count: number;
  slot: number;
  /** 「背包 slot 9」「饰品 · ring」这类描述 */
  areaLabel: string;
  /** 现有 NBT 树（null = 没有 NBT） */
  tree: unknown | null;
  onClose: () => void;
  /** 保存：snbt 为 null 表示删除 NBT */
  onApply: (snbt: string | null, nextTree: JTag | null) => void;
}) {
  const [draft, setDraft] = useState<JTag>(() => (tree ? (tree as JTag) : EMPTY));
  const [dirty, setDirty] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const hasNbt = tree !== null && tree !== undefined;

  useEffect(() => {
    setDraft(tree ? (tree as JTag) : EMPTY);
    setDirty(false);
  }, [tree]);

  const flash = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice((prev) => (prev === msg ? null : prev)), 2400);
  };

  const copy = async () => {
    const text = toSnbtJ(draft);
    try {
      await navigator.clipboard.writeText(text);
      flash('已复制物品 NBT（SNBT）');
    } catch {
      window.prompt('剪贴板不可用，请手动复制：', text);
    }
  };

  return (
    <Modal
      title={hasNbt ? '编辑物品 NBT' : '给物品添加 NBT'}
      subtitle={
        <span {...itemTooltipProps({ id: itemId, count })}>
          <ItemIcon id={itemId} size={18} /> {itemId} ×{count} · {areaLabel}
        </span>
      }
      onClose={onClose}
      width={820}
      footer={
        <>
          {notice ? (
            <span className="hint" style={{ color: 'var(--green, #5fd39a)', marginRight: 'auto' }}>
              {notice}
            </span>
          ) : (
            <span className="hint" style={{ marginRight: 'auto' }}>
              保存只改草稿；点「保存玩家数据」才写盘
            </span>
          )}
          <button className="ghost" onClick={onClose}>
            取消
          </button>
          <button className="ghost" onClick={() => void copy()} title="复制整棵物品 NBT">
            复制
          </button>
          {hasNbt ? (
            <button
              className="ghost"
              onClick={() => {
                onApply(null, null);
                onClose();
              }}
              title="删除这件物品的 NBT"
            >
              删除 NBT
            </button>
          ) : null}
          <button
            className="primary"
            onClick={() => {
              onApply(toSnbtJ(draft), draft);
              onClose();
            }}
          >
            {dirty ? '保存（有改动）' : '保存'}
          </button>
        </>
      }
    >
      <div className="block-nbt-layout">
        <div className="block-nbt-side">
          <div className="item-nbt-preview">
            <ItemIcon id={itemId} size={72} />
          </div>
          <div className="block-nbt-info">
            <div className="mono block-nbt-id">{itemId}</div>
            <div className="hint mono">数量 {count}</div>
            <div className="hint mono">{areaLabel}</div>
            <div className="hint">
              {hasNbt ? `NBT ${countNodes(draft)} 个节点` : '该物品没有 NBT'}
            </div>
            {dirty ? <div className="pill dirty">有未保存改动</div> : null}
          </div>
          <div className="hint" style={{ fontSize: 10.5, lineHeight: 1.5 }}>
            常见字段：<code>display</code>（自定义名/Lore）、<code>Enchantments</code>（附魔）、
            <code>components</code>（1.20.5+）。AE2 的绑定网络也在物品 NBT 里。
          </div>
        </div>
        <div className="block-nbt-main">
          <NbtTreeEditor
            value={draft}
            onChange={(next) => {
              setDraft(next);
              setDirty(true);
            }}
            label="物品 NBT"
            maxHeight={430}
          />
        </div>
      </div>
    </Modal>
  );
}
