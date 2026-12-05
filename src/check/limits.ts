export interface Limits {
  /** Max graphemes per caption line. */
  lineLen: number;
  /** Max graphemes per second. */
  cps: number;
}

/** Keyed by language prefix. bn/hi values are provisional until calibrated (spec section 7). */
export const LIMITS: Record<string, Limits> = {
  en: { lineLen: 42, cps: 17 },
  bn: { lineLen: 28, cps: 12 },
  hi: { lineLen: 28, cps: 12 },
};

export const MAX_LINES = 2;

export function languageOf(locale: string): string {
  return locale.split('-')[0]!.toLowerCase();
}

export function limitsFor(locale: string): { limits: Limits; known: boolean } {
  const limits = LIMITS[languageOf(locale)];
  return limits ? { limits, known: true } : { limits: LIMITS['en']!, known: false };
}
