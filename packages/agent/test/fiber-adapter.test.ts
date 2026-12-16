import { describe, expect, it, vi } from 'vitest';

import { FiberAdapter } from '../src/fiber-adapter';
import { WorkTag } from '../src/fiber-adapter/fiber';
import { HOOK_KEY } from '../src/fiber-adapter/hook';
import { composite, fakeScheduler, hookOf, host, makeRoot, renderWith, special, text } from './helpers/fake-fiber';

function setup(target: Record<string, unknown> = {}, extra: Partial<ConstructorParameters<typeof FiberAdapter>[0]> = {}) {
  const sched = fakeScheduler();
  const adapter = new FiberAdapter({
    target,
    loadScheduler: () => sched.mod,
    platformDeps: {
      getPublicInstance: () => (fiber) => fiber.stateNode,
      viewport: () => ({ width: 400, height: 800 }),
    },
    ...extra,
  });
  adapter.install();
  return { adapter, target, sched };
}

describe('DevTools hook', () => {
  it('installs a minimal hook when none exists and records roots on commit', () => {
    const { adapter, target } = setup();
    const hook = hookOf(target);
    expect(hook.supportsFiber).toBe(true);
    renderWith(target, makeRoot(host('RCTView', { testID: 'a' })));
    const d = adapter.diagnostics();
    expect(d.hookSource).toBe('installed');
    expect(d.rootCount).toBe(1);
    expect(d.renderers[0]).toMatchObject({ packageName: 'react-native-renderer', kind: 'native', supported: true });
    expect(d.problems).toEqual([]);
  });

  it('wraps an existing hook and still calls the original methods', () => {
    const inject = vi.fn(() => 7);
    const onCommitFiberRoot = vi.fn();
    const original = { supportsFiber: true, renderers: new Map(), inject, onCommitFiberRoot, onScheduleFiberRoot: vi.fn() };
    const { adapter, target } = setup({ [HOOK_KEY]: original });
    expect(target[HOOK_KEY]).toBe(original);
    const root = makeRoot(host('RCTView'));
    const id = renderWith(target, root);
    expect(id).toBe(7);
    expect(inject).toHaveBeenCalledOnce();
    expect(onCommitFiberRoot).toHaveBeenCalledWith(7, root, 0, false);
    expect(adapter.diagnostics()).toMatchObject({ hookSource: 'existing', rootCount: 1, problems: [] });
  });

  it('takes over a renderer registered before the agent without reporting it when nothing rendered yet', () => {
    const original = {
      supportsFiber: true,
      renderers: new Map([[1, { rendererPackageName: 'react-native-renderer', version: '19.3.0' }]]),
      inject: () => 2,
      getFiberRoots: () => new Set(),
    };
    const { adapter, target } = setup({ [HOOK_KEY]: original });
    expect(adapter.diagnostics()).toMatchObject({ renderers: [expect.objectContaining({ id: 1, kind: 'native' })], problems: [] });
    hookOf(target).onCommitFiberRoot?.(1, makeRoot(host('RCTView', { testID: 'a' })), 0, false);
    expect(adapter.diagnostics().rootCount).toBe(1);
  });

  it('adopts roots rendered before the agent and reports them ("app rendered first")', () => {
    const early = makeRoot(host('RCTView', { testID: 'early' }));
    const original = {
      supportsFiber: true,
      renderers: new Map([[1, { rendererPackageName: 'react-native-renderer', version: '19.3.0' }]]),
      inject: () => 2,
      getFiberRoots: () => new Set([early]),
    };
    const { adapter } = setup({ [HOOK_KEY]: original });
    const d = adapter.diagnostics();
    expect(d.rootCount).toBe(1);
    expect(d.problems[0]).toMatch(/rendered before @quiesco\/agent was installed/);
  });

  it('installEarly() sets up the hook and scheduler that install() then reuses', async () => {
    const { installEarly } = await import('../src/fiber-adapter');
    const target: Record<string, unknown> = {};
    const sched = fakeScheduler();
    installEarly(target, () => sched.mod);
    const hook = target[HOOK_KEY];
    expect(hook).toBeDefined();
    const { adapter } = setup(target, { loadScheduler: () => sched.mod });
    expect(target[HOOK_KEY]).toBe(hook);
    expect(adapter.diagnostics()).toMatchObject({ hookSource: 'installed', schedulerPatched: true, problems: [] });
  });

  it('checkRendererSeen() reports when no renderer ever registered', () => {
    const { adapter, target } = setup();
    expect(adapter.checkRendererSeen()).toMatch(/withQuiesco\(\)/);
    renderWith(target, makeRoot());
    expect(adapter.checkRendererSeen()).toBeNull();
  });

  it('warns about unsupported renderer versions', () => {
    const { adapter, target } = setup();
    renderWith(target, makeRoot(), 'react-native-renderer', '20.0.0');
    expect(adapter.diagnostics().warnings[0]).toMatch(/untested renderer react-native-renderer@20.0.0/);
  });

  it('is idempotent per target (Fast Refresh re-evaluation)', () => {
    const target: Record<string, unknown> = {};
    setup(target);
    const hook = hookOf(target);
    setup(target);
    expect(hookOf(target)).toBe(hook);
  });

  it('notifies commit listeners and survives a throwing listener', () => {
    const { adapter, target } = setup();
    const seen: number[] = [];
    adapter.onCommit(() => {
      throw new Error('boom');
    });
    const off = adapter.onCommit(() => seen.push(1));
    renderWith(target, makeRoot());
    off();
    hookOf(target).onCommitFiberRoot?.(1, makeRoot(), 0, false);
    expect(seen).toEqual([1]);
  });
});

