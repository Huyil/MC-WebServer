import { useGameStore } from '../store/gameStore';

export function PlayerControlHud() {
  const mode = useGameStore((s) => s.playerControlMode);
  const moving = useGameStore((s) => s.playerControlMoving);
  const destination = useGameStore((s) => s.playerControlDestination);
  const pointerLocked = useGameStore((s) => s.pointerLocked);
  const player = useGameStore((s) => s.player);
  const exitPlayerControl = useGameStore((s) => s.exitPlayerControl);
  const stopPlayerMove = useGameStore((s) => s.stopPlayerMove);
  const focusControlledPlayer = useGameStore((s) => s.focusControlledPlayer);

  if (!player?.loggedIn) return null;

  if (mode === 'firstPerson') {
    return (
      <>
        <div className={`pc-crosshair${pointerLocked ? '' : ' is-unlocked'}`} aria-hidden="true">
          <span className="pc-crosshair-h" />
          <span className="pc-crosshair-v" />
          <span className="pc-crosshair-dot" />
        </div>
        {!pointerLocked && (
          <div className="pc-paused-hint" role="status">
            <div className="pc-paused-title">点击画面继续控制视角</div>
            <div className="pc-paused-sub">按 V 或 Esc 退出第一视角</div>
          </div>
        )}
        <div className="pc-hud pc-hud-fp" role="status">
          <span className="pc-dot" aria-hidden="true" />
          <span className="pc-title">第一视角操控中</span>
          {pointerLocked ? (
            <span className="pc-keys">
              <kbd>WASD</kbd> 移动
              <kbd>空格</kbd> 跳跃
              <kbd>Shift</kbd> 潜行
              <kbd>Ctrl</kbd> 疾跑
              <kbd>左键</kbd> 挖掘 / 攻击
              <kbd>右键</kbd> 使用 / 放置
              <kbd>鼠标</kbd> 转动视角
            </span>
          ) : (
            <span className="pc-keys">鼠标未锁定：点击画面继续 · <kbd>V</kbd> / <kbd>Esc</kbd> 退出</span>
          )}
          <button
            type="button"
            className="pc-btn pc-btn-exit"
            onClick={() => void exitPlayerControl()}
            title="退出第一视角，返回自由相机 (V / Esc)"
          >
            退出第一视角 <kbd>V / Esc</kbd>
          </button>
        </div>
      </>
    );
  }

  if (!moving) return null;

  return (
    <div className="pc-hud pc-hud-rts" role="status">
      <span className="pc-dot" aria-hidden="true" />
      <span className="pc-title">
        角色移动中
        {destination ? ` → (${Math.floor(destination.x)}, ${Math.floor(destination.y)}, ${Math.floor(destination.z)})` : '…'}
      </span>
      <span className="pc-actions">
        <button
          type="button"
          className="pc-btn"
          onClick={focusControlledPlayer}
          title="把自由相机移到角色当前位置"
        >
          定位角色
        </button>
        <button
          type="button"
          className="pc-btn pc-btn-exit"
          onClick={() => void stopPlayerMove()}
          title="立即停止寻路移动"
        >
          停止移动
        </button>
      </span>
    </div>
  );
}
