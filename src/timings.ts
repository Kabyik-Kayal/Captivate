import type { Show } from './schema.js';

/** Rehearsal timings: cue id -> list of elapsed ms the cue was live. */
export type Timings = Record<string, number[]>;

export function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** Validate untrusted JSON into Timings; throws on a bad shape. */
export function parseTimings(data: unknown): Timings {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new Error('timings must be an object of cueId -> [ms, ...]');
  }
  const out: Timings = {};
  for (const [id, v] of Object.entries(data)) {
    if (!Array.isArray(v) || v.some((n) => typeof n !== 'number' || !Number.isFinite(n) || n <= 0)) {
      throw new Error(`timings for ${id} must be an array of positive numbers`);
    }
    out[id] = v as number[];
  }
  return out;
}

/**
 * Return a copy of the show where each cue with recorded times gets
 * durationSec = median(ms)/1000 (2 dp) and durationSource "rehearsal".
 * Cues whose rounded median is not positive are left unchanged.
 */
export function applyTimings(show: Show, timings: Timings): Show {
  return {
    ...show,
    cues: show.cues.map((cue) => {
      const ms = timings[cue.id];
      if (!ms || ms.length === 0) return cue;
      const sec = Math.round((median(ms) / 1000) * 100) / 100;
      if (!(sec > 0)) return cue;
      return { ...cue, durationSec: sec, durationSource: 'rehearsal' as const };
    }),
  };
}
