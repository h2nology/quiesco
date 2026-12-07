import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fromNativeError, hitTest, nativePerformer } from '../src/actions/native';
import type { NativeBridge } from '../src/actions/native';
import type { Clock } from '../src/sync';
import { node, tree } from './helpers/nodes';

const clock: Clock = { setTimeout: (cb, ms) => setTimeout(cb, ms), clearTimeout: (id) => clearTimeout(id as number), now: () => Date.now() };

function bridge(locations: Partial<Awaited<ReturnType<NativeBridge['locate']>>>[] = [{}]) {
  let i = 0;
  return {
    locate: vi.fn(async () => {
      const l = locations[Math.min(i++, locations.length - 1)];
      return { found: true, x: 0, y: 0, width: 100, height: 40, windowHasFocus: true, ...l };
    }),
    tap: vi.fn(async (_tag: number, _x: number, _y: number, _holdMs: number, _count: number) => ({ handled: true })),
    swipe: vi.fn(async (_tag: number, _fx: number, _fy: number, _tx: number, _ty: number, _ms: number) => ({ handled: true })),
    typeText: vi.fn(async (_t: number, text: string) => ({ text })),
  };
}

function setup(b: ReturnType<typeof bridge>, roots = tree({ testID: 'btn', tag: 7, rect: { x: 0, y: 0, width: 100, height: 40 } })) {
  const target = roots[0]!;
  const p = nativePerformer({ bridge: b, clock, roots: () => roots, viewport: () => ({ width: 400, height: 800 }), action: 'tap', matcher: { id: 'btn' }, deadline: Date.now() + 5000 });
  return { p, target, roots };
}

