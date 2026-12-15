import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { Orientation } from '@quiesco/protocol';

import type { QuiescoConfig } from '../src/config';
import type { Permission } from '../src/devices/permissions';
import type { ColorScheme, InAppControls, LaunchParams, NotificationSpec, StateChange, StatusBarOptions, SystemNode } from '../src/devices/provider';
import type { Logger } from '../src/logger';
import { silentLogger } from '../src/logger';
import { Session } from '../src/session';
import { connectAgent } from './helpers/fake-agent';
import type { FakeAgent } from './helpers/fake-agent';
import { FakeProvider } from './helpers/fake-provider';

/** What the app would report; the provider changes it like the real device would. */
interface AppView {
  width: number;
  height: number;
  colorScheme: ColorScheme;
  fontScale: number;
  locale: string;
  /** iOS AppleLanguages as the app reports them. */
  preferredLanguages?: string[];
}

/** Device-state methods recording calls; `honors` = whether the app follows the system (else it locks the setting). */
class StateProvider extends FakeProvider {
  app: AppView = { width: 400, height: 800, colorScheme: 'light', fontScale: 1, locale: 'en-US' };
  honors = true;
  /** iOS app without the language in CFBundleLocalizations (#53): the preferred languages follow, Intl does not. */
  jsOnly = false;
  revokeKills = false;
  locale: string | null = null;
  lagLeft = 0;
  /** The AppState the app reports (deviceInfo). */
  reportedAppState: 'active' | 'background' = 'active';
  constructor(onLaunch: (p: LaunchParams) => void) {
    super(onLaunch);
  }
  override async launch(p: LaunchParams) {
    if (this.locale !== null && this.honors) {
      if (this.jsOnly) this.app.preferredLanguages = [this.locale];
      else this.app.locale = this.locale;
    }
    await super.launch(p);
  }
  override async terminate(opts: { keepData?: boolean } = {}) {
    this.calls.push(opts.keepData === true ? 'terminate:keep' : 'terminate');
  }
  async setOrientation(o: Orientation, app: InAppControls) {
    this.calls.push(`orientation:${o}:${(await app.setOrientation(o)).supported}`);
    if (this.honors) [this.app.width, this.app.height] = o === 'landscape' ? [800, 400] : [400, 800];
  }
  async setLocation(l: { latitude: number; longitude: number }) {
    this.calls.push(`location:${l.latitude},${l.longitude}`);
  }
  async setPermission(perm: Permission, grant: boolean): Promise<StateChange> {
    this.calls.push(`${grant ? 'grant' : 'revoke'}:${perm}`);
    return { relaunch: !grant && this.revokeKills };
  }
  resetReinstalls = false;
  async resetPermission(perm: Permission): Promise<StateChange> {
    this.calls.push(`reset:${perm}`);
    return this.resetReinstalls ? { relaunch: true, reinstall: true } : { relaunch: false };
  }
  async setAppearance(s: ColorScheme) {
    this.calls.push(`appearance:${s}`);
    if (this.honors) this.app.colorScheme = s;
  }
  fontRelaunch = false;
  async setFontScale(n: number) {
    this.calls.push(`font:${n}`);
    this.app.fontScale = n;
    return { scale: n, relaunch: this.fontRelaunch };
  }
  async setLocale(l: string | null): Promise<StateChange> {
    this.calls.push(`locale:${String(l)}`);
    this.locale = l;
    return { relaunch: true };
  }
  async setStatusBar(o: StatusBarOptions) {
    this.calls.push(`statusBar:${JSON.stringify(o)}`);
  }
  async resetStatusBar() {
    this.calls.push('statusBar:clear');
  }
  async setNetwork(offline: boolean) {
    this.calls.push(`network:${offline ? 'offline' : 'online'}`);
  }
  async setClipboard(text: string, app: InAppControls) {
    this.calls.push(`clipboard:${text}:${(await app.setClipboard(text)).supported}`);
  }
  async getClipboard(app: InAppControls) {
    return (await app.getClipboard()).text ?? '';
  }
  enrollLeavesApp = false;
  async setBiometricEnrollment(enrolled: boolean) {
    this.calls.push(`enroll:${enrolled}`);
    return { leftApp: this.enrollLeavesApp };
  }
  async bringToForeground() {
    this.calls.push('foreground');
  }
  async presentBiometric(match: boolean) {
    this.calls.push(match ? 'biometric:match' : 'biometric:fail');
  }
  async shake() {
    this.calls.push('shake');
  }
  async clearKeychain() {
    this.calls.push('keychain');
  }
  async sendNotification(n: NotificationSpec, app: InAppControls) {
    this.calls.push(`notify:${n.title}:${(await app.postNotification(n)).enabled}`);
  }
  async openNotification(title: string, timeoutMs: number) {
    this.calls.push(`open:${title}:${timeoutMs}`);
  }
  async openUrlFromOutside(url: string) {
    this.calls.push(`openUrlFromOutside:${url}`);
  }
  /** What the agent's `native` tracker is busy with on each getIdleState (then idle). */
  nativeBusy: string[][] = [];
  /** What systemNodes() returns on each call (the last one repeats). */
  screens: SystemNode[][] = [[]];
  async systemNodes() {
    this.calls.push('systemNodes');
    return this.screens.length > 1 ? this.screens.shift()! : this.screens[0]!;
  }
  async tapSystemNode(n: SystemNode) {
    this.calls.push(`systemTap:${n.id || n.text}`);
  }
  async typeSystemNode(n: SystemNode, text: string) {
    this.calls.push(`systemType:${n.id || n.text}:${text}`);
  }
  async tapSystemPoint(x: number, y: number) {
    this.calls.push(`systemTapAt:${x},${y}`);
  }
  readonly permissionDialog = { allow: ['p:id/allow', 'p:id/allow_foreground'], deny: ['p:id/deny', 'p:id/deny_dont_ask'] };
  /** deviceInfo answers before the window takes its reset shape (a rotation still running). */
  resetLag = 0;
  async resetDeviceState(): Promise<StateChange> {
    this.calls.push('reset');
    const relaunch = this.locale !== null;
    this.locale = null;
    const shape = this.app.width > this.app.height ? { width: 800, height: 400 } : { width: 400, height: 800 };
    this.app = { width: 400, height: 800, colorScheme: 'light', fontScale: 1, locale: 'en-US' };
    if (this.resetLag > 0) {
      this.lagLeft = this.resetLag;
      this.app = { ...this.app, ...shape };
    }
    return { relaunch };
  }
}

