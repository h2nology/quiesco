import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { QuiescoError } from '../src/errors';
import type { AppDeps } from '../src/platform';
import { AgentRuntime, NATIVE_MODULES_NOT_WRAPPED } from '../src/runtime';
import type { Clock, IdleTracker } from '../src/sync';
import { fakeScheduler, host, makeRoot, renderWith, text } from './helpers/fake-fiber';
import { CONFIG, FakeSocket } from './helpers/fake-socket';
import type { Spec } from './helpers/fake-fiber';

const clock: Clock = { setTimeout: (cb, ms) => setTimeout(cb, ms), clearTimeout: (id) => clearTimeout(id as number), now: () => Date.now() };
const R = (y: number) => ({ __rect: { x: 0, y, width: 100, height: 40 } });

function setup(
  opts: { platform?: 'ios' | 'android' | 'web'; busy?: () => boolean; native?: ReturnType<AppDeps['nativeModule']>; keyboard?: () => ReturnType<AppDeps['keyboardFrame']>; appState?: () => ReturnType<AppDeps['appState']>; globals?: Record<string, unknown>; logBox?: { clearAllLogs(): void; ignoreAllLogs(v?: boolean): void }; trackerName?: string; nativeModules?: boolean } = {},
) {
  const target: Record<string, unknown> = { ...opts.globals };
  const sockets: FakeSocket[] = [];
  const deps: AppDeps = {
    platform: () => opts.platform ?? 'android',
    dismissKeyboard: vi.fn(),
    keyboardFrame: () => opts.keyboard?.() ?? null,
    nativeModule: () => opts.native ?? null,
    createSocket: (url) => {
      const s = new FakeSocket(url);
      sockets.push(s);
      return s;
    },
    interactionManager: () => null,
    appState: () => opts.appState?.() ?? 'active',
    windowInfo: () => ({ width: 400, height: 800, pixelRatio: 3 }),
    settings: () => ({ colorScheme: 'dark', fontScale: 1.235, locale: 'ja-JP' }),
  };
  const storageCleared: number[] = [];
  const tracker: IdleTracker = { name: opts.trackerName ?? 'fake', isIdle: () => !(opts.busy?.() ?? false), describeBusy: () => ['fake busy'], install() {}, uninstall() {} };
  const rt = new AgentRuntime({
    globalObject: target,
    deps,
    clock,
    adapter: { loadScheduler: () => fakeScheduler().mod, platformDeps: { getPublicInstance: () => (f) => f.stateNode, viewport: () => ({ width: 400, height: 800 }) } },
    trackers: () => [tracker],
    storage: () => [{ name: 'mem', clear: () => void storageCleared.push(Date.now()) }],
    ...(opts.logBox !== undefined ? { logBox: () => opts.logBox ?? null } : {}),
    ...(opts.nativeModules !== undefined ? { nativeModules: opts.nativeModules } : {}),
  });
  rt.installEarly();
  return { rt, deps, sockets, target, storageCleared, call: (m: string, p: unknown) => rt.handle(m, p) };
}

/** Advance fake time so waitForIdle's macrotask confirmation and retries can run. */
async function drive<T>(p: Promise<T>, ms = 100): Promise<T> {
  p.catch(() => {});
  await vi.advanceTimersByTimeAsync(ms);
  return p;
}

/** Re-commit by mutating a single FiberRoot (a real renderer keeps the same root object). */
function sameRoot(target: Record<string, unknown>) {
  const root = makeRoot();
  const id = renderWith(target, root);
  return (...children: Spec[]) => {
    root.current = makeRoot(...children).current;
    (target['__REACT_DEVTOOLS_GLOBAL_HOOK__'] as { onCommitFiberRoot: (i: number, r: unknown) => void }).onCommitFiberRoot(id, root);
  };
}

