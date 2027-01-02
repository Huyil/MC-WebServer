import { useState } from 'react';
import { useGameStore } from '../store/gameStore';
import { getOrCreateGuestIdentity } from '../lib/guest';
import { MicrosoftDeviceLogin } from '../components/MicrosoftDeviceLogin';

export function LoginModal() {
  const guest = getOrCreateGuestIdentity();
  const authInfo = useGameStore((s) => s.authInfo);
  const player = useGameStore((s) => s.player);
  const login = useGameStore((s) => s.login);
  const logout = useGameStore((s) => s.logout);
  const teleportCameraToPlayer = useGameStore((s) => s.teleportCameraToPlayer);
  const togglePanel = useGameStore((s) => s.togglePanel);

  const [authTab, setAuthTab] = useState<'yggdrasil' | 'microsoft'>('yggdrasil');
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
            <div className="modal-title">账号登录与切换</div>
            <div className="modal-sub">
              {authInfo?.serverBound
                ? `已识别服务器内置认证源：${authInfo.yggdrasilUrl}（${authInfo.onlineMode ? '正版/外置验证已开启' : '服务器当前为离线模式 online-mode=false'}）`
                : `服务器未检测到 authlib-injector 启动参数（${authInfo?.onlineMode ? '正版验证' : '离线模式'}）`}
              {authInfo?.microsoftAuthEnabled ? ' · 支持微软正版设备码登录' : ''}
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
              <div style={{ fontWeight: 700, fontSize: 15, display: 'flex', alignItems: 'center', gap: 6 }}>
                <span>{authInfo.name}</span>
                <span
                  style={{
                    fontSize: 10.5,
                    fontWeight: 500,
                    padding: '1px 6px',
                    borderRadius: 4,
                    background: authInfo.provider === 'microsoft' ? 'rgba(34, 197, 94, 0.18)' : 'rgba(56, 189, 248, 0.16)',
                    color: authInfo.provider === 'microsoft' ? '#86efac' : '#7dd3fc',
                    border: authInfo.provider === 'microsoft' ? '1px solid rgba(34, 197, 94, 0.35)' : '1px solid rgba(56, 189, 248, 0.3)',
                  }}
                >
                  {authInfo.provider === 'microsoft' ? '微软正版' : '皮肤站'}
                </span>
              </div>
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

        <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
          <button
            type="button"
            className={`mini-btn ${authTab === 'yggdrasil' ? 'accent' : ''}`}
            onClick={() => {
              setAuthTab('yggdrasil');
              setErr(null);
            }}
          >
            皮肤站账号
          </button>
          <button
            type="button"
            className={`mini-btn ${authTab === 'microsoft' ? 'accent' : ''}`}
            onClick={() => {
              setAuthTab('microsoft');
              setErr(null);
            }}
          >
            微软正版（设备码）
          </button>
        </div>

        {authTab === 'yggdrasil' ? (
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
              Web 端按账号真实 UUID 独立绑定身份（即使微软正版与皮肤站游戏名相同也不会混淆），并继承对应 UUID 的存档、FTB Teams 领地、任务书进度与 OP 权限。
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
        ) : (
          <div className="login-form">
            <MicrosoftDeviceLogin
              onCancel={() => togglePanel('login', false)}
              onSuccess={() => togglePanel('login', false)}
            />
          </div>
        )}
      </div>
    </div>
  );
}
