/**
 * Build the renderer-independent HostNode tree from fiber roots.
 * Rules (docs/spikes/07-web-fiber-query.md "查询规则"):
 * - Only HostComponent fibers become nodes; composite fibers are transparent.
 * - Text = HostText fibers + `memoizedProps.children` (string/number) of hosts WITHOUT child fibers
 *   (react-dom's shouldSetTextContent case; reading it only when there are no child fibers avoids
 *   double counting on Fabric). Native: else a string `text` prop of such a host (HostPlatform.propText).
 * - HostSingleton (html/head/body) is transparent; HostHoistable (<title>, <link>, ...) is skipped.
 */
import type { Rect, TreeStyle } from '@quiesco/protocol';

import type { Fiber } from './fiber';
import { WorkTag, isObject, walkSiblings } from './fiber';
import type { HostPlatform } from './host';
import { textRunKey } from './host';
import { endsCut, textEndRanges } from './text-ends';
import type { CompositeNode, HandlerRef, HostNode, InstanceRef, PropsRef, PropsTest, TextEndProbe, TextRun } from './types';

class Node implements HostNode {
  readonly type: string;
  readonly props: Readonly<Record<string, unknown>>;
  readonly testID: string | undefined;
  readonly label: string | undefined;
  readonly role: string | undefined;
  readonly hiddenByStyle: boolean;
  readonly clipsContent: boolean;
  readonly zIndex: number;
  readonly renderedWithParent: boolean;
  readonly children: Node[] = [];
  text = '';
  ownText = '';
  displayText = '';
  /**
   * Issue #136: where this host is in its parent host's string as the native text lays it out, in UTF-16
   * units: a nested text counts with its characters, any other host (an inline view) as one.
   */
  runStart = 0;
  runLength = 0;
  /**
   * The string this host's text view lays out, as @quiesco/native counts it: its own text and that of
   * the texts nested in it, without inline views.
   */
  laidText = '';
  /** Its text came from a `text` prop (HostPlatform.propText): a virtual child its parent draws. */
  textFromProp = false;

  constructor(
    private readonly fiber: Fiber,
    private readonly platform: HostPlatform,
    readonly parent: Node | null,
    viaComponent: boolean,
    readonly inPortal: boolean,
  ) {
    const props = isObject(fiber.memoizedProps) ? fiber.memoizedProps : {};
    this.type = typeof fiber.type === 'string' ? fiber.type : String(fiber.type);
    this.props = props;
    this.testID = platform.testID(props);
    this.label = platform.label(props);
    this.role = platform.role(props);
    this.hiddenByStyle = platform.hiddenByStyle(fiber, props);
    this.clipsContent = platform.clipsContent(this.type, fiber, props);
    this.zIndex = platform.zIndex(fiber, props);
    this.renderedWithParent = parent !== null && !viaComponent;
  }

  ownerNames(): readonly string[] {
    const out: string[] = [];
    for (let f = this.fiber.return; f !== null && !isHostBoundary(f); f = f.return) {
      const name = componentName(f.type);
      if (name !== null && !out.includes(name)) out.push(name);
    }
    return out;
  }

  isFocused(): boolean {
    return this.platform.isFocused(this.fiber);
  }

  focus(): boolean {
    return this.platform.focus(this.fiber);
  }

  inputValue(): string | undefined {
    return this.platform.inputValue(this.type, this.fiber, this.props as Record<string, unknown>);
  }

  measure(): Rect | null {
    const own = this.platform.measure(this.fiber);
    if (own !== null && own.width > 0 && own.height > 0) return own;
    // react-native-uitextview's RNUITextViewChild has no frame of its own (0×0): its parent draws the
    // text, so the text is where the parent is.
    if (this.textFromProp && this.parent !== null) {
      const at = this.parent.measure();
      if (at !== null && at.width > 0 && at.height > 0) return at;
    }
    // Issue #136: a text nested in a text has no view, so no rect of its own.
    const run = this.runInParagraph();
    if (run === null) return own;
    const at = run.paragraph.measure();
    if (at === null || at.width <= 0 || at.height <= 0) return own;
    const tag = run.paragraph.nativeTag();
    const rel = tag === null ? undefined : this.platform.textRuns?.get(textRunKey(tag, run.start, run.length, at, run.paragraph.text));
    // Not known (not asked yet, or the app's native part cannot tell): somewhere in its paragraph.
    if (rel === undefined || rel.width < 0) return at;
    // Not drawn at all (cut off by numberOfLines): no size, as before.
    if (rel.width <= 0 || rel.height <= 0) return own;
    return { x: at.x + rel.x, y: at.y + rel.y, width: rel.width, height: rel.height };
  }

