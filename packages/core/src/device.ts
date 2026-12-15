/**
 * `app.device.*` (Phase 6.5): the app's lifecycle on the device — relaunch with arguments / a deep link /
 * clean data, terminate, background and foreground, install / uninstall, screenshots, port forwarding.
 * Platform differences live in the DeviceProviders; this class only orders the steps and keeps track of
 * whether the app is running, so element calls fail fast instead of waiting for a reconnect.
 */
import type { DeviceInfo, Matcher, Orientation, Point, Rect, ScrollViewInfo } from '@quiesco/protocol';

import type { Permission, PermissionState } from './devices/permissions.js';
import type { ColorScheme, DeviceProvider, InAppControls, LaunchUrlHandling, NotificationSpec, StateChange, StatusBarOptions, SystemNode } from './devices/provider.js';
import { QuiescoError } from './errors.js';
import { isRegExp } from './json.js';
import { checkLaunchArgs } from './launch-args.js';
import type { LaunchArgs } from './launch-args.js';
import type { Logger } from './logger.js';
import type { MatcherInput } from './matcher.js';
import { toMatcher } from './matcher.js';
import { cropToRect, fullElementScreenshot, fullPageScreenshot } from './screenshots.js';
import type { ScreenshotHost } from './screenshots.js';
import { SYSTEM_WAIT_MS, checkSystemQuery, describeSystemQuery, matchesSystemQuery, seenTexts } from './system-ui.js';
import type { SystemQuery, SystemWaitOptions } from './system-ui.js';

/** What the test did to the app last. Element calls need `running`. */
export const AppRunState = { running: 'running', background: 'background', terminated: 'terminated' } as const;
export type AppRunState = (typeof AppRunState)[keyof typeof AppRunState];

/** What `app.device.screenshot` captures: an element, or with `fullPage` the whole content of a scroll view (`true`: the screen's). */
export type ScreenshotTarget = MatcherInput | { fullPage: true | MatcherInput };

/** `app.device.screenshot()` options. */
export interface ScreenshotOptions {
  /** With an element: all of the element, scrolled and stitched (default false). */
  full?: boolean;
  /** Also save the PNG to the scenario's artifacts under this name. */
  name?: string;
}

/** `app.device.openNotification()` options. */
export interface OpenNotificationOptions {
  /** How long to wait for the notification to be posted (default 10000 ms). */
  timeoutMs?: number;
}

/** For `app.device.setNetwork`. */
export const NetworkState = { offline: 'offline', online: 'online' } as const;
export type NetworkState = (typeof NetworkState)[keyof typeof NetworkState];

export interface RelaunchOptions {
  /** Launch arguments (any JSON), merged over the config's `launchArgs`; read with `quiesco.launchArgs()`. */
  args?: LaunchArgs;
  /** Open the app with this deep link (e.g. `myapp://todos/1`; on the web its path is opened). */
  url?: string;
  /** Delete the app's data first (native: the app's storage; web: a fresh browser context). */
  clearData?: boolean;
  /** Uninstall and install the app first (needs the app's `binaryPath`; web: like clearData). */
  reinstall?: boolean;
  /** Permissions to grant before the launch, besides the config's. */
  permissions?: Permission[];
}

/** What DeviceApi needs from the session (implemented by Session). */
export interface DeviceHost {
  readonly provider: DeviceProvider;
  readonly logger: Logger;
  /** The config's `permissions`. */
  readonly permissions: readonly Permission[];
  appState: AppRunState;
  /** Launch with the session's connection parameters and wait until the app connected. */
  launch(extra: { args?: LaunchArgs; url?: string }): Promise<{ nativeModule: boolean; urlHandling: LaunchUrlHandling | void }>;
  /** The URLs the app asked the system to open since the scenario began, as its agent reported them. */
  openedUrls(): string[];
  /** Agent calls that bypass the "app is running" check. */
  deviceInfo(timeoutMs?: number): Promise<DeviceInfo>;
  suspendInApp(): Promise<boolean>;
  setOrientationInApp(orientation: Orientation): Promise<{ supported: boolean; error?: string }>;
  getClipboardInApp(): Promise<{ supported: boolean; text?: string }>;
  setClipboardInApp(text: string): Promise<{ supported: boolean }>;
  postNotificationInApp(n: NotificationSpec): Promise<{ supported: boolean; enabled?: boolean }>;
  /** iOS: whether UIKit views of the app cover its React window; an agent without the call counts as unsupported. */
  nativeCoverInApp?(): Promise<{ supported: boolean; covered?: boolean }>;
  /** Simulated offline mode in the agent (Phase 6.6): sent now when running, and with every later hello. */
  setOffline(offline: boolean): Promise<void>;
  /** `setExternalUrls()`: sent like `setOffline`; null goes back to the config's `externalUrls`. */
  setBlockUrls(block: boolean | null): Promise<void>;
  /** Re-send the current agent config (after the app was in the background). */
  reapplyConfig(): Promise<void>;
  waitForIdle(): Promise<void>;
  /** What the app's native UI is still settling with (the agent's `native` tracker: a view controller transition, the keyboard moving); none when it is settled, not tracked or switched off. */
  nativeSettling(): Promise<string[]>;
  elementRect(target: MatcherInput): Promise<Rect>;
  /** The scroll view containing `matcher` (default: the largest on screen), scrolled to `to` first (Phase 6.9). */
  scrollView(matcher: Matcher | undefined, to?: { x: number; y: number }, indicators?: boolean): Promise<ScrollViewInfo>;
  /** Save a named artifact of the current scenario (attached to the report); its path. */
  saveArtifact(name: string, data: Buffer, mediaType: string, ext: string): Promise<string>;
  openUrl(url: string): Promise<void>;
  pressBack(): Promise<void>;
}

