/**
 * Renderer-specific details. These are the only three differences between Fabric and
 * react-dom + react-native-web that the query layer needs (docs/spikes/07-web-fiber-query.md),
 * plus style-based hiding and the viewport size.
 */
import type { TreeStyle, Rect } from '@quiesco/protocol';

import type { Fiber } from './fiber';
import { isObject } from './fiber';
import type { RendererKind, Viewport } from './types';

export interface HostPlatform {
  kind: RendererKind;
  testID(props: Record<string, unknown>): string | undefined;
  label(props: Record<string, unknown>): string | undefined;
  role(props: Record<string, unknown>): string | undefined;
  hiddenByStyle(fiber: Fiber, props: Record<string, unknown>): boolean;
  /** Whether the host clips its descendants (scroll views, `overflow` other than `visible`). */
  clipsContent(type: string, fiber: Fiber, props: Record<string, unknown>): boolean;
  /** `zIndex` of the host, 0 without one. */
  zIndex(fiber: Fiber, props: Record<string, unknown>): number;
  /**
   * Whether the host is a text run nested in another text (`<Text>a<Text>b</Text></Text>`): its text
   * continues its parent's text, while separate texts are separate blocks (display text, issue #33).
   */
  inlineText(type: string): boolean;
  /**
   * Text a leaf host hands to its native view in a prop instead of as children: a string `text` prop
   * (react-native-uitextview's RNUITextViewChild, other native text components). Not for text inputs,
   * whose text is their value. Absent on the web, where the DOM holds the text.
   */
  propText?(type: string, props: Record<string, unknown>): string;
  /** Whether the host has the input focus. */
  isFocused(fiber: Fiber): boolean;
  /** Focus the host (text inputs); false when it has no way to be focused. */
  focus(fiber: Fiber): boolean;
  /** Live text of a text input host, undefined for other hosts. */
  inputValue(type: string, fiber: Fiber, props: Record<string, unknown>): string | undefined;
  measure(fiber: Fiber): Rect | null;
  /**
   * Native only: what `measure()` adds to React Native's coordinates to make them window coordinates
   * (FiberAdapter.calibrateCoordinates).
   */
  coordinateOffset?: CoordinateOffset;
  /** React view tag of the native view (Fabric), for native touch injection. Null on web. */
  nativeTag(fiber: Fiber): number | null;
  /**
   * Native only (issue #136): where the runs of nested texts are drawn, relative to their paragraph's
   * origin, by {@link textRunKey}. Filled by FiberAdapter.locateTextRuns; a width of 0 means the run is
   * not drawn (cut off by `numberOfLines`), a negative one that the native side cannot tell.
   */
  textRuns?: Map<string, Rect>;
  /**
   * Native only: where the first and the last character of the texts are drawn (text-ends.ts), relative
   * to the text view's origin, by {@link textRunKey} of the whole string. Filled anew by every
   * FiberAdapter.locateTextEnds; no entry for a text the native side cannot tell about.
   */
  textEnds?: Map<string, Rect[]>;
  /**
   * Web only: what becomes of the content of the element (or, for an inline one, of the block it is in)
   * that does not fit: `cut` when it is hidden (`overflow: hidden` / `clip`), `over` when it is drawn
   * outside the box (`overflow: visible`), `fits` when there is none or it can be scrolled to. Null when
   * the DOM cannot tell.
   */
  textFit?(fiber: Fiber): 'cut' | 'over' | 'fits' | null;
  /**
   * The colors and the font size of the host. Native: what its own style says (strings and numbers only;
   * a `PlatformColor` is left out). Web: the computed style; `text` is false for an element with no text
   * of its own, which gets no text color and no font size.
   */
  styleOf(fiber: Fiber, props: Record<string, unknown>, text: boolean): TreeStyle;
  viewport(): Viewport | null;
}

