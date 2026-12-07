import { describe, expect, it } from 'vitest';
import { cueView, parseOptions } from '../web/projector/view.js';

const locales = ['bn-IN', 'en-IN'];
const show: any = {
  production: { locales, cast: { RAJA: { color: '#64DFDF', label: 'RAJA (behind screen)' }, NANDINI: { color: '#FFD166' } } },
  cues: [],
};
const dlg = (over: any = {}) => ({
  type: 'dialogue',
  speaker: 'NANDINI',
  zone: 'CENTER',
  delivery: 'normal',
  tracks: { 'bn-IN': { lines: ['এক', 'দুই'] }, 'en-IN': { lines: ['one', 'two'], draft: true } },
  ...over,
});
const view = (cue: any, opts: any = {}, state: any = {}) => {
  const s = { ...show, cues: [cue] };
  return cueView(s, { cue: 0, blackout: false, note: null, ...state }, { langs: ['bn-IN'], drafts: false, scale: 1, pos: 'bottom', ...opts });
};

describe('parseOptions', () => {
  it('defaults to the last locale, no drafts, scale 1, bottom', () => {
    expect(parseOptions('', locales)).toEqual({ langs: ['en-IN'], drafts: false, scale: 1, pos: 'bottom' });
  });
  it('parses lang lists, max 2, drops unknown, matches prefix', () => {
    expect(parseOptions('?lang=bn-IN,en-IN', locales).langs).toEqual(['bn-IN', 'en-IN']);
    expect(parseOptions('?lang=en', locales).langs).toEqual(['en-IN']);
    expect(parseOptions('?lang=fr,bn', locales).langs).toEqual(['bn-IN']);
    expect(parseOptions('?lang=bn,en,bn-IN', locales).langs).toEqual(['bn-IN', 'en-IN']);
    expect(parseOptions('?lang=fr', locales).langs).toEqual(['en-IN']);
  });
  it('handles drafts, scale clamping and pos', () => {
    expect(parseOptions('?drafts=1&pos=top&scale=1.3', locales)).toMatchObject({ drafts: true, pos: 'top', scale: 1.3 });
    expect(parseOptions('?scale=9', locales).scale).toBe(2);
    expect(parseOptions('?scale=0.1', locales).scale).toBe(0.5);
    expect(parseOptions('?scale=abc', locales).scale).toBe(1);
    expect(parseOptions('?drafts=0&pos=left', locales)).toMatchObject({ drafts: false, pos: 'bottom' });
  });
});

describe('cueView', () => {
  it('is blank for blackout and out-of-range cues', () => {
    expect(view(dlg(), {}, { blackout: true }).kind).toBe('blank');
    expect(view(dlg(), {}, { cue: 5 }).kind).toBe('blank');
  });
  it('shows a note instead of the cue, in brackets', () => {
    const v = view(dlg(), {}, { note: 'actor laughs' });
    expect(v).toMatchObject({ kind: 'note', align: 'center', text: '[actor laughs]', blocks: [] });
    expect(view(dlg(), {}, { note: '[x]' }).text).toBe('[x]');
  });
  it('aligns and marks by zone', () => {
    const cases: [string, string, string | undefined][] = [
      ['LEFT', 'left', undefined],
      ['OFFSTAGE_LEFT', 'left', '◀ offstage'],
      ['RIGHT', 'right', undefined],
      ['OFFSTAGE_RIGHT', 'right', 'offstage ▶'],
      ['CENTER', 'center', undefined],
      ['OFFSTAGE', 'center', '(offstage)'],
      ['OVERHEAD', 'center', '▲ overhead'],
    ];
    for (const [zone, align, marker] of cases) {
      const v = view(dlg({ zone }));
      expect(v.align, zone).toBe(align);
      expect(v.marker, zone).toBe(marker);
    }
  });
  it('shows the speaker label in cast colour on every cue', () => {
    expect(view(dlg({ speaker: 'RAJA' })).speaker).toEqual({ text: 'RAJA (behind screen)', color: '#64DFDF' });
    expect(view(dlg()).speaker).toEqual({ text: 'NANDINI', color: '#FFD166' });
  });
  it('handles deliveries', () => {
    expect(view(dlg({ delivery: 'whisper' }))).toMatchObject({ deliveryClass: 'whisper', marker: '(whispering)' });
    expect(view(dlg({ delivery: 'shout' }))).toMatchObject({ deliveryClass: 'shout', marker: '(shouting)' });
    const low = view(dlg({ delivery: 'low' }));
    expect(low.marker).toBe('(quietly)');
    expect(low.deliveryClass).toBeUndefined();
    const sung = view(dlg({ delivery: 'sung' }));
    expect(sung.deliveryClass).toBe('sung');
    expect(sung.blocks[0]!.lines).toEqual(['♪ এক ♪', '♪ দুই ♪']);
    expect(view(dlg()).marker).toBeUndefined();
    expect(view(dlg({ zone: 'OFFSTAGE_LEFT', delivery: 'whisper' })).marker).toBe('◀ offstage (whispering)');
  });
  it('never shows draft tracks unless drafts are enabled', () => {
    const v = view(dlg(), { langs: ['en-IN'] });
    // en-IN is a draft: falls back to the source locale
    expect(v.blocks).toEqual([{ locale: 'bn-IN', lines: ['এক', 'দুই'], draft: false }]);
    const d = view(dlg(), { langs: ['en-IN'], drafts: true });
    expect(d.blocks).toEqual([{ locale: 'en-IN', lines: ['one', 'two'], draft: true }]);
  });
  it('yields no blocks (speaker kept) when nothing is eligible', () => {
    const v = view(dlg({ tracks: { 'en-IN': { lines: ['x'], draft: true } } }), { langs: ['en-IN'] });
    expect(v.blocks).toEqual([]);
    expect(v.speaker?.text).toBe('NANDINI');
  });
  it('stacks two locales without duplicating fallbacks', () => {
    const both = view(dlg({ tracks: { 'bn-IN': { lines: ['এক'] }, 'en-IN': { lines: ['one'] } } }), { langs: ['bn-IN', 'en-IN'] });
    expect(both.blocks.map((b) => b.locale)).toEqual(['bn-IN', 'en-IN']);
    const dup = view(dlg(), { langs: ['bn-IN', 'en-IN'] });
    expect(dup.blocks.map((b) => b.locale)).toEqual(['bn-IN']);
  });
  it('renders sound and event cues', () => {
    expect(view({ type: 'sound', text: 'iron gate slams', zone: 'OFFSTAGE_LEFT' })).toMatchObject({
      kind: 'sound', align: 'left', marker: '◀ offstage', text: '[iron gate slams]',
    });
    expect(view({ type: 'sound', text: 'wind' })).toMatchObject({ kind: 'sound', align: 'center', text: '[wind]' });
    expect(view({ type: 'event', text: 'silence' })).toMatchObject({ kind: 'event', align: 'center', text: '[silence]', deliveryClass: 'event' });
  });
});
