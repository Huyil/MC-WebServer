import { useEffect, useRef, useState } from 'react';
import { useGameStore } from '../store/gameStore';

export function ChatOverlay() {
  const messages = useGameStore((s) => s.chatMessages);
  const chatOpen = useGameStore((s) => s.chatOpen);
  const chatDraft = useGameStore((s) => s.chatDraft);
  const closeChat = useGameStore((s) => s.closeChat);
  const sendChat = useGameStore((s) => s.sendChat);

  const [input, setInput] = useState('');
  const [sentHistory, setSentHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);
  const [nowTs, setNowTs] = useState(() => Date.now());

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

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
  }, [messages, chatOpen]);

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

  const visibleMessages = chatOpen
    ? messages
    : messages.filter((m) => nowTs - m.ts < 9500).slice(-8);

  if (!chatOpen && visibleMessages.length === 0) return null;

  return (
    <div className={`chat-overlay ${chatOpen ? 'open' : 'passive'}`}>
      <div ref={listRef} className="chat-log">
        {visibleMessages.map((m) => {
          const age = chatOpen ? 0 : Math.max(0, nowTs - m.ts);
          const opacity = chatOpen ? 1 : age > 7500 ? Math.max(0, 1 - (age - 7500) / 2000) : 1;
          return (
            <div key={m.id} className={`chat-line kind-${m.kind}`} style={{ opacity }}>
              {m.kind === 'chat' ? (
                <>
                  <span className="chat-sender">&lt;{m.sender}&gt;</span> {m.text}
                </>
              ) : (
                <span className="chat-sys">{m.text}</span>
              )}
            </div>
          );
        })}
      </div>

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
