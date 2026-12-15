import { describe, expect, it, vi } from 'vitest';

import { ExternalUrls } from '../src/external-urls';

type Report = { url: string; via: string; blocked: boolean };

function setup(global: Record<string, unknown>, platform: 'ios' | 'android' | 'web' = 'ios') {
  const reports: Report[] = [];
  const urls = new ExternalUrls({ global, platform: () => platform, report: (url, via, blocked) => reports.push({ url, via, blocked }) });
  return { urls, reports };
}

describe('ExternalUrls: Linking.openURL', () => {
  it('reports the URL and opens it', async () => {
    const openURL = vi.fn(async (_url: string) => true);
    const linking = { openURL };
    const { urls, reports } = setup({});
    urls.installApp(linking);
    await linking.openURL('https://example.com/terms');
    expect(reports).toEqual([{ url: 'https://example.com/terms', via: 'linking', blocked: false }]);
    expect(openURL).toHaveBeenCalledWith('https://example.com/terms');
  });

  it('block: reports it, resolves, and does not open it', async () => {
    const openURL = vi.fn(async (_url: string) => true);
    const linking = { openURL };
    const { urls, reports } = setup({});
    urls.installApp(linking);
    urls.setBlock(true);
    await expect(linking.openURL('tel:0312345678')).resolves.toBe(true);
    expect(reports).toEqual([{ url: 'tel:0312345678', via: 'linking', blocked: true }]);
    expect(openURL).not.toHaveBeenCalled();
  });

  it('is installed once per Linking object, and uninstall() puts the original back', () => {
    const openURL = vi.fn(async (_url: string) => true);
    const linking = { openURL };
    const { urls } = setup({});
    urls.installApp(linking);
    const wrapped = linking.openURL;
    urls.installApp(linking);
    expect(linking.openURL).toBe(wrapped);
    urls.uninstall();
    expect(linking.openURL).toBe(openURL);
  });
});

describe('ExternalUrls: expo-web-browser', () => {
  function expoGlobal() {
    const openBrowserAsync = vi.fn(async function (this: unknown) {
      return { type: 'opened', self: this };
    });
    const openAuthSessionAsync = vi.fn(async () => ({ type: 'success' }));
    const ExpoWebBrowser: Record<string, unknown> = { openBrowserAsync, openAuthSessionAsync, dismissBrowser: vi.fn() };
    const global = { expo: { modules: { ExpoWebBrowser } } };
    type Open = (...a: unknown[]) => Promise<unknown>;
    const call = (name: string, ...args: unknown[]) => (ExpoWebBrowser[name] as Open)(...args);
    return { global, ExpoWebBrowser, openBrowserAsync, openAuthSessionAsync, call };
  }

  it("reports what the app opens through the native module, whose methods are replaced on the module itself", async () => {
    const { global, ExpoWebBrowser, openBrowserAsync, call } = expoGlobal();
    const dismiss = ExpoWebBrowser['dismissBrowser'];
    const { urls, reports } = setup(global);
    urls.install();
    expect(ExpoWebBrowser['openBrowserAsync']).toBe(openBrowserAsync);
    urls.installApp(null);
    // Called as a bare function too (`const { openBrowserAsync } = module`): the module is its `this`.
    await expect(call('openBrowserAsync', 'https://example.com/a', {})).resolves.toEqual({ type: 'opened', self: ExpoWebBrowser });
    await call('openAuthSessionAsync', 'https://example.com/login', 'myapp://cb', {});
    expect(reports.map((r) => `${r.via} ${r.url}`)).toEqual(['web-browser https://example.com/a', 'web-browser https://example.com/login']);
    expect(openBrowserAsync).toHaveBeenCalledWith('https://example.com/a', {});
    expect(ExpoWebBrowser['dismissBrowser']).toBe(dismiss);
  });

  it('block: resolves as a closed browser (iOS) or an opened one (Android) without opening', async () => {
    for (const [platform, browser] of [['ios', 'cancel'], ['android', 'opened']] as const) {
      const { global, openBrowserAsync, call } = expoGlobal();
      const { urls, reports } = setup(global, platform);
      urls.installApp(null);
      urls.setBlock(true);
      await expect(call('openBrowserAsync', 'https://example.com/a')).resolves.toEqual({ type: browser });
      await expect(call('openAuthSessionAsync', 'https://example.com/login', 'myapp://cb')).resolves.toEqual({ type: 'cancel' });
      expect(openBrowserAsync).not.toHaveBeenCalled();
      expect(reports.every((r) => r.blocked)).toBe(true);
    }
  });

  it('is installed once, uninstall() puts the methods back, and an app without the module is left alone', () => {
    const { global, ExpoWebBrowser, openBrowserAsync } = expoGlobal();
    const { urls } = setup(global);
    urls.installApp(null);
    const replaced = ExpoWebBrowser['openBrowserAsync'];
    urls.installApp(null);
    expect(ExpoWebBrowser['openBrowserAsync']).toBe(replaced);
    urls.uninstall();
    expect(ExpoWebBrowser['openBrowserAsync']).toBe(openBrowserAsync);
    expect(() => setup({ expo: { modules: {} } }).urls.installApp(null)).not.toThrow();
    expect(() => setup({}).urls.installApp(null)).not.toThrow();
  });
});

