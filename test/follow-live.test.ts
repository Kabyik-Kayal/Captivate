import { afterEach, describe, expect, it } from 'vitest';
import { LiveFollow, type FollowInfo } from '../src/follow/live.js';
import type { Recognizer } from '../src/follow/recognizer.js';
import type { Cue, Show } from '../src/schema.js';

const LINES = [
  'Where did you leave the lamp, Raja, when the guests arrived tonight?',
  'Have you come only to play with light, Nandini, while the river rises?',
  'The river remembers every name that was ever spoken over it.',
  'I did not come to play, and you know it better than anyone here.',
];

function dlg(n: number, text: string): Cue {
  return {
    id: `C${n}`,
    type: 'dialogue',
    speaker: 'RAJA',
    zone: 'CENTER',
    delivery: 'normal',
    durationSec: 3,
    durationSource: 'estimate',
    tracks: { 'en-IN': { lines: [text] } },
  };
}

const show: Show = {
  schemaVersion: '0.1.0',
  production: { title: 'T', locales: ['en-IN'], cast: {} },
  cues: LINES.map((t, i) => dlg(i + 1, t)),
};

// Most of cue 2 but not its ending: a catch-up to cue 2 rather than an anticipated skip.
const PARTIAL = LINES[1]!.slice(0, 46);
const loud = (sec: number, amp = 8000) => Int16Array.from({ length: Math.round(sec * 16000) }, (_, i) => (i % 2 ? amp : -amp));
const quiet = (sec: number) => Int16Array.from({ length: Math.round(sec * 16000) }, (_, i) => (i % 2 ? 20 : -20));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(pred: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error('timeout');
    await sleep(10);
  }
}

class Fake implements Recognizer {
  calls: { pcmLen: number; language: string; prompt?: string }[] = [];
  active = 0;
  maxActive = 0;
  constructor(public reply: () => Promise<string> | string) {}
  async transcribe(pcm: Int16Array, opts: { language: string; prompt?: string }) {
    this.calls.push({ pcmLen: pcm.length, ...opts });
    this.active++;
    this.maxActive = Math.max(this.maxActive, this.active);
    try {
      return await this.reply();
    } finally {
      this.active--;
    }
  }
}

const running: LiveFollow[] = [];
afterEach(() => running.splice(0).forEach((l) => l.stop()));

function setup(rec: Recognizer, startCue = 0) {
  const st = { cue: startCue, gotos: [] as number[], infos: [] as FollowInfo[] };
  const live = new LiveFollow(
    { show, track: 'en-IN', language: 'en', recognizer: rec, intervalMs: 50, windowSec: 3 },
    {
      current: () => st.cue,
      goto: (c) => {
        st.gotos.push(c);
        st.cue = c;
      },
      onStatus: (s) => st.infos.push(s),
    },
  );
  running.push(live);
  live.start();
  return { live, st };
}

describe('LiveFollow', () => {
  it('moves to the cue the transcript matches, with language and a prompt', async () => {
    const rec = new Fake(() => PARTIAL);
    const { live, st } = setup(rec);
    live.setEnabled(true);
    live.pushAudio(loud(2));
    await until(() => st.gotos.length > 0);
    expect(st.gotos[0]).toBe(1);
    expect(rec.calls[0]!.language).toBe('en');
    await until(() => st.infos.some((i) => i.status === 'following' && i.reason === 'catchup'));
    const info = st.infos.find((i) => i.reason === 'catchup')!;
    expect(info.heard).toBe(PARTIAL);
    expect(info.on).toBe(true);
    expect(info.moveConfidence).toBeGreaterThanOrEqual(0.55);
  }, 30_000);

  it('prompts with the lines already spoken', async () => {
    const rec = new Fake(() => '');
    const { live } = setup(rec, 2);
    live.setEnabled(true);
    live.pushAudio(loud(2));
    await until(() => rec.calls.length > 0);
    expect(rec.calls[0]!.prompt).toContain('Where did you leave');
    expect(rec.calls[0]!.prompt).toContain('Have you come only');
    expect(rec.calls[0]!.pcmLen).toBe(32000);
  }, 30_000);

  it('does nothing while disabled', async () => {
    const rec = new Fake(() => LINES[1]!);
    const { live, st } = setup(rec);
    live.pushAudio(loud(2));
    await sleep(300);
    expect(rec.calls.length).toBe(0);
    expect(st.gotos).toEqual([]);
    expect(live.info().status).toBe('off');
  }, 30_000);

  it('never calls the recogniser on silence', async () => {
    const rec = new Fake(() => LINES[1]!);
    const { live } = setup(rec);
    live.setEnabled(true);
    live.pushAudio(quiet(2));
    await sleep(400);
    expect(rec.calls.length).toBe(0);
  }, 30_000);

  it('keeps one request in flight at a time', async () => {
    let release: (() => void) | undefined;
    const rec = new Fake(() => new Promise<string>((r) => (release = () => r(''))));
    const { live } = setup(rec);
    live.setEnabled(true);
    live.pushAudio(loud(2));
    await sleep(400);
    expect(rec.calls.length).toBe(1);
    release!();
    await until(() => rec.calls.length >= 2);
    expect(rec.maxActive).toBe(1);
  }, 30_000);

  it('reports error status and recovers on the next success', async () => {
    let fail = true;
    const rec = new Fake(() => {
      if (fail) throw new Error('boom');
      return LINES[1]!;
    });
    const { live, st } = setup(rec);
    live.setEnabled(true);
    live.pushAudio(loud(2));
    await until(() => st.infos.some((i) => i.status === 'error'));
    expect(st.infos.find((i) => i.status === 'error')!.error).toBe('boom');
    fail = false;
    live.pushAudio(loud(0.1));
    await until(() => st.gotos.length > 0);
    await until(() => st.infos.at(-1)?.status === 'following');
    expect(st.infos.at(-1)!.error).toBeUndefined();
  }, 30_000);

  it('reports no-audio when the stream stops', async () => {
    const rec = new Fake(() => '');
    const { live, st } = setup(rec);
    live.setEnabled(true);
    await until(() => st.infos.some((i) => i.status === 'no-audio'));
  }, 30_000);

  it('manual() suppresses automatic moves', async () => {
    const rec = new Fake(() => PARTIAL);
    const { live, st } = setup(rec);
    live.setEnabled(true);
    live.manual();
    const pump = setInterval(() => live.pushAudio(loud(0.05)), 50);
    try {
      await until(() => rec.calls.length >= 3);
      expect(st.gotos).toEqual([]);
      await until(() => st.gotos.length > 0, 4000);
      expect(st.gotos[0]).toBe(1);
    } finally {
      clearInterval(pump);
    }
  }, 30_000);

  it('limits status messages to about four a second', async () => {
    const rec = new Fake(() => '');
    const { live, st } = setup(rec);
    live.setEnabled(true);
    const t0 = Date.now();
    for (let i = 0; i < 30; i++) {
      live.pushAudio(loud(0.1, 1000 + i * 200));
      await sleep(20);
    }
    const secs = (Date.now() - t0) / 1000;
    expect(st.infos.length).toBeLessThanOrEqual(Math.ceil(secs * 4) + 2);
  }, 30_000);
});
