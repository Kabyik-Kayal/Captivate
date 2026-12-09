import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** First file called one of `names` under `dir`, searching at most `depth` levels down. */
export function findFile(dir: string, names: string[], depth = 3): string | undefined {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return undefined;
  }
  for (const e of entries) if (e.isFile() && names.includes(e.name.toLowerCase())) return join(dir, e.name);
  if (depth <= 0) return undefined;
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const hit = findFile(join(dir, e.name), names, depth - 1);
    if (hit) return hit;
  }
  return undefined;
}

export interface WhisperPaths {
  root?: string;
  /** whisper-server executable. */
  exe?: string;
  /** whisper-cli executable. */
  cli?: string;
  model?: string;
  /** ffmpeg installed by the Captivate installer, if any (otherwise `ffmpeg` is taken from PATH). */
  ffmpeg?: string;
}

/** Where `captivate` expects a user-installed whisper.cpp: `%LOCALAPPDATA%\Captivate\whisper`. */
export function defaultWhisperPaths(env: NodeJS.ProcessEnv = process.env): WhisperPaths {
  const base = env.LOCALAPPDATA;
  if (!base) return {};
  const root = join(base, 'Captivate', 'whisper');
  const model = join(root, 'models', 'ggml-small.bin');
  return {
    root,
    exe: findFile(join(root, 'bin'), ['whisper-server.exe', 'whisper-server']),
    cli: findFile(join(root, 'bin'), ['whisper-cli.exe', 'whisper-cli']),
    model: existsSync(model) ? model : undefined,
    ffmpeg: findFile(join(base, 'Captivate', 'ffmpeg'), ['ffmpeg.exe', 'ffmpeg'], 4),
  };
}
