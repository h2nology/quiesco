import { describe, expect, it } from 'vitest';

import { endsCut, textEndRanges } from '../src/fiber-adapter/text-ends';

describe('textEndRanges', () => {
  it('gives the first and the last character a text draws', () => {
    expect(textEndRanges('Hello')).toEqual([0, 1, 4, 1]);
    expect(textEndRanges('  Hello world \n')).toEqual([2, 1, 12, 1]);
    expect(textEndRanges('a')).toEqual([0, 1, 0, 1]);
  });

  it('draws nothing: null', () => {
    expect(textEndRanges('')).toBeNull();
    expect(textEndRanges(' \n\t\u200b')).toBeNull();
  });

  it('keeps together what is drawn as one', () => {
    // surrogate pairs
    expect(textEndRanges('😀 ok 😀')).toEqual([0, 2, 6, 2]);
    // a combining mark and a variation selector
    expect(textEndRanges('e\u0301tude cafe\u0301')).toEqual([0, 2, 10, 2]);
    expect(textEndRanges('ok ❤\ufe0f')).toEqual([0, 1, 3, 2]);
    // a skin tone, a ZWJ sequence, a flag
    expect(textEndRanges('hi 👍🏽')).toEqual([0, 1, 3, 4]);
    expect(textEndRanges('👨\u200d👩\u200d👧')).toEqual([0, 8, 0, 8]);
    expect(textEndRanges('to 🇯🇵')).toEqual([0, 1, 3, 4]);
    // Japanese with a combining dakuten
    expect(textEndRanges('か\u3099き')).toEqual([0, 2, 2, 1]);
  });
});

describe('endsCut', () => {
  const view = { x: 20, y: 300, width: 200, height: 40 };
  const drawn = { x: 0, y: 0, width: 8, height: 20 };

  it('is false when both ends are drawn inside the view', () => {
    expect(endsCut([drawn, { x: 150, y: 20, width: 8, height: 20 }], view)).toBe(false);
  });

  it('is true when an end has no size (numberOfLines, an ellipsis)', () => {
    expect(endsCut([drawn, { x: 0, y: 0, width: 0, height: 0 }], view)).toBe(true);
    expect(endsCut([{ x: 0, y: 0, width: 0, height: 0 }, drawn], view)).toBe(true);
  });

  it('is true when an end is laid out below or beside the view (Android, ellipsizeMode="clip")', () => {
    expect(endsCut([drawn, { x: 10, y: 40, width: 8, height: 20 }], view)).toBe(true);
    expect(endsCut([drawn, { x: 198, y: 0, width: 8, height: 20 }], view)).toBe(true);
    // the last line reaches a pixel out of the box: still drawn
    expect(endsCut([drawn, { x: 10, y: 21, width: 8, height: 20 }], view)).toBe(false);
  });
});
