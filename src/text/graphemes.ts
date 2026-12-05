const segmenters = new Map<string, Intl.Segmenter>();

function segmenterFor(locale: string): Intl.Segmenter {
  let seg = segmenters.get(locale);
  if (!seg) {
    seg = new Intl.Segmenter(locale, { granularity: 'grapheme' });
    segmenters.set(locale, seg);
  }
  return seg;
}

/** Count user-perceived characters. Needs Node >= 22 (Unicode 15.1+ conjunct rules). */
export function countGraphemes(text: string, locale: string): number {
  let n = 0;
  for (const _ of segmenterFor(locale).segment(text)) n++;
  return n;
}