describe('scheduler patch (detector B)', () => {
  it('tracks tasks until they finish, including continuations', () => {
    const { adapter, sched } = setup();
    let calls = 0;
    sched.mod.unstable_scheduleCallback(3, () => (++calls < 2 ? () => ++calls : undefined));
    expect(adapter.pendingSchedulerTasks()).toHaveLength(1);
    sched.runNext(); // returns a continuation
    expect(adapter.pendingSchedulerTasks()[0]).toMatch(/continued ×1/);
    sched.runNext();
    expect(adapter.pendingSchedulerTasks()).toEqual([]);
  });

  it('forgets cancelled tasks and tasks that throw', () => {
    const { adapter, sched } = setup();
    const t = sched.mod.unstable_scheduleCallback(3, () => undefined);
    sched.mod.unstable_scheduleCallback(3, () => {
      throw new Error('x');
    });
    sched.mod.unstable_cancelCallback(t);
    expect(adapter.pendingSchedulerTasks()).toHaveLength(1);
    expect(() => sched.runNext()).not.toThrow(); // cancelled one is skipped
    expect(() => sched.runNext()).toThrow('x');
    expect(adapter.pendingSchedulerTasks()).toEqual([]);
    expect(adapter.diagnostics().schedulerPatched).toBe(true);
  });

  it('reports a problem when the scheduler cannot be loaded', () => {
    const { adapter } = setup({}, {
      loadScheduler: () => {
        throw new Error('not found');
      },
    });
    expect(adapter.diagnostics().problems).toContain('cannot load scheduler: Error: not found');
  });
});

describe('root fields (detector A)', () => {
  it('lists pending lanes, callback node, pending commit and timeout handle', () => {
    const { adapter, target } = setup();
    const root = makeRoot();
    renderWith(target, root);
    expect(adapter.pendingRootWork()).toEqual([]);
    Object.assign(root, { pendingLanes: 32, callbackNode: {}, cancelPendingCommit: () => {}, timeoutHandle: 12 });
    expect(adapter.pendingRootWork()).toEqual(['pendingLanes=0b100000', 'callbackNode', 'cancelPendingCommit', 'timeoutHandle=12']);
  });
});

