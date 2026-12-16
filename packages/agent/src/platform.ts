/**
 * Public React Native APIs the agent needs at runtime, loaded lazily (never at agent import time:
 * that would load React Native before the DevTools hook is installed). Injected for unit tests.
 * On web, `react-native` is aliased to react-native-web, which provides the same APIs.
 */
import type { AppStateName, Platform, Rect } from '@quiesco/protocol';

import type { NativeBridge } from './actions/native';
import type { LinkingLike } from './external-urls';
import type { InteractionManagerLike, ModuleRegistryLike } from './sync';

declare const require: (id: string) => unknown;

export interface SocketLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: (() => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number; reason: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export interface AppDeps {
  platform(): Platform;
  dismissKeyboard(): void;
  /** The software keyboard's frame in screen coordinates while it is shown, else null. */
  keyboardFrame(): Rect | null;
  /** @quiesco/native when it is installed and its native code is linked, else null. */
  nativeModule(): NativeModuleLike | null;
  createSocket(url: string): SocketLike;
  /** Legacy InteractionManager (RN < 0.88), or null. */
  interactionManager(): InteractionManagerLike | null;
  /**
   * Where the app gets its native modules (issue #67): React Native's TurboModuleRegistry and Expo's
   * `globalThis.expo` (its `modules`). Null where there are none (the web).
   */
  nativeModuleSources?(): { registry: ModuleRegistryLike | null; expo: { modules?: Record<string, unknown> } | null };
  /** React Native's Linking (`app.device.openedUrls()`); null where it cannot be loaded. */
  linking?(): LinkingLike | null;
  /** React Native's AppState (react-native-web: from the page visibility). */
  appState(): AppStateName;
  /**
   * Calls `listener` on every AppState change; returns the unsubscribe. Events still arrive while Android
   * pauses the JS timers (another activity on top, e.g. a permission dialog).
   */
  onAppStateChange?(listener: () => void): () => void;
  /** The window in logical units and physical pixels per unit. */
  windowInfo(): { width: number; height: number; pixelRatio: number };
  /** Web: the page's `env(safe-area-inset-*)` in CSS px; null where there is no document. */
  webSafeArea?(): { top: number; right: number; bottom: number; left: number } | null;
  /** What the app sees of the device settings (Phase 6.6 read-backs). */
  settings(): { colorScheme: 'light' | 'dark' | null; fontScale: number; locale: string; preferredLanguages?: string[] };
}

/** What the agent uses of @quiesco/native besides the action bridge. */
export type NativeModuleLike = NativeBridge & {
  /** `args`: base64 of the launch arguments' JSON (Phase 6.5); missing in older native builds. */
  getLaunchParams(): { port: string | null; session: string | null; args?: string | null };
  /** iOS: leave for the home screen. Missing on Android and in older native builds. */
  suspend?(): Promise<boolean>;
  /** iOS: rotate the window scene; resolves with an error message, or '' when requested (Phase 6.6). */
  setOrientation?(landscape: boolean): Promise<string>;
  /** Android: post a notification as the app (Phase 6.7). */
  postNotification?(title: string, body: string, data: Record<string, string>): Promise<{ enabled: boolean }>;
  /** The clipboard's text ('' when it holds none), read inside the app (Phase 6.6). */
  getClipboard?(): Promise<string>;
  setClipboard?(text: string): Promise<void>;
  /** The WebView inside a view (Phase 6.8): its rect in the window and load state. */
  webviewInfo?(tag: number): Promise<{ found: boolean; x?: number; y?: number; width?: number; height?: number; insetTop?: number; insetLeft?: number; loading?: boolean }>;
  /** Evaluate a string-valued expression in the WebView's main frame. */
  webviewEval?(tag: number, script: string): Promise<string>;
  /** Run `source` at document start of the WebView's later loads; false where the WebView cannot. */
  webviewAddStartScript?(tag: number, source: string): Promise<boolean>;
  /** Show / hide a scroll view's indicators (Phase 6.9 full-page screenshots); what they were: 1 shown, 0 hidden, -1 not found. */
  setScrollIndicators?(tag: number, visible: boolean): Promise<number>;
  /** Where parts of a text view's string are drawn (issue #136), see FiberAdapter.locateTextRuns. */
  textRects?(tag: number, ranges: number[], numberOfLines: number): Promise<number[]>;
  /** What the system keeps at the edges of the app's window, in dp / pt (`getWindowInfo`). Rejects in a native build without it. */
  windowInsets?(): Promise<{ top?: number; right?: number; bottom?: number; left?: number }>;
};

interface RN {
  Platform: { OS: string };
  Keyboard: {
    dismiss(): void;
    // React Native ≥ 0.70; react-native-web has neither (no software keyboard to track).
    isVisible?(): boolean;
    metrics?(): { screenX: number; screenY: number; width: number; height: number } | null | undefined;
  };
  InteractionManager?: InteractionManagerLike;
  AppState: { currentState: string | null | undefined; addEventListener(type: 'change', listener: () => void): { remove(): void } };
  Dimensions: { get(dim: 'window'): { width: number; height: number } };
  PixelRatio: { get(): number; getFontScale(): number };
  Appearance: { getColorScheme(): string | null | undefined };
  Linking?: LinkingLike;
}

const rn = (): RN => require('react-native') as RN;

/**
 * iOS `AppleLanguages` from React Native's SettingsManager (NSUserDefaults, launch arguments included;
 * issue #53). The module exists on iOS only: elsewhere nothing is reported.
 */
export function preferredLanguages(reactNative: unknown): { preferredLanguages?: string[] } {
  try {
    const r = reactNative as { TurboModuleRegistry?: { get?(name: string): unknown }; NativeModules?: Record<string, unknown> };
    const mod = (r.TurboModuleRegistry?.get?.('SettingsManager') ?? r.NativeModules?.['SettingsManager']) as
      | { getConstants?(): { settings?: Record<string, unknown> }; settings?: Record<string, unknown> }
      | null
      | undefined;
    const settings = mod?.getConstants?.().settings ?? mod?.settings;
    const langs = settings?.['AppleLanguages'];
    return Array.isArray(langs) && langs.every((l) => typeof l === 'string') ? { preferredLanguages: langs as string[] } : {};
  } catch {
    return {};
  }
}

/** What `webSafeArea` uses of the DOM. */
interface DocumentLike {
  body: { appendChild(el: unknown): void; removeChild(el: unknown): void } | null;
  createElement(tag: string): { style: { cssText: string } };
}

type MatchMedia = (query: string) => { matches: boolean };

/**
 * The color scheme the app sees, read without disturbing it. Where `matchMedia` exists (the web), a
 * fresh MediaQueryList is asked: reading `matches` on react-native-web's own list (Appearance) updates
 * its remembered state, and Chromium then dispatches no change event to the app's listeners
 * (useColorScheme never updates; found in Phase 6.6). Native: React Native's Appearance.
 */
export function readColorScheme(matchMedia: MatchMedia | undefined, appearance: () => string | null | undefined): 'light' | 'dark' | null {
  if (typeof matchMedia === 'function') return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  const s = appearance();
  return s === 'light' || s === 'dark' ? s : null;
}

export const defaultAppDeps: AppDeps = {
  platform() {
    const os = rn().Platform.OS;
    return os === 'ios' || os === 'android' ? os : 'web';
  },
  dismissKeyboard() {
    rn().Keyboard.dismiss();
  },
  keyboardFrame() {
    const k = rn().Keyboard;
    if (k.isVisible?.() !== true) return null;
    const m = k.metrics?.();
    return m === null || m === undefined ? null : { x: m.screenX, y: m.screenY, width: m.width, height: m.height };
  },
  nativeModule() {
    // Optional dependency: Metro bundles apps without @quiesco/native when the require sits directly
    // in a try block (transformer.allowOptionalDependencies, on by default).
    try {
      const mod = require('@quiesco/native') as { QuiescoNative?: ReturnType<AppDeps['nativeModule']> };
      return mod.QuiescoNative ?? null;
    } catch {
      return null;
    }
  },
  createSocket(url) {
    const WS = (globalThis as unknown as { WebSocket: new (url: string) => SocketLike }).WebSocket;
    return new WS(url);
  },
  linking() {
    try {
      return rn().Linking ?? null;
    } catch {
      return null;
    }
  },
  appState() {
    const s = rn().AppState.currentState;
    return s === 'active' || s === 'background' || s === 'inactive' ? s : 'unknown';
  },
  onAppStateChange(listener) {
    const sub = rn().AppState.addEventListener('change', listener);
    return () => sub.remove();
  },
  windowInfo() {
    const { width, height } = rn().Dimensions.get('window');
    return { width, height, pixelRatio: rn().PixelRatio.get() };
  },
  webSafeArea() {
    const doc = (globalThis as { document?: DocumentLike }).document;
    const view = (globalThis as unknown as { getComputedStyle?: (el: unknown) => Record<string, string> }).getComputedStyle;
    if (doc?.body === undefined || doc.body === null || typeof view !== 'function') return null;
    // `env()` has no value of its own to read: an element takes it as padding, and is measured.
    const probe = doc.createElement('div');
    probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)';
    doc.body.appendChild(probe);
    try {
      const s = view(probe);
      const px = (v: string | undefined): number => Number.parseFloat(v ?? '') || 0;
      return { top: px(s['paddingTop']), right: px(s['paddingRight']), bottom: px(s['paddingBottom']), left: px(s['paddingLeft']) };
    } finally {
      doc.body.removeChild(probe);
    }
  },
  settings() {
    const mm = (globalThis as { matchMedia?: MatchMedia }).matchMedia;
    return {
      colorScheme: readColorScheme(mm?.bind(globalThis), () => rn().Appearance.getColorScheme()),
      fontScale: rn().PixelRatio.getFontScale(),
      locale: Intl.DateTimeFormat().resolvedOptions().locale,
      ...preferredLanguages(rn()),
    };
  },
  nativeModuleSources() {
    const registry = (rn() as { TurboModuleRegistry?: ModuleRegistryLike }).TurboModuleRegistry ?? null;
    const expo = (globalThis as { expo?: { modules?: Record<string, unknown> } }).expo ?? null;
    return { registry, expo };
  },
  interactionManager() {
    try {
      // RN 0.88 replaced it with a getter that throws in __DEV__ (removed from core).
      return rn().InteractionManager ?? null;
    } catch {
      return null;
    }
  },
};