/** How long sendToBackground / bringToForeground wait for the app to report its new AppState. */
const STATE_WAIT_MS = 5_000;
const STATE_POLL_MS = 100;
/** bringToForeground() on an app the test did not send to the background: how long it may take to say whether it is active. */
const ACTIVE_PROBE_MS = 1_000;
/** system.tapAt waits at most this long for the system UI to stop moving (issue #87). */
const SYSTEM_SETTLE_MAX_MS = 2_000;
/** How long a system-level touch waits for the app's native UI to settle (a presentation takes about 0.5 s), and how often it looks. */
const APP_SETTLE_MAX_MS = 2_000;
const APP_SETTLE_POLL_MS = 30;
const sameBounds = (a: SystemNode, b: SystemNode): boolean => a.bounds.x1 === b.bounds.x1 && a.bounds.y1 === b.bounds.y1 && a.bounds.x2 === b.bounds.x2 && a.bounds.y2 === b.bounds.y2;

/** How long a device-state change may take to reach the app (it is read back from the app). */
const SETTLE_MS = 8_000;

export class DeviceApi {
  /** Permissions changed this scenario, restored before the next one (HU 2026-11-09). */
  private readonly permissionChanges = new Set<Permission>();
  /** setNetwork('offline') and clipboard.set() this scenario, undone before the next one. */
  private offline = false;
  private clipboardSet = false;
  private externalUrlsSet = false;
  /**
   * The window's shape before this scenario's first `setOrientation()` (Phase 6.12): the reset before
   * the next scenario waits for it to come back. Rotating is animated; a screen pushed while the
   * rotation still runs can be lost on iOS (react-native-screens: header pushed, content not).
   */
  private shapeBeforeRotation: Orientation | null = null;

  /**
   * Face ID / Touch ID / fingerprint (Phase 6.7). `enroll(true)` enrolls one (Android: through Settings, with
   * a screen-lock PIN set by Quiesco; the app comes back to the front), `match()` / `fail()` present a
   * matching / unknown one to the authentication the app is showing. After `fail()` the system keeps its
   * retry prompt up, as on a real device. Enrollment is undone before the next scenario.
   */
  readonly biometrics = {
    enroll: async (enrolled = true): Promise<void> => {
      if (typeof enrolled !== 'boolean') throw new TypeError('biometrics.enroll(enrolled) needs a boolean');
      const p = this.host.provider;
      if (p.setBiometricEnrollment === undefined) throw notSupported('biometrics.enroll', p.platform, SYSTEM_HINT.web);
      const { leftApp } = await p.setBiometricEnrollment(enrolled);
      if (leftApp && this.host.appState === 'running') {
        this.host.appState = 'background';
        await this.bringToForeground();
      }
    },
    match: (): Promise<void> => this.biometric(true),
    fail: (): Promise<void> => this.biometric(false),
  };

  /**
   * System UI outside the app (Phase 6.7 batch C): permission dialogs, the biometric prompt. Each call
   * waits for the UI to show up (or go away) within `timeoutMs` (default 10 s). Taps wait for the app to
   * be idle afterwards; on iOS they first wait for the app's native UI to settle (appSettled).
   */
  readonly system = {
    tap: async (query: SystemQuery, opts: SystemWaitOptions = {}): Promise<void> => {
      checkSystemQuery('system.tap', query);
      const node = await this.findSystemNode('system.tap', describeSystemQuery(query), (nodes) => nodes.find((n) => matchesSystemQuery(n, query)), opts, (n) => matchesSystemQuery(n, query));
      await this.appSettled('system.tap');
      await this.systemProvider('system.tap').tapSystemNode(node);
      if (this.host.appState === 'running') await this.host.waitForIdle();
    },
    expectVisible: async (query: SystemQuery, opts: SystemWaitOptions = {}): Promise<void> => {
      checkSystemQuery('system.expectVisible', query);
      await this.findSystemNode('system.expectVisible', describeSystemQuery(query), (nodes) => nodes.find((n) => matchesSystemQuery(n, query)), opts, (n) => matchesSystemQuery(n, query));
    },
    expectNotVisible: async (query: SystemQuery, opts: SystemWaitOptions = {}): Promise<void> => {
      checkSystemQuery('system.expectNotVisible', query);
      const p = this.systemProvider('system.expectNotVisible');
      await this.host.provider.prepareSystemUi?.();
      const deadline = Date.now() + (opts.timeoutMs ?? SYSTEM_WAIT_MS);
      for (;;) {
        const match = (await p.systemNodes()).find((n) => matchesSystemQuery(n, query));
        if (match === undefined) return;
        if (Date.now() >= deadline) {
          throw new QuiescoError('ASSERTION_FAILED', `system.expectNotVisible: ${describeSystemQuery(query)} is still on screen (${JSON.stringify(match.text)})`, {
            expected: 'not visible',
            actual: match.text,
          });
        }
        await new Promise((r) => setTimeout(r, STATE_POLL_MS));
      }
    },
    /**
     * Tap the field matching `query` and type `text` into it (issue #51): a login page of an auth session,
     * a browser, a system prompt. iOS types through the keyboard (any text); Android sends ASCII as key
     * events and pastes anything else (through @quiesco/native's clipboard). Waits for the app afterwards.
     */
    type: async (query: SystemQuery, text: string, opts: SystemWaitOptions = {}): Promise<void> => {
      checkSystemQuery('system.type', query);
      if (typeof text !== 'string') throw new TypeError('system.type(query, text) needs a string');
      const p = this.host.provider;
      if (p.typeSystemNode === undefined) throw notSupported('system.type', p.platform, SYSTEM_UI_HINT[p.platform]);
      // A field before a label with the same text ("Email" labels its input).
      const node = await this.findSystemNode('system.type', describeSystemQuery(query), (nodes) => nodes.find((n) => n.field === true && matchesSystemQuery(n, query)) ?? nodes.find((n) => matchesSystemQuery(n, query)), opts, (n) => n.field === true && matchesSystemQuery(n, query));
      await this.appSettled('system.type');
      await p.typeSystemNode(node, text, this.inApp);
      if (this.host.appState === 'running') await this.host.waitForIdle();
    },
    /**
     * A system-level touch at a screen point (points / dp, from the top-left corner), over whatever is
     * there (issue #51): e.g. outside iOS's share sheet, which closes it. Waits for the app afterwards.
     */
    tapAt: async (point: Point): Promise<void> => {
      if (typeof point !== 'object' || point === null || !Number.isFinite(point.x) || !Number.isFinite(point.y)) throw new TypeError('system.tapAt({ x, y }) needs numbers');
      const p = this.host.provider;
      if (p.tapSystemPoint === undefined) throw notSupported('system.tapAt', p.platform, SYSTEM_UI_HINT[p.platform]);
      await this.systemUiSettled(point);
      await this.appSettled('system.tapAt');
      await p.tapSystemPoint(point.x, point.y);
      if (this.host.appState === 'running') await this.host.waitForIdle();
    },
    /** Tap the permission dialog's allow button (whatever the device language); waits until the app is back in front. */
    allowPermission: (opts: SystemWaitOptions = {}): Promise<void> => this.answerPermission(true, opts),
    /** Tap the permission dialog's deny button (also "deny and don't ask again"); waits until the app is back in front. */
    denyPermission: (opts: SystemWaitOptions = {}): Promise<void> => this.answerPermission(false, opts),
  };