describe('hitTest', () => {
  it('returns the topmost node in render order, skipping pointerEvents none / box-none and hidden nodes', () => {
    const roots = tree(
      { testID: 'button', rect: { x: 0, y: 0, width: 100, height: 40 }, children: [{ testID: 'label', rect: { x: 10, y: 10, width: 50, height: 20 } }] },
      { testID: 'overlay-none', rect: { x: 0, y: 0, width: 400, height: 800 }, props: { pointerEvents: 'none' } },
      { testID: 'overlay-box-none', rect: { x: 0, y: 0, width: 400, height: 800 }, props: { pointerEvents: 'box-none' } },
      { testID: 'hidden', rect: { x: 0, y: 0, width: 400, height: 800 }, hidden: true },
    );
    expect(hitTest(roots, { x: 20, y: 15 })?.testID).toBe('label');
    expect(hitTest(roots, { x: 90, y: 35 })?.testID).toBe('button');
    expect(hitTest(roots, { x: 300, y: 300 })).toBeNull();
    const covered = [...roots, node({ testID: 'toast', rect: { x: 0, y: 0, width: 400, height: 100 } })];
    expect(hitTest(covered, { x: 20, y: 15 })?.testID).toBe('toast');
  });

  it('does not hit the part of a node its clipping ancestor cuts off (#45)', () => {
    // A row scrolled up under the header: its rect reaches into the header, but the list clips it.
    const roots = tree(
      { testID: 'header', rect: { x: 0, y: 150, width: 300, height: 50 } },
      { testID: 'list', clips: true, rect: { x: 0, y: 200, width: 300, height: 400 }, children: [{ testID: 'row', rect: { x: 0, y: 154, width: 300, height: 52 } }] },
    );
    expect(hitTest(roots, { x: 150, y: 180 })?.testID).toBe('header');
    expect(hitTest(roots, { x: 150, y: 203 })?.testID).toBe('row');
    const unclipped = tree({ testID: 'header', rect: { x: 0, y: 150, width: 300, height: 50 } }, { testID: 'box', rect: { x: 0, y: 200, width: 300, height: 400 }, children: [{ testID: 'row', rect: { x: 0, y: 154, width: 300, height: 52 } }] });
    expect(hitTest(unclipped, { x: 150, y: 180 })?.testID).toBe('row'); // overflow visible: drawn over the header
  });

  it('tests the content of a Modal last, and outside the clip of what the Modal is rendered in (#131)', () => {
    // A bottom sheet rendered inside the screen's scroll view; a menu pinned below that scroll view.
    const screen = (hostType: string) =>
      tree(
        {
          testID: 'home',
          clips: true,
          rect: { x: 0, y: 0, width: 402, height: 776 },
          children: [
            { type: hostType, rect: { x: 0, y: 0, width: 0, height: 0 }, children: [{ testID: 'sheet', rect: { x: 0, y: 617, width: 402, height: 257 }, children: [{ testID: 'item-2', rect: { x: 16, y: 778, width: 370, height: 72 } }] }] },
            { testID: 'row', rect: { x: 0, y: 600, width: 402, height: 100 } },
          ],
        },
        { testID: 'menu', rect: { x: 8, y: 776, width: 386, height: 56 } },
      );
    for (const type of ['ModalHostView', 'RCTModalHostView']) {
      expect(hitTest(screen(type), { x: 200, y: 800 })?.testID).toBe('item-2'); // over the menu, below the scroll view
      expect(hitTest(screen(type), { x: 200, y: 650 })?.testID).toBe('sheet'); // over a later sibling in the scroll view
      expect(hitTest(screen(type), { x: 200, y: 300 })?.testID).toBe('home'); // nothing of the Modal there
    }
    expect(hitTest(screen('RCTView'), { x: 200, y: 800 })?.testID).toBe('menu'); // not a Modal: clipped by the scroll view
  });

  it('a Modal is over the app also when what it is rendered in is hidden or takes no touches (#131)', () => {
    const under = (wrapper: object) =>
      tree({ ...wrapper, rect: { x: 0, y: 0, width: 400, height: 4 }, children: [{ type: 'ModalHostView', children: [{ testID: 'ok', rect: { x: 0, y: 700, width: 400, height: 50 } }] }] }, { testID: 'menu', rect: { x: 0, y: 650, width: 400, height: 150 } });
    expect(hitTest(under({ hidden: true }), { x: 200, y: 720 })?.testID).toBe('ok');
    expect(hitTest(under({ props: { pointerEvents: 'none' } }), { x: 200, y: 720 })?.testID).toBe('ok');
    // a later Modal is over an earlier one, also when it is rendered inside it
    const nested = tree({ type: 'ModalHostView', children: [{ testID: 'first', rect: { x: 0, y: 0, width: 400, height: 800 }, children: [{ type: 'ModalHostView', children: [{ testID: 'second', rect: { x: 0, y: 0, width: 400, height: 100 } }] }, { testID: 'first-ok', rect: { x: 0, y: 0, width: 400, height: 100 } }] }] });
    expect(hitTest(nested, { x: 200, y: 50 })?.testID).toBe('second');
    expect(hitTest(nested, { x: 200, y: 500 })?.testID).toBe('first');
    // on the web a portal renders the Modal: its first host is a view of the Modal itself
    const web = tree({ testID: 'page', clips: true, rect: { x: 0, y: 0, width: 400, height: 600 }, children: [{ testID: 'dialog', inPortal: true, rect: { x: 0, y: 0, width: 400, height: 800 }, children: [{ testID: 'ok', rect: { x: 0, y: 700, width: 400, height: 50 } }] }] }, { testID: 'menu', rect: { x: 0, y: 650, width: 400, height: 150 } });
    expect(hitTest(web, { x: 200, y: 720 })?.testID).toBe('ok');
    expect(hitTest(web, { x: 200, y: 660 })?.testID).toBe('dialog');
  });

  it('a sibling with a higher zIndex is over a later one', () => {
    const front = { testID: 'front', rect: { x: 20, y: 10, width: 80, height: 40 } };
    const back = { testID: 'back', rect: { x: 0, y: 0, width: 200, height: 60 } };
    const at = (zIndex?: number, backZ?: number) => hitTest(tree({ ...front, ...(zIndex === undefined ? {} : { zIndex }) }, { ...back, ...(backZ === undefined ? {} : { zIndex: backZ }) }), { x: 60, y: 30 })?.testID;
    expect(at(1)).toBe('front');
    expect(at(1, 1)).toBe('back'); // the same zIndex: render order
    expect(at(1, 2)).toBe('back');
    expect(at(undefined, -1)).toBe('front');
    expect(at()).toBe('back');
  });
});

