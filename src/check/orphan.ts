import type { Diagnostic } from '../diagnostics.js';
import { countGraphemes } from '../text/graphemes.js';
import { limitsFor } from './limits.js';
import type { Rule } from './types.js';

/** A first line counts as "long" when it fills at least this share of the line limit. */
export const ORPHAN_LONG_FRACTION = 0.6;

/** ORPHAN (warn): second line is a single word while the first line is long. */
export const checkOrphan: Rule = (show) => {
  const out: Diagnostic[] = [];
  for (const cue of show.cues) {
    if (cue.type !== 'dialogue') continue;
    for (const [locale, track] of Object.entries(cue.tracks)) {
      if (track.lines.length !== 2) continue;
      const [first, second] = track.lines as [string, string];
      const single = second.trim().split(/\s+/).length === 1;
      const { lineLen } = limitsFor(locale).limits;
      if (single && countGraphemes(first, locale) >= lineLen * ORPHAN_LONG_FRACTION) {
        out.push({
          rule: 'ORPHAN',
          severity: 'warn',
          cueId: cue.id,
          message: `${locale} second line is the single word "${second.trim()}"`,
        });
      }
    }
  }
  return out;
};
