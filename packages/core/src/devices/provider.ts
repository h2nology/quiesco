/** Device abstraction (requirements.md §6.9). One implementation per platform; platform branches live here. */
import type { CrashReport } from './crash.js';
import type { GestureSlop, HostInput, Orientation, Platform, Rect } from '@quiesco/protocol';

import type { Permission } from './permissions.js';

/** The parallel test worker a provider serves (Phase 6.12); each worker needs its own device. */
export interface WorkerInfo {
  /** 0-based worker index. */
  index: number;
  /** Number of workers in the run (1 when running serially). */
  count: number;
}

export const SERIAL_WORKER: WorkerInfo = { index: 0, count: 1 };

export interface LaunchParams {
  port: number;
  sessionId: string;
  /** Base64 of the launch arguments' JSON (launch-args.ts); omitted when there are none. */
  args?: string;
  /** The same arguments as an object (the web injects the object itself). */
  argsObject?: Record<string, unknown>;
  /** Open the app with this deep link (Phase 6.5 `relaunch({ url })`). */
  url?: string;
}

/**
 * How `launch()` handled `params.url`:
 * - `delivered`: the app starts with it (Android intent data, web path);
 * - `needs-native`: delivered by @quiesco/native in the app (iOS); without it the session falls back to
 *   opening the link after the app connected (HU 2026-11-09).
 */
export type LaunchUrlHandling = 'delivered' | 'needs-native';

/** Ways into the app a provider may use (iOS: `-[UIApplication suspend]`, window rotation). */
export interface InAppControls {
  /** Ask @quiesco/native to leave for the home screen; false when the app cannot. */
  suspend(): Promise<boolean>;
  /** Ask @quiesco/native to rotate the window (Phase 6.6). */
  setOrientation(orientation: Orientation): Promise<{ supported: boolean; error?: string }>;
  /** The clipboard through @quiesco/native (Phase 6.6); `supported: false` without it. */
  getClipboard(): Promise<{ supported: boolean; text?: string }>;
  setClipboard(text: string): Promise<{ supported: boolean }>;
  /** Post a notification as the app (Android @quiesco/native; Phase 6.7); works while it is in the background. */
  postNotification(n: NotificationSpec): Promise<{ supported: boolean; enabled?: boolean }>;
  /** iOS: whether UIKit views of the app (an alert, an action sheet) cover its React window (issue #128); `supported: false` when it cannot tell. */
  nativeCover?(): Promise<{ supported: boolean; covered?: boolean }>;
}

/** A notification for `app.device.sendNotification()` (Phase 6.7). */
export interface NotificationSpec {
  title: string;
  body?: string;
  /** Custom data: iOS puts it next to `aps` in the push payload, Android into the launch intent's extras. */
  data?: Record<string, string>;
}

/** A piece of system UI outside the app: a permission dialog's button, a biometric prompt (Phase 6.7 batch C). */
export interface SystemNode {
  text: string;
  /** Platform id (Android: the resource-id, like `com.android.systemui:id/button_negative`), or ''. */
  id: string;
  /** Where it is, in the provider's own screen units (what `tapSystemNode` expects). */
  bounds: { x1: number; y1: number; x2: number; y2: number };
  /** iOS: the app or system service it belongs to (its bundle id); where `typeSystemNode` types. */
  app?: string;
  /** A text field: what `system.type` prefers when a label next to it has the same text. */
  field?: boolean;
}

/** Status bar overrides for clean screenshots (Phase 6.6); unset fields keep the real value. */
export interface StatusBarOptions {
  /** The clock, `H:MM` / `HH:MM` (e.g. `9:41`). */
  time?: string;
  /** 0–100. */
  batteryLevel?: number;
  charging?: boolean;
  /** Wi-Fi signal, 0–3 bars. */
  wifiBars?: number;
  /** Cellular signal, 0–4 bars. */
  cellularBars?: number;
  /** The data network shown next to the bars; `hide` hides the cellular indicator. */
  dataNetwork?: 'wifi' | '3g' | '4g' | 'lte' | '5g' | 'hide';
}

/** For `app.device.setAppearance`. */
export const ColorScheme = { light: 'light', dark: 'dark' } as const;
export type ColorScheme = (typeof ColorScheme)[keyof typeof ColorScheme];

/** How a device-state change reached the app (Phase 6.6). */
export interface StateChange {
  /** The app must be started again to see it (iOS / web locale), or the system killed it (Android revoke). */
  relaunch: boolean;
  /**
   * Only reinstalling the app gets there (iOS: a permission simctl cannot reset). The caller reinstalls and
   * starts it; the app's data is lost.
   */
  reinstall?: boolean;
}

