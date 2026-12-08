import type { Show } from '../schema.js';

export interface FollowOptions {
  /** Locale whose track text the actors speak, e.g. 'bn-IN' or 'en-IN'. */
  track: string;
  /** Dialogue cues ahead to consider (default 4). */
  lookahead?: number;
  jumpCoverage?: number;
  anticipateCoverage?: number;
  anticipateTail?: number;
  minMatchedGrams?: number;
  cooldownMs?: number;
  lostAfterMs?: number;
  recoverCoverage?: number;
  recoverMinGrams?: number;
  recoverMargin?: number;
  /** Minimum time on a non-dialogue cue before moving on (default 2000). */
  minDwellMs?: number;
}

export type FollowReason = 'anticipate' | 'catchup' | 'recover' | 'dwell';
export type Decision =
  | { action: 'none' }
  | { action: 'goto'; cue: number; reason: FollowReason; confidence: number };
export type FollowStatus = 'idle' | 'following' | 'lost';

const NONE: Decision = { action: 'none' };

const DEFAULTS = {
  lookahead: 4,
  jumpCoverage: 0.55,
  anticipateCoverage: 0.6,
  anticipateTail: 0.7,
  minMatchedGrams: 8,
  cooldownMs: 1200,
  lostAfterMs: 12000,
  recoverCoverage: 0.75,
  recoverMinGrams: 15,
  recoverMargin: 0.15,
  minDwellMs: 2000,
};

const HALLUCINATIONS = new Set([
  'thank you',
  'thanks for watching',
  'thank you for watching',
  'you',
  'bye',
  'subtitles by the amara org community',
  'music',
]);

/** NFC, lowercase, punctuation and symbols (incl. the Bangla danda) to spaces, whitespace collapsed. Keeps letters, marks, digits. */
export function normalize(s: string): string {
  return s
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\p{P}\p{S}]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** Strip whisper noise tags; return '' if only a silence hallucination (or nothing) remains. */
export function cleanTranscript(s: string): string {
  const cleaned = s
    .replace(/\[[^\]]*\]/gu, ' ')
    .replace(/\([^)]*\)/gu, ' ')
    .replace(/\*[^*]*\*/gu, ' ')
    .replace(/♪/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  const n = normalize(cleaned);
  if (n === '' || HALLUCINATIONS.has(n)) return '';
  return cleaned;
}

/** Character trigrams (by code point) of ' ' + normalize(s) + ' '. */
export function gramSet(s: string): Set<string> {
  const cps = Array.from(' ' + normalize(s) + ' ');
  const out = new Set<string>();
  for (let i = 0; i + 3 <= cps.length; i++) out.add(cps[i]! + cps[i + 1]! + cps[i + 2]!);
  return out;
}

export interface Coverage {
  coverage: number;
  matched: number;
  total: number;
}

/** Share of the cue's trigrams found in the transcript's trigrams. */
export function coverage(cue: string | Set<string>, transcript: string | Set<string>): Coverage {
  const cg = typeof cue === 'string' ? gramSet(cue) : cue;
  const tg = typeof transcript === 'string' ? gramSet(transcript) : transcript;
  let matched = 0;
  for (const g of cg) if (tg.has(g)) matched++;
  return { coverage: cg.size === 0 ? 0 : matched / cg.size, matched, total: cg.size };
}

/** The last 40% of the normalized cue text (by code points; at least 12, or all if shorter). */
export function tailText(cueText: string): string {
  const cps = Array.from(normalize(cueText));
  const n = cps.length;
  const len = n <= 12 ? n : Math.min(n, Math.max(12, Math.ceil(n * 0.4)));
  return cps.slice(n - len).join('').trim();
}

export function tailCoverage(cue: string, transcript: string | Set<string>): number {
  return coverage(tailText(cue), transcript).coverage;
}

interface Prepared {
  grams: Set<string>;
  tail: Set<string>;
}

interface Scored {
  idx: number;
  cov: number;
  matched: number;
}

export class Follower {
  private readonly o: Required<Omit<FollowOptions, 'track'>> & { track: string };
  private readonly prepared: (Prepared | undefined)[];
  private readonly texts: (string | undefined)[];
  private anticipated = new Set<number>();
  private lastGotoAt = -Infinity;
  private suppressUntil = -Infinity;
  private seenCue = Number.NaN;
  private seenAt = 0;
  private lowSince: number | undefined;
  private st: FollowStatus = 'idle';
  private conf = 0;
  private lastReason: FollowReason | undefined;

  constructor(private readonly show: Show, opts: FollowOptions) {
    this.o = { ...DEFAULTS, ...stripUndefined(opts), track: opts.track };
    this.texts = show.cues.map((c) => {
      if (c.type !== 'dialogue') return undefined;
      const t = c.tracks[this.o.track];
      if (!t) return undefined;
      const text = t.lines.join(' ');
      return normalize(text) === '' ? undefined : text;
    });
    this.prepared = this.texts.map((t) =>
      t === undefined ? undefined : { grams: gramSet(t), tail: gramSet(tailText(t)) },
    );
  }

