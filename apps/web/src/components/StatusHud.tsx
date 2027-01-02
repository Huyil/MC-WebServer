import { useGameStore, formatUltimineShape } from '../store/gameStore';

interface StatusChip {
  key: string;
  tone: 'accent' | 'ok' | 'warn' | 'info' | 'muted';
  icon: string;
  text: string;
  tag?: string;
  title: string;
}

export function StatusHud() {
  const player = useGameStore((s) => s.player);
  const authInfo = useGameStore((s) => s.authInfo);
  const ultimineEnabled = useGameStore((s) => s.ultimineEnabled);
  const ultimineHeld = useGameStore((s) => s.ultimineHeld);
  const ultimineShape = useGameStore((s) => s.ultimineShape);
  const showGhostPreview = useGameStore((s) => s.showGhostPreview);
  const showMobs = useGameStore((s) => s.showMobs);
  const soundEnabled = useGameStore((s) => s.soundEnabled);
  const connectionState = useGameStore((s) => s.connectionState);

  if (!player) return null;

  const chips: StatusChip[] = [];
  const heldItemId = player.hotbar?.[player.selectedHotbar ?? 0] ?? null;
  if (heldItemId === 'create:belt_connector' && player.beltFirstShaft) {
    const fs = player.beltFirstShaft;
    chips.push({
      key: 'create-belt-pending',
      tone: 'ok',
      icon: '🔗',
      tag: '传送带',
      text: `起点 (${fs.x}, ${fs.y}, ${fs.z}) · 右键另一根同轴传动杆连接 · Shift+右键取消`,
      title: '已选定机械传送带起点传动杆。将鼠标悬停到另一根同轴且对齐的传动杆（距离 ≤ 20 格且路径无阻挡）可看到绿色粒子预览，右键即可连接；Shift+右键取消起点。',
    });
  }
  if (ultimineEnabled || ultimineHeld) {
    const shapeZh = formatUltimineShape(ultimineShape);
    chips.push({
      key: 'ultimine',
      tone: 'accent',
      icon: '⛏',
      tag: ultimineHeld ? '按住' : '常开',
      text: `连锁模式 · ${shapeZh}`,
      title: `FTB Ultimine 连锁采集：${ultimineHeld ? '按住触发中' : '常驻开启'}，当前形状「${shapeZh}」。可在右上角账号菜单的控制面板中切换形状。`,
    });
  }
  if (showGhostPreview) {
    chips.push({
      key: 'ghost',
      tone: 'ok',
      icon: '👻',
      text: '放置虚影',
      title: '预计放置方块虚影预览已开启',
    });
  }
  if (player.creative) {
    chips.push({
      key: 'creative',
      tone: 'warn',
      icon: '★',
      text: '创造模式',
      title: '当前处于 OP 创造模式（无限放置、中键吸取方块、JEI 一键拿取）',
    });
  }
  if (!authInfo?.loggedIn) {
    const guestBuild = Boolean(authInfo?.guestBuildEnabled);
    chips.push({
      key: 'observer',
      tone: 'info',
      icon: '👁',
      text: guestBuild ? '临时访客 · 出生点可编辑' : '观察者 · 未登录',
      title: guestBuild
        ? '临时访客可在出生点领地内放置、破坏方块并使用方块；出生点范围外仍需登录皮肤站账号。'
        : '当前为未登录观察者只读模式。点击右上角账号按钮 →「刷新登录」或「登录 / 注册」。',
    });
  }
  if (connectionState.connected && connectionState.route === 'relay') {
    chips.push({
      key: 'relay',
      tone: 'info',
      icon: '🔀',
      text: '云端中转',
      title: '目标服务器直连不可用（如自签证书），已自动通过云端中转安全连接。',
    });
  }
  if (!showMobs) {
    chips.push({
      key: 'mobs-hidden',
      tone: 'muted',
      icon: '🐾',
      text: '生物隐藏',
      title: '视野内的 3D 生物实体已隐藏（可在账号菜单的控制面板中重新开启）',
    });
  }
  if (!soundEnabled) {
    chips.push({
      key: 'muted',
      tone: 'muted',
      icon: '🔇',
      text: '音效关闭',
      title: 'Web 音效已关闭（可在账号菜单的控制面板中重新开启）',
    });
  }

  if (chips.length === 0) return null;

  return (
    <div className="status-hud" aria-label="当前状态">
      {chips.map((c) => (
        <span key={c.key} className={`status-chip tone-${c.tone}`} title={c.title}>
          {c.tag && <span className="status-chip-tag">{c.tag}</span>}
          <span className="status-chip-icon" aria-hidden="true">
            {c.icon}
          </span>
          <span className="status-chip-text">{c.text}</span>
        </span>
      ))}
    </div>
  );
}
