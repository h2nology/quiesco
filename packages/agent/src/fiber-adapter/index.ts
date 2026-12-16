/**
 * The only module allowed to touch React internals (requirements.md §3-3, §12).
 * Everything above it works with `HostNode` and plain strings.
 */
import { defaultPlatformDeps, loadScheduler } from './default-deps';
import type { Fiber, FiberRoot } from './fiber';
import type { HookState } from './hook';
import { installHook } from './hook';
import { textRunKey } from './host';
import type { CoordinateOffset, HostPlatform, PlatformDeps } from './host';
import { nativePlatform, webPlatform } from './host';
import type { SchedulerState } from './scheduler';
import { patchScheduler } from './scheduler';
import { buildHostTree, findFiberByType, findHostlessComposites } from './traverse';
import type { AdapterDiagnostics, CompositeNode, HostNode, RendererKind, Viewport } from './types';

export type { AdapterDiagnostics, CompositeNode, HandlerRef, HostNode, InstanceRef, PropsRef, PropsTest, RendererInfo, RendererKind, TextRun, Viewport } from './types';
export { flattenStyle } from './host';

/** React Native's `noTimeout` / react-dom's `noTimeout`: no pending suspended-commit timeout. */
const NO_TIMEOUT = -1;
/** Hosts asked for their native view before calibrateCoordinates gives up. */
const CALIBRATION_CANDIDATES = 8;
/** Places of nested texts kept (HostPlatform.textRuns) before the old ones are dropped. */
const MAX_TEXT_RUNS = 500;

export interface FiberAdapterOptions {
  /** Where `__REACT_DEVTOOLS_GLOBAL_HOOK__` lives. Default: `globalThis`. */
  target?: Record<string, unknown>;
  /** Returns the `scheduler` module object. Default: `require('scheduler')`. */
  loadScheduler?: () => unknown;
  platformDeps?: PlatformDeps;
  now?: () => number;
}

/**
 * Install the DevTools hook and patch the scheduler on `target`, before any renderer loads. Run by
 * `src/early.ts`, which `withQuiesco()` makes Metro execute ahead of React Native's own setup.
 * Idempotent: FiberAdapter.install() later picks up the same hook and scheduler state.
 */
export function installEarly(target: Record<string, unknown> = globalThis as unknown as Record<string, unknown>, load: () => unknown = loadScheduler): void {
  installHook(target);
  try {
    patchScheduler(load());
  } catch {
    // FiberAdapter.install() reports scheduler problems.
  }
}

export class FiberAdapter {
  private hook: HookState | null = null;
  private scheduler: SchedulerState | null = null;
  private schedulerError: string | null = null;
  private scopeType: unknown = null;
  private readonly platforms = new Map<RendererKind, HostPlatform>();
  private readonly now: () => number;

  constructor(private readonly options: FiberAdapterOptions = {}) {
    this.now = options.now ?? Date.now;
  }

  /**
   * Install the DevTools hook and patch the scheduler. Must run before the renderer module loads,
   * i.e. from the first import of the app entry (docs/spikes/01 §1, 02 §2). Idempotent.
   */
  install(): void {
    if (this.hook !== null) return;
    this.hook = installHook(this.options.target ?? (globalThis as unknown as Record<string, unknown>));
    try {
      this.scheduler = patchScheduler((this.options.loadScheduler ?? loadScheduler)(), this.now);
      if (!this.scheduler.patched) this.schedulerError = 'scheduler module has no unstable_scheduleCallback';
    } catch (e) {
      this.schedulerError = `cannot load scheduler: ${String(e)}`;
    }
  }

  /**
   * Restrict queries to the subtree of the first fiber whose component type is `componentType`
   * (e.g. `QuiescoRoot`), excluding dev-client overlays (docs/spikes/01 §2). `null` = whole app.
   */
  setScope(componentType: unknown): void {
    this.scopeType = componentType;
  }

  /** Top-level host nodes within the scope, across all roots. Built fresh on every call. */
  getHostRoots(): HostNode[] {
    const out: HostNode[] = [];
    const hook = this.requireHook();
    for (const [rendererID, roots] of hook.roots) {
      const platform = this.platformFor(rendererID);
      for (const root of roots) {
        let start = root.current;
        if (this.scopeType !== null) {
          const scoped = findFiberByType(start, this.scopeType);
          if (scoped === null) continue;
          start = scoped;
        }
        out.push(...buildHostTree(start, platform));
      }
    }
    return out;
  }

