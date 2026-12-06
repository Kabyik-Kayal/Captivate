// Stop: block finishing while any shows/**/*.cue.txt fails the checker.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findShows, projectDir, readHookInput, runCheck } from './lib.mjs';

const MAX_BLOCKS = 5;

const input = readHookInput();
const session = String(input.session_id ?? 'default').replace(/[^A-Za-z0-9_-]/g, '_');
const counterFile = join(tmpdir(), `captivate-stop-${session}.count`);

function readCount() {
  try {
    const n = Number.parseInt(readFileSync(counterFile, 'utf8'), 10);
    return Number.isFinite(n) ? n : 0;
  } catch {
    return 0;
  }
}

// A fresh stop attempt (not a re-entry after a block) starts the consecutive-block budget over.
if (input.stop_hook_active !== true) rmSync(counterFile, { force: true });

const dir = projectDir();
const failures = [];
const infra = [];

for (const file of findShows(dir)) {
  const { code, output, spawnError } = runCheck(dir, file);
  if (code === 0) continue;
  if (code === 1) failures.push(output);
  else infra.push(`${file}: checker could not run (exit ${code ?? 'none'}${spawnError ? `, ${spawnError}` : ''})\n${output}`);
}

if (infra.length > 0) {
  // Never trap the session on infrastructure errors.
  process.stderr.write(`WARNING: Captivate stop check could not run, not blocking.\n${infra.join('\n')}\n`);
  process.exit(0);
}

if (failures.length === 0) {
  rmSync(counterFile, { force: true });
  process.exit(0);
}

const blocks = readCount() + 1;
if (blocks > MAX_BLOCKS) {
  rmSync(counterFile, { force: true });
  process.stderr.write(
    `WARNING: STOPPING WITH INVALID SHOWS. Blocked ${MAX_BLOCKS} times in a row; releasing the Stop hook.\n` +
      `The show is STILL INVALID and must not be used until fixed:\n${failures.join('\n')}\n`,
  );
  process.exit(0);
}

try {
  mkdirSync(tmpdir(), { recursive: true });
  writeFileSync(counterFile, String(blocks));
} catch {
  // Counter is best effort.
}
process.stderr.write(
  `Cannot finish: cue scripts fail the checker (block ${blocks}/${MAX_BLOCKS}). Fix every error:\n${failures.join('\n')}\n`,
);
process.exit(2);
