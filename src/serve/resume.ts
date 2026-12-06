import type { Show } from '../schema.js';

/** Saved state older than this is treated as a previous night's, not a restart. */
export const RESUME_WINDOW_MS = 30 * 60 * 1000;

/** `auto`: resume only if recent. `resume`: resume if the cue exists. `fresh`: never resume. */
export type ResumeMode = 'auto' | 'fresh' | 'resume';

export type StartupReason = 'resumed' | 'fresh-flag' | 'no-state' | 'unknown-cue' | 'stale' | 'no-timestamp';

export interface StartupInfo {
  resumed: boolean;
  reason: StartupReason;
  /** Index of the cue the server starts on. */
  cue: number;
  cueId: string;
  blackout: boolean;
  /** Age of the saved state in ms, when it had a valid timestamp. */
  ageMs?: number;
}

export interface StartupDecision {
  /** Resume point to hand to the Engine, or null to start at cue 0. */
  initial: { cueId: string; blackout: boolean } | null;
  info: StartupInfo;
}

/**
 * Pure startup policy. Resuming anywhere but the first cue always starts in blackout so
 * stale text is never shown to the audience: the operator un-blacks deliberately.
 */
export function decideStartup(saved: unknown, show: Show, mode: ResumeMode, nowMs: number): StartupDecision {
  const first = show.cues[0]!;
  const fresh = (reason: StartupReason, ageMs?: number): StartupDecision => ({
    initial: null,
    info: { resumed: false, reason, cue: 0, cueId: first.id, blackout: false, ...(ageMs !== undefined && { ageMs }) },
  });
  if (mode === 'fresh') return fresh('fresh-flag');
  if (typeof saved !== 'object' || saved === null) return fresh('no-state');
  const s = saved as Record<string, unknown>;
  const idx = typeof s.cueId === 'string' ? show.cues.findIndex((c) => c.id === s.cueId) : -1;
  if (idx < 0) return fresh('unknown-cue');
  const savedAt = typeof s.savedAt === 'number' && Number.isFinite(s.savedAt) ? s.savedAt : undefined;
  const ageMs = savedAt === undefined ? undefined : Math.max(0, nowMs - savedAt);
  if (mode === 'auto') {
    if (ageMs === undefined) return fresh('no-timestamp');
    if (ageMs > RESUME_WINDOW_MS) return fresh('stale', ageMs);
  }
  const blackout = idx > 0 ? true : s.blackout === true;
  return {
    initial: { cueId: show.cues[idx]!.id, blackout },
    info: { resumed: true, reason: 'resumed', cue: idx, cueId: show.cues[idx]!.id, blackout, ...(ageMs !== undefined && { ageMs }) },
  };
}

function formatAge(ms: number): string {
  const min = ms / 60_000;
  if (min < 1) return 'under a minute';
  if (min < 60) return `${Math.round(min)} min`;
  const h = min / 60;
  if (h < 48) return `${Math.round(h)} h`;
  return `${Math.round(h / 24)} d`;
}

/** One-line, operator-facing description of what startup did. */
export function describeStartup(info: StartupInfo, cueCount: number): string {
  const where = `cue ${info.cue + 1}`;
  if (info.resumed) {
    return `Resumed at ${where}/${cueCount} (${info.cueId})${info.blackout ? ', in blackout' : ''}`;
  }
  const why: Record<Exclude<StartupReason, 'resumed'>, string> = {
    'fresh-flag': '--fresh',
    'no-state': 'no saved state',
    'unknown-cue': 'saved cue is not in this show',
    stale: `saved state is ${formatAge(info.ageMs ?? 0)} old; use --resume to continue`,
    'no-timestamp': 'saved state has no timestamp; use --resume to continue',
  };
  return `Starting fresh at ${where} (${why[info.reason as Exclude<StartupReason, 'resumed'>]})`;
}