let session: Session | null = null;
afterEach(async () => {
  await session?.dispose();
  session = null;
});

async function start(extra: Partial<QuiescoConfig> = {}, logger: Logger = silentLogger) {
  const agents: FakeAgent[] = [];
  let clip = '';
  const provider: StateProvider = new StateProvider((p) =>
    agents.push(
      connectAgent(p.port, {
        sessionId: p.sessionId,
        nativeModule: true,
        handler: (m, p) => {
          if (m === 'deviceInfo' && provider.lagLeft > 0 && --provider.lagLeft === 0) Object.assign(provider.app, { width: 400, height: 800 });
          const a = provider.app;
          if (m === 'deviceInfo') return { window: { width: a.width, height: a.height }, pixelRatio: 2, appState: provider.reportedAppState, colorScheme: a.colorScheme, fontScale: a.fontScale, locale: a.locale, ...(a.preferredLanguages !== undefined ? { preferredLanguages: a.preferredLanguages } : {}) };
          if (m === 'setOrientation') return { supported: true };
          if (m === 'getClipboard') return { supported: true, text: clip };
          if (m === 'postNotification') return { supported: true, enabled: true };
          if (m === 'setClipboard') {
            clip = (p as { text: string }).text;
            return { supported: true };
          }
          if (m === 'reset') return { durationMs: 1 };
          if (m === 'getIdleState') {
            const busy = provider.nativeBusy.shift() ?? [];
            return { trackers: [{ name: 'native', idle: busy.length === 0, busy }] };
          }
          return {};
        },
      }),
    ),
  );
  session = await Session.create({
    config: { apps: { android: { package: 'p' } }, server: { port: 0, host: '127.0.0.1' }, permissions: ['location'], connectTimeoutMs: 2000, ...extra },
    platform: 'android',
    provider,
    logger,
  });
  provider.calls.length = 0;
  return { provider, agents, device: session.driver.device };
}

const methods = (a: FakeAgent | undefined) => a?.requests.map((r) => r.method) ?? [];

