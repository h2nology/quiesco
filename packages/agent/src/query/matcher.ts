/**
 * Matcher evaluation over the HostNode tree (requirements.md §6.1).
 *
 * - `id` / `label` / `role` compare the host's own props; `id` / `text` / `label` accept a regex.
 * - `type` is a semantic type, a host type or the name of a component rendering the host (semantic.ts).
 * - `has`: some descendant matches. `not`: the node itself does not match. `anyOf`: the node matches
 *   one of the alternatives (issue #134), besides the matcher's other fields.
 * - `text` compares the concatenated text of the node's subtree. Because a container's text includes
 *   its children's text, only the DEEPEST matching nodes are returned: a node is dropped when one of
 *   its descendants also satisfies the whole matcher (e.g. `{ text: 'Login' }` returns the RCTText,
 *   not every View wrapping it). With `anyOf` the rule holds per alternative: a node that matches
 *   through an alternative without `text` stays, whatever its descendants match.
 * - `within` restricts the search to descendants of the single element it matches.
 * - `visible` keeps the elements `expectVisible` would (or would not) call visible; it needs the viewport.
 * - Results are in render (pre-order) order; `index` picks one of them, after `visible`.
 */
import type { ElementSummary, Matcher, TextMatch } from '@quiesco/protocol';

import { QuiescoError } from '../errors';
import type { HostNode, Viewport } from '../fiber-adapter';
import { matchesType, widgetLabel } from './semantic';
import { isVisible } from './visibility';

export function toRegExp(m: TextMatch): RegExp | string {
  return typeof m === 'string' ? m : new RegExp(m.regex.source, m.regex.flags);
}

function textMatches(value: string | undefined, pattern: TextMatch): boolean {
  if (value === undefined) return false;
  const p = toRegExp(pattern);
  if (typeof p === 'string') return value === p;
  p.lastIndex = 0;
  return p.test(value);
}

/**
 * Whether `node` itself satisfies the matcher: its own fields, `has` and `not` (`within` / `index`
 * select among nodes and are not considered here).
 */
export function matchesSelf(node: HostNode, m: Matcher): boolean {
  if (m.id !== undefined && !textMatches(node.testID, m.id)) return false;
  if (m.role !== undefined && node.role !== m.role) return false;
  if (m.label !== undefined && !textMatches(widgetLabel(node), m.label)) return false;
  if (m.text !== undefined && !textMatches(node.text, m.text)) return false;
  if (m.type !== undefined && !matchesType(node, m.type)) return false;
  if (m.has !== undefined && !hasMatchingDescendant(node, m.has)) return false;
  if (m.not !== undefined && matchesSelf(node, m.not)) return false;
  if (m.anyOf !== undefined && !m.anyOf.some((a) => matchesSelf(node, a))) return false;
  return true;
}

/** Whether `text` decides the match somewhere in `m` (its own, or an alternative's). */
function usesText(m: Matcher): boolean {
  return m.text !== undefined || m.anyOf?.some(usesText) === true;
}

/**
 * The alternatives of `m.anyOf` that `node` (which matches `m`) is a result for, by index: it matches the
 * alternative, and when the alternative goes by text, no descendant matches `m` through it as well (the
 * deepest-match rule, per alternative).
 */
function alternativesOf(node: HostNode, m: Matcher): number[] {
  const { anyOf, ...base } = m;
  if (anyOf === undefined) return [];
  const out: number[] = [];
  for (const [i, a] of anyOf.entries()) {
    if (!matchesSelf(node, a)) continue;
    if (usesText(a) && hasMatchingDescendant(node, { ...base, anyOf: [a] })) continue;
    out.push(i);
  }
  return out;
}

/** For a matcher with `anyOf`: the index of the first alternative `node` is a result for (issue #134). */
export function matchedAlternative(node: HostNode, m: Matcher): number | undefined {
  return alternativesOf(node, m)[0];
}

/** Whether `node` (which matches `m`) is a result: not when a descendant is the deeper match of a `text`. */
function isDeepestMatch(node: HostNode, m: Matcher): boolean {
  if (m.text !== undefined) return !hasMatchingDescendant(node, m);
  return m.anyOf === undefined || alternativesOf(node, m).length > 0;
}

function* preorder(nodes: readonly HostNode[]): Generator<HostNode> {
  const stack = [...nodes].reverse();
  while (stack.length > 0) {
    const n = stack.pop() as HostNode;
    yield n;
    for (let i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i] as HostNode);
  }
}

function hasMatchingDescendant(node: HostNode, m: Matcher): boolean {
  for (const d of preorder(node.children)) if (matchesSelf(d, m)) return true;
  return false;
}

