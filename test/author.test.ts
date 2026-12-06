import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import JSZip from 'jszip';
import { findClaude } from '../tools/author-lib.mjs';

const repo = resolve('.');
const author = join(repo, 'tools/author.mjs');

let work: string; // acts as CAPTIVATE_ROOT
let emptyBin: string; // a PATH dir with no claude

function runAuthor(args: string[], env: Record<string, string | undefined> = {}) {
  const r = spawnSync(process.execPath, [author, ...args], {
    encoding: 'utf8',
    env: { ...process.env, CAPTIVATE_ROOT: work, PATH: emptyBin, Path: emptyBin, ...env },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

async function makeDocx(path: string, paragraphs: string[]) {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  const body = paragraphs.map((p) => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`).join('');
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
  );
  writeFileSync(path, await zip.generateAsync({ type: 'nodebuffer' }));
}

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), 'captivate-author-'));
  emptyBin = join(work, 'emptybin');
  mkdirSync(emptyBin);
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe('findClaude', () => {
  it('on win32 skips the extensionless shim and returns claude.cmd', () => {
    const dir = mkdtempSync(join(tmpdir(), 'captivate-findclaude-'));
    try {
      writeFileSync(join(dir, 'claude'), '#!/bin/sh\n');
      writeFileSync(join(dir, 'claude.cmd'), '@echo off\r\n');
      const env = { PATH: dir, PATHEXT: '.COM;.EXE;.BAT;.CMD' };
      expect(findClaude(env, 'win32')).toBe(join(dir, 'claude.cmd'));
      if (process.platform === 'win32') expect(findClaude(env)).toBe(join(dir, 'claude.cmd'));
      // Only the shim present: nothing runnable on win32.
      rmSync(join(dir, 'claude.cmd'));
      if (process.platform === 'win32') expect(findClaude(env, 'win32')).toBeUndefined();
      expect(findClaude(env, 'linux')).toBe(join(dir, 'claude'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('author', () => {
  it('extracts .txt to scripts/<name>.txt and prints manual instructions when claude is missing', () => {
    const src = join(work, 'My Play.txt');
    writeFileSync(src, 'RAJA: hello\n');
    const r = runAuthor([src]);
    expect(r.code).toBe(0);
    expect(readFileSync(join(work, 'scripts/my-play.txt'), 'utf8')).toBe('RAJA: hello\n');
    expect(r.out).toContain('scripts');
    expect(r.out).toContain('npm install -g @anthropic-ai/claude-code');
    expect(r.out).toContain('shows/my-play.cue.txt');
    expect(r.out).toMatch(/Claude desktop app/);
  });

  it('honours --name', () => {
    const src = join(work, 'a.md');
    writeFileSync(src, '# Title\n');
    const r = runAuthor([src, '--name', 'Custom Show']);
    expect(r.code).toBe(0);
    expect(existsSync(join(work, 'scripts/custom-show.txt'))).toBe(true);
    expect(r.out).toContain('shows/custom-show.cue.txt');
  });

  it('extracts text from a generated .docx via mammoth', async () => {
    const src = join(work, 'play.docx');
    await makeDocx(src, ['ACT ONE', 'RAJA: Have you come to play?']);
    const r = runAuthor([src]);
    expect(r.code).toBe(0);
    const text = readFileSync(join(work, 'scripts/play.txt'), 'utf8');
    expect(text).toContain('ACT ONE');
    expect(text).toContain('RAJA: Have you come to play?');
  });

  it('uses the source in place when it already is scripts/<show>.txt', () => {
    mkdirSync(join(work, 'scripts'), { recursive: true });
    const src = join(work, 'scripts', 'inplace.txt');
    writeFileSync(src, 'ORIGINAL\n');
    const r = runAuthor([src]);
    expect(r.code).toBe(0);
    expect(readFileSync(src, 'utf8')).toBe('ORIGINAL\n');
    expect(r.out).toContain('Extracted text:');
  });

  it('refuses to overwrite a different existing scripts/<show>.txt', () => {
    mkdirSync(join(work, 'scripts'), { recursive: true });
    writeFileSync(join(work, 'scripts', 'clash.txt'), 'EXISTING RAW SCRIPT\n');
    const other = join(work, 'elsewhere');
    mkdirSync(other, { recursive: true });
    const src = join(other, 'clash.md');
    writeFileSync(src, 'SOMETHING ELSE\n');
    const r = runAuthor([src]);
    expect(r.code).toBe(2);
    expect(r.err).toContain('scripts/clash.txt already exists; pass --name to choose another show name');
    expect(readFileSync(join(work, 'scripts', 'clash.txt'), 'utf8')).toBe('EXISTING RAW SCRIPT\n');
    // A different --name works.
    expect(runAuthor([src, '--name', 'clash-two']).code).toBe(0);
  });

  it('passes a .pdf through as a path without writing text', () => {
    const src = join(work, 'scan.pdf');
    writeFileSync(src, '%PDF-1.4\n');
    const r = runAuthor([src]);
    expect(r.code).toBe(0);
    expect(r.out).toContain(src);
    expect(existsSync(join(work, 'scripts/scan.txt'))).toBe(false);
  });

  it('exits 2 on usage and IO errors', () => {
    expect(runAuthor([]).code).toBe(2);
    expect(runAuthor([join(work, 'nope.txt')]).code).toBe(2);
    const odd = join(work, 'x.rtf');
    writeFileSync(odd, 'x');
    expect(runAuthor([odd]).code).toBe(2);
  });

  /**
   * Sets up a fake `claude` on PATH whose behaviour is `stubBody` (ESM, runs with CAPTIVATE_ROOT set)
   * and a project dir the checker can run in. Returns a runner and a cleanup.
   */
  function fakeClaude(stubBody: string, name: string, preCreate?: string) {
    const bin = mkdtempSync(join(work, 'fakebin-'));
    const stub = join(bin, 'stub.mjs');
    writeFileSync(stub, stubBody);
    if (process.platform === 'win32') {
      writeFileSync(join(bin, 'claude.cmd'), `@echo off\r\n"${process.execPath}" "${stub}" %*\r\n`);
    } else {
      writeFileSync(join(bin, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${stub}" "$@"\n`);
      chmodSync(join(bin, 'claude'), 0o755);
    }
    const src = join(work, `${name}.txt`);
    writeFileSync(src, 'RAJA: hi\n');
    // The checker runs from CAPTIVATE_ROOT, so give it a project with src/ and node_modules.
    const proj = mkdtempSync(join(tmpdir(), 'captivate-authorproj-'));
    symlinkSync(join(repo, 'src'), join(proj, 'src'), 'junction');
    symlinkSync(join(repo, 'node_modules'), join(proj, 'node_modules'), 'junction');
    copyFileSync(join(repo, 'package.json'), join(proj, 'package.json'));
    if (preCreate !== undefined) {
      mkdirSync(join(proj, 'shows'), { recursive: true });
      writeFileSync(join(proj, 'shows', `${name}.cue.txt`), preCreate);
    }
    return {
      run: () =>
        spawnSync(process.execPath, [author, src], {
          encoding: 'utf8',
          env: { ...process.env, CAPTIVATE_ROOT: proj, PATH: bin, Path: bin, ANTHROPIC_API_KEY: 'sk-test' },
        }),
      cleanup: () => {
        for (const l of ['src', 'node_modules']) rmSync(join(proj, l), { recursive: false, force: true });
        rmSync(proj, { recursive: true, force: true });
      },
    };
  }

  const writesValidShow = (name: string, extra = '') =>
    `import { writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
const root = process.env.CAPTIVATE_ROOT;
${extra}
mkdirSync(join(root, 'shows'), { recursive: true });
copyFileSync(${JSON.stringify(join(repo, 'shows/sample.cue.txt'))}, join(root, 'shows', ${JSON.stringify(`${name}.cue.txt`)}));
`;

  it('runs claude with the API key removed and the expected flags, then checks the result', () => {
    const log = join(work, 'claude-call.json');
    const f = fakeClaude(
      writesValidShow(
        'fake',
        `writeFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: process.argv.slice(2), key: process.env.ANTHROPIC_API_KEY ?? null }));`,
      ),
      'fake',
    );
    try {
      const r = f.run();
      expect(r.status).toBe(0);
      const call = JSON.parse(readFileSync(log, 'utf8'));
      expect(call.key).toBeNull();
      expect(call.argv[0]).toBe('-p');
      expect(call.argv[1]).toContain('shows/fake.cue.txt');
      expect(call.argv[1]).toContain('npm run check -- shows/fake.cue.txt');
      expect(call.argv).toContain('--permission-mode');
      expect(call.argv).toContain('acceptEdits');
      expect(call.argv.at(-1)).toBe('Read,Write,Edit,Bash(npx tsx src/bin.ts check:*),Bash(npm run check:*)');
      expect(r.stdout).toMatch(/ANTHROPIC_API_KEY removed/);
      expect(r.stdout).toMatch(/Check passed/);
    } finally {
      f.cleanup();
    }
  });

  it('fails when claude leaves a pre-existing show untouched', () => {
    const f = fakeClaude('// writes nothing\n', 'stale', readFileSync(join(repo, 'shows/sample.cue.txt'), 'utf8'));
    try {
      const r = f.run();
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('shows/stale.cue.txt was not updated by this run');
      expect(r.stdout).not.toMatch(/Check passed/);
    } finally {
      f.cleanup();
    }
  });

  it('fails when claude creates nothing', () => {
    const f = fakeClaude('// writes nothing\n', 'none');
    try {
      const r = f.run();
      expect(r.status).toBe(1);
      expect(r.stderr).toContain('shows/none.cue.txt was not updated by this run');
    } finally {
      f.cleanup();
    }
  });

  it('passes when claude rewrites a pre-existing show with a valid one', () => {
    const f = fakeClaude(writesValidShow('fresh'), 'fresh', '# old placeholder\n');
    try {
      const r = f.run();
      expect(r.status).toBe(0);
      expect(r.stdout).toMatch(/Check passed/);
    } finally {
      f.cleanup();
    }
  });
});
