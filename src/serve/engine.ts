import type { Show } from '../schema.js';
import { cueFingerprint, emptyTimings, type Timings } from '../timings.js';

/** Full state, broadcast to every client on every change (never a diff). */
export interface StateMessage {
  t: 'state';
  cue: number;
  cueId: string;
  blackout: boolean;
  note: string | null;
  rehearsal: boolean;
  seq: number;
  ts: number;
}

/** What is written to the state file so a restart resumes in place. */
export interface PersistedState {
  showTitle: string;
  cueId: string;
  blackout: boolean;
  /** Wall-clock ms epoch of the write; decides whether a restart resumes or starts fresh. */
  savedAt: number;
}

export type Command =
  | { t: 'next' }
  | { t: 'prev' }
  | { t: 'goto'; cue?: number; cueId?: string }
  | { t: 'blackout' }
  | { t: 'note'; text: string | null }
  | { t: 'rehearsal'; on: boolean };

export type ApplyResult = { ok: true; changed: boolean } | { ok: false; message: string };

export const MAX_NOTE_LENGTH = 500;
/** Samples shorter than this are misfires, not performances, and are not recorded. */
export const MIN_SAMPLE_MS = 500;
/** A `prev` this soon after a recording `next` is a correction: the sample is removed again. */
export const UNDO_WINDOW_MS = 5000;

export interface EngineOptions {
  show: Show;
  now?: () => number;
  /** Resume point; ignored unless the cueId exists in the show. */
  initial?: { cueId?: unknown; blackout?: unknown } | null;
  /** Called after every state change with the new full state. */
  onChange?: (state: StateMessage, persisted: PersistedState) => void;
  /** Called when a rehearsal duration is recorded. `timings` is the cumulative table. */
  onTimings?: (timings: Timings) => void;
  /** Existing timings to append to. */
  timings?: Timings;
}

/** Showtime state machine. No I/O: persistence and broadcast are callbacks. */
export class Engine {
  private readonly show: Show;
  private readonly now: () => number;
  private readonly onChange?: EngineOptions['onChange'];
  private readonly onTimings?: EngineOptions['onTimings'];
  private readonly timings: Timings;
  private cue = 0;
  private blackout = false;
  private note: string | null = null;
  private rehearsal = false;
  private seq = 1;
  /** Live (non-blackout) ms accumulated on the current cue before `segStart`. */
  private liveAcc = 0;
  private segStart: number;
  /** The sample recorded by the most recent `next`, while it can still be undone. */
  private lastSample: { id: string; at: number } | null = null;

  constructor(opts: EngineOptions) {
    this.show = opts.show;
    this.now = opts.now ?? Date.now;
    this.onChange = opts.onChange;
    this.onTimings = opts.onTimings;
    this.timings = opts.timings ?? emptyTimings();
    const id = opts.initial?.cueId;
    if (typeof id === 'string') {
      const idx = this.show.cues.findIndex((c) => c.id === id);
      if (idx >= 0) {
        this.cue = idx;
        this.blackout = opts.initial?.blackout === true;
      }
    }
    this.segStart = this.now();
  }

  get cueCount(): number {
    return this.show.cues.length;
  }

  state(): StateMessage {
    return {
      t: 'state',
      cue: this.cue,
      cueId: this.show.cues[this.cue]!.id,
      blackout: this.blackout,
      note: this.note,
      rehearsal: this.rehearsal,
      seq: this.seq,
      ts: this.now(),
    };
  }

  persisted(): PersistedState {
    return {
      showTitle: this.show.production.title,
      cueId: this.show.cues[this.cue]!.id,
      blackout: this.blackout,
      savedAt: this.now(),
    };
  }

  private changed(): ApplyResult {
    this.seq++;
    this.onChange?.(this.state(), this.persisted());
    return { ok: true, changed: true };
  }

  /** Milliseconds the current cue has been live, not counting blackout. */
  private liveMs(t: number): number {
    return this.liveAcc + (this.blackout ? 0 : t - this.segStart);
  }

