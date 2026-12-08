import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import {
  cleanupLeftoverServer,
  defaultPidFile,
  parsePidRecord,
  sameExecutable,
  type CleanupDeps,
  type ProcessInfo,
} from '../src/follow/whisper-pidfile.js';

const EXE = 'C:\\w\\bin\\Release\\whisper-server.exe';

function harness(file: string | undefined, info: ProcessInfo | Error) {
  const killed: number[] = [];
  const removed: string[] = [];
  const logs: string[] = [];
  const deps: CleanupDeps = {
    lookup: async () => {
      if (info instanceof Error) throw info;
      return info;
    },
    kill: (pid) => void killed.push(pid),
    readFile: () => file,
    removeFile: (p) => void removed.push(p),
    log: (s) => void logs.push(s),
  };
  return { deps, killed, removed, logs };
}
const rec = (pid = 4242) => JSON.stringify({ pid, exe: EXE, startedAt: '2026-01-01T00:00:00Z' });

describe('whisper server pid file', () => {

  it('leaves a server alone while the Captivate that started it is still running', async () => {
    const h = harness(JSON.stringify({ pid: 4242, exe: EXE, startedAt: '2026-01-01T00:00:00Z', owner: 999999 }), { running: true, exe: EXE });
    expect(await cleanupLeftoverServer('p', EXE, h.deps)).toBeUndefined();
    expect(h.killed).toEqual([]);
    expect(h.removed).toEqual([]);
  });
  it('lives next to bin and models by default', () => {
    expect(defaultPidFile(join('x', 'whisper', 'models', 'ggml-small.bin'))).toMatch(/whisper[\\/]whisper-server\.pid$/);
  });

  it('kills a live process with the same executable, logs, and removes the file', async () => {
    const h = harness(rec(), { running: true, exe: 'c:/w/bin/release/WHISPER-SERVER.EXE' });
    expect(await cleanupLeftoverServer('p', EXE, h.deps)).toBe(4242);
    expect(h.killed).toEqual([4242]);
    expect(h.removed).toEqual(['p']);
    expect(h.logs).toEqual(['stopped a leftover whisper server (pid 4242) from an earlier run']);
  });

  it('does not kill a process with a different executable, but removes the file', async () => {
    const h = harness(rec(), { running: true, exe: 'C:\\Windows\\notepad.exe' });
    expect(await cleanupLeftoverServer('p', EXE, h.deps)).toBeUndefined();
    expect(h.killed).toEqual([]);
    expect(h.removed).toEqual(['p']);
  });

  it('does not kill when the executable cannot be determined', async () => {
    const h = harness(rec(), { running: true });
    await cleanupLeftoverServer('p', EXE, h.deps);
    expect(h.killed).toEqual([]);
    expect(h.removed).toEqual(['p']);
  });

  it('only removes the file when the pid is dead or the lookup fails', async () => {
    for (const info of [{ running: false }, new Error('powershell missing')] as const) {
      const h = harness(rec(), info);
      await cleanupLeftoverServer('p', EXE, h.deps);
      expect(h.killed).toEqual([]);
      expect(h.removed).toEqual(['p']);
    }
  });

  it('ignores a missing file and clears a corrupt one without killing', async () => {
    const missing = harness(undefined, { running: true, exe: EXE });
    await cleanupLeftoverServer('p', EXE, missing.deps);
    expect(missing.killed).toEqual([]);
    expect(missing.removed).toEqual([]);
    for (const bad of ['not json', '{"pid":"x"}', '{"pid":-1,"exe":"a","startedAt":"b"}', 'null']) {
      const h = harness(bad, { running: true, exe: EXE });
      await cleanupLeftoverServer('p', EXE, h.deps);
      expect(h.killed).toEqual([]);
      expect(parsePidRecord(bad)).toBeUndefined();
    }
  });

  it('matches bare image names by file name', () => {
    expect(sameExecutable(EXE, 'whisper-server.exe', true)).toBe(true);
    expect(sameExecutable(EXE, 'notepad.exe', true)).toBe(false);
    expect(sameExecutable('/a/whisper-server', '/b/whisper-server', false)).toBe(false);
  });
});
