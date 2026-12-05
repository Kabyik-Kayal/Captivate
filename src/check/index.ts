import type { Diagnostic, SourceMap } from '../diagnostics.js';
import type { Show } from '../schema.js';
import { checkCast } from './cast.js';
import { checkContrast } from './contrast.js';
import { checkCps } from './cps.js';
import { checkDistinct } from './distinct.js';
import { checkDraft } from './draft.js';
import { checkIds } from './ids.js';
import { checkLineLen } from './line-len.js';
import { checkLines } from './lines.js';
import { checkOrphan } from './orphan.js';
import { checkPyramid } from './pyramid.js';
import { checkSchema } from './schema.js';
import { checkTracks } from './tracks.js';
import type { Rule } from './types.js';
import { checkZone } from './zone.js';

const RULES: Rule[] = [
  checkIds,
  checkZone,
  checkCast,
  checkTracks,
  checkLines,
  checkLineLen,
  checkCps,
  checkOrphan,
  checkPyramid,
  checkContrast,
  checkDistinct,
  checkDraft,
];

const EMPTY_MAP: SourceMap = { cues: {}, cast: {} };

/**
 * Run all rules. If the structure is invalid (SCHEMA errors) the remaining rules are skipped,
 * since they assume a well-formed show.
 */
export function checkShow(input: unknown, sourceMap: SourceMap = EMPTY_MAP): Diagnostic[] {
  const schemaDiagnostics = checkSchema(input);
  if (schemaDiagnostics.length > 0) return schemaDiagnostics;

  const show = input as Show;
  const diagnostics = RULES.flatMap((rule) => rule(show, sourceMap));
  return diagnostics.map((d) => {
    if (d.line === undefined && d.cueId !== undefined) {
      const line = sourceMap.cues[d.cueId];
      if (line) return { ...d, line };
    }
    return d;
  });
}

export type { Diagnostic } from '../diagnostics.js';
