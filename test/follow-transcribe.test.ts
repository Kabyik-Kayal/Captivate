import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseCue } from '../src/format/parse-cue.js';
import {
  defaultOutPath,
  ffmpegArgs,
  parseTranscribeArgs,
  pickTrack,
  runTranscribe,
  whisperCliArgs,
  type RunResult,
  type Runner,
  type TranscribeDeps,
} from '../src/follow/transcribe.js';

const show = parseCue(readFileSync('shows/sample.cue.txt', 'utf8')).show;
const fixture = readFileSync('test/fixtures/whisper-sample.json', 'utf8');

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup(opts: { runner?: (cmd: string, args: string[]) => RunResult | void } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'tr-test-'));
  dirs.push(base);
  const input = join(base, 'clip.mp4');
  const cli = join(base, 'whisper-cli.exe');
  const model = join(base, 'ggml-small.bin');
  for (const f of [input, cli, model]) writeFileSync(f, '');
  const calls: { cmd: string; args: string[] }[] = [];
  const run: Runner = async (cmd, args) => {
    calls.push({ cmd, args });
    const custom = opts.runner?.(cmd, args);
    if (custom) return custom;
    if (cmd === cli) {
      const of = args[args.indexOf('-of') + 1]!;
      writeFileSync(of + '.json', fixture);
    }
    return { code: 0, stderr: '' };
  };
  const deps: TranscribeDeps = { run, paths: { root: 'R', cli, model }, tmp: base, threads: 4 };
  const io = { out: '', err: '' };
  return {
    base, input, cli, model, calls, deps, io,
    sink: { out: (s: string) => void (io.out += s), err: (s: string) => void (io.err += s) },
  };
}

