/**
 * Runner-agnostic session API (requirements.md §6.10 "运行器无关"). A runner adapter maps its lifecycle
 * onto it: createSession (BeforeAll) → beforeScenario (Before) → collectEvidence (After, on failure)
 * → dispose (AfterAll). Nothing here knows about Cucumber.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import type { AgentConfig, AgentMethods, BundleInfo, Platform, ResultOf, TrackerState, TreeNode } from '@quiesco/protocol';

import type { QuiescoConfig } from './config.js';
import { DEFAULT_CONNECT_TIMEOUT_MS, ignoredAppErrors, serverPort, toAgentConfig } from './config.js';
import { AndroidProvider } from './devices/android.js';
import { IosProvider } from './devices/ios.js';
import { SERIAL_WORKER } from './devices/provider.js';
import type { DeviceProvider, LaunchParams, LaunchUrlHandling, WorkerInfo } from './devices/provider.js';
import { DeviceApi } from './device.js';
import type { AppRunState, DeviceHost } from './device.js';
import { Artifacts } from './artifacts.js';
import { REUSED_DEV_SERVER_ENV, describeBundle, metroConfigUsesQuiesco, staleBundleWarning, unknownBundleWarning } from './bundle-check.js';
import type { BundleContext } from './bundle-check.js';
import { HOST_VERSION, agentVersionMismatch } from './version.js';
import type { Attachment, ScenarioArtifacts } from './artifacts.js';
import { Driver } from './driver.js';
import { failureRects, highlight } from './screenshots.js';
import { checkLaunchArgs, encodeLaunchArgs } from './launch-args.js';
import type { LaunchArgs } from './launch-args.js';
import { SyncApi } from './sync-api.js';
import { QuiescoError } from './errors.js';
import type { Logger } from './logger.js';
import { consoleLogger } from './logger.js';
import type { AgentConnection } from './server/ws-server.js';
import { QuiescoServer } from './server/ws-server.js';
import { tagNames } from './tags.js';
import { NOT_COUNTED_NOTE } from './timeline.js';

/** The session's first launch waits this many times the default connect timeout. */
export const FIRST_LAUNCH_CONNECT_FACTOR = 3;

/** Errors of the per-scenario reset after which the app is started again instead of failing the scenario. */
/** Issue #74. */
/** The latest calls whose native calls were not waited for, in idle-state.json (issue #94). */
const NOT_COUNTED_IN_EVIDENCE = 10;

export const NATIVE_MODULES_NOT_WRAPPED =
  "sync.trackers: { 'native-module': true }, but the app's build does not wrap native modules, so the tracker counts nothing. Build it with withQuiesco(config, { nativeModules: true }) in metro.config.js (or EXPO_PUBLIC_QUIESCO_NATIVE_MODULES=1) and restart Metro.";

const RESTART_ON: ReadonlySet<string> = new Set(['CONNECT_TIMEOUT', 'AGENT_DISCONNECTED', 'AGENT_TIMEOUT', 'APP_CRASHED']);

/** While waiting for the app to reconnect, how often its process is checked (issue #77). */
const CRASH_POLL_MS = 500;
/** After a call lost its connection, how long to watch for a crash (the process takes a moment to die). */
const CRASH_CHECK_MS = 5_000;

/**
 * How long a launch waits for the app. The session's first launch comes right after installing the app
 * (every session installs `binaryPath`) and maybe a boot: Android verifies and compiles the new APK on
 * that start, which took over 30 s on a busy machine (Phase 6.12, two emulators). A configured timeout
 * always wins.
 */
export function launchConnectTimeout(config: QuiescoConfig, launch: { first: boolean }): number {
  if (config.connectTimeoutMs !== undefined) return config.connectTimeoutMs;
  return launch.first ? FIRST_LAUNCH_CONNECT_FACTOR * DEFAULT_CONNECT_TIMEOUT_MS : DEFAULT_CONNECT_TIMEOUT_MS;
}

export interface SessionOptions {
  config: QuiescoConfig;
  platform: Platform;
  logger?: Logger;
  /** Override the device provider (tests, custom providers). */
  provider?: DeviceProvider;
  /**
   * The parallel test worker this session belongs to (Phase 6.12): its own device, server port
   * (`server.port + index`) and artifacts directory. Default: the only worker.
   */
  worker?: WorkerInfo;
  /** How often the app's process is checked while waiting for it to reconnect (issue #77; tests). Default 500 ms. */
  crashPollMs?: number;
}