  /**
   * The URLs the app asked the system to open since the scenario began, oldest first: `Linking.openURL`
   * (expo-linking, Expo Router's external links), expo-web-browser, and on the web `window.open` and links
   * that open a new window or leave the page's origin. With the config's `externalUrls: 'block'` they are
   * listed but not opened.
   */
  async openedUrls(): Promise<string[]> {
    return this.host.openedUrls();
  }

  /**
   * `block`: from now on the URLs the app asks the system to open are listed by `openedUrls()` but not
   * opened; `open`: they are opened. Until the next scenario, which starts with the config's `externalUrls`.
   */
  async setExternalUrls(mode: 'open' | 'block'): Promise<void> {
    if (mode !== 'open' && mode !== 'block') throw new RangeError(`mode must be 'open' or 'block', got ${String(mode)}`);
    await this.host.setBlockUrls(mode === 'block');
    this.externalUrlsSet = true;
  }

  /** The device clipboard (plain text), as the app sees it. Cleared before the next scenario when set. */
  readonly clipboard = {
    set: async (text: string): Promise<void> => {
      if (typeof text !== 'string') throw new TypeError('clipboard.set(text) needs a string');
      const p = this.host.provider;
      if (p.setClipboard === undefined) throw notSupported('clipboard.set', p.platform);
      this.requireRunning('clipboard.set');
      await p.setClipboard(text, this.inApp);
      this.clipboardSet = true;
    },
    get: async (): Promise<string> => {
      const p = this.host.provider;
      if (p.getClipboard === undefined) throw notSupported('clipboard.get', p.platform);
      this.requireRunning('clipboard.get');
      return p.getClipboard(this.inApp);
    },
  };

  constructor(private readonly host: DeviceHost) {}

  private get inApp(): InAppControls {
    return {
      suspend: () => this.host.suspendInApp(),
      // Not while the app is down: a terminated app starts in portrait, and a request would wait for a reconnect.
      setOrientation: async (o) => (this.host.appState === 'running' ? this.host.setOrientationInApp(o) : { supported: false }),
      getClipboard: () => this.host.getClipboardInApp(),
      setClipboard: (text) => this.host.setClipboardInApp(text),
      postNotification: (n) => {
        if (this.host.appState === 'terminated') throw notRunning('sendNotification');
        return this.host.postNotificationInApp(n);
      },
      // Not while the app is down or in the background: nothing of it covers the next scenario then.
      nativeCover: async () => (this.host.appState === 'running' && this.host.nativeCoverInApp !== undefined ? this.host.nativeCoverInApp().catch(() => ({ supported: false })) : { supported: false }),
    };
  }

  get platform(): DeviceProvider['platform'] {
    return this.host.provider.platform;
  }

  /** Whether the test left the app running, in the background or terminated. */
  get appState(): AppRunState {
    return this.host.appState;
  }

  /**
   * Terminate and start the app again — always a new process (Detox `newInstance: true`). Data is kept
   * unless `clearData` / `reinstall`. Resolves when the app has connected.
   */
  async relaunch(opts: RelaunchOptions = {}): Promise<void> {
    const args = opts.args === undefined ? undefined : checkLaunchArgs(opts.args, 'relaunch({ args })');
    if (opts.url !== undefined && (typeof opts.url !== 'string' || opts.url === '')) throw new RangeError('relaunch({ url }) must be a non-empty string');
    const p = this.host.provider;
    const wipe = opts.clearData === true || opts.reinstall === true;
    await p.terminate({ keepData: !wipe });
    this.host.appState = 'terminated';
    if (opts.reinstall === true && p.uninstall !== undefined) {
      await p.uninstall();
      await p.install();
    } else if (wipe) {
      // Web: the terminate above already dropped the browser context.
      await p.clearData?.({ terminated: true });
    }
    const perms = [...new Set([...this.host.permissions, ...(opts.permissions ?? [])])];
    if (perms.length > 0 && (wipe || opts.permissions !== undefined)) await p.grantPermissions(perms);
    const launched = await this.host.launch({ ...(args !== undefined ? { args } : {}), ...(opts.url !== undefined ? { url: opts.url } : {}) });
    this.host.appState = 'running';
    if (opts.url !== undefined && launched.urlHandling === 'needs-native' && !launched.nativeModule) {
      // HU 2026-11-09: no real cold start with the link here — open it after the launch instead.
      this.host.logger.warn(`relaunch({ url }): without @quiesco/native the app cannot start with ${opts.url}; opening it after the launch (getInitialURL will not return it)`);
      await this.host.openUrl(opts.url);
    }
  }

  /** Stop the app. Element calls fail with APP_NOT_RUNNING until relaunch(). */
  async terminate(): Promise<void> {
    await this.host.provider.terminate({ keepData: true });
    this.host.appState = 'terminated';
  }

  /** Home button (iOS / Android). The process keeps running; element calls fail with APP_IN_BACKGROUND. */
  async sendToBackground(): Promise<void> {
    const p = this.host.provider;
    if (p.sendToBackground === undefined) throw notSupported('sendToBackground', p.platform, BACKGROUND_HINT[p.platform]);
    this.requireRunning('sendToBackground');
    await p.sendToBackground(this.inApp);
    this.host.appState = 'background';
    // Best effort: iOS may suspend the app's JS right away, then there is no answer.
    await this.waitForAppState((s) => s === 'background', false);
  }

