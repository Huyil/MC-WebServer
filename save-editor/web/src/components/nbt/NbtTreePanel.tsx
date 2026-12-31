/**
 * 带「草稿 → 应用」两阶段的树面板。
 *
 * 树编辑会产生大量中间状态（改类型、加字段、重命名），
 * 直接每次按键都 POST 会打爆服务端并制造一堆撤销记录；
 * 所以这里先在本地草稿上编辑，点「应用树改动」才提交一次。
 *
 * 草稿自带撤销/重做（与存档会话的撤销是两层不同的历史）：
 * 焦点在面板内时 Ctrl+Z / Ctrl+Shift+Z。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { JTag } from './jtag';
import { NbtTreeEditor } from './NbtTreeEditor';
import { toSnbtJ } from './ops';

const MAX_HISTORY = 80;

export function NbtTreePanel({
  value,
  onApply,
  busy = false,
  label = '根',
  lockedKeys = [],
  maxHeight = 380,
  extraActions,
}: {
  value: JTag;
  onApply: (next: JTag) => void;
  busy?: boolean;
  label?: string;
  lockedKeys?: string[];
  maxHeight?: number;
  extraActions?: React.ReactNode;
}) {
  const [draft, setDraft] = useState<JTag>(value);
  const undo = useRef<JTag[]>([]);
  const redo = useRef<JTag[]>([]);
  const [tick, setTick] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const rerender = () => setTick((t) => t + 1);
  const flash = (text: string) => {
    setNotice(text);
    setTimeout(() => setNotice((prev) => (prev === text ? null : prev)), 2400);
  };

  useEffect(() => {
    setDraft(value);
    undo.current = [];
    redo.current = [];
    rerender();
  }, [value]);

  const dirty = JSON.stringify(draft) !== JSON.stringify(value);

  const update = useCallback((next: JTag) => {
    undo.current.push(draft);
    if (undo.current.length > MAX_HISTORY) undo.current.shift();
    redo.current = [];
    setDraft(next);
    rerender();
  }, [draft]);

  const doUndo = () => {
    const prev = undo.current.pop();
    if (!prev) return;
    redo.current.push(draft);
    setDraft(prev);
    rerender();
  };

  const doRedo = () => {
    const next = redo.current.pop();
    if (!next) return;
    undo.current.push(draft);
    setDraft(next);
    rerender();
  };

  const handleKey = (e: React.KeyboardEvent) => {
    const mod = e.ctrlKey || e.metaKey;
    if (!mod) return;
    if (e.key.toLowerCase() === 'z' && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      doUndo();
    } else if ((e.key.toLowerCase() === 'z' && e.shiftKey) || e.key.toLowerCase() === 'y') {
      e.preventDefault();
      e.stopPropagation();
      doRedo();
    }
  };

  /** 复制整棵树的 SNBT（不用先选中某个节点）。 */
  const copyTree = async () => {
    const text = toSnbtJ(draft);
    try {
      await navigator.clipboard.writeText(text);
      flash('已复制整棵树（SNBT）');
    } catch {
      window.prompt('剪贴板不可用，请手动复制：', text);
    }
  };

  void tick;
  return (
    <div className="nbt-panel" tabIndex={0} onKeyDown={handleKey} style={{ outline: 'none' }}>
      <NbtTreeEditor
        value={draft}
        onChange={update}
        label={label}
        readOnly={busy}
        lockedKeys={lockedKeys}
        maxHeight={maxHeight}
      />
      <div className="row" style={{ marginTop: 8 }}>
        <button className="primary" disabled={!dirty || busy} onClick={() => onApply(draft)}>
          应用树改动
        </button>
        <button disabled={!dirty || busy} onClick={() => setDraft(value)}>
          还原
        </button>
        <button className="tiny" disabled={undo.current.length === 0 || busy} onClick={doUndo} title="草稿撤销 (Ctrl+Z)">
          撤销
        </button>
        <button className="tiny" disabled={redo.current.length === 0 || busy} onClick={doRedo} title="草稿重做 (Ctrl+Shift+Z)">
          重做
        </button>
        <button className="tiny" onClick={() => void copyTree()} disabled={busy} title="复制整棵树为 SNBT（粘贴到别处或存档备份）">
          复制
        </button>
        <span className="hint">{notice ?? (dirty ? `有未应用的改动（${undo.current.length} 步历史）` : '与服务端一致')}</span>
        <div style={{ flex: 1 }} />
        {extraActions}
      </div>
    </div>
  );
}

/** 供外部预览用：把当前树导成 SNBT（与「复制」按钮一致）。 */
export function treeToSnbt(tree: JTag): string {
  return toSnbtJ(tree);
}
