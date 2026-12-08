import type { Show } from '../schema.js';
import { Follower } from './align.js';
import type { Recognizer } from './recognizer.js';

export interface FollowInfo {
  t: 'follow';
  on: boolean;
  status: 'off' | 'idle' | 'following' | 'lost' | 'no-audio' | 'error';
  /** Last non-empty transcript (max 200 chars). Operator-only: never send to audience screens. */
  heard: string;
  confidence: number;
  /** Reason of the last automatic move, e.g. 'anticipate'. */
  reason?: string;
  /** Match score (0-1) that triggered the last automatic move. */
  moveConfidence?: number;
  /** Audio arrived in the last 2 s. */
  audio: boolean;
  /** Recent RMS level, 0-1. */
  level: number;
  error?: string;
}

export interface LiveFollowOptions {
  show: Show;
  track: string;
  language: string;
  recognizer: Recognizer;
  /** Seconds of audio sent to the recogniser each time (default 6). */
  windowSec?: number;
  /** Milliseconds between recogniser requests (default 800). */
  intervalMs?: number;
  /** RMS (of 32767) below which the window counts as silence (default 300). */
  silenceRms?: number;
  now?: () => number;
}

export interface LiveHooks {
  current(): number;
  goto(cue: number): void;
  onStatus(s: FollowInfo): void;
}

const SAMPLE_RATE = 16000;
const AUDIO_FRESH_MS = 2000;
const TICK_MS = 250;
const MIN_EMIT_MS = 250;
/** Do not ask the recogniser about less audio than this. */
const MIN_SAMPLES = SAMPLE_RATE / 2;
const MAX_HEARD = 200;
/** RMS that reads as a full meter. */
const LEVEL_FULL = 10000;

function rms(a: Int16Array): number {
  if (a.length === 0) return 0;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * a[i]!;
  return Math.sqrt(s / a.length);
}

export class LiveFollow {
  private readonly follower: Follower;
  private readonly now: () => number;
  private readonly windowSamples: number;
  private readonly ring: Int16Array;
  private writePos = 0;
  private filled = 0;
  private readonly intervalMs: number;
  private readonly silenceRms: number;
  private enabled = false;
  private lastAudioAt = -Infinity;
  private level = 0;
  private heard = '';
  private lastError: string | undefined;
  private inFlight = false;
  private lastReason: string | undefined;
  private lastMoveConfidence: number | undefined;
  private reqTimer: ReturnType<typeof setInterval> | undefined;
  private tickTimer: ReturnType<typeof setInterval> | undefined;
  private running = false;
  private lastSent = '';
  private lastEmitAt = -Infinity;
  private dirty = false;

  constructor(
    private readonly o: LiveFollowOptions,
    private readonly hooks: LiveHooks,
  ) {
    this.now = o.now ?? Date.now;
    this.follower = new Follower(o.show, { track: o.track });
    this.windowSamples = Math.round((o.windowSec ?? 6) * SAMPLE_RATE);
    this.ring = new Int16Array(this.windowSamples + 2 * SAMPLE_RATE);
    this.intervalMs = o.intervalMs ?? 800;
    this.silenceRms = o.silenceRms ?? 300;
  }

  pushAudio(pcm: Int16Array): void {
    if (pcm.length === 0) return;
    const src = pcm.length > this.ring.length ? pcm.subarray(pcm.length - this.ring.length) : pcm;
    const first = Math.min(src.length, this.ring.length - this.writePos);
    this.ring.set(src.subarray(0, first), this.writePos);
    this.ring.set(src.subarray(first), 0);
    this.writePos = (this.writePos + src.length) % this.ring.length;
    this.filled = Math.min(this.ring.length, this.filled + src.length);
    this.lastAudioAt = this.now();
    const lvl = Math.min(1, rms(src) / LEVEL_FULL);
    this.level = lvl > this.level ? lvl : this.level * 0.7 + lvl * 0.3;
    this.dirty = true;
  }