export interface Evidence {
  screenshot?: Buffer;
  tree?: TreeNode | null;
  /** The condensed element list and the route (issue #2). */
  elements?: ResultOf<AgentMethods['listElements']>;
  idle?: TrackerState[];
  /** The versions on both sides and where the app's JS comes from (issue #133). */
  environment?: { quiesco: string; agent: string; platform: Platform; nativeModule: boolean; bundle?: BundleInfo };
  /** Why a piece could not be collected. */
  errors: string[];
  /** The app crashed (issue #76): element tree, list and idle state are not collected. */
  crash?: QuiescoError;
}

export interface ScenarioInfo {
  tags?: readonly string[];
  /** The scenario's name: its artifacts directory (Phase 6.9). */
  name?: string;
}

/** Packages providing a platform's DeviceProvider, loaded at runtime (core never imports them statically). */
const PROVIDER_PACKAGES: Partial<Record<Platform, { name: string; install: string }>> = {
  web: { name: '@quiesco/web', install: 'npm i -D @quiesco/web playwright && npx playwright install <browser>' },
};

type ProviderModule = { createWebProvider(options: { app: unknown; device?: unknown; logger: Logger; worker?: WorkerInfo }): DeviceProvider };

export async function createProvider(platform: Platform, config: QuiescoConfig, logger: Logger, worker: WorkerInfo = SERIAL_WORKER): Promise<DeviceProvider> {
  switch (platform) {
    case 'android': {
      const app = config.apps.android;
      if (app === undefined) throw new QuiescoError('CONFIG_ERROR', 'apps.android is missing in quiesco.config');
      return new AndroidProvider({ app, ...(config.devices?.android !== undefined ? { device: config.devices.android } : {}), logger, worker });
    }
    case 'web': {
      const app = config.apps.web;
      if (app === undefined) throw new QuiescoError('CONFIG_ERROR', 'apps.web is missing in quiesco.config');
      const pkg = PROVIDER_PACKAGES.web as { name: string; install: string };
      let mod: ProviderModule;
      try {
        // A variable specifier: the web provider (and Playwright) stay optional for native-only projects.
        const specifier: string = pkg.name;
        mod = (await import(specifier)) as ProviderModule;
      } catch (e) {
        throw new QuiescoError('CONFIG_ERROR', `Testing on the web needs ${pkg.name} (${(e as Error).message}). Install it: ${pkg.install.replace('<browser>', config.devices?.web?.browser ?? 'chromium')}`);
      }
      return mod.createWebProvider({ app, ...(config.devices?.web !== undefined ? { device: config.devices.web } : {}), logger, worker });
    }
    case 'ios': {
      const app = config.apps.ios;
      if (app === undefined) throw new QuiescoError('CONFIG_ERROR', 'apps.ios is missing in quiesco.config');
      return new IosProvider({ app, ...(config.devices?.ios !== undefined ? { device: config.devices.ios } : {}), logger, worker });
    }
  }
}

export class Session {
  readonly driver: Driver;
  readonly device: DeviceApi;
  /** Per-scenario video, logs, timeline and saved screenshots (Phase 6.9). */
  readonly artifacts: Artifacts;
  readonly sync: SyncApi;
  private connection: AgentConnection | null = null;
  /** What the test did to the app (Phase 6.5); element calls need `running`. */
  private appState: AppRunState = 'running';
  /** `app.device.setNetwork('offline')`: merged into every agent config sent (Phase 6.6). */
  private offline = false;
  /** The URLs the app asked the system to open this scenario (`app.device.openedUrls()`). */
  private openedUrls: string[] = [];
  /** The URL a native app last opened without `setExternalUrls('block')`: it has probably left the foreground. */
  private leftFor: string | null = null;
  /** `app.device.setExternalUrls()` this scenario; null: as the config says. */
  private blockUrls: boolean | null = null;
  private readonly defaultArgs: LaunchArgs;

  /** The platform under test (issue #22). */
  get platform(): Platform {
    return this.provider.platform;
  }

