import type { Diagnostic } from '../diagnostics.js';
import { contrastOnBlack } from './color.js';
import type { Rule } from './types.js';

export const MIN_CONTRAST = 7;

/** CONTRAST: each cast colour has at least 7:1 contrast against #000000. */
export const checkContrast: Rule = (show, map) => {
  const out: Diagnostic[] = [];
  for (const [name, member] of Object.entries(show.production.cast)) {
    const ratio = contrastOnBlack(member.color);
    if (ratio < MIN_CONTRAST) {
      const line = Object.hasOwn(map.cast, name) ? map.cast[name] : undefined;
      out.push({
        rule: 'CONTRAST',
        severity: 'error',
        ...(line ? { line } : {}),
        message: `cast ${name} colour ${member.color} has contrast ${ratio.toFixed(2)}:1 on black (min ${MIN_CONTRAST}:1)`,
      });
    }
  }
  return out;
};
