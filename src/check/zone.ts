import { ZONES } from '../schema.js';
import type { Rule } from './types.js';

/** ZONE: zone value must be in the allowed list. */
export const checkZone: Rule = (show) =>
  show.cues.flatMap((cue) => {
    if (cue.type === 'event') return [];
    const zone = cue.zone as string | undefined;
    if (zone === undefined) {
      if (cue.type !== 'dialogue') return [];
      return [{ rule: 'ZONE', severity: 'error' as const, cueId: cue.id, message: 'missing zone' }];
    }
    if ((ZONES as readonly string[]).includes(zone)) return [];
    return [
      {
        rule: 'ZONE',
        severity: 'error' as const,
        cueId: cue.id,
        message: `unknown zone "${zone}"; allowed: ${ZONES.join(', ')}`,
      },
    ];
  });