  private constructor(
    readonly config: QuiescoConfig,
    readonly provider: DeviceProvider,
    readonly server: QuiescoServer,
    readonly launchParams: LaunchParams,
    private readonly logger: Logger,
    readonly worker: WorkerInfo = SERIAL_WORKER,
    private readonly crashPollMs = CRASH_POLL_MS,
  ) {
    this.defaultArgs = config.launchArgs === undefined ? {} : checkLaunchArgs(config.launchArgs, 'config launchArgs');
    this.artifacts = new Artifacts({ ...(config.artifacts !== undefined ? { config: config.artifacts } : {}), provider, logger, worker });
    this.driver = new Driver({
      timeline: this.artifacts.timeline,
      provider,
      connection: () => this.currentConnection(),
      explainDisconnect: (e) => this.explainDisconnect(e),
      explainTimeout: (e) => this.explainTimeout(e),
      defaultTimeoutMs: toAgentConfig(config).sync.timeoutMs,
      ...(config.actions?.mode !== undefined ? { mode: config.actions.mode } : {}),
      ignoreAppErrors: ignoredAppErrors(config),
      logger,
      appState: () => this.appState,
    });
    const baseAgentConfig = server.agentConfig;
    this.sync = new SyncApi({
      base: () => baseAgentConfig,
      apply: (c) => this.applyAgentConfig(c),
    });
    this.device = new DeviceApi(this.deviceHost());
    this.driver.setLifecycle(this.device, this.sync);
  }

  /** Start the server, boot the device, install and launch the app, and wait until the agent connects. */
  static async create(options: SessionOptions): Promise<Session> {
    const logger = options.logger ?? consoleLogger;
    const { config } = options;
    const worker = options.worker ?? SERIAL_WORKER;
    // The provider first: the agent config carries its gesture thresholds.
    const provider: DeviceProvider = options.provider ?? (await createProvider(options.platform, config, logger, worker));
    const server = new QuiescoServer({
      port: serverPort(config, worker.index),
      agentConfig: toAgentConfig(config, provider.gestureSlop, worker.index),
      logger,
      ...(config.server?.host !== undefined ? { host: config.server.host } : {}),
    });
    const port = await server.start();
    const sessionId = randomUUID();
    // JS-only builds cannot read launch parameters and say `sessionId: null`; accept them for this session.
    server.expectSession(sessionId, { acceptAnonymous: true });
    const session = new Session(config, provider, server, { port, sessionId }, logger, worker, options.crashPollMs);
    try {
      await provider.boot();
      await provider.install();
      if (config.permissions !== undefined && config.permissions.length > 0) await provider.grantPermissions(config.permissions);
      await session.launch();
      provider.warmUp?.();
    } catch (e) {
      await session.dispose().catch(() => undefined);
      throw e;
    }
    return session;
  }

  /**
   * Before each scenario: undo the previous scenario's `app.sync.*` and device-state changes, bring a backgrounded app
   * back / start a terminated one, then soft reset — or terminate + relaunch for `@hard-reset` (or
   * `reset.default: 'hard'`), or nothing more for `reset.default: 'none'` (the test resets the app itself).
   */
  async beforeScenario(info: ScenarioInfo = {}): Promise<void> {
    if (this.crash !== null) {
      // Issue #77: the app crashed in the previous scenario; no point waiting for it to reconnect.
      this.logger.warn(`the app crashed in the previous scenario; starting it again`);
      await this.provider.terminate().catch(() => undefined);
      this.appState = 'terminated';
      await this.launch({}, { recovering: true });
      this.appState = 'running';
    }
    try {
      await this.resetForScenario(info);
    } catch (e) {
      // The app went away during the previous scenario (or this reset) and did not come back in time, or
      // dropped the reset request:
      // start it again rather than failing every scenario that follows on the same lost connection
      // (Phase 6.12: a font-scale relaunch on a busy machine took over 30 s, then 9 scenarios failed).
      // AGENT_TIMEOUT: still connected but not answering, e.g. left suspended in the background when the
      // previous scenario's notification tap did not bring it back (batch D 2026-11-13).
      if (!(e instanceof QuiescoError) || !RESTART_ON.has(e.errorName)) throw e;
      this.logger.warn(`the app is gone or not answering (${e.message.split('\n')[0]}); starting it again for this scenario`);
      await this.provider.terminate().catch(() => undefined);
      this.appState = 'terminated';
      await this.launch({}, { recovering: true });
      this.appState = 'running';
    }
  }

