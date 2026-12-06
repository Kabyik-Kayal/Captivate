import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { emptyTimings, parseTimings, type Timings } from '../timings.js';

/** Write via temp file + rename so a crash never leaves a half-written file. */
export function writeFileAtomic(path: string, data: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, data, 'utf8');
  renameSync(tmp, path);
}

export function writeJsonAtomic(path: string, value: unknown): void {
  writeFileAtomic(path, JSON.stringify(value, null, 2) + '\n');
}

/** Read a JSON file; undefined if missing or unparseable. */
export function readJsonIfExists(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
}

export function timingsReadError(path: string, e: unknown): Error {
  const reason = e instanceof Error ? e.message : String(e);
  return new Error(`cannot read timings file ${path}: ${reason}; fix or move it`);
}

/**
 * Read and validate a timings file. A missing file is an empty table; a file that exists
 * but cannot be read, parsed or validated throws (never silently discarded, because the
 * next recording would overwrite it).
 */
export function readTimingsIfExists(path: string): Timings {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return emptyTimings();
    throw timingsReadError(path, e);
  }
  try {
    return parseTimings(JSON.parse(text));
  } catch (e) {
    throw timingsReadError(path, e);
  }
}

/** `<dir>/<basename without .cue.txt/.json>.<suffix>` next to the show file. */
export function siblingPath(showPath: string, suffix: string): string {
  return showPath.replace(/(\.cue\.txt|\.txt|\.json)?$/i, '') + suffix;
}
