import type { JsonValue } from './json.js';
import type { SemanticType } from './matcher.js';

/** Rectangle in the platform's logical units (dp on Android, pt on iOS, CSS px on web), window coordinates. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What the agent reports about a matched element. */
export interface ElementSummary {
  /** Host component type, e.g. `RCTView`, `RCTText`, `div`. */
  type: string;
  testID?: string;
  text: string;
  role?: string;
  label?: string;
  rect: Rect | null;
  visible: boolean;
  /**
   * Visible fraction of the element's area (0–1): the part inside the window and inside every
   * ancestor that clips its content (scroll views, `overflow: hidden`). 0 when hidden by style.
   */
  visibleRatio: number;
  /** Platform-independent kind, when the element is one of SEMANTIC_TYPES. */
  semanticType?: SemanticType;
  /** Has the input focus (text inputs; the focused DOM element on the web). */
  focused: boolean;
  /** False when disabled (`disabled`, `accessibilityState.disabled`, `aria-disabled`, `editable={false}`). */
  enabled: boolean;
  /** Checked state of switches, checkboxes and radios (`accessibilityState.checked`, `aria-checked`, Switch `value`). */
  checked?: boolean | 'mixed';
  /** Selected state of tabs, segments and menu items (`accessibilityState.selected`, `aria-selected`). */
  selected?: boolean;
  /** For a matcher with `anyOf`: the index of the first alternative this element matches. */
  alternative?: number;
  /** Current value: TextInput text, Switch / Slider / Picker value, or `accessibilityValue`. */
  value?: JsonValue;
  /** Serializable subset of the element's props (functions and React elements are dropped). */
  props: Record<string, JsonValue>;
}

/**
 * One entry of the condensed element list in failure evidence (issue #2): only elements with a testID, a
 * label or text of their own, in tree order.
 */
export interface ElementBrief {
  type: string;
  testID?: string;
  label?: string;
  /** Text of the element itself (not its descendants). */
  text?: string;
  role?: string;
  visible: boolean;
  /** Why it is not visible (see the failure messages). */
  hidden?: string;
  /** Rounded rect. */
  rect?: Rect;
}

/**
 * What `getTree` adds to the nodes when asked (`include`). `'truncated'`: whether a text shows all of
 * its characters; `'focused'`: which element has the input focus; `'style'`: colors and font size;
 * `'clickable'`: which elements take a press, and where; `'visibility'`: how much of an element is in
 * sight and whether another one covers it.
 */
export type TreeField = 'truncated' | 'focused' | 'style' | 'clickable' | 'visibility';

/** Space taken from each side of the window, in logical units. */
export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** Colors and font size of a tree node (`include: ['style']`). */
export interface TreeStyle {
  /** Text color, on texts. */
  color?: string;
  backgroundColor?: string;
  /** Font size in logical units, on texts; on native before the system font scale is applied. */
  fontSize?: number;
}

/** The window the app draws in (`getWindowInfo`), in logical units and window coordinates. */
export interface WindowInfo {
  width: number;
  height: number;
  /**
   * What the system keeps for itself at the edges: status bar, notch, home indicator, navigation bar.
   * Absent when it cannot be told (iOS / Android: the app's `@quiesco/native` is older than this).
   */
  safeArea?: Insets;
  /** The software keyboard's rect while it is shown, else null. Always null on the web. */
  keyboard: Rect | null;
}

/** Compact element tree for diagnostics (`getTree`). */
export interface TreeNode {
  type: string;
  testID?: string;
  text?: string;
  role?: string;
  semanticType?: SemanticType;
  /** Rounded rect. */
  rect?: Rect;
  /**
   * With `include: ['truncated']`, on a text: true when some of its characters are not drawn (cut off by
   * `numberOfLines`, an ellipsis or its own box), false when all are. Absent where it cannot be told: not
   * a text, a text another text draws, or a text the platform cannot answer for.
   */
  truncated?: boolean;
  /**
   * With `include: ['truncated']`, on the web: true on a text that is drawn outside its box (more text
   * than room, and nothing hides it). Absent otherwise, and always on iOS and Android, where a text is
   * cut at its box.
   */
  overflows?: boolean;
  /** With `include: ['focused']`: true on the element that has the input focus, absent on the others. */
  focused?: boolean;
  /**
   * With `include: ['style']`: the colors and the font size the element has. Native: the ones its style
   * gives it (a text nested in a text takes them from the outer one); web: the computed ones. Absent
   * when it has none of them.
   */
  style?: TreeStyle;
  /** With `include: ['clickable']`: true on an enabled element that takes a press, absent on the others. */
  clickable?: boolean;
  /** With `include: ['clickable']`, on a clickable element with a `hitSlop`: the rounded rect a press is taken in. */
  hitRect?: Rect;
  /**
   * With `include: ['visibility']`: the visible fraction of the element's area (0–1): the part inside
   * the window and inside every ancestor that clips its content. Absent without a rect.
   */
  visibleRatio?: number;
  /**
   * With `include: ['visibility']`: true when a touch at the middle of the element's visible part would
   * reach another element that is neither inside it nor around it. Absent when nothing covers it.
   */
  obscured?: boolean;
  children: TreeNode[];
}