  private async resetForScenario(info: ScenarioInfo): Promise<void> {
    this.openedUrls = [];
    this.leftFor = null;
    await this.sync.reset();
    await this.device.resetDeviceState(this.config.permissions ?? []);
    const mode = this.config.reset?.default ?? 'soft';
    const hard = info.tags?.includes(tagNames(this.config.tags).hardReset) === true || mode === 'hard';
    if (hard || this.appState === 'terminated') {
      await this.provider.terminate();
      this.appState = 'terminated';
      await this.launch();
      this.appState = 'running';
    } else {
      if (this.appState === 'background') await this.device.bringToForeground();
      // Not brought back: the reset goes on as before (and a silent app is started again).
      else await this.device.bringBackIfLeft().catch((e: unknown) => this.logger.warn(`bringing the app back before the reset: ${(e as Error).message}`));
      // 'none': the test's own hooks reset the app (e.g. relaunch({ clearData: true })); a soft reset would be undone.
      if (mode === 'none') return;
      await this.driver.reset();
    }
    await this.expectInitialState();
  }

  /** `reset.expectVisible`: the reset must leave that element visible (issue #9). */
  private async expectInitialState(): Promise<void> {
    const target = this.config.reset?.expectVisible;
    if (target === undefined) return;
    try {
      await this.driver.expectVisible(target);
    } catch (e) {
      // A lost connection is not about the app's state: beforeScenario starts the app again for that.
      if (!(e instanceof QuiescoError) || RESTART_ON.has(e.errorName)) throw e;
      const route = await this.driver.currentRoute();
      const message = `the app is not back in its initial state${route !== null ? ` (current route: ${route})` : ''}: ${e.message} (reset.expectVisible in quiesco.config)`;
      throw new QuiescoError('RESET_FAILED', `Reset failed at expectVisible: ${message}`, { step: 'expectVisible', message });
    }
  }

  /**
   * Start a scenario's artifacts (timeline, video). Call before `beforeScenario` so its reset is in the
   * video; `afterScenario` ends them.
   */
  async startScenario(info: ScenarioInfo = {}): Promise<void> {
    this.driver.lastFailure = null;
    this.driver.clearAppLogErrors();
    await this.artifacts.beginScenario(info.name ?? 'scenario');
  }

  /**
   * End a scenario: on failure the evidence (screenshot with the failed step's elements framed, element
   * tree, idle state), plus video / logs / timeline per the artifacts policy, as attachments.
   */
  async afterScenario(result: { failed: boolean }): Promise<ScenarioArtifacts> {
    const evidence: Attachment[] = [];
    if (result.failed) {
      const ev = await this.collectEvidence();
      if (ev.screenshot !== undefined) evidence.push({ data: ev.screenshot, mediaType: 'image/png', fileName: 'failure.png' });
      if (ev.elements !== undefined) evidence.push({ data: JSON.stringify(ev.elements, null, 2), mediaType: 'application/json', fileName: 'elements.json' });
      if (ev.tree !== undefined) evidence.push({ data: JSON.stringify({ elementTree: ev.tree }, null, 2), mediaType: 'application/json', fileName: 'element-tree.json' });
      if (ev.idle !== undefined) {
        // Issue #94: an action that returned while the app awaited a native call races the test; the failure
        // shows up later. The calls of this scenario that did that, for the native-module tracker being off.
        const notCounted = this.artifacts.timeline.all
          .filter((e) => e.nativeCallsNotCounted !== undefined)
          .slice(-NOT_COUNTED_IN_EVIDENCE)
          .map((e) => ({ call: `${e.method} ${e.label}`.trim(), pending: e.nativeCallsNotCounted }));
        const idle = { idleState: ev.idle, ...(notCounted.length > 0 ? { nativeCallsNotCounted: { note: NOT_COUNTED_NOTE, calls: notCounted } } : {}) };
        evidence.push({ data: JSON.stringify(idle, null, 2), mediaType: 'application/json', fileName: 'idle-state.json' });
      }
      if (ev.environment !== undefined) evidence.push({ data: JSON.stringify(ev.environment, null, 2), mediaType: 'application/json', fileName: 'environment.json' });
      if (ev.errors.length > 0) evidence.push({ data: `Quiesco could not collect: ${ev.errors.join('; ')}`, mediaType: 'text/plain', fileName: 'evidence-errors.txt' });
      if (ev.crash !== undefined) {
        evidence.push({ data: `${ev.crash.message}\n`, mediaType: 'text/plain', fileName: 'crash.txt' });
        const report = ev.crash.data['report'];
        if (typeof report === 'string') {
          const data = await fs.promises.readFile(report).catch(() => null);
          if (data !== null) evidence.push({ data, mediaType: 'text/plain', fileName: path.basename(report) });
        }
      }
      // Issue #31: what the app logged with console.error in this scenario, oldest first.
      const logged = this.driver.appLogErrors;
      if (logged.length > 0) evidence.push({ data: `${logged.join('\n\n')}\n`, mediaType: 'text/plain', fileName: 'app-errors.txt' });
    }
    return this.artifacts.endScenario({ failed: result.failed, evidence });
  }

