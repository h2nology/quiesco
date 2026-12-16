import { afterEach, describe, expect, it, vi } from 'vitest';

import { Driver } from '../src/driver';
import type { QuiescoError } from '../src/errors';
import type { AgentConnection } from '../src/server/ws-server';
import { QuiescoServer } from '../src/server/ws-server';
import { AGENT_CONFIG, NO_REPLY, connectAgent } from './helpers/fake-agent';
import type { Handler } from './helpers/fake-agent';
import { FakeProvider } from './helpers/fake-provider';
import { STILL_RUNNING, Timeline } from '../src/timeline';

/** A web-like provider whose page can open a JS dialog that blocks input until answered. */
class DialogProvider extends FakeProvider {
  message: string | null = null;
  private readonly listeners = new Set<(m: string) => void>();
  /** What the next injectInput does: open a dialog and stay blocked. */
  opensDialog = false;
  blockingDialog(): string | null {
    return this.message;
  }
  onBlockingDialog(l: (m: string) => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  open(message: string): void {
    this.message = message;
    for (const l of [...this.listeners]) l(message);
  }
  override async injectInput(input: Parameters<FakeProvider['injectInput']>[0]): Promise<void> {
    await super.injectInput(input);
    if (this.opensDialog) {
      this.open('删除全部?');
      await new Promise(() => undefined);
    }
  }
}

let server: QuiescoServer | null = null;
afterEach(async () => {
  await server?.stop();
  server = null;
});

async function setup(handler: Handler = () => ({}), opts: { nativeModule?: boolean; mode?: 'js' | 'native'; provider?: FakeProvider; timeline?: Timeline } = {}) {
  server = new QuiescoServer({ port: 0, host: '127.0.0.1', agentConfig: AGENT_CONFIG });
  const port = await server.start();
  server.expectSession('s');
  const agent = connectAgent(port, { sessionId: 's', handler, ...(opts.nativeModule !== undefined ? { nativeModule: opts.nativeModule } : {}) });
  const conn: AgentConnection = await server.waitForConnection('s', 1000, () => '');
  const provider = opts.provider ?? new FakeProvider();
  const driver = new Driver({ provider, connection: async () => conn, defaultTimeoutMs: 1000, ...(opts.mode !== undefined ? { mode: opts.mode } : {}), ...(opts.timeline !== undefined ? { timeline: opts.timeline } : {}) });
  driver.attach(conn);
  return { driver, agent, provider, conn };
}

describe('Driver', () => {
  it('converts matchers (string = testID, RegExp text) and options into protocol params', async () => {
    const { driver, agent } = await setup((m) => (m === 'action' ? { element: { testID: 'submit' } } : { elements: [] }));
    await driver.tap('submit');
    await driver.type({ id: 'title', within: 'form' }, 'Buy milk', { timeoutMs: 500, sync: false });
    await driver.expectText({ text: /^todo/i }, /^Buy/);
    await driver.longPress('row', { durationMs: 800 });
    expect(agent.requests).toEqual([
      { method: 'action', params: { action: { type: 'tap', matcher: { id: 'submit' } }, mode: 'js' } },
      { method: 'action', params: { action: { type: 'type', matcher: { id: 'title', within: { id: 'form' } }, text: 'Buy milk' }, mode: 'js', sync: false, timeoutMs: 500 } },
      { method: 'assert', params: { assertion: { type: 'text', matcher: { text: { regex: { source: '^todo', flags: 'i' } } }, expected: { regex: { source: '^Buy', flags: '' } } } } },
      { method: 'action', params: { action: { type: 'longPress', matcher: { id: 'row' }, durationMs: 800 }, mode: 'js' } },
    ]);
  });

  it('type({ perCharacter }) asks for one character at a time, 80 ms apart by default (#52)', async () => {
    const { driver, agent } = await setup(() => ({ element: { testID: 'q' } }));
    await driver.type('q', 'Item 04', { perCharacter: true });
    await driver.type('q', 'x', { perCharacter: true, intervalMs: 0, timeoutMs: 500 });
    expect(agent.requests.map((r) => r.params)).toEqual([
      { action: { type: 'type', matcher: { id: 'q' }, text: 'Item 04', intervalMs: 80 }, mode: 'js' },
      { action: { type: 'type', matcher: { id: 'q' }, text: 'x', intervalMs: 0 }, mode: 'js', timeoutMs: 500 },
    ]);
    expect(() => driver.type('q', 'x', { intervalMs: 50 })).toThrow(/needs perCharacter: true/);
    expect(() => driver.type('q', 'x', { perCharacter: true, intervalMs: -1 })).toThrow(RangeError);
  });

  it('uses native mode when the app has @quiesco/native, unless configured', async () => {
    const a = await setup(() => ({}), { nativeModule: true });
    await a.driver.tap('x');
    expect(a.agent.requests[0]?.params['mode']).toBe('native');
    await server?.stop();
    const b = await setup(() => ({}), { nativeModule: true, mode: 'js' });
    await b.driver.tap('x');
    expect(b.agent.requests[0]?.params['mode']).toBe('js');
  });

  it('hands hostInput to the provider and then waits for idle', async () => {
    const { driver, agent, provider } = await setup((m, p) => {
      if (m === 'action') return (p['action'] as { type: string }).type === 'pressBack' ? { hostInput: { kind: 'back' } } : { hostInput: { kind: 'navigate', url: 'app://todos' } };
      return { waitedMs: 3 };
    });
    await driver.pressBack();
    await driver.openUrl('app://todos');
    expect(provider.inputs).toEqual([{ kind: 'back' }, { kind: 'navigate', url: 'app://todos' }]);
    expect(agent.requests.map((r) => r.method)).toEqual(['action', 'waitForIdle', 'action', 'waitForIdle']);
  });

  it('goBack: hands goBack to the provider and fails when the route did not change (issue #4)', async () => {
    const routes = ['/todos/new', '/todos', '/todos', '/todos'];
    const { driver, agent, provider } = await setup((m) => {
      if (m === 'route') return { route: routes.shift() ?? null };
      if (m === 'action') return { hostInput: { kind: 'goBack' } };
      return { waitedMs: 3 };
    });
    await driver.goBack();
    expect(provider.inputs).toEqual([{ kind: 'goBack' }]);
    expect(agent.requests.map((r) => r.method)).toEqual(['route', 'action', 'waitForIdle', 'route']);
    await expect(driver.goBack()).rejects.toMatchObject({ errorName: 'ASSERTION_FAILED', message: expect.stringMatching(/^goBack did not leave \/todos/) });
  });

  it('goBack without a route (no Expo Router) does not check it', async () => {
    const { driver, provider } = await setup((m) => {
      if (m === 'route') return { route: null };
      if (m === 'action') return { hostInput: { kind: 'goBack' } };
      return { waitedMs: 3 };
    });
    await driver.goBack();
    expect(provider.inputs).toEqual([{ kind: 'goBack' }]);
  });

  it('an action whose tap opens a JS dialog returns once the dialog is up, without waiting for idle', async () => {
    const provider = new DialogProvider();
    provider.opensDialog = true;
    const { driver, agent } = await setup((m) => (m === 'action' ? { element: { testID: 'clear' }, hostInput: { kind: 'tap', x: 1, y: 2 } } : NO_REPLY), { provider, mode: 'native' });
    await expect(driver.tap('clear')).resolves.toEqual({ testID: 'clear' });
    expect(agent.requests.map((r) => r.method)).toEqual(['action']);
  });

  it('js mode: the agent call blocked by the dialog it opened is left behind', async () => {
    const provider = new DialogProvider();
    const { driver } = await setup((m) => {
      if (m === 'action') {
        provider.open('确定?');
        return NO_REPLY;
      }
      return {};
    }, { provider, mode: 'js' });
    await expect(driver.tap('clear', { timeoutMs: 60_000 })).resolves.toBeUndefined();
  });

  it('a dialog opened while waiting for idle after the input ends the action too', async () => {
    const provider = new DialogProvider();
    const { driver } = await setup((m) => {
      if (m === 'action') return { hostInput: { kind: 'tap', x: 1, y: 2 } };
      setTimeout(() => provider.open('later'), 10);
      return NO_REPLY;
    }, { provider, mode: 'native' });
    await expect(driver.tap('x', { timeoutMs: 60_000 })).resolves.toBeUndefined();
  });

  it('fails fast with DIALOG_OPEN while the page shows a dialog', async () => {
    const provider = new DialogProvider();
    const { driver, agent } = await setup(() => ({ elements: [] }), { provider });
    provider.open('删除全部?');
    await expect(driver.expectVisible('x')).rejects.toMatchObject({ errorName: 'DIALOG_OPEN', data: { message: '删除全部?' } });
    await expect(driver.tap('x')).rejects.toThrow(/system\.tap/);
    expect(agent.requests).toEqual([]);
    provider.message = null;
    await expect(driver.expectVisible('x')).resolves.toEqual([]);
  });

  it('webview: native results come from the agent; on the web the provider evaluates in the iframe', async () => {
    const native = await setup((m, p) => (m === 'webview' ? { rect: { x: 0, y: 0, width: 10, height: 10 }, loading: false, value: JSON.stringify({ v: { readyState: 'complete', pending: 0, url: 'u', title: 'T', innerWidth: 10 } }), echo: p } : {}));
    await expect(native.driver.webview('help').title()).resolves.toBe('T');
    expect(native.agent.requests[0]).toMatchObject({ method: 'webview', params: { matcher: { id: 'help' }, script: expect.stringContaining('"op":"state"') } });
    await server?.stop();

    const provider = new FakeProvider();
    const seen: string[] = [];
    (provider as unknown as { webviewEval: (r: unknown, s: string) => Promise<string> }).webviewEval = async (_r, s) => {
      seen.push(s);
      return JSON.stringify({ v: { readyState: 'complete', pending: 0, url: 'https://x/', title: 'W', innerWidth: 10 } });
    };
    const web = await setup(() => ({ rect: { x: 0, y: 0, width: 10, height: 10 }, viaHost: true }), { provider });
    await expect(web.driver.webview().url()).resolves.toBe('https://x/');
    expect(seen.length).toBeGreaterThan(0);
    await server?.stop();

    const none = await setup(() => ({ rect: { x: 0, y: 0, width: 10, height: 10 }, viaHost: true }));
    await expect(none.driver.webview().url()).rejects.toMatchObject({ errorName: 'ACTION_NOT_SUPPORTED' });
  });

  it('records agent calls in the timeline with the idle wait the agent reports, and remembers the last failure', async () => {
    const timeline = new Timeline();
    timeline.reset('s');
    const { driver } = await setup((m) => {
      if (m === 'assert') throw Object.assign(new Error('no'), { code: 1004, data: { name: 'ASSERTION_FAILED', elements: [{ rect: { x: 1, y: 2, width: 3, height: 4 } }] } });
      return m === 'action' ? { syncMs: 42 } : { trackers: [] };
    }, { timeline });
    await driver.tap('save');
    await driver.getIdleState();
    await expect(driver.expectText('title', 'x')).rejects.toMatchObject({ errorName: 'ASSERTION_FAILED' });
    expect(timeline.all.map((e) => [e.method, e.label, e.syncMs, e.error !== undefined])).toEqual([
      ['action', 'tap {"id":"save"}', 42, false],
      ['assert', 'text {"id":"title"}', undefined, true],
    ]);
    expect(driver.lastFailure?.data).toMatchObject({ elements: [{ rect: { x: 1, y: 2, width: 3, height: 4 } }] });
  });

  it('shows a call the test ends first in the timeline, with the steps the agent reported so far (#84)', async () => {
    const timeline = new Timeline();
    timeline.reset('s');
    const { driver, agent } = await setup((m) => (m === 'action' ? NO_REPLY : {}), { timeline });
    const call = driver.scrollTo('list', 'row-400', { timeoutMs: 60_000 });
    call.catch(() => undefined);
    await vi.waitFor(() => expect(agent.requests.some((r) => r.method === 'action')).toBe(true));
    agent.notify('step', { atMs: 0, ms: 3700, syncMs: 3500, label: 'down' });
    agent.notify('step', { atMs: 3700, ms: 3600, syncMs: 3400, label: 'down' });
    await vi.waitFor(() => expect(timeline.all[0]?.steps).toHaveLength(2));
    expect(timeline.all).toMatchObject([{ method: 'action', label: 'scrollTo {"id":"row-400"}', error: STILL_RUNNING, steps: [{ label: 'down', ms: 3700 }, { label: 'down', atMs: 3700 }] }]);
    expect(timeline.toTrace()).toContain('step 2 down');
    // The next scenario's timeline does not get it, nor its late result.
    timeline.reset('next');
    expect(timeline.all).toEqual([]);
  });

  it('scrollIntoView sends the target alone; tap({ scroll: true }) scrolls to it first (#135)', async () => {
    const { driver, agent } = await setup((m, p) => (m === 'action' ? { element: { testID: (p['action'] as { type: string }).type } } : {}));
    await expect(driver.scrollIntoView('sign-out', { timeoutMs: 5000 })).resolves.toMatchObject({ testID: 'scrollIntoView' });
    await expect(driver.tap({ text: 'Sign out' }, { scroll: true, point: { x: 1, y: 2 } })).resolves.toMatchObject({ testID: 'tap' });
    await driver.tap('plain');
    expect(agent.requests.filter((r) => r.method === 'action').map((r) => (r.params as { action: unknown }).action)).toEqual([
      { type: 'scrollIntoView', matcher: { id: 'sign-out' } },
      { type: 'scrollIntoView', matcher: { text: 'Sign out' } },
      { type: 'tap', matcher: { text: 'Sign out' }, point: { x: 1, y: 2 } },
      { type: 'tap', matcher: { id: 'plain' } },
    ]);
  });

  it('getTree sends what to include, and nothing by default', async () => {
    const seen: unknown[] = [];
    const root = { type: 'RCTText', text: 'A long title', truncated: true, children: [] };
    const { driver } = await setup((m, p) => (m === 'getTree' ? (seen.push(p), { root }) : {}));
    await expect(driver.getTree()).resolves.toEqual(root);
    await expect(driver.getTree({ include: ['truncated', 'focused'] })).resolves.toEqual(root);
    expect(seen).toEqual([{}, { include: ['truncated', 'focused'] }]);
  });

  it('getWindowInfo returns what the agent tells', async () => {
    const info = { width: 402, height: 874, safeArea: { top: 62, right: 0, bottom: 34, left: 0 }, keyboard: null };
    const { driver } = await setup((m) => (m === 'windowInfo' ? info : {}));
    await expect(driver.getWindowInfo()).resolves.toEqual(info);
  });

  it('backdoor checks arguments on the host and returns the value; reset returns the duration', async () => {
    const { driver } = await setup((m, p) => (m === 'backdoor' ? { value: { got: p['args'] } } : { durationMs: 42 }));
    await expect(driver.backdoor('seedTodos', ['a', 'b'])).resolves.toEqual({ got: [['a', 'b']] });
    await expect(driver.backdoor('x', new Date() as never)).rejects.toMatchObject({ errorName: 'NOT_SERIALIZABLE', data: { path: '$args[0]' } });
    await expect(driver.reset()).resolves.toBe(42);
  });

  it('fails the running call immediately when the app reports an uncaught error', async () => {
    const { driver, agent } = await setup(() => NO_REPLY);
    const p = driver.tap('x', { timeoutMs: 10_000 });
    agent.notify('error', { kind: 'redbox', message: 'undefined is not a function', stack: 'at App', timestamp: 1 });
    await expect(p).rejects.toMatchObject({ errorName: 'APP_ERROR', data: { kind: 'redbox', stack: 'at App' } });
  });

  it('logs instead of failing for ignored app errors', async () => {
    const { conn, agent } = await setup(() => ({ root: null }));
    const warnings: string[] = [];
    const d = new Driver({
      provider: new FakeProvider(),
      connection: async () => conn,
      defaultTimeoutMs: 1000,
      ignoreAppErrors: [/^Requiring unknown module/],
      logger: { debug() {}, info() {}, warn: (m) => warnings.push(m), error() {} },
    });
    d.attach(conn);
    const seen = new Promise((r) => conn.once('appError', r));
    agent.notify('error', { kind: 'redbox', message: 'Requiring unknown module "818".', timestamp: 1 });
    await seen;
    await expect(d.getTree()).resolves.toBeNull();
    expect(warnings).toEqual(['ignored app error (redbox): Requiring unknown module "818".']);
  });

  it('reports an app error raised between calls on the next call', async () => {
    const { driver, agent, conn } = await setup(() => ({ root: null }));
    const seen = new Promise((r) => conn.once('appError', r));
    agent.notify('error', { kind: 'uncaught', message: 'late', timestamp: 1 });
    await seen;
    await expect(driver.getTree()).rejects.toMatchObject({ errorName: 'APP_ERROR', message: expect.stringContaining('late') });
    await expect(driver.getTree()).resolves.toBeNull();
  });

  it("an agent error's stack starts at the caller, without core / ws / node frames (issue #32)", async () => {
    const { driver } = await setup(() => {
      throw { code: 1003, message: 'not visible', data: { name: 'ELEMENT_NOT_VISIBLE' } };
    });
    async function studentDriverStep(): Promise<void> {
      await driver.tap('birthday-picker');
    }
    const e = (await studentDriverStep().catch((x: unknown) => x)) as Error;
    const frames = (e.stack ?? '').split('\n');
    expect(frames[0]).toBe('QuiescoError: not visible');
    expect(frames[1]).toContain('studentDriverStep');
    expect(frames[1]).toContain('driver.test.ts');
    expect(e.stack).not.toMatch(/core[\\/]src[\\/]|[\\/]ws[\\/]lib|node:events/);
  });

  it('an error raised by the transport (connection dropped) carries the caller stack too (issue #32)', async () => {
    const { driver, agent } = await setup(() => NO_REPLY);
    async function tappingStep(): Promise<void> {
      await driver.tap('x');
    }
    const failed = tappingStep().catch((x: unknown) => x as Error);
    await expect.poll(() => agent.requests.length).toBeGreaterThan(0);
    agent.ws.terminate();
    const e = await failed;
    expect(e).toMatchObject({ errorName: 'AGENT_DISCONNECTED' });
    expect((e.stack ?? '').split('\n')[1]).toContain('tappingStep');
  });

  it("a failure names the app's last console.error of the scenario and keeps them all in data (issue #31)", async () => {
    const { driver, agent, conn } = await setup((m) => {
      if (m === 'action') throw { code: 1003, message: 'The element has no native view in a window (unmounted?)', data: { name: 'ELEMENT_NOT_VISIBLE' } };
      return { root: null };
    });
    const logged = (n: number) => new Promise<void>((r) => {
      let seen = 0;
      conn.on('log', () => void (++seen === n && r()));
    });
    const two = logged(3);
    agent.notify('log', { level: 'error', message: 'first error', timestamp: 1 });
    agent.notify('log', { level: 'warn', message: 'only a warning', timestamp: 2 });
    agent.notify('log', { level: 'error', message: "The screen 'login' was removed natively but didn't get removed from JS state.\n    at Stack", timestamp: 3 });
    await two;
    const e = (await driver.tap('add-student').catch((x: unknown) => x)) as QuiescoError;
    expect(e.message).toBe(
      "The element has no native view in a window (unmounted?)\n  The app logged 2 console.errors in this scenario; the last: The screen 'login' was removed natively but didn't get removed from JS state.",
    );
    expect(e.data['appLogErrors']).toEqual(['first error', "The screen 'login' was removed natively but didn't get removed from JS state.\n    at Stack"]);
    expect((e.stack ?? '').split('\n')[0]).toBe('QuiescoError: The element has no native view in a window (unmounted?)');
    // a new scenario starts without them
    driver.clearAppLogErrors();
    const again = (await driver.tap('add-student').catch((x: unknown) => x)) as QuiescoError;
    expect(again.message).toBe('The element has no native view in a window (unmounted?)');
  });

  it('leaves ignored console.errors out, and does not add them to an APP_ERROR (issue #31)', async () => {
    const { conn, agent } = await setup(() => ({ root: null }));
    const d = new Driver({ provider: new FakeProvider(), connection: async () => conn, defaultTimeoutMs: 1000, ignoreAppErrors: [/^Requiring unknown module/] });
    d.attach(conn);
    const seen = new Promise((r) => {
      let n = 0;
      conn.on('log', () => void (++n === 2 && r(null)));
    });
    agent.notify('log', { level: 'error', message: 'Requiring unknown module "12".', timestamp: 1 });
    agent.notify('log', { level: 'error', message: 'real one', timestamp: 2 });
    await seen;
    expect(d.appLogErrors).toEqual(['real one']);
    const crashed = new Promise((r) => conn.once('appError', r));
    agent.notify('error', { kind: 'uncaught', message: 'boom', timestamp: 3 });
    await crashed;
    const e = (await d.getTree().catch((x: unknown) => x)) as QuiescoError;
    expect(e).toMatchObject({ errorName: 'APP_ERROR' });
    expect(e.message).not.toContain('console.error');
  });

  it('keeps agent error codes and data', async () => {
    const { driver } = await setup(() => {
      throw { code: 1004, message: 'expect text failed', data: { name: 'ASSERTION_FAILED', expected: '1', actual: '0', elements: [] } };
    });
    await expect(driver.expectText('count', '1')).rejects.toMatchObject({ errorName: 'ASSERTION_FAILED', code: 1004, data: { expected: '1', actual: '0' } });
  });

  it('repeats a read-only call once when the connection drops mid-call, but not an action', async () => {
    server = new QuiescoServer({ port: 0, host: '127.0.0.1', agentConfig: AGENT_CONFIG });
    const port = await server.start();
    server.expectSession('s');
    const first = connectAgent(port, { sessionId: 's', handler: () => NO_REPLY });
    let conn: AgentConnection = await server.waitForConnection('s', 1000, () => '');
    const provider = new FakeProvider();
    const driver = new Driver({
      provider,
      connection: async () => (conn.closed ? (conn = await server!.waitForConnection('s', 1000, () => '', conn)) : conn),
      defaultTimeoutMs: 1000,
    });
    const tree = driver.getTree();
    const tap = driver.tap('x').catch((e: unknown) => e); // handled right away (rejects before we await it)
    await expect.poll(() => first.requests.length).toBe(2); // both calls reached the app
    first.ws.terminate(); // e.g. a web page reload
    connectAgent(port, { sessionId: 's', handler: (m) => (m === 'getTree' ? { root: null } : {}) });
    await expect(tree).resolves.toBeNull();
    await expect(tap).resolves.toMatchObject({ errorName: 'AGENT_DISCONNECTED' });
  });

  it('uses native (host-injected) mode on the web even without @quiesco/native', async () => {
    const { agent, provider } = await setup(() => ({}));
    Object.defineProperty(provider, 'platform', { value: 'web' });
    const d = new Driver({ provider, connection: async () => (await server!.waitForConnection('s', 1000, () => '')), defaultTimeoutMs: 1000 });
    await d.tap('x');
    expect(agent.requests.at(-1)?.params['mode']).toBe('native');
  });
});

describe('Driver and system "isn\'t responding" dialogs (Phase 6.12)', () => {
  class AnrProvider extends FakeProvider {
    dialogs: number;
    constructor(dialogs: number) {
      super();
      this.dialogs = dialogs;
    }
    async dismissSystemAlerts(): Promise<string[]> {
      if (this.dialogs === 0) return [];
      this.dialogs--;
      return [`"com.android.systemui isn't responding"`];
    }
  }
  const obscured = { code: 1014, message: '<RCTView testID="x"> is covered by another window', data: { name: 'ELEMENT_OBSCURED' } };

  it('retries an action once after closing the dialog that covered its element', async () => {
    let attempts = 0;
    const provider = new AnrProvider(1);
    const { driver } = await setup(
      (m) => {
        if (m !== 'action') return {};
        attempts++;
        if (attempts === 1) throw obscured;
        return { element: { testID: 'x' } };
      },
      { provider },
    );
    await driver.tap('x');
    expect(attempts).toBe(2);
  });

  it('names a permission alert it does not answer when the element stays covered (#86)', async () => {
    const provider = new AnrProvider(0);
    Object.assign(provider, { unansweredSystemAlert: async () => 'A system permission alert is up over the app: "Allow?" [Don’t Allow, Allow]' });
    const { driver } = await setup((m) => {
      if (m === 'action') throw obscured;
      return {};
    }, { provider });
    await expect(driver.tap('x')).rejects.toMatchObject({ errorName: 'ELEMENT_OBSCURED', message: /is covered by another window\nA system permission alert is up over the app/ });
  });

  it('also retries when the element is outside any window (an iOS alert over the app)', async () => {
    let attempts = 0;
    const { driver } = await setup(
      (m) => {
        if (m !== 'action') return {};
        attempts++;
        if (attempts === 1) throw { code: 1001, message: 'The element has no native view in a window (unmounted?)', data: { name: 'ELEMENT_NOT_FOUND', reason: 'not-in-window' } };
        return { element: { testID: 'x' } };
      },
      { provider: new AnrProvider(1) },
    );
    await driver.tap('x');
    expect(attempts).toBe(2);
    // A plain ELEMENT_NOT_FOUND is not retried.
    const plain = await setup(() => {
      throw { code: 1001, message: 'No element matches', data: { name: 'ELEMENT_NOT_FOUND' } };
    }, { provider: new AnrProvider(1) });
    await expect(plain.driver.tap('x')).rejects.toMatchObject({ errorName: 'ELEMENT_NOT_FOUND' });
  });

  it('fails as before when nothing was closed (a real overlay)', async () => {
    let attempts = 0;
    const { driver } = await setup(
      (m) => {
        if (m === 'action') attempts++;
        throw obscured;
      },
      { provider: new AnrProvider(0) },
    );
    await expect(driver.tap('x')).rejects.toMatchObject({ errorName: 'ELEMENT_OBSCURED' });
    expect(attempts).toBe(1);
  });
});