/** Lazily loaded platform modules. Injected so the adapter can be unit-tested without React Native. */
export interface PlatformDeps {
  /**
   * Fabric's `getPublicInstanceFromInternalInstanceHandle`, from
   * `react-native/Libraries/Renderer/shims/ReactFabric` (private path; docs/spikes/01 §3).
   */
  getPublicInstance?: () => ((fiber: Fiber) => unknown) | null;
  /** `Dimensions.get('window')` on native; `{ innerWidth, innerHeight }` on web. */
  viewport?: () => Viewport | null;
  /** `window.getComputedStyle` on web. */
  getComputedStyle?: (el: unknown) => ComputedStyleLike | null;
  /** Web: the computed colors and font size of an element (read only for `getTree({ include: ['style'] })`). */
  getPaintStyle?: (el: unknown) => { color?: string; backgroundColor?: string; fontSize?: string } | null;
  /** The focused element: `TextInput.State.currentlyFocusedInput()` on native, `document.activeElement` on web. */
  focusedElement?: () => unknown;
}

export interface ComputedStyleLike {
  display?: string;
  opacity?: string;
  overflowX?: string;
  overflowY?: string;
  zIndex?: string;
}

/** Native host types that scroll (and therefore clip) their content. RN 0.88 host names. */
const NATIVE_SCROLL_HOSTS = new Set(['RCTScrollView', 'AndroidHorizontalScrollView']);
/** Native text input hosts (RN 0.88). TextInput passes its current text as the `text` prop. */
const NATIVE_TEXT_INPUTS = new Set(['RCTSinglelineTextInputView', 'RCTMultilineTextInputView', 'AndroidTextInput']);
const WEB_TEXT_INPUTS = new Set(['input', 'textarea', 'select']);
const WEB_NON_TEXT_INPUT_TYPES = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'file', 'range', 'color', 'hidden']);

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function toRect(r: unknown): Rect | null {
  if (!isObject(r)) return null;
  const { x, y, width, height } = r;
  if (typeof x !== 'number' || typeof y !== 'number' || typeof width !== 'number' || typeof height !== 'number') return null;
  return { x, y, width, height };
}

function callRect(el: unknown): Rect | null {
  if (!isObject(el) || typeof el['getBoundingClientRect'] !== 'function') return null;
  try {
    return toRect((el['getBoundingClientRect'] as () => unknown).call(el));
  } catch {
    return null;
  }
}

/** A style's `zIndex` as a number (the web's computed style gives a string; `auto` → 0). */
function zIndexOf(value: unknown): number {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : 0;
}

/** Flatten an RN style prop (object, nested arrays, falsy entries). Registered numeric styles are ignored. */
export function flattenStyle(style: unknown): Record<string, unknown> {
  if (Array.isArray(style)) {
    const out: Record<string, unknown> = {};
    for (const s of style) Object.assign(out, flattenStyle(s));
    return out;
  }
  return isObject(style) ? { ...style } : {};
}

function hiddenStyle(display: unknown, opacity: unknown): boolean {
  return display === 'none' || opacity === 0 || opacity === '0';
}

function clips(overflow: unknown): boolean {
  return typeof overflow === 'string' && overflow !== '' && overflow !== 'visible';
}

/** A background that shows nothing: `transparent`, or a color with no alpha. */
function isTransparent(color: string): boolean {
  return color === 'transparent' || /^rgba\(.*,\s*0\)$/.test(color) || /^#(?:[0-9a-f]{3}0|[0-9a-f]{6}00)$/i.test(color);
}

/** Overflow that is cut off for good: not scrollable, not visible. */
function hides(overflow: unknown): boolean {
  return overflow === 'hidden' || overflow === 'clip';
}

/** How far up `textCut` looks for the block an inline element is in. */
const MAX_INLINE_ANCESTORS = 8;

function focusedElement(deps: PlatformDeps): unknown {
  try {
    return deps.focusedElement?.() ?? null;
  } catch {
    return null;
  }
}

/**
 * A text run's place holds while its paragraph's layout does: the same view, size and string. The
 * paragraph may move (scrolling), the run moves with it.
 */