describe('nativePerformer', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] }));
  afterEach(() => vi.useRealTimers());

  it('waits until the native view stops moving, then taps it by tag', async () => {
    const b = bridge([{ x: 300 }, { x: 120 }, { x: 0 }, { x: 0 }]);
    const { p, target } = setup(b);
    const done = p.tap(target);
    await vi.advanceTimersByTimeAsync(100);
    await done;
    expect(b.locate).toHaveBeenCalledTimes(4);
    expect(b.tap).toHaveBeenCalledWith(7, 0, 0, 50, 1);
  });

  it('long press, double tap', async () => {
    const b = bridge();
    const { p, target } = setup(b);
    const run = async (f: () => Promise<unknown>) => {
      const x = f();
      await vi.advanceTimersByTimeAsync(50);
      await x;
    };
    await run(() => p.longPress(target, 1200));
    await run(() => p.longPress(target));
    await run(() => p.multiTap(target, 2));
    expect(b.tap.mock.calls).toEqual([
      [7, 0, 0, 1200, 1],
      [7, 0, 0, 800, 1],
      [7, 0, 0, 50, 2],
    ]);
  });

  it('types by focusing with a tap, then through the IME path; clear replaces with ""', async () => {
    const b = bridge();
    const { p, target } = setup(b);
    const t = p.type(target, '买牛奶');
    await vi.advanceTimersByTimeAsync(50);
    await t;
    const c = p.clear(target);
    await vi.advanceTimersByTimeAsync(50);
    await c;
    expect(b.tap).toHaveBeenCalledTimes(2);
    expect(b.typeText.mock.calls).toEqual([
      [7, '买牛奶', false],
      [7, '', true],
    ]);
  });

  it('types one character at a time with intervalMs between them, after one focusing tap (#52)', async () => {
    const b = bridge();
    const { p, target } = setup(b);
    const times: number[] = [];
    b.typeText.mockImplementation(async (_t: number, text: string) => (times.push(Date.now()), { text }));
    const t = p.type(target, 'a👍🏽b', 80);
    await vi.advanceTimersByTimeAsync(500);
    await t;
    expect(b.tap).toHaveBeenCalledTimes(1);
    expect(b.typeText.mock.calls).toEqual([
      [7, 'a', false],
      [7, '👍🏽', false], // one key: a grapheme, not its code points
      [7, 'b', false],
    ]);
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(80);
    expect(times[2]! - times[1]!).toBeGreaterThanOrEqual(80);
  });

  it('waits for the app to settle after the focusing tap before the first key (Android IME start, #52)', async () => {
    const b = bridge();
    const order: string[] = [];
    b.tap.mockImplementation(async () => (order.push('tap'), { handled: true }));
    b.typeText.mockImplementation(async (_t: number, text: string) => (order.push(`key:${text}`), { text }));
    const roots = tree({ testID: 'btn', tag: 7, rect: { x: 0, y: 0, width: 100, height: 40 } });
    const p = nativePerformer({ bridge: b, clock, roots: () => roots, viewport: () => ({ width: 400, height: 800 }), action: 'type', matcher: { id: 'btn' }, deadline: Date.now() + 5000, settle: async () => void order.push('settle') });
    const t = p.type(roots[0]!, 'ab', 0);
    await vi.advanceTimersByTimeAsync(200);
    await t;
    expect(order).toEqual(['tap', 'settle', 'key:a', 'key:b']);
    // The whole text at once needs no settling (one commit).
    order.length = 0;
    const once = p.type(roots[0]!, 'ab');
    await vi.advanceTimersByTimeAsync(200);
    await once;
    expect(order).toEqual(['tap', 'key:ab']);
  });

  it('scroll down drags the finger up inside the element; swipe follows the finger', async () => {
    const b = bridge([{ x: 0, y: 100, width: 400, height: 600 }]);
    const { p, target } = setup(b);
    const s = p.scroll(target, 'down');
    await vi.advanceTimersByTimeAsync(50);
    await s;
    const [, fx, fy, tx, ty, ms] = b.swipe.mock.calls[0]!;
    expect(fx).toBe(tx);
    expect(fy).toBeGreaterThan(ty); // finger moves up
    expect(ms).toBe(500);
    const w = p.swipe(target, 'left', 'fast');
    await vi.advanceTimersByTimeAsync(50);
    await w;
    const [, fx2, , tx2, , ms2] = b.swipe.mock.calls[1]!;
    expect(fx2).toBeGreaterThan(tx2);
    expect(ms2).toBe(120);
  });

  it('fails with ELEMENT_OBSCURED when another window has the focus', async () => {
    const b = bridge([{ windowHasFocus: false }]);
    const { p, target } = setup(b);
    const r = p.tap(target);
    const a = expect(r).rejects.toMatchObject({ errorName: 'ELEMENT_OBSCURED', data: { obscuredBy: expect.stringContaining('Modal') } });
    await vi.advanceTimersByTimeAsync(100);
    await a;
    expect(b.tap).not.toHaveBeenCalled();

    const ios = bridge([{ windowHasFocus: false, hitClass: 'NavigationBarContentView' }]);
    const i = setup(ios);
    const ri = i.p.tap(i.target);
    const ai = expect(ri).rejects.toMatchObject({ errorName: 'ELEMENT_OBSCURED', message: expect.stringContaining('the touch would reach NavigationBarContentView') });
    await vi.advanceTimersByTimeAsync(100);
    await ai;
  });

  it('fails with ELEMENT_OBSCURED when another element covers the center', async () => {
    const roots = tree(
      { testID: 'btn', tag: 7, rect: { x: 0, y: 0, width: 100, height: 40 } },
      { testID: 'banner', type: 'RCTView', text: 'Cookies?', rect: { x: 0, y: 0, width: 400, height: 60 } },
    );
    const b = bridge();
    const { p } = setup(b, roots);
    const r = p.tap(roots[0]!);
    const a = expect(r).rejects.toMatchObject({ errorName: 'ELEMENT_OBSCURED', message: expect.stringContaining('<RCTView testID="banner" text="Cookies?">') });
    await vi.advanceTimersByTimeAsync(100);
    await a;
  });

  it('the native hit test decides; a cover only React\'s layout sees (transform, pager page off screen) does not fail the tap', async () => {
    const roots = tree(
      { testID: 'btn', tag: 7, rect: { x: 0, y: 0, width: 100, height: 40 } },
      { type: 'RCTView', tag: 8, rect: { x: 0, y: 0, width: 400, height: 60 } },
    );
    const b = bridge([{ hitTags: [7, 1] }]);
    const { p } = setup(b, roots);
    const r = p.tap(roots[0]!);
    await vi.advanceTimersByTimeAsync(100);
    await r;
    expect(b.tap).toHaveBeenCalledTimes(1);

    // UIKit sees the cover too: obscured, named from React's side
    const covered = bridge([{ windowHasFocus: false, hitTags: [8, 1] }]);
    const c = setup(covered, roots);
    const rc = c.p.tap(roots[0]!);
    const ac = expect(rc).rejects.toMatchObject({ errorName: 'ELEMENT_OBSCURED' });
    await vi.advanceTimersByTimeAsync(100);
    await ac;
    expect(covered.tap).not.toHaveBeenCalled();
  });

  it('the cover is named from the native hit, not from what React\'s layout puts there (a pager page off screen)', async () => {
    const roots = tree(
      { testID: 'btn', tag: 7, rect: { x: 0, y: 0, width: 100, height: 40 } },
      // The next page of a pager: laid out by React over the first one, shown beside it.
      { testID: 'next-page', tag: 8, rect: { x: 0, y: 0, width: 400, height: 800 } },
      { testID: 'toast', tag: 9, rect: { x: 0, y: 0, width: 400, height: 60 } },
    );
    const b = bridge([{ windowHasFocus: false, hitTags: [9, 1] }]);
    const r = setup(b, roots).p.tap(roots[0]!);
    const a = expect(r).rejects.toMatchObject({ errorName: 'ELEMENT_OBSCURED', data: { obscuredBy: '<RCTView testID="toast">' } });
    await vi.advanceTimersByTimeAsync(100);
    await a;
  });

  it('a tap at a point in an app whose native side cannot answer for a point (hitAt rejects) uses the answer for the center', async () => {
    const b = { ...bridge(), hitAt: vi.fn(async () => Promise.reject(new Error('hitAt is iOS only'))), gesture: vi.fn(async () => ({ handled: true })) };
    const { p, target } = setup(b);
    const r = p.tap(target, { x: 5, y: 5 });
    await vi.advanceTimersByTimeAsync(100);
    await r;
    expect(b.hitAt).toHaveBeenCalledWith(7, 5, 5);
    expect(b.gesture).toHaveBeenCalledTimes(1);
  });

  it('an anonymous cover is described by its place, its component and the nearest ancestor with a testID', async () => {
    const roots = tree(
      { testID: 'btn', tag: 7, rect: { x: 0, y: 0, width: 100, height: 40 } },
      { testID: 'pager', rect: { x: 0, y: 0, width: 400, height: 800 }, children: [{ type: 'RCTView', ownerNames: ['PagerPage'], rect: { x: 0, y: 0, width: 400, height: 60 } }] },
    );
    const b = bridge();
    const { p } = setup(b, roots);
    const r = p.tap(roots[0]!);
    const a = expect(r).rejects.toMatchObject({ errorName: 'ELEMENT_OBSCURED', message: expect.stringContaining('<RCTView> (at x=0 y=0 400x60, rendered by PagerPage, inside testID="pager")') });
    await vi.advanceTimersByTimeAsync(100);
    await a;
  });

  it('keeps waiting while the native side reports settling (iOS view controller transition), even if the view does not move', async () => {
    const b = bridge([{ settling: true }, { settling: true }, { settling: true }, { settling: false }]);
    const { p, target } = setup(b);
    const done = p.tap(target);
    await vi.advanceTimersByTimeAsync(200);
    await done;
    // Taps at the first check that is not settling and has the same position as the previous one.
    expect(b.locate).toHaveBeenCalledTimes(4);
    expect(b.tap).toHaveBeenCalledTimes(1);
  });

  it('waits while the native view is not in a window yet (e.g. a Modal being presented); fails with ELEMENT_NOT_FOUND at the deadline', async () => {
    const b = bridge([{ found: false }, { found: false }, {}, {}]);
    const { p, target } = setup(b);
    const done = p.tap(target);
    await vi.advanceTimersByTimeAsync(200);
    await done;
    expect(b.tap).toHaveBeenCalledTimes(1);

    const gone = bridge([{ found: false }]);
    const g = setup(gone);
    const r = g.p.tap(g.target);
    const a = expect(r).rejects.toMatchObject({ errorName: 'ELEMENT_NOT_FOUND' });
    await vi.advanceTimersByTimeAsync(6000);
    await a;
    expect(gone.tap).not.toHaveBeenCalled();
  });

  it('maps native rejections: E_UNSUPPORTED → ACTION_NOT_SUPPORTED with a js-mode hint, E_NO_VIEW → ELEMENT_NOT_FOUND', async () => {
    const unsupported = Object.assign(new Error('touch injection needs private UIKit API'), { code: 'E_UNSUPPORTED' });
    const b = bridge();
    b.tap.mockRejectedValueOnce(unsupported);
    const { p, target } = setup(b);
    const r = p.tap(target);
    const a = expect(r).rejects.toMatchObject({ errorName: 'ACTION_NOT_SUPPORTED', data: { hint: expect.stringContaining("'js'") } });
    await vi.advanceTimersByTimeAsync(100);
    await a;

    b.typeText.mockRejectedValueOnce(Object.assign(new Error('view 7 not found'), { code: 'E_NO_VIEW' }));
    const t = p.type(target, 'x');
    const ta = expect(t).rejects.toMatchObject({ errorName: 'ELEMENT_NOT_FOUND', data: { matcher: { id: 'btn' } } });
    await vi.advanceTimersByTimeAsync(100);
    await ta;
  });

  it('leaves unknown errors unchanged', () => {
    const e = new Error('boom');
    expect(fromNativeError(e, 'tap', 'tap', { id: 'x' })).toBe(e);
    expect(fromNativeError(Object.assign(new Error('no field'), { code: 'E_NOT_TEXT_INPUT' }), 'typeText', 'type', { id: 'x' })).toMatchObject({ errorName: 'ACTION_NOT_SUPPORTED' });
  });

  it('cannot address elements without a native tag', async () => {
    const roots = tree({ testID: 'btn', tag: null });
    const { p } = setup(bridge(), roots);
    await expect(p.tap(roots[0]!)).rejects.toMatchObject({ errorName: 'ACTION_NOT_SUPPORTED' });
  });
});

