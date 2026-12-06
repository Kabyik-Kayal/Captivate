// Logic for `npm run author` (entry point: tools/author.mjs).
// Extracts text from a raw play script and asks headless Claude Code to compile it to shows/<name>.cue.txt.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, delimiter, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const USAGE = 'usage: author <script-path> [--name <show>]\n';
const TEXT_EXTS = new Set(['.txt', '.md', '.fountain']);
const ALLOWED_TOOLS = 'Read,Write,Edit,Bash(npx tsx src/bin.ts check:*),Bash(npm run check:*)';

export const root = process.env.CAPTIVATE_ROOT
  ? resolve(process.env.CAPTIVATE_ROOT)
  : resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** @param {string} s */
export function slugify(s) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'show';
}

/**
 * @param {string[]} argv
 * @returns {{ error: string } | { error: null, path: string, show: string }}
 */
export function parseArgs(argv) {
  let path;
  let name;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? '';
    if (a === '--name') {
      name = argv[++i];
      if (!name) return { error: '--name needs a value' };
    } else if (a.startsWith('--name=')) {
      name = a.slice(7);
    } else if (a.startsWith('-')) {
      return { error: `unknown option ${a}` };
    } else if (path === undefined) {
      path = a;
    } else {
      return { error: `unexpected argument ${a}` };
    }
  }
  if (!path) return { error: 'missing script path' };
  const show = slugify(name ?? basename(path, extname(path)));
  return { error: null, path, show };
}

/**
 * Extract text from the source. Returns { kind: 'text', textPath } or { kind: 'pdf', sourcePath }.
 * @param {string} srcPath
 * @param {string} show
 * @param {string} [rootDir]
 * @returns {Promise<{ kind: 'text', textPath: string } | { kind: 'pdf', sourcePath: string }>}
 */
export async function extract(srcPath, show, rootDir = root) {
  const ext = extname(srcPath).toLowerCase();
  if (ext === '.pdf') return { kind: 'pdf', sourcePath: resolve(srcPath) };
  let text;
  if (ext === '.docx') {
    const mammoth = (await import('mammoth')).default;
    text = (await mammoth.extractRawText({ path: srcPath })).value;
  } else if (TEXT_EXTS.has(ext)) {
    text = readFileSync(srcPath, 'utf8');
  } else {
    throw new Error(`unsupported file type "${ext}" (use .docx, .txt, .md, .fountain or .pdf)`);
  }
  const textPath = join(rootDir, 'scripts', `${show}.txt`);
  // The source already is the extraction target: use it as is.
  if (resolve(srcPath) === resolve(textPath)) return { kind: 'text', textPath };
  // Never overwrite a different raw script (identical content is a harmless re-run).
  if (existsSync(textPath) && readFileSync(textPath, 'utf8') !== text) {
    throw new Error(`scripts/${show}.txt already exists; pass --name to choose another show name`);
  }
  mkdirSync(dirname(textPath), { recursive: true });
  writeFileSync(textPath, text, 'utf8');
  return { kind: 'text', textPath };
}

/** Find a claude executable on PATH. On Windows only PATHEXT extensions count (the extensionless npm shim is an sh script). */
/**
 * @param {NodeJS.ProcessEnv} [env]
 * @param {NodeJS.Platform} [platform]
 */
export function findClaude(env = process.env, platform = process.platform) {
  const pathVar = env.PATH ?? env.Path ?? '';
  const exts =
    platform === 'win32'
      ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map((e) => e.toLowerCase())
      : [''];
  for (const dir of pathVar.split(delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const p = join(dir, `claude${ext}`);
      try {
        if (statSync(p).isFile()) return p;
      } catch {
        // keep looking
      }
    }
  }
  return undefined;
}

/**
 * @param {string} show
 * @param {{ kind: 'text', textPath: string } | { kind: 'pdf', sourcePath: string }} source
 */
export function buildPrompt(show, source) {
  const where =
    source.kind === 'pdf'
      ? `the PDF at ${source.sourcePath} (read it directly with the Read tool)`
      : `the extracted text in ${source.textPath}`;
  return (
    `Compile the raw play script in ${where} into shows/${show}.cue.txt. ` +
    `Work in two passes: first act as the script-parser subagent (.claude/agents/script-parser.md) to write the draft cue script, ` +
    `then act as the caption-editor subagent (.claude/agents/caption-editor.md) to fix every checker diagnostic. ` +
    `Follow CLAUDE.md exactly: never invent or paraphrase source-language dialogue, write translations only as draft tracks, ` +
    `log unknowns to review_flags.md. ` +
    `Finish only when \`npm run check -- shows/${show}.cue.txt\` exits 0.`
  );
}

