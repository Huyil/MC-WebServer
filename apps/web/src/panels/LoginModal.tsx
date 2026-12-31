import { useState } from 'react';
import { useGameStore } from '../store/gameStore';
import { getOrCreateGuestIdentity } from '../lib/guest';

export function LoginModal() {
  const guest = getOrCreateGuestIdentity();
  const authInfo = useGameStore((s) => s.authInfo);
  const player = useGameStore((s) => s.player);
  const login = useGameStore((s) => s.login);
  const logout = useGameStore((s) => s.logout);
  const teleportCameraToPlayer = useGameStore((s) => s.teleportCameraToPlayer);
  const togglePanel = useGameStore((s) => s.togglePanel);

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setSubmitting(true);
    try {
      const res = await login(username.trim(), password);
      if (!res.ok) {
        setErr(res.error || '登录失败');
      } else {
        setPassword('');
        togglePanel('login', false);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={() => togglePanel('login', false)}>
      <div className="modal-card login-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <div className="modal-title">皮肤站账号登录</div>
            <div className="modal-sub">
              {authInfo?.serverBound
                ? `已识别服务器内置认证源：${authInfo.yggdrasilUrl}（${authInfo.onlineMode ? '正版/外置验证已开启' : '服务器当前为离线模式 online-mode=false'}）`
                : `服务器未检测到 authlib-injector 启动参数（${authInfo?.onlineMode ? '正版验证' : '离线模式'}）`}
            </div>
          </div>
          <button className="icon-btn" onClick={() => togglePanel('login', false)}>
            ×
          </button>
        </div>

        {!authInfo?.loggedIn && (
          <div className="login-current-card" style={{ borderColor: 'rgba(56, 189, 248, 0.35)' }}>
            <div className="skin-avatar lg placeholder" style={{ background: 'rgba(56, 189, 248, 0.16)', color: '#7dd3fc' }}>
              👁
            </div>
            <div className="login-current-meta">
              <div style={{ fontWeight: 700, fontSize: 14 }}>临时访客：{guest.guestName}</div>
              <div className="panel-sub">浏览器指纹 ID: {guest.fingerprint} · 仅保存本地偏好与视角</div>
              <div className="panel-sub" style={{ color: '#93c5fd' }}>
                {authInfo?.guestBuildEnabled
                  ? '未登录可在出生点领地内使用临时建筑栏放置、破坏方块并使用方块；离开领地、操作容器物品或执行写指令仍需登录皮肤站账号'
                  : '未登录状态下仅支持只读浏览（无法放置/破坏方块、操作机器或执行写指令）'}
              </div>
            </div>
          </div>
        )}

        {authInfo?.loggedIn && (
          <div className="login-current-card">
            {authInfo.skinUrl ? (
              <div
                className="skin-avatar lg"
                style={{
                  backgroundImage: `url(${authInfo.skinUrl})`,
                  backgroundSize: '800% 800%',
                  backgroundPosition: '14.285% 14.285%',
                }}
              />
            ) : (
              <div className="skin-avatar lg placeholder">{(authInfo.name || 'P')[0].toUpperCase()}</div>
            )}
            <div className="login-current-meta">
              <div style={{ fontWeight: 700, fontSize: 15 }}>{authInfo.name}</div>
              <div className="panel-sub">UUID: {authInfo.uuid}</div>
              {player && (
                <div className="panel-sub">
                  当前实体坐标：({player.position.x}, {player.position.y}, {player.position.z}) · {player.dimension}
                </div>
              )}
              {!authInfo.hasSavedLocation && (
                <div className="panel-sub" style={{ color: 'var(--warn)' }}>
                  该 UUID 尚无服务器存档坐标，未自动传送
                </div>
              )}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <button
                className="mini-btn accent"
                onClick={() => {
                  void teleportCameraToPlayer();
                  togglePanel('login', false);
                }}
              >
                📍 传送到玩家坐标
              </button>
              <button
                className="mini-btn"
                onClick={() => void logout()}
              >
                退出登录
              </button>
            </div>
          </div>
        )}

        <form className="login-form" onSubmit={(e) => void handleSubmit(e)}>
          <label className="login-field">
            <span>邮箱 / 用户名</span>
            <input
              className="text-input"
              type="text"
              autoComplete="username"
              placeholder="皮肤站注册邮箱或角色名"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
            />
          </label>
          <label className="login-field">
            <span>密码</span>
            <input
              className="text-input"
              type="password"
              autoComplete="current-password"
              placeholder="输入皮肤站密码"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </label>
          {err && <div className="text-err" style={{ fontSize: 12 }}>{err}</div>}
          <div className="login-note">
            Web 端始终作为独立的 <code>FakePlayer</code> 执行器运行，并继承登录账号的权限（FTB Teams 领地、任务书进度与 OP 指令等级），不会干扰或修改已在线的 MC 游戏客户端。登录后自动定位到账号坐标（若同账号未在线则读取存档，否则优先定位到其他在线玩家或出生点）；执行 <code>/tp</code> 等传送指令时会同步移动 Web 执行器与 Web 相机。
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
            <button type="button" className="mini-btn" onClick={() => togglePanel('login', false)}>
              取消
            </button>
            <button type="submit" className="primary-btn" disabled={submitting}>
              {submitting ? '验证中…' : authInfo?.loggedIn ? '切换账号' : '登录并定位'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
