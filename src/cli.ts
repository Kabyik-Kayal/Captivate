import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { checkShow } from './check/index.js';
import type { Diagnostic, SourceMap } from './diagnostics.js';
import { parseCue } from './format/parse-cue.js';
import type { Show } from './schema.js';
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

function loadAndCheck(path: string, source: string, timings?: Timings): Loaded {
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
