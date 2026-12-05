import type { Diagnostic } from '../diagnostics.js';
import type { Rule } from './types.js';

/** IDS: every cue id is unique; each repeat of an earlier id is an error. */
export const checkIds: Rule = (show) => {
  const out: Diagnostic[] = [];
  const seen = new Set<string>();
  for (const cue of show.cues) {
    if (seen.has(cue.id)) {
      out.push({
        rule: 'IDS',
        severity: 'error',
        cueId: cue.id,
        message: `duplicate cue id ${cue.id}`,
      });
    }
    seen.add(cue.id);
  }
  return out;
};