export function textRunKey(tag: number, start: number, length: number, paragraph: Rect, text: string): string {
  return `${tag}:${start}:${length}:${Math.round(paragraph.width)}x${Math.round(paragraph.height)}:${text}`;
}

/** Added to a native host's measured rect; mutable, set by FiberAdapter.calibrateCoordinates. */
export interface CoordinateOffset {
  x: number;
  y: number;
}

export function nativePlatform(deps: PlatformDeps): HostPlatform {
  let getPublic: ((fiber: Fiber) => unknown) | null | undefined;
  const offset: CoordinateOffset = { x: 0, y: 0 };
  return {
    kind: 'native',
    coordinateOffset: offset,
    textRuns: new Map(),
    textEnds: new Map(),
    styleOf: (_fiber, p) => {
      const s = flattenStyle(p['style']);
      const out: TreeStyle = {};
      if (typeof s['color'] === 'string') out.color = s['color'];
      if (typeof s['backgroundColor'] === 'string' && !isTransparent(s['backgroundColor'])) out.backgroundColor = s['backgroundColor'];
      if (typeof s['fontSize'] === 'number') out.fontSize = s['fontSize'];
      return out;
    },
    testID: (p) => str(p['testID']),
    label: (p) => str(p['accessibilityLabel']) ?? str(p['aria-label']),
    role: (p) => str(p['accessibilityRole']) ?? str(p['role']),
    hiddenByStyle: (_fiber, p) => {
      const s = flattenStyle(p['style']);
      return hiddenStyle(s['display'], s['opacity']);
    },
    clipsContent: (type, _fiber, p) => NATIVE_SCROLL_HOSTS.has(type) || clips(flattenStyle(p['style'])['overflow']),
    zIndex: (_fiber, p) => zIndexOf(flattenStyle(p['style'])['zIndex']),
    // <Text> inside a <Text> renders NativeVirtualText.
    inlineText: (type) => type === 'RCTVirtualText',
    propText: (type, p) => (NATIVE_TEXT_INPUTS.has(type) ? '' : (str(p['text']) ?? '')),
    isFocused(fiber) {
      const focused = focusedElement(deps);
      return focused !== null && focused !== undefined && focused === publicInstance(fiber);
    },
    focus(fiber) {
      const el = publicInstance(fiber);
      if (!isObject(el) || typeof el['focus'] !== 'function') return false;
      (el['focus'] as () => void).call(el);
      return true;
    },
    inputValue(type, _fiber, p) {
      if (!NATIVE_TEXT_INPUTS.has(type)) return undefined;
      return str(p['text']) ?? str(p['value']) ?? str(p['defaultValue']) ?? '';
    },
    measure(fiber) {
      const r = callRect(publicInstance(fiber));
      return r === null || (offset.x === 0 && offset.y === 0) ? r : { ...r, x: r.x + offset.x, y: r.y + offset.y };
    },
    nativeTag(fiber) {
      const el = publicInstance(fiber);
      const tag = isObject(el) ? el['__nativeTag'] : undefined;
      return typeof tag === 'number' ? tag : null;
    },
    viewport: () => deps.viewport?.() ?? null,
  };

  function publicInstance(fiber: Fiber): unknown {
    if (getPublic === undefined) {
      try {
        getPublic = deps.getPublicInstance?.() ?? null;
      } catch {
        getPublic = null;
      }
    }
    if (getPublic === null) return null;
    try {
      return getPublic(fiber);
    } catch {
      return null;
    }
  }
}

