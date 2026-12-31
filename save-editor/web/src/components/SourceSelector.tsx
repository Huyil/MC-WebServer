/**
 * 存档来源选择器：本地文件夹 / 多台 MCSM 服务器实例统一入口。
 *
 * MCSM 实例按「连接的服务器地址」分栏（每个面板地址一个 optgroup），
 * 同服务器下若出现同名实例会自动附加消歧后缀；选中即切换实例与读写路径。
 */
import { useMemo } from 'react';
import type { SavedSource } from '../state/session-store';
import { formatServerGroupLabel, groupSourcesByServer } from '../state/source-model';

export const ADD_LOCAL = '__add-local__';
export const ADD_MCSM = '__add-mcsm__';
export const REMOVE_CURRENT = '__remove-current__';

export function SourceSelector({
  sources,
  currentId,
  busy,
  onSelect,
  onAddLocal,
  onAddMcsm,
  onForget,
}: {
  sources: SavedSource[];
  currentId: string | null;
  busy: string | null;
  onSelect: (source: SavedSource) => void;
  onAddLocal: () => void;
  onAddMcsm: () => void;
  onForget: (id: string) => void;
}) {
  const { local, serverGroups } = useMemo(() => groupSourcesByServer(sources), [sources]);
  const current = sources.find((s) => s.id === currentId) ?? null;
  const mcsmCount = serverGroups.reduce((sum, g) => sum + g.items.length, 0);

  return (
    <div className="sources" title="按服务器地址分栏切换存档来源">
      <div className="sources-row">
        <label className="hint" htmlFor="source-select">
          来源
        </label>
        <select
          id="source-select"
          className="source-select"
          value={current ? current.id : ''}
          disabled={!!busy}
          onChange={(e) => {
            const value = e.target.value;
            if (value === ADD_LOCAL) {
              onAddLocal();
              return;
            }
            if (value === ADD_MCSM) {
              onAddMcsm();
              return;
            }
            if (value === REMOVE_CURRENT) {
              if (current) onForget(current.id);
              return;
            }
            const hit = sources.find((s) => s.id === value);
            if (hit) onSelect(hit);
          }}
        >
          {!current ? <option value="">选择存档来源…</option> : null}
          {local.length ? (
            <optgroup label="本地文件夹">
              {local.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </optgroup>
          ) : null}
          {serverGroups.map((group) => (
            <optgroup key={group.base} label={group.label}>
              {group.items.map(({ source, displayLabel }) => (
                <option key={source.id} value={source.id}>
                  {displayLabel}
                </option>
              ))}
            </optgroup>
          ))}
          <optgroup label="新增来源">
            <option value={ADD_LOCAL}>＋ 本地文件夹…</option>
            <option value={ADD_MCSM}>＋ 连接 MCSM 服务器…</option>
          </optgroup>
          {current ? (
            <optgroup label="管理当前来源">
              <option value={REMOVE_CURRENT}>✕ 移除「{current.label}」…</option>
            </optgroup>
          ) : null}
        </select>
      </div>
      <div className="sources-meta">
        {current ? (
          <span
            className="pill source-host-pill"
            title={
              current.kind === 'local'
                ? '浏览器直读写，存档不上传'
                : `${current.base ?? ''} · 实例 ${current.instanceUuid ?? ''} · ${current.worldPath ?? ''}`
            }
          >
            {current.kind === 'local' ? '本地 · 不上传' : formatServerGroupLabel(current.base ?? '').replace(/^MCSM · /, '')}
          </span>
        ) : null}
        <span className="hint sources-kinds">
          {local.length || mcsmCount
            ? [local.length ? `${local.length} 本地` : '', mcsmCount ? `${serverGroups.length} 服务器 · ${mcsmCount} 实例` : '']
                .filter(Boolean)
                .join(' / ')
            : '本地文件夹 或 MCSM 服务器'}
        </span>
      </div>
    </div>
  );
}
