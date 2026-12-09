import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import type { Io } from '../cli.js';
import type { Show } from '../schema.js';
import { formatMove, formatSummary, parseWhisper, replay } from './replay.js';
import { defaultWhisperPaths, type WhisperPaths } from './whisper-paths.js';

export interface TranscribeArgs {
  input: string;
  out?: string;
  lang?: string;
  model?: string;
  whisperCli?: string;
  show?: string;
  track?: string;
}

export function parseTranscribeArgs(rest: string[]): TranscribeArgs | string {
  const out: TranscribeArgs = { input: '' };
  const keys: Record<string, keyof TranscribeArgs> = {
    '-o': 'out',
    '--lang': 'lang',
    '--model': 'model',
    '--whisper-cli': 'whisperCli',
    '--show': 'show',
    '--track': 'track',
  };
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    const key = keys[arg];
    if (key) {
      const v = rest[++i];
      if (!v || (v.startsWith('-') && v.length > 1)) return `missing ${arg} value`;
      out[key] = v;
    } else if (arg.startsWith('-') || out.input) {
      return `unexpected argument ${arg}`;
    } else {
      out.input = arg;
    }
  }
  if (!out.input) return 'missing audio or video file';
  if (out.out && !out.out.toLowerCase().endsWith('.json')) return '-o must end in .json';
  if (out.track && !out.show) return '--track needs --show';
  return out;
}

/** Same folder and name as the input, with the extension replaced by `.whisper.json`. */
export function defaultOutPath(input: string): string {
  const ext = extname(input);
  return (ext ? input.slice(0, -ext.length) : input) + '.whisper.json';
}

