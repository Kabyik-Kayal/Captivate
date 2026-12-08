import { execFile } from 'node:child_process';
import { readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

export interface PidRecord {
  pid: number;
  exe: string;
  startedAt: string;
  /** Pid of the Captivate process that started the server; absent in files from older versions. */
  owner?: number;
}

/** `exe` is the executable path (or just its file name) when the platform could tell us. */
export interface ProcessInfo {
  running: boolean;
  exe?: string;
}

export type ProcessLookup = (pid: number) => Promise<ProcessInfo>;

/** `<model dir>/../whisper-server.pid`, i.e. next to `bin` and `models` in the default layout. */
export function defaultPidFile(model: string): string {
  return join(dirname(dirname(resolve(model))), 'whisper-server.pid');
}

export function parsePidRecord(text: string): PidRecord | undefined {
  try {
    const r = JSON.parse(text) as Partial<PidRecord> | null;
    if (r && Number.isInteger(r.pid) && (r.pid as number) > 0 && typeof r.exe === 'string' && typeof r.startedAt === 'string') {
      const rec: PidRecord = { pid: r.pid as number, exe: r.exe, startedAt: r.startedAt };
      if (Number.isInteger(r.owner) && (r.owner as number) > 0) rec.owner = r.owner as number;
      return rec;
    }
  } catch {
    /* corrupt */
  }
  return undefined;
}

/** True when `actual` (a full path, or a bare image name) is the same program as `expected`. */
export function sameExecutable(expected: string, actual: string | undefined, win = process.platform === 'win32'): boolean {
  if (!actual) return false;
  const norm = (p: string) => (win ? p.replace(/\//g, '\\').toLowerCase() : p);
  const bare = !/[\\/]/.test(actual);
  if (bare) return norm(basename(expected.replace(/\\/g, '/'))) === norm(actual);
  return norm(resolve(expected)) === norm(resolve(actual));
}

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((ok, fail) => {
    execFile(cmd, args, { windowsHide: true, timeout: 15_000 }, (err, stdout) => (err ? fail(err) : ok(stdout)));
  });
}

/** Look a pid up with the operating system (PowerShell on Windows, /proc or ps elsewhere). */
export const systemProcessLookup: ProcessLookup = async (pid) => {
  if (process.platform === 'win32') {
    const out = await run('powershell', [
      '-NoProfile',
      '-Command',
      `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"; if ($p) { 'RUNNING'; $p.ExecutablePath }`,
    ]);
    const lines = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines[0] !== 'RUNNING') return { running: false };
    return { running: true, exe: lines[1] };
  }
  try {
    return { running: true, exe: readlinkSync(`/proc/${pid}/exe`) };
  } catch {
    /* no /proc (macOS) or no such process: fall back to ps */
  }
  try {
    const out = (await run('ps', ['-p', String(pid), '-o', 'comm='])).trim();
    return out ? { running: true, exe: out } : { running: false };
  } catch {
    return { running: false };
  }
};

export interface CleanupDeps {
  lookup: ProcessLookup;
  kill: (pid: number) => void;
  readFile: (path: string) => string | undefined;
  removeFile: (path: string) => void;
  log?: (s: string) => void;
}

export const systemCleanupDeps = (log?: (s: string) => void): CleanupDeps => ({
  lookup: systemProcessLookup,
  kill: (pid) => process.kill(pid),
  readFile: (p) => {
    try {
      return readFileSync(p, 'utf8');
    } catch {
      return undefined;
    }
  },
  removeFile: (p) => rmSync(p, { force: true }),
  log,
});

/**
 * Stop a whisper server that an earlier, force-killed run left behind. Only kills a live process
 * whose executable is `exe`; pids get reused, so anything else is left alone. The pid file is
 * always removed. Returns the pid that was killed, if any.
 */
export async function cleanupLeftoverServer(pidFile: string, exe: string, deps: CleanupDeps): Promise<number | undefined> {
  const text = deps.readFile(pidFile);
  if (text === undefined) return undefined;
  const rec = parsePidRecord(text);
  let killed: number | undefined;
  // A server whose Captivate process is still alive belongs to a running instance: leave it, and its pid file, alone.
  if (rec?.owner !== undefined && rec.owner !== process.pid) {
    try {
      if ((await deps.lookup(rec.owner)).running) return undefined;
    } catch {
      /* cannot tell: fall through to the executable check */
    }
  }
  if (rec) {
    let info: ProcessInfo = { running: false };
    try {
      info = await deps.lookup(rec.pid);
    } catch {
      /* cannot tell: treat as not ours */
    }
    if (info.running && sameExecutable(exe, info.exe)) {
      try {
        deps.kill(rec.pid);
        killed = rec.pid;
        deps.log?.(`stopped a leftover whisper server (pid ${rec.pid}) from an earlier run`);
      } catch {
        /* already gone */
      }
    }
  }
  try {
    deps.removeFile(pidFile);
  } catch {
    /* ignore */
  }
  return killed;
}

export function writePidFile(pidFile: string, rec: PidRecord): void {
  try {
    writeFileSync(pidFile, JSON.stringify(rec) + '\n', 'utf8');
  } catch {
    /* best effort: the directory may be read-only */
  }
}