describe('transcribe arguments and paths', () => {
  it('parses options and rejects bad ones', () => {
    expect(parseTranscribeArgs(['a.mp4', '-o', 'x.json', '--lang', 'en', '--show', 's.cue.txt', '--track', 'en-IN'])).toEqual({
      input: 'a.mp4', out: 'x.json', lang: 'en', show: 's.cue.txt', track: 'en-IN',
    });
    expect(parseTranscribeArgs([])).toMatch(/missing/);
    expect(parseTranscribeArgs(['a', 'b'])).toMatch(/unexpected/);
    expect(parseTranscribeArgs(['a', '--lang'])).toMatch(/missing --lang/);
    expect(parseTranscribeArgs(['a', '-o', 'x.txt'])).toMatch(/\.json/);
    expect(parseTranscribeArgs(['a', '--track', 'en'])).toMatch(/needs --show/);
  });

  it('defaults the output next to the input', () => {
    expect(defaultOutPath(join('d', 'clip.final.mp4'))).toBe(join('d', 'clip.final') + '.whisper.json');
    expect(defaultOutPath('noext')).toBe('noext.whisper.json');
  });

  it('builds the ffmpeg and whisper-cli command lines', () => {
    expect(ffmpegArgs('in.mp4', 't.wav')).toEqual(['-nostdin', '-y', '-loglevel', 'error', '-i', 'in.mp4', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', 't.wav']);
    expect(whisperCliArgs({ model: 'm.bin', wav: 't.wav', lang: 'bn', out: 'o.whisper.json', threads: 8 })).toEqual([
      '-m', 'm.bin', '-f', 't.wav', '-l', 'bn', '-oj', '-of', 'o.whisper', '-ml', '1', '-sow', '-t', '8',
    ]);
  });

  it('picks the show track from --track, then --lang, then the first locale', () => {
    const l = ['bn-IN', 'en-IN'];
    expect(pickTrack(l, undefined, undefined)).toBe('bn-IN');
    expect(pickTrack(l, undefined, 'en')).toBe('en-IN');
    expect(pickTrack(l, 'bn-IN', 'en')).toBe('bn-IN');
    expect(pickTrack(l, 'fr-FR', undefined)).toBe('');
    expect(pickTrack(l, undefined, 'fr')).toBe('');
  });
});

describe('runTranscribe', () => {
  it('converts, transcribes with the default output and language, and cleans up the temp wav', async () => {
    const t = setup();
    const code = await runTranscribe({ input: t.input }, t.sink, t.deps, () => ({}));
    expect(code).toBe(0);
    expect(t.calls[0]!.cmd).toBe('ffmpeg');
    const wav = t.calls[0]!.args.at(-1)!;
    expect(t.calls[1]!.cmd).toBe(t.cli);
    expect(t.calls[1]!.args).toContain('-f');
    expect(t.calls[1]!.args[t.calls[1]!.args.indexOf('-l') + 1]).toBe('bn');
    expect(t.calls[1]!.args[t.calls[1]!.args.indexOf('-f') + 1]).toBe(wav);
    expect(existsSync(defaultOutPath(t.input))).toBe(true);
    expect(t.io.out).toMatch(/converting/);
    expect(t.io.out).toMatch(/transcribing/);
    expect(t.io.out).toMatch(/\(5 segments\)/);
    expect(existsSync(wav)).toBe(false);
  });

  it('replays against the show on the track matching --lang', async () => {
    const t = setup();
    const code = await runTranscribe({ input: t.input, lang: 'en', show: 's' }, t.sink, t.deps, () => ({ show }));
    expect(code).toBe(0);
    expect(t.calls[1]!.args[t.calls[1]!.args.indexOf('-l') + 1]).toBe('en');
    expect(t.io.out).toMatch(/replaying against s \(en-IN\)/);
    expect(t.io.out).toMatch(/anticipate/);
  });

  it('takes the language from the first show locale when --lang is absent', async () => {
    const t = setup();
    await runTranscribe({ input: t.input, show: 's' }, t.sink, t.deps, () => ({ show }));
    expect(t.calls[1]!.args[t.calls[1]!.args.indexOf('-l') + 1]).toBe('bn');
  });

  it('stops with the show loader code and before any conversion when the show is bad', async () => {
    const t = setup();
    expect(await runTranscribe({ input: t.input, show: 's' }, t.sink, t.deps, () => ({ code: 1 }))).toBe(1);
    expect(t.calls).toHaveLength(0);
  });

  it('exits 2 for an unknown track or a lang no locale matches', async () => {
    const t = setup();
    expect(await runTranscribe({ input: t.input, show: 's', track: 'fr-FR' }, t.sink, t.deps, () => ({ show }))).toBe(2);
    expect(t.io.err).toMatch(/unknown track fr-FR/);
    expect(await runTranscribe({ input: t.input, show: 's', lang: 'fr' }, t.sink, t.deps, () => ({ show }))).toBe(2);
    expect(t.io.err).toMatch(/no show locale matches/);
  });

  it('exits 2 when the input, whisper-cli or the model is missing', async () => {
    const t = setup();
    expect(await runTranscribe({ input: join(t.base, 'nope.mp4') }, t.sink, t.deps, () => ({}))).toBe(2);
    expect(t.io.err).toMatch(/file not found/);
    expect(await runTranscribe({ input: t.input }, t.sink, { ...t.deps, paths: { root: 'R' } }, () => ({}))).toBe(2);
    expect(t.io.err).toMatch(/whisper-cli not found/);
    expect(await runTranscribe({ input: t.input, model: join(t.base, 'gone.bin') }, t.sink, t.deps, () => ({}))).toBe(2);
    expect(t.io.err).toMatch(/whisper model not found/);
    expect(t.calls).toHaveLength(0);
  });

  it('exits 2 with an install hint when ffmpeg is missing', async () => {
    const t = setup({ runner: () => ({ code: null, stderr: '', spawnError: Object.assign(new Error('x'), { code: 'ENOENT' }) }) });
    expect(await runTranscribe({ input: t.input }, t.sink, t.deps, () => ({}))).toBe(2);
    expect(t.io.err).toMatch(/ffmpeg not found on PATH/);
    expect(t.io.err).toMatch(/winget/);
  });

  it('exits 2 with the stderr tail when ffmpeg or whisper-cli fails, and still cleans up', async () => {
    const f = setup({ runner: (cmd) => (cmd === 'ffmpeg' ? { code: 1, stderr: 'bad codec' } : undefined) });
    expect(await runTranscribe({ input: f.input }, f.sink, f.deps, () => ({}))).toBe(2);
    expect(f.io.err).toMatch(/ffmpeg failed.*\n.*bad codec/);

    const w = setup({ runner: (cmd) => (cmd !== 'ffmpeg' ? { code: 3, stderr: 'l1\nmodel load failed' } : undefined) });
    expect(await runTranscribe({ input: w.input }, w.sink, w.deps, () => ({}))).toBe(2);
    expect(w.io.err).toMatch(/whisper-cli failed \(exit 3\)\nl1\nmodel load failed/);
    expect(readdirSync(w.base).some((n) => n.startsWith('captivate-transcribe-'))).toBe(false);
  });

  it('exits 2 when whisper-cli succeeds but writes no usable JSON', async () => {
    const t = setup({ runner: (cmd) => (cmd !== 'ffmpeg' ? { code: 0, stderr: '' } : undefined) });
    // the default runner writes the fixture only for cli calls it handles itself; here it is skipped
    expect(await runTranscribe({ input: t.input }, t.sink, t.deps, () => ({}))).toBe(2);
    expect(t.io.err).toMatch(/did not produce usable output/);
  });
});