  /** This nested text's characters in the outermost text (the one with a view); null for other hosts. */
  private runInParagraph(): { paragraph: Node; start: number; length: number } | null {
    if (this.platform.textRuns === undefined || !this.platform.inlineText(this.type)) return null;
    let start = this.runStart;
    let p = this.parent;
    for (; p !== null && this.platform.inlineText(p.type); p = p.parent) start += p.runStart;
    return p === null || this.runLength === 0 ? null : { paragraph: p, start, length: this.runLength };
  }

  /**
   * For a text with a view of its own (not nested in another text): what to ask @quiesco/native for to
   * know whether all of it is drawn, and the key the answer is kept under (HostPlatform.textEnds).
   */
  textEndProbe(): TextEndProbe | null {
    if (this.platform.inlineText(this.type)) return null;
    const ranges = textEndRanges(this.laidText);
    if (ranges === null) return null;
    const tag = this.nativeTag();
    const at = this.measure();
    if (tag === null || at === null || at.width <= 0 || at.height <= 0) return null;
    return { tag, key: textRunKey(tag, 0, this.laidText.length, at, this.laidText), ranges, at };
  }

  style(): TreeStyle {
    const p = this.platform;
    const inline = p.inlineText(this.type);
    const own = p.styleOf(this.fiber, this.props as Record<string, unknown>, inline || textEndRanges(this.laidText) !== null);
    if (p.kind !== 'native' || !inline) return own;
    // A nested text is drawn with the outer texts' color and size where it has none of its own.
    for (let a = this.parent; a !== null && (own.color === undefined || own.fontSize === undefined); a = a.parent) {
      const outer = p.styleOf(a.fiber, a.props as Record<string, unknown>, true);
      if (own.color === undefined && outer.color !== undefined) own.color = outer.color;
      if (own.fontSize === undefined && outer.fontSize !== undefined) own.fontSize = outer.fontSize;
      if (!p.inlineText(a.type)) break;
    }
    return own;
  }

  overflows(): boolean {
    if (this.platform.textFit === undefined || this.platform.inlineText(this.type) || textEndRanges(this.laidText) === null) return false;
    return this.platform.textFit(this.fiber) === 'over';
  }

  truncated(): boolean | null {
    if (this.platform.inlineText(this.type) || textEndRanges(this.laidText) === null) return null;
    if (this.platform.textFit !== undefined) {
      const fit = this.platform.textFit(this.fiber);
      return fit === null ? null : fit === 'cut';
    }
    const known = this.platform.textEnds;
    if (known === undefined) return null;
    const probe = this.textEndProbe();
    const ends = probe === null ? undefined : known.get(probe.key);
    return probe === null || ends === undefined ? null : endsCut(ends, probe.at);
  }

  textRun(): TextRun | null {
    const run = this.runInParagraph();
    if (run === null) return null;
    const at = run.paragraph.measure();
    const tag = run.paragraph.nativeTag();
    const rel = at === null || tag === null ? undefined : this.platform.textRuns?.get(textRunKey(tag, run.start, run.length, at, run.paragraph.text));
    return { ...run, located: rel !== undefined && rel.width >= 0 };
  }

  nativeTag(): number | null {
    return this.platform.nativeTag(this.fiber);
  }

  isSameElement(other: HostNode): boolean {
    if (other === this) return true;
    if (!(other instanceof Node)) return false;
    const a = this.fiber.stateNode;
    return (a !== null && a !== undefined && a === other.fiber.stateNode) || this.fiber === other.fiber;
  }

  ownerProps(): Readonly<Record<string, unknown>> {
    const out: Record<string, unknown> = {};
    for (let f = this.fiber.return; f !== null && !isHostBoundary(f); f = f.return) {
      if (f.tag === WorkTag.HostText || !isObject(f.memoizedProps)) continue;
      for (const [k, v] of Object.entries(f.memoizedProps)) if (!(k in out)) out[k] = v;
    }
    return out;
  }

  findHandler(name: string): HandlerRef | null {
    for (let f: Fiber | null = this.fiber; f !== null && f.tag !== WorkTag.HostRoot; f = f.return) {
      const p = f.memoizedProps;
      if (isObject(p) && typeof p[name] === 'function') return { fn: p[name] as HandlerRef['fn'], props: p };
    }
    return null;
  }

