// Pure projector view model: no DOM. Decides WHAT the audience sees for a cue.
// Draft (unapproved) translations are never shown unless explicitly enabled.

/**
 * @typedef {{ locale: string, lines: string[], draft: boolean }} Block
 * @typedef {{
 *   kind: 'blank' | 'dialogue' | 'sound' | 'event' | 'note',
 *   align: 'left' | 'center' | 'right',
 *   speaker?: { text: string, color: string },
 *   marker?: string,
 *   deliveryClass?: string,
 *   blocks: Block[],
 *   text?: string,
 * }} View
 * @typedef {{ langs: string[], drafts: boolean, scale: number, pos: 'bottom' | 'top' }} Options
 */

export const SCALE_MIN = 0.5;
export const SCALE_MAX = 2;

/** @param {number} n */
export const clampScale = (n) => Math.min(SCALE_MAX, Math.max(SCALE_MIN, n));

/**
 * @param {string} want
 * @param {string[]} locales
 * @returns {string | undefined}
 */
function matchLocale(want, locales) {
  const w = want.trim().toLowerCase();
  if (!w) return undefined;
  const exact = locales.find((l) => l.toLowerCase() === w);
  if (exact) return exact;
  const prefix = w.split(/[-_]/)[0];
  return locales.find((l) => l.toLowerCase().split(/[-_]/)[0] === prefix);
}

/**
 * @param {string} search
 * @param {string[]} locales
 * @returns {Options}
 */
export function parseOptions(search, locales) {
  const q = new URLSearchParams(search);
  /** @type {string[]} */
  const langs = [];
  const raw = q.get('lang');
  if (raw) {
    for (const part of raw.split(',')) {
      const m = matchLocale(part, locales);
      if (m && !langs.includes(m)) langs.push(m);
      if (langs.length === 2) break;
    }
  }
  if (langs.length === 0 && locales.length > 0) langs.push(/** @type {string} */ (locales[locales.length - 1]));
  const drafts = q.get('drafts') === '1';
  const s = Number(q.get('scale'));
  const scale = q.get('scale') !== null && q.get('scale') !== '' && Number.isFinite(s) ? clampScale(s) : 1;
  const pos = q.get('pos') === 'top' ? 'top' : 'bottom';
  return { langs, drafts, scale, pos };
}

/** @param {string | undefined} zone @returns {'left'|'center'|'right'} */
export function alignOf(zone) {
  if (zone === 'LEFT' || zone === 'OFFSTAGE_LEFT') return 'left';
  if (zone === 'RIGHT' || zone === 'OFFSTAGE_RIGHT') return 'right';
  return 'center';
}

/** @param {string | undefined} zone */
export function markerOf(zone) {
  switch (zone) {
    case 'OFFSTAGE_LEFT':
      return '◀ offstage';
    case 'OFFSTAGE_RIGHT':
      return 'offstage ▶';
    case 'OFFSTAGE':
      return '(offstage)';
    case 'OVERHEAD':
      return '▲ overhead';
    default:
      return undefined;
  }
}

/**
 * @param {any} show
 * @param {any} cue
 * @param {Options} opts
 * @returns {Block[]}
 */
function pickBlocks(show, cue, opts) {
  const tracks = cue.tracks ?? {};
  /** @param {string} loc */
  const eligible = (loc) => {
    const t = tracks[loc];
    return t && Array.isArray(t.lines) && t.lines.length > 0 && (!t.draft || opts.drafts) ? t : undefined;
  };
  /** @type {Block[]} */
  const blocks = [];
  /** @param {string} loc */
  const add = (loc) => {
    const t = eligible(loc);
    if (!t || blocks.some((b) => b.locale === loc)) return false;
    blocks.push({ locale: loc, lines: [...t.lines], draft: !!t.draft });
    return true;
  };
  const locales = show?.production?.locales ?? [];
  for (const loc of opts.langs) {
    if (add(loc)) continue;
    const fallback = locales.find((/** @type {string} */ l) => eligible(l) && !blocks.some((b) => b.locale === l));
    if (fallback) add(fallback);
  }
  return blocks;
}

/**
 * @param {string} delivery
 * @param {Block[]} blocks
 */
function applyDelivery(delivery, blocks) {
  /** @type {{ deliveryClass?: string, tag?: string }} */
  const out = {};
  if (delivery === 'whisper') Object.assign(out, { deliveryClass: 'whisper', tag: '(whispering)' });
  else if (delivery === 'shout') Object.assign(out, { deliveryClass: 'shout', tag: '(shouting)' });
  else if (delivery === 'low') out.tag = '(quietly)';
  else if (delivery === 'sung') {
    out.deliveryClass = 'sung';
    for (const b of blocks) b.lines = b.lines.map((l) => `♪ ${l} ♪`);
  }
  return out;
}

/**
 * @param {any} show
 * @param {any} state
 * @param {Options} opts
 * @returns {View}
 */
export function cueView(show, state, opts) {
  /** @type {View} */
  const blank = { kind: 'blank', align: 'center', blocks: [] };
  if (!show || !state || state.blackout) return blank;
  if (state.note !== null && state.note !== undefined) {
    const t = String(state.note);
    return { kind: 'note', align: 'center', blocks: [], text: `[${t.replace(/^\[(.*)\]$/s, '$1')}]` };
  }
  const cue = show.cues?.[state.cue];
  if (!cue) return blank;

  if (cue.type === 'sound') {
    const marker = markerOf(cue.zone);
    return { kind: 'sound', align: alignOf(cue.zone), blocks: [], text: `[${cue.text}]`, ...(marker ? { marker } : {}) };
  }
  if (cue.type === 'event') {
    return { kind: 'event', align: 'center', blocks: [], text: `[${cue.text}]`, deliveryClass: 'event' };
  }
  if (cue.type !== 'dialogue') return blank;

  const castEntry = show.production?.cast?.[cue.speaker];
  const blocks = pickBlocks(show, cue, opts);
  const d = applyDelivery(cue.delivery ?? 'normal', blocks);
  const marker = [markerOf(cue.zone), d.tag].filter(Boolean).join(' ');
  /** @type {View} */
  const view = {
    kind: 'dialogue',
    align: alignOf(cue.zone),
    speaker: { text: castEntry?.label || cue.speaker, color: castEntry?.color || '#FFFFFF' },
    blocks,
  };
  if (marker) view.marker = marker;
  if (d.deliveryClass) view.deliveryClass = d.deliveryClass;
  return view;
}
