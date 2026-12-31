/**
 * 方块 NBT 编辑器（NBT 页面）：读 / 改 / 复制 / 保存都在这里完成。
 *
 * 重构后的约定：
 *  - **读取**：在线（MCSM 命令 `data get block` / KubeJS 探针）或离线（直接读 .mca）；
 *  - **保存**：同一条路径二选一 ——
 *      · 在线：`data merge block <pos> <SNBT>`（立即生效，不动文件）；
 *      · 离线：写回 .mca（本地 / 浏览器 VFS 直接改；MCSM 模式改完再上传覆盖）。
 *  - **复制**：整棵树的 SNBT 一键复制，不需要先选中节点。
 *
 * 不再有「手动编辑老旧 SNBT 文本框」这一步：所有修改都在树里点，底部只有保存。
 */
import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { ItemIcon } from './ItemIcon';
import { Modal } from './Modal';
import type { JTag } from './nbt/jtag';
import { NbtTreeEditor } from './nbt/NbtTreeEditor';
import { BlockPreview } from './BlockPreview';
import { toSnbtJ, countNodes } from './nbt/ops';

const EMPTY: JTag = { t: 'compound', v: [] };

export type NbtApplyMode = 'online' | 'offline';

export interface BlockNbtTarget {
  /** 方块 id */
  id: string;
  /** 单个坐标（单选时）；框选时为 null */
  pos: [number, number, number] | null;
  /** 该组内所有坐标（离线批量写） */
  positions: [number, number, number][];
  /** 当前 NBT 的 SNBT（null = 无 NBT） */
  snbt: string | null;
}

