import { describe, expect, it } from 'vitest';
import { countGraphemes } from '../src/text/graphemes.js';

describe('countGraphemes', () => {
  it('counts Bangla conjuncts as one grapheme', () => {
    expect(countGraphemes('ক্ষ্ম', 'bn-IN')).toBe(1);
    expect(countGraphemes('স্ত্রী', 'bn-IN')).toBe(1);
  });

  it('counts Devanagari conjuncts correctly', () => {
    expect(countGraphemes('स्त्री', 'hi-IN')).toBe(1);
    expect(countGraphemes('क्षत्रिय', 'hi-IN')).toBe(3);
  });

  it('counts whole sentences', () => {
    expect(countGraphemes('তুমি কি কেবলই আলো নিয়ে', 'bn-IN')).toBe(15);
    expect(countGraphemes('Have you come only to play', 'en-IN')).toBe(26);
  });

  it('returns 0 for empty text', () => {
    expect(countGraphemes('', 'en')).toBe(0);
  });
});