  /**
   * Bring the backgrounded app back (same process) and wait until it is active and idle. Also when the app
   * left the foreground on its own (it opened a link in the browser): `appState` records what the test did,
   * so it still says `running` then, and the app is asked. Active: nothing to do. In the background, or no
   * answer (iOS suspends the app's JS there): brought back.
   */
  async bringToForeground(): Promise<void> {
    const p = this.host.provider;
    if (p.bringToForeground === undefined) throw notSupported('bringToForeground', p.platform, BACKGROUND_HINT[p.platform]);
    if (this.host.appState === 'terminated') throw notRunning('bringToForeground');
    if (this.host.appState === 'running') {
      const active = await this.host.deviceInfo(ACTIVE_PROBE_MS).then(
        (info) => info.appState === 'active' || info.appState === 'unknown',
        () => false,
      );
      if (active) {
        // Known to be in front: the session forgets that the app left for a URL it opened.
        this.host.appState = 'running';
        return;
      }
    }
    await this.foreground();
  }

  /**
   * Before a scenario's reset: bring back an app the previous scenario left in the background without the
   * test sending it there (it opened a link in the browser, and `appState` still says `running`). A reset
   * of an app in the background would pass on Android, with the browser still in front of the next
   * scenario, and get no answer on iOS. An app that says `inactive` (a system dialog is up) is left alone,
   * and so is one that is gone: the reset finds that out.
   */
  async bringBackIfLeft(): Promise<void> {
    const p = this.host.provider;
    if (p.bringToForeground === undefined || this.host.appState !== 'running') return;
    const left = await this.host.deviceInfo(ACTIVE_PROBE_MS).then(
      (info) => info.appState === 'background',
      (e: unknown) => e instanceof QuiescoError && e.errorName === 'AGENT_TIMEOUT',
    );
    if (!left) return;
    this.host.logger.info('the previous scenario left the app in the background; bringing it back');
    await this.foreground();
  }

  private async foreground(): Promise<void> {
    await this.host.provider.bringToForeground?.();
    this.host.appState = 'running';
    await this.waitForAppState((s) => s === 'active', true);
    await this.host.reapplyConfig();
    await this.host.waitForIdle();
  }

  /** Install the app binary (`binaryPath`); a running app is stopped. */
  async install(): Promise<void> {
    await this.host.provider.install();
    if (this.host.provider.platform !== 'web') this.host.appState = 'terminated';
  }

  /** Remove the app from the device. */
  async uninstall(): Promise<void> {
    const p = this.host.provider;
    if (p.uninstall === undefined) throw notSupported('uninstall', p.platform, 'the web has nothing to uninstall: use relaunch({ clearData: true })');
    await p.uninstall();
    this.host.appState = 'terminated';
  }

  /**
   * A PNG (Phase 6.5, extended in 6.9):
   * - `screenshot()`: the screen as shown (web: the browser viewport);
   * - `screenshot(target)`: one element as far as it is on screen; `{ full: true }`: all of it, scrolled and
   *   stitched when it is taller than its scroll view;
   * - `screenshot({ fullPage: true })`: the whole content of the screen's main scroll view (the largest one),
   *   or of the scroll view matching `fullPage`, a screenful at a time, stitched; fixed headers and tab
   *   bars appear once; the scroll position is restored.
   * `name`: also saved in the scenario's artifacts directory and attached to the report.
   */
  async screenshot(target?: ScreenshotTarget, opts: ScreenshotOptions = {}): Promise<Buffer> {
    let png: Buffer;
    if (target === undefined) {
      png = await this.host.provider.screenshot();
    } else if (isFullPage(target)) {
      this.requireRunning('screenshot(fullPage)');
      const container = target.fullPage === true ? undefined : toMatcher(target.fullPage);
      png = await this.wrapScreenshot(() => fullPageScreenshot(this.screenshotHost(), container));
    } else {
      this.requireRunning('screenshot(element)');
      const element = target;
      const rect = await this.host.elementRect(element);
      const width = (await this.host.deviceInfo()).window.width;
      png = await this.wrapScreenshot(async () => {
        if (opts.full === true) return fullElementScreenshot(this.screenshotHost(), toMatcher(element), rect);
        return cropToRect(await this.host.provider.screenshot(), rect, width);
      });
    }
    if (opts.name !== undefined) await this.host.saveArtifact(opts.name, png, 'image/png', '.png');
    return png;
  }

