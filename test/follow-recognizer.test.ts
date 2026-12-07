import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WhisperHttpRecognizer, encodeWav } from '../src/follow/recognizer.js';
import { whisperSpeedArgs } from '../src/follow/recognizer.js';
import { BLOCKED_PORTS, isFetchablePort } from '../src/net/ports.js';

/** Listen on an OS-chosen port that fetch accepts (never e.g. 6667, which fetch refuses). */
async function listenFetchable(server: Server): Promise<void> {
  for (;;) {
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    if (isFetchablePort((server.address() as AddressInfo).port)) return;
    await new Promise<void>((ok) => server.close(() => ok()));
  }
}

describe('encodeWav', () => {
  it('writes a 16-bit mono RIFF header and little-endian samples', () => {
    const pcm = Int16Array.from([0, 1, -1, 32767, -32768]);
    const w = encodeWav(pcm);
    const v = new DataView(w.buffer);
    const tag = (at: number) => String.fromCharCode(...w.slice(at, at + 4));
    expect(w.length).toBe(44 + 10);
    expect(tag(0)).toBe('RIFF');
    expect(v.getUint32(4, true)).toBe(36 + 10);
    expect(tag(8)).toBe('WAVE');
    expect(tag(12)).toBe('fmt ');
    expect(v.getUint16(20, true)).toBe(1);
    expect(v.getUint16(22, true)).toBe(1);
    expect(v.getUint32(24, true)).toBe(16000);
    expect(v.getUint32(28, true)).toBe(32000);
    expect(v.getUint16(32, true)).toBe(2);
    expect(v.getUint16(34, true)).toBe(16);
    expect(tag(36)).toBe('data');
    expect(v.getUint32(40, true)).toBe(10);
    expect([...pcm].map((_, i) => v.getInt16(44 + i * 2, true))).toEqual([...pcm]);
  });

  it('honours the sample rate', () => {
    const v = new DataView(encodeWav(new Int16Array(4), 8000).buffer);
    expect(v.getUint32(24, true)).toBe(8000);
    expect(v.getUint32(28, true)).toBe(16000);
  });
});

describe('WhisperHttpRecognizer', () => {
  let srv: Server | undefined;
  afterEach(
    () =>
      new Promise<void>((ok) => {
        if (!srv) return ok();
        srv.close(() => ok());
        srv.closeAllConnections();
      }),
  );

  async function serve(handler: (body: Buffer, ct: string, url: string) => [number, string]): Promise<string> {
    srv = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const [status, text] = handler(Buffer.concat(chunks), String(req.headers['content-type']), `${req.method} ${req.url}`);
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(text);
      });
    });
    await listenFetchable(srv!);
    return `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  }

  it('posts multipart fields and returns the text', async () => {
    let seen = '';
    let ct = '';
    let route = '';
    const url = await serve((body, c, r) => {
      seen = body.toString('latin1');
      ct = c;
      route = r;
      return [200, JSON.stringify({ text: '  hello there ' })];
    });
    const text = await new WhisperHttpRecognizer(url + '/').transcribe(new Int16Array(160), { language: 'bn', prompt: 'p r' });
    expect(text).toBe('hello there');
    expect(route).toBe('POST /inference');
    expect(ct).toMatch(/^multipart\/form-data; boundary=/);
    expect(seen).toMatch(/name="file"; filename="[^"]+"/);
    expect(seen).toContain('RIFF');
    expect(seen).toMatch(/name="response_format"\r\n\r\njson/);
    expect(seen).toMatch(/name="temperature"\r\n\r\n0\.0/);
    expect(seen).toMatch(/name="language"\r\n\r\nbn/);
    expect(seen).toMatch(/name="prompt"\r\n\r\np r/);
  });

  it('omits the prompt field when none is given', async () => {
    let seen = '';
    const url = await serve((b) => ((seen = b.toString('latin1')), [200, '{"text":"x"}']));
    await new WhisperHttpRecognizer(url).transcribe(new Int16Array(16), { language: 'en' });
    expect(seen).not.toContain('name="prompt"');
  });

  it('throws on a non-200 status', async () => {
    const url = await serve(() => [503, 'busy']);
    await expect(new WhisperHttpRecognizer(url).transcribe(new Int16Array(16), { language: 'en' })).rejects.toThrow(/503/);
  });

  it('throws on bad JSON and on a missing text field', async () => {
    let reply = 'not json';
    const url = await serve(() => [200, reply]);
    const r = new WhisperHttpRecognizer(url);
    await expect(r.transcribe(new Int16Array(16), { language: 'en' })).rejects.toThrow(/invalid JSON/);
    reply = '{"nope":1}';
    await expect(r.transcribe(new Int16Array(16), { language: 'en' })).rejects.toThrow(/no "text"/);
  });

  it('times out', async () => {
    srv = createServer(() => {
      /* never answers */
    });
    await listenFetchable(srv!);
    const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    await expect(new WhisperHttpRecognizer(url, 100).transcribe(new Int16Array(16), { language: 'en' })).rejects.toThrow(/timed out/);
    srv.closeAllConnections();
  }, 30_000);
});

describe('WhisperHttpRecognizer retry', () => {
  it('retries once when the server drops the connection', async () => {
    let n = 0;
    const s = createServer((req, res) => {
      n++;
      if (n === 1) return req.socket.destroy();
      req.resume();
      req.on('end', () => res.end(JSON.stringify({ text: 'ok' })));
    });
    await listenFetchable(s);
    try {
      const r = new WhisperHttpRecognizer(`http://127.0.0.1:${(s.address() as AddressInfo).port}`);
      expect(await r.transcribe(new Int16Array(160), { language: 'en' })).toBe('ok');
      expect(n).toBe(2);
    } finally {
      s.closeAllConnections();
      await new Promise<void>((ok) => s.close(() => ok()));
    }
  });
});

describe('fetchable ports', () => {
  it('rejects the Fetch bad ports, e.g. the IRC range', () => {
    for (const p of [6665, 6666, 6667, 6668, 6669, 6000, 5060]) expect(isFetchablePort(p)).toBe(false);
    expect(isFetchablePort(8080)).toBe(true);
    expect(BLOCKED_PORTS.size).toBeGreaterThan(70);
  });
});

describe('whisperSpeedArgs', () => {
  it('sizes the audio context to the follow window and decodes greedily', () => {
    expect(whisperSpeedArgs({ threads: 6, windowSec: 6 })).toEqual(['-t', '6', '-ac', '400', '-bs', '1', '-bo', '1', '-nf']);
    expect(whisperSpeedArgs({ threads: 6, windowSec: 30 })).toContain('1500');
    const t = Number(whisperSpeedArgs({})[1]);
    expect(t).toBeGreaterThanOrEqual(4);
    expect(t).toBeLessThanOrEqual(12);
  });
});
