// Pure helpers for the operator console (no DOM), so they can be unit-tested.

/**
 * Text used to match a cue: id, speaker, label, scene and all track / sound text.
 * @param {any} cue
 * @param {Record<string, {label?: string}>} [cast]
 * @returns {string}
 */
export function cueHaystack(cue, cast = {}) {
  /** @type {string[]} */
  const parts = [cue.id];
  if (cue.speaker) {
    parts.push(cue.speaker);
    const label = cast[cue.speaker]?.label;
    if (label) parts.push(label);
  }
  if (cue.text) parts.push(cue.text);
  if (cue.tracks) {
    for (const t of Object.values(/** @type {Record<string, {lines: string[]}>} */ (cue.tracks))) {
      parts.push(t.lines.join(' '));
    }
  }
  return parts.join(' ').toLowerCase();
}

/**
 * Match a query against a haystack. Substring beats subsequence ("fuzzy").
 * Returns a rank (lower is better) or -1 for no match.
 * @param {string} haystack lower-cased
 * @param {string} query
 * @returns {number}
 */
export function matchRank(haystack, query) {
  const q = query.trim().toLowerCase();
  if (q === '') return 0;
  const at = haystack.indexOf(q);
  if (at >= 0) return at;
  // Every whitespace-separated word must appear as a substring...
  const words = q.split(/\s+/);
  if (words.length > 1 && words.every((w) => haystack.includes(w))) return 1000;
  // ...otherwise fall back to an in-order subsequence match.
  let pos = 0;
  for (const ch of q.replace(/\s+/g, '')) {
    pos = haystack.indexOf(ch, pos);
    if (pos < 0) return -1;
    pos++;
  }
  return 2000 + pos;
}

/**
 * Search cues; returns cue indices ordered best-first (document order breaks ties).
 * @param {any[]} cues
 * @param {Record<string, {label?: string}>} cast
 * @param {string} query
 * @param {number} [limit]
 * @returns {number[]}
 */
export function searchCues(cues, cast, query, limit = 50) {
  /** @type {{i: number, rank: number}[]} */
  const hits = [];
  cues.forEach((cue, i) => {
    const rank = matchRank(cueHaystack(cue, cast), query);
    if (rank >= 0) hits.push({ i, rank });
  });
  hits.sort((a, b) => a.rank - b.rank || a.i - b.i);
  return hits.slice(0, limit).map((h) => h.i);
}

/**
 * Format elapsed ms as m:ss.
 * @param {number} ms
 */
export function formatElapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