/**
 * @param {string} claudePath
 * @param {string} prompt
 * @param {NodeJS.ProcessEnv} env
 */
function runClaude(claudePath, prompt, env) {
  const args = ['-p', prompt, '--permission-mode', 'acceptEdits', '--allowedTools', ALLOWED_TOOLS];
  /** @type {import('node:child_process').SpawnSyncOptions} */
  const opts = { cwd: root, env, stdio: 'inherit' };
  if (/\.(cmd|bat)$/i.test(claudePath)) {
    // Node cannot spawn .cmd directly on Windows; go through the shell with quoted args.
    /** @param {string} s */
    const q = (s) => `"${s.replace(/"/g, '\\"')}"`;
    return spawnSync([q(claudePath), ...args.map(q)].join(' '), { ...opts, shell: true });
  }
  return spawnSync(claudePath, args, opts);
}

/**
 * Cheap fingerprint of a file (mtime plus content hash), or undefined when it does not exist.
 * Content is included because copies can preserve the source mtime.
 * @param {string} p
 */
function fingerprint(p) {
  try {
    const hash = createHash('sha256').update(readFileSync(p)).digest('hex');
    return `${statSync(p).mtimeMs}:${hash}`;
  } catch {
    return undefined;
  }
}

/** @param {string[]} argv */
export async function main(argv) {
  const parsed = parseArgs(argv);
  if (parsed.error !== null) {
    process.stderr.write(`${parsed.error}\n${USAGE}`);
    return 2;
  }
  const { path, show } = parsed;
  if (!existsSync(path)) {
    process.stderr.write(`cannot read ${path}: file not found\n`);
    return 2;
  }

  let source;
  try {
    source = await extract(path, show);
  } catch (e) {
    process.stderr.write(`cannot extract ${path}: ${e instanceof Error ? e.message : String(e)}\n`);
    return 2;
  }
  const input = source.kind === 'pdf' ? source.sourcePath : source.textPath;
  process.stdout.write(
    source.kind === 'pdf' ? `PDF will be read directly: ${input}\n` : `Extracted text: ${input}\n`,
  );

  const out = `shows/${show}.cue.txt`;
  const claude = findClaude();
  if (!claude) {
    process.stdout.write(
      `\nClaude Code (the \`claude\` command) was not found on PATH, so no cue script was generated.\n` +
        `Do one of the following:\n` +
        `  1. Install Claude Code: npm install -g @anthropic-ai/claude-code, log in, then re-run:\n` +
        `       npm run author -- ${path}${parsed.show !== slugify(basename(path, extname(path))) ? ` --name ${show}` : ''}\n` +
        `  2. Or open this repo in the Claude desktop app and ask it:\n` +
        `       Compile ${input} into ${out}\n`,
    );
    return 0;
  }

  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  process.stdout.write('Note: ANTHROPIC_API_KEY removed for this run; Claude uses your plan login.\n');
  const outPath = join(root, out);
  const before = fingerprint(outPath);
  const r = runClaude(claude, buildPrompt(show, source), env);
  if (r.error) {
    process.stderr.write(`failed to run claude: ${r.error.message}\n`);
    return 2;
  }
  if (r.status !== 0) process.stderr.write(`claude exited with code ${r.status}\n`);

  const after = fingerprint(outPath);
  if (after === undefined || after === before) {
    process.stderr.write(`${out} was not updated by this run\n`);
    return 1;
  }
  const check = spawnSync(process.execPath, ['--import', 'tsx', join(root, 'src', 'bin.ts'), 'check', out], {
    cwd: root,
    encoding: 'utf8',
  });
  process.stdout.write(check.stdout ?? '');
  process.stderr.write(check.stderr ?? '');
  process.stdout.write(check.status === 0 ? `Check passed: ${out}\n` : `Check FAILED (exit ${check.status}): ${out}\n`);
  return check.status === 0 ? (r.status ?? 1) : 1;
}
