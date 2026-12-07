import { existsSync, readdirSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import type { Io } from '../cli.js';
import type { Diagnostic } from '../diagnostics.js';
import type { Show } from '../schema.js';
import { readTimingsIfExists, siblingPath } from './files.js';
import { describeStartup, type ResumeMode } from './resume.js';
import { WhisperHttpRecognizer, spawnWhisperServer, type Recognizer } from '../follow/recognizer.js';
import { phoneUrl } from '../qr.js';
import { startServer } from './server.js';

export interface ServeArgs {
  show: string;
  port: number;
  host: string;
  operatorToken?: string;
  state?: string;
  resume: ResumeMode;
  follow: boolean;
  whisperServer?: string;
  whisperModel?: string;
  whisperUrl?: string;
  followTrack?: string;
  followLang?: string;
  followWindow?: number;
}

export function parseServeArgs(rest: string[]): ServeArgs | string {
  const out: ServeArgs = { show: '', port: 8080, host: '0.0.0.0', resume: 'auto', follow: false };
  const need = (i: number) => rest[i];
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (arg === '--port') {
      const v = need(++i);
      if (v === undefined || !/^\d+$/.test(v) || Number(v) > 65535) return 'bad --port';
      out.port = Number(v);
    } else if (arg === '--host') {
      const v = need(++i);
      if (!v) return 'missing --host value';
      out.host = v;
    } else if (arg === '--operator-token') {
      const v = need(++i);
      if (!v) return 'missing --operator-token value';
      out.operatorToken = v;
    } else if (arg === '--fresh' || arg === '--resume') {
      const mode: ResumeMode = arg === '--fresh' ? 'fresh' : 'resume';
      if (out.resume !== 'auto' && out.resume !== mode) return '--fresh and --resume cannot be combined';
      out.resume = mode;
    } else if (arg === '--state') {
      const v = need(++i);
      if (!v) return 'missing --state value';
      out.state = v;
    } else if (arg === '--follow') {
      out.follow = true;
    } else if (arg === '--whisper-server' || arg === '--whisper-model' || arg === '--whisper-url' || arg === '--follow-track' || arg === '--follow-lang') {
      const v = need(++i);
      if (!v || v.startsWith('--')) return `missing ${arg} value`;
      if (arg === '--whisper-server') out.whisperServer = v;
      else if (arg === '--whisper-model') out.whisperModel = v;
      else if (arg === '--whisper-url') {
        if (!/^https?:\/\/[^/\s]+/.test(v)) return '--whisper-url must look like http://host:port';
        out.whisperUrl = v;
      } else if (arg === '--follow-track') out.followTrack = v;
      else out.followLang = v;
    } else if (arg === '--follow-window') {
      const v = need(++i);
      const n = Number(v);
      if (v === undefined || !Number.isFinite(n) || n < 2 || n > 30) return 'bad --follow-window (seconds, 2 to 30)';
      out.followWindow = n;
    } else if (arg.startsWith('-') || out.show) {
      return `unexpected argument ${arg}`;
    } else {
      out.show = arg;
    }
  }
  if (!out.show) return 'missing show file';
  if (!out.follow) {
    for (const [flag, v] of [
      ['--whisper-server', out.whisperServer],
      ['--whisper-model', out.whisperModel],
      ['--whisper-url', out.whisperUrl],
      ['--follow-track', out.followTrack],
      ['--follow-lang', out.followLang],
      ['--follow-window', out.followWindow],
    ] as const) {
      if (v !== undefined) return `${flag} needs --follow`;
    }
  }
  if (out.whisperUrl && (out.whisperServer || out.whisperModel)) {
    return '--whisper-url cannot be combined with --whisper-server or --whisper-model';
  }
  return out;
}

/** First file called `name` under `dir`, searching at most `depth` levels down. */
export function findFile(dir: string, names: string[], depth = 3): string | undefined {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return undefined;
  }
  for (const e of entries) if (e.isFile() && names.includes(e.name.toLowerCase())) return join(dir, e.name);
  if (depth <= 0) return undefined;
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const hit = findFile(join(dir, e.name), names, depth - 1);
    if (hit) return hit;
  }
  return undefined;
}

/** Where `captivate` expects a user-installed whisper.cpp: `%LOCALAPPDATA%\\Captivate\\whisper`. */
export function defaultWhisperPaths(env: NodeJS.ProcessEnv = process.env): { root?: string; exe?: string; model?: string } {
  const base = env.LOCALAPPDATA;
  if (!base) return {};
  const root = join(base, 'Captivate', 'whisper');
  const model = join(root, 'models', 'ggml-small.bin');
  return {
    root,
    exe: findFile(join(root, 'bin'), ['whisper-server.exe', 'whisper-server']),
    model: existsSync(model) ? model : undefined,
  };
}

const VIRTUAL_ADAPTER = /vethernet|virtualbox|vmware|vmnet|hyper-v|wsl|docker|vbox|tailscale|zerotier|loopback/i;

/**
 * Non-internal IPv4 addresses (for phone URLs / QR codes), most likely venue network first:
 * virtual adapters (Hyper-V, WSL, VirtualBox, VPNs) and link-local 169.254.x go last.
 */