export interface DeviceProvider {
  readonly platform: Platform;
  /** How far the platform's standard pinch / rotation recognizers wait before activating (Phase 6.4). */
  readonly gestureSlop?: GestureSlop;
  /** Start the emulator / simulator / browser (or attach to a running one). */
  boot(): Promise<void>;
  /** Install the app; web: start the static server or check the URL. */
  install(): Promise<void>;
  /** Start the app with the connection parameters. */
  launch(params: LaunchParams): Promise<LaunchUrlHandling | void>;
  /**
   * Stop the app. `keepData` (Phase 6.5 relaunch): the web keeps cookies / storage for the next launch;
   * by default a web launch starts from a clean browser context (hard reset). Native apps keep their data
   * either way (clearData() removes it).
   */
  terminate(opts?: { keepData?: boolean }): Promise<void>;
  grantPermissions(perms: readonly Permission[]): Promise<void>;
  screenshot(): Promise<Buffer>;
  /** Perform input the agent cannot do itself (system back, opening a URL, web real input). */
  injectInput?(input: HostInput): Promise<void>;
  shutdown(): Promise<void>;
  /**
   * Whether the app's process is alive (issue #76/#77): after a disconnect, a dead process means a crash
   * (no point waiting for the app to reconnect). Missing where the platform cannot tell (web).
   */
  isAppRunning?(): Promise<boolean>;
  /** The app's crash at or after `sinceMs` (ms since the epoch): the reason in a few lines, and the report file (issue #76). */
  crashReport?(sinceMs: number): Promise<CrashReport | null>;
  /** Extra lines for the "app did not connect" message (e.g. adb reverse state). */
  diagnose?(params: LaunchParams): Promise<string[]>;

  // ---- Phase 6.5 lifecycle; a missing method means ACTION_NOT_SUPPORTED on that platform ----

  /**
   * Delete the app's data (the app is terminated). Android also loses granted runtime permissions.
   * `terminated`: the caller has just terminated the app, so the provider need not do it again.
   */
  clearData?(opts?: { terminated?: boolean }): Promise<void>;
  /** Remove the app from the device (the app is terminated). */
  uninstall?(): Promise<void>;
  /** Put the app in the background, the process keeps running. */
  sendToBackground?(app: InAppControls): Promise<void>;
  /** Bring the backgrounded app back without restarting it. */
  bringToForeground?(): Promise<void>;
  /** Make a host port reachable from the device under the same port (Android `adb reverse`). */
  reversePort?(port: number): Promise<void>;
  unreversePort?(port: number): Promise<void>;

  // ---- Phase 6.6 device state; a missing method means ACTION_NOT_SUPPORTED on that platform ----

  setOrientation?(orientation: Orientation, app: InAppControls): Promise<void>;
  setLocation?(location: { latitude: number; longitude: number }): Promise<void>;
  /** Grant or revoke one permission while the app runs. */
  setPermission?(permission: Permission, grant: boolean): Promise<StateChange>;
  /** Back to "not determined", as after a fresh install: the app's next request asks the user again. */
  resetPermission?(permission: Permission): Promise<StateChange>;
  setAppearance?(scheme: ColorScheme): Promise<void>;
  /** Text size; `scale` = what the platform actually applies (iOS: the nearest Dynamic Type size). */
  setFontScale?(scale: number): Promise<StateChange & { scale: number }>;
  /** BCP 47 locale, e.g. `ja-JP`; `null` = the device default. */
  setLocale?(locale: string | null): Promise<StateChange>;
  /** Override the status bar (validated by the caller); a no-op where there is none (web). */
  setStatusBar?(opts: StatusBarOptions): Promise<void>;
  resetStatusBar?(): Promise<void>;
  /**
   * Cut / restore the device's own network where the platform can (Android `svc`, the web's network
   * emulation). The agent blocks the app's connections in any case (HU 2026-11-09).
   */
  setNetwork?(offline: boolean): Promise<void>;
  getClipboard?(app: InAppControls): Promise<string>;
  setClipboard?(text: string, app: InAppControls): Promise<void>;

  // ---- Phase 6.7 system integration; a missing method means ACTION_NOT_SUPPORTED on that platform ----