  private async wrapScreenshot(fn: () => Promise<Buffer>): Promise<Buffer> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof QuiescoError) throw e;
      throw new QuiescoError('DEVICE_ERROR', `screenshot failed: ${(e as Error).message}`);
    }
  }

  private screenshotHost(): ScreenshotHost {
    return {
      screenshot: () => this.host.provider.screenshot(),
      windowWidth: async () => (await this.host.deviceInfo()).window.width,
      scrollView: (m, to, indicators) => this.host.scrollView(m, to, indicators),
    };
  }

  /** Make host `port` reachable from the device as localhost:`port` (Android); a no-op where the device shares the host's network. */
  async reversePort(port: number): Promise<void> {
    checkPort(port);
    await this.host.provider.reversePort?.(port);
  }

  async unreversePort(port: number): Promise<void> {
    checkPort(port);
    await this.host.provider.unreversePort?.(port);
  }

  // ---- device state (Phase 6.6); each change is undone before the next scenario ----

  /** Rotate the app. Resolves once the app's window has the new shape and the app is idle. */
  async setOrientation(orientation: Orientation): Promise<void> {
    if (orientation !== 'portrait' && orientation !== 'landscape') throw new RangeError(`orientation must be 'portrait' or 'landscape', got ${String(orientation)}`);
    const p = this.provider('setOrientation');
    this.requireRunning('setOrientation');
    if (this.shapeBeforeRotation === null) {
      const w = (await this.host.deviceInfo(5_000)).window;
      this.shapeBeforeRotation = w.width > w.height ? 'landscape' : 'portrait';
    }
    await p.setOrientation(orientation, this.inApp);
    await this.waitForApp(
      (i) => (orientation === 'landscape' ? i.window.width > i.window.height : i.window.height >= i.window.width),
      (i) => `the app's window is still ${i.window.width}×${i.window.height}: does the app lock its orientation? (app.json "orientation": "default")`,
    );
  }

  /** Simulated GPS position. */
  async setLocation(latitude: number, longitude: number): Promise<void> {
    if (!(Math.abs(latitude) <= 90) || !(Math.abs(longitude) <= 180)) throw new RangeError(`invalid location ${latitude}, ${longitude}`);
    await this.provider('setLocation').setLocation({ latitude, longitude });
  }

  /**
   * Grant or revoke a permission while the app runs. Where the system kills the app on revoke
   * (Android), the app is started again (data kept) before this resolves (HU 2026-11-09).
   */
  async setPermission(permission: Permission, state: PermissionState): Promise<void> {
    if (state !== 'grant' && state !== 'revoke' && state !== 'reset') throw new RangeError(`state must be 'grant', 'revoke' or 'reset', got ${String(state)}`);
    const change =
      state === 'reset' ? await this.provider('resetPermission').resetPermission(permission) : await this.provider('setPermission').setPermission(permission, state === 'grant');
    this.permissionChanges.add(permission);
    await this.afterChange(change, `setPermission(${permission}, ${state})`);
  }

  /** Light / dark mode. The app must follow the system (app.json "userInterfaceStyle": "automatic"). */
  async setAppearance(scheme: ColorScheme): Promise<void> {
    if (scheme !== 'light' && scheme !== 'dark') throw new RangeError(`scheme must be 'light' or 'dark', got ${String(scheme)}`);
    this.requireRunning('setAppearance');
    await this.provider('setAppearance').setAppearance(scheme);
    await this.waitForApp(
      (i) => i.colorScheme === undefined || i.colorScheme === scheme,
      (i) => `the app still reports colorScheme ${String(i.colorScheme)}: does it force one? (app.json "userInterfaceStyle": "automatic")`,
    );
  }

  /**
   * System text size. iOS uses the nearest Dynamic Type size and applies it live; Android starts the app
   * again (data kept), as it would recreate the activity. Resolves with the scale applied.
   */
  async setFontScale(scale: number): Promise<number> {
    if (!(scale >= 0.5 && scale <= 4)) throw new RangeError(`font scale must be between 0.5 and 4, got ${scale}`);
    this.requireRunning('setFontScale');
    const { scale: applied, ...change } = await this.provider('setFontScale').setFontScale(scale);
    await this.afterChange(change, 'setFontScale');
    await this.waitForApp(
      (i) => i.fontScale === undefined || Math.abs(i.fontScale - applied) < 0.01,
      (i) => `the app still reports font scale ${String(i.fontScale)} (expected ${applied})`,
    );
    return applied;
  }

  /**
   * The app's language and region (BCP 47, e.g. `ja-JP`); `null` for the device default. The app is
   * started again with it (data kept): iOS and the web apply a locale at launch, and Android recreates
   * the activity, which the JS app does not survive cleanly.
   */
  async setLocale(locale: string | null): Promise<void> {
    if (locale !== null && !/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(locale)) throw new RangeError(`locale must be a BCP 47 tag like 'ja-JP', got ${locale}`);
    const change = await this.provider('setLocale').setLocale(locale);
    await this.afterChange(change, 'setLocale');
    if (locale === null) return;
    const lang = (locale.split('-')[0] as string).toLowerCase();
    const sameLang = (l: string | undefined) => l !== undefined && l.toLowerCase().split(/[-_]/)[0] === lang;
    // The app follows the new language when its preferred languages (iOS AppleLanguages, what
    // expo-localization reads) or its JS engine's locale have it; an app localized in JS only does not need
    // CFBundleLocalizations (issue #53).
    const info = await this.waitForApp(
      (i) => i.locale === undefined || sameLang(i.locale) || sameLang(i.preferredLanguages?.[0]),
      (i) => `the app still uses locale ${String(i.locale)}${i.preferredLanguages !== undefined ? ` (preferred languages: ${i.preferredLanguages.join(', ')})` : ''}: does it support ${locale}? (iOS: CFBundleLocalizations in Info.plist, expo.ios.infoPlist)`,
    );
    if (info.locale !== undefined && !sameLang(info.locale)) {
      this.host.logger.warn(
        `setLocale('${locale}'): the app's preferred language is ${String(info.preferredLanguages?.[0])}, but iOS resolved its bundle to ${info.locale}: Intl and the app's native strings stay in that language. Add the language to CFBundleLocalizations (expo.ios.infoPlist) if the app relies on them.`,
      );
    }
  }

  /** Shake the device (iOS: Simulator's Device > Shake; Android emulator: accelerometer pushes). Waits for idle after. */
  async shake(): Promise<void> {
    const p = this.host.provider;
    if (p.shake === undefined) throw notSupported('shake', p.platform, SYSTEM_HINT.web);
    this.requireRunning('shake');
    await p.shake();
    await this.host.waitForIdle();
  }

  /**
   * Deliver a notification (Phase 6.7). iOS: a simulated remote push (`simctl push`); the app's push
   * library sees it ("received" while the app is in front; shown by the system only when the app may
   * show notifications). Android: posted as the app (an emulator has no push service), without the push
   * library's callbacks. Also while the app is in the background.
   */
  async sendNotification(n: NotificationSpec): Promise<void> {
    if (typeof n !== 'object' || n === null || typeof n.title !== 'string' || n.title === '') throw new TypeError('sendNotification({ title }) needs a non-empty title');
    if (n.body !== undefined && typeof n.body !== 'string') throw new TypeError('sendNotification: body must be a string');
    for (const [k, v] of Object.entries(n.data ?? {})) if (typeof v !== 'string') throw new TypeError(`sendNotification: data.${k} must be a string`);
    const p = this.host.provider;
    if (p.sendNotification === undefined) throw notSupported('sendNotification', p.platform, SYSTEM_HINT.web);
    await p.sendNotification(n, this.inApp);
  }

  /**
   * Tap the notification titled `title` in the system's notification list, like a user opening it from the
   * background; resolves when the app is in front and idle. Waits up to `timeoutMs` (default 10 s) for the
   * notification to be posted.
   */
  async openNotification(title: string, opts: OpenNotificationOptions = {}): Promise<void> {
    if (typeof title !== 'string' || title === '') throw new TypeError('openNotification(title) needs a non-empty title');
    const timeoutMs = opts.timeoutMs ?? SYSTEM_WAIT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new TypeError('openNotification: timeoutMs must be a positive number');
    const p = this.host.provider;
    if (p.openNotification === undefined) throw notSupported('openNotification', p.platform, NOTIFICATION_HINT[p.platform]);
    if (this.host.appState === 'terminated') throw notRunning('openNotification');
    await p.openNotification(title, timeoutMs);
    this.host.appState = 'running';
    await this.waitForAppState((s) => s === 'active', true).catch((e: unknown) => {
      // Still in the background: the next scenario's reset brings it back instead of waiting on a
      // suspended app (issue #68).
      this.host.appState = 'background';
      throw e;
    });
    await this.host.reapplyConfig();
    await this.host.waitForIdle();
  }

  /** Delete keychain items. iOS resets the whole simulator's keychain; Android has none (use relaunch({ clearData: true })). */
  async clearKeychain(): Promise<void> {
    const p = this.host.provider;
    if (p.clearKeychain === undefined) {
      throw notSupported('clearKeychain', p.platform, p.platform === 'android' ? 'Android has no keychain: relaunch({ clearData: true }) deletes the app\'s data, Keystore keys included' : SYSTEM_HINT.web);
    }
    await p.clearKeychain();
  }

  private async biometric(match: boolean): Promise<void> {
    const p = this.host.provider;
    const action = match ? 'biometrics.match' : 'biometrics.fail';
    if (p.presentBiometric === undefined) throw notSupported(action, p.platform, SYSTEM_HINT.web);
    this.requireRunning(action);
    await p.presentBiometric(match);
  }

  /**
   * Override the status bar (clock, battery, signal) for clean screenshots; undone before the next
   * scenario. The web has no status bar: nothing to do there.
   */
  async setStatusBar(opts: StatusBarOptions): Promise<void> {
    checkStatusBar(opts);
    await this.provider('setStatusBar').setStatusBar(opts);
  }

  /** Back to the real status bar. */
  async resetStatusBar(): Promise<void> {
    await this.provider('resetStatusBar').resetStatusBar();
  }

  /**
   * Offline / online (HU 2026-11-09). On every platform the app's new fetch / XMLHttpRequest / WebSocket
   * connections fail while offline (Quiesco's own connection keeps working); Android also turns Wi-Fi and
   * mobile data off and the web reports `navigator.onLine === false`, so NetInfo and `offline` events see
   * it there. The iOS simulator has no network switch: NetInfo keeps reporting the Mac's network. Lasts
   * across relaunches until online or the next scenario.
   */
  async setNetwork(state: NetworkState): Promise<void> {
    if (state !== 'offline' && state !== 'online') throw new RangeError(`state must be 'offline' or 'online', got ${String(state)}`);
    const offline = state === 'offline';
    // Online: the device first, so the app's first new request finds a network.
    if (offline) await this.host.setOffline(true);
    await this.host.provider.setNetwork?.(offline);
    if (!offline) await this.host.setOffline(false);
    this.offline = offline;
  }

  /**
   * Undo this scenario's device-state changes (called by the session before each scenario, and at the
   * end without starting the app again).
   */
  async resetDeviceState(configured: readonly Permission[], opts: { relaunch?: boolean } = {}): Promise<void> {
    const p = this.host.provider;
    let relaunch = false;
    for (const perm of this.permissionChanges) {
      const change = await p.setPermission?.(perm, configured.includes(perm)).catch(() => undefined);
      relaunch ||= change?.relaunch === true;
    }
    this.permissionChanges.clear();
    if (this.clipboardSet) {
      this.clipboardSet = false;
      if (this.host.appState === 'running') await p.setClipboard?.('', this.inApp).catch(() => undefined);
    }
    if (p.resetDeviceState !== undefined) {
      const change = await p.resetDeviceState(this.inApp);
      relaunch ||= change.relaunch;
    }
    const shape = this.shapeBeforeRotation;
    this.shapeBeforeRotation = null;
    if (shape !== null && !relaunch && this.host.appState === 'running') {
      // The provider rotated the app back above; let the rotation finish before the scenario starts.
      await this.waitForApp(
        (i) => (shape === 'landscape' ? i.window.width > i.window.height : i.window.height >= i.window.width),
        (i) => `the app's window is still ${i.window.width}×${i.window.height} after rotating it back to ${shape}`,
      ).catch((e: unknown) => this.host.logger.warn(`restoring the orientation: ${(e as Error).message}`));
    }
    if (this.externalUrlsSet) {
      this.externalUrlsSet = false;
      await this.host.setBlockUrls(null).catch(() => undefined);
    }
    if (this.offline) {
      // The provider brought the device's network back above.
      this.offline = false;
      await this.host.setOffline(false).catch(() => undefined);
    }
    if (relaunch && opts.relaunch !== false && this.host.appState !== 'terminated') await this.relaunch();
  }

  private provider<K extends 'setOrientation' | 'setLocation' | 'setPermission' | 'resetPermission' | 'setAppearance' | 'setFontScale' | 'setLocale' | 'setStatusBar' | 'resetStatusBar'>(method: K): Required<Pick<DeviceProvider, K>> {
    const p = this.host.provider;
    if (p[method] === undefined) throw notSupported(method, p.platform, STATE_HINT[method]?.[p.platform]);
    return p as unknown as Required<Pick<DeviceProvider, K>>;
  }

  /** The app must be started again (or the system killed it): relaunch keeping data. */
  private async afterChange(change: StateChange, what: string): Promise<void> {
    if (change.reinstall === true) {
      this.host.logger.warn(`${what}: only reinstalling the app resets it here; reinstalling (the app's data is deleted)`);
      await this.relaunch({ reinstall: true });
      return;
    }
    if (!change.relaunch || this.host.appState === 'terminated') return;
    this.host.logger.info(`${what}: starting the app again`);
    await this.relaunch();
  }

  /** Wait until the app reports `ok`, then for idle; fail with `why` after SETTLE_MS. */
  /** Poll the app's DeviceInfo until `ok`; the info that passed, once the app is idle. */
  private async waitForApp(ok: (i: DeviceInfo) => boolean, why: (i: DeviceInfo) => string): Promise<DeviceInfo> {
    const deadline = Date.now() + SETTLE_MS;
    let last: DeviceInfo | null = null;
    for (;;) {
      last = await this.host.deviceInfo(Math.max(1000, deadline - Date.now())).catch(() => last);
      if (last !== null && ok(last)) break;
      if (Date.now() >= deadline) throw new QuiescoError('DEVICE_ERROR', last === null ? 'the app did not answer' : why(last));
      await new Promise((r) => setTimeout(r, STATE_POLL_MS));
    }
    await this.host.waitForIdle();
    return last;
  }

  /**
   * `app.openUrl(url)` while the app is in the background (issue #48): the link is opened from outside the
   * app, as a user would from another app; resolves when the app is in front and idle. Called by the
   * Driver; not part of the test API.
   * @internal
   */
  async openUrlInBackground(url: string): Promise<void> {
    const p = this.host.provider;
    if (p.openUrlFromOutside === undefined) throw notSupported('openUrl', p.platform, BACKGROUND_HINT[p.platform]);
    await p.openUrlFromOutside(url);
    this.host.appState = 'running';
    await this.waitForAppState((s) => s === 'active', true);
    await this.host.reapplyConfig();
    await this.host.waitForIdle();
  }

  /** Same as `app.openUrl(url)`. */
  openUrl(url: string): Promise<void> {
    return this.host.openUrl(url);
  }

  /** Same as `app.pressBack()` (Android system back, web history back). */
  pressBack(): Promise<void> {
    return this.host.pressBack();
  }

  private requireRunning(what: string): void {
    if (this.host.appState === 'terminated') throw notRunning(what);
    if (this.host.appState === 'background') {
      throw new QuiescoError('APP_IN_BACKGROUND', `${what}: the app is in the background; call app.device.bringToForeground() first`, { action: what });
    }
  }

  private systemProvider(action: string): Required<Pick<DeviceProvider, 'systemNodes' | 'tapSystemNode'>> {
    const p = this.host.provider;
    if (p.systemNodes === undefined || p.tapSystemNode === undefined) throw notSupported(action, p.platform, SYSTEM_UI_HINT[p.platform]);
    return { systemNodes: (enough) => p.systemNodes!(enough), tapSystemNode: (n) => p.tapSystemNode!(n) };
  }

  /**
   * Before a touch at a point (system.tapAt): on a platform whose system UI animates in (issue #87), until
   * two reads systemUiSettleMs apart show the same system UI, for at most SYSTEM_SETTLE_MAX_MS.
   */
  private async systemUiSettled(point: { x: number; y: number }): Promise<void> {
    const p = this.host.provider;
    const settleMs = p.systemUiSettleMs;
    if (settleMs === undefined || p.systemNodes === undefined) return;
    // The system UI over the point (iOS: SpringBoard's), not an app's element tree.
    const here: SystemNode = { text: '', id: '', bounds: { x1: point.x, y1: point.y, x2: point.x, y2: point.y } };
    const read = p.systemNodeReread === undefined ? () => p.systemNodes!() : p.systemNodeReread(here);
    if (read === null) return;
    await p.prepareSystemUi?.();
    const shape = async () => JSON.stringify((await read()).map((n) => [n.text, n.id, n.bounds]));
    const until = Date.now() + SYSTEM_SETTLE_MAX_MS;
    let before = await shape();
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, settleMs));
      const now = await shape();
      if (now === before) return;
      before = now;
    }
  }

  /**
   * Before a system-level touch, on a platform that loses one sent during an animation (iOS): until the
   * app's native UI is settled. A view controller of the app still being presented (the share sheet, issue
   * #130) is system UI the system's own listing already shows, and UIKit drops a touch during the
   * presentation. Only the agent's `native` tracker, for APP_SETTLE_MAX_MS at most: an app that is busy
   * otherwise (a request, a timer) takes the touch all the same, and often is busy because the system UI is
   * up. After that the touch is made with a warning.
   */
  private async appSettled(action: string): Promise<void> {
    if (this.host.provider.systemUiSettleMs === undefined || this.host.appState !== 'running') return;
    const until = Date.now() + APP_SETTLE_MAX_MS;
    for (;;) {
      let busy: string[];
      try {
        busy = await this.host.nativeSettling();
      } catch (e) {
        this.host.logger.debug(`${action}: cannot tell whether the app's native UI is settled (${(e as Error).message}); touching now`);
        return;
      }
      if (busy.length === 0) return;
      if (Date.now() >= until) {
        this.host.logger.warn(`${action}: the app's native UI was still settling after ${APP_SETTLE_MAX_MS}ms (${busy.join('; ')}); touching all the same, iOS may drop the touch`);
        return;
      }
      await new Promise((r) => setTimeout(r, APP_SETTLE_POLL_MS));
    }
  }

  /**
   * Poll the system UI until a node matches (each listing may take a while: uiautomator dumps take ~2 s).
   * `first`: `pick` takes the first node that passes it, so a listing can stop where one is found.
   */
  private async findSystemNode(action: string, what: string, pick: (nodes: SystemNode[]) => SystemNode | undefined, opts: SystemWaitOptions, first?: (node: SystemNode) => boolean): Promise<SystemNode> {
    const p = this.systemProvider(action);
    const timeoutMs = opts.timeoutMs ?? SYSTEM_WAIT_MS;
    // Not counted: starting the system UI runner (issue #64).
    await this.host.provider.prepareSystemUi?.();
    const deadline = Date.now() + timeoutMs;
    const settleMs = this.host.provider.systemUiSettleMs;
    for (;;) {
      let nodes = await p.systemNodes(first === undefined ? undefined : (read) => read.some(first));
      const node = pick(nodes);
      if (node !== undefined && settleMs === undefined) return node;
      if (node !== undefined) {
        // Still animating in, a touch is lost (issue #87): only once two reads agree on where it is. One
        // that keeps moving until the deadline is acted on all the same.
        const provider = this.host.provider;
        const reread = provider.systemNodeReread === undefined ? () => p.systemNodes() : provider.systemNodeReread(node);
        if (reread === null) return node;
        await new Promise((r) => setTimeout(r, settleMs));
        nodes = await reread();
        const again = pick(nodes);
        if (again !== undefined && (sameBounds(again, node) || Date.now() >= deadline)) return again;
        this.host.logger.debug(`${action}: ${what} is still moving (${JSON.stringify(node.bounds)} → ${JSON.stringify(again?.bounds ?? null)}); looking again`);
        continue;
      }
      if (Date.now() >= deadline) {
        const seen = seenTexts(nodes);
        throw new QuiescoError('ELEMENT_NOT_FOUND', `${action}: no system UI matching ${what} within ${timeoutMs}ms (on screen outside the app: ${seen.map((t) => JSON.stringify(t)).join(', ') || 'nothing'})`, {
          action,
          seen,
        });
      }
      await new Promise((r) => setTimeout(r, STATE_POLL_MS));
    }
  }

  private async answerPermission(allow: boolean, opts: SystemWaitOptions): Promise<void> {
    const action = allow ? 'system.allowPermission' : 'system.denyPermission';
    const p = this.host.provider;
    const ids = (allow ? p.permissionDialog?.allow : p.permissionDialog?.deny) ?? [];
    if (ids.length === 0) throw notSupported(action, p.platform, SYSTEM_UI_HINT[p.platform]);
    const rank = (n: SystemNode) => ids.indexOf(n.id);
    // Several may be on screen (location: "while using the app" and "only this time"): the preferred one.
    const node = await this.findSystemNode(action, `the permission dialog's ${allow ? 'allow' : 'deny'} button (${ids.join(' / ')})`, (nodes) => nodes.filter((n) => rank(n) >= 0).sort((a, b) => rank(a) - rank(b))[0], opts);
    await this.appSettled(action);
    await this.systemProvider(action).tapSystemNode(node);
    if (this.host.appState !== 'running') return;
    await this.waitForAppState((s) => s === 'active', true);
    await this.host.waitForIdle();
  }

  private async waitForAppState(ok: (s: DeviceInfo['appState']) => boolean, required: boolean): Promise<void> {
    const deadline = Date.now() + STATE_WAIT_MS;
    let last: string = 'no answer';
    while (Date.now() < deadline) {
      const info = await this.host.deviceInfo(Math.max(500, deadline - Date.now())).catch((e: unknown) => {
        last = (e as Error).message;
        return null;
      });
      if (info !== null) {
        last = info.appState;
        if (ok(info.appState) || info.appState === 'unknown') return;
      }
      await new Promise((r) => setTimeout(r, STATE_POLL_MS));
    }
    if (required) throw new QuiescoError('DEVICE_ERROR', `the app did not become active within ${STATE_WAIT_MS}ms (AppState: ${last})`);
  }
}

