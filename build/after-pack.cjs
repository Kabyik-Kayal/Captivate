// Drop Chromium files the caption app never uses (WebGPU shader compiler), to shrink the installer.
const { rmSync } = require('node:fs');
const { join } = require('node:path');
exports.default = async (ctx) => {
  for (const f of ['dxcompiler.dll', 'dxil.dll']) rmSync(join(ctx.appOutDir, f), { force: true });
};
