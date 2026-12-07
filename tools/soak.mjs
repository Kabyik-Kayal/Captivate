#!/usr/bin/env node
// Soak / latency tool: N viewer WebSockets against a running `captivate serve`, optionally driven.
//
//   node tools/soak.mjs [--url ws://host:8080/ws] [--clients 20] [--minutes 60 | --seconds 90]
//                       [--drive <seconds>] [--token <t>]
//
// Week-5 acceptance: 20 phones stay in sync for 60 minutes and every update arrives within
// 300 ms of the key press. Exit 0 = pass; 1 = p95 latency over 300 ms, a client out of sync or
// not connected at the end; 2 = usage error.
//
// Latency per viewer = local receive time - `state.ts` (the server's clock at the change). That
// is only meaningful when soak runs on the SAME machine as the server (shared clock). From
// another laptop it needs synced clocks (e.g. both on NTP). The "driver round trip" line needs no
// clock sync at all: the operator connection times its own `next` -> state echo (send->receive)
// and reports it separately; it is a fair upper bound for what a phone on the same Wi-Fi sees.
//
// Without --drive, soak only listens (use it during a real rehearsal and let the operator drive).
// The first state after every (re)connect is a snapshot of an older change, so it counts as a
// message but is excluded from latency.
import { pathToFileURL } from 'node:url';
import { WebSocket } from 'ws';

const P95_LIMIT_MS = 300;
const REPORT_EVERY_MS = 30_000;

/** @typedef {{ url: string, clients: number, durationMs: number, driveMs: number | null, token?: string }} Config */

/**
 * @param {string[]} argv
 * @returns {Config | string}
 */
export function parseArgs(argv) {
  /** @type {Config} */
  const cfg = { url: 'ws://localhost:8080/ws', clients: 20, durationMs: 60 * 60_000, driveMs: null };
  /** @param {string | undefined} v @param {boolean} [allowFraction] */
  const num = (v, allowFraction = false) => {
    const n = Number(v);
    return v !== undefined && v !== '' && Number.isFinite(n) && n > 0 && (allowFraction || Number.isInteger(n)) ? n : undefined;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const v = argv[++i];
    if (arg === '--url' && v) cfg.url = v;
    else if (arg === '--clients') {
      const n = num(v);
      if (n === undefined) return 'bad --clients';
      cfg.clients = n;
    } else if (arg === '--minutes') {
      const n = num(v, true);
      if (n === undefined) return 'bad --minutes';
      cfg.durationMs = n * 60_000;
    } else if (arg === '--seconds') {
      const n = num(v, true);
      if (n === undefined) return 'bad --seconds';
      cfg.durationMs = n * 1000;
    } else if (arg === '--drive') {
      const n = num(v, true);
      if (n === undefined) return 'bad --drive';
      cfg.driveMs = n * 1000;
    } else if (arg === '--token' && v) cfg.token = v;
    else return `unexpected argument ${arg}`;
  }
  try {
    new URL(cfg.url);
  } catch {
    return 'bad --url';
  }
  return cfg;
}

/**
 * @param {number[]} sorted ascending
 * @param {number} p 0..100
 */
export function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return /** @type {number} */ (sorted[idx]);
}

/** @param {number[]} values */
function stats(values) {
  const s = [...values].sort((a, b) => a - b);
  return { n: s.length, p50: percentile(s, 50), p95: percentile(s, 95), max: s.length ? /** @type {number} */ (s[s.length - 1]) : 0 };
}

const f1 = (/** @type {number} */ n) => n.toFixed(1);

/**
 * A reconnecting WebSocket that parses server messages.
 * @param {string} url
 * @param {{ onOpen?: () => void, onMessage: (msg: any) => void, onClose?: () => void }} h
 */
