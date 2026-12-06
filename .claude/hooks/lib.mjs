// Shared helpers for Captivate hooks. Node built-ins only.
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Project dir: CLAUDE_PROJECT_DIR override (tests, Claude Code), else two levels above this file. */
export function projectDir() {
  const env = process.env.CLAUDE_PROJECT_DIR;
  if (env) return resolve(env);
  return resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
}

/** Read and parse the hook JSON from stdin; returns {} when empty or invalid. */
export function readHookInput() {
  try {
    const raw = readFileSync(0, 'utf8');
    return raw.trim() ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

/**
 * Run the checker on one file.
 * @param {string} dir
 * @param {string} file Returns { code, output, spawnError }.
 * code: 0 pass, 1 violations, 2 usage/IO, null when the process could not run.
 */
export function runCheck(dir, file) {
  const r = spawnSync(
    process.execPath,
    ['--import', 'tsx', join(dir, 'src', 'bin.ts'), 'check', file],
    { cwd: dir, encoding: 'utf8' },
  );
  let code = r.status;
  // Node itself failing to load the checker also exits 1; only trust 1 when diagnostics were printed.
  if (code === 1 && !/^.+  [A-Z_]+  .+/m.test(r.stdout ?? '')) code = null;
  return {
    code,
    output: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim(),
    spawnError: r.error
      ? r.error.message
      : r.signal
        ? `killed by ${r.signal}`
        : code === null && r.status === 1
          ? 'checker did not start'
          : undefined,
  };
}

/**
 * All shows/**\/*.cue.txt under dir, sorted.
 * @param {string} dir
 * @returns {string[]}
 */
export function findShows(dir) {
  const root = join(dir, 'shows');
  let entries;
  try {
    entries = readdirSync(root, { recursive: true, withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.cue.txt'))
    .map((e) => join(e.parentPath, e.name))
    .sort();
}
