/**
 * URLs the app asks the system to open (`app.device.openedUrls()`): each one is reported to the host as
 * an `openedUrl` event, and with `externalUrls: 'block'` it is not opened.
 *
 * - `Linking.openURL` (React Native, react-native-web; expo-linking and Expo Router's external links call it).
 * - expo-web-browser's native module (`openBrowserAsync`, `openAuthSessionAsync`): its two methods are
 *   replaced on the module object itself (`globalThis.expo.modules.ExpoWebBrowser`, the one object every
 *   import gets). `expo.modules` cannot be replaced on iOS, so the module is not substituted there.
 * - The web: `window.open`, and clicks on `<a>` that open a new window or leave the page's origin
 *   (also react-native-web's `href` on Pressable, Text and View).
 *
 * A page that navigates itself away (`location.href = …`) takes the agent with it: not seen.
 */
import type { AgentEvents, Platform } from '@quiesco/protocol';

import { assign } from './sync/native-module';

type Via = AgentEvents['openedUrl']['via'];

export interface LinkingLike {
  openURL(url: string): Promise<unknown>;
}

export interface ExternalUrlsOptions {
  global: Record<string, unknown>;
  platform(): Platform;
  report(url: string, via: Via, blocked: boolean): void;
}

interface AnchorLike {
  href?: unknown;
  target?: unknown;
}
interface ClickLike {
  defaultPrevented?: boolean;
  button?: number;
  target?: { closest?(selector: string): AnchorLike | null } | null;
  preventDefault(): void;
}
interface DocumentLike {
  addEventListener(type: 'click', listener: (ev: ClickLike) => void, capture: boolean): void;
  removeEventListener(type: 'click', listener: (ev: ClickLike) => void, capture: boolean): void;
}

const WEB_BROWSER_MODULE = 'ExpoWebBrowser';
const WEB_BROWSER_METHODS = ['openBrowserAsync', 'openAuthSessionAsync'] as const;

export class ExternalUrls {
  private block = false;
  private readonly undo: (() => void)[] = [];
  private installed = false;
  private linking: LinkingLike | null = null;
  private webBrowser: object | null = null;
  /** The link whose click was blocked in this task. */
  private blockedLink: string | null = null;
  /** Inside the real `Linking.openURL` (react-native-web's calls `window.open`): already reported. */
  private nested = 0;

  constructor(private readonly options: ExternalUrlsOptions) {}

  setBlock(block: boolean): void {
    this.block = block;
  }

  /** At agent load (the web's hooks). Must not load React Native. */
  install(): void {
    if (this.installed) return;
    this.installed = true;
    if (this.document() === null) return;
    this.installWindow();
    this.installLinks();
  }

  /** Once React Native is loaded (the app mounted): its Linking, and expo-web-browser's native module. */
  installApp(linking: LinkingLike | null): void {
    this.installLinking(linking);
    if (this.document() === null) this.installWebBrowser();
  }

  private installLinking(linking: LinkingLike | null): void {
    if (linking === null || this.linking === linking || typeof linking.openURL !== 'function') return;
    this.linking = linking;
    const original = linking.openURL;
    const self = this;
    const replacement = function (...args: unknown[]): Promise<unknown> {
      const url = args[0];
      if (typeof url !== 'string') return original.apply(linking, args as [string]);
      if (self.opened(url, 'linking')) return Promise.resolve(true);
      self.nested++;
      try {
        return original.apply(linking, args as [string]);
      } finally {
        self.nested--;
      }
    };
    if (!assign(linking, 'openURL', replacement)) return;
    this.undo.push(() => {
      if (linking.openURL === replacement) assign(linking, 'openURL', original);
      if (this.linking === linking) this.linking = null;
    });
  }

  uninstall(): void {
    for (const u of this.undo.splice(0).reverse()) u();
    this.installed = false;
  }

  /** Report `url`; whether it must not be opened. */
  private opened(url: string, via: Via): boolean {
    const blocked = this.block;
    const absolute = this.absolute(url);
    // The handler of a link whose click was just blocked opens the same URL itself: one report.
    if (via !== 'link' && this.blockedLink !== null && this.blockedLink === absolute) return blocked;
    try {
      this.options.report(absolute, via, blocked);
    } catch {
      // never break the app's call
    }
    return blocked;
  }

  /** On the web a relative URL opens relative to the page. */
  private absolute(url: string): string {
    const base = (this.options.global['location'] as { href?: unknown } | undefined)?.href;
    const URLCtor = this.options.global['URL'] as (new (url: string, base?: string) => { href: string }) | undefined;
    if (typeof base !== 'string' || typeof URLCtor !== 'function') return url;
    try {
      return new URLCtor(url, base).href;
    } catch {
      return url;
    }
  }

  private document(): DocumentLike | null {
    const d = this.options.global['document'] as DocumentLike | undefined;
    return d !== undefined && d !== null && typeof d.addEventListener === 'function' ? d : null;
  }

