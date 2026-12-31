/**
 * FTB Chunks 队伍领地 → 快速跳转。
 *
 * 只读：从 `<world>/ftbchunks/*.snbt` 拿每个队伍的认领区块坐标，
 * 点一块就跳到该区块中心（地图或 3D）；队伍名/颜色从 `ftbteams/` 读。
 *
 * 坐标只是「区块」：地图定位自动切到对应 r.X.Z.mca；
 * 3D 的 Y 用世界出生点高度，进去后还能在 3D 里再调。
 */
import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { Modal } from './Modal';
import type { DimensionInfo, TeamChunkClaim, TeamChunksTeam, TeamChunksView } from '../types';
import { ClusterShape, clusterCells } from './cluster-shape';

const TYPE_LABEL: Record<TeamChunksTeam['type'], string> = {
  player: '个人',
  party: '队伍',
  server: '服务器',
  unknown: '未知',
};

function dimRank(id: string): number {
  if (id === 'minecraft:overworld') return 0;
  if (id === 'minecraft:the_nether') return 1;
  if (id === 'minecraft:the_end') return 2;
  return 3;
}

function regionOf(cx: number, cz: number): string {
  return `r.${Math.floor(cx / 32)}.${Math.floor(cz / 32)}.mca`;
}

export function TeamChunksDialog({
  worldId,
  dims,
  spawnY,
  initialTeamId,
  onClose,
  onJump,
}: {
  worldId: string;
  dims: DimensionInfo[];
  spawnY: number;
  initialTeamId?: string | null;
  onClose: () => void;
  onJump: (t: { dim: string; x: number; y: number; z: number; mode: 'map' | '3d' }) => void;
}) {
  const [view, setView] = useState<TeamChunksView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [teamId, setTeamId] = useState<string | null>(null);
  const [mode, setMode] = useState<'map' | '3d'>('map');
  const [filter, setFilter] = useState('');

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    api
      .teamChunks(worldId)
      .then((v) => {
        if (!alive) return;
        setView(v);
        setTeamId((initialTeamId && v.teams.some((t) => t.id === initialTeamId) ? initialTeamId : v.teams[0]?.id) ?? null);
      })
      .catch((err) => {
        if (alive) setError((err as Error).message);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [worldId]);

  const knownDims = useMemo(() => new Set(dims.map((d) => d.id)), [dims]);

  const teams = useMemo(() => {
    if (!view) return [];
    const q = filter.trim().toLowerCase();
    if (!q) return view.teams;
    return view.teams.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.id.toLowerCase().includes(q) ||
        t.members.some((m) => (m.name ?? '').toLowerCase().includes(q) || m.id.toLowerCase().includes(q)),
    );
  }, [view, filter]);

  const team = teams.find((t) => t.id === teamId) ?? teams[0] ?? null;

  /**
   * 相邻的领地合并成一块（4 邻接连通），一块里只要**有**强加载区块就整块加边框；
   * 不再单独列强加载，也不要求整块都是强加载。
   */
  const groups = useMemo(() => {
    if (!team) return [];
    const byDim = new Map<string, TeamChunkClaim[]>();
    for (const c of team.claims) {
      const arr = byDim.get(c.dim);
      if (arr) arr.push(c);
      else byDim.set(c.dim, [c]);
    }
    return [...byDim.entries()]
      .map(([dim, claims]) => ({
        dim,
        clusters: clusterCells(claims, (c) => [c.cx, c.cz] as const)
          .map((cluster) => {
            const forced = cluster.items.filter((c) => c.forceLoaded).length;
            // 代表点：离包围盒中心最近的区块（点一下跳这里）
            const mx = (cluster.minX + cluster.maxX) / 2;
            const mz = (cluster.minZ + cluster.maxZ) / 2;
            let best = cluster.items[0];
            let bestD = Infinity;
            for (const c of cluster.items) {
              const d = Math.abs(c.cx - mx) + Math.abs(c.cz - mz);
              if (d < bestD) {
                bestD = d;
                best = c;
              }
            }
            return { cluster, forced, best };
          })
          .sort((a, b) => b.cluster.items.length - a.cluster.items.length),
      }))
      .sort((a, b) => dimRank(a.dim) - dimRank(b.dim) || a.dim.localeCompare(b.dim));
  }, [team]);

  const jump = (claim: TeamChunkClaim) => {
    onJump({ dim: claim.dim, x: claim.x, y: spawnY, z: claim.z, mode });
    onClose();
  };

  const dimName = (id: string) => dims.find((d) => d.id === id)?.label || id;

  return (
    <Modal
      title="队伍区块（FTB Chunks）"
      subtitle="存档里的团队领地，点一块直接跳到该区块；只读，不会改存档"
      onClose={onClose}
      width={940}
      footer={
        <>
          <span className="hint" style={{ marginRight: 'auto' }}>
            3D 定位的 Y 用出生点高度 {spawnY}；进 3D 后可再调
          </span>
          <div className="view-tabs">
            <button className={mode === 'map' ? 'active' : ''} onClick={() => setMode('map')}>
              地图
            </button>
            <button className={mode === '3d' ? 'active' : ''} onClick={() => setMode('3d')}>
              3D
            </button>
          </div>
          <button className="ghost" onClick={onClose}>
            关闭
          </button>
        </>
      }
    >
      {loading ? <div className="empty-state">读取 ftbchunks/*.snbt…</div> : null}
      {error ? <div className="empty-state">读取失败：{error}</div> : null}

      {!loading && !error && view && !view.available ? (
        <div className="empty-state">
          <b>没有可跳转的领地</b>
          <div className="hint" style={{ marginTop: 6 }}>{view.reason ?? 'ftbchunks 里没有数据'}</div>
          {view.dir ? <div className="hint mono" style={{ marginTop: 4 }}>{view.dir}</div> : null}
        </div>
      ) : null}

      {!loading && !error && view && view.available ? (
        <div className="tcd">
          <div className="tcd-summary">
            <span className="pill good">共 {view.total} 块领地</span>
            <span className="pill">{view.teams.length} 支队伍</span>
            {view.warnings.length > 0 ? <span className="pill warn">{view.warnings.length} 个文件读取失败</span> : null}
            <span className="hint mono" style={{ marginLeft: 'auto' }}>{view.dir}</span>
          </div>

          <div className="tcd-body">
            <div className="tcd-teams">
              <input
                className="tcd-filter"
                placeholder="筛选队伍名 / UUID…"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
              <div className="tcd-team-list">
                {teams.map((t) => (
                  <button
                    key={t.id}
                    className={`tcd-team ${t.id === team?.id ? 'active' : ''}`}
                    onClick={() => setTeamId(t.id)}
                    title={
                      `${t.name}（${t.id}）· ${TYPE_LABEL[t.type]}` +
                      (t.members.length ? `\n成员：${t.members.map((m) => `${m.name ?? m.id.slice(0, 8)}（${m.rank}）`).join('、')}` : '')
                    }
                  >
                    <span className="tcd-dot" style={{ background: t.color ?? '#5b6472' }} />
                    <span className="tcd-team-name">{t.name}</span>
                    <span className="count">{t.claims.length}</span>
                  </button>
                ))}
                {teams.length === 0 ? <div className="hint" style={{ padding: '6px 4px' }}>没有匹配的队伍</div> : null}
              </div>
            </div>

            <div className="tcd-detail">
              {team ? (
                <>
                  <div className="tcd-team-head">
                    <span className="tcd-dot" style={{ background: team.color ?? '#5b6472' }} />
                    <b>{team.name}</b>
                    <span className="hint">
                      {TYPE_LABEL[team.type]} · {team.claims.length} / {team.maxChunks || '?'} 块
                      {team.claims.some((c) => c.forceLoaded)
                        ? ` · 强制加载 ${team.claims.filter((c) => c.forceLoaded).length}（含强加载的块加红框）`
                        : ''}
                    </span>
                  </div>
                  {team.members.length ? (
                    <div className="tcd-members">
                      <span className="hint">成员</span>
                      {team.members.map((m) => (
                        <span key={m.id} className={`tcd-member ${m.rank === 'owner' ? 'owner' : ''}`} title={m.id}>
                          {m.name ?? m.id.slice(0, 8)}
                          <span className="tcd-member-rank">{m.rank}</span>
                        </span>
                      ))}
                    </div>
                  ) : (
                    <div className="hint" style={{ fontSize: 11 }}>
                      没有读到成员信息（ftbteams 里没有 ranks/player_name）
                    </div>
                  )}

                  {groups.length === 0 ? (
                    <div className="empty-state">这支队伍没有领地</div>
                  ) : (
                    groups.map((g) => (
                      <div className="tcd-group" key={g.dim}>
                        <div className="tcd-group-head">
                          <span className="tcd-dim">{dimName(g.dim)}</span>
                          <span className="hint mono">{g.dim}</span>
                          {!knownDims.has(g.dim) ? (
                            <span className="pill warn" title="存档里没有这个维度的 region 目录，跳转会失败">
                              维度不在存档
                            </span>
                          ) : null}
                          <span className="count" style={{ marginLeft: 'auto' }}>
                            {g.clusters.length} 块 · {g.clusters.reduce((n, c) => n + c.cluster.items.length, 0)} 区块
                          </span>
                        </div>
                        <div className="tcd-clusters">
                          {g.clusters.map(({ cluster, forced, best }) => {
                            const single = cluster.items.length === 1;
                            const span = single
                              ? `区块 ${cluster.minX}, ${cluster.minZ}`
                              : `${cluster.minX},${cluster.minZ} ~ ${cluster.maxX},${cluster.maxZ}`;
                            return (
                              <button
                                key={`${g.dim}|${cluster.minX},${cluster.minZ}|${cluster.items.length}`}
                                className={`tcd-cluster${forced ? ' has-force' : ''}`}
                                style={team.color ? { borderColor: `${team.color}cc` } : undefined}
                                onClick={() => jump(best)}
                                title={
                                  `${span}\n${cluster.items.length} 个区块` +
                                  (forced ? ` · 其中 ${forced} 个强制加载` : '') +
                                  `\n区域 ${regionOf(best.cx, best.cz)}\n点击跳到这一块的中心`
                                }
                              >
                                <ClusterShape cluster={cluster} className="tcd-shape" />
                                <span className="mono tcd-cluster-name">{span}</span>
                                <span className="hint">
                                  {cluster.items.length} 块{forced ? ` · 强加载 ${forced}` : ''}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ))
                  )}
                </>
              ) : (
                <div className="empty-state">选择左侧队伍查看领地信息</div>
              )}
            </div>
          </div>

          {view.warnings.length > 0 ? (
            <details className="tcd-warnings">
              <summary>{view.warnings.length} 个文件读取失败</summary>
              <ul>
                {view.warnings.slice(0, 20).map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      ) : null}
    </Modal>
  );
}
