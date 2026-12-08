import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { checkShow } from './check/index.js';
import type { Diagnostic, SourceMap } from './diagnostics.js';
import { parseCue } from './format/parse-cue.js';
import type { Show } from './schema.js';
import { formatMove, formatSummary, parseWhisper, replay } from './follow/replay.js';
import { parseTranscribeArgs, runTranscribe, systemTranscribeDeps } from './follow/transcribe.js';
import { runQr } from './qr.js';
import { runServe } from './serve/cli.js';
import { timingsReadError } from './serve/files.js';
import { applyTimings, parseTimings, type Timings } from './timings.js';

const USAGE = `usage:
  captivate compile <in.cue.txt> [-o out.json] [--timings file.timings.json]
  captivate check <file.cue.txt | file.json> [--timings file.timings.json]
  captivate qr [show.cue.txt | show.json] [--port 8080] [--ip <addr>] [--ssid <wifi name>] [-o lobby.html]
    (prints the phone URL and a QR code; -o writes a printable lobby card)
  captivate serve <show.cue.txt | show.json> [--port 8080] [--host 0.0.0.0] [--operator-token <t>] [--state <path>] [--resume | --fresh]
    (default: resume only if the saved state is under 30 minutes old; --resume always continues, --fresh starts at cue 1;
     resuming anywhere but cue 1 starts in blackout, press B to bring the captions up)
    [--follow [--whisper-server <exe> --whisper-model <ggml.bin> | --whisper-url <http://host:port>]
     [--follow-track <locale>] [--follow-lang <code>] [--follow-window <sec>]]
    (live speech following: the operator console streams audio (L) and moves the cues by itself (F toggles);
     --whisper-url uses a whisper.cpp whisper-server that is already running, otherwise one is started from
     --whisper-server/--whisper-model, or from %LOCALAPPDATA%\\Captivate\\whisper when those are omitted;
     --follow-track defaults to the first locale, --follow-lang to its language prefix, --follow-window to 6)
  captivate align <show.cue.txt | show.json> <whisper.json> [--track <locale>] [--window 6] [--step 1]
    (offline replay of a whisper.cpp -oj transcript against the show; prints each automatic cue move and a summary;
     --track defaults to the first locale, --window and --step are in seconds)
  captivate transcribe <audio-or-video file> [-o out.json] [--lang bn] [--model <ggml.bin>] [--whisper-cli <exe>] [--show show.cue.txt [--track <locale>]]
    (converts with ffmpeg and runs whisper-cli with word-level timing; -o defaults to <input>.whisper.json;
     --lang defaults to the language of the show track (first locale), else bn; with --show it then replays the
     recording against the show like align, so you can tell whether following would work; --track defaults to
     the show locale matching --lang; whisper-cli and the model default to %LOCALAPPDATA%\\Captivate\\whisper)
`;

export interface Io {
  out: (s: string) => void;
  err: (s: string) => void;
}

export function formatDiagnostic(path: string, d: Diagnostic): string {
  const where = d.line !== undefined ? `${path}:${d.line}` : path;
  const prefix = d.severity === 'warn' ? 'warn: ' : '';
  return `${where}  ${d.rule}  ${prefix}${d.message}`;
}

interface Loaded {
  show?: Show;
  diagnostics: Diagnostic[];
}

function isJsonPath(path: string): boolean {
  return path.toLowerCase().endsWith('.json');
}

export function loadAndCheck(path: string, source: string, timings?: Timings): Loaded {
  if (isJsonPath(path)) {
    let data: unknown;
    try {
      data = JSON.parse(source);
    } catch (e) {
      return {
        diagnostics: [{ rule: 'SCHEMA', severity: 'error', message: `invalid JSON: ${(e as Error).message}` }],
      };
    }
    const first = checkShow(data);
    if (!timings || first.some((d) => d.severity === 'error')) return { show: data as Show, diagnostics: first };
    const applied = applyTimings(data as Show, timings);
    return { show: applied.show, diagnostics: [...applied.diagnostics, ...checkShow(applied.show)] };
  }
  const parsed = parseCue(source);
  // Parse errors make the show incomplete; report them alone rather than cascading noise.
  if (parsed.diagnostics.length > 0) return { diagnostics: parsed.diagnostics };
  const sourceMap: SourceMap = parsed.sourceMap;
  const applied = timings ? applyTimings(parsed.show, timings) : { show: parsed.show, diagnostics: [] };
  const timingDiags = applied.diagnostics.map((d) =>
    d.cueId !== undefined && sourceMap.cues[d.cueId] !== undefined ? { ...d, line: sourceMap.cues[d.cueId] } : d,
  );
  return { show: applied.show, diagnostics: [...timingDiags, ...checkShow(applied.show, sourceMap)] };
}

function report(path: string, diagnostics: Diagnostic[], io: Io): boolean {
  for (const d of diagnostics) io.out(formatDiagnostic(path, d) + '\n');
  return diagnostics.some((d) => d.severity === 'error');
}

function readInput(path: string, io: Io): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch (e) {
    io.err(`cannot read ${path}: ${(e as Error).message}\n`);
    return undefined;
  }
}

function loadTimings(path: string, io: Io): Timings | undefined {
  const source = readInput(path, io);
  if (source === undefined) return undefined;
  try {
    return parseTimings(JSON.parse(source));
  } catch (e) {
    io.err(`${timingsReadError(path, e).message}
`);
    return undefined;
  }
}

