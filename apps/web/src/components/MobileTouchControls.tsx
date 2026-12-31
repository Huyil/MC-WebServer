import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import {
  MOBILE_TOUCH_BUTTONS,
  MOBILE_TOUCH_HINTS,
  type MobileTouchControlBridge,
  type MobileTouchMode,
} from '../lib/mobile-input';
import { useGameStore } from '../store/gameStore';

interface MobileTouchControlsProps {
  bridgeRef: RefObject<MobileTouchControlBridge | null>;
}

const TAP_LATCH_MS = 320;
const RELEASE_GRACE_MS = 320;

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

  const [held, setHeld] = useState<MobileTouchMode | null>(null);
  const [graceMode, setGraceMode] = useState<MobileTouchMode | null>(null);
  const [latched, setLatched] = useState(false);
  const heldRef = useRef<{ pointerId: number; mode: MobileTouchMode; startedAt: number } | null>(null);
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
    const cur = heldRef.current;
    if (cur) {
      heldRef.current = null;
      setHeld(null);
      bridgeRef.current?.release(cur.mode);
    }
    cancelGrace(true);
  }, [active, bridgeRef]);

  useEffect(() => {
    return () => {
      const cur = heldRef.current;
      if (cur) {
        heldRef.current = null;
        bridgeRef.current?.release(cur.mode);
      }
      cancelGrace(true);
    };
  }, [bridgeRef]);

  if (!active) return null;

  const beginHold = (mode: MobileTouchMode, e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    if (heldRef.current) return;
    cancelGrace(false);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    heldRef.current = { pointerId: e.pointerId, mode, startedAt: performance.now() };
    setHeld(mode);
    bridgeRef.current?.press(mode);
  };

  const endHold = (mode: MobileTouchMode, e: ReactPointerEvent<HTMLButtonElement>, cancelled: boolean) => {
    const cur = heldRef.current;
    if (!cur || cur.mode !== mode || cur.pointerId !== e.pointerId) return;
    e.preventDefault();
    e.stopPropagation();
    heldRef.current = null;
    setHeld(null);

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

  return (
    <div className="mobile-touch-layer" data-touch-active={effective ?? 'default'} data-observe-latched={latched ? '1' : '0'}>
      <div className={`mobile-touch-hint mode-${effective ?? 'default'}`} role="status" aria-live="polite">
        <span className="mobile-touch-hint-dot" aria-hidden="true" />
        <span>{MOBILE_TOUCH_HINTS[effective ?? 'default']}</span>
      </div>
      <div className="mobile-touch-pad" role="group" aria-label="左手触控操作">
        {MOBILE_TOUCH_BUTTONS.map((b) => {
          const pressed = held === b.mode;
          const inGrace = !held && graceMode === b.mode;
          const isActive = pressed || inGrace || (!held && !graceMode && latched && b.mode === 'observe');
          return (
            <button
              key={b.mode}
              type="button"
              className={`mobile-touch-btn${isActive ? ' active' : ''}${pressed ? ' pressed' : ''}${latched && b.mode === 'observe' ? ' latched' : ''}`}
              data-mode={b.mode}
              data-active={isActive ? '1' : '0'}
              aria-label={`${b.label}：${b.hint}`}
              aria-pressed={isActive}
              title={b.hint}
              onPointerDown={(e) => beginHold(b.mode, e)}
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
        })}
      </div>
    </div>
  );
}