function reconnecting(url, h) {
  /** @type {WebSocket | null} */
  let ws = null;
  let attempt = 0;
  let stopped = false;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  const open = () => {
    if (stopped) return;
    const sock = new WebSocket(url);
    ws = sock;
    sock.on('open', () => {
      attempt = 0;
      h.onOpen?.();
    });
    sock.on('message', (data) => {
      const at = performance.timeOrigin + performance.now();
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      h.onMessage(Object.assign(msg, { _at: at }));
    });
    let lost = false;
    const onLost = () => {
      if (lost) return;
      lost = true;
      h.onClose?.();
      if (stopped) return;
      timer = setTimeout(open, Math.min(5000, 250 * 2 ** attempt++));
    };
    sock.on('close', onLost);
    sock.on('error', () => sock.terminate());
  };
  open();
  return {
    /** @param {object} msg */
    send(msg) {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(msg));
        return true;
      }
      return false;
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      ws?.terminate();
    },
  };
}

/**
 * @param {Config} cfg
 * @param {(line: string) => void} out
 * @param {{ signal?: AbortSignal }} [opts]
 * @returns {Promise<number>} exit code
 */
export async function runSoak(cfg, out, opts = {}) {
  const startedAt = Date.now();
  const viewers = Array.from({ length: cfg.clients }, () => ({
    connected: false,
    opens: 0,
    messages: 0,
    states: 0,
    firstSeq: /** @type {number | null} */ (null),
    lastSeq: -1,
    gotSnapshot: false,
    /** @type {{ stop(): void } | null} */
    conn: null,
  }));
  /** @type {number[]} */
  const latencies = [];
  let latestSeq = -1;

  viewers.forEach((v) => {
    v.conn = reconnecting(cfg.url, {
      onOpen() {
        v.connected = true;
        v.opens++;
        v.gotSnapshot = false;
      },
      onClose() {
        v.connected = false;
      },
      onMessage(msg) {
        v.messages++;
        if (msg.t !== 'state') return;
        v.states++;
        if (typeof msg.seq === 'number') {
          if (v.firstSeq === null) v.firstSeq = msg.seq;
          v.lastSeq = msg.seq;
          latestSeq = Math.max(latestSeq, msg.seq);
        }
        if (v.gotSnapshot && typeof msg.ts === 'number') latencies.push(msg._at - msg.ts);
        v.gotSnapshot = true;
      },
    });
  });

  // Optional driver: one operator connection pressing next, wrapping at the end of the show.
  /** @type {number[]} */
  const roundTrips = [];
  let sent = 0;
  /** @type {ReturnType<typeof setInterval> | undefined} */
  let driveTimer;
  /** @type {{ stop(): void } | null} */
  let driver = null;
  if (cfg.driveMs !== null) {
    const driveUrl = new URL(cfg.url);
    if (cfg.token) driveUrl.searchParams.set('token', cfg.token);
    let cueCount = 0;
    let cue = 0;
    let lastSeq = -1;
    /** @type {number | null} */
    let sentAt = null;
    let driverOpen = false;
    /** @type {{ send(m: object): boolean, stop(): void }} */
    const d = reconnecting(driveUrl.toString(), {
      onOpen() {
        driverOpen = true;
        sentAt = null;
      },
      onClose() {
        driverOpen = false;
      },
      onMessage(msg) {
        if (msg.t === 'show') cueCount = msg.show?.cues?.length ?? 0;
        else if (msg.t === 'state') {
          cue = msg.cue;
          if (typeof msg.seq === 'number') latestSeq = Math.max(latestSeq, msg.seq);
          if (sentAt !== null && msg.seq > lastSeq) {
            roundTrips.push(msg._at - sentAt);
            sentAt = null;
          }
          lastSeq = Math.max(lastSeq, msg.seq);
        } else if (msg.t === 'error') out(`driver error: ${msg.message}`);
      },
    });
    driver = d;
    driveTimer = setInterval(() => {
      if (!driverOpen || sentAt !== null || cueCount === 0) return;
      sentAt = performance.timeOrigin + performance.now();
      const ok = d.send(cue >= cueCount - 1 ? { t: 'goto', cue: 0 } : { t: 'next' });
      if (ok) sent++;
      else sentAt = null;
    }, cfg.driveMs);
  }

  const elapsed = () => {
    const s = Math.round((Date.now() - startedAt) / 1000);
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  };
  const connectedCount = () => viewers.filter((v) => v.connected).length;
  const reconnects = () => viewers.reduce((n, v) => n + Math.max(0, v.opens - 1), 0);
  const line = () => {
    const l = stats(latencies);
    return `[${elapsed()}] connected ${connectedCount()}/${cfg.clients} reconnects ${reconnects()} seq ${latestSeq} latency p50 ${f1(l.p50)} p95 ${f1(l.p95)} max ${f1(l.max)} ms (n=${l.n})`;
  };

  const reporter = setInterval(() => out(line()), REPORT_EVERY_MS);
  await new Promise((done) => {
    const t = setTimeout(done, cfg.durationMs);
    opts.signal?.addEventListener('abort', () => {
      clearTimeout(t);
      done(undefined);
    });
  });
  clearInterval(reporter);
  clearInterval(driveTimer);
  driver?.stop();
  // Let in-flight broadcasts land before judging who is behind.
  await new Promise((r) => setTimeout(r, 500));

  const l = stats(latencies);
  const behind = viewers.filter((v) => v.lastSeq < latestSeq).length;
  const disconnected = cfg.clients - connectedCount();
  const expected = viewers.map((v) => (v.firstSeq === null ? 0 : latestSeq - v.firstSeq + 1));
  const received = viewers.map((v) => v.states);
  const sum = (/** @type {number[]} */ a) => a.reduce((x, y) => x + y, 0);
  const missed = viewers.reduce((n, v, i) => n + Math.max(0, /** @type {number} */ (expected[i]) - v.states), 0);

  out('--- soak summary ---');
  out(`duration ${elapsed()}, url ${cfg.url}`);
  out(`clients connected at end: ${connectedCount()}/${cfg.clients}`);
  out(`reconnects: ${reconnects()}`);
  out(`state messages per client: received avg ${f1(sum(received) / cfg.clients)}, expected avg ${f1(sum(expected) / cfg.clients)} (missed total ${missed}, only possible across reconnects)`);
  out(`viewer latency (receive - state.ts, needs shared clock): p50 ${f1(l.p50)} ms, p95 ${f1(l.p95)} ms, max ${f1(l.max)} ms over ${l.n} messages`);
  if (cfg.driveMs !== null) {
    const r = stats(roundTrips);
    out(`driver round trip (send -> own state echo, no clock sync): p50 ${f1(r.p50)} ms, p95 ${f1(r.p95)} ms, max ${f1(r.max)} ms over ${r.n} of ${sent} commands`);
  }
  out(`clients behind (last seq < ${latestSeq}): ${behind}`);

  viewers.forEach((v) => v.conn?.stop());

  const problems = [];
  if (l.p95 > P95_LIMIT_MS) problems.push(`p95 latency ${f1(l.p95)} ms exceeds ${P95_LIMIT_MS} ms`);
  if (behind > 0) problems.push(`${behind} client(s) out of sync`);
  if (disconnected > 0) problems.push(`${disconnected} client(s) not connected at the end`);
  if (cfg.driveMs !== null && sent === 0) problems.push('driver never sent a command (is the operator connection allowed? use --token)');
  out(problems.length === 0 ? 'RESULT: PASS' : `RESULT: FAIL - ${problems.join('; ')}`);
  return problems.length === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cfg = parseArgs(process.argv.slice(2));
  if (typeof cfg === 'string') {
    console.error(`${cfg}\nusage: node tools/soak.mjs [--url ws://host:8080/ws] [--clients 20] [--minutes 60 | --seconds N] [--drive <seconds>] [--token <t>]`);
    process.exit(2);
  }
  const ac = new AbortController();
  process.once('SIGINT', () => ac.abort());
  runSoak(cfg, (s) => console.log(s), { signal: ac.signal }).then((code) => process.exit(code));
}
