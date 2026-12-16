import type { Rect, TreeStyle } from '@quiesco/protocol';

/**
 * Renderer-independent element model. This is the ONLY shape the rest of the agent sees;
 * Fiber objects never leave `fiber-adapter/` (requirements.md §3-3).
 */
export interface HostNode {
  /** Host component type: `RCTView`, `RCTText`, `div`, ... */
  readonly type: string;
  /** Raw React props of the host fiber (read-only view; may contain functions / elements). */
  readonly props: Readonly<Record<string, unknown>>;
  /** `testID` (native) or `data-testid` (react-native-web). */
  readonly testID: string | undefined;
  /** `accessibilityLabel` / `aria-label`. */
  readonly label: string | undefined;
  /** `accessibilityRole` / `role`. */
  readonly role: string | undefined;
  /** Concatenated text of this node's subtree, in render order. */
  readonly text: string;
  /** Text directly inside this node, excluding text of child host nodes (e.g. an RCTText's own string). */
  readonly ownText: string;
  /**
   * `text` for people to read (summaries, error messages): separate texts are joined with a space,
   * the runs of one text are not (`<Text>a<Text>b</Text></Text>` → `ab`). Matching uses `text`.
   */
  readonly displayText: string;
  /** `display: none` or `opacity: 0` on this node itself (ancestors are not considered). */
  readonly hiddenByStyle: boolean;
  /**
   * Whether this host clips its descendants to its own bounds: scroll views, and `overflow` other
   * than `visible` (style on native, computed style on the web).
   */
  readonly clipsContent: boolean;
  /**
   * `zIndex` of this host (style on native, computed style on the web), 0 without one: among siblings a
   * higher one is drawn over a lower one, whatever their order.
   */
  readonly zIndex: number;
  /**
   * True for the hosts a portal renders (`createPortal`; react-native-web's Modal): they are in a
   * container of their own, not inside the parent host, which neither clips nor hides them.
   */
  readonly inPortal: boolean;
  /**
   * True when no component (function / class / forwardRef / memo) sits between this host and its
   * parent host: it was created in the same render as the parent, e.g. the `<input>` inside
   * react-native-web's Switch root `<div>`. Structural, so it survives minification.
   */
  readonly renderedWithParent: boolean;
  readonly parent: HostNode | null;
  readonly children: readonly HostNode[];
  /** Window coordinates in logical units (dp / pt / CSS px), or null if the node cannot be measured. */
  measure(): Rect | null;
  /** React view tag of the underlying native view (Fabric), or null (web, unmounted). */
  nativeTag(): number | null;
  /**
   * For a text nested in another text on native (`<Text>a <Text>link</Text></Text>`, issue #136): it has
   * no view of its own, its characters are drawn by the outer text. Null for every other element.
   */
  textRun?(): TextRun | null;
  /**
   * For a text: whether some of its characters are not drawn (cut off by `numberOfLines`, an ellipsis or
   * its box). Null when that cannot be told: not a text, a text nested in another one (its paragraph
   * answers), or, on native, a text FiberAdapter.locateTextEnds got no answer for.
   */
  truncated?(): boolean | null;
  /**
   * Web: whether the text is drawn outside its box (more content than room, `overflow: visible`). Never
   * on native, where a text view cuts its text at its box (that is `truncated`).
   */
  overflows?(): boolean;
  /**
   * The colors and the font size of the element (`getTree({ include: ['style'] })`). Native: what its
   * style says, and for a text nested in a text what the outer ones say where its own is silent.
   */
  style?(): TreeStyle;
  /** Native: what FiberAdapter.locateTextEnds asks for this text; null for what is not a text with a view. */
  textEndProbe?(): TextEndProbe | null;
  /**
   * Whether `other` is the same rendered element. HostNode objects are rebuilt on every tree walk, so
   * identity is the underlying host instance (Fabric instance / DOM element), not the object.
   */
  isSameElement(other: HostNode): boolean;
  /**
   * Merged props of the composite components that render this host directly (between it and the
   * nearest ancestor host), nearest first. E.g. a Pressable's `disabled`, a TextInput's `value`.
   */
  ownerProps(): Readonly<Record<string, unknown>>;
  /**
   * Names of the composite components that render this host directly (between it and the nearest
   * ancestor host), nearest first. Only named components appear; release builds minify function
   * names, so only explicit `displayName`s (Pressable, TextInput, ...) are reliable there.
   */
  ownerNames(): readonly string[];
  /**
   * Current text of a text input (native: the `text` prop TextInput passes to its host, i.e. the value
   * or the last typed text; web: the DOM element's live `value`). Undefined for other elements.
   */
  inputValue(): string | undefined;
  /**
   * Give the element the input focus (text inputs). Web: DOM `focus()` and the caret moved to the end;
   * native: the host instance's `focus()`. False when the element cannot be focused this way.
   */
  focus(): boolean;
  /** Whether the element has the input focus (focused text input; `document.activeElement` on the web). */
  isFocused(): boolean;
  /** Nearest component (this host or an ancestor, up to the root) with a function prop `name`. */
  findHandler(name: string): HandlerRef | null;
  /**
   * Nearest fiber (this host, then its ancestors, at most `maxDepth` fibers up) whose props satisfy
   * `test`, with the name of its component (null for hosts and anonymous components). Used to find the
   * component behind a control (Slider, Picker, ...) by the shape of its props. `test` also gets the
   * component name, so a test that never matches can list what was searched (diagnostics).
   */
  findProps(test: PropsTest, maxDepth?: number): PropsRef | null;
  /** Nearest ancestor class component instance with a method `name` (e.g. ScrollView's `scrollTo`). */
  findInstance(method: string): InstanceRef | null;
}

