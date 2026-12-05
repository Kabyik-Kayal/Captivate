import type { Diagnostic } from '../diagnostics.js';
import type { Rule } from './types.js';

/** TRACKS: every dialogue cue has non-empty text for every declared locale, and no others. */
export const checkTracks: Rule = (show) => {
  const out: Diagnostic[] = [];
  const declared = show.production.locales;
  for (const cue of show.cues) {
    if (cue.type !== 'dialogue') continue;
    for (const locale of declared) {
      const track = Object.hasOwn(cue.tracks, locale) ? cue.tracks[locale] : undefined;
      if (!track || track.lines.length === 0) {
        out.push({
          rule: 'TRACKS',
          severity: 'error',
          cueId: cue.id,
          message: `missing ${locale} track`,
        });
      }
    }
    for (const locale of Object.keys(cue.tracks)) {
      if (!declared.includes(locale)) {
        out.push({
          rule: 'TRACKS',
          severity: 'error',
          cueId: cue.id,
          message: `track for undeclared locale ${locale}`,
        });
      }
    }
  }
  return out;
};