describe('host tree (native)', () => {
  it('returns only host components, with testID / label / role and render-order text', () => {
    const { adapter, target } = setup();
    renderWith(
      target,
      makeRoot(
        composite('App',
          host('RCTView', { testID: 'card', accessibilityRole: 'button', accessibilityLabel: 'Card' },
            composite('Text', host('RCTText', {}, text('count: '), text(3))),
            host('RCTText', { children: 'ignored on fabric' }, text('B')),
          ),
        ),
      ),
    );
    const [card] = adapter.getHostRoots();
    expect(card).toMatchObject({ type: 'RCTView', testID: 'card', role: 'button', label: 'Card', text: 'count: 3B', ownText: '' });
    expect(card?.children.map((c) => [c.type, c.text, c.ownText])).toEqual([
      ['RCTText', 'count: 3', 'count: 3'],
      ['RCTText', 'B', 'B'],
    ]);
    expect(card?.children[0]?.parent).toBe(card);
  });

  it('display text: separate texts joined with a space, nested text runs kept together; text unchanged (issue #33)', () => {
    const { adapter, target } = setup();
    renderWith(
      target,
      makeRoot(
        host('RCTView', { testID: 'student-row-S2024001' },
          host('RCTView', {}, host('RCTText', {}, text('张'))),
          host('RCTView', {},
            host('RCTText', {}, text('张三')),
            host('RCTText', {}, text('S2024001 · 三年二班')),
          ),
          composite('Text', host('RCTText', {}, text('2012年5月20日'), host('RCTVirtualText', {}, text('（14 岁）')))),
          host('RCTView', {}),
          host('RCTText', {}, text('›')),
        ),
      ),
    );
    const [row] = adapter.getHostRoots();
    expect(row?.text).toBe('张张三S2024001 · 三年二班2012年5月20日（14 岁）›');
    expect(row?.displayText).toBe('张 张三 S2024001 · 三年二班 2012年5月20日（14 岁） ›');
    expect(row?.children[2]?.displayText).toBe('2012年5月20日（14 岁）');
  });

  it('a leaf host that passes its text in a `text` prop has that text (react-native-uitextview); a text input does not', () => {
    const { adapter, target } = setup();
    renderWith(
      target,
      makeRoot(
        host('RCTView', { testID: 'bio' },
          host('RNUITextView', {}, host('RNUITextViewChild', { text: 'One cool ' }), host('RNUITextViewChild', { text: 'hacker' })),
          host('RCTSinglelineTextInputView', { text: 'typed', testID: 'input' }),
        ),
      ),
    );
    const [bio] = adapter.getHostRoots();
    expect(bio?.children[0]?.text).toBe('One cool hacker');
    expect(bio?.children[0]?.children.map((c) => c.ownText)).toEqual(['One cool ', 'hacker']);
    expect(bio?.children[1]?.text).toBe('');
  });

  it('measures a text-prop child (0×0, its parent draws the text) where its parent is', () => {
    const { adapter, target } = setup();
    const zero = { x: 16, y: 298, width: 0, height: 0 };
    renderWith(target, makeRoot(
      host('RNUITextView', { __rect: { x: 16, y: 298, width: 370, height: 20 } }, host('RNUITextViewChild', { text: 'One cool hacker', __rect: zero })),
      host('RNUITextView', { __rect: zero }, host('RNUITextViewChild', { text: 'nowhere', __rect: zero })),
      host('RCTView', { __rect: { x: 0, y: 0, width: 50, height: 50 } }, host('RCTView', { __rect: zero })),
    ));
    const [drawn, undrawn, view] = adapter.getHostRoots();
    expect(drawn?.children[0]?.measure()).toEqual({ x: 16, y: 298, width: 370, height: 20 });
    expect(undrawn?.children[0]?.measure()).toEqual(zero);
    // only text children: an empty view stays without size
    expect(view?.children[0]?.measure()).toEqual(zero);
  });

  it('flags display:none and opacity:0 from (nested) style arrays', () => {
    const { adapter, target } = setup();
    renderWith(target, makeRoot(
      host('RCTView', { style: [{ opacity: 1 }, [null, { display: 'none' }]] }),
      host('RCTView', { style: { opacity: 0 } }),
      host('RCTView', { style: [{ opacity: 0 }, { opacity: 0.5 }] }),
    ));
    expect(adapter.getHostRoots().map((n) => n.hiddenByStyle)).toEqual([true, true, false]);
  });

  it('reads the native view tag from the public instance', () => {
    const { adapter, target } = setup({}, { platformDeps: { getPublicInstance: () => (f) => ({ __nativeTag: (f.memoizedProps as { tag?: number }).tag }) } });
    renderWith(target, makeRoot(host('RCTView', { tag: 42 }), host('RCTView')));
    expect(adapter.getHostRoots().map((n) => n.nativeTag())).toEqual([42, null]);
  });

  it('isSameElement() compares rendered elements across tree walks', () => {
    const { adapter, target } = setup();
    renderWith(target, makeRoot(host('RCTView', { testID: 'a' }), host('RCTView', { testID: 'b' })));
    const [a1, b1] = adapter.getHostRoots();
    const [a2] = adapter.getHostRoots();
    expect(a1).not.toBe(a2);
    expect(a1!.isSameElement(a2!)).toBe(true);
    expect(a1!.isSameElement(b1!)).toBe(false);
  });

  it('calibrates native rects to window coordinates (Expo SDK 55 / 56 Android: rects a status bar too high)', async () => {
    const { adapter, target } = setup();
    renderWith(target, makeRoot(host('RCTView', { __rect: { x: 0, y: -24, width: 411, height: 914 } }, host('RCTView', { testID: 'b', __rect: { x: 16, y: 184, width: 48, height: 35 } }))));
    const [root] = adapter.getHostRoots();
    const rootTag = root!.nativeTag();
    const locate = vi.fn(async (tag: number) => (tag === rootTag ? { x: 0, y: 0 } : null));
    expect(await adapter.calibrateCoordinates(locate)).toEqual({ x: 0, y: 24 });
    expect(locate).toHaveBeenCalledTimes(1);
    const b = adapter.getHostRoots()[0]!.children[0]!;
    expect(b.measure()).toEqual({ x: 16, y: 208, width: 48, height: 35 });
    // calibrating again measures against React Native's own coordinates, not the corrected ones
    expect(await adapter.calibrateCoordinates(locate)).toEqual({ x: 0, y: 24 });
    // where React Native measures from the window (0.86+ edge-to-edge, iOS) nothing changes; rounding is not an offset
    expect(await adapter.calibrateCoordinates(async () => ({ x: 0.3, y: -24.2 }))).toEqual({ x: 0, y: 0 });
    expect(b.measure()).toEqual({ x: 16, y: 184, width: 48, height: 35 });
  });

  it('calibrates against the first host that has a native view (Fabric flattens layout-only views)', async () => {
    const { adapter, target } = setup();
    renderWith(target, makeRoot(host('RCTView', { __rect: { x: 0, y: -24, width: 411, height: 914 } }, host('RCTView', { __rect: { x: 0, y: 32, width: 411, height: 50 } }))));
    const childTag = adapter.getHostRoots()[0]!.children[0]!.nativeTag();
    const locate = vi.fn(async (tag: number) => (tag === childTag ? { x: 0, y: 56 } : null));
    expect(await adapter.calibrateCoordinates(locate)).toEqual({ x: 0, y: 24 });
    expect(locate).toHaveBeenCalledTimes(2);
  });

  it('skips a located view whose size is not the host\'s: another view with the same tag (iOS keyboard window)', async () => {
    const { adapter, target } = setup();
    renderWith(target, makeRoot(host('RCTView', { __rect: { x: 0, y: 0, width: 402, height: 874 } }, host('RCTView', { __rect: { x: 0, y: 116, width: 402, height: 758 } }))));
    const [root] = adapter.getHostRoots();
    const rootTag = root!.nativeTag();
    // The root's tag finds a hidden 0.33 × 41 view in UITextEffectsWindow; the child is measured right.
    const locate = vi.fn(async (tag: number) => (tag === rootTag ? { x: 314.67, y: 712, width: 0.33, height: 41 } : { x: 0, y: 116, width: 402, height: 758 }));
    expect(await adapter.calibrateCoordinates(locate)).toEqual({ x: 0, y: 0 });
    expect(locate).toHaveBeenCalledTimes(2);
  });

  it('keeps the offset when no view can be located', async () => {
    const { adapter, target } = setup();
    renderWith(target, makeRoot(host('RCTView', { __rect: { x: 0, y: -24, width: 411, height: 914 } })));
    await adapter.calibrateCoordinates(async () => ({ x: 0, y: 0 }));
    expect(await adapter.calibrateCoordinates(async () => null)).toBeNull();
    expect(adapter.getHostRoots()[0]!.measure()).toMatchObject({ y: 0 });
  });

  describe('a text nested in a text has no view (issue #136)', () => {
    const paragraph = (extra: Record<string, unknown> = {}) =>
      host('RCTText', { __rect: { x: 20, y: 300, width: 300, height: 40 }, ...extra },
        text('By continuing you agree to the '),
        host('RCTVirtualText', { testID: 'terms', __rect: { x: 0, y: 0, width: 0, height: 0 } }, text('Terms '), host('RCTVirtualText', { testID: 'bold', __rect: { x: 0, y: 0, width: 0, height: 0 } }, text('of Use'))),
        text(' and the '),
        host('RCTVirtualText', { testID: 'privacy', __rect: { x: 0, y: 0, width: 0, height: 0 } }, text('Privacy Policy')),
      );
    const byId = (adapter: FiberAdapter, id: string) => {
      const find = (n: ReturnType<FiberAdapter['getHostRoots']>[number]): typeof n | undefined => (n.testID === id ? n : n.children.map(find).find((x) => x !== undefined));
      return adapter.getHostRoots().map(find).find((x) => x !== undefined)!;
    };

    it('is where its characters are drawn, once the native side was asked; before that, in its paragraph', async () => {
      const { adapter, target } = setup();
      renderWith(target, makeRoot(paragraph({ numberOfLines: 2 })));
      const p = adapter.getHostRoots()[0]!;
      expect(p.textRun?.()).toBeNull();
      expect(byId(adapter, 'terms').textRun?.()).toMatchObject({ start: 31, length: 12, located: false });
      expect(byId(adapter, 'bold').textRun?.()).toMatchObject({ start: 37, length: 6, located: false });
      expect(byId(adapter, 'privacy').measure()).toEqual({ x: 20, y: 300, width: 300, height: 40 });

      const rects = vi.fn(async (_tag: number, ranges: number[], _lines: number) => ranges.flatMap((v, i) => (i % 2 === 0 ? [v, 20, ranges[i + 1]! * 5, 20] : [])));
      expect(await adapter.locateTextRuns(rects)).toBe(3);
      expect(rects).toHaveBeenCalledExactlyOnceWith(p.nativeTag(), [31, 12, 37, 6, 52, 14], 2);
      expect(byId(adapter, 'privacy').measure()).toEqual({ x: 72, y: 320, width: 70, height: 20 });
      expect(byId(adapter, 'bold').measure()).toEqual({ x: 57, y: 320, width: 30, height: 20 });
      expect(byId(adapter, 'terms').textRun?.()).toMatchObject({ located: true });
      // known: not asked again
      expect(await adapter.locateTextRuns(rects)).toBe(0);
      expect(rects).toHaveBeenCalledTimes(1);
    });

    it('has no size when its characters are not drawn, and stays in its paragraph when the native side cannot tell', async () => {
      const { adapter, target } = setup();
      renderWith(target, makeRoot(paragraph()));
      await adapter.locateTextRuns(async () => [0, 0, 0, 0, 5, 5, 10, 10]);
      expect(byId(adapter, 'terms').measure()).toEqual({ x: 0, y: 0, width: 0, height: 0 });
      expect(byId(adapter, 'bold').measure()).toEqual({ x: 25, y: 305, width: 10, height: 10 });
      // no rect for the third: not a text view React Native draws
      expect(byId(adapter, 'privacy').measure()).toEqual({ x: 20, y: 300, width: 300, height: 40 });
      expect(byId(adapter, 'privacy').textRun?.()).toMatchObject({ located: false });
      const again = vi.fn(async () => []);
      await adapter.locateTextRuns(again);
      expect(again).not.toHaveBeenCalled();
    });

    it('asks again when the native view was not there, and not on the web', async () => {
      const { adapter, target } = setup();
      renderWith(target, makeRoot(paragraph()));
      expect(await adapter.locateTextRuns(async () => Promise.reject(new Error('view not found')))).toBe(0);
      expect(await adapter.locateTextRuns(async () => new Array<number>(12).fill(1))).toBe(3);

      const web = setup();
      renderWith(web.target, makeRoot(host('div', { __rect: { x: 0, y: 0, width: 100, height: 20 } }, text('a '), host('span', {}, text('link')))), 'react-dom');
      const rects = vi.fn(async () => []);
      expect(await web.adapter.locateTextRuns(rects)).toBe(0);
      expect(rects).not.toHaveBeenCalled();
    });
  });

  describe('whether a text shows all of its characters (getTree include truncated)', () => {
    const all = (adapter: FiberAdapter) => {
      const out: ReturnType<FiberAdapter['getHostRoots']>[number][] = [];
      const visit = (n: (typeof out)[number]): void => {
        out.push(n);
        n.children.forEach(visit);
      };
      adapter.getHostRoots().forEach(visit);
      return out;
    };
    const byId = (adapter: FiberAdapter, id: string) => all(adapter).find((n) => n.testID === id)!;
    const box = { x: 20, y: 300, width: 200, height: 20 };
    /** `textRects` of a text whose first character is drawn, and whose last one is when `whole`. */
    const ends = (whole: boolean) => [0, 0, 8, 20, ...(whole ? [150, 0, 8, 20] : [0, 0, 0, 0])];

    it('native: asks for the first and the last character of every text with a view, anew on every call', async () => {
      const { adapter, target } = setup();
      renderWith(target, makeRoot(host('RCTView', { __rect: { x: 0, y: 0, width: 400, height: 800 } },
        host('RCTText', { testID: 'title', numberOfLines: 1, __rect: box }, text(' A long title '), host('RCTVirtualText', { testID: 'nested', __rect: { x: 0, y: 0, width: 0, height: 0 } }, text('that goes on'))),
        host('RCTText', { testID: 'short', __rect: box }, text('OK')),
        host('RCTText', { testID: 'blank', __rect: box }, text('  ')),
        host('RCTText', { testID: 'unmeasured' }, text('nowhere')),
      )));
      // not asked yet: not known
      expect(byId(adapter, 'title').truncated?.()).toBeNull();

      const title = byId(adapter, 'title').nativeTag();
      const rects = vi.fn(async (tag: number, _ranges: number[], _lines: number) => ends(tag !== title));
      expect(await adapter.locateTextEnds(rects)).toBe(2);
      expect(rects).toHaveBeenCalledTimes(2);
      // the whole string the view lays out, nested text included: " A long title that goes on"
      expect(rects).toHaveBeenCalledWith(title, [1, 1, 25, 1], 1);
      expect(rects).toHaveBeenCalledWith(byId(adapter, 'short').nativeTag(), [0, 1, 1, 1], 0);
      expect(byId(adapter, 'title').truncated?.()).toBe(true);
      expect(byId(adapter, 'short').truncated?.()).toBe(false);
      // its paragraph answers / draws nothing / has no place / not a text
      expect(byId(adapter, 'nested').truncated?.()).toBeNull();
      expect(byId(adapter, 'blank').truncated?.()).toBeNull();
      expect(byId(adapter, 'unmeasured').truncated?.()).toBeNull();
      expect(adapter.getHostRoots()[0]!.truncated?.()).toBeNull();

      // the same string in the same box may fit now (a smaller font scale): asked again
      expect(await adapter.locateTextEnds(async () => ends(true))).toBe(2);
      expect(byId(adapter, 'title').truncated?.()).toBe(false);
    });

    it('native: a text that is not asked for, not answered for or gone is not known', async () => {
      const { adapter, target } = setup();
      renderWith(target, makeRoot(
        host('RCTText', { testID: 'fit', adjustsFontSizeToFit: true, __rect: box }, text('Shrinks')),
        host('RNUITextView', { testID: 'other', __rect: box }, text('Not drawn by React Native')),
        host('RCTText', { testID: 'gone', __rect: box }, text('Unmounted meanwhile')),
        host('RCTText', { testID: 'inline', __rect: box }, text('An icon '), host('RCTView', { __rect: { x: 80, y: 300, width: 16, height: 16 } }, host('RCTText', { testID: 'badge', __rect: { x: 80, y: 300, width: 16, height: 16 } }, text('9'))), text(' and more')),
      ));
      const tagOf = (id: string) => byId(adapter, id).nativeTag();
      const rects = vi.fn(async (tag: number, _ranges: number[], _lines: number) => {
        if (tag === tagOf('other')) return [];
        if (tag === tagOf('gone')) throw new Error('view not found');
        return tag === tagOf('badge') ? [4, 0, 8, 16, 4, 0, 8, 16] : ends(true);
      });
      expect(await adapter.locateTextEnds(rects, (props) => props['adjustsFontSizeToFit'] === true)).toBe(2);
      expect(rects.mock.calls.map((c) => c[0])).not.toContain(tagOf('fit'));
      expect(byId(adapter, 'fit').truncated?.()).toBeNull();
      expect(byId(adapter, 'other').truncated?.()).toBeNull();
      expect(byId(adapter, 'gone').truncated?.()).toBeNull();
      // an inline view is not in the string the native side counts: "An icon  and more"
      expect(rects).toHaveBeenCalledWith(tagOf('inline'), [0, 1, 16, 1], 0);
      expect(byId(adapter, 'inline').truncated?.()).toBe(false);
      expect(byId(adapter, 'badge').truncated?.()).toBe(false);
    });

    it('web: the DOM tells, and nothing is asked', async () => {
      const styles = new Map<unknown, Record<string, string>>();
      const { adapter, target } = setup({}, { platformDeps: { viewport: () => ({ width: 400, height: 800 }), getComputedStyle: (el) => styles.get(el) ?? null } });
      const el = (style: Record<string, string>, sizes: Record<string, unknown> = {}) => {
        const node = { scrollWidth: 100, clientWidth: 100, scrollHeight: 20, clientHeight: 20, ...sizes };
        styles.set(node, { display: 'block', overflowX: 'visible', overflowY: 'visible', ...style });
        return node;
      };
      const hidden = { overflowX: 'hidden', overflowY: 'hidden' };
      const dom = (type: string, id: string, stateNode: unknown, ...children: ReturnType<typeof host>[]) => ({ ...host(type, { 'data-testid': id }, ...children), stateNode });
      const cell = el(hidden, { scrollWidth: 260 });
      const link = el({ display: 'inline' }, { scrollWidth: 0, clientWidth: 0, parentElement: cell });
      renderWith(target, makeRoot(
        dom('div', 'ellipsis', el(hidden, { scrollWidth: 180 }), text('One line that does not fit')),
        dom('div', 'clamp', el(hidden, { scrollHeight: 60 }), text('Three lines in the room of one')),
        dom('div', 'fits', el(hidden, { scrollWidth: 101 }), text('Fits')),
        dom('div', 'overflows', el({}, { scrollWidth: 180 }), text('Drawn outside its box')),
        dom('div', 'scrolls', el({ overflowX: 'auto', overflowY: 'auto' }, { scrollHeight: 400 }), text('Can be scrolled to')),
        dom('div', 'empty', el(hidden, { scrollWidth: 180 })),
        dom('div', 'cell', cell, dom('a', 'link', link, text('A link the cell cuts off'))),
        dom('div', 'detached', { scrollWidth: 180, clientWidth: 100, scrollHeight: 20, clientHeight: 20 }, text('No computed style')),
      ), 'react-dom');
      const cut = (id: string) => byId(adapter, id).truncated?.();
      expect([cut('ellipsis'), cut('clamp'), cut('fits'), cut('overflows'), cut('scrolls')]).toEqual([true, true, false, false, false]);
      expect([cut('empty'), cut('cell'), cut('link'), cut('detached')]).toEqual([null, null, true, null]);
      // drawn outside its box: not cut, but it overflows; what is cut or can be scrolled to does not
      const over = (id: string) => byId(adapter, id).overflows?.();
      expect([over('overflows'), over('ellipsis'), over('fits'), over('scrolls'), over('empty'), over('detached')]).toEqual([true, false, false, false, false, false]);

      const rects = vi.fn(async () => []);
      expect(await adapter.locateTextEnds(rects)).toBe(0);
      expect(rects).not.toHaveBeenCalled();
    });
  });

  describe('colors and font size (getTree include style)', () => {
    const find = (adapter: FiberAdapter, id: string) => {
      const visit = (n: ReturnType<FiberAdapter['getHostRoots']>[number]): typeof n | undefined => (n.testID === id ? n : n.children.map(visit).find((x) => x !== undefined));
      return adapter.getHostRoots().map(visit).find((x) => x !== undefined)!;
    };

    it('native: what the style says; a nested text takes what it lacks from the outer ones', () => {
      const { adapter, target } = setup();
      renderWith(target, makeRoot(host('RCTView', { testID: 'card', style: [{ backgroundColor: '#fff' }, null, { backgroundColor: 'white', padding: 8 }] },
        host('RCTText', { testID: 'line', style: { color: '#111827', fontSize: 15 } }, text('Agree to the '),
          host('RCTVirtualText', { testID: 'link', style: { color: '#2563eb' } }, text('terms '), host('RCTVirtualText', { testID: 'bold', style: { fontWeight: '700' } }, text('now')))),
        host('RCTView', { testID: 'clear', style: { backgroundColor: 'transparent', color: 7 } }),
        host('RCTView', { testID: 'bare' }),
      )));
      expect(find(adapter, 'card').style?.()).toEqual({ backgroundColor: 'white' });
      expect(find(adapter, 'line').style?.()).toEqual({ color: '#111827', fontSize: 15 });
      expect(find(adapter, 'link').style?.()).toEqual({ color: '#2563eb', fontSize: 15 });
      expect(find(adapter, 'bold').style?.()).toEqual({ color: '#2563eb', fontSize: 15 });
      expect(find(adapter, 'clear').style?.()).toEqual({});
      expect(find(adapter, 'bare').style?.()).toEqual({});
    });

    it('web: the computed style; text color and font size only where there is text', () => {
      const styles = new Map<unknown, Record<string, string>>();
      const { adapter, target } = setup({}, { platformDeps: { viewport: () => ({ width: 400, height: 800 }), getPaintStyle: (el) => styles.get(el) ?? null } });
      const dom = (type: string, id: string, style: Record<string, string> | null, ...children: ReturnType<typeof host>[]) => {
        const stateNode = {};
        if (style !== null) styles.set(stateNode, style);
        return { ...host(type, { 'data-testid': id }, ...children), stateNode };
      };
      renderWith(target, makeRoot(
        dom('div', 'card', { color: 'rgb(17, 24, 39)', backgroundColor: 'rgb(255, 255, 255)', fontSize: '14px' },
          dom('div', 'title', { color: 'rgb(17, 24, 39)', backgroundColor: 'rgba(0, 0, 0, 0)', fontSize: '24px' }, text('Todos'), dom('span', 'badge', { color: 'rgb(220, 38, 38)', backgroundColor: 'rgba(0, 0, 0, 0)', fontSize: '12.5px' }, text('3')))),
        dom('div', 'detached', null, text('No computed style')),
      ), 'react-dom');
      expect(find(adapter, 'card').style?.()).toEqual({ backgroundColor: 'rgb(255, 255, 255)' });
      expect(find(adapter, 'title').style?.()).toEqual({ color: 'rgb(17, 24, 39)', fontSize: 24 });
      expect(find(adapter, 'badge').style?.()).toEqual({ color: 'rgb(220, 38, 38)', fontSize: 12.5 });
      expect(find(adapter, 'detached').style?.()).toEqual({});
    });
  });

  it('does not calibrate web rects', async () => {
    const { adapter, target } = setup();
    renderWith(target, makeRoot(host('div', { __rect: { x: 0, y: 5, width: 10, height: 10 } })), 'react-dom');
    const locate = vi.fn(async () => ({ x: 0, y: 0 }));
    expect(await adapter.calibrateCoordinates(locate)).toBeNull();
    expect(locate).not.toHaveBeenCalled();
  });

  it('measures through the public instance and returns null on failure', () => {
    const { adapter, target } = setup();
    renderWith(target, makeRoot(host('RCTView', { __rect: { x: 1, y: 2, width: 3, height: 4 } }), host('RCTView')));
    const [a, b] = adapter.getHostRoots();
    expect(a?.measure()).toEqual({ x: 1, y: 2, width: 3, height: 4 });
    expect(b?.measure()).toBeNull();
  });

  it('limits the tree to the scope component (excludes dev-client overlays)', () => {
    const { adapter, target } = setup();
    const Scope = function QuiescoRoot() {};
    renderWith(target, makeRoot(host('RCTView', { testID: 'overlay' }), composite(Scope, host('RCTView', { testID: 'app' }))));
    adapter.setScope(Scope);
    expect(adapter.getHostRoots().map((n) => n.testID)).toEqual(['app']);
    adapter.setScope(null);
    expect(adapter.getHostRoots().map((n) => n.testID)).toEqual(['overlay', 'app']);
  });

  it('getAllHostRoots ignores the scope: what React Native draws around QuiescoRoot too (issue #38)', () => {
    const { adapter, target } = setup();
    const Scope = function QuiescoRoot() {};
    renderWith(target, makeRoot(composite(Scope, host('RCTView', { testID: 'app' })), host('RCTView', { testID: 'logbox-toast' })));
    adapter.setScope(Scope);
    expect(adapter.getHostRoots().map((n) => n.testID)).toEqual(['app']);
    expect(adapter.getAllHostRoots().map((n) => n.testID)).toEqual(['app', 'logbox-toast']);
    // the same rendered elements as the scoped tree
    expect(adapter.getAllHostRoots()[0]?.isSameElement(adapter.getHostRoots()[0]!)).toBe(true);
  });

  it('gives the viewport of the renderer in use', () => {
    const { adapter, target } = setup();
    expect(adapter.viewport()).toBeNull();
    renderWith(target, makeRoot());
    expect(adapter.viewport()).toEqual({ width: 400, height: 800 });
  });
});

