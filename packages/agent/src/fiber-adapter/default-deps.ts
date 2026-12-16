/**
 * Platform modules for web (react-dom + react-native-web). Metro uses default-deps.native.ts on iOS / Android.
 */
import type { ComputedStyleLike, PlatformDeps } from './host';

declare const require: (id: string) => unknown;

// The few parts of the DOM used here, typed by hand: the file is also type-checked by apps whose
// tsconfig has no DOM lib (React Native's).
interface WindowLike {
  innerWidth: number;
  innerHeight: number;
  getComputedStyle(el: object): Required<ComputedStyleLike>;
}

function win(): WindowLike | null {
  const w = (globalThis as { window?: WindowLike }).window;
  return w !== undefined && typeof w.getComputedStyle === 'function' ? w : null;
}

export const defaultPlatformDeps: PlatformDeps = {
  viewport() {
    const w = win();
    return w === null ? null : { width: w.innerWidth, height: w.innerHeight };
  },
  focusedElement() {
    const doc = (globalThis as { document?: { activeElement?: unknown } }).document;
    return doc?.activeElement ?? null;
  },
  getComputedStyle(el) {
    const w = win();
    const ElementClass = (globalThis as { Element?: abstract new () => object }).Element;
    if (w === null || ElementClass === undefined || !(el instanceof ElementClass)) return null;
    const s = w.getComputedStyle(el);
    return { display: s.display, opacity: s.opacity, overflowX: s.overflowX, overflowY: s.overflowY, zIndex: s.zIndex };
  },
  getPaintStyle(el) {
    const w = win();
    const ElementClass = (globalThis as { Element?: abstract new () => object }).Element;
    if (w === null || ElementClass === undefined || !(el instanceof ElementClass)) return null;
    const s = w.getComputedStyle(el) as unknown as { color: string; backgroundColor: string; fontSize: string };
    return { color: s.color, backgroundColor: s.backgroundColor, fontSize: s.fontSize };
  },
};

export function loadScheduler(): unknown {
  return require('scheduler');
}
