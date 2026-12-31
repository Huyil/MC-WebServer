/**
 * 玩家数据浏览/编辑对话框。
 *
 * 左侧玩家列表（从 `usercache.json` 取名字），右侧是 PlayerEditor。
 * 与容器编辑同一套「草稿 → 保存」模型：改动先留在本地，点保存才写盘
 * （写回前自动留 `.dat_bak`，写后回读校验）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { Modal } from './Modal';
import { ItemIcon } from './ItemIcon';
import { PlayerEditor, type PlayerDetailView } from './PlayerEditor';
import { itemTooltipProps } from './ItemTooltip';

interface PlayerSummary {
  uuid: string;
  name: string | null;
  inventoryCount: number;
  enderCount: number;
  health: number | null;
  xpLevel: number | null;
  gameType: number | null;
  pos: [number, number, number] | null;
  dimension: string | null;
  bytes: number;
  mtimeMs: number | null;
  hasOld: boolean;
}

export function PlayerDialog({
  worldId,
  cid,
  onClose,
  onJump,
  onToast,
}: {
  worldId: string;
  /** MCSM 连接 id（远程模式）：支持查在线状态与在线命令修改 */
  cid?: string | null;
  onClose: () => void;
  onJump?: (t: { dim: string; x: number; y: number; z: number; mode: 'map' | '3d' }) => void;
  onToast: (msg: string, kind?: 'info' | 'error' | 'success') => void;
}) {
  const [list, setList] = useState<PlayerSummary[]>([]);
  const [nameSources, setNameSources] = useState<string[]>([]);
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<PlayerDetailView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const openSeq = useRef(0);

  const open = useCallback(
    async (uuid: string) => {
      const seq = ++openSeq.current;
      setSelected(uuid);
      // 切玩家时不先清空 detail，避免面板闪白和高度塌陷
      setBusy('读取玩家数据…');
      setError(null);
      try {
        const res = await api.player(worldId, uuid);
        if (openSeq.current !== seq) return;
        setDetail(res);
      } catch (err) {
        if (openSeq.current === seq) setError((err as Error).message);
      } finally {
        if (openSeq.current === seq) setBusy(null);
      }
    },
    [worldId],
  );

  const loadList = useCallback(
    async (autoSelect = false) => {
      setBusy('读取玩家列表与 usernamecache.json…');
      setError(null);
      try {
        const res = await api.players(worldId);
        const players = (res.players as unknown as PlayerSummary[]).slice();
        players.sort((a, b) => (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0) || (a.name ?? a.uuid).localeCompare(b.name ?? b.uuid));
        setList(players);
        setNameSources(res.nameSources ?? []);
        if (autoSelect && players[0]) void open(players[0].uuid);
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setBusy(null);
      }
    },
    [worldId, open],
  );

  useEffect(() => {
    void loadList(true);
  }, [loadList]);

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return list;
    return list.filter((p) => (p.name ?? '').toLowerCase().includes(q) || p.uuid.toLowerCase().includes(q));
  }, [list, filter]);

  return (
    <Modal
      title="玩家数据"
      subtitle={
        <span>
          {list.length} 个玩家 · 背包 / 末影箱 / 饰品 / 完整 NBT（支持物品图标渲染与在线/离线双模式）
          {nameSources.length ? ` · 姓名来源：${nameSources.join('、')}` : ''}
        </span>
      }
      onClose={onClose}
      width={1240}
      footer={
        <>
          <span className="hint" style={{ marginRight: 'auto' }}>
            {busy ?? (detail ? `${detail.name ?? detail.uuid.slice(0, 8)} · ${detail.uuid} · ${detail.inventoryCount} 件物品` : '选一个玩家')}
          </span>
          <button className="ghost" onClick={() => void loadList(false)} disabled={!!busy}>
            刷新列表
          </button>
          <button className="ghost" onClick={onClose}>
            关闭
          </button>
        </>
      }
    >
      <div className="player-dialog">
        <div className="player-list">
          <input
            type="text"
            placeholder="筛选玩家名 / UUID…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            style={{ width: '100%', marginBottom: 6 }}
          />
          <div className="player-list-body">
            {filtered.map((p) => (
              <button
                key={p.uuid}
                className={`player-row${selected === p.uuid ? ' active' : ''}`}
                onClick={() => void open(p.uuid)}
                title={`${p.name ?? '(未命名)'}\nUUID: ${p.uuid}\n背包 ${p.inventoryCount} 件 · 末影箱 ${p.enderCount} 件`}
              >
                <div className="player-row-top">
                  <span className="player-row-name">{p.name ?? p.uuid.slice(0, 8)}</span>
                  <span className="hint mono">{p.inventoryCount} 件</span>
                </div>
                <div className="player-row-uuid mono hint">
                  {p.uuid}
                  {p.hasOld ? ' · 旧档' : ''}
                </div>
              </button>
            ))}
            {filtered.length === 0 && !busy ? <div className="empty-state">这个存档没有 playerdata</div> : null}
          </div>
        </div>
        <div className={`player-main${busy && detail ? ' is-loading' : ''}`}>
          {error ? <div className="toast error inline" style={{ marginBottom: 8 }}>{error}</div> : null}
          {detail ? (
            <PlayerEditor
              worldId={worldId}
              detail={detail}
              busy={!!busy}
              cid={cid}
              onJump={onJump}
              onToast={onToast}
              onSaved={() => {
                void loadList(false);
                if (selected) void open(selected);
              }}
            />
          ) : (
            <div className="empty-state">{busy ?? '选一个玩家'}</div>
          )}
        </div>
      </div>
    </Modal>
  );
}

/** 列表行里的小物品预览（复用 tooltip）。 */
export function PlayerItemStrip({ items }: { items: { slot: number; id: string; count: number; dataSnbt?: string | null }[] }) {
  return (
    <span className="player-item-strip">
      {items.slice(0, 6).map((i) => (
        <span key={i.slot} {...itemTooltipProps({ id: i.id, count: i.count, dataSnbt: i.dataSnbt })}>
          <ItemIcon id={i.id} size={16} />
        </span>
      ))}
    </span>
  );
}
