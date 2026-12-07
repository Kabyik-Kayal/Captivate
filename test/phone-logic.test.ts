import { describe, expect, it } from 'vitest';
import { chooseLang, clampDim, clampFont, directionOf, langLabel, parseColor, zoneSegment } from '../web/phone/phone-logic.js';

describe('zoneSegment', () => {
  it('maps audience zones to direction bar segments', () => {
    expect(zoneSegment('LEFT')).toEqual({ segment: 'left' });
    expect(zoneSegment('CENTER')).toEqual({ segment: 'center' });
    expect(zoneSegment('RIGHT')).toEqual({ segment: 'right' });
    expect(zoneSegment('OFFSTAGE_LEFT')).toEqual({ segment: 'left', hint: 'offstage' });
    expect(zoneSegment('OFFSTAGE_RIGHT')).toEqual({ segment: 'right', hint: 'offstage' });
    expect(zoneSegment('OFFSTAGE')).toEqual({ segment: 'center', hint: 'offstage' });
    expect(zoneSegment('OVERHEAD')).toEqual({ segment: 'center', hint: 'overhead' });
    expect(zoneSegment(undefined)).toBeNull();
    expect(zoneSegment('NOPE')).toBeNull();
  });
});

describe('directionOf', () => {
  const show = {
    cues: [
      { type: 'dialogue', zone: 'RIGHT' },
      { type: 'sound', zone: 'OFFSTAGE_LEFT', text: 'gate' },
      { type: 'event', text: 'silence' },
    ],
  };
  const st = (over = {}) => ({ cue: 0, blackout: false, note: null, ...over });
  it('highlights dialogue and sound zones only', () => {
    expect(directionOf(show, st())).toEqual({ segment: 'right' });
    expect(directionOf(show, st({ cue: 1 }))).toEqual({ segment: 'left', hint: 'offstage' });
    expect(directionOf(show, st({ cue: 2 }))).toBeNull();
  });
  it('clears for blackout, notes and missing data', () => {
    expect(directionOf(show, st({ blackout: true }))).toBeNull();
    expect(directionOf(show, st({ note: 'hello' }))).toBeNull();
    expect(directionOf(null, st())).toBeNull();
    expect(directionOf(show, null)).toBeNull();
    expect(directionOf(show, st({ cue: 99 }))).toBeNull();
  });
});

describe('settings helpers', () => {
  it('clamps font size to 16-44 and brightness to 30-100', () => {
    expect(clampFont('10')).toBe(16);
    expect(clampFont(99)).toBe(44);
    expect(clampFont(null)).toBe(24);
    expect(clampFont('abc')).toBe(24);
    expect(clampDim(5)).toBe(30);
    expect(clampDim('70')).toBe(70);
    expect(clampDim(undefined)).toBe(100);
  });
  it('parses colour, defaulting to amber', () => {
    expect(parseColor('offwhite')).toBe('offwhite');
    expect(parseColor('x')).toBe('amber');
    expect(parseColor(null)).toBe('amber');
  });
  it('labels languages from the prefix', () => {
    expect(langLabel('bn-IN')).toBe('BN');
    expect(langLabel('en')).toBe('EN');
  });
  it('chooses ?lang, then stored, then the last locale', () => {
    const locales = ['bn-IN', 'en-IN'];
    expect(chooseLang(locales, null, null)).toBe('en-IN');
    expect(chooseLang(locales, 'bn', null)).toBe('bn-IN');
    expect(chooseLang(locales, null, 'bn-IN')).toBe('bn-IN');
    expect(chooseLang(locales, 'en-IN', 'bn-IN')).toBe('en-IN');
    expect(chooseLang(locales, 'fr', 'zz')).toBe('en-IN');
    expect(chooseLang([], null, null)).toBeUndefined();
  });
});
