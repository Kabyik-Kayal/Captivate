import type { Show } from '../schema.js';
import { Follower, type FollowOptions, type FollowReason } from './align.js';

export interface Segment {
  fromMs: number;
  toMs: number;
  text: string;
}

export interface Move {
  /** Simulated time in seconds. */
  t: number;
  from: number;
  cue: number;
  reason: FollowReason;
  confidence: number;
}

export interface ReplayOptions extends Partial<Omit<FollowOptions, 'track'>> {
  track: string;
  /** Seconds of audio the recognizer sees at each step (default 6). */
  window?: number;
  /** Seconds between steps (default 1). */
  step?: number;
}

export interface ReplayResult {
  moves: Move[];
  finalCue: number;
  /** Distinct cues that were current at some point (including the first). */
  reached: number;
  total: number;
  byReason: Record<FollowReason, number>;
}

/** Parse whisper.cpp `-oj` output. Throws on a wrong shape. */
export function parseWhisper(data: unknown): Segment[] {
  const list = (data as { transcription?: unknown } | null)?.transcription;
  if (!Array.isArray(list)) throw new Error('expected a "transcription" array (whisper-cli -oj output)');
  return list.map((s, i) => {
    const seg = s as { offsets?: { from?: unknown; to?: unknown }; text?: unknown };
    const from = seg?.offsets?.from;
    const to = seg?.offsets?.to;
    if (typeof from !== 'number' || typeof to !== 'number' || typeof seg.text !== 'string') {
      throw new Error(`transcription[${i}] needs offsets.from, offsets.to and text`);
    }
    return { fromMs: from, toMs: to, text: seg.text };
  });
}

export function replay(show: Show, segments: Segment[], opts: ReplayOptions): ReplayResult {
  const { window = 6, step = 1, ...followOpts } = opts;
  const follower = new Follower(show, followOpts);
  const end = segments.reduce((m, s) => Math.max(m, s.toMs), 0) / 1000;
  const visited = new Set<number>([0]);
  const moves: Move[] = [];
  const byReason: Record<FollowReason, number> = { anticipate: 0, catchup: 0, recover: 0, dwell: 0 };
  let current = 0;

  const apply = (d: ReturnType<Follower['update']>, t: number): void => {
    if (d.action !== 'goto') return;
    moves.push({ t, from: current, cue: d.cue, reason: d.reason, confidence: d.confidence });
    byReason[d.reason]++;
    current = d.cue;
    visited.add(current);
  };

  for (let i = 0; i * step <= end + 1e-9; i++) {
    const t = i * step;
    const lo = (t - window) * 1000;
    const hi = t * 1000;
    const text = segments
      .filter((s) => s.fromMs <= hi && s.toMs >= lo)
      .map((s) => s.text.trim())
      .join(' ');
    apply(follower.update(text, current, hi), t);
    apply(follower.tick(current, hi), t);
  }
  return { moves, finalCue: current, reached: visited.size, total: show.cues.length, byReason };
}

export function formatTime(t: number): string {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(1).padStart(4, '0')}`;
}

function cueText(show: Show, idx: number, track: string): string {
  const c = show.cues[idx];
  if (!c) return '';
  if (c.type === 'dialogue') return (c.tracks[track]?.lines ?? []).join(' ');
  return c.text;
}

export function formatMove(show: Show, m: Move, track: string): string {
  const id = show.cues[m.cue]?.id ?? `#${m.cue}`;
  const text = Array.from(cueText(show, m.cue, track)).slice(0, 50).join('');
  return `${formatTime(m.t)}  ${id}  ${m.reason} ${m.confidence.toFixed(2)}  ${text}`;
}

export function formatSummary(show: Show, r: ReplayResult): string {
  const reasons = (Object.keys(r.byReason) as FollowReason[]).map((k) => `${k} ${r.byReason[k]}`).join(', ');
  const id = show.cues[r.finalCue]?.id ?? `#${r.finalCue}`;
  return `cues reached: ${r.reached}/${r.total}\nmoves: ${r.moves.length} (${reasons})\nfinal cue: ${id}\n`;
}