  /**
   * Best effort: each piece is collected independently, failures are listed in `errors`. After a crash
   * only what does not need the app (issue #77), and the crash.
   */
  async collectEvidence(): Promise<Evidence> {
    const ev: Evidence = { errors: [] };
    const info = this.connection?.info;
    if (info !== undefined) ev.environment = { quiesco: HOST_VERSION, agent: info.agentVersion, platform: info.platform, nativeModule: info.nativeModule, ...(info.bundle !== undefined ? { bundle: info.bundle } : {}) };
    // A lost connection: find out now whether the app crashed, rather than per piece.
    if (this.crash === null && this.connection?.closed === true) await this.currentConnection().catch(() => undefined);
    if (this.crash !== null) {
      ev.crash = this.crash;
      await this.provider.screenshot().then(
        (b) => void (ev.screenshot = b),
        (e: unknown) => ev.errors.push(`screenshot: ${(e as Error).message}`),
      );
      return ev;
    }
    await Promise.all([
      this.provider.screenshot().then(
        async (b) => (ev.screenshot = await this.framed(b)),
        (e: unknown) => ev.errors.push(`screenshot: ${(e as Error).message}`),
      ),
      this.driver.getTree().then(
        (t) => (ev.tree = t),
        (e: unknown) => ev.errors.push(`element tree: ${(e as Error).message}`),
      ),
      this.driver.listElements().then(
        (l) => (ev.elements = l),
        // An agent older than this host does not have it: not worth an error line.
        (e: unknown) => {
          if (!(e instanceof QuiescoError && e.code === -32601)) ev.errors.push(`element list: ${(e as Error).message}`);
        },
      ),
      this.driver.getIdleState().then(
        (s) => (ev.idle = s),
        (e: unknown) => ev.errors.push(`idle state: ${(e as Error).message}`),
      ),
    ]);
    return ev;
  }

  /** The screenshot with the last failed call's elements framed in red (unchanged when it named none). */
  private async framed(png: Buffer): Promise<Buffer> {
    const rects = failureRects(this.driver.lastFailure?.data);
    if (rects.length === 0) return png;
    try {
      const info = await this.driver.request('deviceInfo', {}, 3_000);
      return highlight(png, rects, info.window.width);
    } catch {
      return png;
    }
  }

  async dispose(): Promise<void> {
    await this.artifacts.dispose().catch(() => undefined);
    // Leave the device as it was: undo the last scenario's device-state changes (best effort).
    await this.device.resetDeviceState(this.config.permissions ?? [], { relaunch: false }).catch((e: unknown) =>
      this.logger.warn(`restoring the device state failed: ${(e as Error).message}`),
    );
    // Close the app under test: an e2e build keeps reconnecting to the host port, and on iOS (the
    // simulator shares the Mac's network) it would reach the next run's server as an unknown session.
    if (this.appState !== 'terminated') {
      await this.provider.terminate().catch((e: unknown) => this.logger.debug(`closing the app failed: ${(e as Error).message}`));
      this.appState = 'terminated';
    }
    await this.server.stop();
    await this.provider.shutdown().catch((e: unknown) => this.logger.warn(`device shutdown failed: ${(e as Error).message}`));
  }

  /**
   * Where the app's sources are, for the stale-bundle check: `appDir` (issue #54), else the project root
   * the test runner runs in.
   */
  private get projectRoot(): string {
    return this.config.appDir ?? process.cwd();
  }
  /** Bundles already checked (by build time): a reconnect of the same bundle is not checked again. */
  private readonly checkedBundles = new Set<number>();
  /** The unknown-bundle warning (issue #19) is given once per session, not on every reconnect. */
  private unknownBundleWarned = false;

