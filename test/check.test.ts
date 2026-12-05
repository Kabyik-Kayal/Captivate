import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { checkShow } from '../src/check/index.js';
import { parseCue } from '../src/format/parse-cue.js';
import { contrastOnBlack, deltaE76 } from '../src/check/color.js';
import { limitsFor } from '../src/check/limits.js';
import type { Diagnostic } from '../src/diagnostics.js';

const HEAD = 'title: T\nlocales: bn-IN, en-IN\ncast:\n  A  #FFFFFF\n  B  #FFD166\n';

/** Parse a cue script (with the standard header unless given) and run the checker. */
function run(body: string, head = HEAD): Diagnostic[] {
  const parsed = parseCue(head + '\n' + body);
  expect(parsed.diagnostics).toEqual([]);
  return checkShow(parsed.show, parsed.sourceMap);
}

const only = (ds: Diagnostic[], rule: string, severity?: 'error' | 'warn') =>
  ds.filter((d) => d.rule === rule && (severity === undefined || d.severity === severity));

// Valid dialogue used as a baseline; both speakers used so CAST stays quiet.
const OK = '@A\nbn: আমি যাব\nen: I will go\n@B\nbn: তুমি এসো\nen: You come\n';

describe('checker', () => {
  it('passes the sample show with zero errors', () => {
    const parsed = parseCue(readFileSync('shows/sample.cue.txt', 'utf8'));
    expect(parsed.diagnostics).toEqual([]);
    const ds = checkShow(parsed.show, parsed.sourceMap);
    expect(ds.filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('baseline fixture is clean', () => {
    expect(run(OK)).toEqual([]);
  });

  describe('error rules', () => {
    it('SCHEMA: rejects structurally invalid JSON', () => {
      const ds = checkShow({ schemaVersion: '0.1.0', production: { title: 1 }, cues: [] });
      expect(only(ds, 'SCHEMA', 'error').length).toBeGreaterThan(0);
    });

    it('SCHEMA: reports the cue id for a bad cue', () => {
      const parsed = parseCue(HEAD + '\n' + OK);
      const show = structuredClone(parsed.show) as unknown as { cues: Record<string, unknown>[] };
      show.cues[0]!.durationSec = -1;
      const ds = checkShow(show, parsed.sourceMap);
      expect(only(ds, 'SCHEMA')[0]).toMatchObject({ cueId: 'C0001' });
    });

    it('CAST: speaker not in cast', () => {
      const ds = run(OK + '@Z\nbn: ক\nen: z\n');
      expect(only(ds, 'CAST', 'error')).toHaveLength(1);
      expect(only(ds, 'CAST', 'error')[0]).toMatchObject({ cueId: 'C0003', line: 13 });
    });

    it('ZONE: dialogue cue with no zone is an error', () => {
      const show = {
        schemaVersion: '0.1.0',
        production: { title: 'T', locales: ['en-IN'], cast: { A: { color: '#FFFFFF' } } },
        cues: [
          {
            id: 'C0001',
            type: 'dialogue',
            speaker: 'A',
            delivery: 'normal',
            durationSec: 3,
            durationSource: 'estimate',
            tracks: { 'en-IN': { lines: ['hi'] } },
          },
        ],
      };
      const ds = checkShow(show);
      expect(ds.filter((d) => d.severity === 'error').length).toBeGreaterThan(0);
    });

    it('CAST: prototype-chain names are not cast members', () => {
      const ds = run(OK + '@toString\nbn: ক\nen: z\n');
      const c = only(ds, 'CAST', 'error');
      expect(c).toHaveLength(1);
      expect(c[0]).toMatchObject({ cueId: 'C0003' });
    });

    it('IDS: duplicate cue id', () => {
      const cue = (id: string) => ({
        id,
        type: 'event',
        text: 'Lights down',
        durationSec: 3,
        durationSource: 'estimate',
      });
      const show = {
        schemaVersion: '0.1.0',
        production: { title: 'T', locales: ['en-IN'], cast: {} },
        cues: [cue('C0042'), cue('C0043'), cue('C0042')],
      };
      const ids = only(checkShow(show), 'IDS', 'error');
      expect(ids).toHaveLength(1);
      expect(ids[0]).toMatchObject({ cueId: 'C0042', message: 'duplicate cue id C0042' });
    });

    it('SCHEMA: rejects blank track lines', () => {
      const parsed = parseCue(HEAD + '\n' + OK);
      const show = structuredClone(parsed.show);
      show.cues.forEach((c) => {
        if (c.type === 'dialogue') c.tracks['en-IN']!.lines = [''];
      });
      const ds = checkShow(show, parsed.sourceMap);
      expect(only(ds, 'SCHEMA', 'error').length).toBeGreaterThan(0);
      const empty = structuredClone(parsed.show);
      empty.cues.forEach((c) => {
        if (c.type === 'dialogue') c.tracks['en-IN']!.lines = [];
      });
      expect(only(checkShow(empty, parsed.sourceMap), 'SCHEMA', 'error').length).toBeGreaterThan(0);
    });

    it('LINE_LEN: sound text over two lines of the first locale limit', () => {
      // First locale is bn-IN (28), so max is 56 graphemes.
      const ds = run(OK + '~ ' + 'a '.repeat(30).trim() + '\n');
      const l = only(ds, 'LINE_LEN', 'error');
      expect(l).toHaveLength(1);
      expect(l[0]!.message).toBe('sound text has 59 graphemes (max 56)');
      expect(only(run(OK + '~ ' + 'a '.repeat(28).trim() + '\n'), 'LINE_LEN', 'error')).toHaveLength(0);
    });

    it('TRACKS: missing locale', () => {
      const ds = run('@A\nen: hello\n@B\nbn: ক\nen: b\n');
      const t = only(ds, 'TRACKS', 'error');
      expect(t).toHaveLength(1);
      expect(t[0]).toMatchObject({ cueId: 'C0001' });
      expect(t[0]!.message).toContain('bn-IN');
    });

    it('LINES: more than two lines', () => {
      const ds = run(OK + '@A\nbn: ক / খ / গ\nen: a / b / c\n');
      expect(only(ds, 'LINES', 'error')).toHaveLength(2);
    });

    it('LINE_LEN: line over the per-locale limit', () => {
      const long = 'a '.repeat(22).trim(); // 43 graphemes
      const ds = run(`@A\nbn: ক\nen: ${long}\n`);
      const l = only(ds, 'LINE_LEN', 'error');
      expect(l).toHaveLength(1);
      expect(l[0]!.message).toContain('en-IN');
    });

    it('LINE_LEN: uses the tighter Bangla limit', () => {
      const bn = 'আমি যাব '.repeat(6).trim(); // 35 graphemes > 28
      const ds = run(`@A\nbn: ${bn}\nen: go\n`);
      expect(only(ds, 'LINE_LEN', 'error')[0]!.message).toContain('bn-IN');
    });

    it('CPS: too many graphemes for a rehearsal duration is an error', () => {
      // 1 word of 40 chars in 1.2 s => 33 cps
      const word = 'x'.repeat(40);
      const parsed = parseCue(`${HEAD}\n@A\nbn: ক\nen: ${word}\n`);
      expect(parsed.diagnostics).toEqual([]);
      for (const cue of parsed.show.cues) cue.durationSource = 'rehearsal';
      const ds = checkShow(parsed.show, parsed.sourceMap);
      const c = only(ds, 'CPS', 'error');
      expect(c).toHaveLength(1);
      expect(c[0]!.message).toContain('en-IN');
      expect(c[0]!.message).not.toContain('estimated duration');
    });

    it('CPS: an estimated duration only warns', () => {
      const word = 'x'.repeat(40);
      const ds = run(`@A\nbn: ক\nen: ${word}\n`);
      expect(only(ds, 'CPS', 'error')).toHaveLength(0);
      const w = only(ds, 'CPS', 'warn');
      expect(w).toHaveLength(1);
      expect(w[0]!.message).toContain('en-IN');
      expect(w[0]!.message.endsWith(' (estimated duration; confirm with rehearsal timings)')).toBe(true);
    });

    it('CONTRAST: colour too dark against black', () => {
      const ds = run(OK, 'title: T\nlocales: bn-IN, en-IN\ncast:\n  A  #FFFFFF\n  B  #333333\n');
      const c = only(ds, 'CONTRAST', 'error');
      expect(c).toHaveLength(1);
      expect(c[0]).toMatchObject({ line: 5 });
    });

    it('ZONE: unknown zone on dialogue and on sound cues', () => {
      const ds = run('@A [UPSTAGE]\nbn: ক\nen: a\n~ [NOWHERE] hum\n@B\nbn: ক\nen: b\n');
      const z = only(ds, 'ZONE', 'error');
      expect(z.map((d) => d.cueId)).toEqual(['C0001', 'C0002']);
      expect(only(ds, 'SCHEMA')).toEqual([]);
    });
  });

  describe('warn rules', () => {
    it('CAST: unused cast member', () => {
      const ds = run('@A\nbn: ক\nen: a\n');
      const c = only(ds, 'CAST', 'warn');
      expect(c).toHaveLength(1);
      expect(c[0]).toMatchObject({ line: 5 });
      expect(c[0]!.message).toContain('B');
    });

    it('ORPHAN: single-word second line after a long first line', () => {
      const ds = run(OK + '@A\nbn: ক\nen: this first line is rather long / indeed\n');
      expect(only(ds, 'ORPHAN', 'warn')).toHaveLength(1);
      expect(only(ds, 'ORPHAN', 'error')).toHaveLength(0);
    });

    it('PYRAMID: top-heavy two-line split', () => {
      const ds = run(OK + '@A\nbn: ক\nen: a fairly long first line here / and then short\n');
      expect(only(ds, 'PYRAMID', 'warn')).toHaveLength(1);
    });

    it('PYRAMID: bottom-heavy split is fine', () => {
      const ds = run(OK + '@A\nbn: ক\nen: short first / and a much longer second line\n');
      expect(only(ds, 'PYRAMID')).toHaveLength(0);
    });

    it('DISTINCT: near-identical cast colours', () => {
      const ds = run(OK, 'title: T\nlocales: bn-IN, en-IN\ncast:\n  A  #FFFFFF\n  B  #FAFAFA\n');
      expect(only(ds, 'DISTINCT', 'warn')).toHaveLength(1);
    });

    it('DRAFT: draft track', () => {
      const ds = run('@A\nbn~: ক\nen: a\n@B\nbn: খ\nen: b\n');
      const d = only(ds, 'DRAFT', 'warn');
      expect(d).toHaveLength(1);
      expect(d[0]).toMatchObject({ cueId: 'C0001', line: 7 });
    });

    it('unknown language falls back to English limits with a warning', () => {
      const ds = run('@A\nfr: bonjour\n@B\nfr: salut\n', 'title: T\nlocales: fr-FR\ncast:\n  A #FFFFFF\n  B #FFD166\n');
      expect(ds.filter((d) => d.severity === 'error')).toEqual([]);
      expect(only(ds, 'LINE_LEN', 'warn')).toHaveLength(1);
      expect(limitsFor('fr-FR')).toMatchObject({ known: false, limits: { lineLen: 42, cps: 17 } });
    });
  });

  describe('colour maths', () => {
    it('white on black is 21:1, black is 1:1', () => {
      expect(contrastOnBlack('#FFFFFF')).toBeCloseTo(21, 5);
      expect(contrastOnBlack('#000000')).toBeCloseTo(1, 5);
    });

    it('deltaE of identical colours is 0 and black/white is about 100', () => {
      expect(deltaE76('#123456', '#123456')).toBe(0);
      expect(deltaE76('#000000', '#FFFFFF')).toBeCloseTo(100, 0);
    });
  });
});
