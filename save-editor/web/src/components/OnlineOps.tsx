/**
 * 方块编辑面板：单选 / 框选 × 在线 / 离线。
 *
 * 需求原文是「清除和放置/修改NBT 按钮可以在点击后选择在线操作或者离线修改」，
 * 所以这里不再把在线/离线拆成两个面板，而是：
 *  - 顶部一个「执行方式」切换：在线（实例命令，立即生效）/ 离线（改 .mca，再上传）；
 *  - 下面单选、框选各一组动作：读取信息 / 放置(填充) / 清除 / 修改 NBT。
 *
 * 在线走原版命令（`setblock` / `fill` / `data merge block`），读方块 id 原版没有对应
 * 命令时退回 KubeJS 探针 `seprobe`；离线直接改 region 文件，走会话里已有的撤销栈。
 */
import { useState } from 'react';
import { api } from '../api';
import type { SelectionSummary } from '../types';

export type ApplyMode = 'online' | 'offline';

export interface OnlineOpsResult {
  /** 离线：直接改 .mca */
  offlineSetBlocks: (edits: { x: number; y: number; z: number; id: string }[], label: string) => Promise<void>;
  offlineFill: (box: { min: [number, number, number]; max: [number, number, number] }, id: string) => Promise<void>;
  /** 打开 NBT 页面（在线/离线在页面里再选） */
  openNbt: (positions: [number, number, number][], id: string) => void;
  /** 读取方块信息（在线用命令，离线读 .mca） */
  readInfo: (positions: [number, number, number][], mode: ApplyMode) => Promise<string | null>;
  /** 框选局部更新：只重下选区涉及的 region（在线改完方块后刷新渲染用） */
  refreshSelectionRegions: () => Promise<void>;
}

function fmt(n: number): number {
  return Math.round(n);
}

