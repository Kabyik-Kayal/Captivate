import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFileSync, statSync } from 'node:fs';
import type { Duplex } from 'node:stream';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import type { Show } from '../schema.js';
import { isOperator, tokensEqual } from './auth.js';
import { Engine, type StateMessage } from './engine.js';
import { decideStartup, type ResumeMode, type StartupInfo } from './resume.js';
import { LiveFollow } from '../follow/live.js';
import { isFetchablePort } from '../net/ports.js';
import type { Recognizer } from '../follow/recognizer.js';
import { readJsonIfExists, readTimingsIfExists, writeJsonAtomic } from './files.js';

export interface ServerOptions {
  show: Show;
  port?: number;
  host?: string;
  operatorToken?: string;
  /** Where to persist `{ showTitle, cueId, blackout }`. Omit to disable persistence. */
  statePath?: string;
  /** Where to append rehearsal timings. Omit to disable recording. */
  timingsPath?: string;
  /** Whether to resume from the state file (default `auto`: only if saved within 30 minutes). */
  resume?: ResumeMode;
  /** Injected clock (ms). */
  now?: () => number;
  /** Directory holding `operator/`, `shared/` ... Defaults to the repo's `web/`. */
  webRoot?: string;
  /**
   * Live speech-following. Operators stream 16 kHz mono Int16 PCM as binary WebSocket messages
   * and toggle it with `{t:'follow', on}`. Recognised text goes to operator sockets only.
   */
  follow?: { track: string; language: string; recognizer: Recognizer; windowSec?: number; intervalMs?: number };
}

export interface RunningServer {
  port: number;
  host: string;
  engine: Engine;
  /** What startup did with the saved state. */
  startup: StartupInfo;
  clients(): number;
  close(): Promise<void>;
}

const DEFAULT_WEB_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'web');

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

const HEARTBEAT_MS = 15_000;

interface Client {
  operator: boolean;
  alive: boolean;
}

function send(res: ServerResponse, status: number, type: string, body: string | Buffer): void {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(body);
}

/** Parse a single `bytes=` range. Returns [start,end] inclusive, 'invalid' (416), or undefined (ignore header). */
export function parseRange(header: string | undefined, size: number): [number, number] | 'invalid' | undefined {
  if (!header) return undefined;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return undefined; // malformed or multi-range: serve whole file
  let start: number;
  let end: number;
  if (m[1] === '') {
    const n = Number(m[2]);
    if (n === 0) return 'invalid';
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start >= size || start > end) return 'invalid';
  return [start, end];
}

const sendText = (res: ServerResponse, status: number, text: string) =>
  send(res, status, 'text/plain; charset=utf-8', text + '\n');

/** Resolve a URL pathname to a file under root, or undefined. Blocks traversal and dotfiles. */
export function resolveStatic(root: string, pathname: string): string | undefined {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return undefined;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return undefined;
  const parts = decoded.split('/').filter((p) => p !== '');
  if (parts.some((p) => p === '..' || p.startsWith('.'))) return undefined;
  if (parts.length === 0) return undefined;
  let file = resolve(root, ...parts);
  if (file !== root && !file.startsWith(root + sep)) return undefined;
  try {
    if (statSync(file).isDirectory()) {
      if (!decoded.endsWith('/')) return undefined;
      file = join(file, 'index.html');
    }
    return statSync(file).isFile() ? file : undefined;
  } catch {
    return undefined;
  }
}

const sameFile = (a: string, b: string): boolean => {
  const x = resolve(a);
  const y = resolve(b);
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
};

/** True when `file` (as returned by resolveStatic) is the operator console page. */
export function needsOperatorGate(webRoot: string, file: string): boolean {
  return sameFile(file, join(webRoot, 'operator', 'index.html'));
}

function isOperatorRedirect(pathname: string): boolean {
  return process.platform === 'win32' ? pathname.toLowerCase() === '/operator' : pathname === '/operator';
}

/** True when `pathname` (without trailing slash) names a directory under root that has an index.html. */
export function isPageDirectory(root: string, pathname: string): boolean {
  if (pathname.endsWith('/')) return false;
  return resolveStatic(root, pathname + '/') !== undefined;
}

