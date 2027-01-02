import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import {
  MOBILE_TOUCH_BUTTONS,
  MOBILE_TOUCH_HINTS,
  type MobileTouchControlBridge,
  type MobileTouchMode,
} from '../lib/mobile-input';
import { DEFAULT_HOME_COMMAND, normalizeHomeCommand, useGameStore } from '../store/gameStore';

interface MobileTouchControlsProps {
  bridgeRef: RefObject<MobileTouchControlBridge | null>;
}

const TAP_LATCH_MS = 320;
const RELEASE_GRACE_MS = 320;
const ORBIT_DRAG_DEADZONE = 10;
const ORBIT_DRAG_MODES = new Set<MobileTouchMode>(['place', 'break']);

function TouchIcon({ mode }: { mode: MobileTouchMode }) {
  if (mode === 'observe') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M2.5 12s3.4-6 9.5-6 9.5 6 9.5 6-3.4 6-9.5 6-9.5-6-9.5-6Z" />
        <circle cx="12" cy="12" r="2.8" />
      </svg>
    );
  }
  if (mode === 'rotate') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M20 12a8 8 0 1 1-2.3-5.6" />
        <path d="M20 4v5h-5" />
      </svg>
    );
  }
  if (mode === 'pan') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 3v18M3 12h18" />
        <path d="m9 6 3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3" />
      </svg>
    );
  }
  if (mode === 'lift') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 3v18" />
        <path d="m8 7 4-4 4 4M8 17l4 4 4-4" />
        <path d="M4 12h16" />
      </svg>
    );
  }
  if (mode === 'break') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 20 15.5 8.5" />
        <path d="M8.5 5.5c3.4-2.2 7.7-1.5 10.8 1.6l-3.1 3.1c-1.6-1.6-3.6-2.1-5.5-1.5" />
        <path d="m14 10 5 5" />
      </svg>
    );
  }
  if (mode === 'ultimine') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M13.2 2.5 4.5 13.8h6.1l-1 7.7 8.9-12h-6.2l.9-7Z" />
      </svg>
    );
  }
  if (mode === 'home') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M3 11.5 12 4l9 7.5" />
        <path d="M5.5 10.5V20h13v-9.5" />
        <path d="M10 20v-5h4v5" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z" />
      <path d="m4.3 7.7 7.7 4.4 7.7-4.4M12 12.1V21" />
    </svg>
  );
}