  private resetStopwatch(t: number): void {
    this.liveAcc = 0;
    this.segStart = t;
  }

  /** Record one sample for the current cue if it clears the misfire floor. */
  private recordSample(t: number): boolean {
    const ms = Math.round(this.liveMs(t));
    if (ms < MIN_SAMPLE_MS) return false;
    const cue = this.show.cues[this.cue]!;
    const id = cue.id;
    // Samples recorded for different text (ids are not stable) must not mix with new ones.
    const fp = cueFingerprint(cue);
    let entry = this.timings.cues[id];
    if (!entry || entry.fp !== fp) entry = this.timings.cues[id] = { fp, ms: [] };
    entry.ms.push(ms);
    this.lastSample = { id, at: t };
    this.onTimings?.(this.timings);
    return true;
  }

  private moveTo(index: number, forwardByNext: boolean, undoable = false): ApplyResult {
    const target = Math.max(0, Math.min(this.cueCount - 1, index));
    if (target === this.cue) return { ok: true, changed: false };
    const t = this.now();
    const undo = this.lastSample;
    this.lastSample = null;
    if (forwardByNext && this.rehearsal) {
      this.recordSample(t);
    } else if (undoable && undo && t - undo.at < UNDO_WINDOW_MS) {
      const entry = this.timings.cues[undo.id];
      if (entry) {
        entry.ms.pop();
        if (entry.ms.length === 0) delete this.timings.cues[undo.id];
        this.onTimings?.(this.timings);
      }
    }
    this.cue = target;
    this.resetStopwatch(t);
    this.note = null;
    return this.changed();
  }

  /** Validate and apply a client message (already JSON-parsed). */
  apply(msg: unknown): ApplyResult {
    if (typeof msg !== 'object' || msg === null || Array.isArray(msg)) {
      return { ok: false, message: 'command must be a JSON object' };
    }
    const m = msg as Record<string, unknown>;
    switch (m.t) {
      case 'next':
        return this.moveTo(this.cue + 1, true);
      case 'prev':
        return this.moveTo(this.cue - 1, false, true);
      case 'goto': {
        if (typeof m.cueId === 'string') {
          const idx = this.show.cues.findIndex((c) => c.id === m.cueId);
          if (idx < 0) return { ok: false, message: `unknown cueId ${m.cueId}` };
          return this.moveTo(idx, false);
        }
        if (typeof m.cue === 'number' && Number.isInteger(m.cue)) return this.moveTo(m.cue, false);
        return { ok: false, message: 'goto needs an integer "cue" or a string "cueId"' };
      }
      case 'blackout': {
        const t = this.now();
        if (this.blackout) this.segStart = t; // lights up: live time resumes now
        else this.liveAcc += t - this.segStart; // going dark: bank the live time so far
        this.blackout = !this.blackout;
        return this.changed();
      }
      case 'note': {
        if (m.text !== null && typeof m.text !== 'string') {
          return { ok: false, message: 'note "text" must be a string or null' };
        }
        const text = m.text === null ? null : m.text.trim() === '' ? null : m.text.trim();
        if (text !== null && text.length > MAX_NOTE_LENGTH) {
          return { ok: false, message: `note too long (max ${MAX_NOTE_LENGTH} characters)` };
        }
        if (text === this.note) return { ok: true, changed: false };
        this.note = text;
        return this.changed();
      }
      case 'rehearsal': {
        if (typeof m.on !== 'boolean') return { ok: false, message: 'rehearsal needs boolean "on"' };
        if (m.on === this.rehearsal) return { ok: true, changed: false };
        const t = this.now();
        this.lastSample = null;
        // Switching off times the cue that is live now; switching on starts the stopwatch.
        if (!m.on) this.recordSample(t);
        this.rehearsal = m.on;
        this.resetStopwatch(t);
        return this.changed();
      }
      default:
        return { ok: false, message: `unknown command ${JSON.stringify(m.t)}` };
    }
  }
}
