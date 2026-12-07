import { afterEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseCue } from '../src/format/parse-cue.js';
import { startServer, type RunningServer } from '../src/serve/server.js';
import { parseArgs, percentile } from '../tools/soak.mjs';

const show = parseCue(readFileSync('shows/sample.cue.txt', 'utf8')).show;
let server: RunningServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

function soak(args: string[]): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, ['tools/soak.mjs', ...args]);
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (code) => resolve({ code, out, err }));
  });
}

describe('soak tool', () => {
  it('parses args and rejects bad ones', () => {
    expect(parseArgs(['--clients', '3', '--seconds', '2', '--drive', '0.2'])).toMatchObject({ clients: 3, durationMs: 2000, driveMs: 200 });
    expect(parseArgs(['--minutes', '1'])).toMatchObject({ durationMs: 60_000, driveMs: null });
    expect(typeof parseArgs(['--clients', '0'])).toBe('string');
    expect(typeof parseArgs(['--wat'])).toBe('string');
  });

  it('computes percentiles', () => {
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50)).toBe(5);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
    expect(percentile([], 95)).toBe(0);
  });

  it('runs against an in-process server, drives it and passes', { timeout: 30_000 }, async () => {
    server = await startServer({ show, port: 0, host: '127.0.0.1' });
    const r = await soak(['--url', `ws://127.0.0.1:${server.port}/ws`, '--clients', '3', '--drive', '0.2', '--seconds', '3']);
    expect(r.out).toContain('--- soak summary ---');
    expect(r.out).toContain('clients connected at end: 3/3');
    expect(r.out).toContain('driver round trip');
    expect(r.out).toContain('RESULT: PASS');
    expect(r.code).toBe(0);
    expect(server.engine.state().seq).toBeGreaterThan(5);
  });

  it('exits 1 when the server is unreachable and 2 on bad usage', { timeout: 30_000 }, async () => {
    const down = await soak(['--url', 'ws://127.0.0.1:1/ws', '--clients', '2', '--seconds', '1']);
    expect(down.code).toBe(1);
    expect((await soak(['--clients', 'x'])).code).toBe(2);
  });
});
