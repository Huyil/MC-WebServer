import { useEffect, useState } from 'react';
import { useGameStore, type KeyAction } from './store/gameStore';
import { WorldCanvas } from './engine/WorldCanvas';
import { ItemBadge, formatCount } from './components/ItemBadge';
import { ItemTooltipOverlay } from './components/ItemTooltip';
import { DirectTlsConfirmModal } from './components/DirectTlsConfirmModal';
import { DragGhostOverlay } from './components/DragGhostOverlay';
import { AccountMenu } from './components/AccountMenu';
import { StatusHud } from './components/StatusHud';
import { PlayerControlHud } from './components/PlayerControlHud';
import { getLocalizedNameFromMap } from './lib/i18n';
import { JeiPanel, JeiRecipePopover, mobileJeiRegionWidth } from './panels/JeiPanel';
import { WorkbenchDock } from './panels/WorkbenchDock';
import { DropsWidget } from './panels/DropsWidget';
import { MachineModal } from './panels/MachineModal';
import { FluxNetworkModal } from './panels/FluxNetworkModal';
import { Ae2Terminal } from './panels/Ae2Terminal';
import { Ae2PatternAccessTerminal } from './panels/Ae2PatternAccessTerminal';
import { Ae2CraftRequestModal } from './panels/Ae2CraftRequestModal';
import { Ae2CraftingCpuModal } from './panels/Ae2CraftingCpuModal';
import { CreateFilterModal } from './panels/CreateFilterModal';
import { QuestBook } from './panels/QuestBook';
import { KeybindingsModal } from './panels/KeybindingsModal';
import { LoginModal } from './panels/LoginModal';
import { ServerListModal } from './panels/ServerListModal';
import { AdminOpsModal } from './panels/AdminOpsModal';
import { LogPanel } from './panels/LogPanel';
import { EntryPortal } from './panels/EntryPortal';
import { APP_VERSION } from './lib/version';
import { ChatOverlay } from './panels/ChatOverlay';
import { MinimapPanel } from './panels/MinimapPanel';
import { TeamsPanel } from './panels/TeamsPanel';
import { MusicPlayerPanel } from './components/MusicPlayerPanel';
import { isMobileBrowser } from './lib/mobile-input';

