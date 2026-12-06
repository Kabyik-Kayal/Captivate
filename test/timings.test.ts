import { describe, expect, it } from 'vitest';
import { checkShow } from '../src/check/index.js';
import { parseCue } from '../src/format/parse-cue.js';
import { readFileSync } from 'node:fs';
import { applyTimings, median, parseTimings } from '../src/timings.js';

const show = parseCue(readFileSync('shows/sample.cue.txt', 'utf8')).show;

describe('timings', () => {
  it('median handles odd and even counts', () => {
    expect(median([3000, 1000, 2000])).toBe(2000);
    expect(median([1000, 2000, 3000, 4000])).toBe(2500);
  });

  it('applies median, rounds to 2dp, sets durationSource', () => {
    const id = show.cues[0]!.id;
    const out = applyTimings(show, { [id]: [3333, 3000, 4001] });
    expect(out.cues[0]!.durationSec).toBe(3.33);
    expect(out.cues[0]!.durationSource).toBe('rehearsal');
    expect(out.cues[1]!.durationSource).toBe(show.cues[1]!.durationSource);
    expect(show.cues[0]!.durationSource).toBe('estimate'); // input not mutated
  });

  it('turns CPS into an error when the real timing is too short', () => {
    const dlg = show.cues.find((c) => c.type === 'dialogue')!;
    const out = applyTimings(show, { [dlg.id]: [300] });
    const diags = checkShow(out).filter((d) => d.rule === 'CPS' && d.cueId === dlg.id);
    expect(diags.length).toBeGreaterThan(0);
    expect(diags.every((d) => d.severity === 'error')).toBe(true);
  });

  it('parseTimings rejects bad shapes', () => {
    expect(() => parseTimings([])).toThrow();
    expect(() => parseTimings({ C0001: ['x'] })).toThrow();
    expect(parseTimings({ C0001: [1, 2] })).toEqual({ C0001: [1, 2] });
  });
});

import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('--timings flag', () => {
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
    const ok = join(dir, 'ok.timings.json');
    writeFileSync(ok, JSON.stringify({ [dlg.id]: [9000, 9500, 9100] }));
    const out = join(dir, 'o.json');
    expect(run('compile', 'shows/sample.cue.txt', '--timings', ok, '-o', out).status).toBe(0);
    const c = JSON.parse(readFileSync(out, 'utf8')).cues[0];
    expect(c.durationSec).toBe(9.1);
    expect(c.durationSource).toBe('rehearsal');
    expect(run('check', 'shows/sample.cue.txt', '--timings', join(dir, 'nope.json')).status).toBe(2);
  });
});