const SYSTEM_HINT = { web: 'browsers have no such device feature; tag the scenario @native' } as const;

const NOTIFICATION_HINT: Record<DeviceProvider['platform'], string> = {
  ios: '',
  android: '',
  web: SYSTEM_HINT.web,
};

const SYSTEM_UI_HINT: Record<DeviceProvider['platform'], string> = {
  ios: '',
  android: '',
  web: "a browser's permission prompts are not part of the page: set them with app.device.setPermission",
};

const STATE_HINT: Partial<Record<string, Partial<Record<DeviceProvider['platform'], string>>>> = {
  setFontScale: { web: 'browsers have no system text size' },
};

const BACKGROUND_HINT: Record<DeviceProvider['platform'], string> = {
  ios: '',
  android: '',
  web: 'a browser page driven by Playwright stays visible (no real background state, findings 6.5); tag the scenario @ios / @android',
};

function isFullPage(t: MatcherInput | { fullPage: true | MatcherInput }): t is { fullPage: true | MatcherInput } {
  return typeof t === 'object' && t !== null && !isRegExp(t) && Object.prototype.hasOwnProperty.call(t, 'fullPage');
}

function notSupported(action: string, platform: string, hint?: string): QuiescoError {
  return new QuiescoError('ACTION_NOT_SUPPORTED', `${action} is not supported on ${platform}${hint !== undefined && hint !== '' ? `: ${hint}` : ''}`, {
    action,
    platform,
    ...(hint !== undefined && hint !== '' ? { hint } : {}),
  });
}

