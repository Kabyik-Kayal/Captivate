import { describe, expect, it } from 'vitest';
import { matchRank, searchCues } from '../web/operator/search.js';

const cast = { RAJA: { label: 'RAJA (behind screen)' } };
const cues = [
  { id: 'C0001', type: 'dialogue', speaker: 'RAJA', tracks: { 'en-IN': { lines: ['Have you come', 'to play?'] }, 'bn-IN': { lines: ['খেলা করতে'] } } },
  { id: 'C0002', type: 'sound', text: 'iron gate slams' },
  { id: 'C0003', type: 'event', text: 'sudden silence' },
];

describe('operator search', () => {
  it('matches substrings case-insensitively across id, speaker, labels, both languages', () => {
    expect(searchCues(cues, cast, 'c0002')).toEqual([1]);
    expect(searchCues(cues, cast, 'raja')).toEqual([0]);
    expect(searchCues(cues, cast, 'behind')).toEqual([0]);
    expect(searchCues(cues, cast, 'খেলা')).toEqual([0]);
    expect(searchCues(cues, cast, 'COME to')).toEqual([0]);
  });
  it('falls back to in-order fuzzy matching', () => {
    expect(searchCues(cues, cast, 'irngt')).toEqual([1]);
    expect(matchRank('abc', 'cba')).toBe(-1);
  });
  it('empty query lists all cues in order', () => {
    expect(searchCues(cues, cast, '')).toEqual([0, 1, 2]);
  });
});
