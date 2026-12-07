import { describe, expect, it } from 'vitest';
import { checkShow } from '../src/check/index.js';
import { parseCue } from '../src/format/parse-cue.js';
import { readFileSync } from 'node:fs';
import { applyTimings, cueFingerprint, median, parseTimings, type Timings } from '../src/timings.js';

const show = parseCue(readFileSync('shows/sample.cue.txt', 'utf8')).show;

const v2 = (cues: Timings['cues']): Timings => ({ version: 2, cues });
const entry = (cue: (typeof show.cues)[number], ms: number[]) => ({ fp: cueFingerprint(cue), ms });

describe('timings', () => {
  it('median handles odd and even counts', () => {
    expect(median([3000, 1000, 2000])).toBe(2000);
    expect(median([1000, 2000, 3000, 4000])).toBe(2500);
  });

  it('applies median, rounds to 2dp, sets durationSource', () => {
    const id = show.cues[0]!.id;
    const { show: out, diagnostics } = applyTimings(show, v2({ [id]: entry(show.cues[0]!, [3333, 3000, 4001]) }));
    expect(diagnostics).toEqual([]);
    expect(out.cues[0]!.durationSec).toBe(3.33);
    expect(out.cues[0]!.durationSource).toBe('rehearsal');
    expect(out.cues[1]!.durationSource).toBe(show.cues[1]!.durationSource);
    expect(show.cues[0]!.durationSource).toBe('estimate'); // input not mutated
  });

  it('turns CPS into an error when the real timing is too short', () => {
    const dlg = show.cues.find((c) => c.type === 'dialogue')!;
    const { show: out } = applyTimings(show, v2({ [dlg.id]: entry(dlg, [300]) }));
    const diags = checkShow(out).filter((d) => d.rule === 'CPS' && d.cueId === dlg.id);
    expect(diags.length).toBeGreaterThan(0);
    expect(diags.every((d) => d.severity === 'error')).toBe(true);
  });

  it('parseTimings rejects bad shapes', () => {
    expect(() => parseTimings([])).toThrow();
    expect(() => parseTimings({ C0001: ['x'] })).toThrow();
    expect(() => parseTimings({ version: 3, cues: {} })).toThrow();
    expect(() => parseTimings({ version: 2, cues: { C0001: { fp: 'nothex', ms: [1] } } })).toThrow();
    expect(() => parseTimings({ version: 2, cues: { C0001: { fp: 'abcdef012345', ms: [0] } } })).toThrow();
    expect(parseTimings({ version: 2, cues: { C0001: { fp: 'abcdef012345', ms: [1, 2] } } })).toEqual(
      v2({ C0001: { fp: 'abcdef012345', ms: [1, 2] } }),
    );
  });

  it('parses the legacy v1 shape without fingerprints', () => {
    expect(parseTimings({ C0001: [1, 2] })).toEqual(v2({ C0001: { ms: [1, 2] } }));
  });

  it('fingerprints are 12 hex, ignore id/zone/draft, and change with wording or speaker', () => {
    const dlg = show.cues.find((c) => c.type === 'dialogue')!;
    if (dlg.type !== 'dialogue') throw new Error('unreachable');
    const fp = cueFingerprint(dlg);
    expect(fp).toMatch(/^[0-9a-f]{12}$/);
    expect(cueFingerprint({ ...dlg, id: 'C9999', zone: 'CENTER', durationSec: 99 })).toBe(fp);
    const loc = Object.keys(dlg.tracks)[0]!;
    const track = dlg.tracks[loc]!;
    expect(cueFingerprint({ ...dlg, tracks: { ...dlg.tracks, [loc]: { ...track, draft: !track.draft } } })).toBe(fp);
    expect(cueFingerprint({ ...dlg, tracks: { ...dlg.tracks, [loc]: { ...track, lines: [...track.lines, 'x'] } } })).not.toBe(fp);
    expect(cueFingerprint({ ...dlg, speaker: dlg.speaker + 'X' })).not.toBe(fp);
    const snd = show.cues.find((c) => c.type === 'sound')!;
    if (snd.type !== 'sound') throw new Error('unreachable');
    expect(cueFingerprint({ ...snd, text: snd.text + '!' })).not.toBe(cueFingerprint(snd));
  });

  it('skips cues whose fingerprint mismatches with one TIMINGS warning per cue', () => {
    const [a, b] = show.cues;
    const { show: out, diagnostics } = applyTimings(
      show,
      v2({ [a!.id]: { fp: 'ffffffffffff', ms: [9000] }, [b!.id]: entry(b!, [7000]) }),
    );
    expect(out.cues[0]!.durationSource).toBe(a!.durationSource);
    expect(out.cues[0]!.durationSec).toBe(a!.durationSec);
    expect(out.cues[1]!.durationSec).toBe(7);
    expect(diagnostics).toEqual([
      {
        rule: 'TIMINGS',
        severity: 'warn',
        cueId: a!.id,
        message: `timings for ${a!.id} were recorded for different text; ignored`,
      },
    ]);
  });

  it('applies v1 timings with a single no-fingerprint warning', () => {
    const [a, b] = show.cues;
    const { show: out, diagnostics } = applyTimings(show, parseTimings({ [a!.id]: [4000], [b!.id]: [5000] }));
    expect(out.cues[0]!.durationSec).toBe(4);
    expect(out.cues[1]!.durationSec).toBe(5);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({ rule: 'TIMINGS', severity: 'warn' });
    expect(diagnostics[0]!.message).toContain('no fingerprints');
  });
});

