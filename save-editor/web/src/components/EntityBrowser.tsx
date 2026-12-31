/**
 * `entities/` 浏览器：按维度列出实体 region 文件，点一个就解析出实体统计。
 *
 * 需求里明确要求覆盖 `entities/`。它是和 `region/` 同一套 Anvil 格式的实体文件，
 * 之前只有「掉落物」用到（而且只认 `minecraft:item`）。这里覆盖**全部实体类型**：
 * 按 id 汇总数量、列出样本坐标、一键跳到地图/3D。
 */
import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { Modal } from './Modal';
import { ItemIcon } from './ItemIcon';
import type { DimensionInfo } from '../types';

interface EntityManifestEntry {
  name: string;
  rx: number;
  rz: number;
  bytes: number;
  mtimeMs: number | null;
}

interface EntityRegionView {
  dim: string;
  region: string;
  exists: boolean;
  relPath: string | null;
  bytes: number;
  chunks: number;
  total: number;
  kinds: { id: string; count: number }[];
  sample: { id: string; pos: [number, number, number]; uuid: string; name: string | null; passengers: number }[];
  truncated: boolean;
  ms: number;
  error?: string;
}

function fmtBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${n} B`;
}

export function EntityBrowser({
  worldId,
  dims,
  dim,
  onClose,
  onJump,
}: {
  worldId: string;
  dims: DimensionInfo[];
  dim: string | null;
  onClose: () => void;
  onJump: (t: { dim: string; x: number; y: number; z: number; mode: 'map' | '3d' }) => void;
}) {
  const [currentDim, setCurrentDim] = useState(dim ?? dims[0]?.id ?? 'minecraft:overworld');
  const [files, setFiles] = useState<EntityManifestEntry[]>([]);
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [view, setView] = useState<EntityRegionView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setBusy('列 entities/ 目录…');
    // 切维度必须先清空旧文件/旧解析结果：否则新维度还没回来时，
    // 界面上显示的是上一个维度的实体（看起来像「切了没反应」）。
    setFiles([]);
    setSelected(null);
    setView(null);
    setError(null);
    api
      .entityManifest(worldId, currentDim)
      .then((res) => {
        if (!alive) return;
        setFiles(res.tiles);
        // 自动选最大的那个：空文件（8KB 头）没什么可看的
        const biggest = [...res.tiles].sort((a, b) => b.bytes - a.bytes)[0];
        if (biggest) void pick(biggest.name);
      })
      .catch((err) => alive && setError((err as Error).message))
      .finally(() => alive && setBusy(null));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [worldId, currentDim]);

  const pick = async (name: string) => {
    setSelected(name);
    setView(null);
    setBusy(`解析 ${name}…`);
    setError(null);
    try {
      const res = (await api.entities(worldId, currentDim, name, 200)) as EntityRegionView;
      setView(res);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const list = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const out = q ? files.filter((f) => f.name.toLowerCase().includes(q)) : files.slice();
    // 有内容（>8KB）的排前面，再按大小降序
    out.sort((a, b) => b.bytes - a.bytes);
    return out;
  }, [files, filter]);

  const nonEmpty = files.filter((f) => f.bytes > 8192).length;

  return (
    <Modal
      title="entities/ 实体浏览"
      subtitle={
        <span>
          {currentDim} · {files.length} 个实体文件（{nonEmpty} 个有内容）
        </span>
      }
      onClose={onClose}
      width={980}
      footer={
        <>
          <span className="hint" style={{ marginRight: 'auto' }}>
            {busy ?? (view ? `${view.total} 个实体 · ${view.kinds.length} 种 · ${view.ms}ms` : '选一个文件')}
          </span>
          <button className="ghost" onClick={onClose}>
            关闭
          </button>
        </>
      }
    >
      <div className="entity-browser">
        <div className="entity-side">
          <select value={currentDim} onChange={(e) => setCurrentDim(e.target.value)} style={{ width: '100%', marginBottom: 6 }}>
            {dims.map((d) => (
              <option key={d.id} value={d.id}>
                {d.label !== d.id ? d.label : d.id.split(':')[1] ?? d.id}
              </option>
            ))}
          </select>
          {!dims.some((d) => d.id === currentDim) ? (
            <div className="hint" style={{ color: 'var(--red)', marginBottom: 6 }}>
              当前维度不在列表里（存档没有这个维度的 region 目录）
            </div>
          ) : null}
          <input
            type="text"
            placeholder="筛选 r.X.Z.mca…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            style={{ width: '100%', marginBottom: 6 }}
          />
          <div className="entity-file-list">
            {list.map((f) => (
              <button
                key={f.name}
                className={`entity-file${selected === f.name ? ' active' : ''}${f.bytes > 8192 ? '' : ' empty'}`}
                onClick={() => void pick(f.name)}
                title={`${f.name} · ${fmtBytes(f.bytes)}${f.bytes > 8192 ? '' : '（空文件）'}`}
              >
                <span className="mono">{f.name}</span>
                <span className="mono hint">{fmtBytes(f.bytes)}</span>
              </button>
            ))}
            {list.length === 0 && !busy ? (
              <div className="empty-state">
                该维度没有 entities/ 文件
                <br />
                <span style={{ fontSize: 11 }}>
                  1.17+ 的实体在 <code>entities/</code>；这个维度可能没生成过实体，或是 1.16 及更早（实体混在 region/ 里）
                </span>
              </div>
            ) : null}
          </div>
        </div>

        <div className="entity-main">
          {error ? <div className="toast error inline">{error}</div> : null}
          {!view ? (
            <div className="empty-state">{busy ?? '选一个实体文件'}</div>
          ) : (
            <>
              <div className="entity-head">
                <span className="mono">{view.relPath ?? view.region}</span>
                <span className="hint">
                  {view.chunks} 个区块 · {view.total} 个实体 · {fmtBytes(view.bytes)}
                </span>
              </div>
              <div className="entity-kinds">
                {view.kinds.slice(0, 40).map((k) => (
                  <span key={k.id} className="entity-kind" title={k.id}>
                    <ItemIcon id={k.id} size={16} />
                    <span className="mono">{k.id.split(':')[1] ?? k.id}</span>
                    <b>{k.count}</b>
                  </span>
                ))}
                {view.kinds.length === 0 ? <span className="hint">这个文件里没有实体</span> : null}
              </div>
              <div className="entity-rows">
                {view.sample.map((e, i) => (
                  <div
                    key={`${e.uuid || i}`}
                    className="entity-row"
                    onClick={() => onJump({ dim: currentDim, x: e.pos[0], y: e.pos[1], z: e.pos[2], mode: '3d' })}
                    title="点击在 3D 里看向这个实体"
                  >
                    <ItemIcon id={e.id} size={18} />
                    <span className="entity-id mono">{e.id}</span>
                    {e.name ? <span className="hint">{e.name}</span> : null}
                    {e.passengers ? <span className="badge">骑乘 {e.passengers}</span> : null}
                    <span className="mono hint" style={{ marginLeft: 'auto' }}>
                      {e.pos.join(',')}
                    </span>
                  </div>
                ))}
                {view.truncated ? (
                  <div className="hint" style={{ padding: '4px 8px' }}>
                    只显示前 {view.sample.length} 个（共 {view.total} 个）
                  </div>
                ) : null}
              </div>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
