import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseCue } from '../src/format/parse-cue.js';
import { formatMove, formatTime, parseWhisper, replay } from '../src/follow/replay.js';

const show = parseCue(readFileSync('shows/sample.cue.txt', 'utf8')).show;
const segments = parseWhisper(JSON.parse(readFileSync('test/fixtures/whisper-sample.json', 'utf8')));

function cli(...args: string[]) {
  const r = spawnSync(process.execPath, ['--import', 'tsx', 'src/bin.ts', ...args], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

describe('replay', () => {
  it('parses whisper.cpp output and rejects other shapes', () => {
    expect(segments).toHaveLength(5);
    expect(segments[0]).toMatchObject({ fromMs: 500, toMs: 3800 });
    expect(() => parseWhisper({})).toThrow(/transcription/);
    expect(() => parseWhisper({ transcription: [{ text: 'x' }] })).toThrow(/offsets/);
  });

  it('produces the expected move sequence on the fixture', () => {
    const r = replay(show, segments, { track: 'en-IN' });
    expect(r.moves.map((m) => [m.t, m.cue, m.reason])).toEqual([
      [1, 1, 'anticipate'],
      [4, 2, 'dwell'],
      [8, 3, 'anticipate'],
      [12, 4, 'anticipate'],
    ]);
    expect(r).toMatchObject({ finalCue: 4, reached: 5, total: 5 });
    expect(r.byReason).toEqual({ anticipate: 3, catchup: 0, recover: 0, dwell: 1 });
  });

  it('formats moves', () => {
    expect(formatTime(65.25)).toBe('01:05.3');
    const line = formatMove(show, { t: 8, from: 2, cue: 3, reason: 'anticipate', confidence: 1 }, 'en-IN');
    expect(line).toBe('00:08.0  C0004  anticipate 1.00  Do not say that.');
  });
});

describe('captivate align', () => {
  it('replays a recording and prints moves and a summary', { timeout: 30000 }, () => {
    const r = cli('align', 'shows/sample.cue.txt', 'test/fixtures/whisper-sample.json', '--track', 'en-IN');
    expect(r.code).toBe(0);
    const lines = r.out.trim().split('\n');
    expect(lines[0]).toMatch(/^00:01\.0  C0002  anticipate 0\.\d\d  /);
    expect(r.out).toContain('00:04.0  C0003  dwell 1.00  I did not come to play.');
    expect(r.out).toContain('cues reached: 5/5');
    expect(r.out).toContain('moves: 4 (anticipate 3, catchup 0, recover 0, dwell 1)');
    expect(r.out).toContain('final cue: C0005');
  });

  it('exits 2 on usage and IO errors, 1 on a bad show', { timeout: 30000 }, () => {
    expect(cli('align').code).toBe(2);
    expect(cli('align', 'shows/sample.cue.txt').code).toBe(2);
    expect(cli('align', 'shows/sample.cue.txt', 'test/fixtures/whisper-sample.json', '--window', 'x').code).toBe(2);
    expect(cli('align', 'shows/sample.cue.txt', 'test/fixtures/whisper-sample.json', '--track', 'fr-FR').code).toBe(2);
    expect(cli('align', 'shows/sample.cue.txt', 'test/fixtures/missing.json').code).toBe(2);
    expect(cli('align', 'test/fixtures/bad.cue.txt', 'test/fixtures/whisper-sample.json').code).toBe(1);
  });
});