describe('host tree (web: react-dom + react-native-web)', () => {
  it('reads data-testid / aria-*, string children text, and skips hoistables', () => {
    const { adapter, target } = setup({}, {
      platformDeps: { getComputedStyle: (el) => ((el as { hidden?: boolean }).hidden ? { display: 'none', opacity: '1' } : { display: 'block', opacity: '1' }) },
    });
    renderWith(
      target,
      makeRoot(
        special(WorkTag.HostSingleton, 'body',
          special(WorkTag.HostHoistable, 'title', text('Page title')),
          composite('Pressable',
            host('button', { 'data-testid': 'go', role: 'button', 'aria-label': 'Go', children: 'Go!' }),
          ),
        ),
      ),
      'react-dom',
    );
    const roots = adapter.getHostRoots();
    expect(roots).toHaveLength(1);
    expect(roots[0]).toMatchObject({ type: 'button', testID: 'go', role: 'button', label: 'Go', text: 'Go!', ownText: 'Go!', hiddenByStyle: false });
  });

  it('display text on the web: <div> texts are separate, a nested <span> continues its text (issue #33)', () => {
    const { adapter, target } = setup();
    renderWith(
      target,
      makeRoot(host('div', { 'data-testid': 'row' }, host('div', { children: 'Ann' }), host('div', {}, text('Grade '), host('span', { children: '3' })))),
      'react-dom',
    );
    const [row] = adapter.getHostRoots();
    expect(row?.text).toBe('AnnGrade 3');
    expect(row?.displayText).toBe('Ann Grade 3');
  });

  it('uses the computed style for hiding and stateNode for measuring', () => {
    const { adapter, target } = setup({}, { platformDeps: { getComputedStyle: () => ({ display: 'none', opacity: '1' }) } });
    renderWith(target, makeRoot(host('div', { __rect: { x: 0, y: 0, width: 10, height: 10 } })), 'react-dom');
    const [div] = adapter.getHostRoots();
    expect(div?.hiddenByStyle).toBe(true);
    expect(div?.measure()).toEqual({ x: 0, y: 0, width: 10, height: 10 });
  });
});

