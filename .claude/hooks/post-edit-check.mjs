// PostToolUse (Write|Edit|MultiEdit): check an edited .cue.txt; exit 2 feeds errors back to Claude.
import { projectDir, readHookInput, runCheck } from './lib.mjs';

const input = readHookInput();
const file = input?.tool_input?.file_path;

if (typeof file !== 'string' || !file.toLowerCase().endsWith('.cue.txt')) process.exit(0);

const { code, output, spawnError } = runCheck(projectDir(), file);

if (code === 0) process.exit(0);
if (code === 1) {
  process.stderr.write(`Cue script ${file} fails the checker. Fix these errors:\n${output}\n`);
  process.exit(2);
}
process.stderr.write(
  `Captivate checker could not run on ${file} (exit ${code ?? 'none'}${spawnError ? `, ${spawnError}` : ''}):\n${output}\n`,
);
process.exit(2);
