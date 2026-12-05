import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

function cli(...args: string[]) {
  const r = spawnSync(process.execPath, ['--import', 'tsx', 'src/bin.ts', ...args], {
    encoding: 'utf8',
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

describe('cli', () => {
  it('does not fail open when the entry path differs in form (drive-letter case)', () => {
    const abs = resolve('src/bin.ts');
    const flipped = abs.replace(/^([A-Za-z]):/, (_, d: string) => d.toLowerCase() + ':');
    const r = spawnSync(process.execPath, ['--import', 'tsx', flipped, 'check', 'test/fixtures/bad.cue.txt'], {
      encoding: 'utf8',
    });
    expect(r.status).toBe(1);
  });

  it('check exits 0 on the sample', () => {
    const r = cli('check', 'shows/sample.cue.txt');
    expect(r.code).toBe(0);
  });

  it('check exits 1 on a bad fixture with path:line  RULE  message lines', () => {
    const r = cli('check', 'test/fixtures/bad.cue.txt');
    expect(r.code).toBe(1);
    const lines = r.out.trim().split('\n');
    for (const l of lines) expect(l).toMatch(/^\S+(:\d+)?  [A-Z_]+  .+/);
    expect(r.out).toContain('test/fixtures/bad.cue.txt:9  ZONE  ');
    expect(r.out).toContain('test/fixtures/bad.cue.txt:13  CAST  ');
    expect(r.out).toContain('test/fixtures/bad.cue.txt:13  TRACKS  ');
    expect(r.out).toContain('test/fixtures/bad.cue.txt:7  CONTRAST  ');
  });

  it('check accepts compiled .json', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sc-'));
    const out = join(dir, 'sample.json');
    expect(cli('compile', 'shows/sample.cue.txt', '-o', out).code).toBe(0);
    expect(cli('check', out).code).toBe(0);
    const bad = join(dir, 'bad.json');
    expect(cli('compile', 'shows/sample.cue.txt', '-o', bad).code).toBe(0);
    const json = JSON.parse(readFileSync(bad, 'utf8'));
    json.cues[0].durationSec = -1;
    writeFileSync(bad, JSON.stringify(json));
    const r = cli('check', bad);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/SCHEMA/);
  });

  it('compile writes nothing when there are errors', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sc-'));
    const out = join(dir, 'bad.json');
    const r = cli('compile', 'test/fixtures/bad.cue.txt', '-o', out);
    expect(r.code).toBe(1);
    expect(existsSync(out)).toBe(false);
  });

  it('reports PARSE errors with line numbers', () => {
    const r = cli('check', 'test/fixtures/parse-error.cue.txt');
    expect(r.code).toBe(1);
    expect(r.out).toContain('test/fixtures/parse-error.cue.txt:6  PARSE  ');
  });

  it('treats .json case-insensitively', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sc-'));
    const lower = join(dir, 'x.json');
    expect(cli('compile', 'shows/sample.cue.txt', '-o', lower).code).toBe(0);
    const upper = join(dir, 'X.JSON');
    writeFileSync(upper, readFileSync(lower, 'utf8'));
    const r = cli('check', upper);
    expect(r.code).toBe(0);
  });

  it('compile rejects a .json input with exit 2', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sc-'));
    const json = join(dir, 'x.json');
    expect(cli('compile', 'shows/sample.cue.txt', '-o', json).code).toBe(0);
    for (const p of [json, join(dir, 'X.JSON')]) {
      if (p !== json) writeFileSync(p, readFileSync(json, 'utf8'));
      const r = cli('compile', p);
      expect(r.code).toBe(2);
      expect(r.err).toContain('compile takes a .cue.txt file; use check for .json');
    }
  });

  it('compile names the default output x.cue.txt -> x.json', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sc-'));
    const src = join(dir, 'x.cue.txt');
    writeFileSync(src, readFileSync('shows/sample.cue.txt', 'utf8'));
    expect(cli('compile', src).code).toBe(0);
    expect(existsSync(join(dir, 'x.json'))).toBe(true);
  });

  it('exits 2 on usage and IO errors', () => {
    expect(cli().code).toBe(2);
    expect(cli('frobnicate').code).toBe(2);
    expect(cli('check').code).toBe(2);
    expect(cli('check', 'does-not-exist.cue.txt').code).toBe(2);
  });
});
