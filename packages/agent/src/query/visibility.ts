/**
 * Visibility rules (requirements.md §6.1; clipping added in Phase 6.1). The visible part of an
 * element is its rect intersected with:
 * - the viewport (window), when its size is known;
 * - every ancestor that clips its content: scroll views and `overflow` other than `visible`.
 *
 * `visibleRatio` = visible area / element area. An element is visible when the ratio is > 0 and
 * neither it nor an ancestor is hidden by style (`display: none` / `opacity: 0`).
 *
 * Screens (react-native-screens, iOS / Android): an element on a screen that is not on top is not
 * visible (issue #2). A native stack keeps the screens below in the React tree with their layout, but
 * detached from the window; a later screen in the same `RNSScreenStack` covers them, unless it is
 * presented transparently. Inactive screens of a ScreenContainer (tabs) have `activityState` 0.
 *
 * A React Native `<Modal>` is presented in a window of its own over the app (on the web: rendered by a
 * portal into the page's body): what is above it in the React tree does not clip or hide its content
 * (issue #131).
 *
 * Not considered (documented limitations): being covered by another element (actions check that
 * separately, ELEMENT_OBSCURED), and transforms not reflected in the measured rect.
 */
import type { Rect } from '@quiesco/protocol';

import type { HostNode, Viewport } from '../fiber-adapter';

/** Hidden by its own style or an ancestor's. What is above a Modal the node is in does not hide it (see isModalHost). */
export function hiddenByAncestorStyle(node: HostNode): boolean {
  if (node.hiddenByStyle) return true;
  for (const a of ancestorsDrawnIn(node)) if (a.hiddenByStyle) return true;
  return false;
}

/**
 * A host presented apart from what it is rendered in: the host of a React Native `<Modal>`
 * (`RCTModalHostView` before the new architecture), whose content is drawn in another window at window
 * coordinates, and on the web what a portal renders (react-native-web's Modal is one).
 */
export function isModalHost(node: HostNode): boolean {
  return node.inPortal === true || node.type === 'ModalHostView' || node.type === 'RCTModalHostView';
}

/** The ancestors of `node` it is drawn in, nearest first: those up to the Modal it is in (see isModalHost). */
function* ancestorsDrawnIn(node: HostNode): Generator<HostNode> {
  for (let n = node; !isModalHost(n) && n.parent !== null; n = n.parent) yield n.parent;
}

/** Presentations that leave the screen below visible. */
const TRANSPARENT = new Set(['transparentModal', 'containedTransparentModal']);

/** The react-native-screens screen containing `node` that is not on top, or null. */
export function screenNotOnTop(node: HostNode): HostNode | null {
  for (let a = node.parent; a !== null; a = a.parent) {
    if (a.type !== 'RNSScreen') continue;
    const state = a.props['activityState'];
    if (typeof state === 'number' && state === 0) return a;
    const stack = a.parent;
    if (stack === null || stack.type !== 'RNSScreenStack') continue;
    const later = stack.children.slice(stack.children.indexOf(a) + 1);
    if (later.some((s) => s.type === 'RNSScreen' && !TRANSPARENT.has(String(s.props['stackPresentation'] ?? 'push')))) return a;
  }
  return null;
}

export function intersect(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const w = Math.min(a.x + a.width, b.x + b.width) - x;
  const h = Math.min(a.y + a.height, b.y + b.height) - y;
  return w > 0 && h > 0 ? { x, y, width: w, height: h } : null;
}

export function intersectsViewport(rect: Rect, viewport: Viewport): boolean {
  return intersect(rect, { x: 0, y: 0, width: viewport.width, height: viewport.height }) !== null;
}

/**
 * The part of `rect` not clipped by the viewport or by clipping ancestors of `node`, or null when
 * nothing is left. Ancestors that cannot be measured do not clip, nor do those above a Modal the node
 * is in (see isModalHost).
 */
