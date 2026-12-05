import type { Diagnostic } from '../diagnostics.js';
import { MAX_LINES } from './limits.js';
import type { Rule } from './types.js';

/** LINES: at most 2 lines per track. */
export const checkLines: Rule = (show) => {
  const out: Diagnostic[] = [];
  for (const cue of show.cues) {
    if (cue.type !== 'dialogue') continue;
    for (const [locale, track] of Object.entries(cue.tracks)) {
      if (track.lines.length > MAX_LINES) {
        out.push({
          rule: 'LINES',
          severity: 'error',
          cueId: cue.id,
          message: `${locale} track has ${track.lines.length} lines (max ${MAX_LINES})`,
        });
      }
    }
  }
  return out;
};
