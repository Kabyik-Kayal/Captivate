import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseCue } from '../src/format/parse-cue.js';

const HEAD = 'title: T\nlocales: bn-IN, en-IN\ncast:\n  A  #FFFFFF\n  B  #00FFFF "B label"\n';

function parse(body: string, head = HEAD) {
  return parseCue(head + '\n' + body);
}

describe('parseCue', () => {
  it('parses the sample show', () => {
    const r = parseCue(readFileSync('shows/sample.cue.txt', 'utf8'));
    expect(r.diagnostics).toEqual([]);
    expect(r.show.production.title).toBe('Sample show');
    expect(r.show.cues.map((c) => c.id)).toEqual(['C0001', 'C0002', 'C0003', 'C0004', 'C0005']);
  });

  it('parses metadata and locales', () => {
    const r = parse('');
    expect(r.show.production.title).toBe('T');
    expect(r.show.production.locales).toEqual(['bn-IN', 'en-IN']);
    expect(r.show.schemaVersion).toBe('0.1.0');
  });

  it('parses cast with optional label and uppercases colours', () => {
    const r = parseCue('title: T\nlocales: en-IN\ncast:\n  A  #abcdef\n  B  #00FFFF "B label"\n');
    expect(r.show.production.cast).toEqual({
      A: { color: '#ABCDEF' },
      B: { color: '#00FFFF', label: 'B label' },
    });
    expect(r.sourceMap.cast).toEqual({ A: 4, B: 5 });
  });

  it('parses a dialogue cue with tracks, zone and delivery', () => {
    const r = parse('== Scene 1\n@A [OFFSTAGE_RIGHT] (low)\nbn: এক / দুই\nen: one / two\n');
    expect(r.diagnostics).toEqual([]);
    const cue = r.show.cues[0]!;
    expect(cue).toMatchObject({
      id: 'C0001',
      scene: 'Scene 1',
      type: 'dialogue',
      speaker: 'A',
      zone: 'OFFSTAGE_RIGHT',
      delivery: 'low',
      durationSource: 'estimate',
      tracks: { 'bn-IN': { lines: ['এক', 'দুই'] }, 'en-IN': { lines: ['one', 'two'] } },
    });
  });

  it('defaults zone to CENTER and delivery to normal', () => {
    const r = parse('@A\nen: hi\n');
    expect(r.show.cues[0]).toMatchObject({ zone: 'CENTER', delivery: 'normal' });
  });

  it('inherits zone from the same speaker previous cue only', () => {
    const r = parse('@A [LEFT]\nen: a\n@B [RIGHT]\nen: b\n@A (shout)\nen: c\n@B\nen: d\n@C\nen: e\n');
    const zones = r.show.cues.map((c) => (c.type === 'dialogue' ? c.zone : undefined));
    expect(zones).toEqual(['LEFT', 'RIGHT', 'LEFT', 'RIGHT', 'CENTER']);
  });

  it('matches language prefix to locale, and full locale tags', () => {
    const r = parse('@A\nbn: x\nen-IN: y\n');
    expect(Object.keys((r.show.cues[0] as { tracks: object }).tracks)).toEqual(['bn-IN', 'en-IN']);
  });

  it('marks <lang>~: tracks as draft', () => {
    const r = parse('@A\nbn~: x\nen: y\n');
    const tracks = (r.show.cues[0] as { tracks: Record<string, { draft?: boolean }> }).tracks;
    expect(tracks['bn-IN']!.draft).toBe(true);
    expect(tracks['en-IN']!.draft).toBeUndefined();
  });

  it('parses sound and event cues with text', () => {
    const r = parse('~ [OVERHEAD] thunder\n~ rain\n! blackout\n');
    expect(r.diagnostics).toEqual([]);
    expect(r.show.cues[0]).toMatchObject({ type: 'sound', zone: 'OVERHEAD', text: 'thunder' });
    expect(r.show.cues[1]).toMatchObject({ type: 'sound', text: 'rain' });
    expect(r.show.cues[1]).not.toHaveProperty('zone');
    expect(r.show.cues[2]).toMatchObject({ type: 'event', text: 'blackout' });
  });

  it('ignores comments and blank lines', () => {
    const r = parse('# note\n\n@A\n# inside\nen: hi\n\n');
    expect(r.diagnostics).toEqual([]);
    expect(r.show.cues).toHaveLength(1);
  });

  it('records scene per cue', () => {
    const r = parse('== One\n@A\nen: a\n== Two\n! x\n');
    expect(r.show.cues.map((c) => c.scene)).toEqual(['One', 'Two']);
  });

  it('estimates duration from the longest track: max(1.2, words/2.5)', () => {
    const r = parse('@A\nen: one two three four five six seven eight nine ten\nbn: এক\n@A\nen: hi\n');
    expect(r.show.cues[0]).toMatchObject({ durationSec: 4, durationSource: 'estimate' });
    expect(r.show.cues[1]).toMatchObject({ durationSec: 1.2 });
  });

  it('builds a source map from cue id to line number', () => {
    const r = parse('== S\n@A\nen: a\n~ hum\n');
    // head is 5 lines + blank line => body starts on line 7
    expect(r.sourceMap.cues).toEqual({ C0001: 8, C0002: 10 });
  });

  describe('PARSE errors', () => {
    const errorsOf = (body: string, head = HEAD) =>
      parse(body, head).diagnostics.filter((d) => d.rule === 'PARSE');

    it('does not throw and reports line numbers', () => {
      const errs = errorsOf('@A (screaming)\nen: x\n');
      expect(errs).toHaveLength(2);
      expect(errs[0]).toMatchObject({ severity: 'error', line: 7 });
      expect(errs[0]!.message).toContain('screaming');
    });

    it('rejects malformed dialogue headers', () => {
      expect(errorsOf('@ A\n')[0]).toMatchObject({ line: 7 });
    });

    it('rejects track lines with undeclared language', () => {
      const errs = errorsOf('@A\nfr: x\n');
      expect(errs[0]).toMatchObject({ line: 8 });
      expect(errs[0]!.message).toContain('fr');
    });

    it('rejects track lines outside a dialogue cue', () => {
      expect(errorsOf('en: x\n')[0]).toMatchObject({ line: 7 });
      expect(errorsOf('! x\nen: y\n')[0]).toMatchObject({ line: 8 });
    });

    it('rejects duplicate tracks and empty tracks', () => {
      expect(errorsOf('@A\nen: x\nen: y\n')[0]).toMatchObject({ line: 9 });
      expect(errorsOf('@A\nen:\n')[0]).toMatchObject({ line: 8 });
    });

    it('rejects bad cast colours and malformed entries', () => {
      const e1 = errorsOf('', 'title: T\nlocales: en-IN\ncast:\n  A  #FFF\n');
      expect(e1[0]).toMatchObject({ line: 4 });
      const e2 = errorsOf('', 'title: T\nlocales: en-IN\ncast:\n  A\n');
      expect(e2[0]).toMatchObject({ line: 4 });
    });

    it('rejects duplicate cast members, unknown metadata and empty cues', () => {
      expect(errorsOf('', 'title: T\nlocales: en\ncast:\n  A #FFFFFF\n  A #000000\n')[0]).toMatchObject({ line: 5 });
      expect(errorsOf('', 'title: T\nlocales: en\nauthor: x\n')[0]).toMatchObject({ line: 3 });
      expect(errorsOf('~\n')[0]).toMatchObject({ line: 7 });
      expect(errorsOf('== \n')[0]).toMatchObject({ line: 7 });
    });

    it('accepts a cast member named like an Object.prototype key', () => {
      const r = parseCue('title: T\nlocales: en\ncast:\n  constructor #FFFFFF\n\n@constructor\nen: x\n');
      expect(r.diagnostics).toEqual([]);
      expect(Object.keys(r.show.production.cast)).toEqual(['constructor']);
    });

    it('rejects missing title and locales', () => {
      const errs = parseCue('@A\nen: x\n').diagnostics;
      const msgs = errs.map((d) => d.message).join('|');
      expect(msgs).toContain('title');
      expect(msgs).toContain('locales');
    });

    it('rejects ambiguous language prefixes', () => {
      const errs = errorsOf('@A\nen: x\n', 'title: T\nlocales: en-IN, en-GB\n');
      expect(errs[0]!.message).toContain('ambiguous');
    });
  });
});
