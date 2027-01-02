import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  useGameStore,
  UI_SCALE_STEPS,
  ICON_SCALE_STEPS,
  KINETIC_FPS_STEPS,
  KINETIC_FPS_MAX,
  BACKGROUND_FPS_STEPS,
  BACKGROUND_FPS_MAX,
  WORLD_RADIUS_STEPS,
  WORLD_RADIUS_DEFAULT,
  DEFAULT_HOME_COMMAND,
  normalizeHomeCommand,
  formatUltimineShape,
} from '../store/gameStore';
import { soundManager } from '../lib/sounds';
import { PlayerHeadAvatar } from './PlayerHeadAvatar';
import { getUiModePreference, setUiModePreference, type UiModePreference } from '../lib/mobile-input';

interface AccountMenuProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function shortUuid(uuid?: string | null): string {
  if (!uuid) return '—';
  const clean = uuid.replace(/-/g, '');
  if (clean.length <= 12) return clean;
  return `${clean.slice(0, 8)}…${clean.slice(-4)}`;
}

export function AccountMenu({ open, onOpenChange }: AccountMenuProps) {
  const connected = useGameStore((s) => s.connected);
  const handshake = useGameStore((s) => s.handshake);
  const authInfo = useGameStore((s) => s.authInfo);
  const player = useGameStore((s) => s.player);
  const refreshLogin = useGameStore((s) => s.refreshLogin);
  const logout = useGameStore((s) => s.logout);
  const togglePanel = useGameStore((s) => s.togglePanel);

  const uiRenderMode = useGameStore((s) => s.uiRenderMode);
  const setUiRenderMode = useGameStore((s) => s.setUiRenderMode);
  const worldRadius = useGameStore((s) => s.worldRadius);
  const setWorldRadius = useGameStore((s) => s.setWorldRadius);
  const showGhostPreview = useGameStore((s) => s.showGhostPreview);
  const setShowGhostPreview = useGameStore((s) => s.setShowGhostPreview);
  const ultimineEnabled = useGameStore((s) => s.ultimineEnabled);
  const ultimineHeld = useGameStore((s) => s.ultimineHeld);
  const ultimineShape = useGameStore((s) => s.ultimineShape);
  const setUltimineEnabled = useGameStore((s) => s.setUltimineEnabled);
  const cycleUltimineShape = useGameStore((s) => s.cycleUltimineShape);
  const soundEnabled = useGameStore((s) => s.soundEnabled);
  const soundVolume = useGameStore((s) => s.soundVolume);
  const setSoundEnabled = useGameStore((s) => s.setSoundEnabled);
  const setSoundVolume = useGameStore((s) => s.setSoundVolume);
  const soundStatus = useSyncExternalStore(soundManager.subscribe, soundManager.getStatus);
  const iconScale = useGameStore((s) => s.iconScale);
  const setIconScale = useGameStore((s) => s.setIconScale);
  const uiScale = useGameStore((s) => s.uiScale);
  const setUiScale = useGameStore((s) => s.setUiScale);
  const cameraFov = useGameStore((s) => s.cameraFov);
  const setCameraFov = useGameStore((s) => s.setCameraFov);
  const teleportToIsland = useGameStore((s) => s.teleportToIsland);
  const kineticFps = useGameStore((s) => s.kineticFps);
  const setKineticFps = useGameStore((s) => s.setKineticFps);
  const backgroundFps = useGameStore((s) => s.backgroundFps);
  const setBackgroundFps = useGameStore((s) => s.setBackgroundFps);
  const showMobs = useGameStore((s) => s.showMobs);
  const toggleShowMobs = useGameStore((s) => s.toggleShowMobs);
  const mobCount = useGameStore((s) => s.mobs.length);
  const mapVisible = useGameStore((s) => s.mapVisible);
  const mapLayout = useGameStore((s) => s.mapLayout);
  const toggleMapVisible = useGameStore((s) => s.toggleMapVisible);
  const teamsModalOpen = useGameStore((s) => s.teamsModalOpen);
  const setTeamsModalOpen = useGameStore((s) => s.setTeamsModalOpen);
  const keybindings = useGameStore((s) => s.keybindings);
  const keybindingsPanelOpen = useGameStore((s) => s.ui.keybindings);
  const homeCommand = useGameStore((s) => s.homeCommand);
  const setHomeCommand = useGameStore((s) => s.setHomeCommand);

  const [refreshing, setRefreshing] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [teleportingIsland, setTeleportingIsland] = useState(false);
  const [uiModePref, setUiModePref] = useState<UiModePreference>(() => getUiModePreference());
  const chooseUiMode = (mode: UiModePreference) => {
    if (mode === uiModePref) return;
    setUiModePreference(mode);
    setUiModePref(mode);
    window.setTimeout(() => window.location.reload(), 80);
  };
  // Text drafts for the manual FPS inputs (committed on blur / Enter).
  const [kineticFpsInput, setKineticFpsInput] = useState(String(kineticFps));
  const [backgroundFpsInput, setBackgroundFpsInput] = useState(String(backgroundFps));
  useEffect(() => {
    if (open) {
      setKineticFpsInput(String(kineticFps));
      setBackgroundFpsInput(String(backgroundFps));
    }
  }, [open, kineticFps, backgroundFps]);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  // Opening the control panel also (re)checks the sound pack so the status line is meaningful in static deployments.
  useEffect(() => {
    if (!open || !soundEnabled) return;
    void soundManager.load(handshake?.mcVersion || '1.21.1');
  }, [open, soundEnabled, handshake?.mcVersion]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && e.target instanceof Node && !rootRef.current.contains(e.target)) {
        onOpenChange(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Capture phase: close the popover without also closing a world window in App's handler.
      e.preventDefault();
      e.stopPropagation();
      onOpenChange(false);
      buttonRef.current?.focus();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, onOpenChange]);

  const loggedIn = Boolean(authInfo?.loggedIn);
  const isOp = Boolean(loggedIn && (authInfo?.isOp || player?.isOp));
  const opLevel = authInfo?.opLevel ?? player?.opLevel;
  const uuid = loggedIn ? authInfo?.uuid ?? player?.uuid : undefined;
  const displayName = loggedIn ? authInfo?.name ?? player?.name ?? '已登录' : '游客';
  const skinUrl = loggedIn ? authInfo?.skinUrl ?? player?.skinUrl : undefined;
  const connLabel = connected
    ? handshake?.mode === 'live'
      ? `已连接真服 (${handshake?.tps ?? 20} TPS)`
      : '预览模式'
    : '未连接网关';
  const connTone = connected ? (handshake?.mode === 'live' ? 'live' : 'mock') : 'off';

  const shapeZh = formatUltimineShape(ultimineShape);
  const ultimineOn = ultimineEnabled || ultimineHeld;
  const panKeys = [keybindings.panForward, keybindings.panLeft, keybindings.panBackward, keybindings.panRight]
    .map((k) => (k || '').toUpperCase())
    .join('');

  const uiScaleIdx = UI_SCALE_STEPS.indexOf(uiScale as (typeof UI_SCALE_STEPS)[number]);
  const stepUiScale = (delta: number) => {
    const curIdx = uiScaleIdx >= 0 ? uiScaleIdx : 2;
    const nextIdx = Math.max(0, Math.min(UI_SCALE_STEPS.length - 1, curIdx + delta));
    setUiScale(UI_SCALE_STEPS[nextIdx]);
  };
  const iconScaleIdx = ICON_SCALE_STEPS.indexOf(iconScale as (typeof ICON_SCALE_STEPS)[number]);
  const stepIconScale = (delta: number) => {
    const curIdx = iconScaleIdx >= 0 ? iconScaleIdx : 2;
    const nextIdx = Math.max(0, Math.min(ICON_SCALE_STEPS.length - 1, curIdx + delta));
    setIconScale(ICON_SCALE_STEPS[nextIdx]);
  };
  const kineticIdx = KINETIC_FPS_STEPS.indexOf(kineticFps as (typeof KINETIC_FPS_STEPS)[number]);
  const backgroundIdx = BACKGROUND_FPS_STEPS.indexOf(backgroundFps as (typeof BACKGROUND_FPS_STEPS)[number]);
  const stepPreset = (current: number, steps: readonly number[], delta: number): number => {
    const idx = steps.indexOf(current);
    if (idx >= 0) return steps[Math.max(0, Math.min(steps.length - 1, idx + delta))];
    // Manually entered value between/outside presets: jump to the next preset in that direction.
    if (delta > 0) return steps.find((v) => v > current) ?? steps[steps.length - 1];
    const lower = [...steps].reverse().find((v) => v < current);
    return lower ?? steps[0];
  };
  const stepKineticFps = (delta: number) => {
    const next = stepPreset(kineticFps, KINETIC_FPS_STEPS, delta);
    setKineticFpsInput(String(next));
    setKineticFps(next);
  };
  const stepBackgroundFps = (delta: number) => {
    const next = stepPreset(backgroundFps, BACKGROUND_FPS_STEPS, delta);
    setBackgroundFpsInput(String(next));
    setBackgroundFps(next);
  };
  const commitKineticFpsInput = () => {
    const trimmed = kineticFpsInput.trim();
    if (!trimmed) {
      setKineticFpsInput(String(kineticFps));
      return;
    }
    const n = Number(trimmed);
    if (!Number.isFinite(n)) {
      setKineticFpsInput(String(kineticFps));
      return;
    }
    setKineticFps(Math.round(n));
  };
  const commitBackgroundFpsInput = () => {
    const trimmed = backgroundFpsInput.trim();
    if (!trimmed) {
      setBackgroundFpsInput(String(backgroundFps));
      return;
    }
    const n = Number(trimmed);
    if (!Number.isFinite(n)) {
      setBackgroundFpsInput(String(backgroundFps));
      return;
    }
    setBackgroundFps(Math.round(n));
  };
  const kineticAtMin = kineticFps <= 0;
  const kineticAtMax = kineticIdx >= 0 ? kineticIdx >= KINETIC_FPS_STEPS.length - 1 : kineticFps >= KINETIC_FPS_MAX;
  const backgroundAtMin = backgroundFps <= 0;
  const backgroundAtMax = backgroundIdx >= 0 ? backgroundIdx >= BACKGROUND_FPS_STEPS.length - 1 : backgroundFps >= BACKGROUND_FPS_MAX;

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await refreshLogin();
    } finally {
      setRefreshing(false);
    }
  };

  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await logout();
      onOpenChange(false);
    } finally {
      setLoggingOut(false);
    }
  };

  const handleTeleportIsland = async () => {
    if (teleportingIsland) return;
    setTeleportingIsland(true);
    try {
      await teleportToIsland();
    } finally {
      setTeleportingIsland(false);
    }
  };

  const openLogin = () => {
    onOpenChange(false);
    togglePanel('login');
  };

  const openKeybindings = () => {
    onOpenChange(false);
    togglePanel('keybindings');
  };

  const toggleTeams = () => {
    onOpenChange(false);
    setTeamsModalOpen(!teamsModalOpen);
  };

  return (
    <div className="account-menu-wrap" ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        className={`nav-btn account-pill ${loggedIn ? 'logged-in' : ''} ${connected ? (handshake?.mode === 'live' ? 'conn-live' : 'conn-mock') : 'conn-off'} ${open ? 'open' : ''}`}
        onClick={() => onOpenChange(!open)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls="account-menu-panel"
        title={`${connLabel} · 点击展开账号信息与控制面板`}
      >
        {loggedIn ? (
          <>
            <span className="account-avatar-wrap">
              <PlayerHeadAvatar skinUrl={skinUrl} name={displayName} size={20} />
              <span className={`account-conn-dot ${connTone}`} />
            </span>
            <span className="account-name">{displayName}</span>
          </>
        ) : (
          <>
            <span className={`account-conn-dot inline ${connTone}`} />
            <span className="account-name">登录 / 注册</span>
          </>
        )}
        <span className="account-caret" aria-hidden="true">
          {open ? '▴' : '▾'}
        </span>
      </button>

      {open && (
        <div className="account-menu" id="account-menu-panel" role="dialog" aria-label="账号信息与控制面板">
          <section className="account-menu-sec">
            <div className="account-menu-title">账号信息</div>
            <div className="account-card">
              <span className="account-card-avatar">
                <PlayerHeadAvatar skinUrl={skinUrl} name={loggedIn ? displayName : '?'} size={36} />
                <span className={`account-conn-dot ${connTone}`} />
              </span>
              <div className="account-card-body">
                <div className="account-card-name">
                  <span className="account-name-text">{displayName}</span>
                  {isOp && (
                    <span className="account-op-badge" title={opLevel ? `OP 等级 ${opLevel}` : '服务器管理员'}>
                      🛡 OP{opLevel ? ` ${opLevel}` : ''}
                    </span>
                  )}
                </div>
                <div className="account-card-sub" title={uuid ? `UUID: ${uuid}` : undefined}>
                  {loggedIn
                    ? `${authInfo?.provider === 'microsoft' ? '微软正版' : '皮肤站'} · UUID ${shortUuid(uuid)}`
                    : 'UUID —'}
                </div>
                <div className={`account-card-state ${loggedIn ? 'logged-in' : 'guest'}`}>
                  <span className="account-state-dot" />
                  <span>{loggedIn ? '已登录' : authInfo?.guestBuildEnabled ? '未登录临时访客' : '未登录观察者'}</span>
                  <span className="account-state-sep">·</span>
                  <span className="account-state-conn">{connLabel}</span>
                </div>
              </div>
            </div>
            <div className="account-actions">
              <button
                type="button"
                className="menu-action refresh"
                onClick={() => void handleRefresh()}
                disabled={refreshing}
                title="重新校验并恢复皮肤站登录会话（修复从入口进入世界后仍显示未登录的问题）"
              >
                {refreshing && <span className="menu-spinner" aria-hidden="true" />}
                {refreshing ? '刷新中…' : '刷新登录'}
              </button>
              <button
                type="button"
                className="menu-action primary"
                onClick={openLogin}
                title={loggedIn ? '打开账号管理：切换账号、添加账号或查看登录详情' : '打开皮肤站登录 / 注册窗口'}
              >
                {loggedIn ? '账号管理' : '登录 / 注册'}
              </button>
              {loggedIn && (
                <button
                  type="button"
                  className="menu-action danger"
                  onClick={() => void handleLogout()}
                  disabled={loggingOut}
                  title="退出当前皮肤站账号并回到未登录临时访客模式"
                >
                  {loggingOut && <span className="menu-spinner danger" aria-hidden="true" />}
                  {loggingOut ? '退出中…' : '退出登录'}
                </button>
              )}
              <button
                type="button"
                className="menu-action island"
                onClick={() => void handleTeleportIsland()}
                disabled={teleportingIsland || !connected || !player}
                title="主动把视角传送到岛屿（优先使用服务器保存的岛屿坐标，否则使用玩家当前位置）；平时连接不会自动传送"
              >
                {teleportingIsland ? '传送中…' : '传送到岛屿'}
              </button>
            </div>
            <div className="account-menu-hint">从入口进入世界后若仍显示未登录，点「刷新登录」重新校验并恢复会话。</div>
          </section>

          <section className="account-menu-sec">
            <div className="account-menu-title">控制面板</div>

            <div className="radius-box">
              <div className="radius-label radius-label-row">
                <span>
                  视野半径: <b>{worldRadius}</b> 格
                </span>
                {worldRadius !== WORLD_RADIUS_DEFAULT && (
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => void setWorldRadius(WORLD_RADIUS_DEFAULT)}
                    title={`恢复默认视野半径 ${WORLD_RADIUS_DEFAULT} 格`}
                  >
                    恢复默认 {WORLD_RADIUS_DEFAULT}
                  </button>
                )}
              </div>
              <div className="radius-row">
                {WORLD_RADIUS_STEPS.map((r) => (
                  <button
                    type="button"
                    key={r}
                    className={`radius-chip ${worldRadius === r ? 'active' : ''}`}
                    onClick={() => void setWorldRadius(r)}
                    title={`视野半径 ${r} 格${r === WORLD_RADIUS_DEFAULT ? '（默认）' : ''}`}
                  >
                    {r}
                  </button>
                ))}
              </div>
            </div>

            <button
              type="button"
              className={`mode-btn ${showGhostPreview ? 'active' : ''}`}
              onClick={() => setShowGhostPreview(!showGhostPreview)}
              title={`开关预计放置方块虚影预览 (快捷键 ${keybindings.toggleGhost.toUpperCase()})`}
            >
              <span className="mode-label">放置虚影</span>
              <span className="mode-val">{showGhostPreview ? '开' : '关'}</span>
            </button>

            <button
              type="button"
              className={`mode-btn ${ultimineOn ? 'active' : ''}`}
              onClick={() => setUltimineEnabled(!ultimineEnabled)}
              title="点击切换常驻连锁采集，也可直接按住 ~ 键临时触发"
            >
              <span className="mode-label">连锁采集</span>
              <span className="mode-val">{ultimineHeld ? '按住' : ultimineEnabled ? '常开' : '关'}</span>
            </button>
            {ultimineOn && (
              <button
                type="button"
                className="mode-btn ultimine-shape-btn"
                onClick={() => void cycleUltimineShape(false)}
                title={`点击切换 FTB Ultimine 连锁形状（当前：${shapeZh}）`}
              >
                <span className="mode-label">形状: {shapeZh}</span>
                <span className="mode-val">↻ 切换</span>
              </button>
            )}

            <button
              type="button"
              className={`mode-btn ${soundEnabled ? 'active' : ''}`}
              onClick={() => setSoundEnabled(!soundEnabled)}
              title="开关 Web 音效（按游戏版本加载对应 Mod 音效包）"
            >
              <span className="mode-label">音效</span>
              <span className="mode-val">{soundEnabled ? '开' : '关'}</span>
            </button>
            {soundEnabled && (
              <div className="icon-scale-row sound-vol-row" title="调整 Web 音效音量，松手时播放测试音">
                <span className="radius-label" style={{ margin: 0 }}>
                  音量
                </span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={soundVolume}
                  onChange={(e) => setSoundVolume(Number(e.target.value))}
                  onPointerUp={() => soundManager.playTestSound()}
                  style={{ flex: 1, minWidth: 56, accentColor: '#48b8ff', cursor: 'pointer' }}
                />
                <button
                  type="button"
                  className="scale-val"
                  style={{ minWidth: 38, fontSize: 10 }}
                  onClick={() => soundManager.playTestSound()}
                  title="点击试听音效"
                >
                  {Math.round(soundVolume * 100)}%
                </button>
              </div>
            )}
            {soundEnabled && (
              <div
                className={`sound-status ${soundStatus.status}`}
                title={
                  soundStatus.status === 'ready'
                    ? `音效包来源：${soundStatus.source === 'static' ? '静态资源包（/pack）' : '开发网关（/api）'} · ${soundStatus.events} 个事件 · 版本 ${soundStatus.version}`
                    : soundStatus.error || '正在检查音效资源…'
                }
              >
                <span className="sound-status-dot" aria-hidden="true" />
                <span className="sound-status-text">
                  {soundStatus.status === 'ready'
                    ? `音效就绪 · ${soundStatus.source === 'static' ? '静态资源包' : '网关'} · ${soundStatus.events} 个事件`
                    : soundStatus.status === 'loading'
                      ? '正在加载音效资源…'
                      : soundStatus.status === 'error'
                        ? '音效资源加载失败'
                        : '音效资源未加载'}
                </span>
                {soundStatus.status === 'error' && (
                  <button
                    type="button"
                    className="link-btn sound-status-retry"
                    onClick={() => void soundManager.load(handshake?.mcVersion || '1.21.1', { force: true })}
                    title={soundStatus.error || '重新加载音效资源'}
                  >
                    重试
                  </button>
                )}
              </div>
            )}

            <div className="icon-scale-row stepper-row" title="调整所有物品图标大小">
              <span className="radius-label">图标</span>
              <button
                type="button"
                className="scale-btn"
                disabled={iconScaleIdx <= 0}
                onClick={() => stepIconScale(-1)}
                aria-label="缩小物品图标"
              >
                −
              </button>
              <button
                type="button"
                className="scale-val"
                onClick={() => setIconScale(1.15)}
                title="点击重置为默认 115%"
              >
                {Math.round(iconScale * 100)}%
              </button>
              <button
                type="button"
                className="scale-btn"
                disabled={iconScaleIdx >= ICON_SCALE_STEPS.length - 1}
                onClick={() => stepIconScale(1)}
                aria-label="放大物品图标"
              >
                +
              </button>
            </div>

            <div className="icon-scale-row stepper-row" title="调整全局 UI 缩放比例（不影响 3D 视口清晰度）">
              <span className="radius-label">UI 缩放</span>
              <button
                type="button"
                className="scale-btn"
                disabled={uiScaleIdx <= 0}
                onClick={() => stepUiScale(-1)}
                aria-label="缩小 UI"
              >
                −
              </button>
              <button
                type="button"
                className="scale-val"
                onClick={() => setUiScale(1)}
                title="点击重置为 100%"
              >
                {Math.round(uiScale * 100)}%
              </button>
              <button
                type="button"
                className="scale-btn"
                disabled={uiScaleIdx >= UI_SCALE_STEPS.length - 1}
                onClick={() => stepUiScale(1)}
                aria-label="放大 UI"
              >
                +
              </button>
            </div>

            <div className="icon-scale-row stepper-row" title="调整 3D 视野角度（30°–110°）。坐标、朝向、缩放和 FOV 会随本地视图一起保存并在下次启动恢复">
              <span className="radius-label">视野 FOV</span>
              <button
                type="button"
                className="scale-btn"
                disabled={cameraFov <= 30}
                onClick={() => setCameraFov(cameraFov - 1)}
                aria-label="缩小视野角度"
              >
                −
              </button>
              <button type="button" className="scale-val" onClick={() => setCameraFov(48)} title="点击重置为默认 48°">
                {cameraFov}°
              </button>
              <button
                type="button"
                className="scale-btn"
                disabled={cameraFov >= 110}
                onClick={() => setCameraFov(cameraFov + 1)}
                aria-label="扩大视野角度"
              >
                +
              </button>
            </div>

            <div
              className="icon-scale-row ui-mode-pref-row"
              title="强制选择机器/容器界面渲染方式：原版渲染（MC 原版纹理 GUI，顶部滑条可调像素倍率）/ 框架 UI（Web 自绘交互面板）"
            >
              <span className="radius-label">界面渲染</span>
              <div className="ui-mode-seg" role="group" aria-label="界面渲染模式">
                <button
                  type="button"
                  className={`mini-btn ${uiRenderMode === 'vanilla' ? 'accent' : ''}`}
                  aria-pressed={uiRenderMode === 'vanilla'}
                  onClick={() => setUiRenderMode('vanilla')}
                >
                  原版
                </button>
                <button
                  type="button"
                  className={`mini-btn ${uiRenderMode === 'real' ? 'accent' : ''}`}
                  aria-pressed={uiRenderMode === 'real'}
                  onClick={() => setUiRenderMode('real')}
                >
                  框架
                </button>
              </div>
            </div>

            <div
              className="icon-scale-row ui-mode-pref-row"
              title="强制选择触控/设备模式：自动跟随设备 / 手机模式（触控操作）/ 电脑模式（桌面操作）。切换后会自动刷新页面"
            >
              <span className="radius-label">触控模式</span>
              <div className="ui-mode-seg" role="group" aria-label="触控模式">
                {([
                  ['auto', '自动'],
                  ['mobile', '手机'],
                  ['desktop', '电脑'],
                ] as const).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    className={`mini-btn ${uiModePref === mode ? 'accent' : ''}`}
                    aria-pressed={uiModePref === mode}
                    onClick={() => chooseUiMode(mode)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div
              className="icon-scale-row stepper-row"
              title="仅限制游戏内运动模型的动画帧率（Create/附属动能旋转、Oritech/Ars Nouveau 等机器工作动画），不影响视角与界面流畅度。0 = 关闭动画（冻结模型动画，不是不限）；可直接输入 0–1000，预设含 120/144/165 FPS"
            >
              <span className="radius-label">动画帧率</span>
              <button
                type="button"
                className="scale-btn"
                disabled={kineticAtMin}
                onClick={() => stepKineticFps(-1)}
                aria-label="降低动画帧率"
              >
                −
              </button>
              <input
                type="number"
                className="scale-val fps-input"
                min={0}
                max={KINETIC_FPS_MAX}
                step={1}
                inputMode="numeric"
                value={kineticFpsInput}
                onChange={(e) => setKineticFpsInput(e.target.value)}
                onBlur={commitKineticFpsInput}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                }}
                onDoubleClick={() => {
                  setKineticFpsInput('60');
                  setKineticFps(60);
                }}
                title={`输入动画帧率 0–${KINETIC_FPS_MAX}（0 = 关闭动画；双击恢复 60 FPS）`}
                aria-label="动画帧率（0 = 关闭动画）"
              />
              <button
                type="button"
                className="scale-btn"
                disabled={kineticAtMax}
                onClick={() => stepKineticFps(1)}
                aria-label="提高动画帧率"
              >
                +
              </button>
            </div>

            <div
              className="icon-scale-row stepper-row"
              title={`浏览器后台/窗口失焦时的渲染帧率上限；0 = 不限制（默认 0）；可直接输入 0–${BACKGROUND_FPS_MAX}`}
            >
              <span className="radius-label">后台帧数</span>
              <button
                type="button"
                className="scale-btn"
                disabled={backgroundAtMin}
                onClick={() => stepBackgroundFps(-1)}
                aria-label="降低后台帧率上限"
              >
                −
              </button>
              <input
                type="number"
                className="scale-val fps-input"
                min={0}
                max={BACKGROUND_FPS_MAX}
                step={1}
                inputMode="numeric"
                value={backgroundFpsInput}
                onChange={(e) => setBackgroundFpsInput(e.target.value)}
                onBlur={commitBackgroundFpsInput}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                }}
                onDoubleClick={() => {
                  setBackgroundFpsInput('0');
                  setBackgroundFps(0);
                }}
                title={`输入后台帧率 0–${BACKGROUND_FPS_MAX}（0 = 不限制；双击恢复 0）`}
                aria-label="后台帧数（0 = 不限制）"
              />
              <button
                type="button"
                className="scale-btn"
                disabled={backgroundAtMax}
                onClick={() => stepBackgroundFps(1)}
                aria-label="提高后台帧率上限"
              >
                +
              </button>
            </div>
            <div className="account-menu-hint menu-subhint">
              动画帧率：0 = 关闭动画（冻结模型动画，不是不限），可手输 0–{KINETIC_FPS_MAX}，预设含 120/144/165；后台帧数：0 = 不限制（默认），可手输 0–{BACKGROUND_FPS_MAX}
            </div>

            <button
              type="button"
              className={`mode-btn ${showMobs ? 'active' : ''}`}
              onClick={() => toggleShowMobs()}
              title="显示或隐藏视野内的 3D 生物实体（关闭可隐藏生物渲染与点击交互）"
            >
              <span className="mode-label">生物显示</span>
              <span className="mode-val">{showMobs ? `开 (${mobCount})` : '关'}</span>
            </button>

            <button
              type="button"
              className={`mode-btn ${mapVisible ? 'active' : ''}`}
              onClick={() => toggleMapVisible()}
              title="显示或隐藏 FTB 区块地图"
            >
              <span className="mode-label">🗺 区块地图</span>
              <span className="mode-val">
                {!mapVisible
                  ? '关'
                  : mapLayout === 'top-right'
                    ? '右上'
                    : mapLayout === 'bottom-right'
                      ? '右下'
                      : mapLayout === 'floating'
                        ? '悬浮'
                        : '全屏'}
              </span>
            </button>

            <button
              type="button"
              className={`mode-btn ${teamsModalOpen ? 'active' : ''}`}
              onClick={toggleTeams}
              title="新建或管理 FTB 队伍与圈地权限"
            >
              <span className="mode-label">👥 FTB 队伍</span>
              <span className="mode-val">{teamsModalOpen ? '开' : '管理'}</span>
            </button>

            <button
              type="button"
              className={`mode-btn ${keybindingsPanelOpen ? 'active' : ''}`}
              onClick={openKeybindings}
              title={`自定义所有快捷键（相机平移键默认 W/S/A/D，当前 ${panKeys || 'WASD'}）`}
            >
              <span className="mode-label">⌨ 键位设置</span>
              <span className="mode-val">{panKeys || 'WASD'} 平移</span>
            </button>

            <div
              className="home-command-row"
              title={`手机触控左下角「回家」按钮执行的快捷指令；按下先弹出确认浮窗，默认 ${DEFAULT_HOME_COMMAND}`}
            >
              <span className="radius-label">🏠 回家指令</span>
              <input
                type="text"
                className="text-input home-command-input"
                value={homeCommand}
                placeholder={DEFAULT_HOME_COMMAND}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                onChange={(e) => setHomeCommand(e.target.value)}
                onBlur={() => setHomeCommand(normalizeHomeCommand(homeCommand))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                }}
                aria-label="手机回家快捷指令"
              />
              <button
                type="button"
                className="mini-btn"
                onClick={() => setHomeCommand(DEFAULT_HOME_COMMAND)}
                title={`恢复默认 ${DEFAULT_HOME_COMMAND}`}
              >
                默认
              </button>
            </div>
            <div className="account-menu-hint menu-subhint">
              手机触控「回家」小按钮会先弹出确认浮窗，确认后执行上方快捷指令（默认 {DEFAULT_HOME_COMMAND}；可改成 /spawn、/tpa 等）。
            </div>

            <div className="camera-hint">
              左键{player?.creative ? '破坏' : '长按挖掘'} · 右键使用/放置 · Shift+右键拖拽选朝向放置 · Alt+右键指挥角色移动 · 中键旋转/吸取 · Ctrl+中键平移 · Shift+中键上下移动 · {panKeys || 'WASD'} 平移 · 1–9 热栏
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
