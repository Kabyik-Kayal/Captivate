import type { Diagnostic } from '../diagnostics.js';
import { countGraphemes } from '../text/graphemes.js';
import { MAX_LINES, limitsFor } from './limits.js';
import type { Rule } from './types.js';

/** LINE_LEN: max graphemes per line, per locale. Also warns once per locale without known limits. */
export const checkLineLen: Rule = (show) => {
  const out: Diagnostic[] = [];
  for (const locale of show.production.locales) {
    if (!limitsFor(locale).known) {
      out.push({
        rule: 'LINE_LEN',
        severity: 'warn',
        message: `no limits defined for locale ${locale}; using English limits`,
      });
    }
  }
  // Sound and event cues have a single text; budget it with the first declared locale's limits.
  const firstLocale = show.production.locales[0]!;
  const textMax = MAX_LINES * limitsFor(firstLocale).limits.lineLen;
  for (const cue of show.cues) {
    if (cue.type !== 'dialogue') {
      const n = countGraphemes(cue.text, firstLocale);
      if (n > textMax) {
        out.push({
          rule: 'LINE_LEN',
          severity: 'error',
          cueId: cue.id,
          message: `${cue.type} text has ${n} graphemes (max ${textMax})`,
        });
      }
      continue;
    }
    for (const [locale, track] of Object.entries(cue.tracks)) {
      const { lineLen } = limitsFor(locale).limits;
      track.lines.forEach((text, i) => {
        const n = countGraphemes(text, locale);
        if (n > lineLen) {
          out.push({
            rule: 'LINE_LEN',
            severity: 'error',
            cueId: cue.id,
            message: `${locale} line ${i + 1} has ${n} graphemes (max ${lineLen})`,
          });
        }
      });
    }
  }
  return out;
};