export function webPlatform(deps: PlatformDeps): HostPlatform {
  return {
    kind: 'web',
    // react-native-web forwards testID to the DOM element as data-testid; testID itself stays on the RNW composite.
    testID: (p) => str(p['data-testid']) ?? str(p['testID']),
    label: (p) => str(p['aria-label']) ?? str(p['accessibilityLabel']),
    role: (p) => str(p['role']) ?? str(p['accessibilityRole']),
    // react-native-web renders a <Text> inside a <Text> as a <span> (a top-level one as a <div>).
    inlineText: (type) => type === 'span',
    hiddenByStyle(fiber, p) {
      // RNW compiles StyleSheet styles to class names, so the computed style is the reliable source.
      const computed = deps.getComputedStyle?.(fiber.stateNode) ?? null;
      if (computed !== null) return hiddenStyle(computed.display, computed.opacity);
      const s = flattenStyle(p['style']);
      return hiddenStyle(s['display'], s['opacity']);
    },
    clipsContent(_type, fiber, p) {
      const computed = deps.getComputedStyle?.(fiber.stateNode) ?? null;
      if (computed !== null) return clips(computed.overflowX) || clips(computed.overflowY);
      return clips(flattenStyle(p['style'])['overflow']);
    },
    zIndex(fiber, p) {
      // `auto` (no zIndex) is not a number: 0.
      const computed = deps.getComputedStyle?.(fiber.stateNode) ?? null;
      return zIndexOf(computed !== null ? computed.zIndex : flattenStyle(p['style'])['zIndex']);
    },
    isFocused(fiber) {
      const focused = focusedElement(deps);
      return focused !== null && focused !== undefined && focused === fiber.stateNode;
    },
    focus(fiber) {
      const el = fiber.stateNode;
      if (!isObject(el) || typeof el['focus'] !== 'function') return false;
      (el['focus'] as () => void).call(el);
      // Keys act at the end of the text, like after a user tapped into the field.
      const value = el['value'];
      if (typeof value === 'string' && typeof el['setSelectionRange'] === 'function') {
        try {
          (el['setSelectionRange'] as (a: number, b: number) => void).call(el, value.length, value.length);
        } catch {
          // Inputs like type="email" do not support selection.
        }
      }
      return true;
    },
    inputValue(type, fiber, p) {
      if (!WEB_TEXT_INPUTS.has(type)) return undefined;
      if (type === 'input' && WEB_NON_TEXT_INPUT_TYPES.has(String(p['type'] ?? ''))) return undefined;
      const el = fiber.stateNode;
      const live = isObject(el) ? el['value'] : undefined;
      return str(live) ?? str(p['value']) ?? str(p['defaultValue']) ?? '';
    },
    measure: (fiber) => callRect(fiber.stateNode),
    styleOf(fiber, _p, text) {
      const computed = deps.getPaintStyle?.(fiber.stateNode) ?? null;
      const out: TreeStyle = {};
      if (computed === null) return out;
      if (text && typeof computed.color === 'string' && computed.color !== '') out.color = computed.color;
      if (typeof computed.backgroundColor === 'string' && computed.backgroundColor !== '' && !isTransparent(computed.backgroundColor)) out.backgroundColor = computed.backgroundColor;
      const size = text ? Number.parseFloat(computed.fontSize ?? '') : Number.NaN;
      if (Number.isFinite(size)) out.fontSize = size;
      return out;
    },
    textFit(fiber) {
      let el: unknown = fiber.stateNode;
      // An inline element has no box of its own: the block it is in cuts its text.
      for (let up = 0; up < MAX_INLINE_ANCESTORS; up++) {
        if (!isObject(el)) return null;
        const computed = deps.getComputedStyle?.(el) ?? null;
        if (computed === null) return null;
        if (computed.display === 'inline' || computed.display === 'contents') {
          el = el['parentElement'];
          continue;
        }
        const { scrollWidth, clientWidth, scrollHeight, clientHeight } = el;
        if (typeof scrollWidth !== 'number' || typeof clientWidth !== 'number' || typeof scrollHeight !== 'number' || typeof clientHeight !== 'number') return null;
        // 1px: the sizes are rounded.
        const wide = scrollWidth > clientWidth + 1;
        const tall = scrollHeight > clientHeight + 1;
        if ((wide && hides(computed.overflowX)) || (tall && hides(computed.overflowY))) return 'cut';
        return (wide && computed.overflowX === 'visible') || (tall && computed.overflowY === 'visible') ? 'over' : 'fits';
      }
      return null;
    },
    nativeTag: () => null,
    viewport: () => deps.viewport?.() ?? null,
  };
}
