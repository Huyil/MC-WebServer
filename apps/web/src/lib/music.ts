import { DEFAULT_MC_VERSION, encodeAssetPath, staticPackBase } from './audio-assets';

export interface MusicCategory {
  id: string;
  label: string;
  icon?: string;
  description?: string;
}

export interface MusicTrack {
  id: string;
  file: string;
  title: string;
  category: string;
  categoryLabel: string;
  durationSec?: number | null;
  bytes?: number;
}

interface RawMusicManifest {
  packId?: string;
  mcVersion?: string;
  totalTracks?: number;
  totalBytes?: number;
  categories?: unknown;
  tracks?: unknown;
}

export type MusicLoadStatus = 'idle' | 'loading' | 'ready' | 'error';
export type MusicPlaybackState = 'stopped' | 'loading' | 'playing' | 'paused';

export interface MusicState {
  status: MusicLoadStatus;
  manifestError: string | null;
  tracks: MusicTrack[];
  categories: MusicCategory[];
  /** Last selected / currently loaded track id (persisted across reloads). */
  currentId: string | null;
  playback: MusicPlaybackState;
  shuffle: boolean;
  volume: number;
  muted: boolean;
  currentTime: number;
  duration: number;
  /** Transient inline message (autoplay blocked, track skipped after an error, ...). */
  notice: string | null;
  autoplayBlocked: boolean;
}

const VOLUME_KEY = 'wmp_music_vol_v1';
const MUTED_KEY = 'wmp_music_muted_v1';
const SHUFFLE_KEY = 'wmp_music_shuffle_v1';
const TRACK_KEY = 'wmp_music_last_track_v1';
const DEFAULT_VOLUME = 0.6;
const MAX_CONSECUTIVE_FAILURES = 5;
const HISTORY_LIMIT = 16;
const MANIFEST_TIMEOUT_MS = 10000;

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {}
}

function loadVolume(): number {
  const raw = Number(readStorage(VOLUME_KEY));
  if (readStorage(VOLUME_KEY) !== null && Number.isFinite(raw) && raw >= 0 && raw <= 1) return raw;
  return DEFAULT_VOLUME;
}

function loadMuted(): boolean {
  const raw = readStorage(MUTED_KEY);
  return raw === '1' || raw === 'true';
}

function loadShuffle(): boolean {
  const raw = readStorage(SHUFFLE_KEY);
  if (raw === '0' || raw === 'false') return false;
  return true;
}

function loadTrackId(): string | null {
  const raw = readStorage(TRACK_KEY);
  return raw && raw.length > 0 ? raw : null;
}

function describeError(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === 'AbortError' || err.name === 'TimeoutError') return '请求超时';
    return err.message;
  }
  return String(err);
}

function isSafeRelativeFile(file: string): boolean {
  return file.length > 0 && !file.startsWith('/') && !file.includes('\\') && !file.includes('://') && !file.split('/').includes('..');
}

function normalizeTrack(raw: unknown, index: number): MusicTrack | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === 'string' ? r.id.trim() : '';
  const file = typeof r.file === 'string' ? r.file.trim() : '';
  if (!id || !file || !isSafeRelativeFile(file)) return null;
  const title = typeof r.title === 'string' && r.title.trim() ? r.title.trim() : id.split('/').pop() || `Track ${index + 1}`;
  const category = typeof r.category === 'string' && r.category.trim() ? r.category.trim() : 'other';
  const categoryLabel = typeof r.categoryLabel === 'string' && r.categoryLabel.trim() ? r.categoryLabel.trim() : category;
  const durationSec = typeof r.durationSec === 'number' && Number.isFinite(r.durationSec) && r.durationSec > 0 ? r.durationSec : null;
  const bytes = typeof r.bytes === 'number' && Number.isFinite(r.bytes) && r.bytes > 0 ? r.bytes : undefined;
  return { id, file, title, category, categoryLabel, durationSec, bytes };
}

function normalizeCategories(raw: unknown, tracks: MusicTrack[]): MusicCategory[] {
  const out: MusicCategory[] = [];
  const seen = new Set<string>();
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const r = item as Record<string, unknown>;
      const id = typeof r.id === 'string' ? r.id.trim() : '';
      const label = typeof r.label === 'string' ? r.label.trim() : '';
      if (!id || !label || seen.has(id)) continue;
      seen.add(id);
      out.push({
        id,
        label,
        icon: typeof r.icon === 'string' ? r.icon : undefined,
        description: typeof r.description === 'string' ? r.description : undefined,
      });
    }
  }
  for (const track of tracks) {
    if (seen.has(track.category)) continue;
    seen.add(track.category);
    out.push({ id: track.category, label: track.categoryLabel });
  }
  return out;
}