describe('touches at a point wait for the keyboard quiet period (touchReasons)', () => {
  it('tapAt and a multi-touch without a target wait while iOS would drop the touch', async () => {
    const b = bridge();
    let reads = 0;
    const idleState = vi.fn(() => ({ settling: false, reasons: [], touchReasons: reads++ < 3 ? ['keyboard just used'] : [] }));
    const p = nativePerformer({ bridge: { ...b, idleState }, clock, roots: () => [], viewport: () => ({ width: 400, height: 800 }), action: 'tapAt', matcher: {}, deadline: Date.now() + 5000 });
    await p.tapAt({ x: 10, y: 20 });
    expect(idleState).toHaveBeenCalledTimes(4);
    expect(b.tap).toHaveBeenCalledWith(-1, 10, 20, 50, 1);
  });

  it('does not wait without idleState (Android, older builds) and gives up waiting at the deadline', async () => {
    const b = bridge();
    const without = nativePerformer({ bridge: b, clock, roots: () => [], viewport: () => ({ width: 400, height: 800 }), action: 'tapAt', matcher: {}, deadline: Date.now() + 5000 });
    await without.tapAt({ x: 1, y: 2 });
    expect(b.tap).toHaveBeenCalledTimes(1);
    const idleState = vi.fn(() => ({ settling: false, reasons: [], touchReasons: ['keyboard just used'] }));
    const late = nativePerformer({ bridge: { ...b, idleState }, clock, roots: () => [], viewport: () => ({ width: 400, height: 800 }), action: 'tapAt', matcher: {}, deadline: Date.now() + 60 });
    await late.tapAt({ x: 1, y: 2 });
    expect(b.tap).toHaveBeenCalledTimes(2);
  });
});

