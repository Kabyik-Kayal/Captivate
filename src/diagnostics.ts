export type Severity = 'error' | 'warn';

export interface Diagnostic {
  rule: string;
  severity: Severity;
  cueId?: string;
  line?: number;
  message: string;
}

/** Where things came from in the source `.cue.txt` (1-based line numbers). */
export interface SourceMap {
  cues: Record<string, number>;
  cast: Record<string, number>;
}
