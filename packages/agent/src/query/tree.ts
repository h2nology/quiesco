/**
 * Serialization of HostNodes: element summaries (query / assert results), the compact diagnostic
 * tree (`getTree`), and the structure hash used by the frame-stable tracker.
 */
import type { ElementBrief, ElementSummary, JsonValue, Rect, SemanticType, TreeNode } from '@quiesco/protocol';

import type { HostNode, Viewport } from '../fiber-adapter';
import { checkedState, elementValue, selectedState, isEnabled, isFocusedWidget, isWidgetPart, semanticType, widgetLabel } from './semantic';
import { intersect, invisibleReason, isModalHost, visibleCenterPoint, visibleRatio } from './visibility';

/** Props never worth sending: structural, or huge and useless for assertions. */
// `ref`: React 19 passes it as a prop; a DOM ref holds the element and its fiber (huge, circular).
const SKIPPED_PROPS = new Set(['children', 'style', 'collapsable', 'collapsableChildren', 'ref']);
const MAX_DEPTH = 4;

function isReactElement(v: object): boolean {
  return '$$typeof' in v;
}

/** JSON-safe copy: drops functions, symbols, React elements and cycles; bounds depth. */
export function toJsonValue(v: unknown, depth = 0, seen: Set<object> = new Set()): JsonValue | undefined {
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'object' || depth >= MAX_DEPTH || seen.has(v) || isReactElement(v)) return undefined;
  seen.add(v);
  try {
    if (Array.isArray(v)) return v.map((x) => toJsonValue(x, depth + 1, seen) ?? null);
    const out: Record<string, JsonValue> = {};
    for (const [k, x] of Object.entries(v)) {
      const j = toJsonValue(x, depth + 1, seen);
      if (j !== undefined) out[k] = j;
    }
    return out;
  } finally {
    seen.delete(v);
  }
}

export function serializableProps(props: Readonly<Record<string, unknown>>): Record<string, JsonValue> {
  const out: Record<string, JsonValue> = {};
  for (const [k, v] of Object.entries(props)) {
    if (SKIPPED_PROPS.has(k)) continue;
    const j = toJsonValue(v);
    if (j !== undefined) out[k] = j;
  }
  return out;
}

export function summarize(node: HostNode, viewport: Viewport | null): ElementSummary {
  const rect = node.measure();
  const ratio = visibleRatio(node, viewport, rect);
  const kind = semanticType(node);
  const s: ElementSummary = {
    type: node.type,
    text: node.displayText,
    rect,
    visible: ratio > 0,
    visibleRatio: Math.round(ratio * 1000) / 1000,
    focused: isFocusedWidget(node),
    enabled: isEnabled(node),
    props: serializableProps(node.props),
  };
  if (node.testID !== undefined) s.testID = node.testID;
  if (node.role !== undefined) s.role = node.role;
  const label = widgetLabel(node);
  if (label !== undefined) s.label = label;
  if (kind !== undefined) s.semanticType = kind;
  const checked = checkedState(node, kind);
  if (checked !== undefined) s.checked = checked;
  const selected = selectedState(node, kind);
  if (selected !== undefined) s.selected = selected;
  const value = elementValue(node, kind);
  if (value !== undefined) s.value = value;
  return s;
}

function roundRect(r: Rect): Rect {
  return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
}

/** What `getTree` adds to the nodes when asked (protocol `TreeField`). */
export interface TreeOptions {
  /** `truncated` on texts; on native after FiberAdapter.locateTextEnds. */
  truncated?: boolean;
  /** `focused` on the element with the input focus. */
  focused?: boolean;
  /** `style`: colors and font size. */
  style?: boolean;
  /** `clickable` (and `hitRect`) on the enabled elements that take a press. */
  clickable?: boolean;
  /**
   * `visibleRatio` and `obscured`. `viewport`: the window; `topAt`: the element a touch at a window point
   * reaches (the runtime's hit test, over everything the app draws), without which nothing is `obscured`.
   */
  visibility?: { viewport: Viewport | null; topAt?: (p: { x: number; y: number }) => HostNode | null };
}

/** Handlers that make an element take a press (React Native and the DOM). */
const PRESS_HANDLERS = ['onPress', 'onLongPress', 'onPressIn', 'onClick'];
/** Elements made to be pressed, whatever handlers they show. */
const PRESSED_TYPES: ReadonlySet<string> = new Set<SemanticType>(['button', 'link', 'input', 'switch', 'checkbox', 'radio', 'slider', 'picker']);