export async function startServer(opts: ServerOptions): Promise<RunningServer> {
  const { show } = opts;
  if (show.cues.length === 0) throw new Error('show has no cues');
  const host = opts.host ?? '0.0.0.0';
  const webRoot = resolve(opts.webRoot ?? DEFAULT_WEB_ROOT);

  const persisted = opts.statePath ? readJsonIfExists(opts.statePath) : undefined;
  const clock = opts.now ?? Date.now;
  const { initial, info: startup } = decideStartup(persisted, show, opts.resume ?? 'auto', clock());

  const sockets = new Map<WebSocket, Client>();

  const broadcast = (msg: unknown) => {
    const text = JSON.stringify(msg);
    for (const ws of sockets.keys()) if (ws.readyState === WebSocket.OPEN) ws.send(text);
  };
  const broadcastClients = () => broadcast({ t: 'clients', n: sockets.size });

  const engine = new Engine({
    show,
    now: opts.now,
    initial,
    timings: opts.timingsPath ? readTimingsIfExists(opts.timingsPath) : undefined,
    onChange: (state: StateMessage, p) => {
      if (opts.statePath) {
        try {
          writeJsonAtomic(opts.statePath, p);
        } catch (e) {
          console.error(`cannot write state file ${opts.statePath}: ${(e as Error).message}`);
        }
      }
      broadcast(state);
    },
    onTimings: (timings) => {
      if (!opts.timingsPath) return;
      try {
        writeJsonAtomic(opts.timingsPath, timings);
      } catch (e) {
        console.error(`cannot write timings file ${opts.timingsPath}: ${(e as Error).message}`);
      }
    },
  });

  const sendOperators = (msg: unknown) => {
    const text = JSON.stringify(msg);
    for (const [ws, c] of sockets) if (c.operator && ws.readyState === WebSocket.OPEN) ws.send(text);
  };
  const live = opts.follow
    ? new LiveFollow(
        {
          show,
          track: opts.follow.track,
          language: opts.follow.language,
          recognizer: opts.follow.recognizer,
          windowSec: opts.follow.windowSec,
          intervalMs: opts.follow.intervalMs,
          now: opts.now,
        },
        {
          current: () => engine.state().cue,
          goto: (cue) => {
            engine.apply({ t: 'goto', cue });
          },
          onStatus: sendOperators,
        },
      )
    : undefined;
  live?.start();

  const flushState = () => {
    if (!opts.statePath) return;
    try {
      writeJsonAtomic(opts.statePath, engine.persisted());
    } catch (e) {
      console.error(`cannot write state file ${opts.statePath}: ${(e as Error).message}`);
    }
  };
  // Make the file exist from the first moment so a crash before any change still resumes.
  flushState();

  const authOf = (req: IncomingMessage, url: URL): boolean =>
    isOperator({
      remoteAddress: req.socket.remoteAddress,
      host: req.headers.host,
      token: url.searchParams.get('token'),
      operatorToken: opts.operatorToken,
    });

  const http: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      return sendText(res, 405, 'method not allowed');
    }
    if (url.pathname === '/health') {
      const s = engine.state();
      return send(
        res,
        200,
        'application/json; charset=utf-8',
        JSON.stringify({ ok: true, clients: sockets.size, cue: s.cue, cueId: s.cueId }),
      );
    }
    if (url.pathname === '/') {
      // A typed `http://<ip>:8080` lands on the audience phone view.
      res.writeHead(302, { Location: '/phone/' + url.search, 'Cache-Control': 'no-store' });
      return res.end();
    }
    const file = resolveStatic(webRoot, url.pathname);
    // Gate by the file actually resolved, so alternate spellings (`//`, case on Windows)
    // cannot reach the console page without operator auth.
    const gated = file !== undefined ? needsOperatorGate(webRoot, file) : isOperatorRedirect(url.pathname);
    if (gated && !authOf(req, url)) {
      return sendText(res, 403, 'operator console is only available from the booth machine');
    }
    if (!file && (isOperatorRedirect(url.pathname) || isPageDirectory(webRoot, url.pathname))) {
      // Directories only resolve with a trailing slash; keep the query (e.g. ?token=, ?lang=).
      res.writeHead(302, { Location: url.pathname + '/' + url.search, 'Cache-Control': 'no-store' });
      return res.end();
    }
    if (!file) return sendText(res, 404, 'not found');
    try {
      const body = readFileSync(file);
      const type = TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream';
      const range = parseRange(req.headers.range, body.length);
      if (range === 'invalid') {
        res.writeHead(416, { 'Content-Range': `bytes */${body.length}`, 'Cache-Control': 'no-store' });
        return res.end();
      }
      if (range) {
        const [a, b] = range;
        res.writeHead(206, {
          'Content-Type': type,
          'Cache-Control': 'no-store',
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${a}-${b}/${body.length}`,
          'Content-Length': b - a + 1,
        });
        return res.end(req.method === 'HEAD' ? undefined : body.subarray(a, b + 1));
      }
      res.writeHead(200, {
        'Content-Type': type,
        'Cache-Control': 'no-store',
        'Accept-Ranges': 'bytes',
        'Content-Length': body.length,
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch {
      sendText(res, 404, 'not found');
    }
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

  http.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      socket.destroy();
      return;
    }
    let operator = authOf(req, url);
    // A web page on another origin must not be able to drive the console just because the
    // operator's browser is on loopback. Token holders are unaffected.
    const origin = req.headers.origin;
    if (operator && origin) {
      let sameHost = false;
      try {
        sameHost = new URL(origin).host === req.headers.host;
      } catch {
        /* malformed origin */
      }
      const presented = url.searchParams.get('token');
      const viaToken = !!opts.operatorToken && presented !== null && tokensEqual(presented, opts.operatorToken);
      if (!sameHost && !viaToken) operator = false;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const client: Client = { operator, alive: true };
      sockets.set(ws, client);
      ws.on('pong', () => (client.alive = true));
      ws.on('error', () => ws.terminate());
      ws.on('close', () => {
        sockets.delete(ws);
        broadcastClients();
      });
      ws.on('message', (data, isBinary) => {
        const reply = (m: unknown) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m));
        const error = (message: string) => reply({ t: 'error', message });
        if (!client.operator) return error('not authorised: this connection is view-only');
        if (isBinary) {
          if (!live) return error('binary messages are not supported');
          const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
          const n = buf.length - (buf.length % 2);
          if (n === 0) return;
          // Copy so the Int16Array is aligned; samples are little-endian.
          const pcm = new Int16Array(n / 2);
          for (let i = 0; i < pcm.length; i++) pcm[i] = buf.readInt16LE(i * 2);
          live.pushAudio(pcm);
          return;
        }
        let msg: unknown;
        try {
          msg = JSON.parse(data.toString());
        } catch {
          return error('malformed JSON');
        }
        const cmd = (msg as { t?: unknown } | null)?.t;
        if (cmd === 'follow') {
          if (!live) return error('speech follow is not configured on this server (start it with --follow)');
          const on = (msg as { on?: unknown }).on;
          if (typeof on !== 'boolean') return error('follow needs boolean "on"');
          live.setEnabled(on);
          reply(live.info());
          return;
        }
        const r = engine.apply(msg);
        if (r.ok && (cmd === 'next' || cmd === 'prev' || cmd === 'goto')) live?.manual();
        if (!r.ok) return error(r.message);
        // No-op (e.g. next at the last cue): tell only the sender the current truth.
        if (!r.changed) reply(engine.state());
      });
      ws.send(JSON.stringify({ t: 'show', show }));
      ws.send(JSON.stringify(engine.state()));
      if (live && client.operator) ws.send(JSON.stringify(live.info()));
      broadcastClients();
    });
  });

  const heartbeat = setInterval(() => {
    for (const [ws, c] of sockets) {
      if (!c.alive) {
        ws.terminate();
        continue;
      }
      c.alive = false;
      ws.ping();
    }
  }, HEARTBEAT_MS);
  heartbeat.unref();

  const listen = (p: number) =>
    new Promise<void>((ok, fail) => {
      http.once('error', fail);
      http.listen(p, host, () => {
        http.off('error', fail);
        ok();
      });
    });
  const boundPort = () => {
    const a = http.address();
    return typeof a === 'object' && a ? a.port : (opts.port ?? 8080);
  };
  await listen(opts.port ?? 8080);
  // An OS-chosen port can be one that browsers and fetch refuse (e.g. 6667): pick again.
  for (let i = 0; opts.port === 0 && !isFetchablePort(boundPort()) && i < 20; i++) {
    await new Promise<void>((ok) => http.close(() => ok()));
    await listen(0);
  }
  const port = boundPort();

  let closing: Promise<void> | undefined;
  const close = () =>
    (closing ??= new Promise<void>((done) => {
      clearInterval(heartbeat);
      live?.stop();
      void Promise.resolve(opts.follow?.recognizer.close?.()).catch(() => undefined);
      flushState();
      for (const ws of sockets.keys()) ws.close(1001, 'server shutting down');
      const force = setTimeout(() => {
        for (const ws of sockets.keys()) ws.terminate();
        http.closeAllConnections();
      }, 500);
      wss.close();
      http.close(() => {
        clearTimeout(force);
        done();
      });
      http.closeIdleConnections();
    }));

  return { port, host, engine, startup, clients: () => sockets.size, close };
}