export function OnlineOps({
  cid,
  selection,
  busy,
  mode,
  onModeChange,
  actions,
  onToast,
}: {
  cid: string | null;
  selection: SelectionSummary | null;
  busy: boolean;
  mode: ApplyMode;
  onModeChange: (mode: ApplyMode) => void;
  actions: OnlineOpsResult;
  onToast: (msg: string, kind?: 'info' | 'error' | 'success') => void;
}) {
  const [block, setBlock] = useState('minecraft:stone');
  const [working, setWorking] = useState(false);
  const single = selection?.single ?? null;
  const box = selection?.boxes?.[0] ?? null;
  const online = mode === 'online';
  const disabled = busy || working || (online && !cid);

  const run = async (fn: () => Promise<void>, confirmText?: string) => {
    if (confirmText && !window.confirm(confirmText)) return;
    setWorking(true);
    try {
      await fn();
    } catch (err) {
      onToast((err as Error).message, 'error');
    } finally {
      setWorking(false);
    }
  };

  const boxDims = box
    ? `${Math.abs(box.max[0] - box.min[0]) + 1}×${Math.abs(box.max[1] - box.min[1]) + 1}×${Math.abs(box.max[2] - box.min[2]) + 1}`
    : '';

  return (
    <div className="online-ops">
      <div className="online-ops-head">
        <span className="hint">执行方式</span>
        <div className="mode-switch">
          <button
            className={`tiny${online ? ' active' : ''}`}
            onClick={() => onModeChange('online')}
            title="通过 MCSM 往实例发原版命令，立即生效（不动文件）"
          >
            在线操作
          </button>
          <button
            className={`tiny${!online ? ' active' : ''}`}
            onClick={() => onModeChange('offline')}
            title="直接改 .mca（本地/VFS 直接写；MCSM 模式保存后上传覆盖）"
          >
            离线修改
          </button>
        </div>
        <input
          className="mono"
          style={{ width: 170 }}
          value={block}
          onChange={(e) => setBlock(e.target.value)}
          placeholder="minecraft:stone"
          title="放置/填充使用的方块 id"
        />
      </div>

      <div className="online-ops-row">
        <span className="online-ops-label">单选</span>
        <button
          className="tiny"
          disabled={disabled || !single}
          title={online ? 'data get block / KubeJS 探针读服务器上的方块' : '直接从 .mca 里读这个方块'}
          onClick={() =>
            single &&
            void run(async () => {
              const text = await actions.readInfo([[single.x, single.y, single.z]], mode);
              if (text) onToast(text, 'success');
            })
          }
        >
          读取信息
        </button>
        <button
          className="tiny"
          disabled={disabled || !single}
          onClick={() =>
            single &&
            void run(
              async () => {
                if (online) {
                  await api.mcsmCommand(cid!, `setblock ${fmt(single.x)} ${fmt(single.y)} ${fmt(single.z)} ${block}`);
                  onToast(`已在线放置 ${block}`, 'success');
                } else {
                  await actions.offlineSetBlocks([{ x: fmt(single.x), y: fmt(single.y), z: fmt(single.z), id: block }], '放置方块');
                  onToast(`已离线写入 ${block}（待保存）`, 'success');
                }
              },
              `${online ? '在线' : '离线'}在 ${fmt(single.x)},${fmt(single.y)},${fmt(single.z)} 放置 ${block}？`,
            )
          }
        >
          放置
        </button>
        <button
          className="tiny"
          disabled={disabled || !single}
          onClick={() =>
            single &&
            void run(
              async () => {
                if (online) {
                  await api.mcsmCommand(cid!, `setblock ${fmt(single.x)} ${fmt(single.y)} ${fmt(single.z)} air`);
                  onToast('已在线清除', 'success');
                } else {
                  await actions.offlineSetBlocks(
                    [{ x: fmt(single.x), y: fmt(single.y), z: fmt(single.z), id: 'minecraft:air' }],
                    '清除方块',
                  );
                  onToast('已离线清除（待保存）', 'success');
                }
              },
              `${online ? '在线' : '离线'}清除 ${fmt(single.x)},${fmt(single.y)},${fmt(single.z)} 的方块？`,
            )
          }
        >
          清除
        </button>
        <button
          className="tiny"
          disabled={busy || !single}
          title="在 NBT 页面里改：页面底部可选在线（data merge block）或离线（写 .mca）"
          onClick={() => single && actions.openNbt([[single.x, single.y, single.z]], single.id)}
        >
          修改NBT
        </button>
      </div>

      <div className="online-ops-row">
        <span className="online-ops-label">框选</span>
        <button
          className="tiny"
          disabled={busy || !box}
          title="只重新下载选区涉及的 .mca（服务器上改过这几个方块后，用它更新渲染；其他区块不受影响）"
          onClick={() => void actions.refreshSelectionRegions()}
        >
          更新渲染
        </button>
        <button
          className="tiny"
          disabled={disabled || !box}
          title={online ? '原版没有「统计整块区域」的命令：读最小角 + 用 fill 校验' : '直接扫描 .mca 里该区域的方块'}
          onClick={() =>
            box &&
            void run(async () => {
              const text = await actions.readInfo([[box.min[0], box.min[1], box.min[2]]], mode);
              if (text) onToast(text, 'success');
            })
          }
        >
          读取信息
        </button>
        <button
          className="tiny"
          disabled={disabled || !box}
          onClick={() =>
            box &&
            void run(
              async () => {
                if (online) {
                  await api.mcsmCommand(
                    cid!,
                    `fill ${fmt(box.min[0])} ${fmt(box.min[1])} ${fmt(box.min[2])} ${fmt(box.max[0])} ${fmt(box.max[1])} ${fmt(box.max[2])} ${block}`,
                  );
                  onToast(`已在线填充 ${boxDims}`, 'success');
                } else {
                  await actions.offlineFill(box, block);
                  onToast(`已离线填充 ${boxDims}（待保存）`, 'success');
                }
              },
              `${online ? '在线' : '离线'}用 ${block} 填充 ${boxDims}？`,
            )
          }
        >
          填充
        </button>
        <button
          className="tiny"
          disabled={disabled || !box}
          onClick={() =>
            box &&
            void run(
              async () => {
                if (online) {
                  await api.mcsmCommand(
                    cid!,
                    `fill ${fmt(box.min[0])} ${fmt(box.min[1])} ${fmt(box.min[2])} ${fmt(box.max[0])} ${fmt(box.max[1])} ${fmt(box.max[2])} air`,
                  );
                  onToast('已在线清空框选区域', 'success');
                } else {
                  await actions.offlineFill(box, 'minecraft:air');
                  onToast('已离线清空框选区域（待保存）', 'success');
                }
              },
              `${online ? '在线' : '离线'}清空 ${boxDims} 区域？`,
            )
          }
        >
          清除
        </button>
        <button
          className="tiny"
          disabled={busy || !box}
          title="在 NBT 页面里给框选区域内的方块批量写 NBT（在线 data merge / 离线写 .mca）"
          onClick={() => {
            if (!box) return;
            const positions: [number, number, number][] = [];
            for (let y = box.min[1]; y <= box.max[1] && positions.length < 4000; y++) {
              for (let z = box.min[2]; z <= box.max[2] && positions.length < 4000; z++) {
                for (let x = box.min[0]; x <= box.max[0] && positions.length < 4000; x++) positions.push([x, y, z]);
              }
            }
            actions.openNbt(positions, selection?.items[0]?.id ?? block);
          }}
        >
          修改NBT
        </button>
      </div>

      {online && !cid ? <div className="hint">未连接 MCSM：在线操作不可用，请切到「离线修改」</div> : null}
      {!online ? (
        <div className="hint">
          离线修改只改内存里的会话，点底部「保存」才会写回
          {cid ? '（MCSM 模式会先备份再上传覆盖）' : ''}
        </div>
      ) : null}
    </div>
  );
}
