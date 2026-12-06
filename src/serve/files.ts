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

export function readTimingsIfExists(path: string): Timings {
  const data = readJsonIfExists(path);
  if (data === undefined) return emptyTimings();
  try {
    return parseTimings(data);
  } catch {
    return emptyTimings();
  }
}

/** `<dir>/<basename without .cue.txt/.json>.<suffix>` next to the show file. */
export function siblingPath(showPath: string, suffix: string): string {
  return showPath.replace(/(\.cue\.txt|\.txt|\.json)?$/i, '') + suffix;
}