describe('HostNode lookups used by js actions', () => {
  class FakeScrollView {
    calls: unknown[] = [];
    scrollTo(arg: unknown) {
      this.calls.push(arg);
    }
  }

  it('ownerProps() merges composites between the host and the parent host, nearest first', () => {
    const { adapter, target } = setup();
    const outer = { tag: 0, type: 'Outer', props: { value: 'outer', testID: 'outer' }, children: [] as never[] };
    renderWith(target, makeRoot(
      { ...outer, children: [host('RCTView', {}, { tag: 0, type: 'TextInput', props: { value: 'abc', editable: false }, children: [{ tag: 0, type: 'Inner', props: { value: 'inner' }, children: [host('AndroidTextInput', { text: 'abc' })] }] })] },
    ));
    const input = adapter.getHostRoots()[0]!.children[0]!;
    expect(input.ownerProps()).toMatchObject({ value: 'inner', editable: false });
    expect(input.ownerProps()).not.toHaveProperty('testID'); // stops at the parent host
  });

  it('findHandler() walks up across hosts to the nearest function prop', () => {
    const { adapter, target } = setup();
    const onPress = vi.fn();
    renderWith(target, makeRoot(
      { tag: 0, type: 'Pressable', props: { onPress, disabled: false }, children: [host('RCTView', {}, composite('Text', host('RCTText', {}, text('Go'))))] },
    ));
    const label = adapter.getHostRoots()[0]!.children[0]!;
    const h = label.findHandler('onPress');
    expect(h?.fn).toBe(onPress);
    expect(h?.props).toMatchObject({ disabled: false });
    expect(label.findHandler('onLongPress')).toBeNull();
  });

  it('findInstance() finds the nearest class instance with the method and its host nodes', () => {
    const { adapter, target } = setup();
    const sv = new FakeScrollView();
    renderWith(target, makeRoot(
      { tag: WorkTag.ClassComponent, type: 'ScrollView', props: {}, stateNode: sv, children: [host('RCTScrollView', { testID: 'list' }, host('RCTScrollContentView', {}, host('RCTView', { testID: 'row' })))] },
    ));
    const row = adapter.getHostRoots()[0]!.children[0]!.children[0]!;
    const inst = row.findInstance('scrollTo');
    inst?.call({ y: 10 });
    expect(sv.calls).toEqual([{ y: 10 }]);
    expect(inst?.hostNodes().map((n) => n.testID)).toEqual(['list']);
    expect(row.findInstance('nope')).toBeNull();
  });
});

