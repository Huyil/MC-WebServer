import { useEffect, useState } from 'react';
import { useGameStore } from '../store/gameStore';
import { FloatingWindow } from '../components/FloatingWindow';

const TEAM_COLORS = [
  '#3b82f6',
  '#22c55e',
  '#ef4444',
  '#f59e0b',
  '#a855f7',
  '#06b6d4',
  '#ec4899',
  '#84cc16',
];

const RANK_LABEL: Record<string, string> = {
  owner: '队长',
  officer: '管理员',
  member: '成员',
  ally: '盟友',
  invited: '已邀请',
};

function TeamsContent() {
  const teamsState = useGameStore((s) => s.teamsState);
  const refreshTeamsState = useGameStore((s) => s.refreshTeamsState);
  const createFtbTeam = useGameStore((s) => s.createFtbTeam);
  const runFtbTeamAction = useGameStore((s) => s.runFtbTeamAction);
  const togglePanel = useGameStore((s) => s.togglePanel);

  const [tab, setTab] = useState<'members' | 'settings' | 'browse'>('members');
  const [busy, setBusy] = useState(false);

  // Create form
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newColor, setNewColor] = useState('#3b82f6');

  // Invite / ally inputs
  const [inviteName, setInviteName] = useState('');
  const [allyName, setAllyName] = useState('');

  // Settings form
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editColor, setEditColor] = useState('#3b82f6');
  const [freeToJoin, setFreeToJoin] = useState(false);
  const [allowFake, setAllowFake] = useState(false);
  const [allowExplosions, setAllowExplosions] = useState(false);
  const [allowMobGrief, setAllowMobGrief] = useState(true);
  const [allowPvp, setAllowPvp] = useState(true);

  useEffect(() => {
    void refreshTeamsState();
  }, [refreshTeamsState]);

  const team = teamsState?.team ?? null;

  useEffect(() => {
    if (!team) return;
    setEditName(team.displayName);
    setEditDesc(team.description);
    setEditColor(team.color || '#3b82f6');
    setFreeToJoin(team.freeToJoin);
    setAllowFake(team.chunkSettings.allowAllFakePlayers);
    setAllowExplosions(team.chunkSettings.allowExplosions);
    setAllowMobGrief(team.chunkSettings.allowMobGriefing);
    setAllowPvp(team.chunkSettings.allowPvp);
  }, [team]);

  if (!teamsState?.loggedIn) {
    return (
      <div className="teams-empty">
        <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>未登录游戏账号</div>
        <div className="muted" style={{ fontSize: 11.5, marginBottom: 10 }}>
          请先登录皮肤站账号后再创建、加入或管理 FTB 队伍与圈地权限。
        </div>
        <button type="button" className="primary-btn sm" onClick={() => togglePanel('login', true)}>
          前往登录
        </button>
      </div>
    );
  }

  if (!teamsState.available || !team) {
    return (
      <div className="teams-empty">
        <div className="muted">FTB Teams 未加载或暂无队伍数据</div>
        <button type="button" className="mini-btn" style={{ marginTop: 8 }} onClick={() => void refreshTeamsState()}>
          刷新
        </button>
      </div>
    );
  }

  const isParty = team.type === 'party';
  const canEdit = team.isOfficer || team.type === 'player';

  const handleCreate = async () => {
    const clean = newName.trim();
    if (!clean) return;
    setBusy(true);
    const ok = await createFtbTeam({ displayName: clean, description: newDesc.trim(), color: newColor });
    setBusy(false);
    if (ok) {
      setNewName('');
      setNewDesc('');
      setTab('members');
    }
  };

  const handleSaveSettings = async () => {
    setBusy(true);
    await runFtbTeamAction('updateSettings', {
      displayName: editName.trim(),
      description: editDesc.trim(),
      color: editColor,
      freeToJoin,
      allowAllFakePlayers: allowFake,
      allowExplosions,
      allowMobGriefing: allowMobGrief,
      allowPvp,
    });
    setBusy(false);
  };

  const handleInvite = async () => {
    const target = inviteName.trim();
    if (!target) return;
    setBusy(true);
    const ok = await runFtbTeamAction('invite', { targetName: target });
    setBusy(false);
    if (ok) setInviteName('');
  };

  const handleAddAlly = async () => {
    const target = allyName.trim();
    if (!target) return;
    setBusy(true);
    const ok = await runFtbTeamAction('addAlly', { targetName: target });
    setBusy(false);
    if (ok) setAllyName('');
  };

  return (
    <div className="teams-body">
      <div className="teams-banner" style={{ borderLeftColor: team.color || '#3b82f6' }}>
        <div className="teams-banner-top">
          <span className="teams-color-dot" style={{ background: team.color || '#3b82f6' }} />
          <span className="teams-name">{team.displayName}</span>
          <span className={`teams-type-badge ${team.type}`}>
            {team.type === 'party' ? '组队' : team.type === 'server' ? '服务器' : '个人'}
          </span>
        </div>
        {team.description && <div className="teams-desc">{team.description}</div>}
        <div className="teams-quota-row">
          <span>圈地 {team.claimedCount}/{team.maxClaimChunks}</span>
          <span>强加载 {team.forceLoadedCount}/{team.maxForceLoadChunks}</span>
          <span>成员 {team.members.length}</span>
        </div>
      </div>

      {!isParty && (
        <div className="teams-create-card">
          <div className="teams-section-title">新建组队（多人共享圈地）</div>
          <input
            className="text-input sm"
            placeholder="输入队伍名称（必填）"
            value={newName}
            maxLength={32}
            onChange={(e) => setNewName(e.target.value)}
          />
          <input
            className="text-input sm"
            placeholder="队伍简介（可选）"
            value={newDesc}
            maxLength={80}
            onChange={(e) => setNewDesc(e.target.value)}
          />
          <div className="teams-color-row">
            {TEAM_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                className={`teams-swatch ${newColor === c ? 'active' : ''}`}
                style={{ background: c }}
                onClick={() => setNewColor(c)}
                title={c}
              />
            ))}
            <input
              type="color"
              className="teams-color-picker"
              value={newColor}
              onChange={(e) => setNewColor(e.target.value)}
              title="自定义颜色"
            />
          </div>
          <button
            type="button"
            className="primary-btn sm"
            disabled={busy || !newName.trim()}
            onClick={() => void handleCreate()}
          >
            + 创建队伍
          </button>
        </div>
      )}

      <div className="teams-tabs">
        <button
          type="button"
          className={`teams-tab ${tab === 'members' ? 'active' : ''}`}
          onClick={() => setTab('members')}
        >
          成员与盟友
        </button>
        <button
          type="button"
          className={`teams-tab ${tab === 'settings' ? 'active' : ''}`}
          onClick={() => setTab('settings')}
        >
          圈地权限
        </button>
        <button
          type="button"
          className={`teams-tab ${tab === 'browse' ? 'active' : ''}`}
          onClick={() => setTab('browse')}
        >
          浏览队伍 ({teamsState.allTeams.length})
        </button>
      </div>

      <div className="teams-scroll">
        {tab === 'members' && (
          <div className="teams-tab-pane">
            <div className="teams-section-title">成员列表</div>
            <div className="teams-list">
              {team.members.map((m) => (
                <div key={m.uuid} className="teams-row">
                  <div className="teams-row-left">
                    <span className={`teams-online-dot ${m.online ? 'on' : ''}`} />
                    <span className="teams-row-name">{m.name}</span>
                    <span className={`teams-rank-tag ${m.rank}`}>{RANK_LABEL[m.rank] || m.rank}</span>
                  </div>
                  {isParty && m.rank !== 'owner' && (
                    <div className="teams-row-actions">
                      {team.isOwner && (
                        <>
                          <button
                            type="button"
                            className="mini-btn"
                            disabled={busy}
                            onClick={() =>
                              void runFtbTeamAction(m.rank === 'officer' ? 'demote' : 'promote', {
                                targetUuid: m.uuid,
                              })
                            }
                          >
                            {m.rank === 'officer' ? '降级' : '升管'}
                          </button>
                          <button
                            type="button"
                            className="mini-btn"
                            disabled={busy}
                            onClick={() => void runFtbTeamAction('transferOwner', { targetUuid: m.uuid })}
                          >
                            转让
                          </button>
                        </>
                      )}
                      {team.isOfficer && (
                        <button
                          type="button"
                          className="mini-btn danger"
                          disabled={busy}
                          onClick={() => void runFtbTeamAction('kick', { targetUuid: m.uuid })}
                        >
                          踢出
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>

            {isParty && team.isOfficer && (
              <div className="teams-inline-form">
                <input
                  className="text-input sm"
                  list="wmp-known-players"
                  placeholder="输入玩家名邀请入队..."
                  value={inviteName}
                  onChange={(e) => setInviteName(e.target.value)}
                />
                <button
                  type="button"
                  className="mini-btn accent"
                  disabled={busy || !inviteName.trim()}
                  onClick={() => void handleInvite()}
                >
                  邀请
                </button>
              </div>
            )}

            {team.invited.length > 0 && (
              <>
                <div className="teams-section-title">待加入邀请</div>
                <div className="teams-chip-list">
                  {team.invited.map((iv) => (
                    <span key={iv.uuid} className="teams-chip">
                      {iv.name}
                    </span>
                  ))}
                </div>
              </>
            )}

            <div className="teams-section-title" style={{ marginTop: 8 }}>盟友（共享部分保护权限）</div>
            {team.allies.length === 0 ? (
              <div className="muted" style={{ fontSize: 11 }}>暂无盟友</div>
            ) : (
              <div className="teams-list">
                {team.allies.map((a) => (
                  <div key={a.uuid} className="teams-row">
                    <span className="teams-row-name">{a.name}</span>
                    {canEdit && (
                      <button
                        type="button"
                        className="mini-btn danger"
                        disabled={busy}
                        onClick={() => void runFtbTeamAction('removeAlly', { targetUuid: a.uuid })}
                      >
                        移除
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}

            {canEdit && (
              <div className="teams-inline-form">
                <input
                  className="text-input sm"
                  list="wmp-known-players"
                  placeholder="输入玩家名添加盟友..."
                  value={allyName}
                  onChange={(e) => setAllyName(e.target.value)}
                />
                <button
                  type="button"
                  className="mini-btn"
                  disabled={busy || !allyName.trim()}
                  onClick={() => void handleAddAlly()}
                >
                  添加
                </button>
              </div>
            )}

            <datalist id="wmp-known-players">
              {teamsState.knownPlayers.map((p) => (
                <option key={p.uuid} value={p.name} />
              ))}
            </datalist>

            {isParty && (
              <div className="teams-danger-row">
                <button
                  type="button"
                  className="mini-btn danger"
                  disabled={busy}
                  onClick={() => void runFtbTeamAction('leave')}
                >
                  退出队伍
                </button>
                {team.isOwner && (
                  <button
                    type="button"
                    className="mini-btn danger"
                    disabled={busy}
                    onClick={() => void runFtbTeamAction('disband')}
                  >
                    解散队伍
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {tab === 'settings' && (
          <div className="teams-tab-pane">
            <label className="teams-field">
              <span>队伍名称</span>
              <input
                className="text-input sm"
                value={editName}
                maxLength={32}
                disabled={!canEdit}
                onChange={(e) => setEditName(e.target.value)}
              />
            </label>
            <label className="teams-field">
              <span>队伍简介</span>
              <input
                className="text-input sm"
                value={editDesc}
                maxLength={80}
                disabled={!canEdit}
                onChange={(e) => setEditDesc(e.target.value)}
              />
            </label>
            <div className="teams-color-row">
              {TEAM_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  disabled={!canEdit}
                  className={`teams-swatch ${editColor === c ? 'active' : ''}`}
                  style={{ background: c }}
                  onClick={() => setEditColor(c)}
                />
              ))}
              <input
                type="color"
                className="teams-color-picker"
                disabled={!canEdit}
                value={editColor}
                onChange={(e) => setEditColor(e.target.value)}
              />
            </div>
            <label className="teams-check">
              <input
                type="checkbox"
                checked={freeToJoin}
                disabled={!canEdit || !isParty}
                onChange={(e) => setFreeToJoin(e.target.checked)}
              />
              <span>允许其他玩家自由加入</span>
            </label>
            <label className="teams-check">
              <input
                type="checkbox"
                checked={allowFake}
                disabled={!canEdit}
                onChange={(e) => setAllowFake(e.target.checked)}
              />
              <span>允许假人 / 自动化机器交互</span>
            </label>
            <label className="teams-check">
              <input
                type="checkbox"
                checked={allowExplosions}
                disabled={!canEdit}
                onChange={(e) => setAllowExplosions(e.target.checked)}
              />
              <span>允许爆炸破坏地形</span>
            </label>
            <label className="teams-check">
              <input
                type="checkbox"
                checked={allowMobGrief}
                disabled={!canEdit}
                onChange={(e) => setAllowMobGrief(e.target.checked)}
              />
              <span>允许生物破坏</span>
            </label>
            <label className="teams-check">
              <input
                type="checkbox"
                checked={allowPvp}
                disabled={!canEdit}
                onChange={(e) => setAllowPvp(e.target.checked)}
              />
              <span>允许领地内 PVP</span>
            </label>
            {canEdit && (
              <button
                type="button"
                className="primary-btn sm"
                disabled={busy}
                onClick={() => void handleSaveSettings()}
              >
                保存设置
              </button>
            )}
          </div>
        )}

        {tab === 'browse' && (
          <div className="teams-tab-pane">
            {teamsState.allTeams.length === 0 ? (
              <div className="muted" style={{ fontSize: 11.5 }}>服务器暂无其他组队，可在上方新建。</div>
            ) : (
              <div className="teams-list">
                {teamsState.allTeams.map((t) => (
                  <div key={t.id} className="teams-row">
                    <div className="teams-row-left">
                      <span className="teams-color-dot" style={{ background: t.color || '#3b82f6' }} />
                      <span className="teams-row-name">{t.displayName}</span>
                      <span className="muted" style={{ fontSize: 10.5 }}>{t.memberCount}人</span>
                      {t.invitedSelf && <span className="teams-rank-tag invited">已受邀</span>}
                      {t.freeToJoin && <span className="teams-rank-tag member">开放</span>}
                    </div>
                    {!isParty && t.type === 'party' && (t.freeToJoin || t.invitedSelf) && (
                      <button
                        type="button"
                        className="mini-btn accent"
                        disabled={busy}
                        onClick={() => void runFtbTeamAction('join', { teamId: t.id })}
                      >
                        加入
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function TeamsPanel({ embedded = false }: { embedded?: boolean }) {
  const teamsModalOpen = useGameStore((s) => s.teamsModalOpen);
  const setTeamsModalOpen = useGameStore((s) => s.setTeamsModalOpen);

  if (embedded) {
    return (
      <div className="teams-embedded">
        <div className="teams-embedded-head">
          <span>FTB 队伍管理</span>
        </div>
        <TeamsContent />
      </div>
    );
  }

  if (!teamsModalOpen) return null;

  return (
    <FloatingWindow
      windowId="ftb-teams"
      x={140}
      y={76}
      zIndex={56}
      width={350}
      onClose={() => setTeamsModalOpen(false)}
      title="FTB 队伍管理"
      subtitle="新建组队、邀请成员、设置圈地保护"
    >
      <TeamsContent />
    </FloatingWindow>
  );
}
