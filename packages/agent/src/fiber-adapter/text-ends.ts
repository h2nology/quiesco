/**
 * Whether a text shows all of its characters (`getTree({ include: ['truncated'] })`): on native the
 * first and the last character that can be seen are asked for from @quiesco/native (`textRects`), one
 * that is not drawn has no size.
 */
import type { Rect } from '@quiesco/protocol';

/** Not drawn even when shown: white space and zero-width characters. */
const BLANK = /[\s\u200b\u200c\u2060\ufeff]/;
/** Drawn with the character before them: combining marks, variation selectors, the keycap mark. */
const EXTENDS: readonly (readonly [number, number])[] = [
  [0x0300, 0x036f],
  [0x3099, 0x309a],
  [0x20d0, 0x20ff],
  [0xfe00, 0xfe0f],
];
const ZWJ = 0x200d;

const isHigh = (c: number): boolean => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number): boolean => c >= 0xdc00 && c <= 0xdfff;

/** Start of the code point that ends before `end`. */
function before(s: string, end: number): number {
  return end >= 2 && isLow(s.charCodeAt(end - 1)) && isHigh(s.charCodeAt(end - 2)) ? end - 2 : end - 1;
}

/** End of the code point that starts at `start`. */
function after(s: string, start: number): number {
  return start + 1 < s.length && isHigh(s.charCodeAt(start)) && isLow(s.charCodeAt(start + 1)) ? start + 2 : start + 1;
}

/** Joins the code point before it: a mark, a skin tone, the second half of a flag. */
function joinsPrevious(s: string, at: number, prev: number): boolean {
  const cp = s.codePointAt(at) ?? 0;
  if (EXTENDS.some(([from, to]) => cp >= from && cp <= to)) return true;
  if (cp >= 0x1f3fb && cp <= 0x1f3ff) return true;
  const isFlagHalf = (c: number): boolean => c >= 0x1f1e6 && c <= 0x1f1ff;
  return isFlagHalf(cp) && prev >= 0 && isFlagHalf(s.codePointAt(prev) ?? 0);
}

/**
 * Flat `[start, length, start, length]`: the first and the last thing `text` draws (a character with
 * what is drawn as one with it: surrogate pairs, combining marks, emoji sequences), in UTF-16 units.
 * Null when it draws nothing.
 */
export function textEndRanges(text: string): [number, number, number, number] | null {
  let first = 0;
  while (first < text.length && BLANK.test(text.charAt(first))) first++;
  if (first === text.length) return null;
  let last = text.length;
  while (BLANK.test(text.charAt(last - 1))) last--;

  let firstEnd = after(text, first);
  for (;;) {
    if (firstEnd < last && text.charCodeAt(firstEnd) === ZWJ) firstEnd = after(text, Math.min(firstEnd + 1, last - 1));
    else if (firstEnd < last && joinsPrevious(text, firstEnd, -1)) firstEnd = after(text, firstEnd);
    else break;
  }

  let lastStart = before(text, last);
  for (;;) {
    const prev = lastStart > first ? before(text, lastStart) : -1;
    if (prev < 0) break;
    if (text.charCodeAt(prev) === ZWJ) lastStart = prev > first ? before(text, prev) : prev;
    else if (joinsPrevious(text, lastStart, prev)) lastStart = prev;
    else break;
  }
  return [first, firstEnd - first, lastStart, last - lastStart];
}

/**
 * Whether one of the two ends (relative to the text view's origin) is not drawn: it has no size (cut
 * off by `numberOfLines` or an ellipsis), or it lies below or to the right of the view (Android lays
 * out the lines that `ellipsizeMode="clip"` hides).
 */
export function endsCut(ends: readonly Rect[], view: Rect): boolean {
  return ends.some((r) => r.width <= 0 || r.height <= 0 || r.y + r.height / 2 > view.height || r.x + r.width / 2 > view.width);
}
