import { networkInterfaces } from 'node:os';
import type { Io } from '../cli.js';
import type { Diagnostic } from '../diagnostics.js';
import type { Show } from '../schema.js';
import { readTimingsIfExists, siblingPath } from './files.js';
import { describeStartup, type ResumeMode } from './resume.js';
import { phoneUrl } from '../qr.js';
import { startServer } from './server.js';

export interface ServeArgs {
  show: string;
  port: number;
  host: string;
  operatorToken?: string;
  state?: string;
  resume: ResumeMode;
}

export function parseServeArgs(rest: string[]): ServeArgs | string {
  const out: ServeArgs = { show: '', port: 8080, host: '0.0.0.0', resume: 'auto' };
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
    } else if (arg.startsWith('-') || out.show) {
      return `unexpected argument ${arg}`;
    } else {
      out.show = arg;
    }
  }
  if (!out.show) return 'missing show file';
  return out;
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
    });
  } catch (e) {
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

  return new Promise<number>((done) => {
    let stopping = false;
    const stop = (sig: string) => {
      if (stopping) return;
      stopping = true;
      io.out(`\n${sig} received, shutting down\n`);
      server.close().then(() => done(0));
    };
    process.once('SIGINT', () => stop('SIGINT'));
    process.once('SIGTERM', () => stop('SIGTERM'));
  });
}