describe('app.device state (Phase 6.6)', () => {
  it('setOrientation rotates (through the app where the provider needs it) and waits for the window and idle', async () => {
    const { provider, agents, device } = await start();
    await device.setOrientation('landscape');
    expect(provider.calls).toEqual(['orientation:landscape:true']);
    // The shape before the first rotation is noted (the next scenario's reset waits for it).
    expect(methods(agents[0])).toEqual(['deviceInfo', 'setOrientation', 'deviceInfo', 'waitForIdle']);
    await expect(device.setOrientation('upside-down' as never)).rejects.toThrow(RangeError);
  });

  it('explains when the app does not follow: locked orientation, forced color scheme, unsupported language', async () => {
    const { provider, device } = await start();
    provider.honors = false;
    await expect(device.setOrientation('landscape')).rejects.toThrow(/lock its orientation/);
    await expect(device.setAppearance('dark')).rejects.toThrow(/userInterfaceStyle/);
    await expect(device.setLocale('ja-JP')).rejects.toThrow(/CFBundleLocalizations/);
  }, 30_000);

  it('setAppearance / setFontScale wait until the app reports the new value', async () => {
    const { provider, device } = await start();
    await device.setAppearance('dark');
    await expect(device.setFontScale(1.3)).resolves.toBe(1.3);
    expect(provider.app).toMatchObject({ colorScheme: 'dark', fontScale: 1.3 });
    await expect(device.setFontScale(9)).rejects.toThrow(RangeError);
    // Where the platform would recreate the activity (Android), the app is started again first.
    provider.fontRelaunch = true;
    provider.calls.length = 0;
    await device.setFontScale(1.5);
    expect(provider.calls).toEqual(['font:1.5', 'terminate:keep', 'launch']);
  });

  it('setLocale starts the app again when the platform needs it, then checks the locale', async () => {
    const { provider, agents, device } = await start();
    await device.setLocale('ja-JP');
    expect(provider.calls).toEqual(['locale:ja-JP', 'terminate:keep', 'launch']);
    expect(agents).toHaveLength(2);
    expect(provider.app.locale).toBe('ja-JP');
    await expect(device.setLocale('日本語')).rejects.toThrow(RangeError);
  });

  it('checks the app\'s bundle against the app in appDir, not the working directory (#54)', async () => {
    // A reused Metro that sends no bundle info: Quiesco warns when the app's metro.config.js uses withQuiesco().
    const app = fs.mkdtempSync(path.join(os.tmpdir(), 'quiesco-app-'));
    fs.writeFileSync(path.join(app, 'metro.config.js'), "module.exports = require('@quiesco/agent/metro').withQuiesco({});\n");
    process.env['QUIESCO_DEV_SERVER_REUSED'] = 'http://localhost:8082';
    try {
      const warnings: string[] = [];
      await start({ appDir: app }, { ...silentLogger, warn: (m: string) => void warnings.push(m) });
      expect(warnings).toEqual([expect.stringMatching(/does not run with this project's metro.config.js/)]);
      await session?.dispose();
      session = null;
      // The working directory (this repository's root) has no metro.config.js: nothing to compare with.
      const none: string[] = [];
      await start({}, { ...silentLogger, warn: (m: string) => void none.push(m) });
      expect(none).toEqual([]);
    } finally {
      delete process.env['QUIESCO_DEV_SERVER_REUSED'];
    }
  });

  it('setLocale accepts an app that follows the language in JS only (iOS without CFBundleLocalizations, #53), with a warning', async () => {
    const warnings: string[] = [];
    const { provider, device } = await start({}, { ...silentLogger, warn: (m: string) => void warnings.push(m) });
    provider.jsOnly = true;
    await device.setLocale('fr-FR');
    expect(provider.app).toMatchObject({ locale: 'en-US', preferredLanguages: ['fr-FR'] });
    expect(warnings).toEqual([expect.stringMatching(/preferred language is fr-FR, but iOS resolved its bundle to en-US.*CFBundleLocalizations/)]);
  });

  it('setPermission: a revoke that kills the app (Android) relaunches it, keeping data', async () => {
    const { provider, agents, device } = await start();
    await device.setPermission('camera', 'grant');
    expect(provider.calls).toEqual(['grant:camera']);
    provider.revokeKills = true;
    await device.setPermission('location', 'revoke');
    expect(provider.calls.slice(1)).toEqual(['revoke:location', 'terminate:keep', 'launch']);
    expect(agents).toHaveLength(2);
  });

  it("setPermission 'reset': back to not determined; where only a reinstall gets there (iOS notifications), the app is reinstalled", async () => {
    const { provider, agents, device } = await start();
    await device.setPermission('location', 'reset');
    expect(provider.calls).toEqual(['reset:location']);
    expect(agents).toHaveLength(1);
    provider.resetReinstalls = true;
    provider.calls.length = 0;
    await device.setPermission('notifications', 'reset');
    expect(provider.calls[0]).toBe('reset:notifications');
    expect(provider.calls).toContain('launch');
    expect(agents).toHaveLength(2);
    await expect(device.setPermission('location', 'ask' as never)).rejects.toThrow(RangeError);
  });

  it('before the next scenario: waits until the rotation back has finished and the app is idle (Phase 6.12)', async () => {
    const { provider, agents } = await start();
    const device = session!.driver.device;
    await device.setOrientation('landscape');
    provider.resetLag = 3;
    const agent = agents.at(-1)!;
    agent.requests.length = 0;
    await session!.beforeScenario({});
    expect(provider.app).toMatchObject({ width: 400, height: 800 });
    // The last deviceInfo: every scenario asks whether the app is still in front before its reset.
    expect(methods(agent)).toEqual(['deviceInfo', 'deviceInfo', 'deviceInfo', 'waitForIdle', 'deviceInfo', 'reset']);
    // Nothing rotated in this scenario: nothing to wait for.
    agent.requests.length = 0;
    await session!.beforeScenario({});
    expect(methods(agent)).toEqual(['deviceInfo', 'reset']);
  });

  it('before the next scenario: permissions back to the configured ones, the rest reset by the provider (relaunch for a locale)', async () => {
    const { provider, agents } = await start();
    const device = session!.driver.device;
    await device.setPermission('camera', 'grant');
    await device.setPermission('location', 'revoke');
    await device.setLocale('ja-JP');
    await device.setLocation(35.68, 139.76);
    provider.calls.length = 0;
    await session!.beforeScenario({});
    expect(provider.calls).toEqual(['revoke:camera', 'grant:location', 'reset', 'terminate:keep', 'launch']);
    expect(provider.app.locale).toBe('en-US');
    expect(methods(agents.at(-1))).toEqual(['deviceInfo', 'reset']);
    provider.calls.length = 0;
    await session!.beforeScenario({});
    expect(provider.calls).toEqual(['reset']);

    // The end of the session leaves the device as it was, without starting the app again, and closes the app.
    await device.setLocale('ja-JP');
    provider.calls.length = 0;
    await session!.dispose();
    session = null;
    expect(provider.calls).toEqual(['reset', 'terminate', 'shutdown']);
  });

  it('setNetwork: the agent blocks first going offline, the device network comes back first going online; the next hello carries it', async () => {
    const { provider, agents } = await start();
    const device = session!.driver.device;
    const configures = () => agents[0]?.requests.filter((r) => r.method === 'configure').map((r) => (r.params['config'] as { network?: unknown }).network ?? 'online');
    await device.setNetwork('offline');
    expect(provider.calls).toEqual(['network:offline']);
    expect(configures()).toEqual([{ offline: true }]);
    expect(session!.server.agentConfig.network).toEqual({ offline: true });
    // app.sync changes keep the offline mode.
    await session!.sync.disableTracker('timer');
    expect(configures()).toEqual([{ offline: true }, { offline: true }]);
    await device.setNetwork('online');
    expect(provider.calls).toEqual(['network:offline', 'network:online']);
    expect(configures()?.at(-1)).toBe('online');
    await expect(device.setNetwork('airplane' as never)).rejects.toThrow(RangeError);
  });

  it('before the next scenario: back online (the provider restores the device network in its reset)', async () => {
    const { provider, agents } = await start();
    await session!.driver.device.setNetwork('offline');
    provider.calls.length = 0;
    await session!.beforeScenario({});
    expect(provider.calls).toEqual(['reset']);
    expect(session!.server.agentConfig.network).toBeUndefined();
    const last = agents[0]?.requests.filter((r) => r.method === 'configure').at(-1);
    expect((last?.params['config'] as { network?: unknown }).network).toBeUndefined();
  });

  it('clipboard: set / get through the app; cleared before the next scenario', async () => {
    const { provider, agents } = await start();
    const device = session!.driver.device;
    await device.clipboard.set('こんにちは');
    expect(await device.clipboard.get()).toBe('こんにちは');
    expect(provider.calls).toEqual(['clipboard:こんにちは:true']);
    provider.calls.length = 0;
    await session!.beforeScenario({});
    expect(provider.calls).toEqual(['clipboard::true', 'reset']);
    expect(methods(agents[0])).toContain('setClipboard');
    provider.calls.length = 0;
    await session!.beforeScenario({});
    expect(provider.calls).toEqual(['reset']);
    await device.terminate();
    await expect(device.clipboard.get()).rejects.toMatchObject({ errorName: 'APP_NOT_RUNNING' });
  });

  it('setStatusBar validates its options before reaching the provider', async () => {
    const { provider } = await start();
    const device = session!.driver.device;
    await device.setStatusBar({ time: '9:41', batteryLevel: 100, charging: false, wifiBars: 3, cellularBars: 4, dataNetwork: 'lte' });
    await device.resetStatusBar();
    expect(provider.calls).toEqual(['statusBar:{"time":"9:41","batteryLevel":100,"charging":false,"wifiBars":3,"cellularBars":4,"dataNetwork":"lte"}', 'statusBar:clear']);
    await expect(device.setStatusBar({})).rejects.toThrow(/at least one/);
    await expect(device.setStatusBar({ time: '25:00' })).rejects.toThrow(/H:MM/);
    await expect(device.setStatusBar({ wifiBars: 4 })).rejects.toThrow(/0-3/);
    await expect(device.setStatusBar({ batteryLevel: 50.5 })).rejects.toThrow(/0-100/);
    await expect(device.setStatusBar({ dataNetwork: '6g' as never })).rejects.toThrow(/dataNetwork/);
    await expect(device.setStatusBar({ clock: '9:41' } as never)).rejects.toThrow(/unknown option clock/);
  });

  it('biometrics / shake / keychain (Phase 6.7): an enrollment that left the app brings it back and waits for it', async () => {
    const { provider, agents } = await start();
    const device = session!.driver.device;
    await device.biometrics.enroll();
    provider.enrollLeavesApp = true;
    await device.biometrics.enroll(true);
    expect(provider.calls).toEqual(['enroll:true', 'enroll:true', 'foreground']);
    expect(device.appState).toBe('running');
    await device.biometrics.match();
    await device.biometrics.fail();
    agents[0]!.requests.length = 0;
    await device.shake();
    expect(methods(agents[0])).toEqual(['waitForIdle']);
    await device.clearKeychain();
    expect(provider.calls.slice(3)).toEqual(['biometric:match', 'biometric:fail', 'shake', 'keychain']);
    await expect(device.biometrics.enroll('yes' as never)).rejects.toThrow(TypeError);
    await device.terminate();
    await expect(device.biometrics.match()).rejects.toMatchObject({ errorName: 'APP_NOT_RUNNING' });
    await expect(device.shake()).rejects.toMatchObject({ errorName: 'APP_NOT_RUNNING' });
    // Enrolling needs no running app; nothing to bring back then.
    provider.calls.length = 0;
    await device.biometrics.enroll(false);
    expect(provider.calls).toEqual(['enroll:false']);
  });

  it('notifications (Phase 6.7): sent through the provider (also in the background); opening one brings the app back and waits for it', async () => {
    const { provider, agents } = await start();
    const device = session!.driver.device;
    await device.sendNotification({ title: 'Hello', body: 'b', data: { k: 'v' } });
    expect(agents[0]!.requests.find((r) => r.method === 'postNotification')?.params).toEqual({ title: 'Hello', body: 'b', data: { k: 'v' } });
    await device.sendToBackground().catch(() => undefined); // the fake provider has no background: set the state by hand
    (session as unknown as { appState: string }).appState = 'background';
    await device.sendNotification({ title: 'Later' });
    agents[0]!.requests.length = 0;
    await device.openNotification('Later');
    expect(device.appState).toBe('running');
    expect(methods(agents[0])).toEqual(['deviceInfo', 'configure', 'waitForIdle']);
    // #47: the wait for the notification is the call's timeoutMs (default 10 s, as system.*), on both platforms.
    await device.openNotification('Later', { timeoutMs: 30_000 });
    expect(provider.calls.filter((c) => /notify|open/.test(c))).toEqual(['notify:Hello:true', 'notify:Later:true', 'open:Later:10000', 'open:Later:30000']);
    await expect(device.openNotification('Later', { timeoutMs: 0 })).rejects.toThrow(/timeoutMs must be a positive number/);
    await expect(device.sendNotification({ title: '' })).rejects.toThrow(TypeError);
    await expect(device.sendNotification({ title: 'x', data: { n: 1 as never } })).rejects.toThrow(/data.n must be a string/);
    await device.terminate();
    await expect(device.sendNotification({ title: 'x' })).rejects.toMatchObject({ errorName: 'APP_NOT_RUNNING' });
    await expect(device.openNotification('x')).rejects.toMatchObject({ errorName: 'APP_NOT_RUNNING' });
  });

  it('an app that stays in the background after openNotification stays marked so: the next reset brings it back (#68)', async () => {
    const { provider } = await start();
    const device = session!.driver.device;
    (session as unknown as { appState: string }).appState = 'background';
    provider.reportedAppState = 'background';
    await expect(device.openNotification('Later')).rejects.toThrow(/did not become active/);
    expect(device.appState).toBe('background');
  }, 15_000);

  it('openUrl in the background opens the link from outside the app and waits for it (#48); in front, inside the app', async () => {
    const { provider, agents } = await start();
    const app = session!.driver;
    agents[0]!.requests.length = 0;
    await app.openUrl('myapp://item/1');
    expect(agents[0]!.requests.find((r) => r.method === 'action')?.params).toMatchObject({ action: { type: 'openUrl', url: 'myapp://item/1' } });
    expect(provider.calls.filter((c) => c.startsWith('openUrlFromOutside'))).toEqual([]);
    (session as unknown as { appState: string }).appState = 'background';
    agents[0]!.requests.length = 0;
    await app.openUrl('myapp://item/2');
    expect(provider.calls.filter((c) => c.startsWith('openUrlFromOutside'))).toEqual(['openUrlFromOutside:myapp://item/2']);
    expect(app.device.appState).toBe('running');
    expect(methods(agents[0])).toEqual(['deviceInfo', 'configure', 'waitForIdle']);
    await app.device.terminate();
    await expect(app.openUrl('myapp://item/3')).rejects.toMatchObject({ errorName: 'APP_NOT_RUNNING' });
  });

  it('system.type finds the field, types into it and waits for the app; system.tapAt taps a point (#51)', async () => {
    const { provider, agents } = await start();
    const device = session!.driver.device;
    const n = (text: string, id = ''): SystemNode => ({ text, id, bounds: { x1: 0, y1: 0, x2: 1, y2: 1 } });
    // A label "Email" before its field: the field is typed into.
    provider.screens = [[], [n('Email', 'label'), { ...n('Email', 'email'), field: true }, n('Sign in')]];
    agents[0]!.requests.length = 0;
    await device.system.type({ text: 'Email' }, 'ann@example.com');
    await device.system.tapAt({ x: 200, y: 90 });
    expect(provider.calls.filter((c) => /system(Type|TapAt)/.test(c))).toEqual(['systemType:email:ann@example.com', 'systemTapAt:200,90']);
    expect(methods(agents[0])).toEqual(['waitForIdle', 'waitForIdle']);
    await expect(device.system.type({ text: 'Nope' }, 'x', { timeoutMs: 300 })).rejects.toMatchObject({ errorName: 'ELEMENT_NOT_FOUND' });
    await expect(device.system.type({ id: 'email' }, 3 as never)).rejects.toThrow(TypeError);
    await expect(device.system.tapAt({ x: Number.NaN, y: 0 })).rejects.toThrow(TypeError);
  });

  it('system UI (6.7 batch C): waits for it to show up, taps it, then waits for the app', async () => {
    const { provider, agents } = await start();
    const device = session!.driver.device;
    const n = (text: string, id = ''): SystemNode => ({ text, id, bounds: { x1: 0, y1: 0, x2: 1, y2: 1 } });
    provider.screens = [[], [n('Quiesco')], [n('Quiesco'), n('取消', 'sys:id/button_negative')]];
    agents[0]!.requests.length = 0;
    await device.system.tap({ text: '取消' });
    expect(provider.calls.filter((c) => /system/.test(c))).toEqual(['systemNodes', 'systemNodes', 'systemNodes', 'systemTap:sys:id/button_negative']);
    expect(methods(agents[0])).toEqual(['waitForIdle']);

    await device.system.expectVisible({ id: 'button_negative' });
    provider.screens = [[n('Quiesco')], []];
    await device.system.expectNotVisible({ text: 'Quiesco' });
    provider.screens = [[n('Still here')]];
    await expect(device.system.expectNotVisible({ text: 'Still here' }, { timeoutMs: 1 })).rejects.toMatchObject({ errorName: 'ASSERTION_FAILED' });
    await expect(device.system.tap({ text: 'Nope' }, { timeoutMs: 1 })).rejects.toMatchObject({ errorName: 'ELEMENT_NOT_FOUND', data: { seen: ['Still here'] } });
    await expect(device.system.tap({})).rejects.toThrow(TypeError);
  });

  it('system UI that animates in: acts only once two reads agree on where it is (#87)', async () => {
    const { provider } = await start();
    const device = session!.driver.device;
    (provider as { systemUiSettleMs?: number }).systemUiSettleMs = 10;
    const at = (y: number): SystemNode[] => [{ text: 'Cancel', id: 'cancel', bounds: { x1: 0, y1: y, x2: 100, y2: y + 40 } }];
    provider.screens = [at(900), at(700), at(515), at(515)];
    await device.system.tap({ text: 'Cancel' });
    expect(provider.calls.filter((c) => /system/.test(c))).toEqual(['systemNodes', 'systemNodes', 'systemNodes', 'systemNodes', 'systemTap:cancel']);
    // tapAt: once the screen is the same twice.
    provider.calls.length = 0;
    provider.screens = [at(900), at(515), at(515)];
    await device.system.tapAt({ x: 50, y: 535 });
    expect(provider.calls.filter((c) => /system/.test(c))).toEqual(['systemNodes', 'systemNodes', 'systemNodes', 'systemTapAt:50,535']);
  });

  it('system UI that animates in: a touch waits for the native UI of the app to settle, for 2 s at most (#130)', async () => {
    const warnings: string[] = [];
    const { provider, agents } = await start({}, { ...silentLogger, warn: (m) => void warnings.push(m) });
    const device = session!.driver.device;
    (provider as { systemUiSettleMs?: number }).systemUiSettleMs = 10;
    const copy: SystemNode = { text: 'Copy', id: 'copy', bounds: { x1: 0, y1: 500, x2: 100, y2: 540 }, field: true };
    provider.screens = [[copy]];
    const presenting = ['view controller transition in UIWindow'];
    // The share sheet is still being presented for the first two looks of each touch.
    const touches: string[] = [];
    for (const touch of ['tapSystemNode', 'tapSystemPoint', 'typeSystemNode'] as const) {
      const original = provider[touch].bind(provider) as (...args: unknown[]) => Promise<void>;
      (provider as unknown as Record<string, unknown>)[touch] = async (...args: unknown[]) => {
        touches.push(`${touch} after ${methods(agents[0]).join(',')}`);
        await original(...args);
      };
    }
    for (const act of [() => device.system.tap({ text: 'Copy' }), () => device.system.tapAt({ x: 200, y: 390 }), () => device.system.type({ text: 'Copy' }, 'a')]) {
      provider.nativeBusy = [presenting, presenting];
      agents[0]!.requests.length = 0;
      await act();
      // Only the native tracker is asked before the touch; the wait for the whole app comes after it.
      expect(methods(agents[0])).toEqual(['getIdleState', 'getIdleState', 'getIdleState', 'waitForIdle']);
    }
    expect(touches).toEqual(['tapSystemNode', 'tapSystemPoint', 'typeSystemNode'].map((t) => `${t} after getIdleState,getIdleState,getIdleState`));
    expect(warnings).toEqual([]);
    // Never settled: touched after 2 s, with a warning naming what is going on.
    provider.nativeBusy = Array.from({ length: 200 }, () => presenting);
    const started = Date.now();
    await device.system.tapAt({ x: 200, y: 390 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(1900);
    expect(Date.now() - started).toBeLessThan(4000);
    expect(warnings).toEqual([expect.stringMatching(/system\.tapAt: the app's native UI was still settling after 2000ms \(view controller transition in UIWindow\)/)]);
    expect(touches).toHaveLength(4);
    // An app in the background is not asked.
    provider.nativeBusy = [];
    (session as unknown as { appState: string }).appState = 'background';
    agents[0]!.requests.length = 0;
    await device.system.tapAt({ x: 200, y: 390 });
    expect(methods(agents[0])).toEqual([]);
  });

  it('permission dialogs: the preferred button by id, then waits until the app is in front and idle', async () => {
    const { provider, agents } = await start();
    const device = session!.driver.device;
    const n = (id: string): SystemNode => ({ text: id, id, bounds: { x1: 0, y1: 0, x2: 1, y2: 1 } });
    provider.screens = [[n('p:id/allow_foreground'), n('p:id/allow'), n('p:id/deny')]];
    agents[0]!.requests.length = 0;
    await device.system.allowPermission();
    provider.screens = [[n('p:id/deny_dont_ask')]];
    await device.system.denyPermission();
    expect(provider.calls.filter((c) => c.startsWith('systemTap'))).toEqual(['systemTap:p:id/allow', 'systemTap:p:id/deny_dont_ask']);
    expect(methods(agents[0])).toEqual(['deviceInfo', 'waitForIdle', 'deviceInfo', 'waitForIdle']);
    provider.screens = [[]];
    await expect(device.system.allowPermission({ timeoutMs: 1 })).rejects.toMatchObject({ errorName: 'ELEMENT_NOT_FOUND', data: { action: 'system.allowPermission' } });
  });

  it('validates locations; platforms without a method say so', async () => {
    const { device } = await start();
    await expect(device.setLocation(91, 0)).rejects.toThrow(RangeError);
    const bare = new FakeProvider(() => {});
    expect(bare.platform).toBe('android');
  });
});

describe('app.device state on a provider without it', () => {
  it('reports ACTION_NOT_SUPPORTED with the platform', async () => {
    const agents: FakeAgent[] = [];
    const provider = new FakeProvider((p) => agents.push(connectAgent(p.port, { sessionId: p.sessionId })));
    session = await Session.create({ config: { apps: { android: { package: 'p' } }, server: { port: 0, host: '127.0.0.1' }, connectTimeoutMs: 2000 }, platform: 'android', provider, logger: silentLogger });
    await expect(session.driver.device.setFontScale(1.2)).rejects.toMatchObject({ errorName: 'ACTION_NOT_SUPPORTED', data: { action: 'setFontScale', platform: 'android' } });
    await expect(session.driver.device.clipboard.get()).rejects.toMatchObject({ errorName: 'ACTION_NOT_SUPPORTED', data: { action: 'clipboard.get' } });
    await expect(session.driver.device.setStatusBar({ time: '9:41' })).rejects.toMatchObject({ errorName: 'ACTION_NOT_SUPPORTED' });
    await expect(session.driver.device.biometrics.enroll()).rejects.toMatchObject({ errorName: 'ACTION_NOT_SUPPORTED', data: { action: 'biometrics.enroll' } });
    await expect(session.driver.device.shake()).rejects.toMatchObject({ errorName: 'ACTION_NOT_SUPPORTED', data: { action: 'shake' } });
    await expect(session.driver.device.openNotification('x')).rejects.toMatchObject({ errorName: 'ACTION_NOT_SUPPORTED', data: { action: 'openNotification' } });
    await expect(session.driver.device.system.tap({ text: 'OK' })).rejects.toMatchObject({ errorName: 'ACTION_NOT_SUPPORTED', data: { action: 'system.tap' } });
    await expect(session.driver.device.system.allowPermission()).rejects.toMatchObject({ errorName: 'ACTION_NOT_SUPPORTED', data: { action: 'system.allowPermission' } });
    await expect(session.driver.device.clearKeychain()).rejects.toThrow(/Android has no keychain: relaunch\(\{ clearData: true \}\)/);
    // The agent alone can still simulate offline mode.
    await session.driver.device.setNetwork('offline');
    expect(session.server.agentConfig.network).toEqual({ offline: true });
  });
});