import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('--timings flag', { timeout: 30_000 }, () => {
  it('check fails with a too-short rehearsal timing and compile applies medians', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tm-'));
    const dlg = show.cues.find((c) => c.type === 'dialogue')!;
    const tf = join(dir, 'x.timings.json');
    writeFileSync(tf, JSON.stringify({ [dlg.id]: [300] }));
    const run = (...a: string[]) =>
      spawnSync(process.execPath, ['--import', 'tsx', 'src/bin.ts', ...a], { encoding: 'utf8' });
    const r = run('check', 'shows/sample.cue.txt', '--timings', tf);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('CPS');
    expect(r.stdout).toContain('TIMINGS');
    expect(r.stdout).toContain('no fingerprints');
    const ok = join(dir, 'ok.timings.json');
    writeFileSync(ok, JSON.stringify({ [dlg.id]: [9000, 9500, 9100] }));
    const out = join(dir, 'o.json');
    expect(run('compile', 'shows/sample.cue.txt', '--timings', ok, '-o', out).status).toBe(0);
    const c = JSON.parse(readFileSync(out, 'utf8')).cues[0];
    expect(c.durationSec).toBe(9.1);
    expect(c.durationSource).toBe('rehearsal');
    expect(run('check', 'shows/sample.cue.txt', '--timings', join(dir, 'nope.json')).status).toBe(2);
    const corrupt = join(dir, 'corrupt.timings.json');
    writeFileSync(corrupt, '{oops');
    for (const cmd of [['check', 'shows/sample.cue.txt'], ['compile', 'shows/sample.cue.txt', '-o', join(dir, 'c.json')]]) {
      const c = run(...cmd!, '--timings', corrupt);
      expect(c.status).toBe(2);
      expect(c.stderr).toContain(`cannot read timings file ${corrupt}:`);
      expect(c.stderr).toContain('; fix or move it');
    }
    const stale = join(dir, 'stale.timings.json');
    writeFileSync(stale, JSON.stringify({ version: 2, cues: { [dlg.id]: { fp: 'ffffffffffff', ms: [300] } } }));
    const s = run('check', 'shows/sample.cue.txt', '--timings', stale);
    expect(s.status).toBe(0);
    expect(s.stdout).toContain(`warn: timings for ${dlg.id} were recorded for different text; ignored`);
    const good = join(dir, 'good.timings.json');
    writeFileSync(good, JSON.stringify({ version: 2, cues: { [dlg.id]: entry(dlg, [300]) } }));
    expect(run('check', 'shows/sample.cue.txt', '--timings', good).status).toBe(1);
  });
});