describe('HostNode: owner names, focus, clipping, input value (Phase 6.1)', () => {
  it('ownerNames(): named composites between the host and the nearest host ancestor, nearest first', () => {
    const { adapter, target } = setup();
    function TodoCard(): null {
      return null;
    }
    const Pressable = Object.assign(() => null, { displayName: 'Pressable' });
    const forwardRefView = { $$typeof: Symbol.for('react.forward_ref'), render: function View() {} };
    const anonymous = (() => () => null)(); // no inferred name
    const memoAnon = { $$typeof: Symbol.for('react.memo'), type: anonymous };
    renderWith(target, makeRoot(
      composite(TodoCard, composite(Pressable, composite(forwardRefView, composite(memoAnon, host('RCTView', { testID: 'card' }, composite(TodoCard, host('RCTText', {}, text('x')))))))),
    ));
    const [card] = adapter.getHostRoots();
    expect(card?.ownerNames()).toEqual(['View', 'Pressable', 'TodoCard']);
    expect(card?.renderedWithParent).toBe(false); // top-level host
    expect(card?.children[0]?.renderedWithParent).toBe(false); // TodoCard in between
    // Names stop at the nearest host ancestor.
    expect(card?.children[0]?.ownerNames()).toEqual(['TodoCard']);
  });

  it('native: focus via the focused public instance, clipping via scroll hosts and overflow style, input text prop', () => {
    let focused: unknown = null;
    const { adapter, target } = setup({}, {
      platformDeps: { getPublicInstance: () => (f) => f.stateNode, viewport: () => ({ width: 400, height: 800 }), focusedElement: () => focused },
    });
    renderWith(target, makeRoot(
      host('RCTScrollView', {},
        host('AndroidTextInput', { testID: 'email', text: 'typed', value: 'old' }),
        host('RCTView', { style: [{ overflow: 'hidden' }] }),
        host('RCTView', { style: { overflow: 'visible' } }),
      ),
    ));
    const [scroll] = adapter.getHostRoots();
    const [input, hidden, visible] = scroll!.children;
    expect(scroll?.clipsContent).toBe(true);
    expect([hidden?.clipsContent, visible?.clipsContent]).toEqual([true, false]);
    expect(input?.inputValue()).toBe('typed');
    expect(hidden?.inputValue()).toBeUndefined();
    expect(input?.isFocused()).toBe(false);
    focused = (adapter.getHostRoots()[0]!.children[0] as unknown as { fiber: { stateNode: unknown } }).fiber.stateNode;
    expect(adapter.getHostRoots()[0]!.children[0]!.isFocused()).toBe(true);
  });

  it('web: focus via the active element, clipping via computed overflow, live DOM value', () => {
    let active: unknown = null;
    const { adapter, target } = setup({}, {
      platformDeps: {
        focusedElement: () => active,
        getComputedStyle: (el) => ({ display: 'block', opacity: '1', overflowX: 'visible', overflowY: (el as { scrolls?: boolean }).scrolls ? 'auto' : 'visible' }),
      },
    });
    renderWith(target, makeRoot(host('div', {}, host('input', { type: 'text', value: 'stale' }), special(7, 'Fragment', host('input', { type: 'checkbox' })))), 'react-dom');
    const [div] = adapter.getHostRoots();
    const [textbox, checkbox] = div!.children;
    // Created directly in the div's render (a Fragment is not a component).
    expect([textbox?.renderedWithParent, checkbox?.renderedWithParent]).toEqual([true, true]);
    const domText = (textbox as unknown as { fiber: { stateNode: Record<string, unknown> } }).fiber.stateNode;
    domText['value'] = 'live';
    expect(textbox?.inputValue()).toBe('live');
    expect(checkbox?.inputValue()).toBeUndefined();
    expect(div?.clipsContent).toBe(false);
    (div as unknown as { fiber: { stateNode: Record<string, unknown> } }).fiber.stateNode['scrolls'] = true;
    expect(adapter.getHostRoots()[0]?.clipsContent).toBe(true);
    active = domText;
    expect(textbox?.isFocused()).toBe(true);
    expect(checkbox?.isFocused()).toBe(false);
  });
});

