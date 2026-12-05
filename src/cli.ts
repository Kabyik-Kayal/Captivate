import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkShow } from './check/index.js';
import type { Diagnostic, SourceMap } from './diagnostics.js';
import { parseCue } from './format/parse-cue.js';
import type { Show } from './schema.js';

const USAGE = `usage:
  captivate compile <in.cue.txt> [-o out.json]
  captivate check <file.cue.txt | file.json>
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

function loadAndCheck(path: string, source: string): Loaded {
  if (path.endsWith('.json')) {
    let data: unknown;
    try {
      data = JSON.parse(source);
    } catch (e) {
      return {
        diagnostics: [{ rule: 'SCHEMA', severity: 'error', message: `invalid JSON: ${(e as Error).message}` }],
      };
    }
    return { show: data as Show, diagnostics: checkShow(data) };
  }
  const parsed = parseCue(source);
  // Parse errors make the show incomplete; report them alone rather than cascading noise.
  if (parsed.diagnostics.length > 0) return { diagnostics: parsed.diagnostics };
  const sourceMap: SourceMap = parsed.sourceMap;
  return { show: parsed.show, diagnostics: checkShow(parsed.show, sourceMap) };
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

export function main(argv: string[], io: Io): number {
  const [command, ...rest] = argv;

  if (command === 'check') {
    if (rest.length !== 1 || rest[0]!.startsWith('-')) {
      io.err(USAGE);
      return 2;
    }
    const path = rest[0]!;
    const source = readInput(path, io);
    if (source === undefined) return 2;
    return report(path, loadAndCheck(path, source).diagnostics, io) ? 1 : 0;
  }

  if (command === 'compile') {
    let input: string | undefined;
    let output: string | undefined;
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i]!;
      if (arg === '-o') {
        output = rest[++i];
        if (output === undefined) {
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
    const source = readInput(input, io);
    if (source === undefined) return 2;
    const { show, diagnostics } = loadAndCheck(input, source);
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2), {
    out: (s) => process.stdout.write(s),
    err: (s) => process.stderr.write(s),
  });
}
