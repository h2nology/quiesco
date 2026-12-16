/** Geometry shared by the action performers: centers, hit testing, element descriptions. */
import type { Rect } from '@quiesco/protocol';

import type { HostNode } from '../fiber-adapter';
import { isModalHost } from '../query/visibility';

export function center(r: Rect): { x: number; y: number } {
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

export function contains(r: Rect, p: { x: number; y: number }): boolean {
  return p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;
}

/** Whether `a` is `b` or one of its ancestors (compared as rendered elements, not objects). */
export function isAncestor(a: HostNode, b: HostNode): boolean {
  for (let n: HostNode | null = b; n !== null; n = n.parent) if (a.isSameElement(n)) return true;
  return false;
}

export function describe(n: HostNode): string {
  const id = n.testID !== undefined ? ` testID="${n.testID}"` : '';
  const text = n.displayText !== '' ? ` text="${n.displayText.slice(0, 40)}"` : '';
  return `<${n.type}${id}${text}>`;
}

/** Whether `n` is one of the hosts under `roots` (compared as rendered elements). */
function within(roots: readonly HostNode[], n: HostNode): boolean {
  const visit = (r: HostNode): boolean => r.isSameElement(n) || r.children.some(visit);
  return roots.some(visit);
}

/** A component above `n` (up to the root) whose name matches `re`. */
function ownedBy(n: HostNode, re: RegExp): boolean {
  for (let h: HostNode | null = n; h !== null; h = h.parent) if (h.ownerNames().some((name) => re.test(name))) return true;
  return false;
}

/**
 * What covers an element, for ELEMENT_OBSCURED. The hit test sees the whole app, also what React Native
 * draws over it outside <QuiescoRoot> (issue #38): LogBox's toast is named as such (dev builds keep the
 * component names, and LogBox exists only there).
 */
export function describeCover(top: HostNode, scoped: readonly HostNode[]): string {
  if (within(scoped, top)) return describe(top) + whereIs(top);
  if (ownedBy(top, /LogBox/)) {
    return `React Native's LogBox ${describe(top)}: the toast a console.error opened (appErrors.logBox: 'clear', the default, removes it on every soft reset; fix the error in the app)`;
  }
  return `${describe(top)}, drawn over the app outside <QuiescoRoot>`;
}

/**
 * For a cover with nothing of its own to name it by (a plain `<RCTView>`): its rect, the component that
 * renders it and the nearest ancestor with a testID or label, so it can be found in the app.
 */
function whereIs(n: HostNode): string {
  if (n.testID !== undefined || n.displayText !== '') return '';
  const parts: string[] = [];
  const r = n.measure();
  if (r !== null) parts.push(`at x=${Math.round(r.x)} y=${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}`);
  for (let h: HostNode | null = n; h !== null; h = h.parent) {
    const name = h.ownerNames()[0];
    if (name !== undefined) {
      parts.push(`rendered by ${name}`);
      break;
    }
  }
  for (let h: HostNode | null = n.parent; h !== null; h = h.parent) {
    if (h.testID !== undefined || h.label !== undefined) {
      parts.push(`inside ${h.testID !== undefined ? `testID="${h.testID}"` : `label="${(h.label ?? '').slice(0, 40)}"`}`);
      break;
    }
  }
  return parts.length > 0 ? ` (${parts.join(', ')})` : '';
}

/** Hosts in the order they are drawn: by `zIndex` among siblings, then by render order. */
function drawOrder(hosts: readonly HostNode[]): readonly HostNode[] {
  if (hosts.every((h) => (h.zIndex ?? 0) === 0)) return hosts;
  return hosts
    .map((h, i) => ({ h, i }))
    .sort((a, b) => (a.h.zIndex ?? 0) - (b.h.zIndex ?? 0) || a.i - b.i)
    .map((e) => e.h);
}

/**
 * Topmost host node whose rect contains `p`: later in render order = drawn on top, and a sibling with a
 * higher `zIndex` over one with a lower (elevation is not considered). `pointerEvents: none` removes a
 * subtree, `box-none` only the node itself. A host that clips its content (scroll view, `overflow`) hides
 * its descendants outside its rect (issue #45).
 *
 * A React Native `<Modal>` is presented over the app (issue #131; see isModalHost): it is tested after
 * everything outside it, wherever it is in the tree, and no ancestor of it clips or hides it.
 *
 * `measure`: where a host is, for a caller that tests many points on one tree and keeps the rects.
 */
export function hitTest(roots: readonly HostNode[], p: { x: number; y: number }, measure: (n: HostNode) => Rect | null = (n) => n.measure()): HostNode | null {
  let top: HostNode | null = null;
  // Modals found on the way, in render order: a later one is presented over an earlier one.
  const modals: HostNode[] = [];
  /** `cut`: an ancestor clips, hides or disables this subtree at `p`; only the Modals in it are looked for. */
  const test = (n: HostNode, cut: boolean): void => {
    const pe = n.props['pointerEvents'];
    const off = cut || n.hiddenByStyle || pe === 'none';
    const r = measure(n);
    const inside = r !== null && r.width > 0 && r.height > 0 && contains(r, p);
    if (!off && pe !== 'box-none' && inside) top = n;
    const below = off || (n.clipsContent && r !== null && !inside);
    for (const c of drawOrder(n.children)) visit(c, below);
  };
  const visit = (n: HostNode, cut: boolean): void => {
    if (isModalHost(n)) modals.push(n);
    else test(n, cut);
  };
  for (const r of drawOrder(roots)) visit(r, false);
  for (let i = 0; i < modals.length; i++) test(modals[i] as HostNode, false);
  return top;
}
