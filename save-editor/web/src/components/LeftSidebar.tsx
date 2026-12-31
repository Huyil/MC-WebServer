/**
 * 左栏：上半维度、下半 FTB Chunks 队伍 + MCA 列表。
 *
 * 队伍/MCA 都是“清单”，点击队伍打开详细领地图，点击 MCA 直接切 region；
 * MCA 列表按连通块自动拼接，并叠加渲染 FTB 队伍的「已圈地（绿）」与「强制加载（红）」区块。
 */
import { useMemo, useState } from 'react';
import type { DimensionInfo, RegionInfo, TeamChunksView } from '../types';
import { CELL_KEY, ClusterShape, clusterCells, type CellCluster } from './cluster-shape';

function fmtSize(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KiB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GiB`;
}
function fmtTime(ms?: number | null): string {
  if (!ms) return '—';
  return new Date(ms).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

type RegionCluster = CellCluster<RegionInfo> & { key: string; bytes: number };

/** MCA 自动拼接半径（曼哈顿距离 <= 3 合并，间隔 > 3 才分开；不强行切分连续文件）。 */
const REGION_CLUSTER_RADIUS = 3;

/** 相邻/相近的 .mca 合成一块（共享 clusterCells），按体积排序。 */
function clusterRegions(regions: RegionInfo[]): RegionCluster[] {
  return clusterCells(regions, (r) => [r.rx, r.rz] as const, { radius: REGION_CLUSTER_RADIUS, metric: 'manhattan' })
    .map((cluster) => ({
      ...cluster,
      key: `${cluster.minX},${cluster.minZ}:${cluster.items.length}`,
      bytes: cluster.items.reduce((n, r) => n + r.sizeBytes, 0),
    }))
    .sort((a, b) => b.bytes - a.bytes);
}

export function LeftSidebar({
  dims,
  dim,
  onDim,
  regions,
  regionName,
  onPickRegion,
  onFitCluster,
  teamView,
  teamLoading = false,
  teamError = null,
  onRetryTeams,
  onOpenTeams,
  onOpenTeam,
  busy,
}: {
  dims: DimensionInfo[];
  dim: string | null;
  onDim: (id: string) => void;
  regions: RegionInfo[];
  regionName: string | null;
  onPickRegion: (name: string) => void;
  /** 点「合并后的区块组」：把这一组装进地图画面 */
  onFitCluster: (names: string[]) => void;
  teamView: TeamChunksView | null;
  teamLoading?: boolean;
  teamError?: string | null;
  onRetryTeams?: () => void;
  onOpenTeams: () => void;
  onOpenTeam: (id: string) => void;
  busy: boolean;
}) {
  const [teamFilter, setTeamFilter] = useState('');
  const [teamOnlyForce, setTeamOnlyForce] = useState(false);
  const [mcaFilter, setMcaFilter] = useState('');
  const [mcaSort, setMcaSort] = useState<'size' | 'name' | 'mtime'>('size');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const teams = useMemo(() => {
    const q = teamFilter.trim().toLowerCase();
    const list = (teamView?.teams ?? []).filter(
      (t) =>
        !q ||
        t.name.toLowerCase().includes(q) ||
        t.id.toLowerCase().includes(q) ||
        t.members.some((m) => (m.name ?? '').toLowerCase().includes(q) || m.id.toLowerCase().includes(q)),
    );
    if (teamOnlyForce) return list.filter((t) => t.claims.some((c) => c.forceLoaded));
    return list;
  }, [teamView, teamFilter, teamOnlyForce]);

  const clusters = useMemo(() => clusterRegions(regions), [regions]);

  /** 当前维度下每个 region 的 FTB 圈地 / 强加载统计（支持后到达的 teamView 实时重算） */
  const regionClaims = useMemo(() => {
    const claimed = new Set<number>();
    const forced = new Set<number>();
    const counts = new Map<number, { claimed: number; forced: number }>();
    if (!dim || !teamView?.teams?.length) return { claimed, forced, counts };
    for (const team of teamView.teams) {
      for (const claim of team.claims) {
        if (claim.dim !== dim) continue;
        const rx = Math.floor(claim.cx / 32);
        const rz = Math.floor(claim.cz / 32);
        const key = rx * CELL_KEY + rz;
        claimed.add(key);
        if (claim.forceLoaded) forced.add(key);
        const cur = counts.get(key) ?? { claimed: 0, forced: 0 };
        cur.claimed += 1;
        if (claim.forceLoaded) cur.forced += 1;
        counts.set(key, cur);
      }
    }
    return { claimed, forced, counts };
  }, [teamView, dim]);

  const mcaList = useMemo(() => {
    const q = mcaFilter.trim().toLowerCase();
    const list = q ? regions.filter((r) => r.name.toLowerCase().includes(q)) : regions.slice();
    if (mcaSort === 'size') list.sort((a, b) => b.sizeBytes - a.sizeBytes);
    else if (mcaSort === 'mtime') list.sort((a, b) => (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0));
    else list.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    return list;
  }, [regions, mcaFilter, mcaSort]);

  const renderMcaRow = (r: RegionInfo) => {
    const st = regionClaims.counts.get(r.rx * CELL_KEY + r.rz);
    const cls = [
      'mca-row',
      regionName === r.name ? 'active' : '',
      st?.forced ? 'has-force' : st?.claimed ? 'has-claim' : '',
    ]
      .filter(Boolean)
      .join(' ');
    const claimTip = st
      ? `\nFTB 领地：已圈地 ${st.claimed} 区块${st.forced ? ` · 强制加载 ${st.forced} 区块` : ''}`
      : '';
    return (
      <div
        key={r.name}
        className={cls}
        onClick={() => {
          if (!busy) onPickRegion(r.name);
        }}
        title={`${r.name} · ${fmtSize(r.sizeBytes)} · ${fmtTime(r.mtimeMs)}${claimTip}`}
      >
        <span className="mca-main">
          <span className="mono mca-name">{r.name}</span>
        </span>
        <span className="mono">{fmtSize(r.sizeBytes)}</span>
        <span className="mono hint">{fmtTime(r.mtimeMs)}</span>
      </div>
    );
  };

  return (
    <div className="left-sidebar">
      <div className="panel-title">
        维度 <span className="count">{dims.length}</span>
      </div>
      <div className="scroll sidebar-dims">
        {dims.map((d) => {
          const [ns, short] = d.id.includes(':') ? d.id.split(':') : ['', d.id];
          const title = d.label !== d.id ? d.label : short;
          return (
            <div key={d.id} className={`dim ${dim === d.id ? 'active' : ''}`} onClick={() => onDim(d.id)} title={d.id}>
              <div className="name">{title}</div>
              <div className="ns">{ns}</div>
              <div className="meta">{d.regionCount >= 0 ? d.regionCount : ''}</div>
            </div>
          );
        })}
        {dims.length === 0 ? <div className="empty-state">打开存档后显示维度</div> : null}
      </div>

      <div className="panel-title">
        队伍区块 <span className="count">{teamLoading ? '加载中…' : (teamView?.teams.length ?? 0)}</span>
        <button className="tiny" style={{ marginLeft: 'auto' }} onClick={onOpenTeams} disabled={!teamView?.available}>
          详细
        </button>
      </div>
      <div className="sidebar-tools">
        <input
          type="text"
          placeholder="筛选队伍 / 成员 / UUID…"
          value={teamFilter}
          onChange={(e) => setTeamFilter(e.target.value)}
        />
        <label className="hint" title="只显示有强制加载区块的队伍">
          <input type="checkbox" checked={teamOnlyForce} onChange={(e) => setTeamOnlyForce(e.target.checked)} /> 加载中
        </label>
      </div>
      <div className="scroll sidebar-teams">
        {teams.map((t) => (
          <div
            key={t.id}
            className="team-row"
            onClick={() => onOpenTeam(t.id)}
            title={
              `${t.name}（${t.id}）· ${t.claims.length} 块` +
              (t.claims.some((c) => c.forceLoaded) ? ` · 强制加载 ${t.claims.filter((c) => c.forceLoaded).length}` : '') +
              (t.members.length ? `\n成员：${t.members.map((m) => (m.name ? `${m.name}(${m.rank})` : `${m.id.slice(0, 8)}…(${m.rank})`)).join('、')}` : '')
            }
          >
            <span className="team-dot" style={{ background: t.color ?? '#5b6472' }} />
            <span className="team-name">{t.name}</span>
            <span className="mono hint">
              {t.claims.length}块{t.members.length ? ` · ${t.members.length}人` : ''}
            </span>
            {t.members.length ? (
              <span className="team-members">
                {t.members
                  .slice(0, 4)
                  .map((m) => m.name ?? m.id.slice(0, 8))
                  .join('、')}
                {t.members.length > 4 ? ` 等${t.members.length}人` : ''}
              </span>
            ) : null}
          </div>
        ))}
        {teamLoading && !teamView ? (
          <div className="hint" style={{ padding: '4px 8px' }}>正在读取 FTB 队伍与领地数据…</div>
        ) : null}
        {teamError && !teamLoading ? (
          <div className="hint" style={{ padding: '4px 8px', display: 'flex', alignItems: 'center', gap: 6 }}>
            <span>读取失败：{teamError}</span>
            {onRetryTeams ? (
              <button type="button" className="tiny" onClick={onRetryTeams}>
                重试
              </button>
            ) : null}
          </div>
        ) : null}
        {teamView && !teamView.available ? (
          <div className="hint" style={{ padding: '4px 8px' }}>{teamView.reason ?? '没有 ftbchunks 数据'}</div>
        ) : null}
        {teamView?.available && teams.length === 0 ? <div className="hint" style={{ padding: '4px 8px' }}>没有匹配队伍</div> : null}
      </div>

      <div className="panel-title">
        MCA 列表{' '}
        <span className="count">
          {mcaFilter.trim() ? `${mcaList.length} 个文件` : `${clusters.length} 块 · ${regions.length} 文件`}
          {teamLoading ? ' · 领地同步中' : ''}
        </span>
        <select className="mca-sort" value={mcaSort} onChange={(e) => setMcaSort(e.target.value as 'size' | 'name' | 'mtime')}>
          <option value="size">大小</option>
          <option value="name">名称</option>
          <option value="mtime">修改时间</option>
        </select>
      </div>
      <div className="sidebar-tools">
        <input
          type="text"
          placeholder="筛选 r.X.Z.mca…"
          value={mcaFilter}
          onChange={(e) => setMcaFilter(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && mcaList[0]) onPickRegion(mcaList[0].name);
          }}
        />
      </div>
      <div className="scroll sidebar-mca">
        {mcaFilter.trim()
          ? mcaList.map((r) => renderMcaRow(r))
          : clusters.map((cluster) => {
              const open = expanded.has(cluster.key);
              const span =
                cluster.items.length === 1
                  ? cluster.items[0].name
                  : `r.${cluster.minX}.${cluster.minZ} ~ r.${cluster.maxX}.${cluster.maxZ}`;
              let clusterClaimed = 0;
              let clusterForced = 0;
              for (const r of cluster.items) {
                const st = regionClaims.counts.get(r.rx * CELL_KEY + r.rz);
                if (st) {
                  clusterClaimed += st.claimed;
                  clusterForced += st.forced;
                }
              }
              const claimInfo = clusterClaimed
                ? `\nFTB 领地：已圈地 ${clusterClaimed} 区块${clusterForced ? ` · 强制加载 ${clusterForced} 区块` : ''}`
                : '';
              const sortedItems = open
                ? cluster.items
                    .slice()
                    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
                : [];
              return (
                <div key={cluster.key} className="cluster-block">
                  <div
                    className={`cluster-row${open ? ' open' : ''}`}
                    onClick={() => {
                      onFitCluster(cluster.items.map((r) => r.name));
                      setExpanded((prev) => {
                        const next = new Set(prev);
                        if (next.has(cluster.key)) next.delete(cluster.key);
                        else next.add(cluster.key);
                        return next;
                      });
                    }}
                    title={`${span} · ${cluster.items.length} 个 .mca · ${fmtSize(cluster.bytes)}${claimInfo}\n点击：地图取景到这一组，并展开包含的文件名`}
                  >
                    <ClusterShape cluster={cluster} claimed={regionClaims.claimed} forced={regionClaims.forced} />
                    <span className="cluster-main">
                      <span className="mono cluster-name">{span}</span>
                    </span>
                    <span className="mono hint">{cluster.items.length} 块 · {fmtSize(cluster.bytes)}</span>
                  </div>
                  {open ? (
                    <div className="cluster-files mono">
                      {sortedItems.map((r) => {
                        const st = regionClaims.counts.get(r.rx * CELL_KEY + r.rz);
                        const cls = [
                          'cluster-file-chip',
                          regionName === r.name ? 'active' : '',
                          st?.forced ? 'has-force' : st?.claimed ? 'has-claim' : '',
                        ]
                          .filter(Boolean)
                          .join(' ');
                        return (
                          <button
                            key={r.name}
                            type="button"
                            className={cls}
                            disabled={busy}
                            onClick={(e) => {
                              e.stopPropagation();
                              onPickRegion(r.name);
                            }}
                            title={`${r.name} · ${fmtSize(r.sizeBytes)} · ${fmtTime(r.mtimeMs)}`}
                          >
                            {r.name}
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              );
            })}
        {regionName === null && regions.length > 0 ? (
          <div className="hint" style={{ padding: '4px 8px' }}>点一组取景，展开后点文件名加载该 region</div>
        ) : null}
        {regions.length === 0 ? <div className="hint" style={{ padding: '4px 8px' }}>当前维度还没有 region 列表</div> : null}
      </div>
    </div>
  );
}
