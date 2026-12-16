import type { ActionMode, ActionSpec, HostInput } from './actions.js';
import type { AssertionSpec } from './assertions.js';
import type { AgentConfig } from './config.js';
import type { ElementBrief, ElementSummary, Rect, TreeField, TreeNode, WindowInfo } from './element.js';
import type { JsonValue } from './json.js';
import type { Matcher } from './matcher.js';
import type { StepTiming, WaitEnd } from './timing.js';

export type { StepTiming, WaitEnd } from './timing.js';

/** The platforms Quiesco drives. A constant as well as a type: `Platform.ios` is `'ios'`. */
export const Platform = { ios: 'ios', android: 'android', web: 'web' } as const;
export type Platform = (typeof Platform)[keyof typeof Platform];

/** State of one idle tracker (requirements.md §6.2 `IdleTracker`). */
export interface TrackerState {
  name: string;
  idle: boolean;
  /** Human-readable busy reasons, e.g. `GET https://api.example.com/todos (1200ms)`. */
  busy: string[];
  /**
   * frame-stable only samples while a call waits, so after a sync timeout it reports idle: these are its
   * busy reasons when the latest wait for idle ended while the element tree was still changing (issue #102).
   */
  lastWait?: string[];
  /**
   * In a SYNC_TIMEOUT: the tracker was idle at the timeout but busy this many ms before it (issue #110),
   * and `busy` is what it was busy with then.
   */
  idleForMs?: number;
}

/** Common option: disable the automatic wait-for-idle around a single call (§6.2 `{ sync: false }`). */
/** Results of query / action / assert / webview / scrollView carry the ms spent waiting for idle (Phase 6.9). */
export interface SyncTiming {
  syncMs?: number;
  /**
   * What kept the app busy at the end of the waits for idle, per tracker (`native-module:
   * RNCDatePicker.open() 2000ms`, issue #93). Left out when the waits found the app idle.
   */
  syncBusy?: string[];
  /**
   * `native-module` tracker off, build wraps native modules: the calls it would have counted when the
   * call returned (issue #94: the app may still be awaiting them).
   */
  nativeCallsNotCounted?: string[];
  /** The steps of a multi-step action (scrollTo, issue #78), for the timeline. */
  steps?: StepTiming[];
  /** How the call's last wait for idle ended (issue #107). Left out when it did not wait. */
  syncEnd?: WaitEnd;
}

export interface SyncOption {
  sync?: boolean;
  timeoutMs?: number;
}

/** Methods the HOST calls on the AGENT. */
export interface AgentMethods {
  query: { params: { matcher: Matcher } & SyncOption; result: { elements: ElementSummary[] } & SyncTiming };
  action: {
    params: { action: ActionSpec; mode: ActionMode } & SyncOption;
    /** `hostInput` is set when the host must perform the real input itself (web native mode). */
    result: { element?: ElementSummary; hostInput?: HostInput } & SyncTiming;
  };
  assert: { params: { assertion: AssertionSpec } & SyncOption; result: { elements: ElementSummary[] } & SyncTiming };
  waitForIdle: { params: { timeoutMs?: number }; result: { waitedMs: number } };
  getTree: { params: { include?: TreeField[] }; result: { root: TreeNode | null } };
  /** The condensed element list for failure evidence, with the route (issue #2). */
  listElements: { params: Record<string, never>; result: { route: string | null; elements: ElementBrief[]; truncated: boolean } };
  /** `route`: the focused route the reset ended on (Expo Router apps; issue #1). */
  reset: { params: Record<string, never>; result: { durationMs: number; route?: string } };
  /** The focused route (`/students/new`), null without Expo Router (issues #2, #9). */
  route: { params: Record<string, never>; result: { route: string | null } };
  backdoor: { params: { name: string; args: JsonValue[] }; result: { value: JsonValue } };
  getIdleState: { params: Record<string, never>; result: { trackers: TrackerState[] } };
  /** Replace the agent config at runtime (Phase 6.5 `app.sync.*`); the next `hello` carries it too. */
  configure: { params: { config: AgentConfig }; result: Record<string, never> };
  /** Window size, pixel ratio and app state (element screenshots, background detection). */
  deviceInfo: { params: Record<string, never>; result: DeviceInfo };
  /** The window, its safe area and the keyboard (`getWindowInfo`). */
  windowInfo: { params: Record<string, never>; result: WindowInfo };
  /** Leave for the home screen from inside the app (iOS @quiesco/native); `false` when not available. */
  suspend: { params: Record<string, never>; result: { suspended: boolean } };
  /**
   * iOS: whether UIKit views in another window of the app cover the middle of its React window right now
   * (issue #128): an alert or action sheet (Alert.alert, ActionSheetIOS), the share sheet. Not a Modal (it
   * has React views). `supported: false` without @quiesco/native, and on Android.
   */
  nativeCover: { params: Record<string, never>; result: { supported: boolean; covered?: boolean } };
  /**
   * Rotate the app's window from inside the app (iOS @quiesco/native; Phase 6.6). `supported: false`
   * when the app cannot (no native module, other platforms); `error` when iOS refused the request.
   */
  setOrientation: { params: { orientation: Orientation }; result: { supported: boolean; error?: string } };
  /**
   * The clipboard, read / written from inside the app (@quiesco/native; Phase 6.6). Inside the app because
   * iOS asks the user before an app reads text another process (simctl pbcopy) put there, and Android
   * has no shell command for it. `supported: false` without the native module.
   */
  getClipboard: { params: Record<string, never>; result: { supported: boolean; text?: string } };
  setClipboard: { params: { text: string }; result: { supported: boolean } };
  /**
   * Post a notification as the app (Android @quiesco/native; Phase 6.7). `supported: false` without it;
   * `enabled: false` when the app may not show notifications (POST_NOTIFICATIONS not granted).
   */
  postNotification: { params: { title: string; body: string; data: Record<string, string> }; result: { supported: boolean; enabled?: boolean } };
  /**
   * A WebView (Phase 6.8): waits for idle, finds the single WebView matching `matcher` (default: the only
   * one on screen), and on iOS / Android (@quiesco/native) evaluates `script` in its page. On the web the
   * WebView is an `<iframe>` the host reaches itself (Playwright frames): no `value`, the host uses `rect`.
   */
  webview: { params: { matcher?: Matcher; script?: string } & SyncOption; result: WebViewCallResult & SyncTiming };
  /**
   * A scroll view (Phase 6.9 full-page screenshots): the one containing the element matching `matcher`
   * (default: the largest visible one). With `to`, scrolls it there first (programmatically) and waits
   * for idle. `indicators`: show / hide its scroll indicators (native; they would end up in the
   * screenshots). Reports where it is.
   */
  scrollView: { params: { matcher?: Matcher; to?: { x: number; y: number }; indicators?: boolean } & SyncOption; result: ScrollViewInfo & SyncTiming };
}