  findProps(test: PropsTest, maxDepth = DEFAULT_PROPS_DEPTH): PropsRef | null {
    return findPropsFrom(this.fiber, test, maxDepth);
  }

  findInstance(method: string): InstanceRef | null {
    for (let f = this.fiber.return; f !== null && f.tag !== WorkTag.HostRoot; f = f.return) {
      const inst = f.stateNode;
      if (f.tag !== WorkTag.ClassComponent || !isObject(inst) || typeof inst[method] !== 'function') continue;
      const owner = f;
      const platform = this.platform;
      return {
        call: (...args) => (inst[method] as (...a: unknown[]) => unknown).apply(inst, args),
        hostNodes: () => buildHostTree(owner, platform),
        raw: () => inst,
      };
    }
    return null;
  }
}

/** How far up `findProps` looks by default: the components wrapping a control, not the whole screen. */
const DEFAULT_PROPS_DEPTH = 12;

function findPropsFrom(start: Fiber, test: PropsTest, maxDepth: number): PropsRef | null {
  let depth = 0;
  for (let f: Fiber | null = start; f !== null && f.tag !== WorkTag.HostRoot && depth <= maxDepth; f = f.return, depth++) {
    if (f.tag === WorkTag.HostText || !isObject(f.memoizedProps)) continue;
    const name = COMPONENT_TAGS.has(f.tag) ? componentName(f.type) : null;
    if (test(f.memoizedProps, name, depth)) return { props: f.memoizedProps, name, depth };
  }
  return null;
}

class Composite implements CompositeNode {
  readonly name: string | null;
  readonly props: Readonly<Record<string, unknown>>;
  readonly testID: string | undefined;
  readonly rendersHost: boolean;

  constructor(private readonly fiber: Fiber) {
    this.name = componentName(fiber.type);
    this.props = isObject(fiber.memoizedProps) ? fiber.memoizedProps : {};
    this.testID = typeof this.props['testID'] === 'string' ? this.props['testID'] : undefined;
    this.rendersHost = hasHost(fiber.child);
  }

  findProps(test: PropsTest, maxDepth = DEFAULT_PROPS_DEPTH): PropsRef | null {
    return findPropsFrom(this.fiber, test, maxDepth);
  }
}

function hasHost(first: Fiber | null): boolean {
  for (const f of walkSiblings(first)) if (f.tag === WorkTag.HostComponent || f.tag === WorkTag.HostText) return true;
  return false;
}

/**
 * Component fibers under `fiber` (pre-order) that render no host element and satisfy `test`. A match's
 * descendants are not searched: a wrapper passing its testID down to an inner component is one target.
 */
export function findHostlessComposites(fiber: Fiber, test: (c: CompositeNode, rendersHosts: boolean) => boolean, viewless: HostPlatform | null = null): CompositeNode[] {
  const out: CompositeNode[] = [];
  const stack: Fiber[] = [];
  let f: Fiber | null = fiber.child;
  while (f !== null || stack.length > 0) {
    if (f === null) f = stack.pop() ?? null;
    if (f === null) break;
    if (f.sibling !== null) stack.push(f.sibling);
    if (COMPONENT_TAGS.has(f.tag)) {
      const hosts = hasHost(f.child);
      if (!hosts || viewless !== null) {
        const c = new Composite(f);
        // Measured only for a component the test accepts (measuring every component would be slow).
        if (test(c, hosts) && (!hosts || !hasSizedHost(f.child, viewless as HostPlatform))) {
          out.push(c);
          f = null;
          continue;
        }
      }
    }
    f = f.child;
  }
  return out;
}

/** Some host element under `first` (and its siblings) has an area. */
function hasSizedHost(first: Fiber | null, platform: HostPlatform): boolean {
  for (const f of walkSiblings(first)) {
    if (f.tag !== WorkTag.HostComponent) continue;
    const r = platform.measure(f);
    if (r !== null && r.width > 0 && r.height > 0) return true;
  }
  return false;
}

/** Display name of a component type: function / class, forwardRef, memo. Null for anonymous ones. */
function componentName(type: unknown): string | null {
  const named = (t: unknown): string | null => {
    if (typeof t !== 'function' && !isObject(t)) return null;
    const o = t as { displayName?: unknown; name?: unknown };
    if (typeof o.displayName === 'string' && o.displayName !== '') return o.displayName;
    return typeof t === 'function' && typeof o.name === 'string' && o.name !== '' ? o.name : null;
  };
  const direct = named(type);
  if (direct !== null || !isObject(type)) return direct;
  return named(type['render']) ?? named(type['type']);
}

