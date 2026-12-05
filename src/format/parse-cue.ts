import type { Diagnostic, SourceMap } from '../diagnostics.js';
import {
  DELIVERIES,
  SCHEMA_VERSION,
  type Cue,
  type Delivery,
  type DialogueCue,
  type Show,
  type Zone,
} from '../schema.js';

export interface ParseResult {
  show: Show;
  sourceMap: SourceMap;
  /** Only PARSE errors; check rules run separately. */
  diagnostics: Diagnostic[];
}

const MIN_DURATION_SEC = 1.2;
const WORDS_PER_SEC = 2.5;

const CAST_RE = /^\s+(\S+)\s+(\S+)(?:\s+"([^"]*)")?\s*$/;
const HEX_RE = /^#[0-9A-Fa-f]{6}$/;
const META_RE = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/;
const TRACK_RE = /^([A-Za-z]{2,3}(?:-[A-Za-z0-9]+)*)(~)?\s*:\s*(.*)$/;
const DIALOGUE_RE = /^@(\S+)(?:\s+\[([^\]]*)\])?(?:\s+\(([^)]*)\))?\s*$/;
const NONSPEECH_RE = /^([~!])\s*(?:\[([^\]]*)\]\s*)?(.*)$/;

function countWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

export function estimateDuration(words: number): number {
  const sec = Math.max(MIN_DURATION_SEC, words / WORDS_PER_SEC);
  return Math.round(sec * 100) / 100;
}

