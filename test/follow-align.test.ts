import { describe, expect, it } from 'vitest';
import {
  Follower,
  cleanTranscript,
  coverage,
  gramSet,
  normalize,
  tailCoverage,
  tailText,
} from '../src/follow/align.js';
import type { Cue, Show } from '../src/schema.js';

function dlg(n: number, speaker: string, bn: string, en: string, durationSec = 3): Cue {
  return {
    id: `C${String(n).padStart(4, '0')}`,
    type: 'dialogue',
    speaker,
    zone: 'CENTER',
    delivery: 'normal',
    durationSec,
    durationSource: 'estimate',
    tracks: { 'bn-IN': { lines: bn.split(' / ') }, 'en-IN': { lines: en.split(' / '), draft: true } },
  };
}

function other(n: number, type: 'sound' | 'event', text: string, durationSec = 3): Cue {
  return { id: `C${String(n).padStart(4, '0')}`, type, text, durationSec, durationSource: 'estimate' } as Cue;
}

export function makeShow(): Show {
  return {
    schemaVersion: '0.1.0',
    production: { title: 'T', locales: ['bn-IN', 'en-IN'], cast: {} },
    cues: [
      dlg(1, 'BISHU', 'প্রদীপটা কোথায় রেখেছ, রাজা?', 'Where did you leave the lamp, Raja?'),
      dlg(
        2,
        'RAJA',
        'তুমি কি কেবলই আলো নিয়ে / খেলা করতে এসেছ, নন্দিনী?',
        'Have you come only to play / with light, Nandini?',
      ),
      other(3, 'sound', 'low brass hum beneath the voice'),
      dlg(4, 'NANDINI', 'আমি তো খেলতে আসিনি।', 'I did not come to play.'),
      dlg(5, 'BISHU', 'ও কথা বোলো না।', 'Do not say that.'),
      other(6, 'event', 'sudden 3-second silence'),
      dlg(7, 'NANDINI', 'না।', 'No.'),
      dlg(
        8,
        'RAJA',
        'নদী প্রতিটি নাম মনে রাখে, যা কখনো / তার ওপর উচ্চারিত হয়েছে।',
        'The river remembers every name / that was ever spoken over it.',
      ),
      dlg(
        9,
        'RAJA',
        'নদী প্রতিটি নাম মনে রাখে, যা কখনো / তার ওপর উচ্চারিত হয়েছে, আজও।',
        'The river remembers every name / that was ever spoken over her.',
      ),
      dlg(
        10,
        'BISHU',
        'বৃষ্টি আসার আগে ফটক বন্ধ করো, / আলোগুলো নিভে যাবে।',
        'Close the gate before the rain comes / and the lamps go out.',
      ),
    ],
  };
}

const en = (opts: object = {}) => new Follower(makeShow(), { track: 'en-IN', ...opts });
const bn = (opts: object = {}) => new Follower(makeShow(), { track: 'bn-IN', ...opts });

describe('normalize and grams', () => {
  it('keeps Bangla combining marks and strips danda and punctuation', () => {
    const n = normalize('আমি তো খেলতে আসিনি।');
    expect(n).toBe('আমি তো খেলতে আসিনি');
    expect(n).toContain('\u09BF');
    expect(normalize('  Hello,   WORLD!! (x) ')).toBe('hello world x');
    expect(normalize('a—b ♪ c')).toBe('a b c');
  });

  it('builds trigram sets by code point and computes coverage', () => {
    expect([...gramSet('ab')].sort()).toEqual([' ab', 'ab ']);
    expect(gramSet('')).toEqual(new Set());
    const c = coverage('ab', 'xab');
    expect(c.matched).toBe(1);
    expect(c.coverage).toBe(0.5);
    expect(coverage('hello there', 'Hello, there!').coverage).toBe(1);
    expect(gramSet('𐐨𐐨𐐨').size).toBeGreaterThan(0);
  });

  it('computes tail coverage over the last 40% of the cue', () => {
    expect(tailText('ab')).toBe('ab');
    const cue = 'have you come only to play with light nandini';
    expect(tailCoverage(cue, 'with light nandini')).toBe(1);
    expect(tailCoverage(cue, 'have you come only to play')).toBeLessThan(0.5);
  });
});

