import type { Diagnostic } from '../diagnostics.js';
import { deltaE76 } from './color.js';
import type { Rule } from './types.js';

export const MIN_DELTA_E = 20;

/** DISTINCT (warn): any two cast colours with CIE76 delta E below 20. */
export const checkDistinct: Rule = (show, map) => {
  const out: Diagnostic[] = [];
  const entries = Object.entries(show.production.cast);
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const [nameA, a] = entries[i]!;
      const [nameB, b] = entries[j]!;
      const de = deltaE76(a.color, b.color);
      if (de < MIN_DELTA_E) {
        const line = Object.hasOwn(map.cast, nameB) ? map.cast[nameB] : undefined;
        out.push({
          rule: 'DISTINCT',
          severity: 'warn',
          ...(line ? { line } : {}),
          message: `cast colours for ${nameA} and ${nameB} are hard to tell apart (deltaE ${de.toFixed(1)}, min ${MIN_DELTA_E})`,
        });
      }
    }
  }
  return out;
};
