import { appPath } from './base-url';
import { DEFAULT_MC_VERSION, encodeAssetPath, staticPackBase } from './audio-assets';

interface SoundManifest {
  ok: boolean;
  available: boolean;
  requestedVersion: string;
  resolvedVersion: string | null;
  fallback: boolean;
  mods: Record<string, { files: number; events: number }>;
  events: Record<string, string[]>;
}

/** Shape of data/sounds/<version>/manifest.json as shipped in the static pack. */
interface StaticSoundManifest {
  mcVersion?: string;
  totalFiles?: number;
  totalEvents?: number;
  mods?: Record<string, { files: number; events: number }>;
  events?: Record<string, unknown>;
}

export type SoundSource = 'static' | 'gateway';
export type SoundLoadStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface SoundStatus {
  status: SoundLoadStatus;
  source: SoundSource | null;
  events: number;
  version: string;
  error: string | null;
}

interface SoundPack {
  version: string;
  source: SoundSource;
  events: Record<string, string[]>;
  mods: Record<string, { files: number; events: number }>;
  urlFor(pick: string): string;
}

/** Avoid hammering missing manifests on every click; manual retry / next load bypasses this. */
const FAILURE_RETRY_MS = 8000;
const MANIFEST_TIMEOUT_MS = 8000;
const MAX_FALLBACK_AUDIOS = 24;

/**
 * Vanilla events the client triggers that older extracted manifests may lack.
 * The first alias that exists in the loaded pack wins.
 */
const SOUND_EVENT_ALIASES: Record<string, string[]> = {
  'minecraft:entity.player.attack.strong': [
    'minecraft:entity.player.attack.weak',
    'minecraft:entity.player.attack.sweep',
    'farmersdelight:item.skillet.attack.strong',
    'minecraft:block.wood.hit',
  ],
  'minecraft:block.glass.break': ['minecraft:block.stone.break', 'minecraft:block.glass.place'],
};

function fallbackEventIds(id: string): string[] {
  const list = [...(SOUND_EVENT_ALIASES[id] ?? [])];
  const m = /^minecraft:block\.([a-z_]+)\.(break|place|hit)$/.exec(id);
  if (m) {
    const [, mat, kind] = m;
    if (kind !== 'place') list.push(`minecraft:block.${mat}.place`);
    if (mat !== 'stone') {
      list.push(`minecraft:block.stone.${kind}`);
      if (kind !== 'place') list.push('minecraft:block.stone.place');
    }
  }
  return list;
}

function isContextRunning(ctx: AudioContext): boolean {
  return ctx.state === 'running';
}

function describeError(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === 'AbortError' || err.name === 'TimeoutError') return '请求超时';
    return err.message;
  }
  return String(err);
}

function normalizeEvents(raw: unknown): Record<string, string[]> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: Record<string, string[]> = {};
  let count = 0;
  for (const [id, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue;
    const files = list.filter(
      (v): v is string => typeof v === 'string' && v.length > 0 && !v.includes('..') && !v.startsWith('/') && !v.includes('://'),
    );
    if (files.length === 0) continue;
    out[id] = files;
    count++;
  }
  return count > 0 ? out : null;
}

