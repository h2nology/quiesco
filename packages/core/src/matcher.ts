/**
 * User-facing matcher: like the protocol Matcher, but `id` / `text` / `label` accept a RegExp, and a
 * bare string means a testID (`app.tap('submit')`).
 */
import type { Matcher, SemanticType, TextMatch } from '@quiesco/protocol';

export type TextQuery = string | RegExp;

export interface ElementQuery {
  /** testID: exact string or RegExp. */
  id?: TextQuery;
  /** Text of the element's subtree (the deepest matching element is returned). */
  text?: TextQuery;
  /** accessibilityLabel / aria-label. */
  label?: TextQuery;
  /** accessibilityRole / role. */
  role?: string;
  /**
   * A semantic type (`'button'`, `'input'`, `'switch'`, ...: the same on every platform), a host
   * component type (`'RCTView'`, `'div'`) or the displayName of a component rendering the element.
   */
  type?: SemanticType | (string & {});
  /** Some descendant matches (Detox `withDescendant`). */
  has?: ElementQuery | string;
  /** The element itself does not match. */
  not?: ElementQuery | string;
  /**
   * The element matches at least one of these (and this matcher's other fields): "the list, the empty
   * message or the error". An alternative takes no `within` / `visible` / `index`; the outer matcher does. The
   * result's `alternative` is the index of the one that matched.
   */
  anyOf?: readonly (ElementAlternative | string)[];
  /** Inside the single element matched by this matcher (Detox `withAncestor`). */
  within?: ElementQuery | string;
  /**
   * Only elements that are visible (`true`) or not (`false`), as `expectVisible` decides: on screen, not
   * hidden by style, not on a screen kept mounted below the current one. Applied before `index`, so
   * `{ id: 'likeBtn', visible: true, index: 0 }` is the first visible one.
   */
  visible?: boolean;
  /** n-th match (0-based) in render order, the same order on every platform. */
  index?: number;
}

/** An alternative of `anyOf`: an `ElementQuery` without `within` / `visible` / `index`, which go on the matcher that has the `anyOf`. */
export type ElementAlternative = Omit<ElementQuery, 'within' | 'visible' | 'index'>;

export type MatcherInput = ElementQuery | string;

export function toTextMatch(t: TextQuery): TextMatch {
  return typeof t === 'string' ? t : { regex: { source: t.source, flags: t.flags } };
}

export function toMatcher(input: MatcherInput): Matcher {
  if (typeof input === 'string') return { id: input };
  const m: Matcher = {};
  if (input.id !== undefined) m.id = toTextMatch(input.id);
  if (input.text !== undefined) m.text = toTextMatch(input.text);
  if (input.label !== undefined) m.label = toTextMatch(input.label);
  if (input.role !== undefined) m.role = input.role;
  if (input.type !== undefined) m.type = input.type;
  if (input.has !== undefined) m.has = toMatcher(input.has);
  if (input.not !== undefined) m.not = toMatcher(input.not);
  if (input.anyOf !== undefined) {
    if (!Array.isArray(input.anyOf) || input.anyOf.length === 0) throw new TypeError('anyOf must be a list of at least one matcher');
    m.anyOf = input.anyOf.map((alternative: ElementAlternative | string) => {
      // A variable typed ElementQuery is still accepted by the type: checked here.
      const a: ElementQuery | string = alternative;
      if (typeof a !== 'string' && (a.within !== undefined || a.index !== undefined || a.visible !== undefined)) throw new TypeError('an anyOf alternative takes no within / index / visible: put them on the matcher that has the anyOf');
      return toMatcher(a);
    });
  }
  if (input.within !== undefined) m.within = toMatcher(input.within);
  if (input.visible !== undefined) m.visible = input.visible;
  if (input.index !== undefined) m.index = input.index;
  return m;
}
