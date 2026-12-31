import { useEffect, useState } from 'react';
import {
  DEFAULT_KEYBINDINGS,
  DEFAULT_MOUSE_BINDINGS,
  KEYBIND_META,
  MOUSE_BIND_META,
  formatMouseBinding,
  type KeyAction,
  type MouseAction,
  useGameStore,
} from '../store/gameStore';

function formatKey(k: string): string {
  if (!k) return '未绑定';
  if (k === ' ') return 'Space';
  if (k === '`') return '~ / `';
  return k.length === 1 ? k.toUpperCase() : k;
}

export function KeybindingsModal() {
  const keybindings = useGameStore((s) => s.keybindings);
  const mouseBindings = useGameStore((s) => s.mouseBindings);
  const setKeybinding = useGameStore((s) => s.setKeybinding);
  const setMouseBinding = useGameStore((s) => s.setMouseBinding);
  const resetKeybindings = useGameStore((s) => s.resetKeybindings);
  const togglePanel = useGameStore((s) => s.togglePanel);

  const [listening, setListening] = useState<KeyAction | null>(null);
  const [listeningMouse, setListeningMouse] = useState<MouseAction | null>(null);

  useEffect(() => {
    if (!listening) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setKeybinding(listening, '');
        setListening(null);
        return;
      }
      if (e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta') return;
      const normalized = e.code === 'Backquote' ? '`' : e.key.length === 1 ? e.key.toLowerCase() : e.key;
      setKeybinding(listening, normalized);
      setListening(null);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [listening, setKeybinding]);

  useEffect(() => {
    if (!listeningMouse) return;
    const onPointerDown = (e: PointerEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const button = (e.button === 0 || e.button === 1 || e.button === 2 ? e.button : 0) as 0 | 1 | 2;
      setMouseBinding(listeningMouse, {
        button,
        ...(e.shiftKey ? { shift: true } : {}),
        ...(e.altKey ? { alt: true } : {}),
        ...(e.ctrlKey ? { ctrl: true } : {}),
      });
      setListeningMouse(null);
    };
    const onContext = (e: MouseEvent) => e.preventDefault();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setListeningMouse(null);
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('contextmenu', onContext, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('contextmenu', onContext, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [listeningMouse, setMouseBinding]);

  const actions = Object.keys(DEFAULT_KEYBINDINGS) as KeyAction[];
  const mouseActions = Object.keys(DEFAULT_MOUSE_BINDINGS) as MouseAction[];

  return (
    <div className="modal-backdrop" onClick={() => togglePanel('keybindings', false)}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <div className="modal-title">⌨ 键位与鼠标设置</div>
            <div className="modal-sub">
              点击按钮后按新键重绑；按 Esc 可清除该按键绑定（设为未绑定）；鼠标绑定按 Esc 仅取消。鼠标键可组合 Shift/Alt/Ctrl
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button className="mini-btn" onClick={() => resetKeybindings()}>
              恢复默认
            </button>
            <button className="icon-btn" onClick={() => togglePanel('keybindings', false)}>
              ×
            </button>
          </div>
        </div>

        <div className="keybind-section-title">鼠标操作绑定</div>
        <div className="keybind-list" style={{ marginBottom: 14 }}>
          {mouseActions.map((action) => {
            const meta = MOUSE_BIND_META[action];
            const isListening = listeningMouse === action;
            return (
              <div key={action} className="keybind-row">
                <div className="keybind-label">
                  <span>{meta.label}</span>
                  {meta.hint && <span className="panel-sub">{meta.hint}</span>}
                </div>
                <button
                  className={`keybind-btn mouse-bind-btn ${isListening ? 'listening' : ''}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setListening(null);
                    setListeningMouse(isListening ? null : action);
                  }}
                >
                  {isListening ? '请点击鼠标…' : formatMouseBinding(mouseBindings[action])}
                </button>
              </div>
            );
          })}
        </div>

        <div className="keybind-section-title">键盘快捷键绑定</div>
        <div className="keybind-list">
          {actions.map((action) => {
            const meta = KEYBIND_META[action];
            const isListening = listening === action;
            return (
              <div key={action} className="keybind-row">
                <div className="keybind-label">
                  <span>{meta.label}</span>
                  {meta.hint && <span className="panel-sub">{meta.hint}</span>}
                </div>
                <button
                  className={`keybind-btn ${isListening ? 'listening' : ''}`}
                  onClick={() => {
                    setListeningMouse(null);
                    setListening(isListening ? null : action);
                  }}
                >
                  {isListening ? '请按键…' : formatKey(keybindings[action])}
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
