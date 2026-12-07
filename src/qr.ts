import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import QRCode from 'qrcode';
import type { Io } from './cli.js';
import { lanAddresses, type LoadedShow } from './serve/cli.js';
import type { Diagnostic } from './diagnostics.js';

export interface QrArgs {
  show?: string;
  port: number;
  ip?: string;
  ssid?: string;
  out?: string;
}

export function parseQrArgs(rest: string[]): QrArgs | string {
  const out: QrArgs = { port: 8080 };
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (arg === '--port') {
      const v = rest[++i];
      if (v === undefined || !/^\d+$/.test(v) || Number(v) < 1 || Number(v) > 65535) return 'bad --port';
      out.port = Number(v);
    } else if (arg === '--ip') {
      const v = rest[++i];
      if (!v) return 'missing --ip value';
      out.ip = v;
    } else if (arg === '--ssid') {
      const v = rest[++i];
      if (!v) return 'missing --ssid value';
      out.ssid = v;
    } else if (arg === '-o') {
      const v = rest[++i];
      if (!v) return 'missing -o value';
      out.out = v;
    } else if (arg.startsWith('-') || out.show !== undefined) {
      return `unexpected argument ${arg}`;
    } else {
      out.show = arg;
    }
  }
  return out;
}

/** The address audience phones open. Always an IP: `.local` names do not resolve on many phones. */
export const phoneUrl = (ip: string, port: number): string => `http://${ip.includes(':') ? `[${ip}]` : ip}:${port}/phone/`;

/** Use `override` if given, else the first LAN address; the rest are alternatives. */
export function chooseIp(addresses: string[], override?: string): { ip: string; alternatives: string[] } | undefined {
  if (override) return { ip: override, alternatives: [] };
  const [ip, ...alternatives] = addresses;
  return ip === undefined ? undefined : { ip, alternatives };
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export interface CardOptions {
  url: string;
  /** Inline `<svg>` markup from `QRCode.toString(..., { type: 'svg' })`. */
  svg: string;
  ssid?: string;
  showTitle?: string;
}

/** Self-contained printable lobby card (A4 or A5, black on white, no external resources). */
export function lobbyCardHtml({ url, svg, ssid, showTitle }: CardOptions): string {
  const steps: string[] = [];
  if (ssid) steps.push(`Join Wi-Fi <strong>${escapeHtml(ssid)}</strong>`);
  steps.push('Turn mobile data <strong>OFF</strong>');
  steps.push(`Scan the code or open <strong class="url">${escapeHtml(url)}</strong>`);
  steps.push('Tap to start');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Live captions${showTitle ? ` - ${escapeHtml(showTitle)}` : ''}</title>
<style>
@page { size: A5; margin: 10mm; }
* { box-sizing: border-box; }
html, body { margin: 0; background: #fff; color: #000; font-family: system-ui, "Segoe UI", Arial, sans-serif; }
main { max-width: 148mm; margin: 0 auto; padding: 8mm; }
h1 { font-size: 40pt; margin: 0; line-height: 1.1; }
h2 { font-size: 22pt; margin: 2mm 0 0; font-weight: 600; }
.qr { width: 62mm; height: 62mm; margin: 6mm 0; }
.qr svg { width: 100%; height: 100%; display: block; }
ol { font-size: 20pt; line-height: 1.3; padding-left: 1.3em; margin: 0; }
li { margin-bottom: 2mm; }
.url { word-break: break-all; }
@media print and (min-width: 190mm) { @page { size: A4; } }
</style>
</head>
<body>
<main>
<h1>Live captions</h1>
${showTitle ? `<h2>${escapeHtml(showTitle)}</h2>\n` : ''}<div class="qr">${svg}</div>
<ol>
${steps.map((s) => `<li>${s}</li>`).join('\n')}
</ol>
</main>
</body>
</html>
`;
}

export async function runQr(
  rest: string[],
  io: Io,
  usage: string,
  load: (path: string) => LoadedShow | undefined,
  format: (path: string, d: Diagnostic) => string,
): Promise<number> {
  const args = parseQrArgs(rest);
  if (typeof args === 'string') {
    io.err(`${args}\n${usage}`);
    return 2;
  }
  let showTitle: string | undefined;
  if (args.show !== undefined) {
    const loaded = load(args.show);
    if (!loaded) return 2;
    if (!loaded.show || loaded.diagnostics.some((d) => d.severity === 'error')) {
      for (const d of loaded.diagnostics) io.out(format(args.show, d) + '\n');
      io.err('show file has errors\n');
      return 1;
    }
    showTitle = loaded.show.production.title;
  }
  const chosen = chooseIp(lanAddresses(), args.ip);
  if (!chosen) {
    io.err('no network address found: connect this laptop to the venue network (or hotspot), or pass --ip <addr>\n');
    return 2;
  }
  if (chosen.alternatives.length > 0) {
    io.err(`using ${chosen.ip}; other addresses: ${chosen.alternatives.join(', ')} (pass --ip to pick one)\n`);
  }
  const url = phoneUrl(chosen.ip, args.port);
  io.out(`${url}\n`);
  io.out(await QRCode.toString(url, { type: 'terminal', small: true }));
  if (args.out) {
    try {
      const svg = await QRCode.toString(url, { type: 'svg', margin: 1 });
      mkdirSync(dirname(args.out), { recursive: true });
      writeFileSync(args.out, lobbyCardHtml({ url, svg, ssid: args.ssid, showTitle }), 'utf8');
    } catch (e) {
      io.err(`cannot write ${args.out}: ${(e as Error).message}\n`);
      return 2;
    }
    io.out(`wrote ${args.out}\n`);
  }
  return 0;
}