  /**
   * Top-level host nodes of the whole app, ignoring the scope: also what React Native renders around
   * QuiescoRoot (LogBox's toast, the debugging overlay). For hit tests only (issue #38).
   */
  getAllHostRoots(): HostNode[] {
    const out: HostNode[] = [];
    for (const [rendererID, roots] of this.requireHook().roots) {
      const platform = this.platformFor(rendererID);
      for (const root of roots) out.push(...buildHostTree(root.current, platform));
    }
    return out;
  }

  /**
   * Components within the scope that render no host element and satisfy `test` (value actions on e.g.
   * Android's DateTimePicker, which renders null and opens a system dialog). With `viewless`, also
   * components whose host elements all have no size (issue #29: @expo/ui's DateTimePicker in dialog
   * presentation renders a 0-high Host); `test` gets `true` as second argument for those, and is asked
   * before anything is measured.
   */
  findHostlessComposites(test: (c: CompositeNode, rendersHosts: boolean) => boolean, viewless = false): CompositeNode[] {
    const out: CompositeNode[] = [];
    for (const [start, platform] of this.scopedStartsWithPlatform()) out.push(...findHostlessComposites(start, test, viewless ? platform : null));
    return out;
  }

  /**
   * Make `HostNode.measure()` return window coordinates on native, whatever React Native measures
   * against. `getBoundingClientRect` adds Android's "viewport offset", which React Native 0.83 / 0.85
   * (Expo SDK 55 / 56) take as the root view's position minus the visible display frame: in an
   * edge-to-edge app every rect is then the status bar's height too high, while touches are injected in
   * window coordinates (.planning/2026-11-16-expo-sdk-55-57 findings). React Native 0.86+ measures from
   * the window in edge-to-edge apps (offset 0).
   *
   * `locate` gives a native view's position in the window (from @quiesco/native). The first host from the
   * top that has a native view is measured both ways; the difference is added to every native rect from then on.
   * Differences under half a unit are rounding and count as 0. Returns the offset in use, or null when
   * nothing could be measured (the previous offset stays).
   */
  async calibrateCoordinates(locate: (tag: number) => Promise<{ x: number; y: number; width?: number; height?: number } | null>): Promise<CoordinateOffset | null> {
    for (const [rendererID, roots] of this.requireHook().roots) {
      const platform = this.platformFor(rendererID);
      const offset = platform.coordinateOffset;
      if (offset === undefined) continue;
      // Breadth-first from the top: layout-only views are flattened away by Fabric and have no native view.
      const queue: HostNode[] = [];
      for (const root of roots) queue.push(...buildHostTree(root.current, platform));
      for (let tried = 0; queue.length > 0 && tried < CALIBRATION_CANDIDATES; ) {
        const node = queue.shift() as HostNode;
        queue.push(...node.children);
        const tag = node.nativeTag();
        const rect = tag === null ? null : node.measure();
        if (tag === null || rect === null) continue;
        tried++;
        const native = await locate(tag);
        if (native === null) continue;
        // Another view with the same tag (iOS: a hidden one in UITextEffectsWindow once the keyboard was
        // used, with an older @quiesco/native): its size gives it away. Not a measure of this host.
        if (native.width !== undefined && native.height !== undefined && (Math.abs(native.width - rect.width) > 1 || Math.abs(native.height - rect.height) > 1)) continue;
        // measured again: a commit may have moved it while `locate` crossed to the UI thread
        const after = node.measure();
        if (after === null || after.x !== rect.x || after.y !== rect.y) return null;
        const dx = native.x - (rect.x - offset.x);
        const dy = native.y - (rect.y - offset.y);
        offset.x = Math.abs(dx) < 0.5 ? 0 : dx;
        offset.y = Math.abs(dy) < 0.5 ? 0 : dy;
        return { ...offset };
      }
    }
    return null;
  }

