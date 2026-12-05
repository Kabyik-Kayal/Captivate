import type { Diagnostic, SourceMap } from '../diagnostics.js';
import type { Show } from '../schema.js';

export type Rule = (show: Show, sourceMap: SourceMap) => Diagnostic[];
