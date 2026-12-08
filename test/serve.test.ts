import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { parseCue } from '../src/format/parse-cue.js';
import { cueFingerprint, emptyTimings } from '../src/timings.js';
import { readTimingsIfExists } from '../src/serve/files.js';
import { Engine } from '../src/serve/engine.js';
import type { Recognizer } from '../src/follow/recognizer.js';
import { needsOperatorGate, resolveStatic, startServer, type RunningServer } from '../src/serve/server.js';

const show = parseCue(readFileSync('shows/sample.cue.txt', 'utf8')).show;

class Client {
  msgs: any[] = [];
  private waiters: (() => void)[] = [];
  constructor(public ws: WebSocket) {
    ws.on('message', (d) => {
      this.msgs.push(JSON.parse(d.toString()));
      this.waiters.splice(0).forEach((w) => w());
    });
  }
  static async connect(url: string, wsOpts?: WebSocket.ClientOptions): Promise<Client> {
    const ws = new WebSocket(url, wsOpts);
    const c = new Client(ws);
    await new Promise<void>((ok, fail) => {
      ws.once('open', ok);
      ws.once('error', fail);
    });
    return c;
  }
  async until(pred: (msgs: any[]) => boolean, ms = 2000): Promise<void> {
    const end = Date.now() + ms;
    while (!pred(this.msgs)) {
      if (Date.now() > end) throw new Error('timeout; got ' + JSON.stringify(this.msgs));
      await new Promise<void>((r) => {
        this.waiters.push(r);
        setTimeout(r, 50);
      });
    }
  }
  of(t: string): any[] {
    return this.msgs.filter((m) => m.t === t);
  }
  last(t: string): any {
    return this.of(t).at(-1);
  }
  send(m: unknown) {
    this.ws.send(typeof m === 'string' ? m : JSON.stringify(m));
  }
  close() {
    this.ws.close();
  }
}

const open: { close(): unknown }[] = [];
afterEach(async () => {
  for (const o of open.splice(0)) await o.close();
});

async function boot(extra: Partial<Parameters<typeof startServer>[0]> = {}): Promise<RunningServer> {
  const s = await startServer({ show, port: 0, host: '127.0.0.1', ...extra });
  open.push(s);
  return s;
}
async function client(s: RunningServer, query = ''): Promise<Client> {
  const c = await Client.connect(`ws://127.0.0.1:${s.port}/ws${query}`);
  open.push(c);
  return c;
}
const lan = Object.values(networkInterfaces())
  .flat()
  .find((a) => a && a.family === 'IPv4' && !a.internal)?.address;
const tmp = () => mkdtempSync(join(tmpdir(), 'serve-'));
const lastIdx = show.cues.length - 1;

