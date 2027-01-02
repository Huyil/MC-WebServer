import { useEffect, useMemo, useRef, useState } from 'react';
import { useGameStore } from '../store/gameStore';

type FeedItem =
  | { kind: 'chat'; key: string; ts: number; sender: string; text: string }
  | { kind: 'command' | 'system' | 'error'; key: string; ts: number; text: string }
  | { kind: 'notice-info' | 'notice-success' | 'notice-error'; key: string; ts: number; text: string };

const NOTICE_TAG: Record<'notice-info' | 'notice-success' | 'notice-error', string> = {
  'notice-info': '提示',
  'notice-success': '完成',
  'notice-error': '错误',
};

export function ChatOverlay() {
  const messages = useGameStore((s) => s.chatMessages);
  const notices = useGameStore((s) => s.chatNotices);
  const chatOpen = useGameStore((s) => s.chatOpen);
  const chatDraft = useGameStore((s) => s.chatDraft);
  const connected = useGameStore((s) => s.connected);
  const connectionState = useGameStore((s) => s.connectionState);
  const loading = useGameStore((s) => s.loading);
  const error = useGameStore((s) => s.error);
  const closeChat = useGameStore((s) => s.closeChat);
  const sendChat = useGameStore((s) => s.sendChat);
  const reconnectNow = useGameStore((s) => s.reconnectNow);
  const refreshAll = useGameStore((s) => s.refreshAll);

  const [input, setInput] = useState('');
  const [sentHistory, setSentHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);
  const [nowTs, setNowTs] = useState(() => Date.now());

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const feedItems = useMemo<FeedItem[]>(() => {
    const merged: FeedItem[] = [];
    for (const m of messages) {
      if (m.kind === 'chat') {
        merged.push({ kind: 'chat', key: `chat:${m.id}`, ts: m.ts, sender: m.sender ?? '玩家', text: m.text });
      } else {
        merged.push({ kind: m.kind, key: `chat:${m.id}`, ts: m.ts, text: m.text });
      }
    }
    for (const n of notices) {
      merged.push({
        kind: n.level === 'success' ? 'notice-success' : n.level === 'error' ? 'notice-error' : 'notice-info',
        key: `notice:${n.id}`,
        ts: n.ts,
        text: n.message,
      });
    }
    merged.sort((a, b) => a.ts - b.ts);
    return merged.slice(-120);
  }, [messages, notices]);

  useEffect(() => {
    if (chatOpen) {
      setInput(chatDraft);
      setHistIdx(-1);
      window.setTimeout(() => {
        const el = inputRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }, 0);
    }
  }, [chatOpen, chatDraft]);

  useEffect(() => {
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [feedItems, chatOpen]);

  // Periodic fade clock when chat is closed
  useEffect(() => {
    if (chatOpen) return;
    const id = window.setInterval(() => setNowTs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [chatOpen]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      closeChat();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const trimmed = input.trim();
      if (trimmed) {
        setSentHistory((prev) => [trimmed, ...prev].slice(0, 30));
        void sendChat(trimmed);
      }
      setInput('');
      setHistIdx(-1);
      closeChat();
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (sentHistory.length === 0) return;
      const next = Math.min(sentHistory.length - 1, histIdx + 1);
      setHistIdx(next);
      setInput(sentHistory[next]);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = histIdx - 1;
      if (next < 0) {
        setHistIdx(-1);
        setInput('');
      } else {
        setHistIdx(next);
        setInput(sentHistory[next]);
      }
    }
  };

  const visibleItems = chatOpen
    ? feedItems
    : feedItems.filter((m) => nowTs - m.ts < 9500).slice(-8);
  const showStatusBar = !connected || loading || Boolean(error);

  if (!chatOpen && visibleItems.length === 0 && !showStatusBar) return null;

  return (
    <div className={`chat-overlay ${chatOpen ? 'open' : 'passive'}`}>
      {showStatusBar && (
        <div
          className={`chat-conn-banner ${!connected ? 'offline' : error ? 'error' : 'loading'}`}
          role="status"
          aria-live="polite"
        >
          <span className="chat-conn-dot" aria-hidden="true" />
          <span className="chat-conn-text">
            {!connected
              ? connectionState.attempt > 0
                ? `服务器离线 · 自动重连中（第 ${connectionState.attempt} 次）`
                : '正在连接服务器…'
              : error
                ? error
                : '正在同步世界数据…'}
          </span>
          {!connected ? (
            <button type="button" className="chat-conn-btn" onClick={reconnectNow}>
              立即重连
            </button>
          ) : error ? (
            <button type="button" className="chat-conn-btn" onClick={() => void refreshAll(true)}>
              重试
            </button>
          ) : null}
        </div>
      )}

      {(chatOpen || visibleItems.length > 0) && (
        <div ref={listRef} className="chat-log">
          {visibleItems.map((m) => {
            const age = chatOpen ? 0 : Math.max(0, nowTs - m.ts);
            const opacity = chatOpen ? 1 : age > 7500 ? Math.max(0, 1 - (age - 7500) / 2000) : 1;
            const isNotice = m.kind.startsWith('notice-');
            return (
              <div key={m.key} className={`chat-line kind-${m.kind}`} style={{ opacity }}>
                {m.kind === 'chat' ? (
                  <>
                    <span className="chat-sender">&lt;{m.sender}&gt;</span> {m.text}
                  </>
                ) : isNotice ? (
                  <>
                    <span className="chat-notice-tag">
                      [{NOTICE_TAG[m.kind as 'notice-info' | 'notice-success' | 'notice-error']}]
                    </span>{' '}
                    <span className="chat-sys">{m.text}</span>
                  </>
                ) : (
                  <span className="chat-sys">{m.text}</span>
                )}
              </div>
            );
          })}
        </div>
      )}

      {chatOpen && (
        <div className="chat-input-row">
          <input
            ref={inputRef}
            className="chat-input"
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="输入聊天内容，或 /指令（如 /tp x y z）..."
          />
        </div>
      )}
    </div>
  );
}
