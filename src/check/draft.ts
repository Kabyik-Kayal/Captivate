import type { Rule } from './types.js';
import type { Diagnostic } from '../diagnostics.js';

/** DRAFT (warn): a track is still marked draft. */
export const checkDraft: Rule = (show) => {
  const out: Diagnostic[] = [];
  for (const cue of show.cues) {
    if (cue.type !== 'dialogue') continue;
    for (const [locale, track] of Object.entries(cue.tracks)) {
      if (track.draft) {
        out.push({
          rule: 'DRAFT',
          severity: 'warn',
          cueId: cue.id,
          message: `${locale} track is still a draft`,
        });
      }
    }
  }
  return out;
};