function takesPress(props: Readonly<Record<string, unknown>>): boolean {
  return PRESS_HANDLERS.some((name) => typeof props[name] === 'function');
}

/**
 * Whether an enabled element takes a press: it or the component that renders it has a press handler, or
 * it is a control (a button, a link, an input, …). A part of a widget (the `<input>` inside a switch)
 * leaves it to the widget.
 */
export function isClickable(node: HostNode): boolean {
  const kind = semanticType(node);
  if (isWidgetPart(node, kind)) return false;
  if (!takesPress(node.props) && !takesPress(node.ownerProps()) && (kind === undefined || !PRESSED_TYPES.has(kind))) return false;
  return isEnabled(node);
}

/** `rect` grown by a `hitSlop` (a number, or per side); null without one. */
function withHitSlop(rect: Rect, slop: unknown): Rect | null {
  const side = (name: string): number => {
    const v = typeof slop === 'number' ? slop : typeof slop === 'object' && slop !== null ? (slop as Record<string, unknown>)[name] : 0;
    return typeof v === 'number' && Number.isFinite(v) ? v : 0;
  };
  const [top, right, bottom, left] = [side('top'), side('right'), side('bottom'), side('left')];
  if (top === 0 && right === 0 && bottom === 0 && left === 0) return null;
  return { x: rect.x - left, y: rect.y - top, width: rect.width + left + right, height: rect.height + top + bottom };
}

/** Whether `a` is `b` or one of its ancestors. */
function isAround(a: HostNode, b: HostNode): boolean {
  for (let n: HostNode | null = b; n !== null; n = n.parent) if (a.isSameElement(n)) return true;
  return false;
}

export function toTreeNode(node: HostNode, options: TreeOptions = {}): TreeNode {
  const t: TreeNode = { type: node.type, children: node.children.map((c) => toTreeNode(c, options)) };
  if (node.testID !== undefined) t.testID = node.testID;
  const text = node.ownText;
  if (text !== '') t.text = text;
  if (node.role !== undefined) t.role = node.role;
  const kind = semanticType(node);
  if (kind !== undefined) t.semanticType = kind;
  const rect = node.measure();
  if (rect !== null) t.rect = roundRect(rect);
  if (options.truncated === true) {
    const cut = node.truncated?.() ?? null;
    if (cut !== null) t.truncated = cut;
    if (node.overflows?.() === true) t.overflows = true;
  }
  if (options.focused === true && node.isFocused()) t.focused = true;
  if (options.style === true) {
    const style = node.style?.() ?? {};
    if (Object.keys(style).length > 0) t.style = style;
  }
  if (options.clickable === true && isClickable(node)) {
    t.clickable = true;
    const hit = rect === null ? null : withHitSlop(rect, node.props['hitSlop'] ?? node.ownerProps()['hitSlop']);
    if (hit !== null) t.hitRect = roundRect(hit);
  }
  if (options.visibility !== undefined && rect !== null) {
    const { viewport, topAt } = options.visibility;
    const ratio = visibleRatio(node, viewport, rect);
    t.visibleRatio = Math.round(ratio * 1000) / 1000;
    if (ratio > 0 && topAt !== undefined) {
      const at = visibleCenterPoint(node, viewport, rect) ?? { x: rect.width / 2, y: rect.height / 2 };
      const top = topAt({ x: rect.x + at.x, y: rect.y + at.y });
      // Inside it (a child takes the touch) or around it (it lets touches through): not covered.
      if (top !== null && !isAround(node, top) && !isAround(top, node)) t.obscured = true;
    }
  }
  return t;
}

/** `getTree` result. Several top-level hosts are wrapped in a synthetic `root` node. */
export function getTree(roots: readonly HostNode[], options: TreeOptions = {}): TreeNode | null {
  if (roots.length === 0) return null;
  if (roots.length === 1) return toTreeNode(roots[0] as HostNode, options);
  return { type: 'root', children: roots.map((n) => toTreeNode(n, options)) };
}

/** At most this many entries in the condensed element list. */
export const MAX_ELEMENT_BRIEFS = 500;

const round = (r: Rect): Rect => ({ x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) });

/**
 * The condensed element list for failure evidence (issue #2): elements with a testID, a label or text of
 * their own, in tree order, each with its visibility and, when hidden, why. The full tree on the web is
 * mostly anonymous `div`s.
 */