export function rankLanAddresses(ifaces: NodeJS.Dict<{ family: string | number; internal: boolean; address: string }[]>): string[] {
  const out: { address: string; rank: number }[] = [];
  for (const [name, addrs] of Object.entries(ifaces)) {
    for (const a of addrs ?? []) {
      if ((a.family !== 'IPv4' && a.family !== 4) || a.internal) continue;
      const rank = (VIRTUAL_ADAPTER.test(name) ? 1 : 0) + (a.address.startsWith('169.254.') ? 2 : 0);
      out.push({ address: a.address, rank });
    }
  }
  return out.sort((x, y) => x.rank - y.rank).map((x) => x.address);
}

export function lanAddresses(): string[] {
  return rankLanAddresses(networkInterfaces());
}

export interface LoadedShow {
  show?: Show;
  diagnostics: Diagnostic[];
}

/**
 * Run the server until SIGINT/SIGTERM. Resolves with the exit code.
 * `load` reads and checks the show file (shared with `check`/`compile`).
 */
export async function runServe(
  rest: string[],
  io: Io,
  usage: string,
  load: (path: string) => LoadedShow | undefined,
  format: (path: string, d: Diagnostic) => string,
): Promise<number> {
  const args = parseServeArgs(rest);
  if (typeof args === 'string') {
    io.err(`${args}\n${usage}`);
    return 2;
  }
  const loaded = load(args.show);
  if (!loaded) return 2;
  for (const d of loaded.diagnostics) io.out(format(args.show, d) + '\n');
  if (!loaded.show || loaded.diagnostics.some((d) => d.severity === 'error')) {
    io.err('refusing to serve a show with errors\n');
    return 1;
  }

  const statePath = args.state ?? siblingPath(args.show, '.state.json');
  const timingsPath = siblingPath(args.show, '.timings.json');
  try {
    readTimingsIfExists(timingsPath);
  } catch (e) {
    io.err(`${(e as Error).message}
`);
    return 2;
  }
  let follow: { track: string; language: string; recognizer: Recognizer; windowSec?: number } | undefined;
  let stopWhisper: (() => Promise<void>) | undefined;
  let followUrl = '';
  if (args.follow) {
    const locales = loaded.show.production.locales;
    const track = args.followTrack ?? locales[0]!;
    if (!locales.includes(track)) {
      io.err(`--follow-track ${track} is not a locale of this show (${locales.join(', ')})\n`);
      return 2;
    }
    const language = args.followLang ?? track.split('-')[0]!;
    let recognizer: Recognizer;
    if (args.whisperUrl) {
      followUrl = args.whisperUrl;
      recognizer = new WhisperHttpRecognizer(followUrl);
    } else {
      const d = defaultWhisperPaths();
      const exe = args.whisperServer ?? d.exe;
      const model = args.whisperModel ?? d.model;
      const how =
        'pass --whisper-server <whisper-server.exe> --whisper-model <ggml-*.bin> to start one, or --whisper-url <http://host:port> to use one that is already running';
      if (!exe || !model) {
        io.err(
          `speech follow needs whisper.cpp: ${!exe ? 'whisper-server.exe' : 'the model'} not found` +
            (d.root ? ` under ${d.root}` : ' (LOCALAPPDATA is not set)') +
            `; ${how}\n`,
        );
        return 2;
      }
      for (const [what, p] of [['whisper server', exe], ['whisper model', model]] as const) {
        if (!existsSync(p)) {
          io.err(`${what} not found: ${p}; ${how}\n`);
          return 2;
        }
      }
      io.out('Starting whisper server (loading the model can take a while)...\n');
      try {
        const w = await spawnWhisperServer(exe, model, { language, windowSec: args.followWindow, log: (l) => io.err(`whisper: ${l}\n`) });
        followUrl = w.url;
        recognizer = w.recognizer;
        stopWhisper = w.stop;
      } catch (e) {
        io.err(`cannot start whisper server: ${(e as Error).message}\n`);
        return 2;
      }
    }
    follow = { track, language, recognizer, windowSec: args.followWindow };
  }
  let server;
  try {
    server = await startServer({
      show: loaded.show,
      port: args.port,
      host: args.host,
      operatorToken: args.operatorToken,
      resume: args.resume,
      statePath,
      timingsPath,
      follow,
    });
  } catch (e) {
    await stopWhisper?.();
    io.err(`cannot start server: ${(e as Error).message}\n`);
    return 2;
  }

  const tokenQ = args.operatorToken ? `?token=${encodeURIComponent(args.operatorToken)}` : '';
  io.out(`Captivate showtime: ${loaded.show.production.title}\n`);
  io.out(`Operator console: http://localhost:${server.port}/operator/\n`);
  io.out(`Projector:        http://localhost:${server.port}/projector/\n`);
  for (const ip of lanAddresses()) {
    io.out(`LAN address:      http://${ip}:${server.port}/` + (tokenQ ? `   (operator: /operator/${tokenQ})` : '') + '\n');
    io.out(`Phone:            ${phoneUrl(ip, server.port)}\n`);
  }
  io.out(`State file: ${statePath}\nTimings file: ${timingsPath}\n`);
  io.out(describeStartup(server.startup, server.engine.cueCount) + '\n');
  if (follow) {
    io.out(`Speech follow: ${follow.track}/${follow.language} via ${followUrl} (press F in the operator console to start)\n`);
  }

  return new Promise<number>((done) => {
    let stopping = false;
    const stop = (sig: string) => {
      if (stopping) return;
      stopping = true;
      io.out(`\n${sig} received, shutting down\n`);
      server
        .close()
        .then(() => stopWhisper?.())
        .then(() => done(0));
    };
    process.once('SIGINT', () => stop('SIGINT'));
    process.once('SIGTERM', () => stop('SIGTERM'));
  });
}
