import { createHash } from 'node:crypto';
import type { Diagnostic } from './diagnostics.js';
import type { Cue, Show } from './schema.js';

/** Samples recorded for one cue. `fp` is absent only for entries read from a v1 file. */
export interface CueTimings {
  fp?: string;
  ms: number[];
}

/** Rehearsal timings file (version 2): cue id -> fingerprint of the text + elapsed ms samples. */
export interface Timings {
  version: 2;
  cues: Record<string, CueTimings>;
}

export function emptyTimings(): Timings {
  return { version: 2, cues: {} };
}

export function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/**
 * Stable 12-hex fingerprint of what a cue says: type, speaker and every track line
 * (dialogue, tracks ordered by locale) or the text (sound/event). Ids, zones, draft flags
 * and durations are deliberately excluded so only a change of wording invalidates timings.
 */
export function cueFingerprint(cue: Cue): string {
  const payload =
    cue.type === 'dialogue'
      ? [
          cue.type,
          cue.speaker,
          Object.keys(cue.tracks)
            .sort()
            .map((locale) => [locale, cue.tracks[locale]!.lines]),
        ]
      : [cue.type, '', cue.text];
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 12);
}

function checkSamples(id: string, v: unknown): number[] {
  if (!Array.isArray(v) || v.some((n) => typeof n !== 'number' || !Number.isFinite(n) || n <= 0)) {
    throw new Error(`timings for ${id} must be an array of positive numbers`);
  }
  return v as number[];
}

/**
 * Validate untrusted JSON into Timings; throws on a bad shape. Accepts the v2 shape
 * `{ version: 2, cues: { id: { fp, ms } } }` and the legacy v1 shape `{ id: [ms, ...] }`
 * (v1 entries come back without `fp`).
 */
export function parseTimings(data: unknown): Timings {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new Error('timings must be a JSON object');
  }
  const obj = data as Record<string, unknown>;
  const out = emptyTimings();
  if ('version' in obj) {
    if (obj.version !== 2) throw new Error(`unsupported timings version ${JSON.stringify(obj.version)}`);
    const cues = obj.cues;
    if (typeof cues !== 'object' || cues === null || Array.isArray(cues)) {
      throw new Error('timings "cues" must be an object of cueId -> { fp, ms }');
    }
    for (const [id, v] of Object.entries(cues)) {
      if (typeof v !== 'object' || v === null || Array.isArray(v)) {
        throw new Error(`timings for ${id} must be an object { fp, ms }`);
      }
      const e = v as Record<string, unknown>;
      if (typeof e.fp !== 'string' || !/^[0-9a-f]{12}$/.test(e.fp)) {
        throw new Error(`timings for ${id} need a 12-hex "fp"`);
      }
      out.cues[id] = { fp: e.fp, ms: checkSamples(id, e.ms) };
    }
    return out;
  }
  for (const [id, v] of Object.entries(obj)) out.cues[id] = { ms: checkSamples(id, v) };
  return out;
}

/**
 * Return a copy of the show where each cue with recorded times gets
 * durationSec = median(ms)/1000 (2 dp) and durationSource "rehearsal".
 * Cues whose rounded median is not positive are left unchanged, as are cues whose
 * fingerprint no longer matches (one TIMINGS warning each). Legacy entries without a
 * fingerprint are applied, with a single TIMINGS warning.
 */
export function applyTimings(show: Show, timings: Timings): { show: Show; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  let legacy = false;
  const cues = show.cues.map((cue) => {
    const entry = timings.cues[cue.id];
    if (!entry || entry.ms.length === 0) return cue;
    if (entry.fp === undefined) legacy = true;
    else if (entry.fp !== cueFingerprint(cue)) {
      diagnostics.push({
        rule: 'TIMINGS',
        severity: 'warn',
        cueId: cue.id,
        message: `timings for ${cue.id} were recorded for different text; ignored`,
      });
      return cue;
    }
    const sec = Math.round((median(entry.ms) / 1000) * 100) / 100;
    if (!(sec > 0)) return cue;
    return { ...cue, durationSec: sec, durationSource: 'rehearsal' as const };
  });
  if (legacy) {
    diagnostics.unshift({
      rule: 'TIMINGS',
      severity: 'warn',
      message: 'timings file has no fingerprints (old format) and may be misaligned with this show',
    });
  }
  return { show: { ...show, cues }, diagnostics };
}