export interface ScrollViewInfo {
  /** The scroll view's visible area in window coordinates. */
  rect: Rect;
  /** Content offset (how far it is scrolled). */
  offset: { x: number; y: number };
  /** Size of the scrollable content. */
  content: { width: number; height: number };
  /** With `indicators`: whether they were shown before (native only). */
  indicatorsWere?: boolean;
}

export interface WebViewCallResult {
  /** The WebView in window coordinates (logical units). */
  rect: Rect;
  /** Native: the page is (re)loading. */
  loading?: boolean;
  /** Native: the result of `script` (a string expression). */
  value?: string;
  /** Web: the host evaluates the script in the iframe at `rect` itself. */
  viaHost?: boolean;
}

/** For `app.device.setOrientation`. */
export const Orientation = { portrait: 'portrait', landscape: 'landscape' } as const;
export type Orientation = (typeof Orientation)[keyof typeof Orientation];

/** `AppState` as React Native reports it; `unknown` where it cannot be read. */
export const AppStateName = { active: 'active', background: 'background', inactive: 'inactive', unknown: 'unknown' } as const;
export type AppStateName = (typeof AppStateName)[keyof typeof AppStateName];

export interface DeviceInfo {
  /** The app window in logical units (dp / pt / CSS px), the space of element rects. */
  window: { width: number; height: number };
  /** Physical pixels per logical unit. */
  pixelRatio: number;
  appState: AppStateName;
  /** Phase 6.6 read-backs (optional for older agents): what the app sees of the device state. */
  colorScheme?: 'light' | 'dark' | null;
  /** Text size multiplier (`PixelRatio.getFontScale()`). */
  fontScale?: number;
  /** The JS engine's default locale (`Intl.DateTimeFormat().resolvedOptions().locale`). */
  locale?: string;
  /**
   * iOS: the user's preferred languages as the app sees them (`AppleLanguages`, launch arguments included),
   * what expo-localization's `getLocales()` follows. `locale` above is the language iOS resolved for the
   * app's bundle, which falls back to the development language when the app does not declare the
   * preferred one (CFBundleLocalizations; issue #53). Absent on Android and the web.
   */
  preferredLanguages?: string[];
}

/**
 * Where the app's JS bundle comes from (issue #3), written by `withQuiesco()` when Metro loads its config.
 * `builtAt` (ms since epoch): the dev server's start, or the export. `watching`: whether source changes
 * reach the app; `reason` when not: `CI` (Metro started with CI set) or `export` (a one-off bundle).
 */
export interface BundleInfo {
  builtAt: number;
  watching: boolean;
  reason?: 'CI' | 'export';
}

/** Methods the AGENT calls on the HOST. */
export interface HostMethods {
  hello: {
    params: {
      sessionId: string | null;
      platform: Platform;
      protocolVersion: number;
      agentVersion: string;
      /** Whether @quiesco/native is linked (enables the `native` action mode). */
      nativeModule: boolean;
      /** The JS bundle (issue #3); missing without `withQuiesco()` in the Metro config. */
      bundle?: BundleInfo;
      /** Whether the build wraps native modules for the `native-module` tracker (issue #74); missing from older agents. */
      nativeModulesWrapped?: boolean;
    };
    result: { accepted: true; sessionId: string; config: AgentConfig };
  };
}

export type AgentMethodName = keyof AgentMethods;
export type HostMethodName = keyof HostMethods;
export type ParamsOf<M extends { params: unknown }> = M['params'];
export type ResultOf<M extends { result: unknown }> = M['result'];