describe('component lookup (Phase 6.3)', () => {
  it('findProps returns the nearest fiber whose props match, with its component name, within a depth', () => {
    const { adapter, target } = setup();
    function Slider() {
      return null;
    }
    renderWith(
      target,
      makeRoot({ tag: WorkTag.FunctionComponent, type: Slider, props: { value: 3, onValueChange: () => {} }, children: [host('RCTSlider', { testID: 's', onChange: () => {} })] }),
    );
    const [s] = adapter.getHostRoots();
    expect(s?.findProps((p) => typeof p['onChange'] === 'function')).toMatchObject({ name: null }); // the host itself
    expect(s?.findProps((p) => typeof p['onValueChange'] === 'function')).toMatchObject({ name: 'Slider', props: { value: 3 } });
    expect(s?.findProps((p) => typeof p['onValueChange'] === 'function', 0)).toBeNull();
  });

  it('findHostlessComposites finds components rendering no host, outermost only', () => {
    const { adapter, target } = setup();
    function Picker() {
      return null;
    }
    function Inner() {
      return null;
    }
    renderWith(
      target,
      makeRoot(
        host('RCTView', {},
          { tag: WorkTag.FunctionComponent, type: Picker, props: { testID: 'when' }, children: [{ tag: WorkTag.FunctionComponent, type: Inner, props: { testID: 'when' }, children: [] }] },
          { tag: WorkTag.FunctionComponent, type: Picker, props: { testID: 'other' }, children: [host('RCTView', { testID: 'rendered' })] },
        ),
      ),
    );
    const found = adapter.findHostlessComposites((c) => c.testID === 'when');
    expect(found.map((c) => [c.name, c.rendersHost])).toEqual([['Picker', false]]);
    expect(adapter.findHostlessComposites((c) => c.testID === 'other')).toEqual([]);
  });
});
