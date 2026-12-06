import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const repo = resolve('.');
const postHook = join(repo, '.claude/hooks/post-edit-check.mjs');
const stopHook = join(repo, '.claude/hooks/stop-check.mjs');

let proj: string;

function freshProject(): string {
  const dir = mkdtempSync(join(tmpdir(), 'captivate-hooks-'));
  mkdirSync(join(dir, 'shows'));
  copyFileSync(join(repo, 'package.json'), join(dir, 'package.json'));
  symlinkSync(join(repo, 'src'), join(dir, 'src'), 'junction');
  symlinkSync(join(repo, 'node_modules'), join(dir, 'node_modules'), 'junction');
  return dir;
}

function run(hook: string, input: unknown, dir: string) {
  const r = spawnSync(process.execPath, [hook], {
    input: JSON.stringify(input),
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
  });
  return { code: r.status, err: r.stderr };
}

const post = (file: string, dir = proj) => run(postHook, { tool_name: 'Write', tool_input: { file_path: file } }, dir);
const sid = () => `test-${Date.now()}-${Math.random().toString(36).slice(2)}`;

beforeAll(() => {
  proj = freshProject();
  copyFileSync(join(repo, 'shows/sample.cue.txt'), join(proj, 'shows/good.cue.txt'));
});
afterAll(() => {
  // Remove junctions first so rmSync cannot follow them into the repo.
  for (const l of ['src', 'node_modules']) rmSync(join(proj, l), { recursive: false, force: true });
  rmSync(proj, { recursive: true, force: true });
});

describe('post-edit-check hook', { timeout: 30_000 }, () => {
  it('exits 0 for non-cue files without running the checker', () => {
    writeFileSync(join(proj, 'notes.txt'), 'not a cue file');
    expect(post(join(proj, 'notes.txt')).code).toBe(0);
    expect(run(postHook, { tool_input: {} }, proj).code).toBe(0);
  });

  it('exits 0 for a valid cue file', () => {
    expect(post(join(proj, 'shows/good.cue.txt')).code).toBe(0);
  });

  it('exits 2 with diagnostics on stderr for a bad cue file (case-insensitive extension)', () => {
    copyFileSync(join(repo, 'test/fixtures/bad.cue.txt'), join(proj, 'shows/BAD.CUE.TXT'));
    const r = post(join(proj, 'shows/BAD.CUE.TXT'));
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/ZONE/);
    expect(r.err).toMatch(/CAST/);
    rmSync(join(proj, 'shows/BAD.CUE.TXT'));
  });

  it('exits 2 when the checker cannot read the file', () => {
    const r = post(join(proj, 'shows/missing.cue.txt'));
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/could not run/);
  });
});

describe('stop-check hook', { timeout: 30_000 }, () => {
  it('passes on valid shows', () => {
    expect(run(stopHook, { session_id: sid() }, proj).code).toBe(0);
  });

  it('passes when there is no shows directory', () => {
    const empty = mkdtempSync(join(tmpdir(), 'captivate-empty-'));
    try {
      expect(run(stopHook, { session_id: sid() }, empty).code).toBe(0);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  it('blocks on a bad show, releases after 5 re-entries, and resets once valid', () => {
    const dir = freshProject();
    const id = sid();
    const reenter = { session_id: id, stop_hook_active: true };
    try {
      mkdirSync(join(dir, 'shows/nested'));
      copyFileSync(join(repo, 'test/fixtures/bad.cue.txt'), join(dir, 'shows/nested/bad.cue.txt'));
      const first = run(stopHook, { session_id: id, stop_hook_active: false }, dir);
      expect(first.code).toBe(2);
      expect(first.err).toMatch(/block 1\/5/);
      expect(first.err).toMatch(/nested[\\/]bad\.cue\.txt:9  ZONE/);
      for (let i = 2; i <= 5; i++) {
        const r = run(stopHook, reenter, dir);
        expect(r.code, `block ${i}`).toBe(2);
        expect(r.err).toMatch(new RegExp(`block ${i}/5`));
      }
      const released = run(stopHook, reenter, dir);
      expect(released.code).toBe(0);
      expect(released.err).toMatch(/STILL INVALID/);
      // Counter restarts after release.
      expect(run(stopHook, reenter, dir).err).toMatch(/block 1\/5/);
      // Fixing the show resets the counter.
      writeFileSync(join(dir, 'shows/nested/bad.cue.txt'), readFileSync(join(repo, 'shows/sample.cue.txt')));
      expect(run(stopHook, reenter, dir).code).toBe(0);
    } finally {
      for (const l of ['src', 'node_modules']) rmSync(join(dir, l), { recursive: false, force: true });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a fresh stop attempt after earlier blocks restarts at 1/5', () => {
    const dir = freshProject();
    const id = sid();
    try {
      mkdirSync(join(dir, 'shows/nested'));
      copyFileSync(join(repo, 'test/fixtures/bad.cue.txt'), join(dir, 'shows/nested/bad.cue.txt'));
      expect(run(stopHook, { session_id: id }, dir).err).toMatch(/block 1\/5/);
      expect(run(stopHook, { session_id: id, stop_hook_active: true }, dir).err).toMatch(/block 2\/5/);
      expect(run(stopHook, { session_id: id, stop_hook_active: true }, dir).err).toMatch(/block 3\/5/);
      // New turn: the budget does not leak across turns.
      expect(run(stopHook, { session_id: id, stop_hook_active: false }, dir).err).toMatch(/block 1\/5/);
    } finally {
      for (const l of ['src', 'node_modules']) rmSync(join(dir, l), { recursive: false, force: true });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not block when only warnings exist', () => {
    const dir = freshProject();
    try {
      const sample = readFileSync(join(repo, 'shows/sample.cue.txt'), 'utf8').replace(/^en: /m, 'en~: ');
      writeFileSync(join(dir, 'shows/draft.cue.txt'), sample);
      expect(run(stopHook, { session_id: sid() }, dir).code).toBe(0);
    } finally {
      for (const l of ['src', 'node_modules']) rmSync(join(dir, l), { recursive: false, force: true });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not trap the session when the checker cannot run', () => {
    const dir = mkdtempSync(join(tmpdir(), 'captivate-noinfra-'));
    try {
      mkdirSync(join(dir, 'shows'));
      copyFileSync(join(repo, 'shows/sample.cue.txt'), join(dir, 'shows/a.cue.txt'));
      const r = run(stopHook, { session_id: sid() }, dir); // no src/ here, so the checker fails to start
      expect(r.code).toBe(0);
      expect(r.err).toMatch(/WARNING/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