describe('server protocol', () => {
  it('sends show then state on connect', async () => {
    const s = await boot();
    const v = await client(s);
    await v.until((m) => m.length >= 3);
    expect(v.msgs[0].t).toBe('show');
    expect(v.msgs[0].show.production.title).toBe(show.production.title);
    expect(v.msgs[1]).toMatchObject({ t: 'state', cue: 0, cueId: show.cues[0]!.id, blackout: false, note: null, rehearsal: false });
    expect(typeof v.msgs[1].seq).toBe('number');
    expect(typeof v.msgs[1].ts).toBe('number');
    expect(v.msgs[2]).toEqual({ t: 'clients', n: 1 });
  });

  it('broadcasts full state with increasing seq to every client', async () => {
    const s = await boot();
    const op = await client(s);
    const other = await client(s);
    await op.until((m) => m.length >= 3);
    await other.until((m) => m.length >= 3);
    op.send({ t: 'next' });
    op.send({ t: 'next' });
    op.send({ t: 'prev' });
    op.send({ t: 'goto', cue: 3 });
    op.send({ t: 'goto', cueId: show.cues[2]!.id });
    op.send({ t: 'blackout' });
    op.send({ t: 'note', text: '[actor laughs]' });
    await other.until((m) => m.filter((x) => x.t === 'state').length >= 8);
    const states = other.of('state');
    const seqs = states.map((x) => x.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(states.slice(1).map((x) => x.cue)).toEqual([1, 2, 1, 3, 2, 2, 2]);
    expect(states.at(-1)).toMatchObject({ cue: 2, cueId: show.cues[2]!.id, blackout: true, note: '[actor laughs]' });
    expect(op.last('state')).toEqual(other.last('state'));
  });

  it('clamps at the first and last cue', async () => {
    const s = await boot();
    const op = await client(s);
    await op.until((m) => m.length >= 3);
    op.send({ t: 'prev' });
    op.send({ t: 'goto', cue: 9999 });
    await op.until((m) => m.at(-1)?.cue === lastIdx);
    op.send({ t: 'next' });
    op.send({ t: 'goto', cue: -5 });
    await op.until((m) => m.at(-1)?.cue === 0);
    expect(s.engine.state().cue).toBe(0);
    // No-op commands do not advance seq.
    const seq = s.engine.state().seq;
    op.send({ t: 'prev' });
    await op.until((m) => m.filter((x) => x.t === 'state').length >= 6);
    expect(s.engine.state().seq).toBe(seq);
  });

  it('clears the note on cue change', async () => {
    const s = await boot();
    const op = await client(s);
    op.send({ t: 'note', text: 'hello' });
    await op.until((m) => m.at(-1)?.note === 'hello');
    op.send({ t: 'next' });
    await op.until((m) => m.at(-1)?.cue === 1);
    expect(op.last('state').note).toBeNull();
    op.send({ t: 'note', text: 'again' });
    op.send({ t: 'note', text: null });
    await op.until((m) => m.at(-1)?.t === 'state' && m.at(-1).note === null && m.filter((x) => x.t === 'state').length >= 5);
  });

  it('answers an unknown or malformed command with an error to the sender only', async () => {
    const s = await boot();
    const op = await client(s);
    const other = await client(s);
    await other.until((m) => m.length >= 3);
    const before = other.msgs.length;
    op.send({ t: 'explode' });
    op.send('not json');
    op.send({ t: 'goto', cueId: 'C9999' });
    op.send({ t: 'rehearsal', on: 'yes' });
    op.send([1]);
    await op.until((m) => m.filter((x) => x.t === 'error').length === 5);
    expect(op.of('error').every((e) => typeof e.message === 'string')).toBe(true);
    await new Promise((r) => setTimeout(r, 100));
    expect(other.msgs.length).toBe(before);
    expect(s.engine.state().seq).toBe(1);
  });

  it('reports client count changes', async () => {
    const s = await boot();
    const a = await client(s);
    const b = await client(s);
    await a.until((m) => m.at(-1)?.t === 'clients' && m.at(-1).n === 2);
    b.close();
    await a.until((m) => m.at(-1)?.t === 'clients' && m.at(-1).n === 1);
  });

  it.skipIf(!lan)('rejects commands from a non-loopback viewer and accepts a token holder', async () => {
    if (!lan) return;
    const s = await boot({ host: '0.0.0.0', operatorToken: 'sekret' });
    const viewer = await Client.connect(`ws://${lan}:${s.port}/ws`);
    open.push(viewer);
    viewer.send({ t: 'next' });
    await viewer.until((m) => m.some((x) => x.t === 'error'));
    expect(s.engine.state().cue).toBe(0);
    const wrong = await Client.connect(`ws://${lan}:${s.port}/ws?token=bad`);
    open.push(wrong);
    wrong.send({ t: 'next' });
    await wrong.until((m) => m.some((x) => x.t === 'error'));
    const op = await Client.connect(`ws://${lan}:${s.port}/ws?token=sekret`);
    open.push(op);
    op.send({ t: 'next' });
    await op.until((m) => m.at(-1)?.cue === 1);
    const page = await fetch(`http://${lan}:${s.port}/operator/`);
    expect(page.status).toBe(403);
    const spellings = ['/operator//', '/operator/index.html', ...(process.platform === 'win32' ? ['/OPERATOR/', '/Operator/Index.html'] : [])];
    for (const p of spellings) {
      expect((await fetch(`http://${lan}:${s.port}${p}`)).status, p).toBe(403);
    }
    expect((await fetch(`http://${lan}:${s.port}/operator`, { redirect: 'manual' })).status).toBe(403);
    expect((await fetch(`http://${lan}:${s.port}/operator/?token=sekret`)).status).toBe(200);
    expect((await fetch(`http://${lan}:${s.port}/operator/?token=bad`)).status).toBe(403);
  });

  it('downgrades a loopback socket sent from a foreign web origin to viewer', async () => {
    const s = await boot();
    const ws = new WebSocket(`ws://127.0.0.1:${s.port}/ws`, { headers: { Origin: 'http://evil.example' } });
    const c = new Client(ws);
    open.push(c);
    await new Promise((r) => ws.once('open', r));
    c.send({ t: 'next' });
    await c.until((m) => m.some((x) => x.t === 'error'));
    expect(s.engine.state().cue).toBe(0);
  });
});

describe('operator page gate', () => {
  const webRoot = join(process.cwd(), 'web');
  it('needsOperatorGate matches only the resolved console page', () => {
    for (const p of ['/operator/', '/operator//', '/operator/index.html', ...(process.platform === 'win32' ? ['/OPERATOR/'] : [])]) {
      const f = resolveStatic(webRoot, p);
      expect(f, p).toBeDefined();
      expect(needsOperatorGate(webRoot, f!), p).toBe(true);
    }
    expect(needsOperatorGate(webRoot, resolveStatic(webRoot, '/operator/operator.js')!)).toBe(false);
    expect(needsOperatorGate(webRoot, resolveStatic(webRoot, '/shared/client.js')!)).toBe(false);
  });

  it('still serves alternate spellings to loopback operators', async () => {
    const s = await boot();
    for (const p of ['/operator//', ...(process.platform === 'win32' ? ['/OPERATOR/'] : [])]) {
      expect((await fetch(`http://127.0.0.1:${s.port}${p}`)).status, p).toBe(200);
    }
  });
});

describe('DNS rebinding', () => {
  const tryNext = async (s: RunningServer, headers: Record<string, string>, query = '') => {
    const ws = new WebSocket(`ws://127.0.0.1:${s.port}/ws${query}`, { headers });
    const c = new Client(ws);
    open.push(c);
    await new Promise((r) => ws.once('open', r));
    c.send({ t: 'next' });
    await c.until((m) => m.some((x) => x.t === 'error' || (x.t === 'state' && x.cue === 1)));
    return c;
  };
  it('treats a loopback socket with a foreign Host as a viewer', async () => {
    const s = await boot();
    const c = await tryNext(s, { Host: 'evil.example:8080' });
    expect(c.of('error')).toHaveLength(1);
    expect(s.engine.state().cue).toBe(0);
    const status = await new Promise<number | undefined>((ok) => {
      const req = httpRequest({ host: '127.0.0.1', port: s.port, path: '/operator/', headers: { Host: 'evil.example' } }, (r) => {
        r.resume();
        ok(r.statusCode);
      });
      req.end();
    });
    expect(status).toBe(403);
  });
  it('accepts a local Host, and a token holder with any Host', async () => {
    const s = await boot({ operatorToken: 'sekret' });
    await tryNext(s, { Host: `localhost:${s.port}` });
    expect(s.engine.state().cue).toBe(1);
    const s2 = await boot({ operatorToken: 'sekret' });
    await tryNext(s2, { Host: 'evil.example:8080' }, '?token=sekret');
    expect(s2.engine.state().cue).toBe(1);
  });
});

describe('server http', () => {
  it('serves /operator/ on loopback with no-store and correct types', async () => {
    const s = await boot();
    const base = `http://127.0.0.1:${s.port}`;
    const page = await fetch(`${base}/operator/`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('text/html');
    expect(page.headers.get('cache-control')).toBe('no-store');
    expect(await page.text()).toContain('operator.js');
    const js = await fetch(`${base}/operator/operator.js`);
    expect(js.headers.get('content-type')).toContain('text/javascript');
    expect((await fetch(`${base}/shared/client.js`)).status).toBe(200);
    expect((await fetch(`${base}/operator/operator.css`)).headers.get('content-type')).toContain('text/css');
    expect((await fetch(`${base}/operator`, { redirect: 'manual' })).status).toBe(302);
  });

  it('serves /projector/ and redirects /projector keeping the query', async () => {
    const s = await boot();
    const base = `http://127.0.0.1:${s.port}`;
    const page = await fetch(`${base}/projector/`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('text/html');
    expect(page.headers.get('cache-control')).toBe('no-store');
    expect(await page.text()).toContain('projector.js');
    expect((await fetch(`${base}/projector/view.js`)).status).toBe(200);
    const r = await fetch(`${base}/projector?lang=en-IN&scale=1.2`, { redirect: 'manual' });
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toBe('/projector/?lang=en-IN&scale=1.2');
    expect((await fetch(`${base}/shared`, { redirect: 'manual' })).status).toBe(404);
    expect((await fetch(`${base}/nope`, { redirect: 'manual' })).status).toBe(404);
  });

  it('redirects / and HEAD / to /phone/ keeping the query', async () => {
    const s = await boot();
    const base = `http://127.0.0.1:${s.port}`;
    const r = await fetch(`${base}/?lang=bn-IN`, { redirect: 'manual' });
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toBe('/phone/?lang=bn-IN');
    const h = await fetch(`${base}/`, { method: 'HEAD', redirect: 'manual' });
    expect(h.status).toBe(302);
    expect(h.headers.get('location')).toBe('/phone/');
  });

  it('serves the phone page and the keep-awake video as video/mp4', async () => {
    const s = await boot();
    const base = `http://127.0.0.1:${s.port}`;
    const page = await fetch(`${base}/phone/`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('viewport-fit=cover');
    expect((await fetch(`${base}/phone`, { redirect: 'manual' })).status).toBe(302);
    const v = await fetch(`${base}/phone/keepawake.mp4`);
    expect(v.headers.get('content-type')).toBe('video/mp4');
    expect((await v.arrayBuffer()).byteLength).toBeLessThan(10_000);
  });

  it('supports single byte ranges on static files', async () => {
    const s = await boot();
    const url = `http://127.0.0.1:${s.port}/shared/client.js`;
    const full = Buffer.from(await (await fetch(url)).arrayBuffer());
    const whole = await fetch(url);
    expect(whole.headers.get('accept-ranges')).toBe('bytes');
    const r = await fetch(url, { headers: { Range: 'bytes=0-9' } });
    expect(r.status).toBe(206);
    expect(r.headers.get('content-range')).toBe(`bytes 0-9/${full.length}`);
    expect(Buffer.from(await r.arrayBuffer()).equals(full.subarray(0, 10))).toBe(true);
    const open = await fetch(url, { headers: { Range: 'bytes=5-' } });
    expect(open.status).toBe(206);
    expect(Buffer.from(await open.arrayBuffer()).equals(full.subarray(5))).toBe(true);
    const suffix = await fetch(url, { headers: { Range: 'bytes=-4' } });
    expect(Buffer.from(await suffix.arrayBuffer()).equals(full.subarray(full.length - 4))).toBe(true);
    expect((await fetch(url, { headers: { Range: `bytes=${full.length + 5}-` } })).status).toBe(416);
    expect((await fetch(url, { headers: { Range: 'bytes=0-1,3-4' } })).status).toBe(200);
  });

  it.skipIf(!lan)('serves the projector to a non-loopback viewer without a token', async () => {
    if (!lan) return;
    const s = await boot({ host: '0.0.0.0', operatorToken: 'sekret' });
    const page = await fetch(`http://${lan}:${s.port}/projector/`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('projector.js');
    const r = await fetch(`http://${lan}:${s.port}/projector?lang=bn`, { redirect: 'manual' });
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toBe('/projector/?lang=bn');
  });

  it('serves /health', async () => {
    const s = await boot();
    const c = await client(s);
    await c.until((m) => m.length >= 3);
    const r = await fetch(`http://127.0.0.1:${s.port}/health`);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(await r.json()).toEqual({ ok: true, clients: 1, cue: 0, cueId: show.cues[0]!.id });
  });

  it('404s unknown paths and refuses traversal', async () => {
    const s = await boot();
    const base = `http://127.0.0.1:${s.port}`;
    for (const p of ['/nope', '/operator/missing.js', '/shared/', '/%2e%2e/package.json', '/operator/..%2f..%2fpackage.json', '/operator/%00']) {
      const r = await fetch(base + p);
      expect(r.status, p).toBe(404);
      expect(r.headers.get('cache-control')).toBe('no-store');
    }
    const raw = await new Promise<string>((ok) => {
      import('node:net').then(({ connect }) => {
        const sock = connect(s.port, '127.0.0.1', () => sock.write('GET /../package.json HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'));
        let buf = '';
        sock.on('data', (d) => (buf += d));
        sock.on('close', () => ok(buf));
      });
    });
    expect(raw.startsWith('HTTP/1.1 404')).toBe(true);
  });
});

describe('persistence', () => {
  it('resumes at the same cue after restart', async () => {
    const dir = tmp();
    const statePath = join(dir, 'x.state.json');
    const a = await startServer({ show, port: 0, host: '127.0.0.1', statePath });
    const op = await Client.connect(`ws://127.0.0.1:${a.port}/ws`);
    op.send({ t: 'goto', cue: 3 });
    op.send({ t: 'blackout' });
    await op.until((m) => m.at(-1)?.blackout === true);
    expect(JSON.parse(readFileSync(statePath, 'utf8'))).toEqual({
      showTitle: show.production.title,
      cueId: show.cues[3]!.id,
      blackout: true,
      savedAt: expect.any(Number),
    });
    op.close();
    await a.close();
    const b = await startServer({ show, port: 0, host: '127.0.0.1', statePath });
    open.push(b);
    const v = await client(b);
    await v.until((m) => m.some((x) => x.t === 'state'));
    expect(v.last('state')).toMatchObject({ cue: 3, cueId: show.cues[3]!.id, blackout: true });
  });

  it('starts at cue 0 for an unknown cueId or a corrupt state file', async () => {
    const dir = tmp();
    const statePath = join(dir, 'y.state.json');
    writeFileSync(statePath, JSON.stringify({ showTitle: 'x', cueId: 'C9999', blackout: true }));
    const s = await boot({ statePath });
    expect(s.engine.state()).toMatchObject({ cue: 0, blackout: false });
    await s.close();
    writeFileSync(statePath, '{oops');
    const s2 = await boot({ statePath });
    expect(s2.engine.state().cue).toBe(0);
  });
});

describe('rehearsal timings', () => {
  it('records elapsed ms per cue only while rehearsal is on, via next', async () => {
    const dir = tmp();
    const timingsPath = join(dir, 'x.timings.json');
    let t = 1000;
    const s = await boot({ timingsPath, now: () => t });
    const op = await client(s);
    await op.until((m) => m.length >= 3);
    const step = async (cmd: object, n: number) => {
      op.send(cmd);
      await op.until((m) => m.filter((x) => x.t === 'state').length >= n);
    };
    // Rehearsal off: nothing recorded.
    t += 5000;
    await step({ t: 'next' }, 2);
    expect(existsSync(timingsPath)).toBe(false);
    // On: cue 1 live from now.
    await step({ t: 'rehearsal', on: true }, 3);
    t += 2500;
    await step({ t: 'next' }, 4); // cue1 -> 2: 2500
    t += 1200;
    await step({ t: 'next' }, 5); // cue2 -> 3: 1200
    t += 6000;
    await step({ t: 'prev' }, 6); // prev: not recorded (and too late to undo a sample)
    t += 400;
    await step({ t: 'goto', cue: 0 }, 7); // goto: not recorded
    t += 3000;
    await step({ t: 'next' }, 8); // cue0 -> 1: 3000
    t += 100;
    await step({ t: 'rehearsal', on: false }, 9);
    t += 9000;
    await step({ t: 'next' }, 10); // off: not recorded
    const cues = show.cues;
    const entry = (i: number, ms: number[]) => ({ fp: cueFingerprint(cues[i]!), ms });
    expect(JSON.parse(readFileSync(timingsPath, 'utf8'))).toEqual({
      version: 2,
      cues: { [cues[1]!.id]: entry(1, [2500]), [cues[2]!.id]: entry(2, [1200]), [cues[0]!.id]: entry(0, [3000]) },
    });
    expect(existsSync(timingsPath + '.tmp')).toBe(false);
  });

  it('appends to an existing timings file', async () => {
    const dir = tmp();
    const timingsPath = join(dir, 'z.timings.json');
    const fp = cueFingerprint(show.cues[0]!);
    writeFileSync(timingsPath, JSON.stringify({ version: 2, cues: { [show.cues[0]!.id]: { fp, ms: [111] } } }));
    let t = 0;
    const s = await boot({ timingsPath, now: () => t });
    s.engine.apply({ t: 'rehearsal', on: true });
    t = 900;
    s.engine.apply({ t: 'next' });
    expect(JSON.parse(readFileSync(timingsPath, 'utf8'))).toEqual({
      version: 2,
      cues: { [show.cues[0]!.id]: { fp, ms: [111, 900] } },
    });
  });
});

describe('rehearsal misfires', () => {
  const setup = () => {
    const calls: number[] = [];
    let t = 0;
    const timings = emptyTimings();
    const engine = new Engine({ show, now: () => t, timings, onTimings: () => calls.push(Object.keys(timings.cues).length) });
    engine.apply({ t: 'rehearsal', on: true });
    return { engine, timings, calls, advance: (ms: number) => (t += ms) };
  };
  const id0 = show.cues[0]!.id;

  it('ignores samples under 500 ms', () => {
    const { engine, timings, calls, advance } = setup();
    advance(499);
    engine.apply({ t: 'next' });
    expect(timings.cues).toEqual({});
    expect(calls).toEqual([]);
    advance(500);
    engine.apply({ t: 'next' });
    expect(timings.cues[show.cues[1]!.id]?.ms).toEqual([500]);
  });

  it('removes the sample again when prev follows within 5 s', () => {
    const { engine, timings, calls, advance } = setup();
    advance(2000);
    engine.apply({ t: 'next' });
    expect(timings.cues[id0]?.ms).toEqual([2000]);
    advance(4999);
    engine.apply({ t: 'prev' });
    expect(timings.cues).toEqual({});
    expect(calls).toEqual([1, 0]);
  });

  it('only pops the misfired sample and keeps earlier ones', () => {
    const { engine, timings, advance } = setup();
    timings.cues[id0] = { fp: cueFingerprint(show.cues[0]!), ms: [1111] };
    advance(2000);
    engine.apply({ t: 'next' });
    advance(100);
    engine.apply({ t: 'prev' });
    expect(timings.cues[id0]?.ms).toEqual([1111]);
  });

  it('keeps the sample when prev comes after 5 s, after goto, or twice', () => {
    const a = setup();
    a.advance(2000);
    a.engine.apply({ t: 'next' });
    a.advance(5000);
    a.engine.apply({ t: 'prev' });
    expect(a.timings.cues[id0]?.ms).toEqual([2000]);
    const b = setup();
    b.advance(2000);
    b.engine.apply({ t: 'next' });
    b.engine.apply({ t: 'goto', cue: 3 });
    b.advance(10);
    b.engine.apply({ t: 'prev' });
    expect(b.timings.cues[id0]?.ms).toEqual([2000]);
    const c = setup();
    c.advance(2000);
    c.engine.apply({ t: 'next' });
    c.advance(600);
    c.engine.apply({ t: 'next' });
    c.engine.apply({ t: 'prev' }); // undoes only the latest
    c.engine.apply({ t: 'prev' }); // nothing further to undo
    expect(c.timings.cues[id0]?.ms).toEqual([2000]);
    expect(c.timings.cues[show.cues[1]!.id]?.ms).toBeUndefined();
  });

  it('does not undo when nothing was recorded', () => {
    const { engine, timings, calls, advance } = setup();
    advance(100);
    engine.apply({ t: 'next' });
    engine.apply({ t: 'prev' });
    expect(timings.cues).toEqual({});
    expect(calls).toEqual([]);
  });
});

describe('rehearsal stopwatch', () => {
  const setup = () => {
    let t = 0;
    const timings = emptyTimings();
    const engine = new Engine({ show, now: () => t, timings });
    engine.apply({ t: 'rehearsal', on: true });
    return { engine, timings, advance: (ms: number) => (t += ms) };
  };

  it('does not count blackout time', () => {
    const { engine, timings, advance } = setup();
    advance(1000);
    engine.apply({ t: 'blackout' });
    advance(30_000);
    engine.apply({ t: 'blackout' });
    advance(2000);
    engine.apply({ t: 'next' });
    expect(timings.cues[show.cues[0]!.id]?.ms).toEqual([3000]);
  });

  it('handles several blackout intervals and a cue change while dark', () => {
    const { engine, timings, advance } = setup();
    advance(700);
    engine.apply({ t: 'blackout' });
    advance(5000);
    engine.apply({ t: 'next' }); // moves on while still dark: only 700 live
    advance(9000); // dark time on cue 1 does not count
    engine.apply({ t: 'blackout' });
    advance(800);
    engine.apply({ t: 'next' });
    expect(timings.cues[show.cues[0]!.id]?.ms).toEqual([700]);
    expect(timings.cues[show.cues[1]!.id]?.ms).toEqual([800]);
  });

  it('records the current cue when rehearsal is switched off', () => {
    const { engine, timings, advance } = setup();
    advance(1500);
    engine.apply({ t: 'rehearsal', on: false });
    expect(timings.cues[show.cues[0]!.id]?.ms).toEqual([1500]);
    advance(5000);
    engine.apply({ t: 'next' });
    expect(timings.cues[show.cues[0]!.id]?.ms).toEqual([1500]);
  });

  it('applies the floor and blackout rules to the final cue sample', () => {
    const a = setup();
    a.advance(499);
    a.engine.apply({ t: 'rehearsal', on: false });
    expect(a.timings.cues).toEqual({});
    const b = setup();
    b.advance(400);
    b.engine.apply({ t: 'blackout' });
    b.advance(60_000);
    b.engine.apply({ t: 'rehearsal', on: false });
    expect(b.timings.cues).toEqual({});
  });
});

describe('readTimingsIfExists', () => {
  it('treats a missing file as empty and throws on a corrupt one', () => {
    const dir = tmp();
    expect(readTimingsIfExists(join(dir, 'none.json'))).toEqual(emptyTimings());
    const tf = join(dir, 'bad.json');
    writeFileSync(tf, '{oops');
    expect(() => readTimingsIfExists(tf)).toThrow(/^cannot read timings file .*bad\.json: .*; fix or move it$/);
    writeFileSync(tf, JSON.stringify({ version: 2, cues: { C0001: { fp: 'zz', ms: [1] } } }));
    expect(() => readTimingsIfExists(tf)).toThrow(/fix or move it/);
  });

  it('startServer refuses a corrupt timings file', async () => {
    const tf = join(tmp(), 'bad.json');
    writeFileSync(tf, 'nope');
    await expect(startServer({ show, port: 0, host: '127.0.0.1', timingsPath: tf })).rejects.toThrow(/cannot read timings file/);
  });
});

describe('timings fingerprints', () => {
  it('resets stored samples for a cue whose text changed before recording', async () => {
    const dir = tmp();
    const timingsPath = join(dir, 'fp.timings.json');
    const id = show.cues[0]!.id;
    writeFileSync(timingsPath, JSON.stringify({ version: 2, cues: { [id]: { fp: 'aaaaaaaaaaaa', ms: [111, 222] } } }));
    let t = 0;
    const s = await boot({ timingsPath, now: () => t });
    s.engine.apply({ t: 'rehearsal', on: true });
    t = 900;
    s.engine.apply({ t: 'next' });
    expect(JSON.parse(readFileSync(timingsPath, 'utf8')).cues[id]).toEqual({ fp: cueFingerprint(show.cues[0]!), ms: [900] });
  });

  it('upgrades a v1 file on first recording, dropping unverifiable samples', async () => {
    const dir = tmp();
    const timingsPath = join(dir, 'v1.timings.json');
    const id = show.cues[0]!.id;
    writeFileSync(timingsPath, JSON.stringify({ [id]: [111] }));
    let t = 0;
    const s = await boot({ timingsPath, now: () => t });
    s.engine.apply({ t: 'rehearsal', on: true });
    t = 700;
    s.engine.apply({ t: 'next' });
    expect(JSON.parse(readFileSync(timingsPath, 'utf8'))).toEqual({
      version: 2,
      cues: { [id]: { fp: cueFingerprint(show.cues[0]!), ms: [700] } },
    });
  });
});

describe('serve command', () => {
  const run = (...a: string[]) =>
    spawnSync(process.execPath, ['--import', 'tsx', 'src/bin.ts', ...a], { encoding: 'utf8' });

  it('refuses a show with checker errors (exit 1) and does not listen', () => {
    const r = run('serve', 'test/fixtures/bad.cue.txt', '--port', '0');
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/ZONE|CAST|TRACKS|CONTRAST/);
  });

  it('exits 2 and leaves a corrupt timings file untouched', () => {
    const dir = tmp();
    const showPath = join(dir, 'sample.cue.txt');
    writeFileSync(showPath, readFileSync('shows/sample.cue.txt', 'utf8'));
    const tf = join(dir, 'sample.timings.json');
    for (const bad of ['{oops', '', JSON.stringify({ C0001: ['x'] }), JSON.stringify([])]) {
      writeFileSync(tf, bad);
      const r = run('serve', showPath, '--port', '0');
      expect(r.status, bad).toBe(2);
      expect(r.stderr).toContain(`cannot read timings file ${tf}:`);
      expect(r.stderr).toContain('; fix or move it');
      expect(readFileSync(tf, 'utf8')).toBe(bad);
    }
  });

  it('exits 2 on usage errors', () => {
    expect(run('serve').status).toBe(2);
    expect(run('serve', 'shows/sample.cue.txt', '--port', 'abc').status).toBe(2);
    expect(run('serve', 'missing.cue.txt').status).toBe(2);
  });
});

describe('speech follow', () => {
  const loudBuf = (sec: number) => {
    const b = Buffer.alloc(Math.round(sec * 16000) * 2);
    for (let i = 0; i < b.length / 2; i++) b.writeInt16LE(i % 2 ? 8000 : -8000, i * 2);
    return b;
  };
  const fake = (text: string) => {
    const calls: number[] = [];
    let closed = false;
    const r: Recognizer = {
      async transcribe(pcm) {
        calls.push(pcm.length);
        return text;
      },
      async close() {
        closed = true;
      },
    };
    return { r, calls, isClosed: () => closed };
  };
  const followOpts = (r: Recognizer) => ({ track: 'en-IN', language: 'en', recognizer: r, windowSec: 2, intervalMs: 50 });

  it('advances the cue from operator audio and keeps recognised text off audience sockets', async () => {
    const f = fake('I did not come to play');
    const s = await boot({ follow: followOpts(f.r) });
    const op = await client(s);
    // A foreign Origin makes a loopback socket view-only.
    const view = await Client.connect(`ws://127.0.0.1:${s.port}/ws`, { headers: { Origin: 'http://evil.example' } });
    open.push(view);
    await op.until((m) => m.some((x) => x.t === 'follow'));
    expect(op.last('follow')).toMatchObject({ on: false, status: 'off' });
    op.send({ t: 'follow', on: true });
    const pump = setInterval(() => op.ws.send(loudBuf(1)), 100);
    try {
      await view.until((m) => m.some((x) => x.t === 'state' && x.cue >= 2), 6000);
      await op.until((m) => m.some((x) => x.t === 'state' && x.cue >= 2));
      await op.until((m) => m.some((x) => x.t === 'follow' && x.heard === 'I did not come to play'));
    } finally {
      clearInterval(pump);
    }
    expect(f.calls.length).toBeGreaterThan(0);
    expect(view.of('follow')).toEqual([]);
    expect(JSON.stringify(view.msgs)).not.toContain('I did not come to play"');
    expect(s.engine.state().cue).toBeGreaterThanOrEqual(2);
  }, 30_000);

  it('rejects binary from non-operators and on servers without follow', async () => {
    const f = fake('');
    const s = await boot({ follow: followOpts(f.r) });
    const view = await Client.connect(`ws://127.0.0.1:${s.port}/ws`, { headers: { Origin: 'http://evil.example' } });
    open.push(view);
    view.ws.send(loudBuf(0.2));
    await view.until((m) => m.some((x) => x.t === 'error'));
    expect(view.last('error').message).toMatch(/view-only/);

    const plain = await boot();
    const op = await client(plain);
    op.ws.send(loudBuf(0.2));
    await op.until((m) => m.some((x) => x.t === 'error'));
    expect(op.last('error').message).toBe('binary messages are not supported');
    op.send({ t: 'follow', on: true });
    await op.until((m) => m.filter((x) => x.t === 'error').length >= 2);
    expect(op.of('error')[1].message).toMatch(/not configured/);
    expect(op.of('follow')).toEqual([]);
  }, 30_000);

  it('manual moves suppress following and the recogniser is closed on shutdown', async () => {
    const f = fake('I did not come to play');
    const s = await boot({ follow: followOpts(f.r) });
    const op = await client(s);
    op.send({ t: 'follow', on: true });
    op.send({ t: 'goto', cue: 1 });
    op.ws.send(loudBuf(1));
    await op.until((m) => m.some((x) => x.t === 'follow' && x.on));
    await new Promise((r) => setTimeout(r, 300));
    expect(s.engine.state().cue).toBe(1);
    await s.close();
    expect(f.isClosed()).toBe(true);
  }, 30_000);

  it('rejects a follow command without a boolean', async () => {
    const f = fake('');
    const s = await boot({ follow: followOpts(f.r) });
    const op = await client(s);
    op.send({ t: 'follow', on: 'yes' });
    await op.until((m) => m.some((x) => x.t === 'error'));
  });
});
