import type { Diagnostic } from '../diagnostics.js';
import { showSchema } from '../schema.js';
import type { Rule } from './types.js';

/** Only a zone that is present but outside the enum is left to the ZONE rule; a missing zone is a SCHEMA error. */
function isInvalidZoneValue(issue: { path: PropertyKey[]; code: string }): boolean {
  return issue.path[issue.path.length - 1] === 'zone' && issue.code === 'invalid_value';
}

/**
 * SCHEMA: structural validation. Invalid zone values are reported by the ZONE rule instead,
 * so they are skipped here.
 */
export function checkSchema(input: unknown): Diagnostic[] {
  const result = showSchema.safeParse(input);
  if (result.success) return [];
  const cues = (input as { cues?: unknown })?.cues;
  const out: Diagnostic[] = [];
  for (const issue of result.error.issues) {
    if (isInvalidZoneValue(issue)) continue;
    const path = issue.path.map(String).join('.');
    const d: Diagnostic = {
      rule: 'SCHEMA',
      severity: 'error',
      message: path ? `${path}: ${issue.message}` : issue.message,
    };
    if (issue.path[0] === 'cues' && typeof issue.path[1] === 'number' && Array.isArray(cues)) {
      const id = (cues[issue.path[1]] as { id?: unknown } | undefined)?.id;
      if (typeof id === 'string') d.cueId = id;
    }
    out.push(d);
  }
  return out;
}

export const schemaRule: Rule = (show) => checkSchema(show);