describe('ExternalUrls: the web', () => {
  function webGlobal() {
    const listeners: { l: (ev: never) => void; capture: boolean }[] = [];
    const timers: (() => void)[] = [];
    const open = vi.fn(() => ({ closed: false }));
    const global: Record<string, unknown> = {
      open,
      URL,
      setTimeout: (cb: () => void) => timers.push(cb),
      location: { href: 'http://localhost:8081/settings', origin: 'http://localhost:8081' },
      document: {
        addEventListener: (_t: string, l: (ev: never) => void, capture: boolean) => listeners.push({ l, capture }),
        removeEventListener: (_t: string, l: (ev: never) => void, capture: boolean) => {
          const i = listeners.findIndex((x) => x.l === l && x.capture === capture);
          if (i >= 0) listeners.splice(i, 1);
        },
      },
    };
    global['window'] = global;
    /** A click: the capture listeners, then the app's own handler, then the end of the task. */
    const click = (a: { href: string; target?: string } | null, app: (ev: { defaultPrevented: boolean; preventDefault(): void }) => void = () => {}, button = 0) => {
      const ev = { defaultPrevented: false, button, target: { closest: () => a }, preventDefault: vi.fn(() => void (ev.defaultPrevented = true)) };
      for (const x of [...listeners]) if (x.capture) x.l(ev as never);
      app(ev);
      for (const t of timers.splice(0)) t();
      return ev;
    };
    return { global, open, click, listeners };
  }

  it('window.open: reported with the URL resolved against the page; a blank window is not', () => {
    const { global, open } = webGlobal();
    const { urls, reports } = setup(global, 'web');
    urls.install();
    const w = global as { open(...a: unknown[]): unknown };
    expect(w.open('/help', '_blank')).toEqual({ closed: false });
    w.open('');
    w.open(new URL('https://example.com/x'));
    expect(reports).toEqual([
      { url: 'http://localhost:8081/help', via: 'window', blocked: false },
      { url: 'https://example.com/x', via: 'window', blocked: false },
    ]);
    expect(open).toHaveBeenCalledTimes(3);
  });

  it('block: window.open returns null, as when the browser blocks a popup', () => {
    const { global, open } = webGlobal();
    const { urls, reports } = setup(global, 'web');
    urls.install();
    urls.setBlock(true);
    expect((global as { open(...a: unknown[]): unknown }).open('https://example.com/x')).toBeNull();
    expect(open).not.toHaveBeenCalled();
    expect(reports).toEqual([{ url: 'https://example.com/x', via: 'window', blocked: true }]);
  });

  it("Linking.openURL on the web is reported once, although react-native-web's calls window.open", async () => {
    const { global } = webGlobal();
    const { urls, reports } = setup(global, 'web');
    urls.install();
    const linking = {
      openURL: async (url: string) => {
        (global as { open(...a: unknown[]): unknown }).open(url, '_blank', 'noopener');
      },
    };
    urls.installApp(linking);
    await linking.openURL('https://example.com/x');
    expect(reports).toEqual([{ url: 'https://example.com/x', via: 'linking', blocked: false }]);
  });

  it("links: seen in the capture phase (react-native-web stops every click's propagation); a new window or another origin is reported, a route of the page or a click the app handled is not", () => {
    const { global, click, listeners } = webGlobal();
    const { urls, reports } = setup(global, 'web');
    urls.install();
    expect(listeners).toEqual([expect.objectContaining({ capture: true })]);
    click({ href: 'https://example.com/privacy', target: '_blank' });
    click({ href: 'http://localhost:8081/about', target: '_blank' });
    click({ href: 'mailto:help@example.com' });
    click({ href: 'http://localhost:8081/about' });
    click({ href: 'http://localhost:8081/about', target: '_self' });
    // Expo Router: preventDefault, then it opens the link itself.
    click({ href: 'https://example.com/handled' }, (ev) => ev.preventDefault());
    click({ href: 'javascript:void(0)', target: '_blank' });
    click({ href: 'https://example.com/middle', target: '_blank' }, undefined, 1);
    click(null);
    expect(reports.map((r) => r.url)).toEqual(['https://example.com/privacy', 'http://localhost:8081/about', 'mailto:help@example.com']);
    expect(reports.every((r) => r.via === 'link' && !r.blocked)).toBe(true);
  });

  it('block: the link is not followed, and what its own handler opens for the same URL is not reported twice', async () => {
    const { global, click, listeners, open } = webGlobal();
    const { urls, reports } = setup(global, 'web');
    urls.install();
    const linking = { openURL: vi.fn(async (_url: string) => true) };
    urls.installApp(linking);
    urls.setBlock(true);
    expect(click({ href: 'https://example.com/privacy' }).preventDefault).toHaveBeenCalledOnce();
    expect(click({ href: 'http://localhost:8081/about' }).preventDefault).not.toHaveBeenCalled();
    click({ href: 'https://example.com/terms', target: '_blank' }, () => void linking.openURL('https://example.com/terms'));
    click({ href: 'https://example.com/a', target: '_blank' }, () => void (global as { open(u: string): unknown }).open('https://example.com/other'));
    expect(reports.map((r) => `${r.via} ${r.url}`)).toEqual([
      'link https://example.com/privacy',
      'link https://example.com/terms',
      'link https://example.com/a',
      'window https://example.com/other',
    ]);
    expect(reports.every((r) => r.blocked)).toBe(true);
    // Later, the same URL opened again on its own is a new report.
    await linking.openURL('https://example.com/terms');
    expect(reports).toHaveLength(5);
    expect(open).not.toHaveBeenCalled();
    urls.uninstall();
    expect(listeners).toHaveLength(0);
  });
});