describe('AgentRuntime', () => {
  beforeEach(() => vi.useFakeTimers({ now: 0, toFake: ['setTimeout', 'clearTimeout', 'Date'] }));
  afterEach(() => vi.useRealTimers());

  it('connects on mount with launch params from @quiesco/native and applies the config from hello', () => {
    const native = { getLaunchParams: () => ({ port: '7401', session: 'sess' }), locate: vi.fn(), tap: vi.fn(), swipe: vi.fn(), typeText: vi.fn() };
    const { rt, sockets } = setup({ native });
    rt.mount(null);
    expect(sockets[0]?.url).toBe('ws://localhost:7401');
    sockets[0]!.open();
    expect(sockets[0]!.sent[0]).toMatchObject({ params: { sessionId: 'sess', nativeModule: true } });
    sockets[0]!.receive({ jsonrpc: '2.0', id: 'hello', result: { accepted: true, sessionId: 'sess', config: { ...CONFIG, sync: { ...CONFIG.sync, timeoutMs: 1234 } } } });
    expect(rt.config.sync.timeoutMs).toBe(1234);
  });

  it("reports the URLs the app opens with Linking.openURL, and does not open them with externalUrls: 'block'", async () => {
    const openURL = vi.fn(async (_url: string) => true);
    const linking = { openURL };
    const { rt, sockets, deps } = setup();
    deps.linking = () => linking;
    rt.mount(null);
    sockets[0]!.open();
    sockets[0]!.receive({ jsonrpc: '2.0', id: 'hello', result: { accepted: true, sessionId: 's', config: CONFIG } });
    await linking.openURL('https://example.com/a');
    expect(openURL).toHaveBeenCalledTimes(1);
    rt.configure({ ...CONFIG, externalUrls: { block: true } });
    await linking.openURL('https://example.com/b');
    expect(openURL).toHaveBeenCalledTimes(1);
    expect(sockets[0]!.sent.filter((m) => (m as { method?: string }).method === 'openedUrl')).toMatchObject([
      { params: { url: 'https://example.com/a', via: 'linking', blocked: false } },
      { params: { url: 'https://example.com/b', via: 'linking', blocked: true } },
    ]);
    rt.configure(CONFIG);
    await linking.openURL('https://example.com/c');
    expect(openURL).toHaveBeenCalledTimes(2);
  });

  it('keeps the connection when QuiescoRoot is unmounted and mounted again in the same commit; stops one tick after the last unmount', async () => {
    const { rt, sockets } = setup();
    rt.mount(null);
    sockets[0]!.open();
    rt.unmount();
    rt.mount(null); // e.g. expo-router remounting the root layout after a soft reset
    await vi.advanceTimersByTimeAsync(10);
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.closed).toBeNull();

    rt.unmount();
    expect(sockets[0]!.closed).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets[0]!.closed).toMatchObject({ code: 1000 });
  });

  it('query returns element summaries after waiting for idle', async () => {
    const { target, call } = setup();
    const commit = sameRoot(target);
    commit(host('RCTView', { testID: 'a', ...R(0) }, host('RCTText', {}, text('Hi'))));
    const res = (await drive(call('query', { matcher: { id: 'a' } }))) as { elements: { text: string; visible: boolean }[] };
    expect(res.elements).toEqual([expect.objectContaining({ text: 'Hi', visible: true, testID: 'a' })]);
  });

  it('tap waits for the element to appear, presses it, and returns its summary', async () => {
    const { target, call } = setup();
    const commit = sameRoot(target);
    const onPress = vi.fn();
    const p = call('action', { action: { type: 'tap', matcher: { id: 'go' } }, mode: 'js', timeoutMs: 1000 });
    await vi.advanceTimersByTimeAsync(200);
    expect(onPress).not.toHaveBeenCalled();
    commit({ tag: 0, type: 'Pressable', props: { onPress }, children: [host('RCTView', { testID: 'go', ...R(10) })] });
    await vi.advanceTimersByTimeAsync(100);
    await expect(p).resolves.toMatchObject({ element: { testID: 'go' } });
    expect(onPress).toHaveBeenCalledOnce();
  });

  it('tap fails with ELEMENT_NOT_FOUND (not visible) and MULTIPLE_MATCHES', async () => {
    const { target, call } = setup();
    const commit = sameRoot(target);
    commit(host('RCTView', { testID: 'hidden', style: { display: 'none' }, ...R(0) }), host('RCTView', { testID: 'dup', ...R(0) }), host('RCTView', { testID: 'dup', ...R(50) }));
    const p1 = call('action', { action: { type: 'tap', matcher: { id: 'hidden' } }, mode: 'js', timeoutMs: 300 });
    const a1 = expect(p1).rejects.toMatchObject({ errorName: 'ELEMENT_NOT_FOUND', message: expect.stringMatching(/exists but is not visible/) });
    await vi.advanceTimersByTimeAsync(400);
    await a1;
    await expect(drive(call('action', { action: { type: 'tap', matcher: { id: 'dup' } }, mode: 'js' }))).rejects.toSatisfy(
      (e: unknown) => (e as QuiescoError<'MULTIPLE_MATCHES'>).data.matches.length === 2,
    );
  });

  it('native mode without @quiesco/native returns host input; device actions are delegated to the host', async () => {
    const { call, deps, target } = setup();
    sameRoot(target)(host('RCTView', { testID: 'x', ...R(0) }));
    await expect(drive(call('action', { action: { type: 'tap', matcher: { id: 'x' } }, mode: 'native' }))).resolves.toEqual({ syncMs: expect.any(Number), syncEnd: expect.anything(),
      element: expect.objectContaining({ testID: 'x' }),
      hostInput: { kind: 'tap', x: 50, y: 20 },
    });
    await expect(call('action', { action: { type: 'pressBack' }, mode: 'js' })).resolves.toEqual({ syncMs: expect.any(Number), hostInput: { kind: 'back' } });
    await expect(call('action', { action: { type: 'openUrl', url: 'app://x' }, mode: 'js' })).resolves.toEqual({ syncMs: expect.any(Number), hostInput: { kind: 'navigate', url: 'app://x' } });
    await expect(drive(call('action', { action: { type: 'dismissKeyboard' }, mode: 'js' }))).resolves.toEqual({ syncMs: expect.any(Number), syncEnd: expect.anything() });
    expect(deps.dismissKeyboard).toHaveBeenCalledOnce();
  });

  it('openUrl goes through the native module when it can open URLs in the app (iOS), in any action mode', async () => {
    const openUrl = vi.fn(async () => ({ opened: true }));
    const native = {
      getLaunchParams: () => ({ port: null, session: null }),
      locate: vi.fn(),
      tap: vi.fn(),
      swipe: vi.fn(),
      typeText: vi.fn(),
      openUrl,
    } as unknown as NonNullable<ReturnType<AppDeps['nativeModule']>>;
    const { call } = setup({ native });
    await expect(drive(call('action', { action: { type: 'openUrl', url: 'app://todos' }, mode: 'js' }))).resolves.toEqual({ syncMs: expect.any(Number), syncEnd: expect.anything() });
    expect(openUrl).toHaveBeenCalledWith('app://todos');

    openUrl.mockResolvedValueOnce({ opened: false });
    await expect(drive(call('action', { action: { type: 'openUrl', url: 'other://x' }, mode: 'native' }))).rejects.toMatchObject({
      errorName: 'ACTION_NOT_SUPPORTED',
      message: expect.stringContaining('other://x'),
    });
    // pressBack stays a host action; the iOS DeviceProvider rejects it.
    await expect(call('action', { action: { type: 'pressBack' }, mode: 'native' })).resolves.toEqual({ syncMs: expect.any(Number), hostInput: { kind: 'back' } });
  });

  it('assert retries until the expectation holds', async () => {
    const { target, call } = setup();
    const commit = sameRoot(target);
    commit(host('RCTText', { testID: 'count', ...R(0) }, text('0')));
    const p = call('assert', { assertion: { type: 'text', matcher: { id: 'count' }, expected: '1' }, timeoutMs: 1000 });
    await vi.advanceTimersByTimeAsync(120);
    commit(host('RCTText', { testID: 'count', ...R(0) }, text('1')));
    await vi.advanceTimersByTimeAsync(100);
    await expect(p).resolves.toMatchObject({ elements: [{ text: '1' }] });
  });

  it('assert fails with ASSERTION_FAILED carrying expected, actual and elements', async () => {
    const { target, call } = setup();
    sameRoot(target)(host('RCTText', { testID: 'count', ...R(0) }, text('0')));
    const p = call('assert', { assertion: { type: 'text', matcher: { id: 'count' }, expected: '5' }, timeoutMs: 300 });
    const a = expect(p).rejects.toSatisfy((e: unknown) => {
      const err = e as QuiescoError<'ASSERTION_FAILED'>;
      expect(err.toJSON()).toMatchObject({ code: 1004, data: { expected: '5', actual: '0', elements: [{ testID: 'count' }] } });
      expect(err.message).toMatch(/expect text failed after 300ms for \{ id: "count" \}/);
      return true;
    });
    await vi.advanceTimersByTimeAsync(400);
    await a;
  });

  it('action: a missing target is ELEMENT_NOT_FOUND even when the last sync was cut short by the deadline', async () => {
    let busy = false;
    const { target, call } = setup({ busy: () => busy });
    sameRoot(target)(host('RCTView', { testID: 'other', ...R(0) }));
    const p = call('action', { action: { type: 'tap', matcher: { id: 'missing' } }, mode: 'js', timeoutMs: 300 });
    const a = expect(p).rejects.toMatchObject({ errorName: 'ELEMENT_NOT_FOUND', message: expect.stringMatching(/No element matches .*also still busy.*fake busy/s) });
    await vi.advanceTimersByTimeAsync(60);
    busy = true; // the remaining retries cannot get idle before the deadline
    await vi.advanceTimersByTimeAsync(400);
    await a;
  });

  it('action: a sync cut to a few ms by the deadline is not reported as busy; the reason and the route are (issue #2)', async () => {
    let busy = false;
    const { rt, target, call } = setup({ busy: () => busy });
    rt.navigation.setRef({ isReady: () => true, getRootState: () => ({ routes: [{ name: 'students/new' }] }) });
    sameRoot(target)(host('RCTView', { testID: 'cover', style: { display: 'none' }, ...R(0) }, host('RCTView', { testID: 'search', ...R(0) })));
    const p = call('action', { action: { type: 'tap', matcher: { id: 'search' } }, mode: 'js', timeoutMs: 2000 });
    const a = expect(p).rejects.toMatchObject({ errorName: 'ELEMENT_NOT_FOUND' });
    await vi.advanceTimersByTimeAsync(1990);
    busy = true;
    await vi.advanceTimersByTimeAsync(100);
    await a;
    const message = ((await p.catch((e: Error) => e)) as Error).message;
    expect(message).toBe('The element exists but is not visible: { id: "search" }: an ancestor <RCTView testID="cover"> is hidden (display: none or opacity: 0), e.g. a screen that is not on top (current route: /students/new)');
  });

  it('action: a present target in a never-idle app is still SYNC_TIMEOUT', async () => {
    const { target, call } = setup({ busy: () => true });
    sameRoot(target)(host('RCTView', { testID: 'go', onPress: () => {}, ...R(0) }));
    const p = call('action', { action: { type: 'tap', matcher: { id: 'go' } }, mode: 'js', timeoutMs: 300 });
    const a = expect(p).rejects.toMatchObject({ errorName: 'SYNC_TIMEOUT' });
    await vi.advanceTimersByTimeAsync(400);
    await a;
  });

  it('assert: a retry sync cut short by the deadline does not turn ASSERTION_FAILED into SYNC_TIMEOUT', async () => {
    let busy = false;
    const { target, call } = setup({ busy: () => busy });
    sameRoot(target)(host('RCTText', { testID: 'count', ...R(0) }, text('0')));
    const p = call('assert', { assertion: { type: 'text', matcher: { id: 'count' }, expected: '5' }, timeoutMs: 300 });
    const a = expect(p).rejects.toMatchObject({ errorName: 'ASSERTION_FAILED' });
    await vi.advanceTimersByTimeAsync(60); // first sync done: the app was idle
    busy = true; // later retries cannot get idle before the deadline
    await vi.advanceTimersByTimeAsync(400);
    await a;
  });

  it('assert: an app that is never idle still fails with SYNC_TIMEOUT', async () => {
    const { target, call } = setup({ busy: () => true });
    sameRoot(target)(host('RCTText', { testID: 'count', ...R(0) }, text('0')));
    const p = call('assert', { assertion: { type: 'text', matcher: { id: 'count' }, expected: '5' }, timeoutMs: 300 });
    const a = expect(p).rejects.toMatchObject({ errorName: 'SYNC_TIMEOUT' });
    await vi.advanceTimersByTimeAsync(400);
    await a;
  });

  it('propagates SYNC_TIMEOUT unless sync is disabled for the call', async () => {
    const { target, call } = setup({ busy: () => true });
    sameRoot(target)(host('RCTView', { testID: 'a', ...R(0) }));
    const p = call('query', { matcher: { id: 'a' }, timeoutMs: 200 });
    const a = expect(p).rejects.toMatchObject({ errorName: 'SYNC_TIMEOUT', message: expect.stringContaining('fake busy') });
    await vi.advanceTimersByTimeAsync(300);
    await a;
    await expect(drive(call('query', { matcher: { id: 'a' }, sync: false }))).resolves.toMatchObject({ elements: [{ testID: 'a' }] });
  });

  // ---- Phase 6.2 ----

  /** A class component fiber (work tag 1) with `instance` as its stateNode. */
  const classOf = (instance: object, ...children: Spec[]): Spec => ({ tag: 1, type: class List {}, props: {}, stateNode: instance, children });

  it('scrollToIndex: scrolls to the last measured row until the requested row can be reached', async () => {
    const { target, call } = setup();
    let highest = 9;
    const calls: number[] = [];
    const list = {
      props: { data: Array.from({ length: 200 }, (_, i) => i) },
      _listMetrics: { getHighestMeasuredCellIndex: () => highest },
      scrollToIndex({ index }: { index: number }) {
        if (index > highest) throw new Error('scrollToIndex should be used in conjunction with getItemLayout or onScrollToIndexFailed');
        calls.push(index);
        if (index === highest) highest += 20; // the list renders (and measures) more rows
      },
    };
    sameRoot(target)(classOf(list, host('RCTScrollView', { testID: 'list', ...R(0) })));
    await expect(drive(call('action', { action: { type: 'scrollToIndex', matcher: { id: 'list' }, index: 45, viewPosition: 0.5 }, mode: 'native' }), 500)).resolves.toMatchObject({ element: { testID: 'list' } });
    expect(calls).toEqual([9, 29, 45]);
  });

  it('scrollToIndex: reads react-native-web\'s _highestMeasuredFrameIndex', async () => {
    const { target, call } = setup();
    const calls: number[] = [];
    const list = {
      props: { data: Array.from({ length: 100 }, (_, i) => i) },
      _highestMeasuredFrameIndex: 9,
      scrollToIndex({ index }: { index: number }) {
        if (index > list._highestMeasuredFrameIndex) throw new Error('onScrollToIndexFailed');
        calls.push(index);
        if (index === list._highestMeasuredFrameIndex) list._highestMeasuredFrameIndex += 30;
      },
    };
    sameRoot(target)(classOf(list, host('RCTScrollView', { testID: 'list', ...R(0) })));
    await drive(call('action', { action: { type: 'scrollToIndex', matcher: { id: 'list' }, index: 60 }, mode: 'js' }), 500);
    expect(calls).toEqual([9, 39, 60]);
  });

  it('scrollToIndex: out of range and non-list targets fail clearly', async () => {
    const { target, call } = setup();
    const list = { props: { data: [1, 2, 3] }, scrollToIndex: vi.fn() };
    sameRoot(target)(classOf(list, host('RCTScrollView', { testID: 'list', ...R(0) })), host('RCTView', { testID: 'plain', ...R(50) }));
    await expect(drive(call('action', { action: { type: 'scrollToIndex', matcher: { id: 'list' }, index: 3 }, mode: 'js' }))).rejects.toMatchObject({
      errorName: 'ELEMENT_NOT_FOUND',
      message: expect.stringContaining('has 3 rows'),
    });
    await expect(drive(call('action', { action: { type: 'scrollToIndex', matcher: { id: 'plain' }, index: 0 }, mode: 'js' }))).rejects.toMatchObject({ errorName: 'ACTION_NOT_SUPPORTED' });
    expect(list.scrollToIndex).not.toHaveBeenCalled();
  });

  it('scrollToEdge (js): sets the offset to the end, repeating while the content grows', async () => {
    const { target, call } = setup();
    const viewport = { x: 0, y: 0, width: 300, height: 500 };
    const content = { x: 0, y: 0, width: 300, height: 1000 };
    const scrollView = {
      scrollTo({ y }: { y: number }) {
        content.y = -y;
        if (content.height < 3000) content.height += 1000; // a virtualized list renders more rows
      },
    };
    sameRoot(target)(classOf(scrollView, host('RCTScrollView', { testID: 'sv', __rect: viewport }, host('RCTScrollContentView', { __rect: content }))));
    await drive(call('action', { action: { type: 'scrollToEdge', matcher: { id: 'sv' }, edge: 'bottom' }, mode: 'js' }), 500);
    expect(content).toMatchObject({ height: 3000, y: -2500 });
  });

  it('scrollTo scrolls a horizontal list right / left, not the vertical list around it (#46)', async () => {
    const { target, call } = setup();
    const carousel = { x: 0, y: 100, width: 300, height: 80 };
    const strip = { x: 0, y: 100, width: 2400, height: 80 };
    const slide8 = { x: 1680, y: 100, width: 240, height: 80 };
    const carouselView = {
      scrollTo: vi.fn(({ x }: { x: number }) => {
        strip.x = -x;
        slide8.x = 1680 - x;
      }),
    };
    const listView = { scrollTo: vi.fn() };
    sameRoot(target)(
      classOf(
        listView,
        host(
          'RCTScrollView',
          { testID: 'list', __rect: { x: 0, y: 100, width: 300, height: 600 } },
          host(
            'RCTScrollContentView',
            { __rect: { x: 0, y: 100, width: 300, height: 3000 } },
            classOf(carouselView, host('AndroidHorizontalScrollView', { testID: 'carousel', __rect: carousel }, host('RCTScrollContentView', { __rect: strip }, host('RCTView', { testID: 'slide-8', __rect: slide8 })))),
          ),
        ),
      ),
    );
    await expect(drive(call('action', { action: { type: 'scrollTo', container: { id: 'carousel' }, target: { id: 'slide-8' } }, mode: 'js' }), 1000)).resolves.toMatchObject({ element: { testID: 'slide-8' } });
    // 0.85 × 300 per step until slide 8's center is in the carousel.
    expect(carouselView.scrollTo.mock.calls.map(([a]) => (a as { x: number; y: number }).y)).toEqual(carouselView.scrollTo.mock.calls.map(() => 0));
    expect(slide8.x + slide8.width / 2).toBeLessThan(300);
    expect(listView.scrollTo).not.toHaveBeenCalled();
  });

  describe('scrollIntoView (#135)', () => {
    /** A vertical list holding a horizontal carousel far down; slide 8 is far right in the carousel. */
    const nested = (target: Record<string, unknown>) => {
      const content = { x: 0, y: 100, width: 300, height: 3000 };
      const carousel = { x: 0, y: 1600, width: 300, height: 80 };
      const strip = { x: 0, y: 1600, width: 2400, height: 80 };
      const slide8 = { x: 1680, y: 1600, width: 240, height: 80 };
      const first = { x: 0, y: 120, width: 300, height: 40 };
      const listView = {
        scrollTo: vi.fn(({ y }: { y: number }) => {
          content.y = 100 - y;
          first.y = 120 - y;
          for (const r of [carousel, strip, slide8]) r.y = 1600 - y;
        }),
      };
      const carouselView = {
        scrollTo: vi.fn(({ x }: { x: number }) => {
          strip.x = -x;
          slide8.x = 1680 - x;
        }),
      };
      sameRoot(target)(
        host('RCTView', { testID: 'title', __rect: { x: 0, y: 40, width: 300, height: 40 } }),
        host('RCTView', { testID: 'off-screen', __rect: { x: 0, y: 2000, width: 300, height: 40 } }),
        classOf(
          listView,
          host(
            'RCTScrollView',
            { testID: 'list', __rect: { x: 0, y: 100, width: 300, height: 600 } },
            host(
              'RCTScrollContentView',
              { __rect: content },
              host('RCTView', { testID: 'first', __rect: first }),
              classOf(carouselView, host('AndroidHorizontalScrollView', { testID: 'carousel', __rect: carousel }, host('RCTScrollContentView', { __rect: strip }, host('RCTView', { testID: 'slide-8', __rect: slide8 })))),
            ),
          ),
        ),
      );
      return { listView, carouselView, carousel, slide8 };
    };

    it('scrolls the scroll views that hold the element, the outermost first, each as far as needed', async () => {
      const { target, call } = setup();
      const { listView, carouselView, carousel, slide8 } = nested(target);
      const r = (await drive(call('action', { action: { type: 'scrollIntoView', matcher: { id: 'slide-8' } }, mode: 'js' }), 1000)) as { element: { testID: string; visible: boolean }; steps: { label: string }[] };
      expect(r.element).toMatchObject({ testID: 'slide-8', visible: true });
      // The list first, until the carousel is in it; then the carousel, until the slide's center is in it.
      expect(r.steps.map((x) => x.label)).toEqual(['down', 'down', 'right', 'right', 'right', 'right', 'right', 'right']);
      expect(carousel.y).toBeGreaterThanOrEqual(100);
      expect(carousel.y + carousel.height).toBeLessThanOrEqual(700);
      expect(slide8.x + slide8.width / 2).toBeLessThanOrEqual(300);
      // an element only the list holds: the carousel is left alone
      listView.scrollTo.mockClear();
      carouselView.scrollTo.mockClear();
      await expect(drive(call('action', { action: { type: 'scrollIntoView', matcher: { id: 'first' } }, mode: 'js' }), 1000)).resolves.toMatchObject({ element: { testID: 'first', visible: true } });
      expect(listView.scrollTo).toHaveBeenCalled();
      expect(carouselView.scrollTo).not.toHaveBeenCalled();
    });

    it('touches nothing when the center of the element is visible', async () => {
      const { target, call } = setup();
      const { listView } = nested(target);
      for (const id of ['first', 'title']) {
        const r = (await drive(call('action', { action: { type: 'scrollIntoView', matcher: { id } }, mode: 'js' }), 1000)) as { element: { testID: string }; steps?: unknown[] };
        expect(r.element.testID).toBe(id);
        expect(r.steps).toBeUndefined();
      }
      expect(listView.scrollTo).not.toHaveBeenCalled();
    });

    it('says so when no scroll view holds the element, and when there is no such element', async () => {
      const { target, call } = setup();
      nested(target);
      await expect(drive(call('action', { action: { type: 'scrollIntoView', matcher: { id: 'off-screen' } }, mode: 'js' }), 1000)).rejects.toMatchObject({
        errorName: 'ACTION_NOT_SUPPORTED',
        message: expect.stringContaining('no scroll view holds it'),
      });
      await expect(drive(call('action', { action: { type: 'scrollIntoView', matcher: { id: 'nope' } }, mode: 'js', timeoutMs: 100 }), 1000)).rejects.toMatchObject({ errorName: 'ELEMENT_NOT_FOUND' });
    });
  });

  it('scrollTo goes on programmatically when a drag moves nothing though there is more content (a wheel picker took it)', async () => {
    const gesture = vi.fn(async () => ({ handled: true })); // the finger lands on a picker: the list does not move
    const native = {
      getLaunchParams: () => ({ port: null, session: null }),
      locate: async () => ({ found: true, x: 0, y: 200, width: 300, height: 400, windowHasFocus: true }),
      tap: vi.fn(),
      swipe: vi.fn(),
      typeText: vi.fn(),
      gesture,
    };
    const { target, call } = setup({ native });
    const content = { x: 0, y: 200, width: 300, height: 3000 };
    const row = { x: 0, y: 200 + 2000, width: 300, height: 40 };
    const listView = {
      scrollTo: vi.fn(({ y }: { y: number }) => {
        content.y = 200 - y;
        row.y = 200 + 2000 - y;
      }),
    };
    sameRoot(target)(classOf(listView, host('RCTScrollView', { testID: 'list', __rect: { x: 0, y: 200, width: 300, height: 400 } }, host('RCTScrollContentView', { __rect: content }, host('RCTView', { testID: 'row', __rect: row })))));
    await expect(drive(call('action', { action: { type: 'scrollTo', container: { id: 'list' }, target: { id: 'row' } }, mode: 'native' }), 3000)).resolves.toMatchObject({ element: { testID: 'row' } });
    expect(gesture).toHaveBeenCalled();
    expect(listView.scrollTo.mock.calls.length).toBeGreaterThan(0);
  });

  it('scrollTo goes on until the center of the target is visible, not a 1 pt sliver of it (#45)', async () => {
    const { target, call } = setup();
    // A list below a header (y 150–200), 400 high: one step is 0.85 × 400 = 340. Row content y 739, 52 high.
    const content = { x: 0, y: 200, width: 300, height: 5000 };
    const row = { x: 0, y: 200 + 739, width: 300, height: 52 };
    const listView = {
      scrollTo: vi.fn(({ y }: { y: number }) => {
        content.y = 200 - y;
        row.y = 200 + 739 - y;
      }),
    };
    sameRoot(target)(
      host('RCTView', { testID: 'header', __rect: { x: 0, y: 150, width: 300, height: 50 } }),
      classOf(listView, host('RCTScrollView', { testID: 'list', __rect: { x: 0, y: 200, width: 300, height: 400 } }, host('RCTScrollContentView', { __rect: content }, host('RCTView', { testID: 'row', __rect: row })))),
    );
    await expect(drive(call('action', { action: { type: 'scrollTo', container: { id: 'list' }, target: { id: 'row' } }, mode: 'js' }), 1000)).resolves.toMatchObject({ element: { testID: 'row' } });
    // After one step the row showed 1 pt (y 599); the second step brings its center in.
    expect(listView.scrollTo.mock.calls.map(([a]) => (a as { y: number }).y)).toEqual([340, 680]);
    expect(row.y).toBe(259);
  });

  /** A list 400 high at y 200 whose content is `height` high, with row `id` at content y `rowY`; each scroll keeps the app busy `busyMs`. */
  function longList(height: number, rowY: number, busyMs: number | ((scroll: number) => number) = 0) {
    let busyUntil = 0;
    const s = setup({ busy: () => Date.now() < busyUntil });
    const content = { x: 0, y: 200, width: 300, height };
    const row = { x: 0, y: 200 + rowY, width: 300, height: 52 };
    const listView = {
      scrollTo: vi.fn(({ y }: { y: number }) => {
        const top = Math.min(Math.max(0, y), height - 400);
        content.y = 200 - top;
        row.y = 200 + rowY - top;
        busyUntil = Date.now() + (typeof busyMs === 'number' ? busyMs : busyMs(listView.scrollTo.mock.calls.length));
      }),
    };
    sameRoot(s.target)(classOf(listView, host('RCTScrollView', { testID: 'list', __rect: { x: 0, y: 200, width: 300, height: 400 } }, host('RCTScrollContentView', { __rect: content }, host('RCTView', { testID: 'row', __rect: row })))));
    return { ...s, listView, row };
  }

  it('scrollTo gives every step the call timeout: a long list takes longer than one timeout (#63)', async () => {
    // 19 steps of 340 bring the row's center in (offset 6460), each busy for 80 ms: 1.5 s in all, with a 300 ms timeout.
    const { call, listView } = longList(10_000, 6_800, 80);
    await expect(drive(call('action', { action: { type: 'scrollTo', container: { id: 'list' }, target: { id: 'row' } }, mode: 'js', timeoutMs: 300 }), 5_000)).resolves.toMatchObject({
      element: { testID: 'row' },
    });
    expect(listView.scrollTo.mock.calls.length).toBe(19);
  });

  it('scrollTo reports its steps for the timeline (#78), each one as it is done too (#84)', async () => {
    const { call, rt } = longList(10_000, 6_800, 80);
    const notify = vi.fn();
    (rt as unknown as { client: unknown }).client = { notify, stop() {} };
    const r = (await drive(call('action', { action: { type: 'scrollTo', container: { id: 'list' }, target: { id: 'row' } }, mode: 'js', timeoutMs: 300 }), 5_000)) as { steps: { atMs: number; ms: number; syncMs: number; label: string }[] };
    expect(r.steps).toHaveLength(19);
    expect(r.steps.every((s) => s.label === 'down' && s.syncMs >= 80 && s.ms >= s.syncMs)).toBe(true);
    expect(r.steps.map((s) => s.atMs)).toEqual([...r.steps.map((s) => s.atMs)].sort((a, b) => a - b));
    expect(notify.mock.calls.filter(([e]) => e === 'step').map(([, p]) => p)).toEqual(r.steps);
  });

  it('a SYNC_TIMEOUT inside a scrollTo step says which step, where and how long the earlier ones took (#78)', async () => {
    // Steps 1 and 2 settle after 80 ms; step 3 never does.
    const { call } = longList(10_000, 6_800, (n) => (n < 3 ? 80 : 60_000));
    const p = drive(call('action', { action: { type: 'scrollTo', container: { id: 'list' }, target: { id: 'row' } }, mode: 'js', timeoutMs: 300 }), 5_000);
    const e = (await p.then(() => null, (err: unknown) => err)) as { errorName: string; message: string; data: { timeoutMs: number; steps: unknown[] } };
    expect(e.errorName).toBe('SYNC_TIMEOUT');
    expect(e.message).toMatch(/^scrollTo \{ id: "list" \} → \{ id: "row" \}: step 3 of at most 60, offset \{"x":0,"y":1020\}, direction down, previous steps 0\.\d s: App did not become idle/);
    expect(e.data.timeoutMs).toBe(300);
    expect(e.data.steps).toHaveLength(3);
    // Each step, the failed one too, says how its wait ended; so does the error (#110).
    const steps = e.data.steps as { syncEnd?: { checks: string[] } }[];
    expect(steps.every((s) => s.syncEnd !== undefined && s.syncEnd.checks.length > 0)).toBe(true);
    expect(steps[2]!.syncEnd!.checks.at(-1)).toMatch(/busy/);
    expect((e.data as { syncEnd?: unknown }).syncEnd).toEqual(steps[2]!.syncEnd);
  });

  it('scrollTo stops after 60 steps and says where, not "both ends" (#63)', async () => {
    const { call, listView } = longList(100_000, 90_000);
    const p = drive(call('action', { action: { type: 'scrollTo', container: { id: 'list' }, target: { id: 'row' } }, mode: 'js', timeoutMs: 300 }), 5_000);
    await expect(p).rejects.toMatchObject({ errorName: 'ELEMENT_NOT_FOUND' });
    const message = await p.then(() => '', (e: Error) => e.message);
    expect(message).toContain('after 60 steps at offset {"x":0,"y":20400} (no end reached)');
    expect(message).not.toContain('both ends');
    expect(listView.scrollTo).toHaveBeenCalledTimes(60);
  });

  it('scrollTo reports both ends only when it reached them, with the steps it took (#63)', async () => {
    // 1,000 of content in a 400 view: 2 steps down to the end, one more that moves nothing, then 2 + 1 up.
    const { call } = longList(1_000, 5_000);
    const p = drive(call('action', { action: { type: 'scrollTo', container: { id: 'list' }, target: { id: 'row' } }, mode: 'js', timeoutMs: 300 }), 2_000);
    await expect(p).rejects.toMatchObject({ errorName: 'ELEMENT_NOT_FOUND', message: expect.stringContaining('to both ends (6 steps)') });
  });

  it('scrollView (6.9 full-page screenshots): the largest visible one by default, or the one around an element; scrolls it when asked', async () => {
    const { target, call } = setup();
    const big = { x: 0, y: 100, width: 300, height: 500 };
    const bigContent = { x: 0, y: 100, width: 300, height: 1500 };
    const small = { x: 0, y: 0, width: 300, height: 80 };
    const bigView = { scrollTo: vi.fn(({ y }: { y: number }) => void (bigContent.y = big.y - y)) };
    const smallView = { scrollTo: vi.fn() };
    sameRoot(target)(
      classOf(smallView, host('RCTScrollView', { testID: 'tabs', __rect: small }, host('RCTScrollContentView', { __rect: { x: 0, y: 0, width: 600, height: 80 } }))),
      classOf(bigView, host('RCTScrollView', { testID: 'feed', __rect: big }, host('RCTScrollContentView', { __rect: bigContent }, host('RCTView', { testID: 'row', ...R(130) })))),
    );
    expect(await drive(call('scrollView', {}))).toEqual({ rect: big, offset: { x: 0, y: 0 }, content: { width: 300, height: 1500 }, syncMs: expect.any(Number), syncEnd: expect.anything() });
    expect(await drive(call('scrollView', { matcher: { id: 'row' }, to: { x: 0, y: 400 } }))).toMatchObject({ offset: { x: 0, y: 400 } });
    expect(bigView.scrollTo).toHaveBeenCalledWith({ x: 0, y: 400, animated: false });
    expect(smallView.scrollTo).not.toHaveBeenCalled();
  });

  it('a point outside the element is rejected; pressKey reaches a field that is not visible', async () => {
    const { target, call } = setup();
    const onSubmitEditing = vi.fn();
    sameRoot(target)(
      host('RCTView', { testID: 'box', onPress: () => {}, ...R(0) }),
      host('AndroidTextInput', { testID: 'offscreen', onSubmitEditing, onChangeText: () => {}, value: 'x', __rect: { x: 0, y: 5000, width: 100, height: 40 } }),
    );
    await expect(drive(call('action', { action: { type: 'tap', matcher: { id: 'box' }, point: { x: 150, y: 10 } }, mode: 'js' }))).rejects.toMatchObject({
      errorName: 'ACTION_NOT_SUPPORTED',
      message: expect.stringContaining('outside the element (100×40)'),
    });
    await drive(call('action', { action: { type: 'pressKey', matcher: { id: 'offscreen' }, key: 'enter' }, mode: 'js' }));
    expect(onSubmitEditing).toHaveBeenCalledOnce();
  });

  it('drag to an element: the host gets a drag to its center (web)', async () => {
    const { target, call } = setup();
    sameRoot(target)(host('RCTView', { testID: 'card', ...R(0) }), host('RCTView', { testID: 'slot', __rect: { x: 0, y: 300, width: 200, height: 100 } }));
    await expect(drive(call('action', { action: { type: 'drag', matcher: { id: 'card' }, to: { matcher: { id: 'slot' } }, speed: 'fast' }, mode: 'native' }))).resolves.toMatchObject({
      hostInput: { kind: 'drag', from: { x: 50, y: 20 }, to: { x: 100, y: 350 }, durationMs: 250, holdMs: 800 },
    });
  });

  it('the native-module tracker counts only when the config enables it (#67)', async () => {
    const { rt, call } = setup({ trackerName: 'native-module', busy: () => true });
    await expect(call('getIdleState', {})).resolves.toEqual({ trackers: [] });
    rt.configure({ ...CONFIG, sync: { ...CONFIG.sync, trackers: { 'native-module': true } } });
    await expect(call('getIdleState', {})).resolves.toEqual({ trackers: [{ name: 'native-module', idle: false, busy: ['fake busy'] }] });
    rt.configure(CONFIG);
    await expect(call('getIdleState', {})).resolves.toEqual({ trackers: [] });
  });

  it('the native-module tracker is on by default when the build wraps native modules; the config can turn it off (#94)', async () => {
    const { rt, call } = setup({ trackerName: 'native-module', busy: () => true, nativeModules: true });
    await expect(call('getIdleState', {})).resolves.toEqual({ trackers: [{ name: 'native-module', idle: false, busy: ['fake busy'] }] });
    rt.configure(CONFIG);
    await expect(call('getIdleState', {})).resolves.toEqual({ trackers: [{ name: 'native-module', idle: false, busy: ['fake busy'] }] });
    rt.configure({ ...CONFIG, sync: { ...CONFIG.sync, trackers: { 'native-module': false } } });
    await expect(call('getIdleState', {})).resolves.toEqual({ trackers: [] });
  });

  it('a call\'s result says what its waits for idle ended on (#93)', async () => {
    let busyUntil = 0;
    const { target, call } = setup({ busy: () => Date.now() < busyUntil });
    sameRoot(target)(host('RCTView', { testID: 'a', ...R(0) }));
    busyUntil = Date.now() + 50;
    const r = (await drive(call('query', { matcher: { id: 'a' } }), 200)) as { syncMs: number; syncBusy?: string[] };
    expect(r.syncMs).toBeGreaterThanOrEqual(50);
    expect(r.syncBusy).toEqual(['fake: fake busy']);
    const idle = (await drive(call('query', { matcher: { id: 'a' } }))) as { syncBusy?: string[] };
    expect(idle.syncBusy).toBeUndefined();
  });

  it('warns once when the native-module tracker is on but the build does not wrap native modules (#74)', () => {
    const warn = vi.fn();
    const off = setup({ trackerName: 'native-module', globals: { console: { warn } } });
    const on = { ...CONFIG, sync: { ...CONFIG.sync, trackers: { 'native-module': true } } };
    off.rt.configure(CONFIG);
    expect(warn).not.toHaveBeenCalled();
    off.rt.configure(on);
    off.rt.configure(on);
    expect(warn.mock.calls).toEqual([[`[quiesco] ${NATIVE_MODULES_NOT_WRAPPED}`]]);
    const warn2 = vi.fn();
    setup({ trackerName: 'native-module', nativeModules: true, globals: { console: { warn: warn2 } } }).rt.configure(on);
    expect(warn2).not.toHaveBeenCalled();
  });

  it('getTree with include: asks the native part for the ends of the texts, except where it answers wrongly', async () => {
    const paragraphs = () => [
      host('RCTText', { testID: 'cut', numberOfLines: 1, ...R(0) }, text('A title that does not fit')),
      host('RCTText', { testID: 'fit', adjustsFontSizeToFit: true, numberOfLines: 1, ...R(40) }, text('Shrinks')),
      host('RCTText', { testID: 'middle', ellipsizeMode: 'middle', numberOfLines: 1, ...R(80) }, text('A file name')),
    ];
    const run = async (platform: 'ios' | 'android', include?: ('truncated' | 'focused')[]) => {
      const textRects = vi.fn(async () => [0, 0, 8, 20, 0, 0, 0, 0]);
      const { target, call } = setup({ platform, native: { textRects } as never });
      sameRoot(target)(...paragraphs());
      const r = (await call('getTree', include === undefined ? {} : { include })) as { root: { children: { testID: string; truncated?: boolean }[] } };
      return { asked: textRects.mock.calls.length, truncated: Object.fromEntries(r.root.children.map((c) => [c.testID, c.truncated])) };
    };
    // not asked for: no native call, no field
    expect(await run('ios')).toEqual({ asked: 0, truncated: { cut: undefined, fit: undefined, middle: undefined } });
    expect(await run('ios', ['focused'])).toMatchObject({ asked: 0 });
    expect(await run('ios', ['truncated'])).toEqual({ asked: 2, truncated: { cut: true, fit: undefined, middle: true } });
    expect(await run('android', ['truncated'])).toEqual({ asked: 2, truncated: { cut: true, fit: true, middle: undefined } });

    // without @quiesco/native in the app: the tree as ever
    const bare = setup();
    sameRoot(bare.target)(...paragraphs());
    await expect(bare.call('getTree', { include: ['truncated', 'focused'] })).resolves.toMatchObject({ root: { type: 'root' } });
  });

  it('getTree with include visibility: what a touch would reach, over everything the app draws', async () => {
    const { target, call } = setup();
    sameRoot(target)(
      host('RCTView', { testID: 'banner', __rect: { x: 0, y: 0, width: 100, height: 40 } }),
      host('RCTView', { testID: 'toast', __rect: { x: 20, y: 5, width: 60, height: 30 } }),
      host('RCTView', { testID: 'glass', pointerEvents: 'none', __rect: { x: 0, y: 100, width: 100, height: 40 } }),
      host('RCTView', { testID: 'under-glass', __rect: { x: 0, y: 100, width: 100, height: 40 } }),
      host('RCTView', { testID: 'off-screen', __rect: { x: 0, y: 900, width: 100, height: 40 } }),
    );
    const r = (await call('getTree', { include: ['visibility'] })) as { root: { children: { testID: string; visibleRatio?: number; obscured?: boolean }[] } };
    expect(r.root.children.map((c) => [c.testID, c.visibleRatio, c.obscured])).toEqual([
      ['banner', 1, true],
      ['toast', 1, undefined],
      // under what lets touches through, and above what is drawn before it
      ['glass', 1, true],
      ['under-glass', 1, undefined],
      ['off-screen', 0, undefined],
    ]);
  });

  it('windowInfo: the window, the safe area the native part tells, the keyboard while it is shown', async () => {
    const windowInsets = vi.fn(async () => ({ top: 62.004, right: 0, bottom: 34, left: 0 }));
    const shown = setup({ platform: 'ios', native: { windowInsets } as never, keyboard: () => ({ x: 0, y: 500, width: 400, height: 300 }) });
    const size = (await shown.call('windowInfo', {})) as { width: number; height: number };
    await expect(shown.call('windowInfo', {})).resolves.toEqual({ ...size, safeArea: { top: 62, right: 0, bottom: 34, left: 0 }, keyboard: { x: 0, y: 500, width: 400, height: 300 } });
    expect(size.width).toBeGreaterThan(0);

    // an app built before windowInsets (the call fails), and one without @quiesco/native: no safe area
    const old = setup({ platform: 'android', native: { windowInsets: async () => Promise.reject(new Error('not a function')) } as never });
    const bare = setup({ platform: 'android' });
    for (const s of [old, bare]) {
      const info = (await s.call('windowInfo', {})) as Record<string, unknown>;
      expect(info).not.toHaveProperty('safeArea');
      expect(info['keyboard']).toBeNull();
    }
  });

  it('getTree / getIdleState / unknown methods', async () => {
    const { target, call } = setup();
    sameRoot(target)(host('RCTView', { testID: 'a', ...R(0) }));
    await expect(call('getTree', {})).resolves.toMatchObject({ root: { type: 'RCTView', testID: 'a' } });
    await expect(call('getIdleState', {})).resolves.toEqual({ trackers: [{ name: 'fake', idle: true, busy: [] }] });
    await expect(call('nope', {})).rejects.toThrow('unknown method nope');
  });

  it('backdoor runs the registered function and waits for idle afterwards', async () => {
    let busy = false;
    const { rt, call } = setup({ busy: () => busy });
    rt.backdoors.register('loginAs', (email: string) => {
      busy = true;
      setTimeout(() => (busy = false), 300);
      return { email };
    });
    let done = false;
    const p = call('backdoor', { name: 'loginAs', args: ['a@example.com'] }).then((r) => ((done = true), r));
    await vi.advanceTimersByTimeAsync(200);
    expect(done).toBe(false); // still waiting for the app to settle
    await vi.advanceTimersByTimeAsync(200);
    await expect(p).resolves.toEqual({ value: { email: 'a@example.com' } });
  });

  it('reset clears storage, runs hooks, remounts via QuiescoRoot and reports the duration', async () => {
    const { rt, call, storageCleared } = setup();
    const order: string[] = [];
    rt.resets.onReset(() => void order.push('hook'));
    const off = rt.setRemount(() => order.push('remount'));
    await expect(drive(call('reset', {}))).resolves.toEqual({ durationMs: expect.any(Number) });
    expect(storageCleared).toHaveLength(1);
    expect(order).toEqual(['hook', 'remount']);
    off();
    await expect(drive(call('reset', {}))).rejects.toMatchObject({ errorName: 'RESET_FAILED', data: { step: 'remount' } });
  });

  it('LogBox: cleared before each soft reset, notifications off with ignore, left alone with keep (issue #31)', async () => {
    const calls: string[] = [];
    const logBox = { clearAllLogs: () => void calls.push('clear'), ignoreAllLogs: (v?: boolean) => void calls.push(`ignore:${String(v)}`) };
    const { rt, call } = setup({ logBox });
    rt.resets.onReset(() => void calls.push('hook'));
    rt.setRemount(() => calls.push('remount'));
    const config = (logBox?: 'clear' | 'ignore' | 'keep') => ({ ...rt.config, ...(logBox !== undefined ? { logBox } : {}) });
    rt.configure(config('clear'));
    await drive(call('reset', {}));
    expect(calls).toEqual(['clear', 'hook', 'remount']);
    calls.length = 0;
    rt.configure(config('ignore'));
    rt.configure(config('ignore')); // once
    await drive(call('reset', {}));
    expect(calls).toEqual(['ignore:true', 'clear', 'hook', 'remount']);
    calls.length = 0;
    rt.configure(config('keep')); // turns notifications back on, and no more clearing
    await drive(call('reset', {}));
    expect(calls).toEqual(['ignore:false', 'hook', 'remount']);
    calls.length = 0;
    rt.configure(config()); // an older host: keep
    await drive(call('reset', {}));
    expect(calls).toEqual(['hook', 'remount']);
  });

  it('a failing LogBox fails neither the configuration nor the reset', async () => {
    const broken = { clearAllLogs: () => { throw new Error('no LogBox'); }, ignoreAllLogs: () => { throw new Error('no LogBox'); } };
    const { rt, call } = setup({ logBox: broken });
    rt.setRemount(() => {});
    expect(() => rt.configure({ ...rt.config, logBox: 'ignore' })).not.toThrow();
    await expect(drive(call('reset', {}))).resolves.toEqual({ durationMs: expect.any(Number) });
  });

  it('reset puts the Expo Router state back before the remount, reports the route and fails when the app wanders off (issue #1)', async () => {
    const { rt, call } = setup();
    const order: string[] = [];
    const initial = { index: 0, routes: [{ name: '__root', state: { index: 0, routes: [{ name: 'index' }] } }] };
    const pushed = { index: 0, routes: [{ name: '__root', state: { index: 1, routes: [{ name: 'index' }, { name: 'students/new' }] } }] };
    let state: object = initial;
    let redirect: object | null = null;
    rt.navigation.setRef({
      isReady: () => true,
      getRootState: () => state as never,
      resetRoot: (s) => {
        order.push('navigation');
        state = s as object;
      },
    });
    rt.resets.onReset(() => void order.push('hook'));
    rt.setRemount(() => {
      order.push('remount');
      if (redirect !== null) state = redirect; // e.g. a screen that navigates on mount from uncleared state
    });
    await expect(call('route', {})).resolves.toEqual({ route: '/' });
    state = pushed;
    await expect(call('route', {})).resolves.toEqual({ route: '/students/new' });
    await expect(drive(call('reset', {}))).resolves.toEqual({ durationMs: expect.any(Number), route: '/' });
    expect(order).toEqual(['hook', 'navigation', 'remount']);
    expect(state).toEqual(initial);
    redirect = pushed;
    await expect(drive(call('reset', {}))).rejects.toMatchObject({ errorName: 'RESET_FAILED', data: { step: 'navigation', message: expect.stringMatching(/on \/students\/new after the soft reset, not on its initial route \//) } });
  });

  /** A navigation container that takes resets, a remount that records itself, and a scenario that ended on a pushed screen. */
  function pushedScreen(rt: AgentRuntime, order: string[], onRemount: () => void = () => {}) {
    const initial = { index: 0, routes: [{ name: 'index' }] };
    let state: object = initial;
    rt.navigation.setRef({
      isReady: () => true,
      getRootState: () => state as never,
      resetRoot: (s) => {
        order.push('navigation');
        state = s as object;
      },
    });
    rt.setRemount(() => {
      order.push('remount');
      onRemount();
    });
    return { push: () => void (state = { index: 1, routes: [{ name: 'index' }, { name: 'detail' }] }), go: (to: string) => void (state = { index: 0, routes: [{ name: to }] }) };
  }

  it('reset waits for the native transition of its navigation before it remounts (iOS), not for what the old tree loads', async () => {
    const native = { getLaunchParams: () => ({ port: null, session: null }), idleState: () => ({ settling: false, reasons: [] }) } as never;
    for (const [trackerName, waits] of [['native', true], ['network', false]] as const) {
      let busy = false;
      const { rt, call } = setup({ native, trackerName, busy: () => busy });
      const order: string[] = [];
      const nav = pushedScreen(rt, order);
      await drive(call('reset', {})); // the first reset: nothing to put back
      expect(order).toEqual(['remount']);
      nav.push();
      busy = true;
      const reset = call('reset', {});
      reset.catch(() => {});
      await vi.advanceTimersByTimeAsync(200);
      expect(order).toEqual(waits ? ['remount', 'navigation'] : ['remount', 'navigation', 'remount']);
      busy = false;
      await expect(drive(reset)).resolves.toMatchObject({ route: '/' });
      expect(order).toEqual(['remount', 'navigation', 'remount']);
    }
  });

  it('reset remounts after 3 s when the transition never ends, and at once where the native module reports none (Android, web)', async () => {
    const native = { getLaunchParams: () => ({ port: null, session: null }), idleState: () => ({ settling: true, reasons: ['transition'] }) } as never;
    for (const [mod, afterMs] of [[native, 3000], [null, 0]] as const) {
      let busy = false;
      const { rt, call } = setup({ native: mod, trackerName: 'native', busy: () => busy });
      const order: string[] = [];
      const nav = pushedScreen(rt, order, () => void (busy = false));
      await drive(call('reset', {}));
      nav.push();
      busy = true;
      const reset = call('reset', {});
      reset.catch(() => {});
      await vi.advanceTimersByTimeAsync(afterMs === 0 ? 100 : afterMs - 500);
      expect(order).toEqual(afterMs === 0 ? ['remount', 'navigation', 'remount'] : ['remount', 'navigation']);
      await expect(drive(reset, 1000)).resolves.toMatchObject({ route: '/' });
      expect(order).toEqual(['remount', 'navigation', 'remount']);
    }
  });

  it('RESET_FAILED at navigation names untracked native module calls in a native build that does not wrap them', async () => {
    for (const [opts, hinted] of [[{}, true], [{ nativeModules: true }, false], [{ platform: 'web' }, false]] as const) {
      const { rt, call } = setup(opts);
      const order: string[] = [];
      let redirect = false;
      const nav = pushedScreen(rt, order, () => redirect && nav.go('login'));
      await drive(call('reset', {}));
      redirect = true; // e.g. the home screen reads its session from AsyncStorage, then replaces itself with /login
      const failure = await drive(call('reset', {})).catch((e: unknown) => e as QuiescoError<'RESET_FAILED'>);
      expect(failure).toMatchObject({ errorName: 'RESET_FAILED', data: { step: 'navigation', message: expect.stringMatching(/^the app is on \/login after the soft reset, not on its initial route \//) } });
      expect((failure as Error).message.includes('nativeModules: true')).toBe(hinted);
    }
  });

  it('goBack closes the keyboard first, then hands the back to the host (issue #4)', async () => {
    let keyboard: { x: number; y: number; width: number; height: number } | null = { x: 0, y: 500, width: 400, height: 300 };
    const { deps, call } = setup({ keyboard: () => keyboard });
    vi.mocked(deps.dismissKeyboard).mockImplementation(() => void (keyboard = null));
    // Says so: the host must not press back for the keyboard as well (the system reports it shown a moment longer).
    await expect(drive(call('action', { action: { type: 'goBack' }, mode: 'native' }))).resolves.toMatchObject({ hostInput: { kind: 'goBack', keyboardDismissed: true } });
    expect(deps.dismissKeyboard).toHaveBeenCalledTimes(1);
    const again = await drive(call('action', { action: { type: 'goBack' }, mode: 'native' }));
    expect(again).toMatchObject({ hostInput: { kind: 'goBack' } });
    expect((again as { hostInput: { keyboardDismissed?: boolean } }).hostInput.keyboardDismissed).toBeUndefined();
    expect(deps.dismissKeyboard).toHaveBeenCalledTimes(1);
  });

  it('nativeCover: UIKit views of another window over the app, not a Modal; unsupported without the native module (#128)', async () => {
    expect(await setup().call('nativeCover', {})).toEqual({ supported: false });
  });

  it('route is null and reset has no navigation step without Expo Router', async () => {
    const { rt, call } = setup();
    rt.setRemount(() => {});
    await expect(call('route', {})).resolves.toEqual({ route: null });
    await expect(drive(call('reset', {}))).resolves.toEqual({ durationMs: expect.any(Number) });
  });

  it('native mode taps through @quiesco/native using the native view tag', async () => {
    const native = {
      getLaunchParams: () => ({ port: null, session: null }),
      locate: vi.fn(async () => ({ found: true, x: 0, y: 10, width: 100, height: 40, windowHasFocus: true })),
      tap: vi.fn(async () => ({ handled: true })),
      swipe: vi.fn(),
      typeText: vi.fn(),
    };
    const { call, target } = setup({ native });
    sameRoot(target)(host('RCTView', { testID: 'go', ...R(10) }));
    await expect(drive(call('action', { action: { type: 'tap', matcher: { id: 'go' } }, mode: 'native' }))).resolves.toMatchObject({ element: { testID: 'go' } });
    expect(native.tap).toHaveBeenCalledWith(expect.any(Number), 0, 0, 50, 1);
  });

  it('native mode dismisses a software keyboard that covers the target, then taps it', async () => {
    let keyboard: { x: number; y: number; width: number; height: number } | null = { x: 0, y: 500, width: 400, height: 300 };
    const native = {
      getLaunchParams: () => ({ port: null, session: null }),
      locate: vi.fn(async () => ({ found: true, x: 0, y: 520, width: 100, height: 40, windowHasFocus: true })),
      tap: vi.fn(async () => ({ handled: true })),
      swipe: vi.fn(),
      typeText: vi.fn(),
    };
    const { call, deps, target } = setup({ native, keyboard: () => keyboard });
    const order: string[] = [];
    vi.mocked(deps.dismissKeyboard).mockImplementation(() => {
      order.push('dismiss');
      keyboard = null;
    });
    native.tap.mockImplementation(async () => {
      order.push('tap');
      return { handled: true };
    });
    sameRoot(target)(host('RCTView', { testID: 'save', ...R(520) }), host('RCTView', { testID: 'top', ...R(10) }));
    await expect(drive(call('action', { action: { type: 'tap', matcher: { id: 'save' } }, mode: 'native' }))).resolves.toMatchObject({ element: { testID: 'save' } });
    expect(order).toEqual(['dismiss', 'tap']);
    // not covered: the keyboard stays
    keyboard = { x: 0, y: 500, width: 400, height: 300 };
    await drive(call('action', { action: { type: 'tap', matcher: { id: 'top' } }, mode: 'native' }));
    expect(deps.dismissKeyboard).toHaveBeenCalledOnce();
    // js mode calls the handler directly: no touch to block
    await drive(call('action', { action: { type: 'tap', matcher: { id: 'save' } }, mode: 'js' })).catch(() => undefined);
    expect(deps.dismissKeyboard).toHaveBeenCalledOnce();
  });

  it('setValue on a component without a host of its own (Android DateTimePicker) calls its onChange', async () => {
    const { target, call } = setup();
    const commit = sameRoot(target);
    const onChange = vi.fn();
    function DateTimePicker() {
      return null;
    }
    commit(host('RCTView', { testID: 'screen', ...R(0) }), { tag: 0, type: DateTimePicker, props: { testID: 'when', value: new Date(0), onChange }, children: [] });
    const d = new Date(2027, 2, 8, 12);
    await expect(drive(call('action', { action: { type: 'setValue', matcher: { id: 'when' }, value: { date: d.toISOString() } }, mode: 'native', timeoutMs: 1000 }))).resolves.toEqual({ syncMs: expect.any(Number), syncEnd: expect.anything() });
    // a date picker (the default mode): the picked day at the value's time, as the native dialog does
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ type: 'set' }), new Date(2027, 2, 8, new Date(0).getHours(), new Date(0).getMinutes()));
    // Only id / type / index matchers reach such components.
    await expect(drive(call('action', { action: { type: 'setValue', matcher: { id: 'when', text: 'x' }, value: 1 }, mode: 'js', timeoutMs: 300 }), 400)).rejects.toMatchObject({ errorName: 'ELEMENT_NOT_FOUND' });
  });

  describe("setValue on @expo/ui's DateTimePicker (issue #29)", () => {
    function DateTimePicker() {
      return null;
    }
    function Host() {
      return null;
    }
    function NativePicker() {
      return null;
    }
    const rect = (x: number, y: number, width: number, height: number) => ({ __rect: { x, y, width, height } });
    const SCREEN = rect(0, 0, 400, 800);
    /** <DateTimePicker testID> → Host → a host view → NativePicker → the native view, as @expo/ui renders it. */
    const picker = (o: { onValueChange: () => void; hostRect: Record<string, unknown>; viewRect?: Record<string, unknown>; viewTestID?: string }) => ({
      tag: 0,
      type: DateTimePicker,
      props: { testID: 'birthday-picker', value: new Date(2000, 0, 1, 9, 30), onValueChange: o.onValueChange },
      children: [
        {
          tag: 0,
          type: Host,
          props: {},
          children: [
            host('ViewManagerAdapter_ExpoUI_HostView', o.hostRect, ...(o.viewRect !== undefined ? [{ tag: 0, type: NativePicker, props: { testID: o.viewTestID, selection: new Date(), onDateChange: () => {} }, children: [host('ViewManagerAdapter_ExpoUI_DatePickerView', { testID: o.viewTestID, ...o.viewRect })] }] : [])),
          ],
        },
      ],
    });
    const setBirthday = (call: (m: string, p: unknown) => Promise<unknown>, mode: 'native' | 'js' = 'native', timeoutMs = 1000) =>
      call('action', { action: { type: 'setValue', matcher: { id: 'birthday-picker' }, value: '2012-05-20' }, mode, timeoutMs });
    const picked = new Date(2012, 4, 20, 9, 30);

    it('iOS: the testID is on a view that reports no height; the Host around it shows it', async () => {
      const { target, call } = setup({ platform: 'ios' });
      const onValueChange = vi.fn();
      sameRoot(target)(host('RCTView', SCREEN, picker({ onValueChange, hostRect: rect(16, 100, 370, 216), viewRect: rect(16, 100, 370, 0), viewTestID: 'birthday-picker' })));
      await expect(drive(setBirthday(call))).resolves.toMatchObject({ element: { testID: 'birthday-picker' } });
      expect(onValueChange).toHaveBeenCalledWith(expect.objectContaining({ type: 'set' }), picked);
    });

    it('Android inline under alignItems: center: the view is 0×0 and the Host 0 wide; the parent shows it', async () => {
      const { target, call } = setup();
      const onValueChange = vi.fn();
      sameRoot(target)(host('RCTView', SCREEN, host('RCTView', rect(0, 200, 400, 122), picker({ onValueChange, hostRect: rect(200, 200, 0, 122), viewRect: rect(200, 200, 0, 0), viewTestID: 'birthday-picker' }))));
      await expect(drive(setBirthday(call, 'js'))).resolves.toMatchObject({ element: { testID: 'birthday-picker' } });
      expect(onValueChange).toHaveBeenCalledWith(expect.objectContaining({ type: 'set' }), picked);
    });

    it('Android dialog: no host has the testID and the Host is 0 high; the component is found by its own testID', async () => {
      const { target, call } = setup();
      const onValueChange = vi.fn();
      sameRoot(target)(host('RCTView', SCREEN, picker({ onValueChange, hostRect: rect(16, 175, 379, 0) })));
      await expect(drive(setBirthday(call))).resolves.toEqual({ syncMs: expect.any(Number), syncEnd: expect.anything() });
      expect(onValueChange).toHaveBeenCalledWith(expect.objectContaining({ type: 'set' }), picked);
    });

    it('still fails where the picker is really not visible, and for a sizeless element that is no value control', async () => {
      const { target, call } = setup({ platform: 'ios' });
      const commit = sameRoot(target);
      const onValueChange = vi.fn();
      // the Host is below the window
      commit(host('RCTView', SCREEN, picker({ onValueChange, hostRect: rect(16, 900, 370, 216), viewRect: rect(16, 900, 370, 0), viewTestID: 'birthday-picker' })));
      await expect(drive(setBirthday(call, 'native', 300), 400)).rejects.toMatchObject({ errorName: 'ELEMENT_NOT_FOUND', message: expect.stringContaining('not visible') });
      // a 0-high view with a testID and no control around it
      commit(host('RCTView', SCREEN, host('RCTView', { testID: 'birthday-picker', onLayout: () => {}, ...rect(16, 100, 370, 0) })));
      await expect(drive(setBirthday(call, 'native', 300), 400)).rejects.toMatchObject({ errorName: 'ELEMENT_NOT_FOUND', message: expect.stringContaining('it has no size (370×0)') });
      expect(onValueChange).not.toHaveBeenCalled();
    });
  });

  it('accessibilityAction reaches an element that is not on screen; adjustSlider rejects non-sliders', async () => {
    const { target, call } = setup();
    const commit = sameRoot(target);
    const onAccessibilityAction = vi.fn();
    commit(
      host('RCTView', { testID: 'stepper', accessibilityActions: [{ name: 'increment' }], onAccessibilityAction, __rect: { x: 0, y: 5000, width: 10, height: 10 } }),
      { tag: 0, type: 'Switch', props: { value: false, onValueChange: () => {} }, children: [host('RCTSwitch', { testID: 'sw', ...R(0) })] },
    );
    await drive(call('action', { action: { type: 'accessibilityAction', matcher: { id: 'stepper' }, name: 'increment' }, mode: 'js', timeoutMs: 1000 }));
    expect(onAccessibilityAction).toHaveBeenCalledWith({ nativeEvent: { actionName: 'increment' } });
    await expect(drive(call('action', { action: { type: 'adjustSlider', matcher: { id: 'sw' }, position: 0.5 }, mode: 'js', timeoutMs: 1000 }))).rejects.toMatchObject({ errorName: 'ACTION_NOT_SUPPORTED', message: expect.stringContaining('not a slider (found a switch)') });
  });

});

describe('AgentRuntime lifecycle (Phase 6.5)', () => {
  beforeEach(() => vi.useFakeTimers({ now: 0, toFake: ['setTimeout', 'clearTimeout', 'Date'] }));
  afterEach(() => vi.useRealTimers());

  const native = (args?: string | null, suspend?: () => Promise<boolean>) => ({
    getLaunchParams: () => ({ port: '7401', session: 'sess', ...(args !== undefined ? { args } : {}) }),
    locate: vi.fn(),
    tap: vi.fn(),
    swipe: vi.fn(),
    typeText: vi.fn(),
    ...(suspend !== undefined ? { suspend } : {}),
  });

  it('reads typed launch arguments from @quiesco/native (base64 JSON), once', () => {
    const json = JSON.stringify({ user: 'ann', retries: 3, flags: { beta: true }, list: [1, null] });
    const getLaunchParams = vi.fn(() => ({ port: '7401', session: 'sess', args: Buffer.from(json).toString('base64') }));
    const { rt, target } = setup({ native: { ...native(), getLaunchParams } });
    target['atob'] = (b: string) => Buffer.from(b, 'base64').toString('binary');
    expect(rt.launchArgs()).toEqual({ user: 'ann', retries: 3, flags: { beta: true }, list: [1, null] });
    expect(rt.launchArgs()).toEqual({ user: 'ann', retries: 3, flags: { beta: true }, list: [1, null] });
    expect(getLaunchParams).toHaveBeenCalledTimes(1);
  });

  it('returns {} without launch arguments (JS-only build, or a native build launched without them)', () => {
    expect(setup().rt.launchArgs()).toEqual({});
    expect(setup({ native: native(null) }).rt.launchArgs()).toEqual({});
  });

  it('workerIndex() is null until the host sends its config, then the worker it serves (Phase 6.12)', () => {
    const { rt } = setup();
    expect(rt.workerIndex()).toBeNull();
    rt.configure({ ...rt.config, workerIndex: 2 });
    expect(rt.workerIndex()).toBe(2);
    // Older hosts send no index: the only worker.
    rt.configure({ sync: rt.config.sync, logLevel: 'warn' });
    expect(rt.workerIndex()).toBe(0);
  });

  it('configure replaces the agent config at runtime (tracker switches, ignoreUrls)', async () => {
    const { rt, call } = setup();
    await call('configure', { config: { ...CONFIG, sync: { ...CONFIG.sync, trackers: { fake: false } as never, timeoutMs: 777 } } });
    expect(rt.config.sync.timeoutMs).toBe(777);
    expect(await call('getIdleState', {})).toEqual({ trackers: [] });
  });

  it('deviceInfo reports the window, pixel ratio and app state', async () => {
    const { call } = setup({ appState: () => 'background' });
    expect(await call('deviceInfo', {})).toEqual({ window: { width: 400, height: 800 }, pixelRatio: 3, appState: 'background', colorScheme: 'dark', fontScale: 1.235, locale: 'ja-JP' });
  });

  it('setOrientation asks @quiesco/native (iOS) and reports what it said; unsupported without it', async () => {
    const rotate = vi.fn(async (landscape: boolean) => (landscape ? '' : 'The requested orientation is not supported'));
    const s = setup({ native: { ...native(), setOrientation: rotate } });
    expect(await s.call('setOrientation', { orientation: 'landscape' })).toEqual({ supported: true });
    expect(await s.call('setOrientation', { orientation: 'portrait' })).toEqual({ supported: true, error: 'The requested orientation is not supported' });
    expect(rotate.mock.calls).toEqual([[true], [false]]);
    expect(await setup().call('setOrientation', { orientation: 'landscape' })).toEqual({ supported: false });
  });

  it('getClipboard / setClipboard go through @quiesco/native; unsupported without it', async () => {
    let clip = 'before';
    const s = setup({
      native: {
        ...native(),
        getClipboard: async () => clip,
        setClipboard: async (t: string) => {
          clip = t;
        },
      },
    });
    expect(await s.call('getClipboard', {})).toEqual({ supported: true, text: 'before' });
    expect(await s.call('setClipboard', { text: 'こんにちは' })).toEqual({ supported: true });
    expect(clip).toBe('こんにちは');
    expect(await setup().call('getClipboard', {})).toEqual({ supported: false });
    expect(await setup().call('setClipboard', { text: 'x' })).toEqual({ supported: false });
  });

  it('configure switches simulated offline mode; the agent’s own connection stays exempt', async () => {
    const opened: string[] = [];
    const s = setup({ globals: { fetch: async (url: string) => void opened.push(url) } });
    const fetch = s.target['fetch'] as (u: string) => Promise<void>;
    s.rt.mount({});
    await s.call('configure', { config: { ...CONFIG, network: { offline: true } } });
    await fetch('http://localhost:3001/todos');
    await fetch(`http://localhost:${s.rt.client?.url.split(':').pop() ?? ''}/own`);
    await s.call('configure', { config: CONFIG });
    await fetch('http://localhost:3001/todos');
    expect(opened).toEqual(['http://offline.quiesco.invalid/', expect.stringMatching(/^http:\/\/localhost:\d+\/own$/), 'http://localhost:3001/todos']);
  });

  it('suspend uses @quiesco/native when it can, else reports false', async () => {
    const suspend = vi.fn(async () => true);
    expect(await setup({ native: native(undefined, suspend) }).call('suspend', {})).toEqual({ suspended: true });
    expect(suspend).toHaveBeenCalledTimes(1);
    expect(await setup().call('suspend', {})).toEqual({ suspended: false });
  });
});

describe('AgentRuntime webview (Phase 6.8)', () => {
  beforeEach(() => vi.useFakeTimers({ now: 0, toFake: ['setTimeout', 'clearTimeout', 'Date'] }));
  afterEach(() => vi.useRealTimers());

  const bridge = (over: Record<string, unknown> = {}) => ({
    getLaunchParams: () => ({ port: '7401', session: 'sess' }),
    locate: vi.fn(),
    tap: vi.fn(),
    swipe: vi.fn(),
    typeText: vi.fn(),
    webviewInfo: vi.fn(async () => ({ found: true, x: 0, y: 100, width: 390, height: 600, insetTop: 4, insetLeft: 0, loading: false })),
    webviewEval: vi.fn(async (_tag: number, script: string) => `ran:${script}`),
    webviewAddStartScript: vi.fn(async (_tag: number, _source: string) => true),
    ...over,
  });

  it('evaluates the script in the only WebView on screen; registers the page hook once per WebView', async () => {
    const native = bridge();
    const { target, call } = setup({ native });
    sameRoot(target)(host('RCTView', { testID: 'page', ...R(0) }, host('RNCWebView', { testID: 'help', ...R(100) })));
    const r = await drive(call('webview', { script: 'document.title' }));
    // The content rect comes from the native view, below its inset.
    expect(r).toEqual({ syncMs: expect.any(Number), syncEnd: expect.anything(), rect: { x: 0, y: 104, width: 390, height: 600 }, loading: false, value: 'ran:document.title' });
    await drive(call('webview', { matcher: { id: 'help' }, script: '1' }));
    expect(native.webviewAddStartScript).toHaveBeenCalledTimes(1);
    expect(native.webviewAddStartScript.mock.calls[0]?.[1]).toContain('__quiescoPending');
  });

  it('several WebViews need a matcher; none fails with ELEMENT_NOT_FOUND after the timeout', async () => {
    const { target, call } = setup({ native: bridge() });
    const commit = sameRoot(target);
    commit(host('RNCWebView', { testID: 'a', ...R(0) }), host('RNCWebView', { testID: 'b', ...R(50) }));
    await expect(drive(call('webview', { script: '1' }))).rejects.toMatchObject({ errorName: 'MULTIPLE_MATCHES' });
    commit(host('RCTView', { testID: 'nothing', ...R(0) }));
    await expect(drive(call('webview', { script: '1', timeoutMs: 300 }), 1000)).rejects.toMatchObject({ errorName: 'ELEMENT_NOT_FOUND', message: expect.stringMatching(/No WebView on screen/) });
  });

  it('needs @quiesco/native on iOS / Android; on the web the host evaluates in the iframe', async () => {
    const plain = setup();
    sameRoot(plain.target)(host('RNCWebView', { testID: 'help', ...R(0) }));
    await expect(drive(plain.call('webview', { script: '1' }))).rejects.toMatchObject({ errorName: 'ACTION_NOT_SUPPORTED', data: { action: 'webview' } });

    const web = setup({ platform: 'web' });
    sameRoot(web.target)(host('div', { testID: 'help-box', ...R(0) }, host('iframe', { ...R(10) })));
    expect(await drive(web.call('webview', { matcher: { id: 'help-box' }, script: '1' }))).toEqual({ syncMs: expect.any(Number), syncEnd: expect.anything(), rect: { x: 0, y: 10, width: 100, height: 40 }, viaHost: true });
  });

  it('reports a native WebView without its content and evaluation failures', async () => {
    const empty = setup({ native: bridge({ webviewInfo: vi.fn(async () => ({ found: false })) }) });
    sameRoot(empty.target)(host('RNCWebView', { ...R(0) }));
    await expect(drive(empty.call('webview', { script: '1' }))).rejects.toMatchObject({ errorName: 'ELEMENT_NOT_FOUND' });

    const failing = setup({ native: bridge({ webviewEval: vi.fn(async () => Promise.reject(new Error('boom'))) }) });
    sameRoot(failing.target)(host('RNCWebView', { ...R(0) }));
    await expect(drive(failing.call('webview', { script: '1' }))).rejects.toMatchObject({ errorName: 'ACTION_NOT_SUPPORTED', message: expect.stringMatching(/boom/) });
  });
});
