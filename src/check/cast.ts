import type { Diagnostic } from '../diagnostics.js';
import type { Rule } from './types.js';

/** CAST: every speaker is in the cast (error); unused cast members (warn). */
export const checkCast: Rule = (show, map) => {
  const out: Diagnostic[] = [];
  const used = new Set<string>();
  for (const cue of show.cues) {
    if (cue.type !== 'dialogue') continue;
    used.add(cue.speaker);
    if (!Object.hasOwn(show.production.cast, cue.speaker)) {
      out.push({
        rule: 'CAST',
        severity: 'error',
        cueId: cue.id,
        message: `speaker ${cue.speaker} is not in the cast`,
      });
    }
  }
  for (const name of Object.keys(show.production.cast)) {
    if (!used.has(name)) {
      const line = Object.hasOwn(map.cast, name) ? map.cast[name] : undefined;
      out.push({
        rule: 'CAST',
        severity: 'warn',
        ...(line ? { line } : {}),
        message: `cast member ${name} is never used`,
      });
    }
  }
  return out;
};