/**
 * The window size for `visible` in a matcher (null: not known, only clipping ancestors and style count).
 * A function, so the size is read only when a matcher asks for visibility.
 */
export type ViewportSource = () => Viewport | null;

/** All nodes matching `m` (ignoring `index`) under `roots`. Throws if `within` is missing or ambiguous. */
export function findAllIgnoringIndex(roots: readonly HostNode[], m: Matcher, viewport?: ViewportSource): HostNode[] {
  let scope = roots;
  if (m.within !== undefined) scope = resolveOne(roots, m.within, undefined, viewport).children;
  const out: HostNode[] = [];
  const vp = m.visible === undefined ? null : (viewport?.() ?? null);
  for (const n of preorder(scope)) {
    if (!matchesSelf(n, m)) continue;
    if (!isDeepestMatch(n, m)) continue;
    if (m.visible !== undefined && isVisible(n, vp) !== m.visible) continue;
    out.push(n);
  }
  return out;
}

/**
 * Elements for `m`. With `index`, at most one element (empty if out of range).
 * Assertions use this directly and apply their own semantics to the count.
 */
export function findAll(roots: readonly HostNode[], m: Matcher, viewport?: ViewportSource): HostNode[] {
  const all = findAllIgnoringIndex(roots, m, viewport);
  if (m.index === undefined) return all;
  const picked = all[m.index];
  return picked === undefined ? [] : [picked];
}

export type Summarizer = (node: HostNode) => ElementSummary;

/**
 * Exactly one element, for actions and `within`: ELEMENT_NOT_FOUND / MULTIPLE_MATCHES otherwise.
 * `summarize` is used to list the candidates in MULTIPLE_MATCHES.
 */
export function resolveOne(roots: readonly HostNode[], m: Matcher, summarize?: Summarizer, viewport?: ViewportSource): HostNode {
  const found = findAll(roots, m, viewport);
  if (found.length === 0) throw new QuiescoError('ELEMENT_NOT_FOUND', `No element matches ${describeMatcher(m)}`, { matcher: m });
  if (found.length > 1) {
    throw new QuiescoError(
      'MULTIPLE_MATCHES',
      `${found.length} elements match ${describeMatcher(m)}; add \`visible: true\`, \`index\` or a more specific matcher`,
      { matcher: m, matches: summarize === undefined ? [] : found.map(summarize) },
    );
  }
  return found[0] as HostNode;
}

/**
 * For "nothing matches": the same matcher with `text` read as `label` (or the other way round) finds
 * something. An element with only an accessibilityLabel has no text, a common surprise. Empty otherwise.
 */
export function swappedTextLabelHint(roots: readonly HostNode[], m: Matcher, viewport?: ViewportSource): string {
  const swap = (from: 'text' | 'label', to: 'text' | 'label'): string => {
    const value = m[from];
    if (value === undefined || m[to] !== undefined) return '';
    const other: Matcher = { ...m, [to]: value };
    delete other[from];
    let n: number;
    try {
      n = findAll(roots, other, viewport).length;
    } catch {
      return '';
    }
    if (n === 0) return '';
    const what = n === 1 ? 'an element has' : `${n} elements have`;
    return `; ${what} ${fmt(value)} as its ${to === 'label' ? 'accessibility label' : 'text'}: match it with ${describeMatcher(other)}`;
  };
  return swap('text', 'label') || swap('label', 'text');
}

function fmt(t: TextMatch): string {
  return typeof t === 'string' ? JSON.stringify(t) : `/${t.regex.source}/${t.regex.flags}`;
}

/** Human-readable matcher, e.g. `{ id: "submit", within: { id: "form" } }`. */
export function describeMatcher(m: Matcher): string {
  const parts: string[] = [];
  if (m.id !== undefined) parts.push(`id: ${fmt(m.id)}`);
  if (m.text !== undefined) parts.push(`text: ${fmt(m.text)}`);
  if (m.label !== undefined) parts.push(`label: ${fmt(m.label)}`);
  if (m.role !== undefined) parts.push(`role: ${JSON.stringify(m.role)}`);
  if (m.type !== undefined) parts.push(`type: ${JSON.stringify(m.type)}`);
  if (m.has !== undefined) parts.push(`has: ${describeMatcher(m.has)}`);
  if (m.not !== undefined) parts.push(`not: ${describeMatcher(m.not)}`);
  if (m.anyOf !== undefined) parts.push(`anyOf: [${m.anyOf.map(describeMatcher).join(', ')}]`);
  if (m.within !== undefined) parts.push(`within: ${describeMatcher(m.within)}`);
  if (m.visible !== undefined) parts.push(`visible: ${m.visible}`);
  if (m.index !== undefined) parts.push(`index: ${m.index}`);
  return `{ ${parts.join(', ')} }`;
}