  private nativeModulesWarned = false;

  /** Issue #74: the config turns the native-module tracker on, but the app's build does not wrap native modules. Once per session. */
  private checkNativeModules(conn: AgentConnection): void {
    if (this.nativeModulesWarned || conn.info.nativeModulesWrapped !== false || this.config.sync?.trackers?.['native-module'] !== true) return;
    this.nativeModulesWarned = true;
    this.logger.warn(NATIVE_MODULES_NOT_WRAPPED);
  }

  /** Issue #3: say when the app's JS bundle cannot have the project's latest changes. Once per bundle. */
  private checkBundle(conn: AgentConnection): void {
    const bundle = conn.info.bundle;
    const reused = process.env[REUSED_DEV_SERVER_ENV];
    const context: BundleContext = { metroConfigUsesQuiesco: metroConfigUsesQuiesco(this.projectRoot), ...(reused !== undefined && reused !== '' ? { reusedDevServer: reused } : {}) };
    this.logger.debug(`app JS: ${describeBundle(bundle, context)}`);
    if (bundle === undefined) {
      const warning = this.unknownBundleWarned ? null : unknownBundleWarning(bundle, context);
      if (warning !== null) {
        this.unknownBundleWarned = true;
        this.logger.warn(warning);
      }
      return;
    }
    if (this.checkedBundles.has(bundle.builtAt)) return;
    this.checkedBundles.add(bundle.builtAt);
    const warning = staleBundleWarning(bundle, this.projectRoot);
    if (warning !== null) this.logger.warn(warning);
  }

  /**
   * The open connection; after a disconnect (web page reload, app restart) waits for the app to come
   * back within the connect timeout.
   */
  private async currentConnection(): Promise<AgentConnection> {
    const c = this.connection;
    if (c !== null && !c.closed) return c;
    const timeoutMs = this.config.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    const conn = await this.waitForApp(timeoutMs, () => `The app disconnected and did not reconnect within ${timeoutMs}ms (did it crash or get closed?)`, c);
    this.adopt(conn);
    return conn;
  }

  /** When the app was last started: crash reports from before then are not about it (issue #76). */
  private launchedAt = Date.now();
  /** The app's process died since it was started (issue #76 / #77); cleared by the next launch. */
  private crash: QuiescoError | null = null;

  /**
   * Wait for the app to (re)connect; fail with APP_CRASHED as soon as its process is gone (issue #77),
   * instead of waiting out the connect timeout.
   */
  private async waitForApp(timeoutMs: number, describeTimeout: () => string, exclude: AgentConnection | null, method?: string): Promise<AgentConnection> {
    if (this.crash !== null) throw this.crash;
    const isRunning = this.provider.isAppRunning?.bind(this.provider);
    if (isRunning === undefined) return this.server.waitForConnection(this.launchParams.sessionId, timeoutMs, describeTimeout, exclude);
    const stop = new AbortController();
    const watch = async (): Promise<never> => {
      for (;;) {
        await new Promise((r) => setTimeout(r, this.crashPollMs));
        if (stop.signal.aborted) throw stop.signal.reason;
        // Unknown (the device did not answer): keep waiting for the reconnect.
        if (!(await isRunning().catch(() => true)) && !stop.signal.aborted) throw await this.crashed(method);
      }
    };
    const watching = watch();
    try {
      return await Promise.race([this.server.waitForConnection(this.launchParams.sessionId, timeoutMs, describeTimeout, exclude, stop.signal), watching]);
    } finally {
      stop.abort(new Error('stopped'));
      watching.catch(() => undefined);
    }
  }

  /** The app's process is gone: an APP_CRASHED error with the crash report's summary (issue #76), kept until the next launch. */
  private async crashed(method?: string): Promise<QuiescoError> {
    if (this.crash !== null) return this.crash;
    const report = (await this.provider.crashReport?.(this.launchedAt).catch(() => null)) ?? null;
    const during = method !== undefined ? ` while handling ${method}` : '';
    const message =
      report === null
        ? `The app crashed${during}: its process is gone (the device kept no crash report)`
        : `The app crashed${during}:\n${report.summary.replace(/^/gm, '  ')}${report.file !== undefined ? `\nCrash report: ${report.file}` : ''}`;
    this.crash = new QuiescoError('APP_CRASHED', message, { ...(method !== undefined ? { method } : {}), ...(report !== null ? { summary: report.summary } : {}), ...(report?.file !== undefined ? { report: report.file } : {}) });
    return this.crash;
  }