  /**
   * Enroll / remove a face or fingerprint. `leftApp`: the platform had to open another app (Android
   * Settings) and the app under test is now in the background.
   */
  setBiometricEnrollment?(enrolled: boolean): Promise<{ leftApp: boolean }>;
  /** Present an enrolled (match) or unknown (no match) face / finger to a pending authentication. */
  presentBiometric?(match: boolean): Promise<void>;
  /** A device shake as the platform delivers it. */
  shake?(): Promise<void>;
  /** Delete the keychain items (iOS: the whole simulator's keychain). */
  clearKeychain?(): Promise<void>;
  /** Deliver a notification to the app (iOS: a simulated push; Android: posted as the app). */
  sendNotification?(n: NotificationSpec, app: InAppControls): Promise<void>;
  /** Tap the notification with this title in the system's notification list (the app comes to the front); waits up to `timeoutMs` for it. */
  openNotification?(title: string, timeoutMs: number): Promise<void>;
  /**
   * Open a link from outside the app while it is in the background (issue #48), as another app would:
   * the system brings the app to the front with it. iOS answers the system's "Open in …?" confirmation.
   */
  openUrlFromOutside?(url: string): Promise<void>;
  /**
   * After the session's first launch, without waiting: start in the background what later calls would
   * otherwise start on first use (iOS: the system UI runner).
   */
  warmUp?(): void;
  /**
   * Start what reading the system UI needs (iOS: the XCUITest runner, 7–15 s cold). The system UI waits
   * start their clock after it (issue #64).
   */
  prepareSystemUi?(): Promise<void>;
  /**
   * System UI on screen now that does not belong to the app (dialogs, prompts), topmost window first.
   * `enough`: the caller needs no more once it holds for the nodes read so far, so a provider that reads
   * them in parts (iOS: an element tree per app) may leave the rest out.
   */
  systemNodes?(enough?: (nodes: SystemNode[]) => boolean): Promise<SystemNode[]>;
  /**
   * System UI slides or fades in here and a touch during that animation is lost (iOS, issue #87): system
   * taps, types and expectVisible act on a match only once two reads this many ms apart agree on where it is.
   */
  readonly systemUiSettleMs?: number;
  /**
   * The settle check's second read (issue #87): only the part of the system UI `node` came from, or null
   * for none (act on it now). Without this method: systemNodes().
   */
  systemNodeReread?(node: SystemNode): (() => Promise<SystemNode[]>) | null;
  /**
   * A system alert over the app that dismissSystemAlerts leaves up (iOS: a permission alert, issue #86),
   * described for an error message; undefined when there is none.
   */
  unansweredSystemAlert?(): Promise<string | undefined>;
  tapSystemNode?(node: SystemNode): Promise<void>;
  /**
   * Tap the field `node` and type `text` into it with the device's input (issues #51): iOS through the
   * system UI runner (XCUITest typeText), Android with `input text` (ASCII) or a paste (any text).
   */
  typeSystemNode?(node: SystemNode, text: string, app: InAppControls): Promise<void>;
  /** A system-level touch at a point of the screen (points / dp), outside or over the app (issue #51). */
  tapSystemPoint?(x: number, y: number): Promise<void>;
  /**
   * Web: the message of the JS dialog (alert / confirm / prompt) the page is blocked on, or null. While
   * one is open the page runs no script and takes no input until it is answered (findings 6.7 web dialogs).
   */
  blockingDialog?(): string | null;
  /**
   * Web (Phase 6.8): evaluate a string-valued expression in the `<iframe>` at `rect` (page coordinates,
   * as the agent measured it) and return its value.
   */
  webviewEval?(rect: Rect, script: string): Promise<string>;
  /** Web: call `listener` when a JS dialog opens; returns the unsubscribe function. */
  onBlockingDialog?(listener: (message: string) => void): () => void;
  /** Ids of the permission dialog's buttons, in order of preference (several variants exist). */
  readonly permissionDialog?: { allow: readonly string[]; deny: readonly string[] };
  /**
   * Close system dialogs covering the app (Phase 6.12): Android's "isn't responding" (ANR, under heavy
   * load; "Wait", HU 2026-11-12), iOS alerts left by an earlier run or scenario. Returns what it closed
   * (empty when nothing was there). Called when an action finds its element covered or outside any
   * window; Android also checks before each scenario (cheap there).
   */
  dismissSystemAlerts?(): Promise<string[]>;
  /**
   * Undo every device-state change made since the last call (before each scenario, HU 2026-11-09).
   * Permissions are restored by the caller (it knows the configured ones).
   */
  resetDeviceState?(app: InAppControls): Promise<StateChange>;

  // ---- Phase 6.9 artifacts; missing = not available on that platform ----

  /** Start recording the screen into `basePath` + the platform's extension (.mp4 / .webm). */
  startVideo?(basePath: string): Promise<void>;
  /** Stop recording; the files written (Android: one per 3-minute segment). */
  stopVideo?(): Promise<string[]>;
  /** Start collecting the app's device log (native log, browser console) for the rest of the session. */
  startDeviceLogs?(): Promise<void>;
  /** Lines collected since `since` (ms since the epoch, host clock). */
  deviceLogs?(since: number): string[];
}