  setEnabled(on: boolean): void {
    if (on === this.enabled) return;
    this.enabled = on;
    if (on) this.lastError = undefined;
    if (on) this.follower.manual(this.hooks.current(), this.now(), 0);
    this.dirty = true;
    this.flush(true);
  }

  /** The operator moved by hand: let the follower back off. */
  manual(): void {
    this.follower.manual(this.hooks.current(), this.now());
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.reqTimer = setInterval(() => void this.poll(), this.intervalMs);
    this.tickTimer = setInterval(() => this.tick(), TICK_MS);
    this.reqTimer.unref?.();
    this.tickTimer.unref?.();
  }

  stop(): void {
    this.running = false;
    clearInterval(this.reqTimer);
    clearInterval(this.tickTimer);
    this.reqTimer = this.tickTimer = undefined;
  }

  info(): FollowInfo {
    const audio = this.now() - this.lastAudioAt <= AUDIO_FRESH_MS;
    let status: FollowInfo['status'];
    if (!this.enabled) status = 'off';
    else if (this.lastError !== undefined) status = 'error';
    else if (!audio) status = 'no-audio';
    else status = this.follower.status().status;
    const info: FollowInfo = {
      t: 'follow',
      on: this.enabled,
      status,
      heard: this.heard,
      confidence: Math.round(this.follower.status().confidence * 100) / 100,
      audio,
      level: Math.round((audio ? this.level : 0) * 20) / 20,
    };
    if (this.lastReason !== undefined) info.reason = this.lastReason;
    if (this.lastMoveConfidence !== undefined) info.moveConfidence = this.lastMoveConfidence;
    if (this.lastError !== undefined) info.error = this.lastError;
    return info;
  }

  private window(): Int16Array {
    const n = Math.min(this.windowSamples, this.filled);
    const out = new Int16Array(n);
    const start = (this.writePos - n + this.ring.length) % this.ring.length;
    const first = Math.min(n, this.ring.length - start);
    out.set(this.ring.subarray(start, start + first), 0);
    out.set(this.ring.subarray(0, n - first), first);
    return out;
  }

  private apply(d: ReturnType<Follower['tick']>): void {
    if (d.action !== 'goto') return;
    this.lastReason = d.reason;
    this.lastMoveConfidence = Math.round(d.confidence * 100) / 100;
    this.dirty = true;
    this.hooks.goto(d.cue);
  }

  private tick(): void {
    if (this.enabled) this.apply(this.follower.tick(this.hooks.current(), this.now()));
    this.dirty = true; // staleness of audio changes the status with no event
    this.flush(false);
  }

  private async poll(): Promise<void> {
    if (!this.enabled || this.inFlight) return;
    if (this.now() - this.lastAudioAt > AUDIO_FRESH_MS) return;
    const win = this.window();
    if (win.length < MIN_SAMPLES || rms(win) < this.silenceRms) return;
    this.inFlight = true;
    try {
      const text = await this.o.recognizer.transcribe(win, {
        language: this.o.language,
        prompt: this.follower.prompt(this.hooks.current()),
      });
      if (!this.running || !this.enabled) return;
      if (this.lastError !== undefined) this.lastError = undefined;
      const t = text.trim();
      if (t !== '') this.heard = Array.from(t).slice(0, MAX_HEARD).join('');
      this.apply(this.follower.update(text, this.hooks.current(), this.now()));
      this.dirty = true;
    } catch (e) {
      this.lastError = (e as Error).message || String(e);
      this.dirty = true;
    } finally {
      this.inFlight = false;
      this.flush(false);
    }
  }

  /** Emit when something changed, at most 4 times a second. */
  private flush(force: boolean): void {
    if (!this.dirty) return;
    const t = this.now();
    if (!force && t - this.lastEmitAt < MIN_EMIT_MS) return;
    this.dirty = false;
    const info = this.info();
    const text = JSON.stringify(info);
    if (text === this.lastSent) return;
    this.lastSent = text;
    this.lastEmitAt = t;
    this.hooks.onStatus(info);
  }
}