  private installWindow(): void {
    const w = (this.options.global['window'] ?? this.options.global) as Record<string, unknown>;
    const original = w['open'];
    if (typeof original !== 'function') return;
    const self = this;
    const replacement = function (...args: unknown[]): unknown {
      const url = urlText(args[0]);
      // `window.open('')` is a blank window the page fills itself.
      if (url !== null && self.nested === 0 && self.opened(url, 'window')) return null;
      return (original as (...a: unknown[]) => unknown).apply(w, args);
    };
    if (!assign(w, 'open', replacement)) return;
    this.undo.push(() => {
      if (w['open'] === replacement) assign(w, 'open', original);
    });
  }

  /**
   * A click on a link into a new window, or to another origin. Seen in the capture phase:
   * react-native-web's press handling stops every click's propagation (Pressable, Text and View with
   * `href`), so nothing bubbles up to the document. The app's handlers have not run yet then, so whether
   * the browser follows the link (nobody called preventDefault: Expo Router does for the links it opens
   * itself, through Linking) is read once they have. Blocking cannot wait for that: the click's default
   * is prevented here, and what the app's own handler then opens for the same URL is not reported twice.
   */
  private installLinks(): void {
    const doc = this.document();
    if (doc === null) return;
    const later = this.options.global['setTimeout'] as ((cb: () => void, ms: number) => unknown) | undefined;
    const onClick = (ev: ClickLike): void => {
      if (ev.defaultPrevented === true || (typeof ev.button === 'number' && ev.button !== 0)) return;
      const a = ev.target?.closest?.('a[href]');
      const href = a?.href;
      if (a === null || a === undefined || typeof href !== 'string' || href === '' || /^javascript:/i.test(href)) return;
      const target = typeof a.target === 'string' ? a.target : '';
      const newWindow = target !== '' && !/^_(?:self|top|parent)$/i.test(target);
      if (!newWindow && this.sameOrigin(href)) return;
      if (this.block) {
        ev.preventDefault();
        this.opened(href, 'link');
        this.blockedLink = href;
        if (typeof later === 'function') later(() => (this.blockedLink = null), 0);
        else this.blockedLink = null;
        return;
      }
      const followed = (): void => {
        if (ev.defaultPrevented !== true) this.opened(href, 'link');
      };
      if (typeof later === 'function') later(followed, 0);
      else followed();
    };
    doc.addEventListener('click', onClick, true);
    this.undo.push(() => doc.removeEventListener('click', onClick, true));
  }

  private sameOrigin(href: string): boolean {
    const origin = (this.options.global['location'] as { origin?: unknown } | undefined)?.origin;
    const URLCtor = this.options.global['URL'] as (new (url: string) => { origin: string }) | undefined;
    if (typeof origin !== 'string' || typeof URLCtor !== 'function') return false;
    try {
      return new URLCtor(href).origin === origin;
    } catch {
      return false;
    }
  }

  private installWebBrowser(): void {
    if (this.webBrowser !== null) return;
    let module: Record<string, unknown> | null | undefined;
    try {
      module = (this.options.global['expo'] as { modules?: Record<string, Record<string, unknown> | undefined> } | null | undefined)?.modules?.[WEB_BROWSER_MODULE];
    } catch {
      return;
    }
    if (typeof module !== 'object' || module === null) return;
    const target = module;
    this.webBrowser = target;
    const self = this;
    for (const key of WEB_BROWSER_METHODS) {
      const original = target[key];
      if (typeof original !== 'function') continue;
      const replacement = function (...args: unknown[]): unknown {
        const url = args[0];
        if (typeof url === 'string' && self.opened(url, 'web-browser')) return Promise.resolve(self.blockedResult(key));
        return (original as (...a: unknown[]) => unknown).apply(target, args);
      };
      if (!assign(target, key, replacement)) continue;
      this.undo.push(() => {
        if (target[key] === replacement) assign(target, key, original);
      });
    }
    this.undo.push(() => {
      if (this.webBrowser === target) this.webBrowser = null;
    });
  }

  /**
   * What the app gets for a browser that was not opened. Android's `openBrowserAsync` resolves as soon as
   * the browser is up; iOS resolves when the user closes it. (Android's `openAuthSessionAsync` is
   * `openBrowserAsync` plus a wait for the redirect link in expo-web-browser's JS.)
   */
  private blockedResult(method: string): { type: string } {
    let android = false;
    try {
      android = this.options.platform() === 'android';
    } catch {
      // not known yet: as iOS
    }
    return { type: method === 'openBrowserAsync' && android ? 'opened' : 'cancel' };
  }
}

function urlText(v: unknown): string | null {
  const s = typeof v === 'string' ? v : typeof v === 'object' && v !== null && typeof (v as { href?: unknown }).href === 'string' ? (v as { href: string }).href : null;
  return s === null || s === '' || s === 'about:blank' ? null : s;
}