async function fetchJson(url: string, timeoutMs = MANIFEST_TIMEOUT_MS): Promise<unknown> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? window.setTimeout(() => controller.abort(), timeoutMs) : 0;
  try {
    const res = await fetch(url, { signal: controller?.signal ?? undefined, cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const contentType = res.headers.get('content-type') || '';
    // Dev servers answer unknown paths with index.html; never try to parse that as JSON.
    if (contentType.includes('text/html')) throw new Error('不是有效的 JSON 清单');
    return await res.json();
  } finally {
    if (timer) window.clearTimeout(timer);
  }
}

function loadEnabled(): boolean {
  try {
    const raw = localStorage.getItem('wmp_sound_enabled_v2');
    if (raw === '0' || raw === 'false') return false;
  } catch {}
  return true;
}

function loadVolume(): number {
  try {
    // NB: Number(null) === 0 — an absent key must fall back to full volume, not mute the game.
    const stored = localStorage.getItem('wmp_sound_vol_v2');
    if (stored === null || stored === '') return 1;
    const raw = Number(stored);
    if (Number.isFinite(raw) && raw >= 0 && raw <= 1) return raw;
  } catch {}
  return 1;
}

export interface SoundPlayOptions {
  volume?: number;
  pitch?: number;
  /** Random pitch jitter range (+/- half-range, default 0.16; pass 0 for exact pitch ticks). */
  pitchJitter?: number;
  /** Minimum ms between consecutive triggers of the same resolved event (prevents burst clipping). */
  minIntervalMs?: number;
  /** Max audible distance used for lowpass damping on positional one-shots (default 28). */
  maxDistance?: number;
  /** Explicit stereo pan -1 (full left) .. 1 (full right); overrides position. */
  pan?: number;
  /** World position used to compute stereo pan relative to the camera/listener. */
  position?: { x: number; y: number; z: number };
}

export interface AmbientLoopTarget {
  key: string;
  eventId: string;
  volume: number;
  pitch?: number;
  mode?: 'loop' | 'grain';
  maxDistance?: number;
  position: { x: number; y: number; z: number };
}

interface AmbientLoopVoice {
  key: string;
  eventId: string;
  src: AudioBufferSourceNode;
  filter: BiquadFilterNode | null;
  gain: GainNode;
  panner: StereoPannerNode | null;
  stopping: boolean;
}

interface AmbientGrainVoice {
  key: string;
  eventId: string;
  url: string;
  buf: AudioBuffer;
  targetGain: number;
  pitch: number;
  maxDistance: number;
  position: { x: number; y: number; z: number };
  timer: number | null;
  stopping: boolean;
  activeGains: Set<GainNode>;
}

export interface SoundVoiceDiagnostics {
  eventId: string;
  url: string;
  bufferChannels: number;
  bufferSampleRate: number;
  bufferDuration: number;
  pan: number;
  panner: boolean;
  outputChannels: number;
  sampleRate: number;
  ctxState: string;
  at: number;
}

class SoundManager {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private listener = { x: 0, y: 0, z: 0, rx: 1, rz: 0, fx: 0, fz: 1, hasForward: false, valid: false };
  private voiceCount = 0;
  private lastVoice: SoundVoiceDiagnostics | null = null;
  private pack: SoundPack | null = null;
  private bufferCache = new Map<string, Promise<AudioBuffer | null>>();
  private loopBufferCache = new Map<string, AudioBuffer>();
  private decodeFailed = new Set<string>();
  private fallbackAudios = new Set<HTMLAudioElement>();
  private ambientLoops = new Map<string, AmbientLoopVoice>();
  private ambientGrains = new Map<string, AmbientGrainVoice>();
  private ambientStarting = new Set<string>();
  private lastPickedByEvent = new Map<string, string>();
  private lastPlayedAtByEvent = new Map<string, number>();
  private loadingPromise: Promise<void> | null = null;
  private loadedVersion = '';
  private failedAt = 0;
  private failedVersion = '';
  private gestureAttached = false;
  private listeners = new Set<() => void>();
  private status: SoundStatus = { status: 'idle', source: null, events: 0, version: DEFAULT_MC_VERSION, error: null };
  private readonly onGesture = () => {
    this.unlock();
  };
  enabled = loadEnabled();
  volume = loadVolume();

  constructor() {
    this.attachGestureUnlockers();
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getStatus = (): SoundStatus => this.status;

  private setStatus(patch: Partial<SoundStatus>): void {
    this.status = { ...this.status, ...patch };
    for (const fn of this.listeners) {
      try {
        fn();
      } catch {}
    }
  }

  private attachGestureUnlockers(): void {
    if (typeof window === 'undefined' || this.gestureAttached) return;
    this.gestureAttached = true;
    const opts: AddEventListenerOptions = { capture: true, passive: true };
    window.addEventListener('pointerdown', this.onGesture, opts);
    window.addEventListener('keydown', this.onGesture, opts);
    window.addEventListener('touchstart', this.onGesture, opts);
    window.addEventListener('click', this.onGesture, opts);
  }

  private detachGestureUnlockers(): void {
    if (typeof window === 'undefined' || !this.gestureAttached) return;
    this.gestureAttached = false;
    window.removeEventListener('pointerdown', this.onGesture, true);
    window.removeEventListener('keydown', this.onGesture, true);
    window.removeEventListener('touchstart', this.onGesture, true);
    window.removeEventListener('click', this.onGesture, true);
  }

  private createContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return null;
      try {
        this.ctx = new Ctx();
        // Stereo output stage: force 2 discrete channels so mono vanilla SFX are upmixed into a
        // real left/right pair and positional voices (routed through StereoPannerNode) pan across them.
        const master = this.ctx.createGain();
        master.gain.value = 1;
        try {
          master.channelCount = 2;
          master.channelCountMode = 'explicit';
          master.channelInterpretation = 'speakers';
        } catch {}
        let outputTarget: AudioNode = this.ctx.destination;
        if (typeof this.ctx.createDynamicsCompressor === 'function') {
          try {
            const comp = this.ctx.createDynamicsCompressor();
            comp.threshold.value = -14;
            comp.knee.value = 18;
            comp.ratio.value = 4;
            comp.attack.value = 0.008;
            comp.release.value = 0.18;
            comp.connect(this.ctx.destination);
            this.compressor = comp;
            outputTarget = comp;
          } catch {
            this.compressor = null;
          }
        }
        master.connect(outputTarget);
        this.masterGain = master;
      } catch {
        return null;
      }
    }
    return this.ctx;
  }

  /** Camera/listener pose used to pan & filter positional sound effects (right & forward vectors in world XZ). */
  setListener(
    pos: { x: number; y: number; z: number },
    right: { x: number; z: number },
    forward?: { x: number; z: number },
  ): void {
    this.listener = {
      x: pos.x,
      y: pos.y,
      z: pos.z,
      rx: right.x,
      rz: right.z,
      fx: forward?.x ?? 0,
      fz: forward?.z ?? 1,
      hasForward: Boolean(forward),
      valid: true,
    };
  }

  clearListener(): void {
    this.listener.valid = false;
  }

  private computeSpatialFilterHz(pos: { x: number; y: number; z: number }, maxDistance = 26): number {
    const l = this.listener;
    if (!l.valid) return 16000;
    const dx = pos.x - l.x;
    const dy = pos.y - l.y;
    const dz = pos.z - l.z;
    const dist = Math.hypot(dx, dy, dz);
    const t = Math.max(0, Math.min(1, dist / Math.max(1, maxDistance)));
    // Smooth exponential air-absorption curve: 16 kHz up close -> 1.4 kHz at maxDistance
    let hz = 16000 * Math.pow(1400 / 16000, t);
    if (l.hasForward) {
      const hLen = Math.hypot(dx, dz);
      const fLen = Math.hypot(l.fx, l.fz);
      if (hLen > 0.25 && fLen > 0.01) {
        const dot = (dx * l.fx + dz * l.fz) / (hLen * fLen);
        if (dot < 0) {
          // Subtle behind-the-head warmth (up to 32% damping directly behind listener)
          hz *= 1 - 0.32 * Math.min(1, -dot);
        }
      }
    }
    return Math.max(600, Math.min(18000, hz));
  }

  /**
   * Builds a seamlessly loopable buffer by trimming near-silent edges and
   * applying an equal-power cosine/sine overlap-add crossfade between tail and head.
   */
  private buildSeamlessLoopBuffer(ctx: AudioContext, url: string, src: AudioBuffer): AudioBuffer {
    const cached = this.loopBufferCache.get(url);
    if (cached) return cached;
    const sr = src.sampleRate;
    const total = src.length;
    const channels = src.numberOfChannels;
    if (total < Math.floor(sr * 0.2)) {
      this.loopBufferCache.set(url, src);
      return src;
    }

    // Trim near-silent leading/trailing edges while keeping at least 60% of the source
    const ch0 = src.getChannelData(0);
    const thresh = 0.002;
    const maxTrim = Math.floor(total * 0.2);
    let start = 0;
    while (start < maxTrim && Math.abs(ch0[start]) < thresh) start++;
    let end = total;
    while (end > total - maxTrim && end > start + Math.floor(sr * 0.15) && Math.abs(ch0[end - 1]) < thresh) end--;
    const trimmedLen = Math.max(Math.floor(sr * 0.15), end - start);
    const xfade = Math.min(Math.floor(trimmedLen * 0.25), Math.floor(sr * 0.45));
    const outLen = trimmedLen - xfade;
    if (xfade < 16 || outLen < Math.floor(sr * 0.12)) {
      this.loopBufferCache.set(url, src);
      return src;
    }

    try {
      const out = ctx.createBuffer(channels, outLen, sr);
      for (let ch = 0; ch < channels; ch++) {
        const sData = src.getChannelData(ch);
        const oData = out.getChannelData(ch);
        for (let i = 0; i < outLen; i++) {
          if (i < xfade) {
            const p = i / xfade;
            const wIn = Math.sin(p * Math.PI * 0.5);
            const wOut = Math.cos(p * Math.PI * 0.5);
            oData[i] = sData[start + i] * wIn + sData[start + outLen + i] * wOut;
          } else {
            oData[i] = sData[start + i];
          }
        }
      }
      this.loopBufferCache.set(url, out);
      return out;
    } catch {
      this.loopBufferCache.set(url, src);
      return src;
    }
  }

  private computePan(opts?: SoundPlayOptions): number {
    if (opts && typeof opts.pan === 'number' && Number.isFinite(opts.pan)) {
      return Math.max(-1, Math.min(1, opts.pan));
    }
    const pos = opts?.position;
    const l = this.listener;
    if (!pos || !l.valid) return 0;
    const dx = pos.x - l.x;
    const dz = pos.z - l.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.05) return 0;
    const rlen = Math.hypot(l.rx, l.rz) || 1;
    // Project the source direction onto the camera right vector; normalize by distance so nearby
    // sounds pan hard while distant ones stay gentle, then clamp to the stereo field.
    const pan = ((dx * l.rx + dz * l.rz) / rlen / Math.max(1.5, dist)) * 1.35;
    return Math.max(-1, Math.min(1, pan));
  }

  /** Audio pipeline diagnostics (used by the UI/tests to confirm real stereo playback). */
  getDiagnostics(): Record<string, unknown> {
    const ctx = this.ctx;
    return {
      enabled: this.enabled,
      volume: this.volume,
      status: this.status,
      ctxState: ctx?.state ?? 'none',
      sampleRate: ctx?.sampleRate ?? 0,
      destinationChannels: ctx?.destination.channelCount ?? 0,
      masterChannels: this.masterGain?.channelCount ?? 0,
      masterChannelMode: this.masterGain?.channelCountMode ?? '',
      masterChannelInterpretation: this.masterGain?.channelInterpretation ?? '',
      masterConnected: Boolean(this.masterGain),
      voicesPlayed: this.voiceCount,
      ambientLoopCount: this.ambientLoops.size + this.ambientGrains.size,
      compressor: Boolean(this.compressor),
      lastVoice: this.lastVoice,
      listener: { ...this.listener },
    };
  }

  unlock(): AudioContext | null {
    if (!this.enabled) return null;
    const ctx = this.createContext();
    if (!ctx) return null;
    if (ctx.state === 'suspended') {
      void ctx
        .resume()
        .then(() => {
          if (this.ctx?.state === 'running') {
            this.detachGestureUnlockers();
          }
        })
        .catch(() => {});
    } else if (ctx.state === 'running') {
      this.detachGestureUnlockers();
    }
    return ctx;
  }

  private ensureContext(): AudioContext | null {
    const ctx = this.createContext();
    if (!ctx) return null;
    if (ctx.state === 'suspended') {
      this.attachGestureUnlockers();
      void ctx.resume().catch(() => {});
    }
    return ctx;
  }

  /** Resume the context, but never block sound playback forever on an autoplay-blocked promise. */
  private async resumeContext(ctx: AudioContext, timeoutMs = 180): Promise<boolean> {
    if (isContextRunning(ctx)) return true;
    try {
      await Promise.race([
        ctx.resume().catch(() => {}),
        new Promise<void>((resolve) => {
          window.setTimeout(resolve, timeoutMs);
        }),
      ]);
    } catch {}
    return isContextRunning(ctx);
  }

  setEnabled(v: boolean): void {
    this.enabled = v;
    try { localStorage.setItem('wmp_sound_enabled_v2', v ? '1' : '0'); } catch {}
    if (v) this.attachGestureUnlockers();
    else this.stopAllAmbientLoops();
  }

  stopAllAmbientLoops(): void {
    for (const voice of this.ambientLoops.values()) {
      try {
        voice.src.stop();
      } catch {}
      try {
        voice.src.disconnect();
        voice.filter?.disconnect();
        voice.gain.disconnect();
        voice.panner?.disconnect();
      } catch {}
    }
    this.ambientLoops.clear();
    for (const gv of this.ambientGrains.values()) {
      gv.stopping = true;
      if (gv.timer !== null) {
        window.clearTimeout(gv.timer);
        gv.timer = null;
      }
      for (const g of gv.activeGains) {
        try {
          g.gain.cancelScheduledValues(this.ctx?.currentTime ?? 0);
          g.gain.value = 0;
        } catch {}
      }
      gv.activeGains.clear();
    }
    this.ambientGrains.clear();
    this.ambientStarting.clear();
  }

  private scheduleGrain(gv: AmbientGrainVoice): void {
    if (gv.stopping || !this.enabled || this.volume <= 0) return;
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') {
      gv.timer = window.setTimeout(() => this.scheduleGrain(gv), 250);
      return;
    }
    const jitter = 0.94 + Math.random() * 0.12;
    const rate = Math.max(0.5, Math.min(2, gv.pitch * jitter));
    const grainGainVal = Math.max(0, Math.min(1, gv.targetGain * (0.85 + Math.random() * 0.23)));
    const pan = this.computePan({ position: gv.position });
    const hz = this.computeSpatialFilterHz(gv.position, gv.maxDistance);
    const dur = Math.max(0.12, gv.buf.duration / rate);

    if (grainGainVal > 0.004) {
      try {
        const src = ctx.createBufferSource();
        src.buffer = gv.buf;
        src.playbackRate.value = rate;
        const filter = typeof ctx.createBiquadFilter === 'function' ? ctx.createBiquadFilter() : null;
        if (filter) {
          filter.type = 'lowpass';
          filter.frequency.value = hz;
        }
        const gain = ctx.createGain();
        const t0 = ctx.currentTime;
        const fade = Math.min(0.14, dur * 0.22);
        gain.gain.setValueAtTime(0, t0);
        gain.gain.linearRampToValueAtTime(grainGainVal, t0 + fade);
        gain.gain.setValueAtTime(grainGainVal, Math.max(t0 + fade, t0 + dur - fade));
        gain.gain.linearRampToValueAtTime(0, t0 + dur);
        gv.activeGains.add(gain);

        let node: AudioNode = src;
        if (filter) {
          node.connect(filter);
          node = filter;
        }
        node.connect(gain);
        const out: AudioNode = this.masterGain ?? ctx.destination;
        let panner: StereoPannerNode | null = null;
        if (typeof ctx.createStereoPanner === 'function') {
          try {
            panner = ctx.createStereoPanner();
            panner.pan.value = pan;
            gain.connect(panner);
            panner.connect(out);
          } catch {
            panner = null;
          }
        }
        if (!panner) gain.connect(out);
        src.onended = () => {
          gv.activeGains.delete(gain);
          try {
            src.disconnect();
            filter?.disconnect();
            gain.disconnect();
            panner?.disconnect();
          } catch {}
        };
        src.start(t0);
      } catch {}
    }

    const nextMs = Math.max(90, Math.round(dur * 1000 * (0.62 + Math.random() * 0.33)));
    gv.timer = window.setTimeout(() => this.scheduleGrain(gv), nextMs);
  }

  syncAmbientLoops(targets: AmbientLoopTarget[]): void {
    const hidden = typeof document !== 'undefined' && document.hidden;
    const active = this.enabled && this.volume > 0 && !hidden;
    const ctx = this.ctx;
    const pack = this.pack;
    const want = new Map<string, AmbientLoopTarget>();
    if (active) {
      for (const t of targets.slice(0, 4)) want.set(t.key, t);
    }

    // Fade out and dispose continuous loops no longer wanted
    for (const [key, voice] of this.ambientLoops) {
      const target = want.get(key);
      if (!target || (target.mode ?? 'loop') !== 'loop' || target.eventId !== voice.eventId) {
        this.ambientLoops.delete(key);
        if (!voice.stopping) {
          voice.stopping = true;
          try {
            if (ctx) {
              const now = ctx.currentTime;
              voice.gain.gain.cancelScheduledValues(now);
              voice.gain.gain.setTargetAtTime(0, now, 0.07);
              window.setTimeout(() => {
                try {
                  voice.src.stop();
                } catch {}
                try {
                  voice.src.disconnect();
                  voice.filter?.disconnect();
                  voice.gain.disconnect();
                  voice.panner?.disconnect();
                } catch {}
              }, 260);
            } else {
              voice.src.stop();
            }
          } catch {}
        }
      }
    }

    // Stop grain emitters no longer wanted
    for (const [key, gv] of this.ambientGrains) {
      const target = want.get(key);
      if (!target || (target.mode ?? 'loop') !== 'grain' || target.eventId !== gv.eventId) {
        this.ambientGrains.delete(key);
        gv.stopping = true;
        if (gv.timer !== null) {
          window.clearTimeout(gv.timer);
          gv.timer = null;
        }
        if (ctx) {
          const now = ctx.currentTime;
          for (const g of gv.activeGains) {
            try {
              g.gain.cancelScheduledValues(now);
              g.gain.setTargetAtTime(0, now, 0.06);
            } catch {}
          }
        }
      }
    }

    if (!active || !ctx || ctx.state !== 'running' || !pack) return;
    const now = ctx.currentTime;

    for (const [key, target] of want) {
      const targetGain = Math.max(0, Math.min(1, target.volume * this.volume));
      const pitch = Math.max(0.5, Math.min(2, target.pitch ?? 1));
      const maxDist = target.maxDistance ?? 26;
      const pan = this.computePan({ position: target.position });
      const hz = this.computeSpatialFilterHz(target.position, maxDist);
      const mode = target.mode ?? 'loop';

      if (mode === 'grain') {
        const existingGrain = this.ambientGrains.get(key);
        if (existingGrain) {
          existingGrain.targetGain = targetGain;
          existingGrain.pitch = pitch;
          existingGrain.maxDistance = maxDist;
          existingGrain.position = target.position;
          continue;
        }
      } else {
        const existing = this.ambientLoops.get(key);
        if (existing) {
          try {
            existing.gain.gain.setTargetAtTime(targetGain, now, 0.08);
            existing.src.playbackRate.setTargetAtTime(pitch, now, 0.08);
            existing.panner?.pan.setTargetAtTime(pan, now, 0.08);
            existing.filter?.frequency.setTargetAtTime(hz, now, 0.08);
          } catch {}
          continue;
        }
      }

      if (this.ambientStarting.has(key) || targetGain <= 0.005) continue;
      const resolvedId = this.resolveEvent(target.eventId, pack.events);
      if (!resolvedId) continue;
      const list = pack.events[resolvedId];
      const pick = list?.[Math.floor(Math.random() * list.length)];
      if (!pick) continue;
      const url = pack.urlFor(pick);
      this.ambientStarting.add(key);
      void this.fetchBuffer(url).then((buf) => {
        this.ambientStarting.delete(key);
        if (!buf || !this.enabled || this.volume <= 0) return;
        const c = this.ctx;
        if (!c || c.state !== 'running') return;
        if (mode === 'grain') {
          if (this.ambientGrains.has(key)) return;
          const gv: AmbientGrainVoice = {
            key,
            eventId: target.eventId,
            url,
            buf,
            targetGain,
            pitch,
            maxDistance: maxDist,
            position: target.position,
            timer: null,
            stopping: false,
            activeGains: new Set(),
          };
          this.ambientGrains.set(key, gv);
          this.scheduleGrain(gv);
          return;
        }
        if (this.ambientLoops.has(key)) return;
        try {
          const seamless = this.buildSeamlessLoopBuffer(c, url, buf);
          const src = c.createBufferSource();
          src.buffer = seamless;
          src.loop = true;
          src.playbackRate.value = pitch;
          const filter = typeof c.createBiquadFilter === 'function' ? c.createBiquadFilter() : null;
          if (filter) {
            filter.type = 'lowpass';
            filter.frequency.value = hz;
          }
          const gain = c.createGain();
          const t0 = c.currentTime;
          gain.gain.setValueAtTime(0, t0);
          gain.gain.setTargetAtTime(targetGain, t0, 0.12);
          let node: AudioNode = src;
          if (filter) {
            node.connect(filter);
            node = filter;
          }
          node.connect(gain);
          const out: AudioNode = this.masterGain ?? c.destination;
          let panner: StereoPannerNode | null = null;
          if (typeof c.createStereoPanner === 'function') {
            try {
              panner = c.createStereoPanner();
              panner.pan.value = pan;
              gain.connect(panner);
              panner.connect(out);
            } catch {
              panner = null;
            }
          }
          if (!panner) gain.connect(out);
          // Start at a random phase so multiple loops never pulse in lockstep
          const offset = seamless.duration > 0.2 ? Math.random() * seamless.duration : 0;
          src.start(0, offset);
          this.ambientLoops.set(key, {
            key,
            eventId: target.eventId,
            src,
            filter,
            gain,
            panner,
            stopping: false,
          });
        } catch {}
      });
    }
  }

  setVolume(v: number): void {
    this.volume = Math.max(0, Math.min(1, v));
    try { localStorage.setItem('wmp_sound_vol_v2', String(this.volume)); } catch {}
  }

  playTestSound(): void {
    this.unlock();
    this.playEvent('minecraft:ui.button.click', { volume: 0.65 });
  }

  async load(mcVersion: string = DEFAULT_MC_VERSION, opts?: { force?: boolean }): Promise<void> {
    const version = (mcVersion || DEFAULT_MC_VERSION).trim() || DEFAULT_MC_VERSION;
    if (!opts?.force) {
      if (this.pack && this.loadedVersion === version) return;
      if (this.failedAt && this.failedVersion === version && Date.now() - this.failedAt < FAILURE_RETRY_MS) return;
    }
    if (this.loadingPromise) return this.loadingPromise;
    this.setStatus({ status: 'loading', version, error: null });
    this.loadingPromise = this.doLoad(version).finally(() => {
      this.loadingPromise = null;
    });
    return this.loadingPromise;
  }

  private async doLoad(version: string): Promise<void> {
    const errors: string[] = [];

    // 1) Static pack — the production deployment is a pure static site, so this is the primary source.
    try {
      const raw = await fetchJson(`${staticPackBase(version)}/sounds/manifest.json`);
      const data = raw as StaticSoundManifest | null;
      const events = normalizeEvents(data?.events);
      if (data && events) {
        const resolved = typeof data.mcVersion === 'string' && data.mcVersion ? data.mcVersion : version;
        this.applyPack(version, {
          version: resolved,
          source: 'static',
          events,
          mods: data.mods && typeof data.mods === 'object' ? data.mods : {},
          urlFor: (pick) => `${staticPackBase(version)}/sounds/${encodeAssetPath(pick)}`,
        });
        return;
      }
      errors.push('静态音效清单无效');
    } catch (err) {
      errors.push(`静态资源包不可用（${describeError(err)}）`);
    }

    // 2) Dev gateway fallback (/api/sounds/manifest + /api/sounds/<version>/<pick>).
    try {
      const raw = await fetchJson(appPath(`api/sounds/manifest?mcVersion=${encodeURIComponent(version)}`));
      const data = raw as SoundManifest | null;
      const events = data && data.ok && data.available && data.resolvedVersion ? normalizeEvents(data.events) : null;
      if (data && events && data.resolvedVersion) {
        const resolved = data.resolvedVersion;
        this.applyPack(version, {
          version: resolved,
          source: 'gateway',
          events,
          mods: data.mods && typeof data.mods === 'object' ? data.mods : {},
          urlFor: (pick) => appPath(`api/sounds/${encodeURIComponent(resolved)}/${encodeAssetPath(pick)}`),
        });
        return;
      }
      errors.push(data && data.ok && !data.available ? '网关没有可用的音效包' : '网关音效清单无效');
    } catch (err) {
      errors.push(`网关接口不可用（${describeError(err)}）`);
    }

    this.pack = null;
    this.loadedVersion = '';
    this.failedAt = Date.now();
    this.failedVersion = version;
    this.setStatus({ status: 'error', source: null, events: 0, version, error: errors.join('；') });
  }

  private applyPack(requestedVersion: string, pack: SoundPack): void {
    this.pack = pack;
    this.loadedVersion = requestedVersion;
    this.failedAt = 0;
    this.failedVersion = '';
    this.bufferCache.clear();
    this.loopBufferCache.clear();
    this.decodeFailed.clear();
    this.setStatus({
      status: 'ready',
      source: pack.source,
      events: Object.keys(pack.events).length,
      version: requestedVersion,
      error: null,
    });
  }

  private fetchBuffer(url: string): Promise<AudioBuffer | null> {
    const existing = this.bufferCache.get(url);
    if (existing) return existing;
    if (this.decodeFailed.has(url)) return Promise.resolve(null);
    const ctx = this.ensureContext();
    if (!ctx) return Promise.resolve(null);
    const p = (async () => {
      let arr: ArrayBuffer;
      try {
        const res = await fetch(url);
        if (!res.ok) {
          this.bufferCache.delete(url);
          return null;
        }
        arr = await res.arrayBuffer();
      } catch {
        this.bufferCache.delete(url);
        return null;
      }
      try {
        return await ctx.decodeAudioData(arr.slice(0));
      } catch {
        // Decode unsupported/failed: remember so later triggers go straight to HTMLAudioElement.
        this.bufferCache.delete(url);
        this.decodeFailed.add(url);
        return null;
      }
    })();
    this.bufferCache.set(url, p);
    return p;
  }

  private resolveEvent(eventId: string, events: Record<string, string[]>): string | null {
    const seen = new Set<string>();
    const visit = (id: string): string | null => {
      if (seen.has(id)) return null;
      seen.add(id);
      if (events[id]?.length) return id;
      for (const alt of fallbackEventIds(id)) {
        const hit = visit(alt);
        if (hit) return hit;
      }
      return null;
    };
    return visit(eventId);
  }

  playEvent(eventId: string, opts?: SoundPlayOptions): void {
    void this.playEventAsync(eventId, opts);
  }

  private async playEventAsync(eventId: string, opts?: SoundPlayOptions): Promise<void> {
    if (!this.enabled || this.volume <= 0) return;
    if (!this.pack) {
      await this.load(this.loadedVersion || DEFAULT_MC_VERSION);
    }
    const pack = this.pack;
    if (!this.enabled || this.volume <= 0 || !pack) return;
    const resolvedId = this.resolveEvent(eventId, pack.events);
    if (!resolvedId) return;

    // Per-event cooldown avoids phase-cancelling bursts when multiple machines/blocks fire on the same tick
    const minInterval =
      typeof opts?.minIntervalMs === 'number'
        ? opts.minIntervalMs
        : opts?.position && !resolvedId.startsWith('minecraft:ui.')
          ? 45
          : 0;
    if (minInterval > 0) {
      const nowMs = performance.now();
      const prevMs = this.lastPlayedAtByEvent.get(resolvedId) ?? -Infinity;
      if (nowMs - prevMs < minInterval) return;
      this.lastPlayedAtByEvent.set(resolvedId, nowMs);
    }

    const list = pack.events[resolvedId];
    if (!list || list.length === 0) return;
    let pick: string | undefined;
    if (list.length === 1) {
      pick = list[0];
    } else {
      const last = this.lastPickedByEvent.get(resolvedId);
      const candidates = last ? list.filter((x) => x !== last) : list;
      const pool = candidates.length > 0 ? candidates : list;
      pick = pool[Math.floor(Math.random() * pool.length)];
    }
    if (!pick) return;
    this.lastPickedByEvent.set(resolvedId, pick);
    const url = pack.urlFor(pick);
    const gainVal = Math.max(0, Math.min(1, this.volume * (opts?.volume ?? 1)));
    if (gainVal <= 0) return;
    const jitterRange = typeof opts?.pitchJitter === 'number' ? opts.pitchJitter : 0.16;
    const jitter = jitterRange > 0 ? (Math.random() - 0.5) * jitterRange : 0;
    const rate = Math.max(0.5, Math.min(2, (opts?.pitch ?? 1) + jitter));
    const pan = this.computePan(opts);

    const ctx = this.ensureContext();
    if (ctx) {
      const running = await this.resumeContext(ctx);
      if (running && ctx.state === 'running') {
        const buf = await this.fetchBuffer(url);
        if (buf && this.enabled && this.volume > 0) {
          try {
            const src = ctx.createBufferSource();
            src.buffer = buf;
            src.playbackRate.value = rate;
            let node: AudioNode = src;
            if (opts?.position && typeof ctx.createBiquadFilter === 'function') {
              const dist = this.listener.valid
                ? Math.hypot(
                    opts.position.x - this.listener.x,
                    opts.position.y - this.listener.y,
                    opts.position.z - this.listener.z,
                  )
                : 0;
              if (dist > 4) {
                try {
                  const filter = ctx.createBiquadFilter();
                  filter.type = 'lowpass';
                  filter.frequency.value = this.computeSpatialFilterHz(opts.position, opts.maxDistance ?? 28);
                  node.connect(filter);
                  node = filter;
                } catch {}
              }
            }
            const gain = ctx.createGain();
            gain.gain.value = gainVal;
            node.connect(gain);
            const out: AudioNode = this.masterGain ?? ctx.destination;
            let panned = false;
            if (typeof ctx.createStereoPanner === 'function') {
              try {
                const panner = ctx.createStereoPanner();
                panner.pan.value = pan;
                gain.connect(panner);
                panner.connect(out);
                panned = true;
              } catch {}
            }
            if (!panned) gain.connect(out);
            src.start();
            this.voiceCount++;
            this.lastVoice = {
              eventId: resolvedId,
              url,
              bufferChannels: buf.numberOfChannels,
              bufferSampleRate: buf.sampleRate,
              bufferDuration: buf.duration,
              pan,
              panner: panned,
              outputChannels: this.masterGain?.channelCount ?? ctx.destination.channelCount,
              sampleRate: ctx.sampleRate,
              ctxState: ctx.state,
              at: Date.now(),
            };
            return;
          } catch {}
        }
      }
    }

    // Fallback via HTMLAudioElement when Web Audio is suspended/unavailable or decode fails.
    this.playWithHtmlAudio(url, gainVal, rate);
  }

  private playWithHtmlAudio(url: string, volume: number, rate: number): void {
    if (typeof Audio === 'undefined') return;
    try {
      const audio = new Audio(url);
      audio.preload = 'auto';
      audio.volume = Math.max(0, Math.min(1, volume));
      try {
        audio.playbackRate = rate;
      } catch {}
      this.fallbackAudios.add(audio);
      const release = () => {
        this.fallbackAudios.delete(audio);
      };
      audio.addEventListener('ended', release, { once: true });
      audio.addEventListener('error', release, { once: true });
      if (this.fallbackAudios.size > MAX_FALLBACK_AUDIOS) {
        const oldest = this.fallbackAudios.values().next().value as HTMLAudioElement | undefined;
        if (oldest && oldest !== audio) {
          try {
            oldest.pause();
          } catch {}
          this.fallbackAudios.delete(oldest);
        }
      }
      void audio.play().catch(() => {
        this.fallbackAudios.delete(audio);
      });
    } catch {}
  }

  private classifyMaterial(blockId: string): string {
    const id = blockId.toLowerCase();
    if (id.includes('grass') || id.includes('dirt') || id.includes('leaves') || id.includes('sapling') || id.includes('flower') || id.includes('fern') || id.includes('peony')) {
      return 'grass';
    }
    if (id.includes('oak') || id.includes('spruce') || id.includes('birch') || id.includes('wood') || id.includes('log') || id.includes('planks') || id.includes('chest') || id.includes('crafting_table') || id.includes('door')) {
      return 'wood';
    }
    if (id.includes('glass') || id.includes('ice')) return 'glass';
    if (id.includes('sand') || id.includes('dust')) return 'sand';
    if (id.includes('gravel')) return 'gravel';
    if (id.includes('wool') || id.includes('carpet')) return 'wool';
    if (id.includes('iron') || id.includes('gold') || id.includes('copper') || id.includes('metal') || id.includes('mekanism') || id.includes('ae2')) {
      return 'metal';
    }
    return 'stone';
  }

  playBlockSound(blockId: string, kind: 'break' | 'place' | 'hit', opts?: { position?: { x: number; y: number; z: number } }): void {
    const mat = this.classifyMaterial(blockId);
    // resolveEvent() falls back through glass/metal aliases and stone when a material variant is missing.
    this.playEvent(`minecraft:block.${mat}.${kind}`, {
      volume: kind === 'hit' ? 0.35 : 0.72,
      ...(opts?.position ? { position: opts.position } : {}),
    });
  }

  playFootstepSound(
    blockId: string,
    opts?: { position?: { x: number; y: number; z: number }; volume?: number; pitch?: number },
  ): void {
    const mat = this.classifyMaterial(blockId);
    this.playEvent(`minecraft:block.${mat}.hit`, {
      volume: opts?.volume ?? 0.22,
      pitch: opts?.pitch ?? 0.92,
      pitchJitter: 0.14,
      minIntervalMs: 140,
      ...(opts?.position ? { position: opts.position } : {}),
    });
  }
}

export const soundManager = new SoundManager();

if (typeof window !== 'undefined') {
  (window as unknown as { __wmpAudio?: unknown }).__wmpAudio = soundManager;
}
