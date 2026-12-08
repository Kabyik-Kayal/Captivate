import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { checkShowFile, startSession, statePaths, type Session } from '../src/app/session.js';

const sample = resolve('shows/sample.cue.txt');
const webRoot = resolve('web');
let session: Session | undefined;

afterEach(async () => {
  await session?.stop();
  session = undefined;
});

describe('app session', () => {
  it('checks a good show', () => {
    const r = checkShowFile(sample);
    expect(r.ok).toBe(true);
    expect(r.title).toBe('Sample show');
    expect(r.cues).toBeGreaterThan(0);
  });

  it('reports a bad show and an unreadable file', () => {
    const bad = checkShowFile(resolve('test/fixtures/bad.cue.txt'));
    expect(bad.ok).toBe(false);
    expect(bad.diagnostics.length).toBeGreaterThan(0);
    const missing = checkShowFile(join(tmpdir(), 'captivate-no-such-file.cue.txt'));
    expect(missing.ok).toBe(false);
  });

  it('names state files after the show, in the state directory', () => {
    const p = statePaths('C:/data', 'D:/plays/Raktakarabi.cue.txt');
    expect(p.statePath.replace(/\\/g, '/')).toBe('C:/data/Raktakarabi.state.json');
    expect(p.timingsPath.replace(/\\/g, '/')).toBe('C:/data/Raktakarabi.timings.json');
  });

  it('serves the operator and projector pages', async () => {
    session = await startSession({ file: sample, webRoot, stateDir: mkdtempSync(join(tmpdir(), 'captivate-')), port: 0, host: '127.0.0.1' });
    expect(session.info.title).toBe('Sample show');
    for (const url of [session.info.operatorUrl, session.info.projectorUrl]) {
      const res = await fetch(url);
      expect(res.status).toBe(200);
    }
  });

  it('refuses a show with errors', async () => {
    await expect(
      startSession({ file: resolve('test/fixtures/bad.cue.txt'), webRoot, stateDir: tmpdir(), port: 0, host: '127.0.0.1' }),
    ).rejects.toThrow(/errors/);
  });

  it('keeps the sample readable for the bundled app', () => {
    expect(readFileSync(sample, 'utf8')).toContain('title: Sample show');
  });
});