export function App() {
  const init = useGameStore((s) => s.init);
  const handshake = useGameStore((s) => s.handshake);
  const activeServer = useGameStore((s) => s.activeServer);
  const player = useGameStore((s) => s.player);
  const jade = useGameStore((s) => s.jade);
  const hoverPart = useGameStore((s) => s.hoverPart);
  const itemMap = useGameStore((s) => s.itemMap);
  const ui = useGameStore((s) => s.ui);
  const enteredWorld = useGameStore((s) => s.enteredWorld);
  const returnToPortal = useGameStore((s) => s.returnToPortal);
  const uiRenderMode = useGameStore((s) => s.uiRenderMode);
  const uiScale = useGameStore((s) => s.uiScale);
  const mapLayout = useGameStore((s) => s.mapLayout);
  const mapVisible = useGameStore((s) => s.mapVisible);
  const authInfo = useGameStore((s) => s.authInfo);
  const keybindings = useGameStore((s) => s.keybindings);
  const playerControlMode = useGameStore((s) => s.playerControlMode);
  const enterPlayerControl = useGameStore((s) => s.enterPlayerControl);
  const exitPlayerControl = useGameStore((s) => s.exitPlayerControl);
  const clientLogs = useGameStore((s) => s.clientLogs);
  const [logsOpen, setLogsOpen] = useState(false);
  const [musicOpen, setMusicOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const logErrorCount = clientLogs.reduce((n, l) => n + (l.level === 'error' ? 1 : 0), 0);
  const mobileTouchUi = isMobileBrowser();
  const [viewportWidth, setViewportWidth] = useState(() => (typeof window === 'undefined' ? 0 : window.innerWidth));

  const togglePanel = useGameStore((s) => s.togglePanel);
  const toggleUiRenderMode = useGameStore((s) => s.toggleUiRenderMode);
  const setShowGhostPreview = useGameStore((s) => s.setShowGhostPreview);
  const openChat = useGameStore((s) => s.openChat);
  const chatOpen = useGameStore((s) => s.chatOpen);
  const closeWindowAtCursor = useGameStore((s) => s.closeWindowAtCursor);
  const selectHotbar = useGameStore((s) => s.selectHotbar);
  const setHotbarSlot = useGameStore((s) => s.setHotbarSlot);
  const setCreative = useGameStore((s) => s.setCreative);

  useEffect(() => {
    void init();
  }, [init]);

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
    };
  }, []);

  // Disable browser native context menu everywhere in the web client
  useEffect(() => {
    const onCtx = (e: MouseEvent) => e.preventDefault();
    window.addEventListener('contextmenu', onCtx);
    return () => window.removeEventListener('contextmenu', onCtx);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (useGameStore.getState().chatOpen) return;
      if (e.key === 'Escape') {
        closeWindowAtCursor();
        return;
      }
      const kb = useGameStore.getState().keybindings;
      const panOn = useGameStore.getState().wasdPan;
      const k = e.key.toLowerCase();
      const panKeys = [kb.panForward, kb.panBackward, kb.panLeft, kb.panRight]
        .map((b) => (b || '').toLowerCase())
        .filter(Boolean);

      // Open Chat (T) or Command (/)
      if (k === kb.openChat.toLowerCase()) {
        e.preventDefault();
        openChat('');
        return;
      }
      if (e.key === kb.openCommand) {
        e.preventDefault();
        openChat('/');
        return;
      }

      // Toggle first-person gameplay (default V). Works even when browser Esc only releases pointer lock.
      const firstPersonKey = kb.toggleFirstPerson ? kb.toggleFirstPerson.toLowerCase() : '';
      if (firstPersonKey && k === firstPersonKey) {
        if (e.repeat) return;
        e.preventDefault();
        const st = useGameStore.getState();
        if (st.playerControlMode === 'firstPerson') void st.exitPlayerControl();
        else void st.enterPlayerControl('firstPerson');
        return;
      }

      // Suppress single-key shortcuts while the pressed key is bound to camera panning (W/A/S/D by default)
      if (panOn && panKeys.includes(k)) {
        return;
      }

      // Hotbar 1-9 (customizable; when hovering an inventory item, move it directly to that hotbar slot!)
      for (let i = 0; i < 9; i++) {
        const action = `hotbar${i + 1}` as KeyAction;
        if (k === kb[action].toLowerCase()) {
          const hovered = useGameStore.getState().hoveredInvItem;
          if (hovered) {
            e.preventDefault();
            void setHotbarSlot(i, hovered).then(() => selectHotbar(i));
          } else {
            void selectHotbar(i);
          }
          return;
        }
      }

      if (k === kb.toggleJei.toLowerCase()) togglePanel('jei');
      else if (k === kb.toggleWorkbench.toLowerCase()) togglePanel('workbenchDock');
      else if (k === kb.toggleAe2.toLowerCase()) {
        // Default binding is Tab: keep focus where it is instead of tabbing through the page
        e.preventDefault();
        togglePanel('ae2');
      } else if (k === kb.toggleQuests.toLowerCase()) togglePanel('quests');
      else if (k === kb.toggleGhost.toLowerCase()) {
        const cur = useGameStore.getState().showGhostPreview;
        setShowGhostPreview(!cur);
      } else if (k === kb.toggleCreative.toLowerCase()) {
        const p = useGameStore.getState().player;
        if (p) void setCreative(!p.creative);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectHotbar, setHotbarSlot, togglePanel, closeWindowAtCursor, setShowGhostPreview, setCreative, openChat]);

  return (
    <div className="app-shell" style={{ ['--ui-scale' as string]: String(uiScale) }}>
      <header className={`topbar${accountMenuOpen ? ' account-menu-open' : ''}`}>
        <div className="brand">
          <span className="brand-logo">◆</span>
          <div className="brand-text">
            <div className="brand-title">
              WEB MODPACKS <span className="brand-ver">v{APP_VERSION}</span>
            </div>
            <div className="brand-sub">
              MC {handshake?.mcVersion ?? '1.21.1'} · {handshake?.loaderVersion ?? 'neoforge'} · {handshake?.tps ?? 20} TPS
            </div>
          </div>
        </div>

        <nav className="top-nav" aria-label="主导航">
          {/* 主要面板 */}
          <button
            className={`nav-btn ${ui.workbenchDock ? 'active' : ''}`}
            onClick={() => togglePanel('workbenchDock')}
            title={`打开 / 关闭工作台与背包 (${keybindings.toggleWorkbench.toUpperCase()})`}
          >
            工作台/背包 <kbd>{keybindings.toggleWorkbench.toUpperCase()}</kbd>
          </button>
          <button
            className={`nav-btn ${ui.jei ? 'active' : ''}`}
            onClick={() => togglePanel('jei')}
            title={`打开 / 关闭 JEI 物品列表 (${keybindings.toggleJei.toUpperCase()})`}
          >
            JEI <kbd>{keybindings.toggleJei.toUpperCase()}</kbd>
          </button>
          <button
            className={`nav-btn ${ui.ae2 ? 'active' : ''}`}
            onClick={() => togglePanel('ae2')}
            title={`打开 / 关闭 ME 终端 (${keybindings.toggleAe2.toUpperCase()})`}
          >
            ME 终端 <kbd>{keybindings.toggleAe2.toUpperCase()}</kbd>
          </button>
          <button
            className={`nav-btn ${ui.quests ? 'active' : ''}`}
            onClick={() => togglePanel('quests')}
            title={`打开 / 关闭任务书 (${keybindings.toggleQuests.toUpperCase()})`}
          >
            任务书 <kbd>{keybindings.toggleQuests.toUpperCase()}</kbd>
          </button>
          <button
            className={`nav-btn chat-open-btn ${chatOpen ? 'active' : ''}`}
            onClick={() => openChat('')}
            title="打开聊天栏（可输入聊天内容或 /指令）"
            aria-pressed={chatOpen}
          >
            聊天 <kbd>{keybindings.openChat.toUpperCase()}</kbd>
          </button>

          <span className="nav-divider" aria-hidden="true" />

          {/* 次要操作 */}
          <button
            className={`nav-btn ui-mode-toggle ${uiRenderMode === 'vanilla' ? 'is-vanilla' : 'is-real'}`}
            onClick={() => toggleUiRenderMode()}
            title="切换模组界面渲染方式：原版渲染（MC 原版纹理/像素风 GUI） / 框架 UI（Web 自绘交互面板）。原版渲染窗口顶部滑条可调整 GUI 像素倍率"
          >
            {uiRenderMode === 'vanilla' ? '🟫 原版渲染' : '🧩 框架UI'}
          </button>
          <button
            className={`nav-btn ${musicOpen ? 'active' : ''}`}
            onClick={() => setMusicOpen((o) => !o)}
            title="打开 / 关闭原版 BGM 播放器：点选曲目、随机播放、独立音乐音量（关闭面板后音乐继续播放）"
            aria-pressed={musicOpen}
            aria-controls="music-player-panel"
          >
            🎵 音乐
          </button>
          <button
            className={`nav-btn ${logsOpen ? 'active' : ''}`}
            onClick={() => setLogsOpen((o) => !o)}
            title="查看客户端与 RPC 错误日志（红色角标为错误数量）"
          >
            📜 日志
            {logErrorCount > 0 && (
              <span className="nav-badge err">{logErrorCount > 99 ? '99+' : logErrorCount}</span>
            )}
          </button>
          {authInfo?.loggedIn && (authInfo.isOp || player?.isOp) && (
            <button
              className={`nav-btn ${ui.adminOps ? 'active' : ''}`}
              onClick={() => togglePanel('adminOps')}
              title="OP 专属：服务器运维状态、会话管理与操作审计日志"
            >
              🛡 运维
            </button>
          )}
          <button
            className="nav-btn server-btn"
            onClick={() => togglePanel('serverList')}
            title={`切换或添加后端 MC 服务器地址（共用端口，默认 25565）${activeServer ? ` · 当前：${activeServer}` : ''}`}
          >
            <span aria-hidden="true">🌐</span>
            <span className="server-label">{activeServer ? activeServer : (handshake?.mode === 'mock' ? '离线预览' : '服务器')}</span>
          </button>
          <button className="nav-btn" onClick={returnToPortal} title="返回登录与服务器选择入口">
            ⌂ 入口
          </button>

          <span className="nav-divider" aria-hidden="true" />

          {player && authInfo?.loggedIn && (player.isOp || authInfo.isOp) && (
            <button
              className={`nav-btn creative-toggle ${player.creative ? 'is-creative' : ''}`}
              onClick={() => void setCreative(!player.creative)}
              title="切换生存 / 创造模式（OP 专属：支持无限放置、中键吸取任意方块、JEI 一键拿取）"
            >
              {player.creative ? '★ 创造模式' : '⛏ 生存模式'}
            </button>
          )}

          {player?.loggedIn && (
            <button
              className={`nav-btn first-person-toggle ${playerControlMode === 'firstPerson' ? 'active is-first-person' : ''}`}
              disabled={player.executionMode !== 'shadow'}
              aria-pressed={playerControlMode === 'firstPerson'}
              onClick={() => {
                if (playerControlMode === 'firstPerson') void exitPlayerControl();
                else void enterPlayerControl('firstPerson');
              }}
              title={
                playerControlMode === 'firstPerson'
                  ? `退出第一视角（${(keybindings.toggleFirstPerson || 'V').toUpperCase()} / Esc）`
                  : player.executionMode !== 'shadow'
                    ? '真实 MC 客户端正在在线游玩，无法由网页接管该角色'
                    : `进入第一视角游玩（${(keybindings.toggleFirstPerson || 'V').toUpperCase()}）：WASD 移动 · 空格跳跃 · Shift 潜行 · Ctrl 疾跑 · 鼠标转视角`
              }
            >
              {playerControlMode === 'firstPerson' ? '👁 退出第一视角' : '👁 第一视角'}
            </button>
          )}

          {/* 账号入口：账号信息 + 控制面板 */}
          <AccountMenu open={accountMenuOpen} onOpenChange={setAccountMenuOpen} />
        </nav>
      </header>

      <main
        className={`workspace map-layout-${mapLayout} ${mapVisible ? 'map-visible' : 'map-hidden'}`}
        style={
          {
            // On phones JEI floats above the world instead of docking, so it never shrinks the canvas.
            '--clip-right': `${ui.jei && !mobileTouchUi ? Math.round(340 * uiScale) : 0}px`,
            // Phones keep the 3D viewport fixed while the backpack drawer overlays it.
            '--clip-bottom': `${mobileTouchUi ? 46 : Math.round((ui.workbenchDock ? 238 : 46) * uiScale)}px`,
            '--mobile-jei-width': `${mobileJeiRegionWidth(viewportWidth)}px`,
          } as React.CSSProperties
        }
      >
        <div className="canvas-stage">
          <WorldCanvas />
        </div>

        <div className="viewport-overlay">
            <StatusHud />
            <PlayerControlHud />

            {jade && (() => {
              const isCableBus = jade.state.id === 'ae2:cable_bus';
              const cb = isCableBus
                ? (jade.blockEntity?.extra?.cableBus as
                    | {
                        cableItem?: string;
                        cableType?: string;
                        usedChannels?: number;
                        powered?: boolean;
                        parts?: Record<string, { itemId?: string; online?: boolean; powered?: boolean; hasChannel?: boolean }>;
                      }
                    | undefined)
                : undefined;
              const matchedHover =
                isCableBus &&
                hoverPart &&
                hoverPart.x === jade.pos.x &&
                hoverPart.y === jade.pos.y &&
                hoverPart.z === jade.pos.z
                  ? hoverPart
                  : null;
              const partOnSide = matchedHover?.side ? cb?.parts?.[matchedHover.side] : undefined;
              const fallbackPartEntry = !cb?.cableItem && cb?.parts ? Object.entries(cb.parts)[0] : undefined;
              const displayId = isCableBus
                ? (matchedHover?.itemId || partOnSide?.itemId || cb?.cableItem || fallbackPartEntry?.[1]?.itemId || jade.state.id)
                : jade.state.id;
              const displayTitle = isCableBus && displayId !== 'ae2:cable_bus'
                ? getLocalizedNameFromMap(displayId, itemMap, jade.name)
                : (jade.nameZh || getLocalizedNameFromMap(jade.state.id, itemMap, jade.name));
              const maxChannels = (cb?.cableType ?? '').toUpperCase().includes('DENSE') ? 32 : 8;
              const faceZhMap: Record<string, string> = {
                north: '北',
                south: '南',
                east: '东',
                west: '西',
                up: '上',
                down: '下',
              };
              const scalarExtras = jade.blockEntity?.extra
                ? Object.entries(jade.blockEntity.extra).filter(([, v]) => v !== null && v !== undefined && typeof v !== 'object')
                : [];
              const drawerExtra = jade.blockEntity?.extra?.drawer as
                | {
                    locked?: boolean;
                    voidUpgrade?: boolean;
                    creative?: boolean;
                    slots?: Array<{ index: number; itemId: string; count: number; limit: number; fluid?: boolean }>;
                  }
                | undefined;
              return (
                <div className="jade-hud">
                  <ItemBadge id={displayId} size={32} />
                  <div className="jade-body">
                    <div className="jade-title">
                      {displayTitle} <span className="jade-mod">[{jade.modName}]</span>
                    </div>
                    <div className="jade-sub">
                      {displayId} · ({jade.pos.x}, {jade.pos.y}, {jade.pos.z})
                      {matchedHover?.side ? ` · ${faceZhMap[matchedHover.side] ?? matchedHover.side}面` : ''}
                      {jade.state.waterlogged ? ' · 含水' : ''}
                    </div>
                    {jade.blockEntity && (
                      <div className="jade-nbt">
                        {jade.blockEntity.customName ? <span>「{jade.blockEntity.customName}」 </span> : null}
                        {jade.blockEntity.energy ? (
                          <span>
                            能量 {formatCount(jade.blockEntity.energy.stored)}/{formatCount(jade.blockEntity.energy.capacity)}{' '}
                            {jade.blockEntity.energy.unit ?? 'FE'}{' '}
                          </span>
                        ) : null}
                        {drawerExtra && (
                          <>
                            {(drawerExtra.slots ?? []).map((ds) => (
                              <span key={`dr-${ds.index}`} className="jade-kv">
                                {ds.itemId ? getLocalizedNameFromMap(ds.itemId, itemMap) : `空槽#${ds.index + 1}`}:{' '}
                                {ds.count.toLocaleString()}/{ds.limit > 0 ? ds.limit.toLocaleString() : '∞'}
                                {ds.fluid ? ' mB' : ''}
                              </span>
                            ))}
                            {drawerExtra.locked && <span className="jade-kv">🔒已锁定</span>}
                            {drawerExtra.voidUpgrade && <span className="jade-kv">🕳虚空</span>}
                            {drawerExtra.creative && <span className="jade-kv">★创造</span>}
                          </>
                        )}
                        {isCableBus && cb && (
                          <>
                            {partOnSide ? (
                              <span className="jade-kv">
                                状态: {partOnSide.hasChannel ? '设备在线' : partOnSide.powered ? '已供电（缺频道）' : '未供电'}
                              </span>
                            ) : (
                              <>
                                {cb.usedChannels !== undefined && (
                                  <span className="jade-kv">
                                    频道: {cb.usedChannels}/{maxChannels}
                                  </span>
                                )}
                                <span className="jade-kv">{cb.powered ? '已供电' : '未供电'}</span>
                              </>
                            )}
                            {cb.parts && Object.keys(cb.parts).length > 0 && !matchedHover?.side && (
                              <span className="jade-kv">
                                部件: {Object.entries(cb.parts)
                                  .map(([side, p]) => `${faceZhMap[side] ?? side}:${getLocalizedNameFromMap(p.itemId ?? '', itemMap)}`)
                                  .join(' / ')}
                              </span>
                            )}
                          </>
                        )}
                        {scalarExtras.map(([k, v]) => (
                          <span key={k} className="jade-kv">
                            {k}: {String(v)}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              );
            })()}

            <DropsWidget />

            <ChatOverlay />
        </div>

        <div className="dock-region">
          <WorkbenchDock />
        </div>

        {ui.jei && (
          <div className="jei-region">
            <JeiPanel />
          </div>
        )}

        <MinimapPanel />
        <TeamsPanel />

        <MachineModal />
        <FluxNetworkModal />
        <Ae2Terminal />
        <Ae2PatternAccessTerminal />
        <Ae2CraftRequestModal />
        <Ae2CraftingCpuModal />
        <JeiRecipePopover />
      </main>

      <CreateFilterModal />
      {ui.quests && <QuestBook />}
      {ui.keybindings && <KeybindingsModal />}
      {ui.login && <LoginModal />}
      {ui.serverList && <ServerListModal />}
      {ui.adminOps && <AdminOpsModal />}
      {logsOpen && <LogPanel onClose={() => setLogsOpen(false)} />}
      {musicOpen && <MusicPlayerPanel onClose={() => setMusicOpen(false)} />}
      {!enteredWorld && <EntryPortal />}
      <DirectTlsConfirmModal />
      <ItemTooltipOverlay />
      <DragGhostOverlay />
    </div>
  );
}
