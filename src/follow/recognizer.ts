import { readFileSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createConnection, createServer } from 'node:net';
import { availableParallelism } from 'node:os';
import { isFetchablePort } from '../net/ports.js';
import { cleanupLeftoverServer, defaultPidFile, parsePidRecord, systemCleanupDeps, writePidFile } from './whisper-pidfile.js';

export interface Recognizer {
  /** `pcm` is 16 kHz mono signed 16-bit samples. Resolves with the raw transcript text. */
  transcribe(pcm: Int16Array, opts: { language: string; prompt?: string }): Promise<string>;
  close?(): Promise<void>;
}

/** 16-bit PCM mono RIFF/WAVE container. */
export function encodeWav(pcm: Int16Array, sampleRate = 16000): Uint8Array {
  const dataLen = pcm.length * 2;
  const out = new Uint8Array(44 + dataLen);
  const v = new DataView(out.buffer);
  const ascii = (at: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i);
  };
  ascii(0, 'RIFF');
  v.setUint32(4, 36 + dataLen, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true); // byte rate
  v.setUint16(32, 2, true); // block align
  v.setUint16(34, 16, true); // bits per sample
  ascii(36, 'data');
  v.setUint32(40, dataLen, true);
  for (let i = 0; i < pcm.length; i++) v.setInt16(44 + i * 2, pcm[i]!, true);
  return out;
}

/** Talks to whisper.cpp's `whisper-server` (`POST /inference`). */
export class WhisperHttpRecognizer implements Recognizer {
  private readonly base: string;

  constructor(
    baseUrl: string,
    private readonly timeoutMs = 8000,
  ) {
    this.base = baseUrl.replace(/\/+$/, '');
  }

  async transcribe(pcm: Int16Array, opts: { language: string; prompt?: string }): Promise<string> {
    const form = new FormData();
    form.append('file', new Blob([encodeWav(pcm) as Uint8Array<ArrayBuffer>], { type: 'audio/wav' }), 'audio.wav');
    form.append('response_format', 'json');
    form.append('temperature', '0.0');
    form.append('language', opts.language);
    if (opts.prompt) form.append('prompt', opts.prompt);

    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
    try {
      // whisper-server drops idle keep-alive connections after a few seconds, and fetch never
      // retries a POST on a stale pooled socket. Live following goes quiet during every silence,
      // so the first request after a pause would fail: retry once on a network error.
      const post = () => fetch(`${this.base}/inference`, { method: 'POST', body: form, signal: ctl.signal });
      let res: Response;
      try {
        res = await post();
      } catch (e) {
        if ((e as Error).name === 'AbortError') throw e;
        res = await post();
      }
      const body = await res.text();
      if (res.status !== 200) throw new Error(`whisper server returned ${res.status}: ${body.slice(0, 200)}`);
      let json: unknown;
      try {
        json = JSON.parse(body);
      } catch {
        throw new Error(`whisper server returned invalid JSON: ${body.slice(0, 200)}`);
      }
      const text = (json as { text?: unknown } | null)?.text;
      if (typeof text !== 'string') throw new Error('whisper server reply has no "text" string');
      return text.trim();
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw new Error(`whisper server timed out after ${this.timeoutMs} ms`);
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }
}

function anyFreePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const s = createServer();
    s.once('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      s.close(() => ok(port));
    });
  });
}

/** A free local port that fetch will connect to (never one on the Fetch bad-ports list). */
async function freePort(): Promise<number> {
  for (let i = 0; i < 20; i++) {
    const p = await anyFreePort();
    if (isFetchablePort(p)) return p;
  }
  throw new Error('could not find a usable free port');
}

function canConnect(port: number): Promise<boolean> {
  return new Promise((ok) => {
    const c = createConnection({ port, host: '127.0.0.1' });
    c.once('connect', () => {
      c.destroy();
      ok(true);
    });
    c.once('error', () => {
      c.destroy();
      ok(false);
    });
  });
}

/**
 * Latency settings for live following. Whisper always encodes a 30 s context; we only send a
 * few seconds, so the audio context is cut to the window (50 frames/s plus margin), which made
 * the encoder ~6x faster on an i5-12400F with the same transcript. Greedy decoding without
 * temperature fallback avoids slow re-decodes on unclear audio.
 */
export function whisperSpeedArgs(opts: { threads?: number; windowSec?: number }): string[] {
  const threads = opts.threads ?? Math.max(4, Math.min(12, availableParallelism() - 2));
  const ctx = Math.min(1500, Math.ceil((opts.windowSec ?? 6) * 50) + 100);
  return ['-t', String(threads), '-ac', String(ctx), '-bs', '1', '-bo', '1', '-nf'];
}

const ERRORISH = /error|fail|cannot|unable|invalid|abort/i;

/** Start whisper-server on a free local port and wait until it accepts connections. */
export async function spawnWhisperServer(
  exe: string,
  model: string,
  opts: { port?: number; threads?: number; language?: string; windowSec?: number; pidFile?: string; log?: (s: string) => void } = {},
): Promise<{ url: string; recognizer: WhisperHttpRecognizer; stop(): Promise<void> }> {
  const pidFile = opts.pidFile ?? defaultPidFile(model);
  await cleanupLeftoverServer(pidFile, exe, systemCleanupDeps((s) => opts.log?.(s)));
  const port = opts.port ?? (await freePort());
  const args = ['-m', model, '--host', '127.0.0.1', '--port', String(port), ...whisperSpeedArgs(opts)];
  if (opts.language) args.push('-l', opts.language);
  const child = spawn(exe, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });

  if (child.pid) writePidFile(pidFile, { pid: child.pid, exe, startedAt: new Date().toISOString(), owner: process.pid });
  // Only remove the file while it still names this child: a newer server may have replaced it.
  const removePidFile = () => {
    try {
      const rec = parsePidRecord(readFileSync(pidFile, 'utf8'));
      if (rec && rec.pid !== child.pid) return;
      rmSync(pidFile, { force: true });
    } catch {
      /* ignore */
    }
  };

  let exited: string | undefined;
  let spawnError: Error | undefined;
  child.once('error', (e) => (spawnError = e));
  child.once('exit', (code, sig) => {
    exited = `exit code ${code ?? sig}`;
    removePidFile();
  });
  let buf = '';
  child.stderr?.on('data', (d: Buffer) => {
    buf += d.toString();
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() ?? '';
    for (const l of lines) if (opts.log && ERRORISH.test(l)) opts.log(l);
  });

  const stop = async (): Promise<void> => {
    removePidFile();
    if (exited !== undefined || spawnError) return;
    await new Promise<void>((done) => {
      child.once('exit', () => done());
      child.kill();
      setTimeout(done, 3000).unref();
    });
  };

  const deadline = Date.now() + 60_000;
  for (;;) {
    if (spawnError) throw new Error(`cannot start ${exe}: ${spawnError.message}`);
    if (exited !== undefined) throw new Error(`whisper server exited before it was ready (${exited})`);
    if (await canConnect(port)) break;
    if (Date.now() > deadline) {
      await stop();
      throw new Error('whisper server did not accept connections within 60 s');
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  const url = `http://127.0.0.1:${port}`;
  return { url, recognizer: new WhisperHttpRecognizer(url), stop };
}