export function BlockNbtDialog({
  target,
  dim,
  cid,
  canOnline,
  onClose,
  onApply,
  onOnlineApply,
}: {
  target: BlockNbtTarget;
  dim: string;
  /** MCSM 连接 id（在线通道需要） */
  cid: string | null;
  canOnline: boolean;
  onClose: () => void;
  /** 离线：写回 .mca */
  onApply: (positions: [number, number, number][], snbt: string | null) => Promise<{ changed: number } | void>;
  /** 在线：走实例命令 */
  onOnlineApply: (positions: [number, number, number][], snbt: string | null) => Promise<{ changed: number } | void>;
}) {
  const [tree, setTree] = useState<JTag | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<NbtApplyMode>(canOnline && cid ? 'online' : 'offline');
  const [scope, setScope] = useState<'single' | 'all'>(target.pos ? 'single' : 'all');
  const [notice, setNotice] = useState<string | null>(null);
  /** 树被改过（保存按钮据此变主色 / 提示未保存） */
  const [dirty, setDirty] = useState(false);

  const positions = useMemo<[number, number, number][]>(() => {
    if (scope === 'single' && target.pos) return [target.pos];
    return target.positions.length ? target.positions : target.pos ? [target.pos] : [];
  }, [scope, target]);

  useEffect(() => {
    let alive = true;
    setTree(null);
    setError(null);
    const load = target.snbt ? api.parseSnbt(target.snbt).then((r) => r.tree as JTag) : Promise.resolve(EMPTY);
    load
      .then((t) => {
        if (alive) {
          setTree(t);
          setDirty(false);
        }
      })
      .catch((e) => {
        if (alive) {
          setError(e instanceof Error ? e.message : String(e));
          setTree(EMPTY);
          setDirty(false);
        }
      });
    return () => {
      alive = false;
    };
  }, [target.snbt, target.pos, target.id]);

  const flash = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice((prev) => (prev === msg ? null : prev)), 2600);
  };

  const snbtText = tree ? toSnbtJ(tree) : '';

  /** 复制整棵树（不需要先选中节点）。 */
  const copyAll = async () => {
    if (!tree) return;
    try {
      await navigator.clipboard.writeText(snbtText);
      flash('已复制整棵 NBT（SNBT）');
    } catch {
      window.prompt('剪贴板不可用，请手动复制：', snbtText);
    }
  };

  const save = async (payload: string | null) => {
    if (!tree) return;
    setBusy(true);
    setError(null);
    try {
      const run = mode === 'online' ? onOnlineApply : onApply;
      await run(positions, payload);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const hasNbt = target.snbt !== null && target.snbt !== '';

  return (
    <Modal
      title={hasNbt ? '编辑方块 NBT' : '给方块新增 NBT'}
      subtitle={
        <span>
          <ItemIcon id={target.id} size={18} /> {target.id}
          {target.pos ? ` · ${target.pos.join(',')}` : ''}
          {target.positions.length > 1 ? ` · 同组 ${target.positions.length} 个` : ''}
          {hasNbt ? ` · NBT ${target.snbt!.length} 字符` : ' · 无 NBT'}
        </span>
      }
      onClose={onClose}
      width={800}
      footer={
        <>
          {error ? (
            <span className="hint" style={{ color: 'var(--red)', marginRight: 'auto' }}>
              {error}
            </span>
          ) : notice ? (
            <span className="hint" style={{ color: 'var(--green, #5fd39a)', marginRight: 'auto' }}>
              {notice}
            </span>
          ) : (
            <span className="hint" style={{ marginRight: 'auto' }}>
              {mode === 'online' ? '在线：写入服务器实例（立即生效）' : '离线：写回 .mca（MCSM 模式保存后上传覆盖）'}
            </span>
          )}
          <button className="ghost" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="ghost" onClick={() => void copyAll()} disabled={busy || !tree} title="复制整棵 NBT 的 SNBT">
            复制
          </button>
          {hasNbt ? (
            <button className="ghost" onClick={() => void save(null)} disabled={busy} title="删除这些方块的 NBT">
              删除 NBT
            </button>
          ) : null}
          <button className="primary" onClick={() => void save(snbtText)} disabled={busy || !tree}>
            {dirty ? '保存（有改动）' : '保存'}
          </button>
        </>
      }
    >
      <div className="nbt-apply-bar">
        <span className="hint">保存方式</span>
        <label className={`mode-chip${mode === 'online' ? ' active' : ''}${!canOnline || !cid ? ' disabled' : ''}`}>
          <input
            type="radio"
            name="nbt-mode"
            checked={mode === 'online'}
            disabled={!canOnline || !cid}
            onChange={() => setMode('online')}
          />
          在线（实例命令，立即生效）
        </label>
        <label className={`mode-chip${mode === 'offline' ? ' active' : ''}`}>
          <input type="radio" name="nbt-mode" checked={mode === 'offline'} onChange={() => setMode('offline')} />
          离线（改 .mca，再上传）
        </label>
        {!canOnline || !cid ? <span className="hint">未连接 MCSM：只能离线改文件</span> : null}
      </div>

      <div className="nbt-apply-bar">
        <span className="hint">作用范围</span>
        <label className={`mode-chip${scope === 'single' ? ' active' : ''}`}>
          <input
            type="radio"
            name="nbt-scope"
            checked={scope === 'single'}
            disabled={!target.pos}
            onChange={() => setScope('single')}
          />
          单个坐标{target.pos ? `（${target.pos.join(',')}）` : ''}
        </label>
        <label className={`mode-chip${scope === 'all' ? ' active' : ''}`}>
          <input type="radio" name="nbt-scope" checked={scope === 'all'} onChange={() => setScope('all')} />
          全部 {target.positions.length || (target.pos ? 1 : 0)} 个
        </label>
        <span className="mono hint" style={{ marginLeft: 'auto' }}>
          {dim}
        </span>
      </div>

      <div className="block-nbt-layout">
        <div className="block-nbt-side">
          {/* 方块渲染：编辑箱子/机器 NBT 时确认改的是哪个方块 */}
          <BlockPreview id={target.id} size={150} />
          <div className="block-nbt-info">
            <div className="mono block-nbt-id">{target.id}</div>
            {target.pos ? <div className="hint mono">坐标 {target.pos.join(', ')}</div> : null}
            <div className="hint mono">{dim}</div>
            <div className="hint">
              {hasNbt ? `NBT ${target.snbt!.length} 字符` : '该方块没有 NBT'}
              {tree ? ` · ${countNodes(tree)} 个节点` : ''}
            </div>
            {dirty ? <div className="pill dirty">有未保存改动</div> : null}
          </div>
        </div>
        <div className="block-nbt-main">
          {tree ? (
            <NbtTreeEditor
              value={tree}
              onChange={(next) => {
                setTree(next);
                setDirty(true);
              }}
              label="方块 NBT"
              lockedKeys={['id', 'x', 'y', 'z']}
              maxHeight={420}
            />
          ) : (
            <div className="empty-state">解析 NBT…</div>
          )}
        </div>
      </div>
    </Modal>
  );
}