const COMPONENT_TAGS: ReadonlySet<number> = new Set([
  WorkTag.FunctionComponent,
  WorkTag.ClassComponent,
  WorkTag.ForwardRef,
  WorkTag.MemoComponent,
  WorkTag.SimpleMemoComponent,
]);

function isHostBoundary(f: Fiber): boolean {
  return f.tag === WorkTag.HostComponent || f.tag === WorkTag.HostRoot || f.tag === WorkTag.HostPortal;
}

function stringChildren(fiber: Fiber, platform: HostPlatform, type: string): { text: string; fromProp: boolean } {
  if (fiber.child !== null || !isObject(fiber.memoizedProps)) return { text: '', fromProp: false };
  const c = fiber.memoizedProps['children'];
  if (typeof c === 'string' || typeof c === 'number') return { text: String(c), fromProp: false };
  const text = platform.propText?.(type, fiber.memoizedProps) ?? '';
  return { text, fromProp: text !== '' };
}

/** Text gathered while collecting the host nodes below one parent host. */
interface TextAcc {
  /** All text, in render order. */
  text: string;
  /** Text not inside a child host. */
  own: string;
  /** Display text (HostNode.displayText). */
  display: string;
  /** The last piece added to `display` was a separate block (a host that is not an inline text run). */
  lastBlock: boolean;
  /** Length of the string the native text lays out so far (Node.runStart). */
  run: number;
  /** That string without inline views (Node.laidText). */
  laid: string;
}

/** Append a piece of display text: a space between separate blocks, none inside one text. */
function addDisplay(acc: TextAcc, piece: string, block: boolean): void {
  if (piece === '') return;
  acc.display = acc.display === '' ? piece : acc.display + (block || acc.lastBlock ? ' ' : '') + piece;
  acc.lastBlock = block;
}

/**
 * Collect host nodes under `first` and its siblings into `out` (children of `parent`), adding their
 * text to `acc`. `viaComponent`: a component fiber lies between `parent` and `first`; `viaPortal`: a portal does.
 */
function collect(first: Fiber | null, parent: Node | null, platform: HostPlatform, out: Node[], acc: TextAcc, viaComponent = false, viaPortal = false): void {
  for (let f = first; f !== null; f = f.sibling) {
    switch (f.tag) {
      case WorkTag.HostComponent: {
        const node = new Node(f, platform, parent, viaComponent, viaPortal);
        const { text: mine, fromProp } = stringChildren(f, platform, node.type);
        node.textFromProp = fromProp;
        const inner: TextAcc = { text: mine, own: mine, display: mine, lastBlock: false, run: mine.length, laid: mine };
        collect(f.child, node, platform, node.children, inner);
        node.runStart = acc.run;
        node.runLength = platform.inlineText(node.type) ? inner.run : 1;
        acc.run += node.runLength;
        node.text = inner.text;
        node.ownText = inner.own;
        node.displayText = inner.display;
        node.laidText = inner.laid;
        if (platform.inlineText(node.type)) acc.laid += inner.laid;
        out.push(node);
        acc.text += node.text;
        addDisplay(acc, node.displayText, !platform.inlineText(node.type));
        break;
      }
      case WorkTag.HostText:
        if (typeof f.memoizedProps === 'string' || typeof f.memoizedProps === 'number') {
          const t = String(f.memoizedProps);
          acc.text += t;
          acc.own += t;
          acc.run += t.length;
          acc.laid += t;
          addDisplay(acc, t, false);
        }
        break;
      case WorkTag.HostHoistable:
        break;
      default:
        collect(f.child, parent, platform, out, acc, viaComponent || COMPONENT_TAGS.has(f.tag), viaPortal || f.tag === WorkTag.HostPortal);
    }
  }
}

/** Host nodes directly below `fiber` (the fiber itself is not included). */
export function buildHostTree(fiber: Fiber, platform: HostPlatform): HostNode[] {
  const out: Node[] = [];
  collect(fiber.child, null, platform, out, { text: '', own: '', display: '', lastBlock: false, run: 0, laid: '' });
  return out;
}

/** First fiber (pre-order) whose component type is `type`. */
export function findFiberByType(start: Fiber, type: unknown): Fiber | null {
  for (const f of walkSiblings(start)) if (f.type === type) return f;
  return null;
}
