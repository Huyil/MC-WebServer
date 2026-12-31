import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { musicManager, type MusicCategory, type MusicTrack } from '../lib/music';

function fmtTime(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.floor(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

interface MusicPlayerPanelProps {
  onClose: () => void;
}

export function MusicPlayerPanel({ onClose }: MusicPlayerPanelProps) {
  const state = useSyncExternalStore(musicManager.subscribe, musicManager.getSnapshot);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void musicManager.ensureLoaded();
  }, []);

  // Keep the selected track visible when reopening the panel or auto-advancing to another track.
  useEffect(() => {
    if (state.status !== 'ready' || !state.currentId) return;
    const el = listRef.current?.querySelector('.music-track.active');
    if (el instanceof HTMLElement) el.scrollIntoView({ block: 'nearest' });
  }, [state.currentId, state.status]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const current = useMemo(
    () => (state.currentId ? state.tracks.find((t) => t.id === state.currentId) ?? null : null),
    [state.currentId, state.tracks],
  );

  const groups = useMemo(() => {
    const byCat = new Map<string, MusicTrack[]>();
    for (const track of state.tracks) {
      const list = byCat.get(track.category);
      if (list) list.push(track);
      else byCat.set(track.category, [track]);
    }
    const out: Array<{ cat: MusicCategory; tracks: MusicTrack[] }> = [];
    for (const cat of state.categories) {
      const list = byCat.get(cat.id);
      if (list && list.length > 0) {
        out.push({ cat, tracks: list });
        byCat.delete(cat.id);
      }
    }
    for (const [id, list] of byCat) {
      out.push({ cat: { id, label: list[0]?.categoryLabel || id }, tracks: list });
    }
    return out;
  }, [state.categories, state.tracks]);

  const ready = state.status === 'ready';
  const playing = state.playback === 'playing';
  const loadingTrack = state.playback === 'loading';
  const displayDuration = state.duration > 0 ? state.duration : current?.durationSec ?? 0;
  const sliderMax = Math.max(state.duration, 0.01);
  const sliderValue = Math.min(Math.max(state.currentTime, 0), sliderMax);
  const muted = state.muted || state.volume <= 0;
  const playLabel = loadingTrack ? '加载中…' : playing ? '暂停' : state.playback === 'paused' ? '继续播放' : '播放';

  const toggleCategory = (id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const playbackText = playing
    ? '播放中'
    : loadingTrack
      ? '加载中…'
      : state.playback === 'paused'
        ? '已暂停'
        : state.playback === 'stopped' && state.currentTime > 0
          ? '已停止'
          : '已停止';

  return (
    <div className="music-panel" role="dialog" aria-label="原版 BGM 播放器" id="music-player-panel">
      <div className="music-panel-header">
        <div className="music-panel-heading">
          <div className="music-panel-title">
            <span aria-hidden="true">🎵</span> 原版 BGM 播放器
          </div>
          <div className="music-panel-sub">
            {ready
              ? `${state.tracks.length} 首曲目 · ${state.categories.length} 个分类 · ${state.shuffle ? '随机播放' : '顺序播放'}`
              : state.status === 'loading'
                ? '正在加载曲目列表…'
                : state.status === 'error'
                  ? '曲目列表加载失败'
                  : 'Minecraft 1.21.1 原版音乐'}
          </div>
        </div>
        <button type="button" className="icon-btn music-panel-close" onClick={onClose} aria-label="关闭音乐播放器" title="关闭（Esc）">
          ×
        </button>
      </div>

      <div className="music-panel-body">
        <div className={`music-now ${playing ? 'is-playing' : ''}`}>
          <div className="music-now-art" aria-hidden="true">
            <span className={`music-disc ${playing ? 'spinning' : ''}`}>💿</span>
          </div>
          <div className="music-now-info">
            <div className="music-now-title" title={current?.title}>
              {current ? current.title : ready ? '尚未选择曲目' : '原版 Minecraft 音乐'}
            </div>
            <div className="music-now-meta">
              {current ? (
                <>
                  <span className="music-cat-chip">{current.categoryLabel}</span>
                  <span className={`music-state-text ${playing ? 'is-playing' : ''}`}>{playbackText}</span>
                </>
              ) : (
                <span className="music-state-text">
                  {ready ? '从下方列表点选曲目，或直接点播放随机播放' : state.status === 'error' ? '无法加载曲目清单' : '加载中…'}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="music-progress-row">
          <span className="music-time">{fmtTime(state.currentTime)}</span>
          <input
            type="range"
            className="music-progress"
            min={0}
            max={sliderMax}
            step={0.1}
            value={sliderValue}
            onChange={(e) => musicManager.seek(Number(e.target.value))}
            disabled={!current || state.duration <= 0}
            aria-label="播放进度"
            title="拖动调整播放进度"
            style={{ ['--music-fill' as string]: `${(sliderValue / sliderMax) * 100}%` }}
          />
          <span className="music-time">{fmtTime(displayDuration)}</span>
        </div>

        <div className="music-controls">
          <button
            type="button"
            className="music-ctl"
            onClick={() => musicManager.prev()}
            disabled={!ready || state.tracks.length === 0}
            title="上一首（播放超过 3 秒时先回到本首开头）"
            aria-label="上一首"
          >
            ⏮
          </button>
          <button
            type="button"
            className={`music-ctl play ${playing ? 'is-playing' : ''}`}
            onClick={() => void musicManager.toggle()}
            disabled={!ready || state.tracks.length === 0}
            title={`${playLabel}（点击按钮播放 / 暂停）`}
            aria-label={playLabel}
          >
            {loadingTrack ? <span className="music-spinner" aria-hidden="true" /> : playing ? '⏸' : '▶'}
          </button>
          <button
            type="button"
            className="music-ctl"
            onClick={() => musicManager.next()}
            disabled={!ready || state.tracks.length === 0}
            title="下一首"
            aria-label="下一首"
          >
            ⏭
          </button>
          <button
            type="button"
            className="music-ctl stop"
            onClick={() => musicManager.stop()}
            disabled={!ready || state.playback === 'stopped'}
            title="停止并回到开头"
            aria-label="停止"
          >
            ⏹
          </button>
        </div>

        <div className="music-options-row">
          <button
            type="button"
            className={`music-shuffle ${state.shuffle ? 'active' : ''}`}
            onClick={() => musicManager.setShuffle(!state.shuffle)}
            aria-pressed={state.shuffle}
            title={state.shuffle ? '随机播放：开（点击切换为按列表顺序播放）' : '顺序播放：开（点击切换为随机播放）'}
          >
            <span aria-hidden="true">🔀</span>
            <span>随机播放</span>
            <span className="music-switch" aria-hidden="true">
              <span className={`music-switch-knob ${state.shuffle ? 'on' : ''}`} />
            </span>
          </button>
          <div className="music-volume-group" title="音乐音量（独立于游戏音效）">
            <button
              type="button"
              className="music-mute-btn"
              onClick={() => musicManager.toggleMute()}
              aria-pressed={state.muted}
              aria-label={muted ? '取消静音' : '静音'}
              title={muted ? '取消静音' : '静音'}
            >
              {muted ? '🔇' : '🔊'}
            </button>
            <input
              type="range"
              className="music-volume"
              min={0}
              max={1}
              step={0.01}
              value={state.volume}
              onChange={(e) => musicManager.setVolume(Number(e.target.value))}
              aria-label="音乐音量"
              style={{ ['--music-fill' as string]: `${state.volume * 100}%` }}
            />
            <span className="music-vol-val">{Math.round(state.volume * 100)}%</span>
          </div>
        </div>

        {state.notice && (
          <div className={`music-banner ${state.autoplayBlocked ? 'warn' : 'info'}`} role="status">
            {state.notice}
          </div>
        )}
        {state.status === 'error' && (
          <div className="music-banner error" role="alert">
            <span className="music-banner-text">无法加载曲目列表：{state.manifestError || '未知错误'}</span>
            <button type="button" className="link-btn" onClick={() => void musicManager.ensureLoaded(true)}>
              重试
            </button>
          </div>
        )}

        {ready && (
          <div className="music-list" ref={listRef}>
            {groups.map(({ cat, tracks }) => {
              const isCollapsed = collapsed.has(cat.id);
              const hasCurrent = tracks.some((t) => t.id === state.currentId);
              return (
                <div className={`music-group ${hasCurrent ? 'has-current' : ''}`} key={cat.id}>
                  <button
                    type="button"
                    className="music-group-head"
                    onClick={() => toggleCategory(cat.id)}
                    aria-expanded={!isCollapsed}
                    title={cat.description || cat.label}
                  >
                    <span className="music-group-caret" aria-hidden="true">
                      {isCollapsed ? '▸' : '▾'}
                    </span>
                    <span className="music-group-icon" aria-hidden="true">
                      {cat.icon || '♪'}
                    </span>
                    <span className="music-group-label">{cat.label}</span>
                    <span className="music-group-count">{tracks.length} 首</span>
                  </button>
                  {!isCollapsed && (
                    <div className="music-group-tracks">
                      {tracks.map((track) => {
                        const active = track.id === state.currentId;
                        return (
                          <button
                            type="button"
                            key={track.id}
                            className={`music-track ${active ? 'active' : ''} ${active && playing ? 'is-playing' : ''}`}
                            onClick={() => void musicManager.playTrack(track.id)}
                            title={`播放「${track.title}」`}
                            aria-current={active ? 'true' : undefined}
                          >
                            <span className="music-track-indicator" aria-hidden="true">
                              {active ? (playing ? '♫' : '♪') : '▶'}
                            </span>
                            <span className="music-track-title">{track.title}</span>
                            <span className="music-track-dur">{fmtTime(track.durationSec)}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {state.status === 'loading' && state.tracks.length === 0 && <div className="music-empty">正在加载原版曲目列表…</div>}
      </div>
    </div>
  );
}