async function fetchManifestJson(url: string): Promise<RawMusicManifest> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? window.setTimeout(() => controller.abort(), MANIFEST_TIMEOUT_MS) : 0;
  try {
    const res = await fetch(url, { signal: controller?.signal ?? undefined, cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('text/html')) throw new Error('不是有效的 JSON 清单');
    return (await res.json()) as RawMusicManifest;
  } finally {
    if (timer) window.clearTimeout(timer);
  }
}

class MusicManager {
  private audio: HTMLAudioElement | null = null;
  private listeners = new Set<() => void>();
  private loadPromise: Promise<void> | null = null;
  private readonly baseUrl = `${staticPackBase(DEFAULT_MC_VERSION)}/music`;
  /** Track id whose URL is currently loaded into the audio element. */
  private loadedTrackId: string | null = null;
  /** Increments whenever a new load/stop starts, so stale play() rejections are ignored. */
  private loadToken = 0;
  /** Token of the last failure handled, to dedupe `error` event + play() rejection. */
  private failedToken = -1;
  private failStreak = 0;
  private history: string[] = [];

  private state: MusicState = {
    status: 'idle',
    manifestError: null,
    tracks: [],
    categories: [],
    currentId: loadTrackId(),
    playback: 'stopped',
    shuffle: loadShuffle(),
    volume: loadVolume(),
    muted: loadMuted(),
    currentTime: 0,
    duration: 0,
    notice: null,
    autoplayBlocked: false,
  };

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getSnapshot = (): MusicState => this.state;