export function main(argv: string[], io: Io): number | Promise<number> {
  const [command, ...rest] = argv;

  if (command === 'serve') {
    return runServe(
      rest,
      io,
      USAGE,
      (path) => {
        const source = readInput(path, io);
        return source === undefined ? undefined : loadAndCheck(path, source);
      },
      formatDiagnostic,
    );
  }

  if (command === 'qr') {
    return runQr(
      rest,
      io,
      USAGE,
      (path) => {
        const source = readInput(path, io);
        return source === undefined ? undefined : loadAndCheck(path, source);
      },
      formatDiagnostic,
    );
  }

  if (command === 'align') return runAlign(rest, io);

  if (command === 'transcribe') {
    const args = parseTranscribeArgs(rest);
    if (typeof args === 'string') {
      io.err(`${args}\n${USAGE}`);
      return 2;
    }
    return runTranscribe(args, io, systemTranscribeDeps(), (path) => {
      const source = readInput(path, io);
      if (source === undefined) return { code: 2 };
      const { show, diagnostics } = loadAndCheck(path, source);
      if (report(path, diagnostics, io) || !show) return { code: 1 };
      return { show };
    });
  }

  if (command === 'check') {
    let path: string | undefined;
    let timingsPath: string | undefined;
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i]!;
      if (arg === '--timings') {
        timingsPath = rest[++i];
        if (timingsPath === undefined) {
          io.err(USAGE);
          return 2;
        }
      } else if (arg.startsWith('-') || path !== undefined) {
        io.err(USAGE);
        return 2;
      } else {
        path = arg;
      }
    }
    if (path === undefined) {
      io.err(USAGE);
      return 2;
    }
    const source = readInput(path, io);
    if (source === undefined) return 2;
    let timings: Timings | undefined;
    if (timingsPath !== undefined) {
      timings = loadTimings(timingsPath, io);
      if (!timings) return 2;
    }
    return report(path, loadAndCheck(path, source, timings).diagnostics, io) ? 1 : 0;
  }

  if (command === 'compile') {
    let input: string | undefined;
    let output: string | undefined;
    let timingsPath: string | undefined;
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i]!;
      if (arg === '-o') {
        output = rest[++i];
        if (output === undefined) {
          io.err(USAGE);
          return 2;
        }
      } else if (arg === '--timings') {
        timingsPath = rest[++i];
        if (timingsPath === undefined) {
          io.err(USAGE);
          return 2;
        }
      } else if (arg.startsWith('-') || input !== undefined) {
        io.err(USAGE);
        return 2;
      } else {
        input = arg;
      }
    }
    if (input === undefined) {
      io.err(USAGE);
      return 2;
    }
    if (isJsonPath(input)) {
      io.err('compile takes a .cue.txt file; use check for .json\n');
      return 2;
    }
    const source = readInput(input, io);
    if (source === undefined) return 2;
    let timings: Timings | undefined;
    if (timingsPath !== undefined) {
      timings = loadTimings(timingsPath, io);
      if (!timings) return 2;
    }
    const { show, diagnostics } = loadAndCheck(input, source, timings);
    if (report(input, diagnostics, io) || !show) return 1;
    const target = output ?? input.replace(/(\.cue\.txt|\.txt)?$/, '.json');
    try {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, JSON.stringify(show, null, 2) + '\n', 'utf8');
    } catch (e) {
      io.err(`cannot write ${target}: ${(e as Error).message}\n`);
      return 2;
    }
    io.out(`wrote ${target}\n`);
    return 0;
  }

  io.err(USAGE);
  return 2;
}

function runAlign(args: string[], io: Io): number {
  const pos: string[] = [];
  let track: string | undefined;
  let window = 6;
  let step = 1;
  const num = (v: string | undefined): number | undefined => {
    const n = v === undefined ? NaN : Number(v);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--track') {
      track = args[++i];
      if (track === undefined || track.startsWith('-')) {
        io.err(USAGE);
        return 2;
      }
    } else if (arg === '--window' || arg === '--step') {
      const n = num(args[++i]);
      if (n === undefined) {
        io.err(USAGE);
        return 2;
      }
      if (arg === '--window') window = n;
      else step = n;
    } else if (arg.startsWith('-')) {
      io.err(USAGE);
      return 2;
    } else {
      pos.push(arg);
    }
  }
  if (pos.length !== 2) {
    io.err(USAGE);
    return 2;
  }
  const [showPath, whisperPath] = pos as [string, string];
  const source = readInput(showPath, io);
  if (source === undefined) return 2;
  const whisperSource = readInput(whisperPath, io);
  if (whisperSource === undefined) return 2;
  let segments;
  try {
    segments = parseWhisper(JSON.parse(whisperSource));
  } catch (e) {
    io.err(`cannot use ${whisperPath}: ${(e as Error).message}\n`);
    return 2;
  }
  const { show, diagnostics } = loadAndCheck(showPath, source);
  if (report(showPath, diagnostics, io) || !show) return 1;
  const locale = track ?? show.production.locales[0]!;
  if (!show.production.locales.includes(locale)) {
    io.err(`unknown track ${locale}; show locales: ${show.production.locales.join(', ')}\n`);
    return 2;
  }
  const result = replay(show, segments, { track: locale, window, step });
  for (const m of result.moves) io.out(formatMove(show, m, locale) + '\n');
  io.out(formatSummary(show, result));
  return 0;
}