  /**
   * Issue #136: ask the native side where the nested texts on screen are drawn, for those not known yet
   * (HostPlatform.textRuns), so that `measure()` gives their own place. `rects(tag, ranges, numberOfLines)`:
   * for the paragraph view `tag` and flat `[start, length, …]` ranges of its string, flat
   * `[x, y, width, height, …]` relative to the view's origin (@quiesco/native `textRects`). One native
   * call per paragraph that has unknown runs; nothing when there is none. An answer without a rect for a
   * run (not a text view React Native draws itself) is kept too, so it is not asked for on every call.
   * Returns how many were asked.
   */
  async locateTextRuns(rects: (tag: number, ranges: number[], numberOfLines: number) => Promise<number[]>): Promise<number> {
    let asked = 0;
    for (const [rendererID, roots] of this.requireHook().roots) {
      const platform = this.platformFor(rendererID);
      const known = platform.textRuns;
      if (known === undefined) continue;
      /** Unknown runs by paragraph tag. */
      const wanted = new Map<number, { lines: number; keys: string[]; ranges: number[] }>();
      const visit = (n: HostNode): void => {
        const run = n.textRun?.() ?? null;
        if (run !== null && !run.located) {
          const tag = run.paragraph.nativeTag();
          const at = run.paragraph.measure();
          const key = tag !== null && at !== null && at.width > 0 && at.height > 0 ? textRunKey(tag, run.start, run.length, at, run.paragraph.text) : null;
          if (tag !== null && key !== null && !known.has(key)) {
            const lines = run.paragraph.props['numberOfLines'];
            const entry = wanted.get(tag) ?? { lines: typeof lines === 'number' && lines > 0 ? lines : 0, keys: [], ranges: [] };
            entry.keys.push(key);
            entry.ranges.push(run.start, run.length);
            wanted.set(tag, entry);
          }
        }
        for (const c of n.children) visit(c);
      };
      for (const root of roots) for (const n of buildHostTree(root.current, platform)) visit(n);
      for (const [tag, { lines, keys, ranges }] of wanted) {
        let flat: number[];
        try {
          flat = await rects(tag, ranges, lines);
        } catch {
          continue; // the view is gone: the next call asks again
        }
        // Old layouts are never asked for again: do not keep them for ever.
        if (known.size > MAX_TEXT_RUNS) known.clear();
        for (const [i, key] of keys.entries()) {
          const [x, y, width, height] = flat.slice(i * 4, i * 4 + 4);
          known.set(key, x === undefined || y === undefined || width === undefined || height === undefined ? { x: 0, y: 0, width: -1, height: -1 } : { x, y, width, height });
          asked++;
        }
      }
    }
    return asked;
  }

  /**
   * For `getTree({ include: ['truncated'] })`: ask the native side where the first and the last character
   * of every text on screen are drawn (HostPlatform.textEnds), so that `HostNode.truncated()` can answer.
   * Asked anew on every call (a font scale changes what fits without changing the string or the box), one
   * native call per text. `skip`: texts the native side would answer wrongly for. Returns how many were
   * answered; nothing on the web, where the DOM tells.
   */
  async locateTextEnds(rects: (tag: number, ranges: number[], numberOfLines: number) => Promise<number[]>, skip?: (props: Readonly<Record<string, unknown>>) => boolean): Promise<number> {
    let answered = 0;
    for (const [rendererID, roots] of this.requireHook().roots) {
      const platform = this.platformFor(rendererID);
      const known = platform.textEnds;
      if (known === undefined) continue;
      known.clear();
      const asks: Promise<void>[] = [];
      const visit = (n: HostNode): void => {
        const probe = n.textEndProbe?.() ?? null;
        if (probe !== null && skip?.(n.props) !== true) {
          const lines = n.props['numberOfLines'];
          asks.push(
            rects(probe.tag, probe.ranges, typeof lines === 'number' && lines > 0 ? lines : 0).then(
              (flat) => {
                // Fewer numbers: not a text view React Native draws.
                if (flat.length < 8 || flat.some((v) => typeof v !== 'number')) return;
                const [ax, ay, aw, ah, bx, by, bw, bh] = flat as [number, number, number, number, number, number, number, number];
                known.set(probe.key, [{ x: ax, y: ay, width: aw, height: ah }, { x: bx, y: by, width: bw, height: bh }]);
                answered++;
              },
              () => undefined, // the view is gone: not known
            ),
          );
        }
        for (const c of n.children) visit(c);
      };
      for (const root of roots) for (const n of buildHostTree(root.current, platform)) visit(n);
      await Promise.all(asks);
    }
    return answered;
  }

  /** Window size of the (first) renderer in use, in the same units as `HostNode.measure()`. */
  viewport(): Viewport | null {
    const first = this.requireHook().roots.keys().next();
    return first.done === true ? null : this.platformFor(first.value).viewport();
  }

