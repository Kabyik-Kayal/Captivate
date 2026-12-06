import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseCue } from '../src/format/parse-cue.js';
import { parseServeArgs } from '../src/serve/cli.js';
import { decideStartup, describeStartup, RESUME_WINDOW_MS } from '../src/serve/resume.js';
import { startServer, type RunningServer } from '../src/serve/server.js';

const show = parseCue(readFileSync('shows/sample.cue.txt', 'utf8')).show;
const NOW = 1_800_000_000_000;
const MIN = 60_000;
const id = (i: number) => show.cues[i]!.id;
const saved = (i: number, ageMs: number | undefined, blackout = false) => ({
  showTitle: show.production.title,
  cueId: id(i),
  blackout,
  ...(ageMs !== undefined && { savedAt: NOW - ageMs }),
});

describe('decideStartup', () => {
  it('auto: resumes within 30 minutes, in blackout past cue 0', () => {
    const d = decideStartup(saved(3, 29 * MIN), show, 'auto', NOW);
    expect(d.initial).toEqual({ cueId: id(3), blackout: true });
    expect(d.info).toMatchObject({ resumed: true, cue: 3, blackout: true });
    expect(decideStartup(saved(3, RESUME_WINDOW_MS), show, 'auto', NOW).info.resumed).toBe(true);
  });

  it('auto: starts fresh when older than 30 minutes or without a timestamp', () => {
    const stale = decideStartup(saved(3, 31 * MIN), show, 'auto', NOW);
    expect(stale.initial).toBeNull();
    expect(stale.info).toMatchObject({ resumed: false, reason: 'stale', cue: 0, blackout: false });
    expect(decideStartup(saved(3, undefined), show, 'auto', NOW).info.reason).toBe('no-timestamp');
  });

  it('resume mode ignores age but needs an existing cue', () => {
    expect(decideStartup(saved(2, 14 * 60 * MIN), show, 'resume', NOW).info).toMatchObject({ resumed: true, cue: 2 });
    expect(decideStartup(saved(2, undefined), show, 'resume', NOW).info.resumed).toBe(true);
    expect(decideStartup({ cueId: 'C9999', savedAt: NOW }, show, 'resume', NOW).info.reason).toBe('unknown-cue');
  });

  it('fresh mode never resumes; missing or junk state starts fresh', () => {
    expect(decideStartup(saved(3, 1), show, 'fresh', NOW).info).toMatchObject({ resumed: false, reason: 'fresh-flag' });
    expect(decideStartup(undefined, show, 'auto', NOW).info.reason).toBe('no-state');
    expect(decideStartup('x', show, 'resume', NOW).info.reason).toBe('no-state');
  });

  it('keeps the saved blackout flag when resuming at the first cue', () => {
    expect(decideStartup(saved(0, MIN, true), show, 'auto', NOW).initial).toEqual({ cueId: id(0), blackout: true });
    expect(decideStartup(saved(0, MIN, false), show, 'auto', NOW).initial).toEqual({ cueId: id(0), blackout: false });
  });
});

describe('describeStartup', () => {
  it('prints which happened', () => {
    expect(describeStartup({ resumed: true, reason: 'resumed', cue: 6, cueId: 'C0007', blackout: true }, 40)).toBe(
      'Resumed at cue 7/40 (C0007), in blackout',
    );
    expect(describeStartup({ resumed: true, reason: 'resumed', cue: 0, cueId: 'C0001', blackout: false }, 40)).toBe(
      'Resumed at cue 1/40 (C0001)',
    );
    expect(
      describeStartup({ resumed: false, reason: 'stale', cue: 0, cueId: 'C0001', blackout: false, ageMs: 14 * 60 * MIN }, 40),
    ).toBe('Starting fresh at cue 1 (saved state is 14 h old; use --resume to continue)');
    expect(describeStartup({ resumed: false, reason: 'fresh-flag', cue: 0, cueId: 'C0001', blackout: false }, 40)).toBe(
      'Starting fresh at cue 1 (--fresh)',
    );
  });
});

describe('serve args', () => {
  it('parses --resume and --fresh, and rejects both', () => {
    expect(parseServeArgs(['s.cue.txt'])).toMatchObject({ resume: 'auto' });
    expect(parseServeArgs(['s.cue.txt', '--resume'])).toMatchObject({ resume: 'resume' });
    expect(parseServeArgs(['--fresh', 's.cue.txt'])).toMatchObject({ resume: 'fresh' });
    expect(typeof parseServeArgs(['s.cue.txt', '--fresh', '--resume'])).toBe('string');
  });
});

describe('server startup with an injected clock', () => {
  const open: RunningServer[] = [];
  afterEach(async () => {
    for (const s of open.splice(0)) await s.close();
  });
  const boot = async (state: object, resume?: 'auto' | 'fresh' | 'resume') => {
    const statePath = join(mkdtempSync(join(tmpdir(), 'resume-')), 'x.state.json');
    writeFileSync(statePath, JSON.stringify(state));
    const s = await startServer({ show, port: 0, host: '127.0.0.1', statePath, now: () => NOW, resume });
    open.push(s);
    return { s, statePath };
  };

  it('resumes a recent state in blackout even if it was saved with captions up', async () => {
    const { s } = await boot(saved(4, 10 * MIN, false));
    expect(s.engine.state()).toMatchObject({ cue: 4, blackout: true });
    expect(s.startup).toMatchObject({ resumed: true, cue: 4 });
  });

  it('starts at cue 0 for a state older than 30 minutes, and rewrites the state file', async () => {
    const { s, statePath } = await boot(saved(4, 31 * MIN, true));
    expect(s.engine.state()).toMatchObject({ cue: 0, blackout: false });
    expect(JSON.parse(readFileSync(statePath, 'utf8'))).toEqual({
      showTitle: show.production.title,
      cueId: id(0),
      blackout: false,
      savedAt: NOW,
    });
  });

  it('--resume continues an old state; --fresh ignores a recent one', async () => {
    const old = await boot(saved(4, 14 * 60 * MIN), 'resume');
    expect(old.s.engine.state()).toMatchObject({ cue: 4, blackout: true });
    const recent = await boot(saved(4, MIN), 'fresh');
    expect(recent.s.engine.state()).toMatchObject({ cue: 0, blackout: false });
  });

  it('a state file without savedAt is not resumed by default', async () => {
    const { s } = await boot(saved(4, undefined));
    expect(s.engine.state().cue).toBe(0);
  });
});