  update(transcript: string, current: number, now: number): Decision {
    this.noteCurrent(current, now);
    const T = cleanTranscript(transcript);
    if (T === '') return NONE;
    const tg = gramSet(T);
    const o = this.o;
    const p = current;
    const pp = this.prepared[p];
    const covP = pp ? coverage(pp.grams, tg) : { coverage: 0, matched: 0, total: 0 };
    this.conf = covP.coverage;
    const wasLost = this.st === 'lost';

    if (covP.coverage >= 0.3) {
      this.lowSince = undefined;
      this.st = 'following';
    } else {
      this.lowSince ??= now;
      if (now - this.lowSince > o.lostAfterMs) this.st = 'lost';
    }

    if (now < this.suppressUntil || now - this.lastGotoAt < o.cooldownMs) return NONE;

    // Candidates: the next `lookahead` matchable dialogue cues after p.
    const cands: Scored[] = [];
    let lastCand = p;
    for (let i = p + 1; i < this.show.cues.length && cands.length < o.lookahead; i++) {
      const pr = this.prepared[i];
      if (!pr) continue;
      const c = coverage(pr.grams, tg);
      cands.push({ idx: i, cov: c.coverage, matched: c.matched });
      lastCand = i;
    }

    // 1. catchup
    let best: Scored | undefined;
    for (const c of cands) if (!best || c.cov > best.cov) best = c;
    if (
      best &&
      best.cov >= o.jumpCoverage &&
      best.matched >= o.minMatchedGrams &&
      (!pp || best.cov >= covP.coverage + 0.1)
    ) {
      let target = best.idx;
      const tailCov = coverage(this.prepared[best.idx]!.tail, tg).coverage;
      if (best.cov >= 0.8 && tailCov >= o.anticipateTail && target + 1 < this.show.cues.length) target++;
      return this.go(target, 'catchup', best.cov, now);
    }

    // 2. anticipate
    if (pp && p + 1 < this.show.cues.length && !this.anticipated.has(p)) {
      const tailCov = coverage(pp.tail, tg).coverage;
      if (
        covP.coverage >= o.anticipateCoverage &&
        tailCov >= o.anticipateTail &&
        covP.matched >= Math.min(o.minMatchedGrams, pp.grams.size * 0.6)
      ) {
        this.anticipated.add(p);
        return this.go(p + 1, 'anticipate', covP.coverage, now);
      }
    }

    // 3. recover
    if (wasLost || this.st === 'lost') {
      let b1: Scored | undefined;
      let b2 = 0;
      for (let i = lastCand + 1; i < this.show.cues.length; i++) {
        const pr = this.prepared[i];
        if (!pr) continue;
        const c = coverage(pr.grams, tg);
        if (!b1 || c.coverage > b1.cov) {
          if (b1) b2 = Math.max(b2, b1.cov);
          b1 = { idx: i, cov: c.coverage, matched: c.matched };
        } else if (c.coverage > b2) b2 = c.coverage;
      }
      if (
        b1 &&
        b1.cov >= o.recoverCoverage &&
        b1.matched >= o.recoverMinGrams &&
        b1.cov - b2 >= o.recoverMargin
      ) {
        return this.go(b1.idx, 'recover', b1.cov, now);
      }
    }
    return NONE;
  }

  tick(current: number, now: number): Decision {
    this.noteCurrent(current, now);
    if (now < this.suppressUntil) return NONE;
    if (this.prepared[current]) return NONE;
    const cue = this.show.cues[current];
    if (!cue || current + 1 >= this.show.cues.length) return NONE;
    const dwell = Math.max(this.o.minDwellMs, cue.durationSec * 1000);
    if (now - this.seenAt >= dwell) return this.go(current + 1, 'dwell', 1, now);
    return NONE;
  }

  manual(current: number, now: number, ms = 2000): void {
    this.anticipated.clear();
    this.lastGotoAt = now;
    this.suppressUntil = now + ms;
    this.seenCue = current;
    this.seenAt = now;
    this.lowSince = undefined;
  }

  /**
   * Recognizer hint: the dialogue already spoken (the two matchable cues before `current`),
   * keeping the last ~220 chars. Never upcoming lines: whisper can leak prompt text into its
   * output on music or unclear audio, and leaked future lines would trigger false jumps.
   * Leaked past lines are harmless because the follower never moves backwards.
   */
  prompt(current: number): string {
    const parts: string[] = [];
    for (let i = current - 1; i >= 0 && parts.length < 2; i--) {
      const t = this.texts[i];
      if (t !== undefined) parts.unshift(t);
    }
    const cps = Array.from(parts.join(' '));
    return cps.length <= 220 ? cps.join('') : cps.slice(cps.length - 220).join('').trimStart();
  }

  status(): { status: FollowStatus; confidence: number; lastReason?: FollowReason } {
    const s: { status: FollowStatus; confidence: number; lastReason?: FollowReason } = {
      status: this.st,
      confidence: this.conf,
    };
    if (this.lastReason !== undefined) s.lastReason = this.lastReason;
    return s;
  }

  private noteCurrent(current: number, now: number): void {
    if (current !== this.seenCue) {
      this.seenCue = current;
      this.seenAt = now;
    }
  }

  private go(cue: number, reason: FollowReason, confidence: number, now: number): Decision {
    this.lastGotoAt = now;
    this.st = 'following';
    this.lowSince = undefined;
    this.lastReason = reason;
    this.conf = confidence;
    this.seenCue = cue;
    this.seenAt = now;
    return { action: 'goto', cue, reason, confidence };
  }
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}