export function MobileTouchControls({ bridgeRef }: MobileTouchControlsProps) {
  const enteredWorld = useGameStore((s) => s.enteredWorld);
  const chatOpen = useGameStore((s) => s.chatOpen);
  const active = enteredWorld && !chatOpen;

  const homeCommand = useGameStore((s) => s.homeCommand);
  const skyblockBuilder = useGameStore((s) => s.handshake?.capabilities?.skyblockBuilder);
  const homeIsDefaultSkyCommand = normalizeHomeCommand(homeCommand) === DEFAULT_HOME_COMMAND;
  // Servers without SkyblockBuilder disable the default /sky home shortcut; a custom command
  // configured in settings (e.g. /spawn) still works.
  const homeDisabled = skyblockBuilder === false && homeIsDefaultSkyCommand;

  const [held, setHeld] = useState<MobileTouchMode | null>(null);
  const [graceMode, setGraceMode] = useState<MobileTouchMode | null>(null);
  const [latched, setLatched] = useState(false);
  const [orbiting, setOrbiting] = useState(false);
  const [homeConfirmOpen, setHomeConfirmOpen] = useState(false);
  const homeConfirmRef = useRef<HTMLDivElement | null>(null);
  const homeButtonRef = useRef<HTMLButtonElement | null>(null);
  const heldRef = useRef<{
    pointerId: number;
    mode: MobileTouchMode;
    startedAt: number;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    orbiting: boolean;
  } | null>(null);
  const graceRef = useRef<{ mode: MobileTouchMode; timer: number } | null>(null);
  const latchedRef = useRef(false);

  const cancelGrace = (release: boolean) => {
    const grace = graceRef.current;
    if (!grace) return;
    window.clearTimeout(grace.timer);
    graceRef.current = null;
    setGraceMode(null);
    if (release) bridgeRef.current?.release(grace.mode);
  };

  useEffect(() => {
    if (active) return;
    setHomeConfirmOpen(false);
    const cur = heldRef.current;
    if (cur) {
      heldRef.current = null;
      setHeld(null);
      setOrbiting(false);
      bridgeRef.current?.release(cur.mode);
    }
    cancelGrace(true);
  }, [active, bridgeRef]);

  useEffect(() => {
    if (!homeConfirmOpen) return;
    const onOutsideDown = (e: PointerEvent) => {
      const target = e.target instanceof Node ? e.target : null;
      if (target && (homeConfirmRef.current?.contains(target) || homeButtonRef.current?.contains(target))) return;
      setHomeConfirmOpen(false);
    };
    window.addEventListener('pointerdown', onOutsideDown, true);
    return () => window.removeEventListener('pointerdown', onOutsideDown, true);
  }, [homeConfirmOpen]);

  useEffect(() => {
    return () => {
      const cur = heldRef.current;
      if (cur) {
        heldRef.current = null;
        setOrbiting(false);
        bridgeRef.current?.release(cur.mode);
      }
      cancelGrace(true);
    };
  }, [bridgeRef]);

  if (!active) return null;

  const beginHold = (mode: MobileTouchMode, e: ReactPointerEvent<HTMLButtonElement>) => {
    if (mode === 'home') return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    if (heldRef.current) return;
    cancelGrace(false);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    heldRef.current = {
      pointerId: e.pointerId,
      mode,
      startedAt: performance.now(),
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      orbiting: false,
    };
    setOrbiting(false);
    setHeld(mode);
    bridgeRef.current?.press(mode);
  };

  const handleHoldMove = (mode: MobileTouchMode, e: ReactPointerEvent<HTMLButtonElement>) => {
    const cur = heldRef.current;
    if (!cur || cur.mode !== mode || cur.pointerId !== e.pointerId) return;
    if (!ORBIT_DRAG_MODES.has(mode)) return;
    e.preventDefault();
    e.stopPropagation();
    if (!cur.orbiting) {
      if (Math.hypot(e.clientX - cur.startX, e.clientY - cur.startY) < ORBIT_DRAG_DEADZONE) {
        cur.lastX = e.clientX;
        cur.lastY = e.clientY;
        return;
      }
      cur.orbiting = true;
      setOrbiting(true);
    }
    const dx = e.clientX - cur.lastX;
    const dy = e.clientY - cur.lastY;
    cur.lastX = e.clientX;
    cur.lastY = e.clientY;
    if (dx !== 0 || dy !== 0) bridgeRef.current?.orbitBy(dx, dy);
  };

  const endHold = (mode: MobileTouchMode, e: ReactPointerEvent<HTMLButtonElement>, cancelled: boolean) => {
    const cur = heldRef.current;
    if (!cur || cur.mode !== mode || cur.pointerId !== e.pointerId) return;
    e.preventDefault();
    e.stopPropagation();
    heldRef.current = null;
    setHeld(null);
    setOrbiting(false);

    if (cancelled) {
      bridgeRef.current?.release(mode);
      return;
    }
    if (mode === 'observe' && performance.now() - cur.startedAt < TAP_LATCH_MS) {
      bridgeRef.current?.release(mode);
      const next = !latchedRef.current;
      latchedRef.current = next;
      setLatched(next);
      bridgeRef.current?.setObserveLatched(next);
      return;
    }

    // Momentary modes stay active for a short grace period after the left thumb lifts, so the
    // right hand can finish its gesture without the mode snapping back to Bedrock touch.
    cancelGrace(true);
    const grace = {
      mode,
      timer: window.setTimeout(() => {
        if (graceRef.current !== grace) return;
        graceRef.current = null;
        setGraceMode(null);
        bridgeRef.current?.release(mode);
      }, RELEASE_GRACE_MS),
    };
    graceRef.current = grace;
    setGraceMode(mode);
  };

  const effective: MobileTouchMode | null = held ?? graceMode ?? (latched ? 'observe' : null);
  const primaryButtons = MOBILE_TOUCH_BUTTONS.filter((b) => !b.compact);
  const compactButtons = MOBILE_TOUCH_BUTTONS.filter((b) => b.compact);
  const executeHomeCommand = () => {
    setHomeConfirmOpen(false);
    const store = useGameStore.getState();
    const cmd = normalizeHomeCommand(store.homeCommand);
    store.pushToast('info', `执行回家指令：${cmd}`);
    void store.sendChat(cmd);
  };

  const renderButton = (b: (typeof MOBILE_TOUCH_BUTTONS)[number]) => {
    if (b.mode === 'home') {
      return (
        <button
          key={b.mode}
          ref={homeButtonRef}
          type="button"
          className={`mobile-touch-btn compact${homeConfirmOpen ? ' active' : ''}${homeDisabled ? ' disabled' : ''}`}
          data-mode="home"
          disabled={homeDisabled}
          aria-disabled={homeDisabled}
          aria-label={`${b.label}：${homeDisabled ? '当前服务器未安装 SkyblockBuilder，默认 /sky home 已禁用，可在设置中修改回家指令' : b.hint}`}
          aria-haspopup="dialog"
          aria-expanded={homeConfirmOpen}
          title={homeDisabled ? '当前服务器未安装 SkyblockBuilder；默认 /sky home 已禁用，可在设置中改为其他快捷指令' : b.hint}
          onPointerDown={(e) => {
            // No long-press判定 / native context-menu haptic on control buttons: activate on release.
            e.preventDefault();
            e.stopPropagation();
            if (homeDisabled) return;
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {}
          }}
          onPointerUp={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (homeDisabled) return;
            setHomeConfirmOpen((open) => !open);
          }}
          onPointerCancel={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onContextMenu={(e) => e.preventDefault()}
          onDragStart={(e) => e.preventDefault()}
        >
          <TouchIcon mode="home" />
          <span className="mobile-touch-btn-label">{b.label}</span>
        </button>
      );
    }
    const pressed = held === b.mode;
    const inGrace = !held && graceMode === b.mode;
    const isActive = pressed || inGrace || (!held && !graceMode && latched && b.mode === 'observe');
    const dragOrbiting = pressed && orbiting && ORBIT_DRAG_MODES.has(b.mode);
    return (
      <button
        key={b.mode}
        type="button"
        className={`mobile-touch-btn${b.compact ? ' compact' : ''}${isActive ? ' active' : ''}${pressed ? ' pressed' : ''}${dragOrbiting ? ' orbit-drag' : ''}${latched && b.mode === 'observe' ? ' latched' : ''}`}
        data-mode={b.mode}
        data-active={isActive ? '1' : '0'}
        data-orbiting={dragOrbiting ? '1' : '0'}
        aria-label={`${b.label}：${b.hint}`}
        aria-pressed={isActive}
        title={b.hint}
        onPointerDown={(e) => beginHold(b.mode, e)}
        onPointerMove={(e) => handleHoldMove(b.mode, e)}
        onPointerUp={(e) => endHold(b.mode, e, false)}
        onPointerCancel={(e) => endHold(b.mode, e, true)}
        onLostPointerCapture={(e) => endHold(b.mode, e, true)}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onContextMenu={(e) => e.preventDefault()}
      >
        <TouchIcon mode={b.mode} />
        <span className="mobile-touch-btn-label">{b.label}</span>
        {b.mode === 'observe' && latched && <span className="mobile-touch-latch-dot" aria-hidden="true" />}
      </button>
    );
  };

  return (
    <div className="mobile-touch-layer" data-touch-active={effective ?? 'default'} data-observe-latched={latched ? '1' : '0'}>
      <div className={`mobile-touch-hint mode-${effective ?? 'default'}`} role="status" aria-live="polite">
        <span className="mobile-touch-hint-dot" aria-hidden="true" />
        <span>{MOBILE_TOUCH_HINTS[effective ?? 'default']}</span>
      </div>
      <div className="mobile-touch-pad" role="group" aria-label="左手触控操作">
        {homeConfirmOpen && (
          <div
            ref={homeConfirmRef}
            className="mobile-home-confirm"
            role="dialog"
            aria-label={`确认执行回家快捷指令 ${normalizeHomeCommand(homeCommand)}`}
            title={normalizeHomeCommand(homeCommand)}
            onPointerDown={(e) => e.stopPropagation()}
            onPointerUp={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
          >
            <button
              type="button"
              className="mobile-home-btn confirm"
              aria-label={`确认执行 ${normalizeHomeCommand(homeCommand)}`}
              onPointerDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              onPointerUp={(e) => {
                e.preventDefault();
                e.stopPropagation();
                executeHomeCommand();
              }}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              onContextMenu={(e) => e.preventDefault()}
              onDragStart={(e) => e.preventDefault()}
            >
              确认
            </button>
            <button
              type="button"
              className="mobile-home-btn cancel"
              onPointerDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              onPointerUp={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setHomeConfirmOpen(false);
              }}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              onContextMenu={(e) => e.preventDefault()}
              onDragStart={(e) => e.preventDefault()}
            >
              取消
            </button>
          </div>
        )}
        {primaryButtons.map(renderButton)}
        <div className="mobile-touch-compact-row" role="group" aria-label="辅助视角操作">
          {compactButtons.map(renderButton)}
        </div>
      </div>
    </div>
  );
}
