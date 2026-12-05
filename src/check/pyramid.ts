import type { Diagnostic } from '../diagnostics.js';
import { countGraphemes } from '../text/graphemes.js';
import type { Rule } from './types.js';

export const PYRAMID_RATIO = 1.3;

/** PYRAMID (warn): first line is more than 30% longer than the second (prefer bottom-heavy). */
export const checkPyramid: Rule = (show) => {
  const out: Diagnostic[] = [];
  for (const cue of show.cues) {
    if (cue.type !== 'dialogue') continue;
    for (const [locale, track] of Object.entries(cue.tracks)) {
      if (track.lines.length !== 2) continue;
      const a = countGraphemes(track.lines[0]!, locale);
      const b = countGraphemes(track.lines[1]!, locale);
      if (a > b * PYRAMID_RATIO) {
        out.push({
          rule: 'PYRAMID',
          severity: 'warn',
          cueId: cue.id,
          message: `${locale} first line (${a}) is more than 30% longer than the second (${b}); prefer a bottom-heavy split`,
        });
      }
    }
  }
  return out;
};