  /**
   * A call got no answer after the app opened a URL in another app: the system suspends an app in the
   * background (iOS within seconds), which looks like a blocked JS thread from here. Say so.
   */
  private explainTimeout(e: QuiescoError): QuiescoError {
    if (this.leftFor === null || this.appState !== 'running') return e;
    const hint = `The app opened ${this.leftFor} earlier in this test, so it is probably in the background, where the system suspends it: call app.device.bringToForeground() before using the app again, or keep it in front with app.device.setExternalUrls('block').`;
    return new QuiescoError(e.errorName, `${e.message}\n${hint}`, { ...e.data, openedUrl: this.leftFor }, e.code);
  }

  /** A call lost its connection (issue #76): APP_CRASHED when the app's process dies, else the error as it was. */
  private async explainDisconnect(e: QuiescoError): Promise<QuiescoError> {
    if (this.provider.isAppRunning === undefined) return e;
    const method = typeof e.data['method'] === 'string' ? e.data['method'] : undefined;
    try {
      const conn = await this.waitForApp(Math.min(CRASH_CHECK_MS, this.config.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS), () => '', this.connection, method);
      this.adopt(conn);
      return e;
    } catch (err) {
      return err instanceof QuiescoError && err.errorName === 'APP_CRASHED' ? err : e;
    }
  }

  /**
   * Issue #133: an agent of another version than this host is refused, on every connection: its failures
   * would be reported against the wrong release.
   */
  private checkVersion(conn: AgentConnection): void {
    const agent = conn.info.agentVersion;
    const message = agentVersionMismatch(agent, conn.info.bundle);
    if (message !== null) throw new QuiescoError('VERSION_MISMATCH', message, { host: HOST_VERSION, agent });
  }

  private adopt(conn: AgentConnection): void {
    if (this.connection === conn) return;
    this.checkVersion(conn);
    this.connection = conn;
    this.checkBundle(conn);
    this.checkNativeModules(conn);
    conn.on('log', (l) => this.logger[l.level](`[app] ${l.message}`));
    conn.on('openedUrl', (o) => {
      if (typeof o?.url !== 'string') return;
      this.openedUrls.push(o.url);
      if (o.blocked !== true && this.provider.platform !== 'web') this.leftFor = o.url;
    });
    this.driver.attach(conn);
  }

  /** The session's connection parameters plus this launch's arguments (merged over the config's) and URL. */
  private paramsFor(extra: { args?: LaunchArgs; url?: string }): LaunchParams {
    const args = { ...this.defaultArgs, ...extra.args };
    const out: LaunchParams = { ...this.launchParams };
    if (Object.keys(args).length > 0) {
      out.args = encodeLaunchArgs(args);
      out.argsObject = args;
    }
    if (extra.url !== undefined) out.url = extra.url;
    return out;
  }

