/** 容器列表（按类型/物品搜索，支持限定当前区块）。 */
import type { ContainerRecord } from '../types';
import { ItemIcon } from './ItemIcon';

export function ContainerList({
  containers,
  selectedKey,
  onSelect,
  chunkFilter,
  onClearChunk,
  query,
  onQuery,
}: {
  containers: ContainerRecord[];
  selectedKey: string | null;
  onSelect: (c: ContainerRecord) => void;
  chunkFilter: { cx: number; cz: number } | null;
  onClearChunk: () => void;
  query: string;
  onQuery: (q: string) => void;
}) {
  return (
    <>
      <div className="filters">
        <input
          type="text"
          placeholder="搜索容器类型 / 物品 id / 自定义名…"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
        />
        {chunkFilter ? (
          <button className="tiny" onClick={onClearChunk} title="显示整个 region">
            区块 {chunkFilter.cx},{chunkFilter.cz} ✕
          </button>
        ) : null}
      </div>
      <div className="scroll" style={{ flex: 1 }}>
        {containers.length === 0 ? (
          <div className="empty-state">
            {query ? '没有匹配的容器' : '该范围还没有扫描到容器'}
            <br />
            <span style={{ fontSize: 11.5 }}>试试右上角「扫描本 region」或「扫描整维度」</span>
          </div>
        ) : (
          containers.map((c) => (
            <div
              key={c.key}
              className={`container-row ${selectedKey === c.key ? 'active' : ''}`}
              onClick={() => onSelect(c)}
            >
              <div className="primary-line">
                <div className="title">
                  <b>{c.customName || c.label}</b>
                  <span className="pos">
                    {c.pos[0]},{c.pos[1]},{c.pos[2]}
                  </span>
                  {c.kind === 'entity' ? <span className="badge">实体</span> : null}
                  {!c.known ? <span className="badge" title="槽位数由 Items 最大槽位推断">未知槽位</span> : null}
                  <span className="badge">{c.slots} 格</span>
                  <span className="badge">{c.itemCount} 件</span>
                </div>
                <div className="preview">
                  {c.preview.length === 0 ? (
                    <span className="hint">空容器</span>
                  ) : (
                    c.preview.map((p) => (
                      <span className="mini-icon" key={p.slot} title={`${p.name ?? p.id} ×${p.count}`}>
                        <ItemIcon id={p.id} size={16} />
                        {p.count > 1 ? <span>×{p.count}</span> : null}
                      </span>
                    ))
                  )}
                </div>
              </div>
              {c.dirty ? <span className="dirty-dot" title="已修改" /> : null}
            </div>
          ))
        )}
      </div>
    </>
  );
}
