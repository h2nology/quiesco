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
 * its characters; `'focused'`: which element has the input focus.
 */
export type TreeField = 'truncated' | 'focused';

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
  /** With `include: ['focused']`: true on the element that has the input focus, absent on the others. */
  focused?: boolean;
  children: TreeNode[];
}
