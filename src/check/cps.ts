import type { Diagnostic } from '../diagnostics.js';
import { countGraphemes } from '../text/graphemes.js';
import { limitsFor } from './limits.js';
import type { Rule } from './types.js';

/** CPS: graphemes per second of cue duration, per locale. */
export const checkCps: Rule = (show) => {
  const out: Diagnostic[] = [];
  for (const cue of show.cues) {
    if (cue.type !== 'dialogue') continue;
    for (const [locale, track] of Object.entries(cue.tracks)) {
      const total = track.lines.reduce((sum, l) => sum + countGraphemes(l, locale), 0);
      const cps = total / cue.durationSec;
      const { cps: max } = limitsFor(locale).limits;
      if (cps > max) {
        const estimated = cue.durationSource === 'estimate';
        out.push({
          rule: 'CPS',
          severity: estimated ? 'warn' : 'error',
          cueId: cue.id,
          message:
            `${locale} reads at ${cps.toFixed(1)} graphemes/s (${total} in ${cue.durationSec}s; max ${max})` +
            (estimated ? ' (estimated duration; confirm with rehearsal timings)' : ''),
        });
      }
    }
  }
  return out;
};