function notRunning(what: string): QuiescoError {
  return new QuiescoError('APP_NOT_RUNNING', `${what}: the app is not running (terminated or uninstalled by the test); call app.device.relaunch() first`, { action: what });
}

function checkStatusBar(o: StatusBarOptions): void {
  if (typeof o !== 'object' || o === null) throw new TypeError('setStatusBar(options) needs an object');
  const known = ['time', 'batteryLevel', 'charging', 'wifiBars', 'cellularBars', 'dataNetwork'];
  const unknown = Object.keys(o).filter((k) => !known.includes(k));
  if (unknown.length > 0) throw new RangeError(`setStatusBar: unknown option ${unknown.join(', ')} (${known.join(', ')})`);
  if (Object.keys(o).length === 0) throw new RangeError('setStatusBar needs at least one option');
  if (o.time !== undefined && !/^([01]?\d|2[0-3]):[0-5]\d$/.test(o.time)) throw new RangeError(`setStatusBar: time must be H:MM or HH:MM, got ${o.time}`);
  const int = (v: number | undefined, max: number, name: string): void => {
    if (v !== undefined && !(Number.isInteger(v) && v >= 0 && v <= max)) throw new RangeError(`setStatusBar: ${name} must be an integer 0-${max}, got ${v}`);
  };
  int(o.batteryLevel, 100, 'batteryLevel');
  int(o.wifiBars, 3, 'wifiBars');
  int(o.cellularBars, 4, 'cellularBars');
  if (o.charging !== undefined && typeof o.charging !== 'boolean') throw new RangeError('setStatusBar: charging must be a boolean');
  if (o.dataNetwork !== undefined && !['wifi', '3g', '4g', 'lte', '5g', 'hide'].includes(o.dataNetwork)) {
    throw new RangeError(`setStatusBar: dataNetwork must be wifi, 3g, 4g, lte, 5g or hide, got ${String(o.dataNetwork)}`);
  }
}

function checkPort(port: number): void {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new RangeError(`port must be an integer 1-65535, got ${port}`);
}