describe('a text nested in a text (issue #136)', () => {
  const link = (located: boolean) =>
    tree({ type: 'RCTText', testID: 'terms-line', tag: 7, rect: { x: 20, y: 300, width: 300, height: 40 }, children: [{ type: 'RCTVirtualText', testID: 'terms', runIn: located, rect: located ? { x: 120, y: 320, width: 60, height: 20 } : { x: 20, y: 300, width: 300, height: 40 } }] });
  const withGesture = () => ({ ...bridge([{ x: 20, y: 300, width: 300, height: 40 }]), gesture: vi.fn(async (_tag: number, _path: number[]) => ({ handled: true })) });
  const performer = (b: ReturnType<typeof withGesture>, roots: ReturnType<typeof tree>, locateText?: () => Promise<void>) =>
    nativePerformer({ bridge: b, clock, roots: () => roots, viewport: () => ({ width: 400, height: 800 }), action: 'tap', matcher: { id: 'terms' }, deadline: Date.now() + 5000, ...(locateText !== undefined ? { locateText } : {}) });

  it('is touched through the view of its outer text, where its characters are', async () => {
    const b = withGesture();
    const roots = link(true);
    await performer(b, roots).tap(roots[0]!.children[0]!);
    expect(b.locate).toHaveBeenCalledWith(7);
    expect(b.gesture).toHaveBeenCalledExactlyOnceWith(7, [150, 330, 0, 150, 330, 50]);
    await performer(b, roots).multiTap(roots[0]!.children[0]!, 2);
    expect(b.tap).toHaveBeenCalledExactlyOnceWith(-1, 150, 330, 50, 2);
  });

  it('asks for its place when it is not known; an app that cannot tell says what to do', async () => {
    const b = withGesture();
    const roots = link(false);
    const target = roots[0]!.children[0]!;
    const locateText = vi.fn(async () => {
      target.spec.runIn = true;
      target.rect = { x: 120, y: 320, width: 60, height: 20 };
    });
    await performer(b, roots, locateText).longPress(target, 300);
    expect(locateText).toHaveBeenCalledOnce();
    expect(b.gesture).toHaveBeenCalledExactlyOnceWith(7, [150, 330, 0, 150, 330, 300]);

    const old = link(false);
    await expect(performer(withGesture(), old).tap(old[0]!.children[0]!)).rejects.toMatchObject({ errorName: 'ACTION_NOT_SUPPORTED', message: expect.stringContaining('text inside another text') });
  });
});