export function ffmpegArgs(input: string, wav: string): string[] {
  return ['-nostdin', '-y', '-loglevel', 'error', '-i', input, '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav];
}

export function whisperCliArgs(o: { model: string; wav: string; lang: string; out: string; threads: number }): string[] {
  const base = o.out.replace(/\.json$/i, '');
  return ['-m', o.model, '-f', o.wav, '-l', o.lang, '-oj', '-of', base, '-ml', '1', '-sow', '-t', String(o.threads)];
}

export interface RunResult {
  code: number | null;
  stderr: string;
  /** Set when the program could not be started at all (e.g. ENOENT). */
  spawnError?: NodeJS.ErrnoException;
}

export type Runner = (cmd: string, args: string[]) => Promise<RunResult>;

/** Run a program, collecting the tail of its stderr; stdout is discarded. */
export const systemRunner: Runner = (cmd, args) =>
  new Promise((ok) => {
    let stderr = '';
    let settled = false;
    const done = (r: RunResult) => {
      if (!settled) {
        settled = true;
        ok(r);
      }
    };
    const child = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    child.stderr?.on('data', (d: Buffer) => {
      stderr = (stderr + d.toString()).slice(-4000);
    });
    child.once('error', (e) => done({ code: null, stderr, spawnError: e as NodeJS.ErrnoException }));
    child.once('close', (code) => done({ code, stderr }));
  });

export interface TranscribeDeps {
  run: Runner;
  paths: WhisperPaths;
  tmp: string;
  threads: number;
}

export const systemTranscribeDeps = (): TranscribeDeps => ({
  run: systemRunner,
  paths: defaultWhisperPaths(),
  tmp: tmpdir(),
  threads: Math.max(4, Math.min(12, availableParallelism() - 2)),
});

export interface LoadedForTranscribe {
  show?: Show;
  /** Exit code to stop with when the show could not be used (already reported). */
  code?: number;
}

/** Pick the locale to replay: explicit track, else the one matching `lang`, else the first. */
export function pickTrack(locales: string[], track: string | undefined, lang: string | undefined): string {
  if (track) return locales.includes(track) ? track : '';
  if (lang) return locales.find((l) => l.split('-')[0]!.toLowerCase() === lang.toLowerCase()) ?? '';
  return locales[0]!;
}

const tail = (s: string, n = 12): string => s.trim().split(/\r?\n/).slice(-n).join('\n');

export async function runTranscribe(
  args: TranscribeArgs,
  io: Io,
  deps: TranscribeDeps,
  loadShow: (path: string) => LoadedForTranscribe,
): Promise<number> {
  if (!existsSync(args.input)) {
    io.err(`cannot read ${args.input}: file not found\n`);
    return 2;
  }
  const cli = args.whisperCli ?? deps.paths.cli;
  const model = args.model ?? deps.paths.model;
  const hint = `pass --whisper-cli <whisper-cli.exe> --model <ggml-*.bin>, or install whisper.cpp under ${deps.paths.root ?? '%LOCALAPPDATA%\\Captivate\\whisper'} (see README, Speech following)`;
  if (!cli || !model) {
    io.err(`whisper ${!cli ? 'whisper-cli' : 'model'} not found; ${hint}\n`);
    return 2;
  }
  for (const [what, p] of [['whisper-cli', cli], ['whisper model', model]] as const) {
    if (!existsSync(p)) {
      io.err(`${what} not found: ${p}; ${hint}\n`);
      return 2;
    }
  }

  // Load the show first: it fixes the language and a broken show should fail before minutes of work.
  let show: Show | undefined;
  let track: string | undefined;
  if (args.show) {
    const loaded = loadShow(args.show);
    if (!loaded.show) return loaded.code ?? 2;
    show = loaded.show;
    const locales = show.production.locales;
    track = pickTrack(locales, args.track, args.lang);
    if (!track) {
      io.err(
        args.track
          ? `unknown track ${args.track}; show locales: ${locales.join(', ')}\n`
          : `no show locale matches --lang ${args.lang}; show locales: ${locales.join(', ')} (use --track)\n`,
      );
      return 2;
    }
  }
  const lang = args.lang ?? (track ? track.split('-')[0]! : 'bn');
  const out = args.out ?? defaultOutPath(args.input);

  const dir = mkdtempSync(join(deps.tmp, 'captivate-transcribe-'));
  const wav = join(dir, 'audio.wav');
  try {
    io.out(`converting ${basename(args.input)}...\n`);
    const conv = await deps.run(deps.paths.ffmpeg ?? 'ffmpeg', ffmpegArgs(args.input, wav));
    if (conv.spawnError) {
      io.err(
        conv.spawnError.code === 'ENOENT'
          ? 'ffmpeg not found on PATH; install it (for example "winget install Gyan.FFmpeg") and open a new terminal\n'
          : `cannot run ffmpeg: ${conv.spawnError.message}\n`,
      );
      return 2;
    }
    if (conv.code !== 0) {
      io.err(`ffmpeg failed (exit ${conv.code}) converting ${args.input}\n${tail(conv.stderr)}\n`);
      return 2;
    }

    io.out('transcribing... (this takes about as long as the audio on a fast CPU)\n');
    const res = await deps.run(cli, whisperCliArgs({ model, wav, lang, out, threads: deps.threads }));
    if (res.spawnError) {
      io.err(`cannot run ${cli}: ${res.spawnError.message}\n`);
      return 2;
    }
    if (res.code !== 0) {
      io.err(`whisper-cli failed (exit ${res.code})\n${tail(res.stderr)}\n`);
      return 2;
    }
    let segments;
    try {
      segments = parseWhisper(JSON.parse(readFileSync(out, 'utf8')));
    } catch (e) {
      io.err(`whisper-cli did not produce usable output at ${out}: ${(e as Error).message}\n${tail(res.stderr)}\n`);
      return 2;
    }
    io.out(`wrote ${out} (${segments.length} segments)\n`);

    if (show && track) {
      io.out(`\nreplaying against ${args.show} (${track})\n`);
      const result = replay(show, segments, { track, window: 6, step: 1 });
      for (const m of result.moves) io.out(formatMove(show, m, track) + '\n');
      io.out(formatSummary(show, result));
    }
    return 0;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