  private deviceHost(): DeviceHost {
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- the host object reads live session state
    const session = this;
    return {
      provider: this.provider,
      logger: this.logger,
      permissions: this.config.permissions ?? [],
      get appState() {
        return session.appState;
      },
      set appState(s: AppRunState) {
        session.appState = s;
        session.leftFor = null;
      },
      launch: async (extra) => {
        const urlHandling = await this.launch(extra);
        return { nativeModule: (await this.currentConnection()).info.nativeModule, urlHandling };
      },
      openedUrls: () => [...this.openedUrls],
      deviceInfo: (timeoutMs) => this.driver.request('deviceInfo', {}, timeoutMs),
      suspendInApp: async () => (await this.driver.request('suspend', {}, 3_000)).suspended,
      setOrientationInApp: (orientation) => this.driver.request('setOrientation', { orientation }, 5_000),
      getClipboardInApp: () => this.driver.request('getClipboard', {}, 5_000),
      setClipboardInApp: (text) => this.driver.request('setClipboard', { text }, 5_000),
      nativeCoverInApp: () => this.driver.request('nativeCover', {}, 3_000),
      postNotificationInApp: (n) => this.driver.request('postNotification', { title: n.title, body: n.body ?? '', data: n.data ?? {} }, 5_000),
      setOffline: async (offline) => {
        this.offline = offline;
        await this.applyAgentConfig(this.sync.current());
      },
      setBlockUrls: async (block) => {
        this.blockUrls = block;
        await this.applyAgentConfig(this.sync.current());
      },
      reapplyConfig: () => this.pushAgentConfig(),
      waitForIdle: async () => {
        await this.driver.waitForIdle();
      },
      // A tracker switched off (app.sync) or skipped is not in the list.
      nativeSettling: async () => {
        const native = ((await this.driver.getIdleState()) ?? []).find((t) => t.name === 'native');
        return native === undefined || native.idle ? [] : native.busy.length > 0 ? native.busy : ['native UI settling'];
      },
      elementRect: async (target) => {
        const el = await this.driver.attributes(target);
        if (el.rect === null || el.rect.width <= 0 || el.rect.height <= 0) {
          throw new QuiescoError('DEVICE_ERROR', `cannot take a screenshot of an element without a size (${el.testID ?? el.type})`);
        }
        return el.rect;
      },
      openUrl: (url) => this.driver.openUrl(url),
      pressBack: () => this.driver.pressBack(),
      scrollView: (matcher, to, indicators) =>
        this.driver.request('scrollView', { ...(matcher !== undefined ? { matcher } : {}), ...(to !== undefined ? { to } : {}), ...(indicators !== undefined ? { indicators } : {}) }),
      saveArtifact: (name, data, mediaType, ext) => this.artifacts.save(name, data, mediaType, ext),
    };
  }

  /** `app.sync.*`: the next hello carries `config`; a connected, running app gets it now. */
  private async applyAgentConfig(config: AgentConfig): Promise<void> {
    this.server.agentConfig = {
      ...config,
      ...(this.offline ? { network: { offline: true } } : {}),
      ...(this.blockUrls !== null ? { externalUrls: { block: this.blockUrls } } : {}),
    };
    if (this.appState === 'running') await this.pushAgentConfig();
  }

  private async pushAgentConfig(): Promise<void> {
    const c = this.connection;
    if (c === null || c.closed) return; // the reconnect's hello carries it
    await this.driver.request('configure', { config: this.server.agentConfig });
  }

  private async launch(extra: { args?: LaunchArgs; url?: string } = {}, how: { recovering?: boolean } = {}): Promise<LaunchUrlHandling | void> {
    const previous = this.connection;
    const params = this.paramsFor(extra);
    this.launchedAt = Date.now();
    this.crash = null;
    const urlHandling = await this.provider.launch(params);
    // A start after the app was lost is as slow as the first (Android is still busy compiling it).
    const timeoutMs = launchConnectTimeout(this.config, { first: previous === null || how.recovering === true });
    let conn: AgentConnection;
    try {
      conn = await this.server.waitForConnection(this.launchParams.sessionId, timeoutMs, () => '', previous);
    } catch (e) {
      if (!(e instanceof QuiescoError) || e.errorName !== 'CONNECT_TIMEOUT') throw e;
      const diag = this.provider.diagnose === undefined
        ? []
        : await this.provider.diagnose(params).catch((d: unknown) => [`(diagnostics failed: ${(d as Error).message})`]);
      throw new QuiescoError('CONNECT_TIMEOUT', this.timeoutMessage(timeoutMs, diag), e.data);
    }
    this.adopt(conn);
    return urlHandling;
  }

  private timeoutMessage(timeoutMs: number, extra: string[]): string {
    const { port, sessionId } = this.launchParams;
    const lines = [
      `The app did not connect to ws://localhost:${port} within ${timeoutMs}ms (session ${sessionId}).`,
      'Check:',
      '  - The JS bundle is an e2e build: EXPO_PUBLIC_QUIESCO=1 and metro.config.js wraps the config with withQuiesco().',
      "  - The app entry imports '@quiesco/agent' on its first line and renders <QuiescoRoot>.",
      `  - Without @quiesco/native the app connects to the build-time port (EXPO_PUBLIC_QUIESCO_PORT, default 7357); the host listens on ${port}.`,
      ...extra.map((l) => `  - ${l}`),
    ];
    if (this.server.rejected.length > 0) {
      lines.push('Refused connections:', ...this.server.rejected.map((r) => `  - ${r.reason}`));
    }
    return lines.join('\n');
  }
}

export function createSession(options: SessionOptions): Promise<Session> {
  return Session.create(options);
}