export function visiblePart(node: HostNode, viewport: Viewport | null, rect: Rect): Rect | null {
  let part: Rect | null = rect;
  if (viewport !== null) part = intersect(part, { x: 0, y: 0, width: viewport.width, height: viewport.height });
  for (const a of ancestorsDrawnIn(node)) {
    if (part === null) break;
    if (!a.clipsContent) continue;
    const clip = a.measure();
    if (clip !== null) part = intersect(part, clip);
  }
  return part;
}

/** Visible fraction of the element's area, 0–1. */
export function visibleRatio(node: HostNode, viewport: Viewport | null, rect: Rect | null = node.measure()): number {
  if (hiddenByAncestorStyle(node) || screenNotOnTop(node) !== null) return 0;
  if (rect === null || rect.width <= 0 || rect.height <= 0) return 0;
  const part = visiblePart(node, viewport, rect);
  if (part === null) return 0;
  return Math.min(1, (part.width * part.height) / (rect.width * rect.height));
}

/**
 * The nearest ancestor (or the node itself) with an area: where an element that reports no size is drawn
 * (issue #29: @expo/ui's views report 0 height; their Host may be 0 wide under alignItems: 'center').
 */
export function sizedAncestor(node: HostNode): HostNode | null {
  for (let n: HostNode | null = node; n !== null; n = n.parent) {
    const r = n.measure();
    if (r !== null && r.width > 0 && r.height > 0) return n;
  }
  return null;
}

export function isVisible(node: HostNode, viewport: Viewport | null, rect: Rect | null = node.measure()): boolean {
  return visibleRatio(node, viewport, rect) > 0;
}

/** Visible, with its center not clipped (where a tap at the element goes; issue #45). */
export function isCenterVisible(node: HostNode, viewport: Viewport | null, rect: Rect | null = node.measure()): boolean {
  if (rect === null || !isVisible(node, viewport, rect)) return false;
  const part = visiblePart(node, viewport, rect);
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  return part !== null && cx >= part.x && cx <= part.x + part.width && cy >= part.y && cy <= part.y + part.height;
}

/**
 * Where to touch an element that is only partly visible: the center of its visible part, relative to
 * the element (issue #45). Undefined when its center is visible (touch the center, as before) or
 * nothing of it is.
 */
export function visibleCenterPoint(node: HostNode, viewport: Viewport | null, rect: Rect | null = node.measure()): { x: number; y: number } | undefined {
  if (rect === null || isCenterVisible(node, viewport, rect)) return undefined;
  const part = visiblePart(node, viewport, rect);
  if (part === null || part.width <= 0 || part.height <= 0) return undefined;
  return { x: part.x + part.width / 2 - rect.x, y: part.y + part.height / 2 - rect.y };
}

function describeHost(n: HostNode): string {
  return `<${n.type}${n.testID === undefined ? '' : ` testID="${n.testID}"`}>`;
}

/**
 * Why an element is not visible, in words (issue #2), or null when it is visible. Checked in the order a
 * reader would look: a screen that is not on top, hidden by style (itself or an ancestor), not laid out,
 * no size, outside the window, clipped by a scroll view or `overflow`.
 */
export function invisibleReason(node: HostNode, viewport: Viewport | null, rect: Rect | null = node.measure()): string | null {
  if (screenNotOnTop(node) !== null) return 'it is on a screen that is not on top (another screen covers it)';
  if (node.hiddenByStyle) return 'it is hidden by its style (display: none or opacity: 0)';
  for (const a of ancestorsDrawnIn(node)) {
    if (a.hiddenByStyle) return `an ancestor ${describeHost(a)} is hidden (display: none or opacity: 0), e.g. a screen that is not on top`;
  }
  if (rect === null) return 'it is not laid out (it cannot be measured)';
  if (rect.width <= 0 || rect.height <= 0) return `it has no size (${Math.round(rect.width)}×${Math.round(rect.height)})`;
  if (viewport !== null && !intersectsViewport(rect, viewport)) {
    return `it is outside the window (at ${Math.round(rect.x)},${Math.round(rect.y)}; the window is ${Math.round(viewport.width)}×${Math.round(viewport.height)}): scroll to it`;
  }
  if (visiblePart(node, viewport, rect) === null) return 'it is clipped by a scroll view or an `overflow` ancestor: scroll to it';
  return null;
}
