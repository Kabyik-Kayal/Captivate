import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import QRCode from 'qrcode';
import { formatDiagnostic, loadAndCheck } from '../cli.js';
import { phoneUrl } from '../qr.js';
import { readTimingsIfExists } from '../serve/files.js';
import { describeStartup, type ResumeMode } from '../serve/resume.js';
import { lanAddresses } from '../serve/cli.js';
import { startServer, type RunningServer } from '../serve/server.js';

export interface ShowCheck {
  title?: string;
  cues?: number;
  /** Formatted `path:line  RULE  message` lines, errors and warnings. */
  diagnostics: string[];
  ok: boolean;
}

/** Load and check a show file the same way `captivate check` does. */
export function checkShowFile(file: string): ShowCheck {
  let source: string;
  try {
    source = readFileSync(file, 'utf8');
  } catch (e) {
    return { diagnostics: [`cannot read ${file}: ${(e as Error).message}`], ok: false };
  }
  const loaded = loadAndCheck(file, source);
  const diagnostics = loaded.diagnostics.map((d) => formatDiagnostic(file, d));
  const ok = loaded.show !== undefined && !loaded.diagnostics.some((d) => d.severity === 'error');
  return { title: loaded.show?.production.title, cues: loaded.show?.cues.length, diagnostics, ok };
}

export interface SessionOptions {
  file: string;
  /** Directory holding `operator/`, `projector/`, `phone/`, `shared/`. */
  webRoot: string;
  /** Writable directory for the saved cue position and rehearsal timings. */
  stateDir: string;
  port?: number;
  host?: string;
  resume?: ResumeMode;
}

export interface PhoneEntry {
  ip: string;
  url: string;
  /** SVG markup of the QR code for `url`. */
  qr: string;
}

export interface SessionInfo {
  title: string;
  port: number;
  operatorUrl: string;
  projectorUrl: string;
  phones: PhoneEntry[];
  startup: string;
  warnings: string[];
}

export interface Session {
  info: SessionInfo;
  server: RunningServer;
  stop(): Promise<void>;
}

/** `<stateDir>/<show file name without extension>.state.json` (the show file itself may be read-only). */
export function statePaths(stateDir: string, file: string): { statePath: string; timingsPath: string } {
  const stem = basename(file).replace(/(\.cue\.txt|\.txt|\.json)?$/i, '');
  return { statePath: join(stateDir, `${stem}.state.json`), timingsPath: join(stateDir, `${stem}.timings.json`) };
}

/** Check the show and start the showtime server in this process. Throws if the show has errors. */
export async function startSession(opts: SessionOptions): Promise<Session> {
  const source = readFileSync(opts.file, 'utf8');
  const loaded = loadAndCheck(opts.file, source);
  const lines = loaded.diagnostics.map((d) => formatDiagnostic(opts.file, d));
  if (!loaded.show || loaded.diagnostics.some((d) => d.severity === 'error')) {
    throw new Error(`refusing to serve a show with errors\n${lines.join('\n')}`);
  }
  const { statePath, timingsPath } = statePaths(opts.stateDir, opts.file);
  readTimingsIfExists(timingsPath);
  const server = await startServer({
    show: loaded.show,
    port: opts.port ?? 8080,
    host: opts.host ?? '0.0.0.0',
    resume: opts.resume ?? 'auto',
    statePath,
    timingsPath,
    webRoot: opts.webRoot,
  });
  const phones: PhoneEntry[] = [];
  for (const ip of lanAddresses()) {
    const url = phoneUrl(ip, server.port);
    phones.push({ ip, url, qr: await QRCode.toString(url, { type: 'svg', margin: 1 }) });
  }
  const base = `http://localhost:${server.port}`;
  return {
    server,
    stop: () => server.close(),
    info: {
      title: loaded.show.production.title,
      port: server.port,
      operatorUrl: `${base}/operator/`,
      projectorUrl: `${base}/projector/`,
      phones,
      startup: describeStartup(server.startup, server.engine.cueCount),
      warnings: lines,
    },
  };
}