export function parseCue(source: string): ParseResult {
  const diagnostics: Diagnostic[] = [];
  const sourceMap: SourceMap = { cues: {}, cast: {} };
  const err = (line: number | undefined, message: string) => {
    diagnostics.push({ rule: 'PARSE', severity: 'error', ...(line ? { line } : {}), message });
  };

  let title: string | undefined;
  let locales: string[] = [];
  const cast: Show['production']['cast'] = {};
  const cues: Cue[] = [];
  const lastZone = new Map<string, Zone>();

  type Phase = 'header' | 'cast' | 'body';
  let phase: Phase = 'header';
  let scene: string | undefined;
  let current: DialogueCue | undefined;
  const metaSeen = new Set<string>();

  const resolveLocale = (lang: string): string | undefined | null => {
    const lower = lang.toLowerCase();
    const exact = locales.find((l) => l.toLowerCase() === lower);
    if (exact) return exact;
    const matches = locales.filter((l) => l.split('-')[0]!.toLowerCase() === lower);
    if (matches.length === 1) return matches[0];
    return matches.length === 0 ? undefined : null;
  };

  const nextId = () => `C${String(cues.length + 1).padStart(4, '0')}`;

  const lines = source.replace(/^﻿/, '').split(/\r?\n/);
  lines.forEach((raw, idx) => {
    const lineNo = idx + 1;
    const trimmed = raw.trim();
    if (trimmed === '' || trimmed.startsWith('#')) return;

    if (phase === 'cast') {
      if (/^\s/.test(raw)) {
        const m = CAST_RE.exec(raw);
        if (!m) {
          err(lineNo, 'malformed cast entry; expected NAME #RRGGBB "optional label"');
          return;
        }
        const [, name, color, label] = m as unknown as [string, string, string, string?];
        if (!HEX_RE.test(color)) {
          err(lineNo, `invalid cast colour "${color}"; expected #RRGGBB`);
          return;
        }
        if (Object.hasOwn(cast, name)) {
          err(lineNo, `duplicate cast member ${name}`);
          return;
        }
        cast[name] = { color: color.toUpperCase(), ...(label ? { label } : {}) };
        sourceMap.cast[name] = lineNo;
        return;
      }
      phase = 'header';
    }

    const first = trimmed[0]!;

    if (first === '=') {
      const m = /^==\s*(.+)$/.exec(trimmed);
      if (!m) {
        err(lineNo, 'malformed scene heading; expected "== text"');
        return;
      }
      phase = 'body';
      scene = m[1]!.trim();
      current = undefined;
      return;
    }

    if (first === '@') {
      phase = 'body';
      const m = DIALOGUE_RE.exec(trimmed);
      current = undefined;
      if (!m) {
        err(lineNo, 'malformed dialogue header; expected "@SPEAKER [ZONE] (delivery)"');
        return;
      }
      const speaker = m[1]!;
      let delivery: Delivery = 'normal';
      if (m[3] !== undefined) {
        const d = m[3].trim().toLowerCase();
        if (!(DELIVERIES as readonly string[]).includes(d)) {
          err(lineNo, `unknown delivery "${m[3]}"; expected one of ${DELIVERIES.join(', ')}`);
          return;
        }
        delivery = d as Delivery;
      }
      // Zone is not validated here; the ZONE check rule reports bad values.
      const zone = (m[2] !== undefined ? m[2].trim() : (lastZone.get(speaker) ?? 'CENTER')) as Zone;
      lastZone.set(speaker, zone);
      const cue: DialogueCue = {
        id: nextId(),
        ...(scene !== undefined ? { scene } : {}),
        type: 'dialogue',
        speaker,
        zone,
        delivery,
        durationSec: MIN_DURATION_SEC,
        durationSource: 'estimate',
        tracks: {},
      };
      sourceMap.cues[cue.id] = lineNo;
      cues.push(cue);
      current = cue;
      return;
    }

    if (first === '~' || first === '!') {
      phase = 'body';
      current = undefined;
      const m = NONSPEECH_RE.exec(trimmed)!;
      const text = m[3]!.trim();
      if (!text) {
        err(lineNo, `${first === '~' ? 'sound' : 'event'} cue has no text`);
        return;
      }
      if (first === '!' && m[2] !== undefined) {
        err(lineNo, 'event cues do not take a zone');
        return;
      }
      const common = {
        id: nextId(),
        ...(scene !== undefined ? { scene } : {}),
      };
      const timing = {
        durationSec: estimateDuration(countWords(text)),
        durationSource: 'estimate' as const,
      };
      // Zone is not validated here; the ZONE check rule reports bad values.
      const cue: Cue =
        first === '~'
          ? {
              ...common,
              type: 'sound',
              ...(m[2] !== undefined ? { zone: m[2].trim() as Zone } : {}),
              text,
              ...timing,
            }
          : { ...common, type: 'event', text, ...timing };
      sourceMap.cues[cue.id] = lineNo;
      cues.push(cue);
      return;
    }

    // Track line inside a dialogue cue.
    if (phase === 'body') {
      const t = TRACK_RE.exec(trimmed);
      if (!t) {
        err(lineNo, `unrecognised line: ${trimmed}`);
        return;
      }
      if (!current) {
        err(lineNo, 'track line outside a dialogue cue (expected a preceding "@SPEAKER" line)');
        return;
      }
      const [, lang, draftMark, text] = t as unknown as [string, string, string | undefined, string];
      const locale = resolveLocale(lang);
      if (locale === undefined) {
        err(lineNo, `language "${lang}" does not match any declared locale (${locales.join(', ') || 'none'})`);
        return;
      }
      if (locale === null) {
        err(lineNo, `language "${lang}" is ambiguous; use the full locale (${locales.join(', ')})`);
        return;
      }
      if (Object.hasOwn(current.tracks, locale)) {
        err(lineNo, `duplicate ${locale} track in cue ${current.id}`);
        return;
      }
      const parts = text.split('/').map((s) => s.trim()).filter(Boolean);
      if (parts.length === 0) {
        err(lineNo, `empty ${locale} track`);
        return;
      }
      current.tracks[locale] = { lines: parts, ...(draftMark ? { draft: true } : {}) };
      return;
    }

    // Header metadata.
    const m = META_RE.exec(trimmed);
    if (!m) {
      err(lineNo, `unrecognised line: ${trimmed}`);
      return;
    }
    const key = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (key === 'cast') {
      if (value) err(lineNo, 'cast: takes no value; list members on indented lines below');
      phase = 'cast';
      return;
    }
    if (key !== 'title' && key !== 'locales') {
      err(lineNo, `unknown metadata key "${m[1]}"; expected title, locales or cast`);
      return;
    }
    if (metaSeen.has(key)) {
      err(lineNo, `duplicate metadata key "${key}"`);
      return;
    }
    metaSeen.add(key);
    if (!value) {
      err(lineNo, `${key} must not be empty`);
      return;
    }
    if (key === 'title') title = value;
    else locales = value.split(',').map((s) => s.trim()).filter(Boolean);
  });

  if (title === undefined) err(undefined, 'missing required metadata "title"');
  if (locales.length === 0) err(undefined, 'missing required metadata "locales"');

  for (const cue of cues) {
    if (cue.type !== 'dialogue') continue;
    const maxWords = Math.max(
      0,
      ...Object.values(cue.tracks).map((t) => countWords(t.lines.join(' '))),
    );
    cue.durationSec = estimateDuration(maxWords);
  }

  const show: Show = {
    schemaVersion: SCHEMA_VERSION,
    production: { title: title ?? '', locales, cast },
    cues,
  };
  return { show, sourceMap, diagnostics };
}