export function listElements(roots: readonly HostNode[], viewport: Viewport | null): { elements: ElementBrief[]; truncated: boolean } {
  const elements: ElementBrief[] = [];
  const stack = [...roots].reverse();
  while (stack.length > 0) {
    const n = stack.pop() as HostNode;
    for (let i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i] as HostNode);
    if (n.testID === undefined && n.label === undefined && n.ownText === '') continue;
    if (elements.length >= MAX_ELEMENT_BRIEFS) return { elements, truncated: true };
    const rect = n.measure();
    const hidden = invisibleReason(n, viewport, rect);
    const b: ElementBrief = { type: n.type, visible: hidden === null };
    if (n.testID !== undefined) b.testID = n.testID;
    if (n.label !== undefined) b.label = n.label;
    if (n.ownText !== '') b.text = n.ownText;
    if (n.role !== undefined) b.role = n.role;
    if (hidden !== null) b.hidden = hidden;
    if (rect !== null) b.rect = round(rect);
    elements.push(b);
  }
  return { elements, truncated: false };
}

/** A clip that leaves nothing: what is inside a clipping ancestor that is itself out of sight. */
const NOTHING: Rect = { x: 0, y: 0, width: 0, height: 0 };
/** Ancestors with a testID named for a changing node. */
const WHERE_ANCESTORS = 2;

/** The structure snapshot of one frame: its lines, and where the node of a line is. */
export interface Structure {
  lines: string[];
  /** ` in #nearest (in #outer)`: the nearest ancestors of line `index`'s node that have a testID; undefined without one. */
  where(index: number): string | undefined;
}

/**
 * Structure snapshot for the frame-stable tracker (requirements.md §6.2-5): one line per host node in
 * tree order with its type, testID, text, rounded rect and child count. Two frames are stable when the
 * lines are equal; the lines also say which node changed when the tree never settles.
 *
 * A node with nothing of it in sight (outside the window, or clipped away by a scroll view or an
 * `overflow: hidden` ancestor, as `visiblePart` decides) has `offscreen` for its rect: it still counts
 * when it appears, disappears or changes its text, and from the frame any part of it comes into sight,
 * but not while it moves where nobody sees it (a shimmer running in the pages next to a pager's current
 * one never let the tree settle). `viewport` null: only clipping ancestors count.
 */
export function structure(roots: readonly HostNode[], skip?: ReadonlySet<HostNode>, viewport: Viewport | null = null): Structure {
  const lines: string[] = [];
  const nodes: HostNode[] = [];
  const window: Rect | null = viewport === null ? null : { x: 0, y: 0, width: viewport.width, height: viewport.height };
  const stack: [HostNode, Rect | null][] = [];
  for (let i = roots.length - 1; i >= 0; i--) stack.push([roots[i] as HostNode, window]);
  while (stack.length > 0) {
    const [n, inherited] = stack.pop() as [HostNode, Rect | null];
    if (skip?.has(n) === true) continue; // and its subtree
    // What a Modal (or a portal) is rendered in does not clip it.
    const clip = isModalHost(n) ? window : inherited;
    const r = n.measure();
    const offscreen = r !== null && r.width > 0 && r.height > 0 && clip !== null && intersect(r, clip) === null;
    const rect = r === null ? '-' : offscreen ? 'offscreen' : `${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}`;
    lines.push(`${n.type}${n.testID === undefined ? '' : `#${n.testID}`}${n.ownText === '' ? '' : ` ${JSON.stringify(n.ownText)}`} @${rect} children=${n.children.length}`);
    nodes.push(n);
    const inner = !n.clipsContent || r === null ? clip : clip === null ? r : (intersect(clip, r) ?? NOTHING);
    for (let i = n.children.length - 1; i >= 0; i--) stack.push([n.children[i] as HostNode, inner]);
  }
  const where = (index: number): string | undefined => {
    const ids: string[] = [];
    for (let a = nodes[index]?.parent ?? null; a !== null && ids.length < WHERE_ANCESTORS; a = a.parent) if (a.testID !== undefined) ids.push(a.testID);
    return ids.length === 0 ? undefined : ids.map((id, i) => (i === 0 ? `in #${id}` : `(in #${id})`)).join(' ');
  };
  return { lines, where };
}

/** The lines of `structure()`. */
export function structureLines(roots: readonly HostNode[], skip?: ReadonlySet<HostNode>, viewport: Viewport | null = null): string[] {
  return structure(roots, skip, viewport).lines;
}