describe('cleanTranscript', () => {
  it('removes noise tags', () => {
    expect(cleanTranscript('[MUSIC] hello (laughs) there ♪ *clap*')).toBe('hello there');
  });
  it('drops silence hallucinations', () => {
    for (const s of ['Thank you.', 'Thanks for watching!', 'thank you for watching', 'You', 'Bye.', 'Subtitles by the Amara.org community', '[Music]', ' ', '(silence)', '♪']) {
      expect(cleanTranscript(s)).toBe('');
    }
    expect(cleanTranscript('thank you Nandini')).toBe('thank you Nandini');
  });
});

describe('Follower rules', () => {
  const full1 = 'have you come only to play with light, Nandini?';

  it('is idle until a non-empty transcript', () => {
    const f = en();
    expect(f.status().status).toBe('idle');
    expect(f.update('[BLANK_AUDIO]', 1, 0)).toEqual({ action: 'none' });
    expect(f.status().status).toBe('idle');
  });

  it('anticipates on hearing the end of the current line, not only its start', () => {
    const f = en();
    expect(f.update('have you come only to play', 1, 0).action).toBe('none');
    expect(f.status().status).toBe('following');
    const d = f.update(full1, 1, 1000);
    expect(d).toMatchObject({ action: 'goto', cue: 2, reason: 'anticipate' });
    expect(f.status()).toMatchObject({ status: 'following', lastReason: 'anticipate' });
  });

  it('anticipates only once per cue', () => {
    const f = en();
    expect(f.update(full1, 1, 0).action).toBe('goto');
    // operator rewinds without telling the follower via manual(): same cue is not re-anticipated
    expect(f.update(full1, 1, 5000).action).toBe('none');
  });

  it('catches up with ASR misspellings', () => {
    const f = en();
    const d = f.update('have you come only to play with lite nandini', 0, 0);
    expect(d).toMatchObject({ action: 'goto', reason: 'catchup' });
    expect([1, 2]).toContain((d as { cue: number }).cue);
    const g = en();
    expect(g.update('have you come only to play with', 0, 0)).toMatchObject({ action: 'goto', cue: 1, reason: 'catchup' });
  });

  it('skips past a candidate that is already finished', () => {
    const d = en().update('have you come only to play with light nandini', 0, 0);
    expect(d).toMatchObject({ action: 'goto', cue: 2, reason: 'catchup' });
  });

  it('catches up in Bangla with a misspelled transcript', () => {
    const d = bn().update('তুমি কি কেবল আলো নিয়ে খেলা করতে এসেছ নন্দীনি', 0, 0);
    expect(d.action).toBe('goto');
    expect((d as { reason: string }).reason).toBe('catchup');
    expect([1, 2]).toContain((d as { cue: number }).cue);
  });

  it('does not match unrelated speech', () => {
    expect(bn().update('এটা সম্পূর্ণ অন্য একটা কথা যা পালার অংশ নয়', 0, 0).action).toBe('none');
    expect(en().update('completely unrelated chatter about the weather', 0, 0).action).toBe('none');
  });

  it('never moves backwards', () => {
    const f = en();
    expect(f.update(full1, 7, 0).action).toBe('none');
    expect(f.update('where did you leave the lamp raja', 7, 5000).action).toBe('none');
  });

  it('honours cooldown after an automatic move', () => {
    const f = en();
    expect(f.update('i did not come to play', 3, 10000).action).toBe('goto');
    expect(f.update('do not say that', 4, 10500).action).toBe('none');
    expect(f.update('do not say that', 4, 11300).action).toBe('goto');
  });

  it('suppresses automatic moves after a manual move', () => {
    const f = en();
    f.manual(3, 1000);
    expect(f.update('i did not come to play', 3, 1500).action).toBe('none');
    expect(f.tick(5, 2500).action).toBe('none');
    expect(f.update('i did not come to play', 3, 3100).action).toBe('goto');
    const g = en();
    g.manual(3, 0, 500);
    expect(g.update('i did not come to play', 3, 1300).action).toBe('goto');
  });

  it('manual re-anchor clears anticipation memory', () => {
    const f = en();
    expect(f.update('i did not come to play', 3, 0).action).toBe('goto');
    f.manual(3, 5000);
    expect(f.update('i did not come to play', 3, 8000).action).toBe('goto');
  });

  it('dwells on a sound cue, using its duration', () => {
    const f = en();
    expect(f.tick(2, 0).action).toBe('none');
    expect(f.tick(2, 2999).action).toBe('none');
    expect(f.tick(2, 3000)).toMatchObject({ action: 'goto', cue: 3, reason: 'dwell' });
    // dialogue never dwells
    expect(f.tick(3, 100000).action).toBe('none');
    // not past the end
    const show = makeShow();
    show.cues.push(other(11, 'event', 'lights fade'));
    const g = new Follower(show, { track: 'en-IN' });
    g.tick(10, 0);
    expect(g.tick(10, 60000).action).toBe('none');
  });

  it('uses minDwellMs when the cue is short', () => {
    const show = makeShow();
    show.cues[2] = other(3, 'sound', 'tap', 0.5);
    const f = new Follower(show, { track: 'en-IN' });
    f.tick(2, 0);
    expect(f.tick(2, 1999).action).toBe('none');
    expect(f.tick(2, 2000).action).toBe('goto');
  });

  it('treats a cue without the track as non-dialogue', () => {
    const show = makeShow();
    delete (show.cues[3] as { tracks: Record<string, unknown> }).tracks['en-IN'];
    const f = new Follower(show, { track: 'en-IN' });
    f.tick(3, 0);
    expect(f.tick(3, 3000)).toMatchObject({ action: 'goto', cue: 4, reason: 'dwell' });
    // and it is not a catchup candidate
    expect(new Follower(show, { track: 'en-IN' }).update('i did not come to play', 2, 0).action).toBe('none');
  });

  describe('lost and recover', () => {
    const noise = 'zzz qqq xxx wwv kjk';
    const far = 'close the gate before the rain comes and the lamps go out';

    it('goes lost after lostAfterMs and recovers on a strong unique far match', () => {
      const f = en();
      expect(f.update(far, 0, 1000).action).toBe('none'); // not lost yet: no recover
      f.update(noise, 0, 2000);
      f.update(noise, 0, 8000);
      f.update(noise, 0, 15000);
      expect(f.status().status).toBe('lost');
      const d = f.update(far, 0, 16000);
      expect(d).toMatchObject({ action: 'goto', cue: 9, reason: 'recover' });
      expect(f.status().status).toBe('following');
    });

    it('does not recover on ambiguous matches', () => {
      const f = en();
      f.update(noise, 0, 0);
      f.update(noise, 0, 13000);
      expect(f.status().status).toBe('lost');
      expect(f.update('the river remembers every name that was ever spoken over', 0, 14000).action).toBe('none');
    });

    it('does not recover when not lost', () => {
      const f = en();
      f.update(noise, 0, 0);
      expect(f.update(far, 0, 5000).action).toBe('none');
    });
  });

  describe('short lines', () => {
    it('anticipates after a short line is heard', () => {
      expect(en().update('no', 6, 0)).toMatchObject({ action: 'goto', cue: 7, reason: 'anticipate' });
      expect(en().update('No!', 6, 0)).toMatchObject({ action: 'goto', cue: 7 });
    });
    it('does not fire on a near word', () => {
      expect(en().update('now then', 6, 0).action).toBe('none');
    });
    it('is never a catchup target', () => {
      expect(en().update('no', 5, 0).action).toBe('none');
    });
  });

  it('tells apart cues with similar wording', () => {
    const f = en();
    // hearing cue 8 in full while on it: move to cue 9, via anticipate-or-catchup, never beyond
    const d = f.update('the river remembers every name that was ever spoken over it', 7, 0);
    expect(d.action).toBe('goto');
  });
});

describe('prompt', () => {
  it('holds only already-spoken lines (the two before current), never upcoming ones', () => {
    const f = en();
    expect(f.prompt(0)).toBe('');
    const p = f.prompt(5);
    expect(p).toContain('I did not come to play.');
    expect(p).toContain('Do not say that.');
    expect(p).not.toContain('Have you come');
    expect(p).not.toContain('No.');
    expect(bn().prompt(1)).toContain('প্রদীপটা');
  });
  it('keeps the most recent ~220 chars', () => {
    const show = makeShow();
    const long = 'word '.repeat(60).trim();
    show.cues[0] = dlg(1, 'BISHU', long, long);
    const f = new Follower(show, { track: 'bn-IN' });
    const p = f.prompt(2);
    expect(Array.from(p).length).toBeLessThanOrEqual(220);
    expect(p.endsWith('নন্দিনী?')).toBe(true);
  });
});
