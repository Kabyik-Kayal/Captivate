// Pure phone view logic: no DOM. Caption text rules live in ../projector/view.js (cueView).

export const FONT_MIN = 16;
export const FONT_MAX = 44;
export const FONT_DEFAULT = 24;
export const DIM_MIN = 30;
export const DIM_MAX = 100;
export const DIM_DEFAULT = 100;
export const COLORS = /** @type {const} */ ({ amber: '#FFC233', offwhite: '#F2EFE6' });
export const COLOR_DEFAULT = 'amber';

/**
 * @param {unknown} v
 * @param {number} lo
 * @param {number} hi
 * @param {number} fallback
 */
function clampNum(v, lo, hi, fallback) {
  if (v === null || v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : fallback;
}

/** @param {unknown} v */
export const clampFont = (v) => clampNum(v, FONT_MIN, FONT_MAX, FONT_DEFAULT);
/** @param {unknown} v */
export const clampDim = (v) => clampNum(v, DIM_MIN, DIM_MAX, DIM_DEFAULT);
/** @param {unknown} v @returns {'amber' | 'offwhite'} */
export const parseColor = (v) => (v === 'offwhite' ? 'offwhite' : 'amber');

/**
 * Direction bar segment for a zone. Audience left/right, same convention as the projector.
 * @param {string | undefined} zone
 * @returns {{ segment: 'left' | 'center' | 'right', hint?: string } | null}
 */
export function zoneSegment(zone) {
  switch (zone) {
    case 'LEFT':
      return { segment: 'left' };
    case 'CENTER':
      return { segment: 'center' };
    case 'RIGHT':
      return { segment: 'right' };
    case 'OFFSTAGE_LEFT':
      return { segment: 'left', hint: 'offstage' };
    case 'OFFSTAGE_RIGHT':
      return { segment: 'right', hint: 'offstage' };
    case 'OFFSTAGE':
      return { segment: 'center', hint: 'offstage' };
    case 'OVERHEAD':
      return { segment: 'center', hint: 'overhead' };
    default:
      return null;
  }
}

/**
 * What the direction bar shows for the current state. Nothing for blackout, notes and events.
 * @param {any} show
 * @param {any} state
 */
export function directionOf(show, state) {
  if (!show || !state || state.blackout) return null;
  if (state.note !== null && state.note !== undefined) return null;
  const cue = show.cues?.[state.cue];
  if (!cue || (cue.type !== 'dialogue' && cue.type !== 'sound')) return null;
  return zoneSegment(cue.zone);
}

/** Button label from a locale tag: `bn-IN` -> `BN`. @param {string} locale */
export const langLabel = (locale) => (locale.split(/[-_]/)[0] ?? locale).toUpperCase();

/**
 * Pick the language: `?lang=` wins, then the stored choice, then the LAST locale (like the projector).
 * @param {string[]} locales
 * @param {string | null | undefined} fromUrl
 * @param {string | null | undefined} stored
 * @returns {string | undefined}
 */
export function chooseLang(locales, fromUrl, stored) {
  /** @param {string | null | undefined} want */
  const match = (want) => {
    const w = (want ?? '').trim().toLowerCase();
    if (!w) return undefined;
    return (
      locales.find((l) => l.toLowerCase() === w) ??
      locales.find((l) => l.toLowerCase().split(/[-_]/)[0] === w.split(/[-_]/)[0])
    );
  };
  return match(fromUrl) ?? match(stored) ?? locales[locales.length - 1];
}