/** Where a nested text is within the text that draws it (issue #136). */
export interface TextRun {
  /** The outermost text: the one with a native view. */
  paragraph: HostNode;
  /** The run's characters in the paragraph's string, in UTF-16 units. */
  start: number;
  length: number;
  /**
   * Whether `measure()` gives the place of the run itself (asked from @quiesco/native). False: it gives
   * the paragraph's rect, which says whether the run can be on screen but not where to touch it.
   */
  located: boolean;
}

/** What to ask @quiesco/native (`textRects`) to know whether a text is drawn to its ends. */
export interface TextEndProbe {
  /** The text view. */
  tag: number;
  /** Where the answer is kept (HostPlatform.textEnds). */
  key: string;
  /** Flat `[start, length, start, length]`: the first and the last character it draws. */
  ranges: number[];
  /** The view's rect. */
  at: Rect;
}

export interface HandlerRef {
  fn: (...args: unknown[]) => unknown;
  /** All props of the component that owns the handler (for `disabled`, sibling handlers, ...). */
  props: Readonly<Record<string, unknown>>;
}

export type PropsTest = (props: Readonly<Record<string, unknown>>, name: string | null, depth: number) => boolean;

export interface PropsRef {
  props: Readonly<Record<string, unknown>>;
  name: string | null;
  /** Fibers above the start (0 = the start fiber itself). */
  depth: number;
}

/**
 * A component that renders no host element of its own (e.g. Android's DateTimePicker, which opens a
 * system dialog imperatively and renders null). Only value actions can target it (Phase 6.3).
 */
export interface CompositeNode {
  readonly name: string | null;
  readonly props: Readonly<Record<string, unknown>>;
  readonly testID: string | undefined;
  /** Whether it renders any host element. */
  readonly rendersHost: boolean;
  findProps(test: PropsTest, maxDepth?: number): PropsRef | null;
}

export interface InstanceRef {
  /** Call the method on the instance. */
  call(...args: unknown[]): unknown;
  /** Top-level host nodes rendered by the component (e.g. the native scroll view). */
  hostNodes(): HostNode[];
  /** The component instance itself, for reading documented-but-internal state (e.g. list metrics). */
  raw(): Record<string, unknown>;
}

export type RendererKind = 'native' | 'web';

export interface RendererInfo {
  id: number;
  packageName: string;
  version: string;
  /** 0 = production, 1 = development (React DevTools convention). */
  bundleType: number;
  kind: RendererKind;
  supported: boolean;
}

export interface AdapterDiagnostics {
  /** `existing`: wrapped a hook installed by React DevTools; `installed`: we installed a minimal hook. */
  hookSource: 'existing' | 'installed' | 'none';
  schedulerPatched: boolean;
  renderers: RendererInfo[];
  rootCount: number;
  /** Problems the user must fix (e.g. the agent was imported after React Native's renderer). */
  problems: string[];
  /** Non-fatal notices (e.g. untested renderer version). */
  warnings: string[];
}

/** Window size in the same units as `HostNode.measure()`. */
export interface Viewport {
  width: number;
  height: number;
}