  private setState(patch: Partial<MusicState>): void {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) {
      try {
        fn();
      } catch {}
    }
  }

  private currentTrack(): MusicTrack | null {
    const id = this.state.currentId;
    if (!id) return null;
    return this.state.tracks.find((t) => t.id === id) ?? null;
  }

  private trackUrl(track: MusicTrack): string {
    return `${this.baseUrl}/${encodeAssetPath(track.file)}`;
  }

  private getAudio(): HTMLAudioElement | null {
    if (typeof window === 'undefined' || typeof Audio === 'undefined') return null;
    if (this.audio) return this.audio;
    const audio = new Audio();
    audio.preload = 'metadata';
    audio.volume = clamp01(this.state.volume);
    audio.muted = this.state.muted;

    const isCurrent = () => audio === this.audio;

    audio.addEventListener('timeupdate', () => {
      if (!isCurrent()) return;
      this.setState({ currentTime: Number.isFinite(audio.currentTime) ? audio.currentTime : 0 });
    });
    const syncDuration = () => {
      if (!isCurrent()) return;
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        this.setState({ duration: audio.duration });
      }
    };
    audio.addEventListener('loadedmetadata', syncDuration);
    audio.addEventListener('durationchange', syncDuration);
    audio.addEventListener('playing', () => {
      if (!isCurrent()) return;
      this.failStreak = 0;
      this.setState({ playback: 'playing', autoplayBlocked: false });
    });
    audio.addEventListener('pause', () => {
      if (!isCurrent() || audio.ended) return;
      if (this.state.playback === 'playing') this.setState({ playback: 'paused' });
    });
    audio.addEventListener('ended', () => {
      if (!isCurrent()) return;
      this.handleEnded();
    });
    audio.addEventListener('error', () => {
      if (!isCurrent()) return;
      this.handleAudioError(audio);
    });

    this.audio = audio;
    return audio;
  }

  async ensureLoaded(force = false): Promise<void> {
    if (!force && this.state.status === 'ready') return;
    if (this.loadPromise) return this.loadPromise;
    this.setState({ status: 'loading', manifestError: null });
    this.loadPromise = this.loadManifest().finally(() => {
      this.loadPromise = null;
    });
    return this.loadPromise;
  }

  private async loadManifest(): Promise<void> {
    try {
      const raw = await fetchManifestJson(`${this.baseUrl}/manifest.json`);
      const rawTracks = Array.isArray(raw.tracks) ? raw.tracks : [];
      const tracks: MusicTrack[] = [];
      const seen = new Set<string>();
      rawTracks.forEach((item, index) => {
        const track = normalizeTrack(item, index);
        if (!track || seen.has(track.id)) return;
        seen.add(track.id);
        tracks.push(track);
      });
      if (tracks.length === 0) throw new Error('清单中没有可用曲目');
      const categories = normalizeCategories(raw.categories, tracks);
      const storedId = this.state.currentId;
      const currentId = storedId && tracks.some((t) => t.id === storedId) ? storedId : null;
      this.setState({ status: 'ready', manifestError: null, tracks, categories, currentId });
    } catch (err) {
      this.setState({ status: 'error', manifestError: describeError(err), tracks: [], categories: [] });
    }
  }

  private pickNextTrack(currentId: string | null, direction: 1 | -1 = 1): MusicTrack | null {
    const tracks = this.state.tracks;
    if (tracks.length === 0) return null;
    if (tracks.length === 1) return tracks[0];
    if (this.state.shuffle) {
      const recent = new Set<string>(this.history.slice(-Math.min(6, tracks.length - 1)));
      if (currentId) recent.add(currentId);
      let pool = tracks.filter((t) => !recent.has(t.id));
      if (pool.length === 0) pool = tracks.filter((t) => t.id !== currentId);
      if (pool.length === 0) pool = tracks;
      return pool[Math.floor(Math.random() * pool.length)];
    }
    const idx = currentId ? tracks.findIndex((t) => t.id === currentId) : -1;
    const nextIdx = idx < 0 ? (direction > 0 ? 0 : tracks.length - 1) : (idx + direction + tracks.length) % tracks.length;
    return tracks[nextIdx];
  }

  private startTrack(track: MusicTrack, opts?: { autoplay?: boolean; notice?: string | null }): void {
    const autoplay = opts?.autoplay ?? true;
    const audio = this.getAudio();
    if (!audio) {
      this.setState({ notice: '当前环境不支持音频播放', playback: 'stopped' });
      return;
    }
    const prevId = this.state.currentId;
    if (prevId && prevId !== track.id) {
      this.history.push(prevId);
      if (this.history.length > HISTORY_LIMIT) this.history.splice(0, this.history.length - HISTORY_LIMIT);
    }
    this.loadToken++;
    this.loadedTrackId = track.id;
    writeStorage(TRACK_KEY, track.id);
    const fallbackDuration = track.durationSec && track.durationSec > 0 ? track.durationSec : 0;
    this.setState({
      currentId: track.id,
      currentTime: 0,
      duration: fallbackDuration,
      notice: opts?.notice ?? null,
      autoplayBlocked: false,
      playback: autoplay ? 'loading' : 'stopped',
    });
    try {
      audio.src = this.trackUrl(track);
      audio.load();
    } catch {}
    audio.volume = clamp01(this.state.volume);
    audio.muted = this.state.muted;
    if (autoplay) void this.attemptPlay(audio);
  }

  private async attemptPlay(audio: HTMLAudioElement): Promise<void> {
    const token = this.loadToken;
    try {
      await audio.play();
      if (token !== this.loadToken || audio !== this.audio) return;
      this.failStreak = 0;
      this.setState({ playback: 'playing', autoplayBlocked: false });
    } catch (err) {
      if (token !== this.loadToken || audio !== this.audio) return;
      const name = (err as { name?: string } | null)?.name;
      if (name === 'AbortError') return; // interrupted by a newer load/pause/stop
      if (name === 'NotAllowedError') {
        this.setState({
          playback: 'paused',
          autoplayBlocked: true,
          notice: '浏览器阻止了自动播放，请点击播放按钮开始播放',
        });
        return;
      }
      // NotSupportedError / decode failure: the `error` event usually reports it too; dedupe via token.
      this.handleTrackFailure('无法播放该曲目');
    }
  }

  private handleAudioError(audio: HTMLAudioElement): void {
    const code = audio.error?.code;
    const reason =
      code === 2
        ? '网络错误'
        : code === 3
          ? '音频解码失败'
          : code === 4
            ? '资源不存在或格式不受支持'
            : '音频加载失败';
    this.handleTrackFailure(reason);
  }

  private handleTrackFailure(reason: string): void {
    const token = this.loadToken;
    if (this.failedToken === token) return;
    this.failedToken = token;
    const track = this.currentTrack();
    if (!track) {
      this.setState({ playback: 'stopped' });
      return;
    }
    this.failStreak++;
    if (this.failStreak >= MAX_CONSECUTIVE_FAILURES) {
      try {
        this.audio?.pause();
      } catch {}
      this.setState({
        playback: 'stopped',
        currentTime: 0,
        notice: `连续 ${this.failStreak} 首曲目播放失败（${reason}）。请确认已上传音乐资源到 ${this.baseUrl}/`,
      });
      return;
    }
    const next = this.pickNextTrack(track.id, 1);
    if (!next) {
      this.setState({ playback: 'stopped', notice: `「${track.title}」播放失败（${reason}）` });
      return;
    }
    this.startTrack(next, {
      autoplay: true,
      notice: `「${track.title}」播放失败（${reason}），已自动跳到下一首`,
    });
  }

  private handleEnded(): void {
    const current = this.currentTrack();
    if (!current) {
      this.setState({ playback: 'stopped', currentTime: 0 });
      return;
    }
    this.failStreak = 0;
    const next = this.pickNextTrack(current.id, 1);
    if (!next) {
      this.setState({ playback: 'stopped', currentTime: 0 });
      return;
    }
    this.startTrack(next, { autoplay: true });
  }

  private async readyTracks(): Promise<MusicTrack[]> {
    if (this.state.status !== 'ready') {
      await this.ensureLoaded();
    }
    return this.state.status === 'ready' ? this.state.tracks : [];
  }

  async play(): Promise<void> {
    const tracks = await this.readyTracks();
    if (tracks.length === 0) return;
    const current = this.currentTrack();
    const audio = this.audio;
    if (current && audio && this.loadedTrackId === current.id && audio.src) {
      if (audio.ended || (Number.isFinite(audio.duration) && audio.duration > 0 && audio.currentTime >= audio.duration - 0.05)) {
        try {
          audio.currentTime = 0;
        } catch {}
      }
      this.failStreak = 0;
      this.failedToken = -1;
      this.setState({ playback: 'loading', notice: null, autoplayBlocked: false });
      await this.attemptPlay(audio);
      return;
    }
    const next = current ?? this.pickNextTrack(null, 1);
    if (!next) return;
    this.failStreak = 0;
    this.failedToken = -1;
    this.startTrack(next, { autoplay: true });
  }

  async playTrack(id: string): Promise<void> {
    const tracks = await this.readyTracks();
    const track = tracks.find((t) => t.id === id);
    if (!track) return;
    this.failStreak = 0;
    this.failedToken = -1;
    const audio = this.audio;
    if (this.state.currentId === id && audio && this.loadedTrackId === id && audio.src) {
      // Same track already loaded: resume (or restart if it had ended) instead of reloading.
      if (audio.ended || (Number.isFinite(audio.duration) && audio.duration > 0 && audio.currentTime >= audio.duration - 0.05)) {
        try {
          audio.currentTime = 0;
        } catch {}
      }
      this.setState({ playback: 'loading', notice: null, autoplayBlocked: false });
      await this.attemptPlay(audio);
      return;
    }
    this.startTrack(track, { autoplay: true });
  }

  pause(): void {
    const audio = this.audio;
    this.loadToken++;
    if (audio) {
      try {
        audio.pause();
      } catch {}
    }
    this.setState({ playback: 'paused', autoplayBlocked: false });
  }

  async toggle(): Promise<void> {
    if (this.state.playback === 'playing' || this.state.playback === 'loading') {
      this.pause();
      return;
    }
    await this.play();
  }

  stop(): void {
    this.loadToken++;
    const audio = this.audio;
    if (audio) {
      try {
        audio.pause();
      } catch {}
      try {
        audio.currentTime = 0;
      } catch {}
    }
    this.failStreak = 0;
    this.failedToken = -1;
    this.setState({ playback: 'stopped', currentTime: 0, notice: null, autoplayBlocked: false });
  }

  next(): void {
    if (this.state.status !== 'ready') {
      void this.ensureLoaded().then(() => {
        if (this.state.status === 'ready') this.next();
      });
      return;
    }
    const next = this.pickNextTrack(this.state.currentId, 1);
    if (!next) return;
    this.failStreak = 0;
    this.failedToken = -1;
    this.startTrack(next, { autoplay: true });
  }

  prev(): void {
    if (this.state.status !== 'ready') {
      void this.ensureLoaded().then(() => {
        if (this.state.status === 'ready') this.prev();
      });
      return;
    }
    const audio = this.audio;
    // Restart the current track first when we are a few seconds into it.
    if (this.loadedTrackId === this.state.currentId && audio && audio.currentTime > 3) {
      this.seek(0);
      return;
    }
    const prev = this.pickNextTrack(this.state.currentId, -1);
    if (!prev) return;
    this.failStreak = 0;
    this.failedToken = -1;
    this.startTrack(prev, { autoplay: true });
  }

  seek(seconds: number): void {
    const audio = this.audio;
    if (!audio || this.loadedTrackId !== this.state.currentId) return;
    const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : this.state.duration;
    const target = Math.max(0, Math.min(Number.isFinite(seconds) ? seconds : 0, dur > 0 ? dur : 0));
    try {
      audio.currentTime = target;
      this.setState({ currentTime: target });
    } catch {}
  }

  setShuffle(v: boolean): void {
    writeStorage(SHUFFLE_KEY, v ? '1' : '0');
    this.setState({ shuffle: v });
  }

  setVolume(v: number): void {
    const vol = clamp01(Number.isFinite(v) ? v : DEFAULT_VOLUME);
    writeStorage(VOLUME_KEY, String(vol));
    const audio = this.audio;
    if (audio) {
      audio.volume = vol;
      if (vol > 0 && audio.muted) {
        audio.muted = false;
        writeStorage(MUTED_KEY, '0');
      }
    }
    this.setState({ volume: vol, ...(vol > 0 ? { muted: false } : {}) });
  }

  toggleMute(): void {
    const next = !this.state.muted;
    writeStorage(MUTED_KEY, next ? '1' : '0');
    if (this.audio) this.audio.muted = next;
    this.setState({ muted: next });
  }
}

export const musicManager = new MusicManager();