  /** Detector A (docs/spikes/02): pending work recorded on FiberRoot fields. Empty = idle. */
  pendingRootWork(): string[] {
    const busy: string[] = [];
    for (const root of this.allRoots()) {
      if (root.pendingLanes !== 0) busy.push(`pendingLanes=0b${root.pendingLanes.toString(2)}`);
      if (root.callbackNode != null) busy.push('callbackNode');
      if (root.cancelPendingCommit != null) busy.push('cancelPendingCommit');
      if (root.timeoutHandle !== NO_TIMEOUT && root.timeoutHandle !== undefined) busy.push(`timeoutHandle=${String(root.timeoutHandle)}`);
    }
    return busy;
  }

  /** Detector B (docs/spikes/02): scheduler tasks not yet finished. Empty = idle. */
  pendingSchedulerTasks(): string[] {
    const out: string[] = [];
    if (this.scheduler === null) return out;
    const t = this.now();
    for (const task of this.scheduler.pending.values()) {
      out.push(`task#${task.id} p${task.priority} ${t - task.since}ms${task.continued > 0 ? ` (continued ×${task.continued})` : ''}`);
    }
    return out;
  }

  /** Called after every commit of any root. Returns an unsubscribe function. */
  onCommit(listener: () => void): () => void {
    const hook = this.requireHook();
    const l = (): void => listener();
    hook.commitListeners.add(l);
    return () => hook.commitListeners.delete(l);
  }

  diagnostics(): AdapterDiagnostics {
    const hook = this.hook;
    const problems: string[] = [];
    const warnings: string[] = [];
    if (hook === null) {
      problems.push('fiber adapter not installed');
      return { hookSource: 'none', schedulerPatched: false, renderers: [], rootCount: 0, problems, warnings };
    }
    const renderers = [...hook.renderers.values()];
    if (hook.lateRenderers.length > 0) {
      problems.push(
        `The app rendered before @quiesco/agent was installed (${hook.lateRenderers.map((r) => r.packageName).join(', ')}); ` +
          'work started before that is not tracked. Import @quiesco/agent on the first line of the app entry file.',
      );
    }
    if (this.schedulerError !== null) problems.push(this.schedulerError);
    for (const r of renderers) {
      if (!r.supported) warnings.push(`untested renderer ${r.packageName}@${r.version}; queries may not work`);
    }
    return {
      hookSource: hook.source,
      schedulerPatched: this.scheduler?.patched ?? false,
      renderers,
      rootCount: this.allRoots().length,
      problems,
      warnings,
    };
  }

  /**
   * Call once the app has rendered (e.g. when QuiescoRoot mounts). If no renderer was injected by
   * then, the renderer loaded before the hook existed and never saw it.
   */
  checkRendererSeen(): string | null {
    const hook = this.requireHook();
    if (hook.renderers.size > 0) return null;
    return (
      'No React renderer registered with the Quiesco DevTools hook: the renderer loaded before the hook existed. ' +
      'Wrap metro.config.js with withQuiesco() from @quiesco/agent/metro (it runs the hook before React Native ' +
      'starts) and import @quiesco/agent on the first line of the app entry file.'
    );
  }

  private scopedStartsWithPlatform(): [Fiber, HostPlatform][] {
    const out: [Fiber, HostPlatform][] = [];
    for (const [rendererID, roots] of this.requireHook().roots) {
      const platform = this.platformFor(rendererID);
      for (const root of roots) {
        const start = this.scopeType === null ? root.current : findFiberByType(root.current, this.scopeType);
        if (start !== null) out.push([start, platform]);
      }
    }
    return out;
  }

  private allRoots(): FiberRoot[] {
    const out: FiberRoot[] = [];
    for (const set of this.requireHook().roots.values()) out.push(...set);
    return out;
  }

  private platformFor(rendererID: number): HostPlatform {
    const kind = this.hook?.renderers.get(rendererID)?.kind ?? 'native';
    let p = this.platforms.get(kind);
    if (p === undefined) {
      const deps = this.options.platformDeps ?? defaultPlatformDeps;
      p = kind === 'web' ? webPlatform(deps) : nativePlatform(deps);
      this.platforms.set(kind, p);
    }
    return p;
  }

  private requireHook(): HookState {
    if (this.hook === null) throw new Error('FiberAdapter.install() has not been called');
    return this.hook;
  }
}
