/**
 * Android via adb (requirements.md §6.9; docs/spikes/05, findings "Android 运行环境注意事项").
 * - boot: attach to the configured serial / a running emulator of the configured AVD, or boot the AVD;
 *   then wake the screen and keep it on (a sleeping emulator never brings the app to the front).
 * - Emulators Quiesco boots always cold-boot (`-no-snapshot-load -no-snapshot-save`): a quick-boot
 *   snapshot goes stale once the app is installed into /data after it was taken, and Android then
 *   restarts its userspace about 30 s after "boot completed" (adb reverse and the app are gone). A
 *   cold boot took 14 s vs 40 s for snapshot + restart (API 37).
 * - install: `am force-stop` before `install -r` (see install()).
 * - Parallel workers (Phase 6.12): `serials[N]`; or worker 0 uses the device above and worker N > 0 an AVD
 *   of its own, `<avd>_quiesco_N`: only the base AVD's config.ini is copied (the emulator creates the data
 *   on first boot), so every instance stays writable. Booting several instances of ONE AVD would need
 *   `-read-only` on all of them, which a user's writable emulator rules out (Phase 4.8). Without
 *   `binaryPath`, a worker copies the APKs installed on the base emulator (`pm path` + pull).
 * - launch: `adb reverse` for the Quiesco port (and Metro for dev clients), pre-grant
 *   ACCESS_LOCAL_NETWORK (Android 17; ignored where unknown), then `am start` with the connection
 *   parameters as intent extras. The whole device command is one quoted string: the device shell would
 *   otherwise split the dev-client URL at `&`.
 * - Phase 6.5: launch arguments as `--es quiescoArgs <base64 JSON>`. A launch URL is the intent data;
 *   a dev client is started with its own link to Metro instead and gets the URL as `--es quiescoUrl`,
 *   which @quiesco/native hands to expo-linking before JS runs, as on iOS. (A deep link carrying
 *   `__expo_url=<metro>` works only from expo-dev-launcher 58: .planning/2026-11-16-expo-sdk-55-57.)
 *   Background = HOME key, foreground = the launcher intent
 *   (the running task is resumed, no restart).
 */

/** expo-dev-launcher switches: open the app directly, without onboarding, the tools button or the dev menu. */
const DEV_LAUNCHER_FLAGS = '__expo_disable_onboarding=1&__expo_disable_fab=1&__expo_disable_auto_launch=1';

/**
 * The same switches as expo-dev-menu's own settings, for expo-dev-menu before 58 (Expo SDK 55–57), which
 * ignores the URL flags and shows its onboarding sheet over the app after `pm clear` or a fresh install
 * (.planning/2026-11-16-expo-sdk-55-57). Keys are DevMenuPreferences' property names; like iOS's
 * IOS_DEV_MENU_ARGS, also no dev menu on shake (device.shake()).
 */
export const DEV_MENU_PREFS_FILE = 'shared_prefs/expo.modules.devmenu.sharedpreferences.xml';
export const DEV_MENU_PREFS =
  "<?xml version='1.0' encoding='utf-8' standalone='yes' ?>\n<map>\n" +
  '    <boolean name="isOnboardingFinished" value="true" />\n' +
  '    <boolean name="showsAtLaunch" value="false" />\n' +
  '    <boolean name="showFab" value="false" />\n' +
  '    <boolean name="motionGestureEnabled" value="false" />\n' +
  '</map>\n';

import { androidCrash } from './crash.js';
import type { CrashReport } from './crash.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { LAUNCH_PARAM_ARGS, LAUNCH_PARAM_PORT, LAUNCH_PARAM_SESSION, LAUNCH_PARAM_URL } from '@quiesco/protocol';
import type { HostInput, Orientation } from '@quiesco/protocol';

import type { AndroidAppConfig, AndroidDeviceConfig } from '../config.js';
import { QuiescoError } from '../errors.js';
import type { Logger } from '../logger.js';
import { silentLogger } from '../logger.js';
import type { Exec, Spawn } from './exec.js';
import { execCommand, shq, spawnDetached } from './exec.js';
import { LogBuffer, exited, spawnProcess } from './streams.js';
import type { ChildLike, SpawnProcess } from './streams.js';
import type { Permission } from './permissions.js';
import { SERIAL_WORKER } from './provider.js';
import type { ColorScheme, DeviceProvider, InAppControls, LaunchParams, LaunchUrlHandling, NotificationSpec, StateChange, StatusBarOptions, SystemNode, WorkerInfo } from './provider.js';

const ANDROID_PERMISSIONS: Record<Permission, string[]> = {
  camera: ['android.permission.CAMERA'],
  microphone: ['android.permission.RECORD_AUDIO'],
  location: ['android.permission.ACCESS_FINE_LOCATION', 'android.permission.ACCESS_COARSE_LOCATION'],
  notifications: ['android.permission.POST_NOTIFICATIONS'],
  contacts: ['android.permission.READ_CONTACTS'],
  photos: ['android.permission.READ_MEDIA_IMAGES'],
  calendar: ['android.permission.READ_CALENDAR', 'android.permission.WRITE_CALENDAR'],
};

export interface AndroidProviderOptions {
  app: AndroidAppConfig;
  device?: AndroidDeviceConfig;
  logger?: Logger;
  exec?: Exec;
  spawn?: Spawn;
  /** Paths of the SDK tools. Default: `$ANDROID_HOME/platform-tools/adb`, `$ANDROID_HOME/emulator/emulator`, else PATH. */
  adbPath?: string;
  emulatorPath?: string;
  /** Polling interval while waiting for the emulator to boot. */
  pollMs?: number;
  /** Long-running processes: screenrecord, logcat (tests). */
  spawnProcess?: SpawnProcess;
  /** The parallel worker this provider serves (Phase 6.12). Default: the only worker. */
  worker?: WorkerInfo;
  /** Where AVDs live. Default `$ANDROID_AVD_HOME`, else `~/.android/avd`. */
  avdHome?: string;
  /** The host OS (tests). Default `process.platform`. */
  hostPlatform?: NodeJS.Platform;
}

/** GPU modes that render on the host CPU: several cores per emulator, which starves parallel runs. */
export const CPU_GPU_MODES = /^(lavapipe|swiftshader.*|guest)$/;

/**
 * The `-gpu` argument for an emulator Quiesco boots: `configured` (devices.android.gpu), else the AVD's
 * `hw.gpu.mode`; `auto` (or none) becomes `host` on macOS, where the emulator resolves it to `lavapipe`
 * (findings 2026-11-13: ~400% CPU per idle emulator vs ~6% with `host`). Undefined: let the emulator pick.
 */
export function emulatorGpu(configured: string | undefined, avdMode: string | undefined, hostPlatform: NodeJS.Platform): string | undefined {
  if (configured !== undefined) return configured;
  if (avdMode !== undefined && avdMode !== 'auto') return undefined;
  return hostPlatform === 'darwin' ? 'host' : undefined;
}

/** The AVD parallel worker `index` (> 0) uses next to the base AVD `avd`. */
export function workerAvdName(avd: string, index: number): string {
  return `${avd}_quiesco_${index}`;
}

/** AVDs Quiesco created for parallel workers (`quiesco devices --prune` removes them). */
export const WORKER_AVD = /_quiesco_\d+$/;

/** The worker AVD's config.ini: the base's, with its own display name. */
export function workerAvdConfig(baseConfig: string, index: number): string {
  const lines = baseConfig.split('\n');
  const at = lines.findIndex((l) => l.startsWith('avd.ini.displayname='));
  const name = at >= 0 ? (lines[at] as string).slice('avd.ini.displayname='.length) : 'AVD';
  const display = `avd.ini.displayname=${name} (Quiesco ${index})`;
  if (at >= 0) lines[at] = display;
  else lines.unshift(display);
  return lines.join('\n');
}

/** `key=value` lines of an AVD .ini file. */
function iniValues(text: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const line of text.split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) m.set(line.slice(0, i).trim(), line.slice(i + 1).trim());
  }
  return m;
}

/** Install errors of a device still starting up or overloaded, worth another attempt (Phase 6.12). */
export const TRANSIENT_INSTALL_ERROR = /Failure calling service package|Broken pipe|Can't find service: package|device offline/i;
const INSTALL_ATTEMPTS = 3;
const INSTALL_RETRY_MS = 2000;

/** screenrecord's own limit per file (findings 6.9): longer scenarios get several segments. */
const SCREENRECORD_LIMIT_S = 180;
/**
 * Issue #118: the soft keyboard takes a back press. `mImeShowing` (the window manager) stays true until
 * the keyboard's hide animation has ended; `mInputShown` (the input method manager) turns false when
 * the hide starts. Measured on an API 36 emulator: about 0.6 s from the back press to mImeShowing=false.
 */
const IME_STATE = 'dumpsys input_method | grep -o "mInputShown=[a-z]*"; dumpsys window displays | grep -o "mImeShowing=[a-z]*"';
const KEYBOARD_GONE_TIMEOUT_MS = 3000;
const KEYBOARD_POLL_MS = 100;

function sdkTool(rel: string, fallback: string): string {
  const home = process.env['ANDROID_HOME'] ?? process.env['ANDROID_SDK_ROOT'];
  return home !== undefined ? path.join(home, rel) : fallback;
}

export class AndroidProvider implements DeviceProvider {
  readonly platform = 'android' as const;
  /**
   * react-native-gesture-handler on Android: ScaleGestureDetector starts after the span changes by
   * 2 × touchSlop and the pinch activates (resetting its scale) after one more touchSlop (8 dp); the
   * rotation activates at 5° and resets. Measured (Phase 6.4): about 26 dp and 9°.
   */
  readonly gestureSlop = { pinch: 26, rotation: (9 * Math.PI) / 180 };
  private serial: string | null = null;
  /** Worker N > 0 on its own AVD: the base AVD, whose emulator has the app to copy. */
  private baseAvd: string | null = null;
  private bootedByUs = false;
  /** Shell commands that undo device-state changes (resetDeviceState), by setting. */
  private readonly restore = new Map<string, string[]>();
  /** When biometrics.fail() last presented an unknown finger (the HAL's short lockout follows). */
  private lastBiometricFailure = 0;
  private readonly exec: Exec;
  private readonly spawn: Spawn;
  private readonly logger: Logger;
  private readonly adb: string;
  private readonly emulator: string;
  /** Phase 6.9 artifacts: the screen recording (segments on the device) and the logcat stream. */
  private recording: { base: string; remotes: string[]; child: ChildLike | null; stopping: boolean } | null = null;
  private logcat: ChildLike | null = null;
  private readonly logs = new LogBuffer();

  constructor(private readonly options: AndroidProviderOptions) {
    this.exec = options.exec ?? execCommand;
    this.spawn = options.spawn ?? spawnDetached;
    this.logger = options.logger ?? silentLogger;
    this.adb = options.adbPath ?? sdkTool('platform-tools/adb', 'adb');
    this.emulator = options.emulatorPath ?? sdkTool('emulator/emulator', 'emulator');
  }

  private get pkg(): string {
    return this.options.app.package;
  }

  private get worker(): WorkerInfo {
    return this.options.worker ?? SERIAL_WORKER;
  }

  private get avdHome(): string {
    return this.options.avdHome ?? process.env['ANDROID_AVD_HOME'] ?? path.join(os.homedir(), '.android', 'avd');
  }

  /** The AVD's directory (`path=` in `<home>/<avd>.ini`), or null when the AVD is unknown. */
  private async avdDir(avd: string): Promise<string | null> {
    const ini = await fs.readFile(path.join(this.avdHome, `${avd}.ini`), 'utf8').catch(() => null);
    if (ini === null) return null;
    return iniValues(ini).get('path') ?? path.join(this.avdHome, `${avd}.avd`);
  }

  /** `key` from one of the AVD's ini files (config.ini: as configured; hardware-qemu.ini: as running). */
  private async avdSetting(avd: string, file: 'config.ini' | 'hardware-qemu.ini', key: string): Promise<string | undefined> {
    const dir = await this.avdDir(avd);
    if (dir === null) return undefined;
    const text = await fs.readFile(path.join(dir, file), 'utf8').catch(() => null);
    return text === null ? undefined : iniValues(text).get(key);
  }

  /** A running emulator Quiesco reuses renders on the CPU: say so (it can starve parallel workers). */
  private async warnCpuRenderer(avd: string, serial: string): Promise<void> {
    const mode = await this.avdSetting(avd, 'hardware-qemu.ini', 'hw.gpu.mode');
    if (mode === undefined || !CPU_GPU_MODES.test(mode)) return;
    this.logger.warn(
      `Android emulator ${avd} (${serial}) renders with ${mode}, on the CPU (several cores per emulator): tests run slowly and the system may stop responding. ` +
        'Restart it with -gpu host (or let Quiesco boot it: it uses host on macOS).',
    );
  }

  private async adbRun(args: readonly string[], timeoutMs?: number): Promise<string> {
    if (this.serial === null) throw new QuiescoError('DEVICE_ERROR', 'Android device not booted (call boot() first)');
    const { stdout } = await this.exec(this.adb, ['-s', this.serial, ...args], timeoutMs === undefined ? {} : { timeoutMs });
    return stdout.toString();
  }

  private shell(command: string): Promise<string> {
    return this.adbRun(['shell', command]);
  }

  async isAppRunning(): Promise<boolean> {
    return (await this.shell(`pidof ${shq(this.pkg)}`).catch(() => '')).trim() !== '';
  }

  /** The crash in logcat's crash buffer (times as epoch seconds, so the host's clock can pick the recent one). */
  async crashReport(sinceMs: number): Promise<CrashReport | null> {
    const log = await this.adbRun(['logcat', '-d', '-b', 'crash', '-v', 'threadtime', '-v', 'epoch']).catch(() => '');
    const summary = androidCrash(log, this.pkg, sinceMs);
    return summary === null ? null : { summary };
  }

  /** Online devices from `adb devices`. */
  private async devices(): Promise<string[]> {
    const { stdout } = await this.exec(this.adb, ['devices']);
    return stdout
      .toString()
      .split('\n')
      .slice(1)
      .map((l) => l.trim().split(/\s+/))
      .filter((cols) => cols[1] === 'device')
      .map((cols) => cols[0] as string);
  }

  /**
   * AVD name of a running emulator. `ro.boot.qemu.avd_name` works without the emulator console;
   * `adb emu avd name` prints nothing when console authentication is enabled (seen on API 37).
   */
  private async avdName(serial: string): Promise<string | null> {
    if (!serial.startsWith('emulator-')) return null;
    for (const args of [['shell', 'getprop ro.boot.qemu.avd_name'], ['emu', 'avd', 'name']]) {
      try {
        const { stdout } = await this.exec(this.adb, ['-s', serial, ...args]);
        const name = stdout.toString().split('\n')[0]?.trim() ?? '';
        if (name !== '') return name;
      } catch {
        // try the next source
      }
    }
    return null;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
  }

  async boot(): Promise<void> {
    const cfg = this.options.device ?? {};
    const online = await this.devices();
    const worker = this.worker;
    if (cfg.serials !== undefined && cfg.serials.length > 0) {
      const serial = cfg.serials[worker.index];
      if (serial === undefined) {
        throw new QuiescoError('CONFIG_ERROR', `devices.android.serials lists ${cfg.serials.length} device(s), but this is worker ${worker.index} of ${worker.count}; list one serial per worker`);
      }
      if (!online.includes(serial)) throw new QuiescoError('DEVICE_ERROR', `Android device ${serial} is not connected (adb devices: ${online.join(', ') || 'none'})`);
      this.serial = serial;
      if (worker.index === 0) await this.warnMixedDevices(cfg.serials.filter((s) => online.includes(s)));
    } else if (worker.count > 1 && cfg.serial !== undefined) {
      throw new QuiescoError('CONFIG_ERROR', `devices.android.serial pins one device, but ${worker.count} workers run in parallel; set devices.android.serials (one per worker) or devices.android.avd`);
    } else if (worker.index > 0) {
      if (cfg.avd === undefined) {
        throw new QuiescoError('CONFIG_ERROR', `worker ${worker.index} needs an emulator of its own: set devices.android.avd (each worker gets a copy of it) or devices.android.serials`);
      }
      this.baseAvd = cfg.avd;
      const avd = workerAvdName(cfg.avd, worker.index);
      for (const s of online) if ((await this.avdName(s)) === avd) this.serial = s;
      if (this.serial !== null) await this.warnCpuRenderer(avd, this.serial);
      else {
        const wipe = await this.prepareWorkerAvd(cfg.avd, worker.index);
        this.serial = await this.bootAvd(avd, online, cfg.bootTimeoutMs ?? 180_000, wipe);
      }
      this.logger.info(`worker ${worker.index}: Android emulator ${avd} (${this.serial})`);
    } else if (cfg.serial !== undefined) {
      if (!online.includes(cfg.serial)) {
        throw new QuiescoError('DEVICE_ERROR', `Android device ${cfg.serial} is not connected (adb devices: ${online.join(', ') || 'none'})`);
      }
      this.serial = cfg.serial;
    } else if (cfg.avd !== undefined) {
      for (const s of online) if ((await this.avdName(s)) === cfg.avd) this.serial = s;
      if (this.serial !== null) await this.warnCpuRenderer(cfg.avd, this.serial);
      else this.serial = await this.bootAvd(cfg.avd, online, cfg.bootTimeoutMs ?? 180_000);
    } else {
      if (online.length === 0) throw new QuiescoError('DEVICE_ERROR', 'No Android device or emulator is running; set devices.android.avd to boot one');
      this.serial = online[0] as string;
      if (online.length > 1) this.logger.warn(`Several Android devices are connected; using ${this.serial} (set devices.android.serial to choose)`);
    }
    await this.waitForBoot(cfg.bootTimeoutMs ?? 180_000);
    // A sleeping emulator does not bring the app to the foreground (findings, 0.1).
    await this.shell('input keyevent KEYCODE_WAKEUP');
    await this.shell('svc power stayon true');
    await this.shell('wm dismiss-keyguard').catch(() => undefined);
  }

  /** Whether an emulator process for `avd` is already running (adb may not have attached it yet). */
  private async avdProcessRunning(avd: string): Promise<boolean> {
    try {
      const { stdout } = await this.exec('ps', ['-ax', '-o', 'command']);
      return stdout
        .toString()
        .split('\n')
        .some((l) => /emulator|qemu-system/.test(l) && new RegExp(`(^|\\s)-avd\\s+${avd.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s|$)`).test(l));
    } catch {
      return false;
    }
  }

  /**
   * Create or update the worker AVD from the base AVD (`<home>/<avd>.ini` → its directory's config.ini).
   * Returns true when its config changed (a new system image or hardware): boot it with `-wipe-data`.
   */
  private async prepareWorkerAvd(base: string, index: number): Promise<boolean> {
    const home = this.avdHome;
    const name = workerAvdName(base, index);
    const baseIni = await fs.readFile(path.join(home, `${base}.ini`), 'utf8').catch(() => {
      throw new QuiescoError('DEVICE_ERROR', `AVD ${base} not found in ${home} (no ${base}.ini); check devices.android.avd (emulator -list-avds)`);
    });
    const ini = iniValues(baseIni);
    const baseDir = ini.get('path') ?? path.join(home, `${base}.avd`);
    const baseConfig = await fs.readFile(path.join(baseDir, 'config.ini'), 'utf8').catch(() => {
      throw new QuiescoError('DEVICE_ERROR', `AVD ${base} has no config.ini in ${baseDir}`);
    });
    const dir = path.join(home, `${name}.avd`);
    const config = workerAvdConfig(baseConfig, index);
    const current = await fs.readFile(path.join(dir, 'config.ini'), 'utf8').catch(() => null);
    if (current === config) return false;
    this.logger.info(current === null ? `worker ${index}: creating AVD ${name} from ${base}` : `worker ${index}: AVD ${base} changed; updating ${name} (its data is wiped)`);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'config.ini'), config);
    const lines = ['avd.ini.encoding=UTF-8', `path=${dir}`, `path.rel=avd/${name}.avd`];
    const target = ini.get('target');
    if (target !== undefined) lines.push(`target=${target}`);
    await fs.writeFile(path.join(home, `${name}.ini`), `${lines.join('\n')}\n`);
    return current !== null;
  }

  /** `serials` with different models or Android versions: results would depend on the worker (warning). */
  private async warnMixedDevices(serials: readonly string[]): Promise<void> {
    const kinds = new Set<string>();
    for (const s of serials) {
      const prop = async (p: string): Promise<string> => (await this.exec(this.adb, ['-s', s, 'shell', `getprop ${p}`]).then((r) => r.stdout.toString().trim(), () => '?'));
      kinds.add(`${await prop('ro.product.model')} / API ${await prop('ro.build.version.sdk')}`);
    }
    if (kinds.size > 1) this.logger.warn(`devices.android.serials mixes ${[...kinds].join(', ')}: a scenario may pass on one worker and fail on another (parallel workers should be identical)`);
  }

  private async bootAvd(avd: string, before: string[], timeoutMs: number, wipe = false): Promise<string> {
    if (await this.avdProcessRunning(avd)) {
      throw new QuiescoError(
        'DEVICE_ERROR',
        `An emulator for AVD ${avd} is already running, but none of the adb devices (${before.join(', ') || 'none'}) reports that AVD name. ` +
          'Set devices.android.serial to use it, or restart adb (`adb kill-server`).',
      );
    }
    const gpu = emulatorGpu(this.options.device?.gpu, await this.avdSetting(avd, 'config.ini', 'hw.gpu.mode'), this.options.hostPlatform ?? process.platform);
    this.logger.info(`booting Android emulator ${avd}${gpu !== undefined ? ` (-gpu ${gpu})` : ''}`);
    this.spawn(this.emulator, ['-avd', avd, '-no-boot-anim', '-no-snapshot-load', '-no-snapshot-save', ...(gpu !== undefined ? ['-gpu', gpu] : []), ...(wipe ? ['-wipe-data'] : [])]);
    this.bootedByUs = true;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      // Ours is the new device reporting this AVD: parallel workers boot emulators at the same time, and
      // the first new serial may be another worker's (Phase 6.12). The name shows up once adbd is up.
      for (const s of (await this.devices()).filter((d) => !before.includes(d))) {
        if ((await this.avdName(s)) === avd) return s;
      }
      await this.sleep(this.options.pollMs ?? 1000);
    }
    throw new QuiescoError('DEVICE_ERROR', `Emulator ${avd} did not appear in adb devices within ${timeoutMs}ms`);
  }

  /**
   * Boot completed AND the user unlocked. Until the user is RUNNING_UNLOCKED, the package manager hides
   * components that are not direct-boot aware: `am start` then fails with "Activity class does not
   * exist" (seen after an emulator's system server restarted overnight with the user stuck in BOOTING).
   */
  private async waitForBoot(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const done = await this.shell('getprop sys.boot_completed').catch(() => '');
      if (done.trim() === '1') break;
      if (Date.now() >= deadline) throw new QuiescoError('DEVICE_ERROR', `Android device ${this.serial} did not finish booting within ${timeoutMs}ms`);
      await this.sleep(this.options.pollMs ?? 1000);
    }
    for (;;) {
      const users = await this.shell('dumpsys user').catch(() => '');
      const state = /State:\s*(\w+)/.exec(users)?.[1] ?? 'unknown';
      if (state === 'RUNNING_UNLOCKED' || users === '') break; // empty: dumpsys unavailable, do not block
      if (Date.now() >= deadline) {
        throw new QuiescoError(
          'DEVICE_ERROR',
          `Android user on ${this.serial} is not unlocked (state ${state}); apps cannot start. Reboot the device: adb -s ${this.serial} reboot`,
        );
      }
      await this.shell('input keyevent KEYCODE_WAKEUP').catch(() => undefined);
      await this.shell('wm dismiss-keyguard').catch(() => undefined);
      await this.sleep(this.options.pollMs ?? 1000);
    }
    // Then the package manager: under load it answers "Failure calling service package" for a while
    // after boot completed and the user unlocked (Phase 6.12), and installing fails.
    for (;;) {
      const pm = await this.shell('pm path android').catch(() => '');
      if (pm.includes('package:')) return;
      if (Date.now() >= deadline) throw new QuiescoError('DEVICE_ERROR', `the package manager on ${this.serial} did not come up within ${timeoutMs}ms`);
      await this.sleep(this.options.pollMs ?? 1000);
    }
  }

  async install(): Promise<void> {
    const apk = this.options.app.binaryPath;
    if (apk !== undefined) {
      // Stop the app first: on Android 17 updating a package whose task is on screen puts a placeholder
      // in that task, and when the update finishes SystemUI relaunches the task's base intent with
      // CLEAR_TASK and no extras, racing (and replacing) our `am start` with the connection parameters.
      await this.shell(`am force-stop ${shq(this.pkg)}`).catch(() => undefined);
      await this.installRetrying(['install', '-r', '-g'], [path.resolve(apk)]);
      return;
    }
    if (this.baseAvd !== null) {
      await this.copyAppFromBase(this.baseAvd);
      return;
    }
    const out = await this.shell(`pm path ${shq(this.pkg)}`).catch(() => '');
    if (!out.includes('package:')) {
      throw new QuiescoError('DEVICE_ERROR', `${this.pkg} is not installed on ${this.serial}; set apps.android.binaryPath or install the dev client first`);
    }
  }

  /**
   * A worker emulator without `binaryPath`: install the APKs the base emulator has (a dev client
   * installed by hand), every session, so a rebuilt app reaches the workers too.
   */
  private async copyAppFromBase(baseAvd: string): Promise<void> {
    let base: string | null = null;
    for (const s of await this.devices()) if ((await this.avdName(s)) === baseAvd) base = s;
    const fail = (why: string): QuiescoError =>
      new QuiescoError('DEVICE_ERROR', `worker ${this.worker.index} cannot copy ${this.pkg} from the base emulator ${baseAvd}: ${why}; set apps.android.binaryPath`);
    if (base === null) throw fail('it is not running');
    const listed = (await this.exec(this.adb, ['-s', base, 'shell', `pm path ${shq(this.pkg)}`]).then((r) => r.stdout.toString(), () => ''))
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.startsWith('package:'))
      .map((l) => l.slice('package:'.length));
    if (listed.length === 0) throw fail('the app is not installed there');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'quiesco-apk-'));
    try {
      const local: string[] = [];
      for (const [i, remote] of listed.entries()) {
        const file = path.join(dir, `${i}-${path.basename(remote)}`);
        await this.exec(this.adb, ['-s', base, 'pull', remote, file], { timeoutMs: 300_000 });
        local.push(file);
      }
      await this.shell(`am force-stop ${shq(this.pkg)}`).catch(() => undefined);
      await this.installRetrying(['install-multiple', '-r', '-g'], local);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }

  /**
   * `adb install` with retries for what a busy device answers while it starts (Phase 6.12, two emulators
   * cold-booting at once): "Failure calling service package" and a streamed install's "Broken pipe".
   * Retries copy the APK first (`--no-streaming`) instead of streaming it.
   */
  private async installRetrying(command: string[], files: string[]): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        await this.adbRun([...command, ...(attempt > 1 ? ['--no-streaming'] : []), ...files], 300_000);
        return;
      } catch (e) {
        const msg = (e as Error).message;
        if (attempt >= INSTALL_ATTEMPTS || !TRANSIENT_INSTALL_ERROR.test(msg)) throw e;
        this.logger.warn(`${this.serial}: installing failed (${msg.slice(msg.lastIndexOf(':') + 1).trim()}); trying again without streaming`);
        await this.sleep(INSTALL_RETRY_MS * attempt);
      }
    }
  }

  private metroPort(): number | null {
    const dc = this.options.app.devClient;
    if (dc === undefined) return null;
    const url = new URL(dc.metroUrl ?? 'http://localhost:8081');
    return url.hostname === 'localhost' || url.hostname === '127.0.0.1' ? Number(url.port || 80) : null;
  }

  async launch(params: LaunchParams): Promise<LaunchUrlHandling | void> {
    await this.adbRun(['reverse', `tcp:${params.port}`, `tcp:${params.port}`]);
    const metro = this.metroPort();
    if (metro !== null) await this.adbRun(['reverse', `tcp:${metro}`, `tcp:${metro}`]);
    for (const p of this.options.app.reversePorts ?? []) await this.adbRun(['reverse', `tcp:${p}`, `tcp:${p}`]);
    await this.shell(`pm grant ${shq(this.pkg)} android.permission.ACCESS_LOCAL_NETWORK`).catch(() => undefined);
    let extras = `--es ${LAUNCH_PARAM_PORT} ${params.port} --es ${LAUNCH_PARAM_SESSION} ${shq(params.sessionId)}`;
    if (params.args !== undefined) extras += ` --es ${LAUNCH_PARAM_ARGS} ${shq(params.args)}`;
    const dc = this.options.app.devClient;
    if (dc !== undefined) await this.presetDevMenu();
    let command: string;
    if (dc !== undefined) {
      const metroUrl = dc.metroUrl ?? 'http://localhost:8081';
      const url = `${dc.scheme}://expo-development-client/?url=${encodeURIComponent(metroUrl)}&${DEV_LAUNCHER_FLAGS}`;
      if (params.url !== undefined) extras += ` --es ${LAUNCH_PARAM_URL} ${shq(params.url)}`;
      command = `am start -W -a android.intent.action.VIEW -d ${shq(url)} ${extras} ${shq(this.pkg)}`;
    } else if (params.url !== undefined) {
      command = `am start -W -a android.intent.action.VIEW -d ${shq(params.url)} ${extras} ${shq(this.pkg)}`;
    } else {
      command = `am start -W -n ${shq(`${this.pkg}/${this.activity}`)} ${extras}`;
    }
    let out: string;
    try {
      out = await this.shell(command);
    } catch (e) {
      throw await this.launchFailure((e as Error).message);
    }
    if (/Error:/.test(out)) throw await this.launchFailure(out.trim());
    if (params.url !== undefined) return dc !== undefined ? 'needs-native' : 'delivered';
  }

  /**
   * Write DEV_MENU_PREFS into the app's data when it has no dev-menu settings yet (`run-as`: dev clients
   * are debuggable). Settings the user changed are left alone; a failure only means the onboarding sheet
   * may show, as before.
   */
  private async presetDevMenu(): Promise<void> {
    const b64 = Buffer.from(DEV_MENU_PREFS).toString('base64');
    const script = `test -f ${DEV_MENU_PREFS_FILE} || { mkdir -p shared_prefs && echo ${b64} | base64 -d > ${DEV_MENU_PREFS_FILE}; }`;
    await this.shell(`run-as ${shq(this.pkg)} sh -c ${shq(script)}`).catch(() => undefined);
  }

  /**
   * Why `am start` failed, in words (issue #34): the package is not installed (the build has another
   * applicationId than apps.android.package), or the dev client's scheme does not open it.
   */
  private async launchFailure(detail: string): Promise<QuiescoError> {
    const installed = (await this.shell(`pm path ${shq(this.pkg)}`).catch(() => '')).includes('package:');
    const scheme = this.options.app.devClient?.scheme;
    let cause: string | undefined;
    if (!installed) {
      cause =
        `${this.pkg} (apps.android.package) is not installed on ${this.serial ?? 'the device'}. The app at apps.android.binaryPath may have ` +
        'another applicationId (with Expo: expo.android.package in app.json; without: android/app/build.gradle). npx quiesco doctor compares them.';
    } else if (scheme !== undefined) {
      const resolved = await this.shell(`cmd package resolve-activity --brief -a android.intent.action.VIEW -d ${shq(`${scheme}://expo-development-client`)} ${shq(this.pkg)}`).catch(() => '');
      if (!resolved.includes(`${this.pkg}/`)) {
        cause =
          `${this.pkg} is installed but does not open ${scheme}:// links. devClient.scheme must be one of the app's schemes ` +
          '(expo.scheme in app.json, then build again), and the app must be an Expo development build (expo-dev-client). An app without Expo has no devClient: remove it from apps.android.';
      }
    }
    return new QuiescoError('DEVICE_ERROR', `The app could not be started${cause !== undefined ? `: ${cause}` : ''}\n  am start: ${detail}`, { package: this.pkg, installed });
  }

  private get activity(): string {
    return this.options.app.activity ?? '.MainActivity';
  }

  /** `pm clear`: data, caches and granted runtime permissions; the app is stopped. */
  async clearData(): Promise<void> {
    const out = await this.shell(`pm clear ${shq(this.pkg)}`);
    if (!/Success/.test(out)) throw new QuiescoError('DEVICE_ERROR', `pm clear ${this.pkg} failed: ${out.trim()}`);
  }

  async uninstall(): Promise<void> {
    const out = await this.adbRun(['uninstall', this.pkg]).catch((e: unknown) => (e as Error).message);
    if (!/Success/.test(out)) throw new QuiescoError('DEVICE_ERROR', `adb uninstall ${this.pkg} failed: ${out.trim()}`);
  }

  async sendToBackground(): Promise<void> {
    await this.shell('input keyevent KEYCODE_HOME');
  }

  /** The launcher intent resumes the existing task (dev clients too: the dev launcher ignores MAIN while an app is open). */
  async bringToForeground(): Promise<void> {
    const out = await this.shell(`am start -W -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n ${shq(`${this.pkg}/${this.activity}`)}`);
    if (/Error:/.test(out)) throw new QuiescoError('DEVICE_ERROR', `am start failed: ${out.trim()}`);
  }

  // ---- Phase 6.6 device state ----

  /** Fixed rotation: auto-rotate off, `user_rotation` 0 (portrait) / 1 (landscape). */
  async setOrientation(orientation: Orientation): Promise<void> {
    if (!this.restore.has('rotation')) {
      const auto = await this.settingValue('system', 'accelerometer_rotation', '1');
      const user = await this.settingValue('system', 'user_rotation', '0');
      this.restore.set('rotation', [`settings put system accelerometer_rotation ${auto}`, `settings put system user_rotation ${user}`]);
    }
    await this.shell('settings put system accelerometer_rotation 0');
    await this.shell(`settings put system user_rotation ${orientation === 'landscape' ? 1 : 0}`);
  }

  /** Emulator console `geo fix` (longitude first); real devices cannot fake a location from adb. */
  async setLocation(location: { latitude: number; longitude: number }): Promise<void> {
    if (this.serial === null || !this.serial.startsWith('emulator-')) {
      throw new QuiescoError('ACTION_NOT_SUPPORTED', `setLocation needs an Android emulator (${this.serial ?? 'no device'} is not one)`, { action: 'setLocation', platform: 'android' });
    }
    const out = await this.adbRun(['emu', 'geo', 'fix', String(location.longitude), String(location.latitude)]);
    if (/KO/.test(out)) throw new QuiescoError('DEVICE_ERROR', `adb emu geo fix failed: ${out.trim()}`);
  }

  /**
   * `pm grant` / `pm revoke`. Android kills the app when a permission is revoked (spike 6.6); a revoked
   * permission is asked for again (its user-set / user-fixed flags are cleared).
   */
  async setPermission(permission: Permission, grant: boolean): Promise<StateChange> {
    const names = ANDROID_PERMISSIONS[permission];
    for (const n of names) {
      const out = await this.shell(`pm ${grant ? 'grant' : 'revoke'} ${shq(this.pkg)} ${n}`).catch((e: unknown) => (e as Error).message);
      if (/Exception|not a changeable|has not requested/i.test(out)) {
        throw new QuiescoError('DEVICE_ERROR', `pm ${grant ? 'grant' : 'revoke'} ${n} failed (is it declared in the app manifest?): ${out.trim()}`);
      }
      // After two denials Android stops asking (USER_FIXED): revoked means "the app may ask again".
      if (!grant) await this.shell(`pm clear-permission-flags ${shq(this.pkg)} ${n} user-set user-fixed`).catch(() => undefined);
    }
    return { relaunch: !grant };
  }

  /** Revoked with its user-set / user-fixed flags cleared is how a fresh install starts (the app is killed). */
  resetPermission(permission: Permission): Promise<StateChange> {
    return this.setPermission(permission, false);
  }

  async setAppearance(scheme: ColorScheme): Promise<void> {
    if (!this.restore.has('night')) {
      const now = /Night mode:\s*(\w+)/.exec(await this.shell('cmd uimode night').catch(() => ''))?.[1] ?? 'no';
      this.restore.set('night', [`cmd uimode night ${now}`]);
    }
    await this.shell(`cmd uimode night ${scheme === 'dark' ? 'yes' : 'no'}`);
  }

  /**
   * Font scale and app language are configuration changes the activity does not handle (React Native's
   * default `configChanges`): Android recreates it, React's root remounts in the same JS context, and
   * expo-router's imperative router stops working (Phase 6.6). The app is started again instead, so
   * it runs with the new setting from a clean state — as on iOS / the web for a locale.
   */
  async setFontScale(scale: number): Promise<StateChange & { scale: number }> {
    if (!this.restore.has('fontScale')) this.restore.set('fontScale', [`settings put system font_scale ${await this.settingValue('system', 'font_scale', '1.0')}`]);
    await this.shell(`settings put system font_scale ${scale}`);
    return { scale, relaunch: true };
  }

  /** Per-app language (Android 13+); the app is started again (see setFontScale). */
  async setLocale(locale: string | null): Promise<StateChange> {
    const out = await this.shell(`cmd locale set-app-locales ${shq(this.pkg)} --locales ${shq(locale ?? '')}`);
    if (/Unknown|Error|Exception/i.test(out)) throw new QuiescoError('DEVICE_ERROR', `cmd locale set-app-locales failed (Android 13+ needed): ${out.trim()}`);
    if (locale !== null) this.restore.set('locale', [`cmd locale set-app-locales ${shq(this.pkg)} --locales ''`]);
    else this.restore.delete('locale');
    return { relaunch: true };
  }

  /**
   * SystemUI demo mode (the status bar of Android screenshots): allowed in settings, entered once, with
   * notification icons hidden; each option is one `com.android.systemui.demo` broadcast.
   */
  async setStatusBar(o: StatusBarOptions): Promise<void> {
    if (!this.restore.has('statusBar')) {
      const allowed = await this.settingValue('global', 'sysui_demo_allowed', '0');
      this.restore.set('statusBar', [demoBroadcast('exit'), `settings put global sysui_demo_allowed ${allowed}`]);
      await this.shell('settings put global sysui_demo_allowed 1');
      await this.demo('enter');
      await this.demo('notifications', ['visible', 'false']);
    }
    if (o.time !== undefined) await this.demo('clock', ['hhmm', o.time.replace(':', '').padStart(4, '0')]);
    if (o.batteryLevel !== undefined || o.charging !== undefined) {
      await this.demo('battery', [...(o.batteryLevel !== undefined ? ['level', String(o.batteryLevel)] : []), ...(o.charging !== undefined ? ['plugged', String(o.charging)] : [])]);
    }
    // Android draws 0-4 Wi-Fi levels where iOS has 0-3 bars.
    if (o.wifiBars !== undefined) await this.demo('network', ['wifi', 'show', 'level', String(Math.round((o.wifiBars * 4) / 3))]);
    if (o.dataNetwork === 'hide') await this.demo('network', ['mobile', 'hide']);
    else if (o.cellularBars !== undefined || o.dataNetwork !== undefined) {
      await this.demo('network', [
        'mobile',
        'show',
        ...(o.cellularBars !== undefined ? ['level', String(o.cellularBars)] : []),
        ...(o.dataNetwork !== undefined ? ['datatype', o.dataNetwork === 'wifi' ? 'null' : o.dataNetwork] : []),
      ]);
    }
  }

  async resetStatusBar(): Promise<void> {
    for (const c of this.restore.get('statusBar') ?? []) await this.shell(c).catch(() => undefined);
    this.restore.delete('statusBar');
  }

  private async demo(command: string, extras: string[] = []): Promise<void> {
    const out = await this.shell(demoBroadcast(command, extras));
    if (!/Broadcast completed/.test(out)) throw new QuiescoError('DEVICE_ERROR', `status bar demo mode (${command}) failed: ${out.trim()}`);
  }

  /** Wi-Fi and mobile data off (`svc`); `adb reverse` keeps working (spike 6.6), so Quiesco stays connected. */
  async setNetwork(offline: boolean): Promise<void> {
    if (!this.restore.has('network')) {
      const wifi = await this.settingValue('global', 'wifi_on', '1');
      const data = await this.settingValue('global', 'mobile_data', '1');
      this.restore.set('network', [`svc wifi ${wifi === '0' ? 'disable' : 'enable'}`, `svc data ${data === '0' ? 'disable' : 'enable'}`]);
    }
    await this.shell(`svc wifi ${offline ? 'disable' : 'enable'}`);
    await this.shell(`svc data ${offline ? 'disable' : 'enable'}`);
  }

  /** adb has no clipboard command: @quiesco/native reads and writes it in the app's process. */
  async setClipboard(text: string, app: InAppControls): Promise<void> {
    if (!(await app.setClipboard(text)).supported) throw clipboardNeedsNative('clipboard.set');
  }

  async getClipboard(app: InAppControls): Promise<string> {
    const r = await app.getClipboard();
    if (!r.supported) throw clipboardNeedsNative('clipboard.get');
    return r.text ?? '';
  }

  // ---- Phase 6.7 system integration (emulators: the console fakes the sensors; findings 6.7) ----

  private requireEmulator(action: string): void {
    if (this.serial === null || !this.serial.startsWith('emulator-')) {
      throw new QuiescoError('ACTION_NOT_SUPPORTED', `${action} needs an Android emulator (${this.serial ?? 'no device'} is not one)`, { action, platform: 'android' });
    }
  }

  /** Enrolled fingerprints (`dumpsys fingerprint`). */
  private async fingerprints(): Promise<number> {
    const out = await this.shell('dumpsys fingerprint').catch(() => '');
    return [...out.matchAll(/"count":(\d+)/g)].reduce((n, m) => n + Number(m[1]), 0);
  }

  /**
   * No shell command enrolls a fingerprint: Settings' enrollment is driven like a user would — a screen-lock
   * PIN (required, set by Quiesco and removed with the fingerprints), the consent screen's primary button,
   * then the emulator sensor (`adb emu finger touch 1`) until the fingerprint is stored. Buttons are found
   * by position, not by their (localized) text. Removing the PIN deletes every fingerprint.
   */
  async setBiometricEnrollment(enrolled: boolean): Promise<{ leftApp: boolean }> {
    this.requireEmulator('biometrics.enroll');
    if (!enrolled) {
      for (const c of this.restore.get('biometrics') ?? []) await this.shell(c).catch(() => undefined);
      this.restore.delete('biometrics');
      return { leftApp: false };
    }
    if ((await this.fingerprints()) > 0) return { leftApp: false };
    const pin = await this.shell(`locksettings set-pin ${BIOMETRIC_PIN}`).catch((e: unknown) => (e as Error).message);
    if (!/Pin set/i.test(pin)) {
      throw new QuiescoError('DEVICE_ERROR', `biometrics.enroll: cannot set the screen-lock PIN Android requires for fingerprints (does the emulator already have a screen lock?): ${pin.trim()}`);
    }
    this.restore.set('biometrics', [`locksettings clear --old ${BIOMETRIC_PIN}`]);
    await this.shell('am start -W -a android.settings.FINGERPRINT_ENROLL');
    const deadline = Date.now() + ENROLL_TIMEOUT_MS;
    try {
      while ((await this.fingerprints()) === 0) {
        if (Date.now() > deadline) throw new QuiescoError('DEVICE_ERROR', `biometrics.enroll: Settings did not store a fingerprint within ${ENROLL_TIMEOUT_MS / 1000}s`);
        const nodes = parseUiNodes(await this.uiDump());
        if (nodes.some((n) => n.resourceId.endsWith(':id/password_entry'))) {
          await this.shell(`input text ${BIOMETRIC_PIN}`);
          await this.shell('input keyevent KEYCODE_ENTER');
        } else {
          const primary = primaryButton(nodes);
          if (primary !== null) await this.shell(`input tap ${primary.x} ${primary.y}`);
          else await this.adbRun(['emu', 'finger', 'touch', '1']);
        }
        await new Promise((r) => setTimeout(r, ENROLL_STEP_MS));
      }
    } finally {
      await this.shell('am force-stop com.android.settings').catch(() => undefined);
    }
    return { leftApp: true };
  }

  private async uiDump(): Promise<string> {
    await this.shell('uiautomator dump /sdcard/quiesco-ui.xml');
    return this.shell('cat /sdcard/quiesco-ui.xml');
  }

  /**
   * Finger 1 is the one enroll() stored; finger 2 is unknown. A touch before the authentication has started
   * is lost, so this waits until `dumpsys fingerprint` shows it started (BiometricScheduler STATE_STARTED,
   * about 0.5 s after the prompt is requested; findings 6.7). After an unknown finger the emulator's HAL
   * locks the sensor for about half a second (longer after several failures in a row, as devices do); a
   * touch in that time ends the authentication with a lockout error, so the next touch waits it out.
   */
  async presentBiometric(match: boolean): Promise<void> {
    const action = match ? 'biometrics.match' : 'biometrics.fail';
    this.requireEmulator(action);
    const deadline = Date.now() + AUTH_WAIT_MS;
    while (!AUTH_STARTED.test(await this.shell('dumpsys fingerprint').catch(() => ''))) {
      if (Date.now() > deadline) {
        throw new QuiescoError('DEVICE_ERROR', `${action}: no fingerprint authentication is waiting for a finger (did the app start one, e.g. LocalAuthentication.authenticateAsync()?)`, { action });
      }
      await new Promise((r) => setTimeout(r, AUTH_POLL_MS));
    }
    const cooldown = this.lastBiometricFailure + FAILURE_LOCKOUT_MS - Date.now();
    if (cooldown > 0) await new Promise((r) => setTimeout(r, cooldown));
    if (!match) {
      await this.adbRun(['emu', 'finger', 'touch', '2']);
      this.lastBiometricFailure = Date.now();
      return;
    }
    // A matching touch ends the authentication. Under load the HAL's lockout after a failed attempt can
    // outlast the cooldown and the touch is dropped (the prompt keeps waiting; batch D 2026-11-13): touch
    // again until the authentication is no longer waiting.
    for (let touch = 1; ; touch++) {
      await this.adbRun(['emu', 'finger', 'touch', '1']);
      const until = Date.now() + MATCH_CONFIRM_MS;
      while (Date.now() < until) {
        if (!AUTH_STARTED.test(await this.shell('dumpsys fingerprint').catch(() => ''))) {
          this.lastBiometricFailure = 0;
          return;
        }
        await new Promise((r) => setTimeout(r, AUTH_POLL_MS));
      }
      if (touch >= MATCH_TOUCHES) break;
      this.logger.warn(`biometrics.match: the fingerprint authentication is still waiting ${MATCH_CONFIRM_MS}ms after the touch (dropped during the sensor's lockout?); touching again`);
    }
    this.lastBiometricFailure = 0;
  }

  /**
   * Accelerometer pushes through the emulator console: the usual detectors (react-native-shake, the dev
   * menu) want several strong sign changes within a few seconds (8 above 1.33 g within 3 s).
   */
  async shake(): Promise<void> {
    this.requireEmulator('shake');
    for (let i = 0; i < SHAKE_PUSHES; i++) {
      await this.adbRun(['emu', 'sensor', 'set', 'acceleration', i % 2 === 0 ? '20:9.8:0' : '-20:9.8:0']);
      await new Promise((r) => setTimeout(r, SHAKE_PUSH_MS));
    }
    await this.adbRun(['emu', 'sensor', 'set', 'acceleration', '0:9.81:0']);
  }

  /** Posted by @quiesco/native as the app: an emulator has no push service to deliver through (HU 2026-11-09). */
  async sendNotification(n: NotificationSpec, app: InAppControls): Promise<void> {
    const r = await app.postNotification(n);
    if (!r.supported) {
      throw new QuiescoError('ACTION_NOT_SUPPORTED', 'sendNotification on Android needs @quiesco/native ≥ Phase 6.7 in the app (it posts the notification as the app)', {
        action: 'sendNotification',
        platform: 'android',
        hint: 'rebuild the app with EXPO_PUBLIC_QUIESCO=1 (npx quiesco build): only an e2e build links @quiesco/native',
      });
    }
    if (r.enabled === false) {
      throw new QuiescoError('DEVICE_ERROR', 'sendNotification: the app may not show notifications; grant them (config permissions: [\'notifications\'], or app.device.setPermission(\'notifications\', \'grant\'))');
    }
  }

  /** A VIEW intent for the app, as another app sends it (issue #48): the app comes to the front with the link. */
  async openUrlFromOutside(url: string): Promise<void> {
    await this.shell(`am start -W -a android.intent.action.VIEW -d ${shq(url)} ${shq(this.pkg)}`);
  }

  /** Pulls the notification shade down and taps the notification whose text is `title` (uiautomator), waiting up to `timeoutMs` for it. */
  async openNotification(title: string, timeoutMs: number): Promise<void> {
    await this.shell('cmd statusbar expand-notifications');
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const nodes = parseUiNodes(await this.uiDump());
      const node = nodes.find((n) => n.text === title);
      if (node !== undefined) {
        await this.shell(`input tap ${(node.bounds.x1 + node.bounds.x2) >> 1} ${(node.bounds.y1 + node.bounds.y2) >> 1}`);
        return;
      }
      if (Date.now() > deadline) {
        await this.shell('cmd statusbar collapse').catch(() => undefined);
        const texts = nodes.map((n) => n.text).filter((t) => t !== '').slice(0, 12);
        throw new QuiescoError('DEVICE_ERROR', `openNotification: no notification "${title}" in the shade within ${timeoutMs}ms (texts there: ${texts.map((t) => JSON.stringify(t)).join(', ') || 'none'})`);
      }
      await new Promise((r) => setTimeout(r, NOTIFICATION_POLL_MS));
    }
  }

  /** Language-independent ids of the runtime permission dialog's buttons (findings 6.7 batch C). */
  readonly permissionDialog = {
    allow: ['com.android.permissioncontroller:id/permission_allow_button', 'com.android.permissioncontroller:id/permission_allow_foreground_only_button', 'com.android.permissioncontroller:id/permission_allow_one_time_button'],
    deny: ['com.android.permissioncontroller:id/permission_deny_button', 'com.android.permissioncontroller:id/permission_deny_and_dont_ask_again_button'],
  } as const;

  /**
   * What uiautomator sees on screen outside the app (a permission dialog is another app's activity), and the
   * app's own dialog windows (issue #49: DateTimePickerAndroid's dialog, a popup; a React Native Modal is one
   * too). The app's main window is React's, which the app.* calls reach.
   */
  async systemNodes(): Promise<SystemNode[]> {
    const nodes = parseUiNodes(await this.uiDump());
    const ownDialog = nodes.some((n) => n.package === this.pkg) && hasDialogWindow(await this.shell('dumpsys window windows').catch(() => ''), this.pkg);
    return nodes
      .map((n) => ({ n, text: n.text !== '' ? n.text : n.contentDesc !== '' ? n.contentDesc : n.hint }))
      .filter(({ n, text }) => (ownDialog || n.package !== this.pkg) && n.enabled && (text !== '' || n.resourceId !== ''))
      .map(({ n, text }) => ({ text, id: n.resourceId, bounds: n.bounds, ...(/EditText$/.test(n.className) ? { field: true } : {}) }));
  }

  async tapSystemNode(node: SystemNode): Promise<void> {
    const { x1, y1, x2, y2 } = node.bounds;
    await this.shell(`input tap ${(x1 + x2) >> 1} ${(y1 + y2) >> 1}`);
  }

  /**
   * Tap the field, then type (issue #51): printable ASCII as key events (`input text`); other text
   * (`input text` cannot send it) through the clipboard, set by @quiesco/native, and a paste key.
   */
  async typeSystemNode(node: SystemNode, text: string, app: InAppControls): Promise<void> {
    await this.tapSystemNode(node);
    if (text === '') return;
    // `input text` sends printable ASCII; it reads %s as a space and has no escape for a literal "%s".
    if (/^[\x20-\x7e]+$/.test(text) && !text.includes('%s')) {
      await this.shell(`input text ${shq(text.replace(/ /g, '%s'))}`);
      return;
    }
    if (!(await app.setClipboard(text)).supported) {
      throw new QuiescoError('ACTION_NOT_SUPPORTED', 'system.type on Android types ASCII only without @quiesco/native in the app (other text is pasted from the clipboard, which it sets)', {
        action: 'system.type',
        platform: 'android',
        hint: 'rebuild the app with EXPO_PUBLIC_QUIESCO=1 (npx quiesco build): only an e2e build links @quiesco/native',
      });
    }
    await this.shell('input keyevent KEYCODE_PASTE');
  }

  /** `input tap` at a point given in dp (the screen's density converts it). */
  async tapSystemPoint(x: number, y: number): Promise<void> {
    const scale = await this.pixelsPerDp();
    await this.shell(`input tap ${Math.round(x * scale)} ${Math.round(y * scale)}`);
  }

  private dpScale: number | null = null;

  /** `wm density` (e.g. 420) over Android's baseline 160. */
  private async pixelsPerDp(): Promise<number> {
    if (this.dpScale === null) {
      const out = await this.shell('wm density');
      const m = /Override density:\s*(\d+)/.exec(out) ?? /Physical density:\s*(\d+)/.exec(out);
      this.dpScale = m === null ? 1 : Number(m[1]) / 160;
    }
    return this.dpScale;
  }

  /**
   * Android's "<app> isn't responding" dialog (an ANR; under heavy load, often for System UI) covers the
   * app until someone answers it. Another app's dialog only: when the app under test itself hangs, that
   * is the test's finding (the dialog stays). A cheap window check first (`dumpsys window`, ~0.1 s); only when one is
   * up, the dialog's buttons are read (uiautomator) and "Wait" is tapped.
   */
  async dismissSystemAlerts(): Promise<string[]> {
    return (await this.dismissAnrDialogs()).closed;
  }

  /** dismissSystemAlerts, and the window list it last read (resetDeviceState goes on with it). */
  private async dismissAnrDialogs(): Promise<{ closed: string[]; windows: string }> {
    const closed: string[] = [];
    let windows = '';
    for (let round = 0; round < 3; round++) {
      windows = await this.shell('dumpsys window windows').catch(() => '');
      const anr = /Application Not Responding: ([\w.]+)/.exec(windows);
      if (anr === null) break;
      if (anr[1] === this.pkg) {
        // The app under test hangs: a real failure, not the machine's load. Leave the dialog to fail the test.
        this.logger.warn(`${this.serial}: Android reports that ${this.pkg} itself isn't responding (ANR); Quiesco leaves its dialog up`);
        break;
      }
      const nodes = parseUiNodes(await this.uiDump().catch(() => ''));
      const wait = nodes.find((n) => n.resourceId === 'android:id/aerr_wait') ?? nodes.find((n) => n.clickable && /^wait$/i.test(n.text));
      if (wait === undefined) break;
      const { x1, y1, x2, y2 } = wait.bounds;
      await this.shell(`input tap ${(x1 + x2) >> 1} ${(y1 + y2) >> 1}`);
      const who = anr[1] as string;
      closed.push(`"${who} isn't responding"`);
      this.logger.warn(
        `${this.serial}: Android showed "${who} isn't responding" over the app; Quiesco chose Wait. ` +
          `The machine is overloaded (load average ${os.loadavg().map((l) => l.toFixed(1)).join(' / ')}, ${os.cpus().length} CPUs): run fewer parallel workers.`,
      );
    }
    return { closed, windows };
  }

  /**
   * An AlertDialog of the app itself (Alert.alert) the previous scenario left open covers the app in the
   * next one (issue #128). A cheap window check first; with a dialog window up, its buttons are read
   * (uiautomator). An AlertDialog's buttons there: the app is started again. No button is pressed: React
   * Native lays them out by position, not by meaning (of three, the "negative" one is the middle one), and
   * a press runs its callback. Another dialog of the app (a Modal) goes away with the reset and stays.
   * Only between scenarios: within one, a dialog of the app covering what the test taps is the test's finding.
   */
  private async leftoverAppDialog(windows: string): Promise<boolean> {
    if (!hasDialogWindow(windows, this.pkg)) return false;
    const buttons = parseUiNodes(await this.uiDump().catch(() => '')).filter((n) => n.package === this.pkg && n.clickable && ALERT_DIALOG_BUTTONS.includes(n.resourceId));
    if (buttons.length === 0) return false;
    this.logger.warn(`${this.serial}: a dialog of the app left by the previous scenario is still up [${buttons.map((n) => n.text).join(', ')}]; starting the app again`);
    return true;
  }

  /**
   * The system's share sheet (Share.share) the previous scenario left open keeps the app paused behind it:
   * the reset then gets no answer for 15 s. Closed with Back.
   */
  private async dismissLeftoverChooser(windows: string): Promise<void> {
    if (!CHOOSER_WINDOW.test(windows)) return;
    this.logger.warn(`${this.serial}: the share sheet left by the previous scenario is still up; closing it with Back`);
    await this.shell('input keyevent KEYCODE_BACK').catch(() => undefined);
    const deadline = Date.now() + LEFTOVER_GONE_MS;
    while (Date.now() < deadline && CHOOSER_WINDOW.test(await this.shell('dumpsys window windows').catch(() => ''))) await new Promise((r) => setTimeout(r, LEFTOVER_POLL_MS));
  }

  async resetDeviceState(): Promise<StateChange> {
    const anr = await this.dismissAnrDialogs();
    // An ANR dialog was just closed: the list is from before that.
    const windows = anr.closed.length > 0 ? await this.shell('dumpsys window windows').catch(() => '') : anr.windows;
    await this.dismissLeftoverChooser(windows);
    // Restoring the font scale or the language recreates the activity again (see setFontScale).
    const relaunch = this.restore.has('fontScale') || this.restore.has('locale') || (await this.leftoverAppDialog(windows));
    for (const cmds of this.restore.values()) for (const c of cmds) await this.shell(c).catch(() => undefined);
    this.restore.clear();
    return { relaunch };
  }

  /** `settings get <ns> <key>`; `fallback` when unset ("null"). */
  private async settingValue(ns: string, key: string, fallback: string): Promise<string> {
    const v = (await this.shell(`settings get ${ns} ${key}`).catch(() => '')).trim();
    return v === '' || v === 'null' ? fallback : v;
  }

  async reversePort(port: number): Promise<void> {
    await this.adbRun(['reverse', `tcp:${port}`, `tcp:${port}`]);
  }

  async unreversePort(port: number): Promise<void> {
    await this.adbRun(['reverse', '--remove', `tcp:${port}`]).catch(() => undefined);
  }

  async terminate(): Promise<void> {
    await this.shell(`am force-stop ${shq(this.pkg)}`);
  }

  async grantPermissions(perms: readonly Permission[]): Promise<void> {
    for (const p of perms) {
      const names = ANDROID_PERMISSIONS[p];
      if (names === undefined) {
        this.logger.warn(`permission "${p}" is not supported on Android; skipped`);
        continue;
      }
      for (const n of names) {
        await this.shell(`pm grant ${shq(this.pkg)} ${n}`).catch((e: unknown) =>
          this.logger.warn(`cannot grant ${n} (is it declared in the app manifest?): ${(e as Error).message}`),
        );
      }
    }
  }

  async screenshot(): Promise<Buffer> {
    if (this.serial === null) throw new QuiescoError('DEVICE_ERROR', 'Android device not booted');
    const { stdout } = await this.exec(this.adb, ['-s', this.serial, 'exec-out', 'screencap', '-p']);
    return stdout;
  }

  async injectInput(input: HostInput): Promise<void> {
    switch (input.kind) {
      case 'back':
        await this.shell('input keyevent KEYCODE_BACK');
        return;
      case 'goBack':
        await this.closeKeyboard(input.keyboardDismissed === true);
        await this.shell('input keyevent KEYCODE_BACK');
        return;
      case 'navigate':
        await this.shell(`am start -W -a android.intent.action.VIEW -d ${shq(input.url)} ${shq(this.pkg)}`);
        return;
      default:
        throw new QuiescoError(
          'ACTION_NOT_SUPPORTED',
          `Real ${input.kind} input on Android needs @quiesco/native in the app (an e2e build with its config plugin); or set actions: { mode: 'js' }`,
          { action: input.kind, platform: 'android', hint: 'add @quiesco/native to the app and rebuild it with EXPO_PUBLIC_QUIESCO=1' },
        );
    }
  }

  /**
   * Issue #118: `goBack` is a back press for the screen. While the soft keyboard is on screen, a back
   * press only closes it; the agent closes it first only when React Native already reported it, and does
   * not wait for its hide animation. So ask the system: close a shown keyboard as a user would (one back
   * press), and wait until it has left the screen. A hardware keyboard has no keyboard window on screen,
   * so nothing changes there. `dismissedInApp`: the agent closed it on the way; only the wait is left.
   */
  private async closeKeyboard(dismissedInApp: boolean): Promise<void> {
    let ime = await this.imeState();
    if (!ime.onScreen) return;
    // Not when the agent closed it already: `mInputShown` is still true for a moment after that (measured:
    // up to 0.2 s), and the back press would go to the screen, the one for the screen then leave the app.
    if (ime.shown && !dismissedInApp) await this.shell('input keyevent KEYCODE_BACK');
    const deadline = Date.now() + KEYBOARD_GONE_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await this.sleep(KEYBOARD_POLL_MS);
      ime = await this.imeState();
      if (!ime.onScreen) return;
    }
    this.logger.debug(`goBack: the soft keyboard was still on screen after ${KEYBOARD_GONE_TIMEOUT_MS}ms`);
  }

  /** Whether the soft keyboard is shown (`shown`) and whether its window is on screen, hiding included. */
  private async imeState(): Promise<{ shown: boolean; onScreen: boolean }> {
    const out = await this.shell(IME_STATE).catch(() => '');
    return { shown: out.includes('mInputShown=true'), onScreen: out.includes('mImeShowing=true') };
  }

  // ---- Phase 6.9 artifacts ----

  /** `screenrecord` on the device, a new segment every 3 minutes; resolves once it runs. */
  async startVideo(basePath: string): Promise<void> {
    await this.stopVideo();
    const rec = { base: basePath, remotes: [] as string[], child: null as ChildLike | null, stopping: false };
    this.recording = rec;
    await this.recordSegment(rec);
  }

  private async recordSegment(rec: NonNullable<AndroidProvider['recording']>): Promise<void> {
    const remote = `/sdcard/quiesco-video-${Date.now()}-${rec.remotes.length}.mp4`;
    rec.remotes.push(remote);
    const child = (this.options.spawnProcess ?? spawnProcess)(this.adb, ['-s', this.requireSerial(), 'shell', 'screenrecord', '--bit-rate', '4000000', '--time-limit', String(SCREENRECORD_LIMIT_S), remote]);
    rec.child = child;
    let running = false;
    // The time limit ended this segment while the scenario goes on: record the next one. Not after a
    // segment that never ran (the screen is locked, another recording is running): the next would end the
    // same way, again and again for the rest of the scenario.
    child.once('exit', () => {
      if (running && !rec.stopping && this.recording === rec) void this.recordSegment(rec).catch((e: unknown) => this.logger.warn(`screenrecord: ${(e as Error).message}`));
    });
    // It prints nothing when it starts (findings 6.9): wait until its process is there.
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline && child.exitCode === null) {
      if ((await this.shell('pidof screenrecord').catch(() => '')).trim() !== '') {
        running = true;
        return;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    if (child.exitCode !== null) {
      // Nothing records: forget it, so the scenario's end does not wait for it or pull a file that is not there.
      rec.remotes.pop();
      if (this.recording === rec && rec.remotes.length === 0) this.recording = null;
      throw new QuiescoError('DEVICE_ERROR', 'screenrecord exited at once (is the screen locked or another recording running?)');
    }
    // Still starting after 5 s: it counts as running (as before).
    running = true;
  }

  /** SIGINT ends screenrecord (the file is complete when it exits), then the segments are pulled. */
  async stopVideo(): Promise<string[]> {
    const rec = this.recording;
    this.recording = null;
    if (rec === null) return [];
    rec.stopping = true;
    await this.shell('pkill -INT screenrecord').catch(() => undefined);
    if (rec.child !== null) await exited(rec.child);
    const files: string[] = [];
    for (const [i, remote] of rec.remotes.entries()) {
      const file = rec.remotes.length === 1 ? `${rec.base}.mp4` : `${rec.base}-${i + 1}.mp4`;
      try {
        await this.adbRun(['pull', remote, file], 60_000);
        files.push(file);
      } catch (e) {
        this.logger.warn(`pulling the video failed: ${(e as Error).message}`);
      }
      await this.shell(`rm -f ${shq(remote)}`).catch(() => undefined);
    }
    return files;
  }

  /** The app's logcat lines (by uid: it survives app restarts, its pid does not). */
  async startDeviceLogs(): Promise<void> {
    if (this.logcat !== null) return;
    const listing = await this.shell(`pm list packages -U ${shq(this.pkg)}`);
    const uid = new RegExp(`package:${this.pkg.replace(/\./g, '\\.')}\\s+uid:(\\d+)`).exec(listing)?.[1];
    if (uid === undefined) throw new QuiescoError('DEVICE_ERROR', `cannot find the uid of ${this.pkg} (pm list packages -U)`);
    const child = (this.options.spawnProcess ?? spawnProcess)(this.adb, ['-s', this.requireSerial(), 'logcat', '-v', 'threadtime', '-T', '1', `--uid=${uid}`]);
    child.stdout?.on('data', (d) => this.logs.write(d));
    this.logcat = child;
  }

  deviceLogs(since: number): string[] {
    return this.logs.since(since).filter((l) => !l.startsWith('--------- beginning of'));
  }

  private requireSerial(): string {
    if (this.serial === null) throw new QuiescoError('DEVICE_ERROR', 'Android device not booted (call boot() first)');
    return this.serial;
  }

  async shutdown(): Promise<void> {
    await this.stopVideo().catch(() => undefined);
    this.logcat?.kill('SIGINT');
    this.logcat = null;
    if (this.serial === null) return;
    await this.adbRun(['reverse', '--remove-all']).catch(() => undefined);
    if (this.bootedByUs && this.options.device?.shutdown === true) await this.adbRun(['emu', 'kill']).catch(() => undefined);
  }

  async diagnose(params: LaunchParams): Promise<string[]> {
    const lines: string[] = [];
    const reverse = await this.adbRun(['reverse', '--list']).catch((e: unknown) => `(adb reverse --list failed: ${(e as Error).message})`);
    lines.push(reverse.includes(`tcp:${params.port}`) ? `adb reverse for tcp:${params.port} is set.` : `adb reverse for tcp:${params.port} is MISSING (current: ${reverse.trim().split('\n').join('; ') || 'none'})`);
    const pid = await this.shell(`pidof ${shq(this.pkg)}`).catch(() => '');
    lines.push(pid.trim() !== '' ? `${this.pkg} is running (pid ${pid.trim()}).` : `${this.pkg} is NOT running — did it crash on start? Check \`adb logcat\`.`);
    return lines;
  }
}

/** `am broadcast` to SystemUI's demo mode; `extras` are key / value pairs. */
function demoBroadcast(command: string, extras: string[] = []): string {
  const pairs: string[] = [];
  for (let i = 0; i + 1 < extras.length; i += 2) pairs.push(`-e ${extras[i] as string} ${shq(extras[i + 1] as string)}`);
  return ['am broadcast -a com.android.systemui.demo -e command', command, ...pairs].join(' ');
}

function clipboardNeedsNative(action: string): QuiescoError {
  return new QuiescoError('ACTION_NOT_SUPPORTED', `${action} on Android needs @quiesco/native ≥ Phase 6.6 in the app (adb has no clipboard command)`, {
    action,
    platform: 'android',
    hint: 'rebuild the app with EXPO_PUBLIC_QUIESCO=1 (npx quiesco build): only an e2e build links @quiesco/native',
  });
}

/** Screen-lock PIN Quiesco sets for fingerprint enrollment (Android requires one) and removes again. */
const BIOMETRIC_PIN = '7357';
const ENROLL_TIMEOUT_MS = 60_000;
const ENROLL_STEP_MS = 400;
/** An authentication BiometricScheduler has started (state 2), i.e. listening to the sensor. */
const AUTH_STARTED = /FingerprintAuthenticationClient[^\n]*State: 2\b/;
const AUTH_WAIT_MS = 5_000;
/** The HAL's timed lockout after one failed attempt (about 500 ms measured), with a margin. */
const FAILURE_LOCKOUT_MS = 1_000;
/** How long a matching touch may take to end the authentication before it is repeated, and how often. */
const MATCH_CONFIRM_MS = 2_000;
const MATCH_TOUCHES = 3;
const AUTH_POLL_MS = 100;
const NOTIFICATION_POLL_MS = 300;
const SHAKE_PUSHES = 12;
const SHAKE_PUSH_MS = 80;

export interface UiNode {
  text: string;
  resourceId: string;
  /** The app the node belongs to. */
  package: string;
  clickable: boolean;
  enabled: boolean;
  bounds: { x1: number; y1: number; x2: number; y2: number };
  className: string;
  /** Accessibility label (content-desc) and placeholder (hint): what an empty field shows. */
  contentDesc: string;
  hint: string;
}

/** An AlertDialog's buttons: positive, negative, neutral. */
const ALERT_DIALOG_BUTTONS = ['android:id/button1', 'android:id/button2', 'android:id/button3'];
/** A window of the system's share sheet / "open with" chooser in `dumpsys window windows`. */
const CHOOSER_WINDOW = /Window\{\w+ u\d+ (?:com\.android\.intentresolver\/|android\/com\.android\.internal\.app\.(?:Chooser|Resolver)Activity)/;
/** How long leftover UI may take to go away once it is closed. */
const LEFTOVER_GONE_MS = 2_000;
const LEFTOVER_POLL_MS = 100;

/**
 * Whether `dumpsys window windows` shows a visible window of `pkg` other than its activity's main window
 * (TYPE_BASE_APPLICATION): a dialog or popup the app opened (findings L.E.0).
 */
export function hasDialogWindow(dumpsys: string, pkg: string): boolean {
  return dumpsys
    .split(/\n\s*Window #\d+ /)
    .some((w) => {
      const type = / ty=(\w+)/.exec(w)?.[1];
      return w.includes(`package=${pkg} `) && type !== undefined && type !== 'BASE_APPLICATION' && type !== 'APPLICATION_STARTING' && /mViewVisibility=0x0\b/.test(w);
    });
}

/** Nodes of a `uiautomator dump`. */
export function parseUiNodes(xml: string): UiNode[] {
  const nodes: UiNode[] = [];
  for (const m of xml.matchAll(/<node ([^>]*?)\/?>/g)) {
    const attrs = Object.fromEntries([...(m[1] as string).matchAll(/([\w-]+)="([^"]*)"/g)].map((a) => [a[1], a[2]]));
    const b = /\[(\d+),(\d+)\]\[(\d+),(\d+)\]/.exec(attrs['bounds'] ?? '');
    if (b === null) continue;
    nodes.push({
      text: attrs['text'] ?? '',
      resourceId: attrs['resource-id'] ?? '',
      package: attrs['package'] ?? '',
      clickable: attrs['clickable'] === 'true',
      enabled: attrs['enabled'] !== 'false',
      bounds: { x1: Number(b[1]), y1: Number(b[2]), x2: Number(b[3]), y2: Number(b[4]) },
      className: attrs['class'] ?? '',
      contentDesc: attrs['content-desc'] ?? '',
      hint: attrs['hint'] ?? '',
    });
  }
  return nodes;
}

/**
 * Settings' primary footer button (Next / More / I agree / Done): an enabled clickable node in the bottom
 * fifth of the screen whose center is in the right half. Secondary buttons (No thanks / Do it later) sit
 * on the left, and the screens that wait for the sensor only have those.
 */
export function primaryButton(nodes: readonly UiNode[]): { x: number; y: number } | null {
  const width = Math.max(0, ...nodes.map((n) => n.bounds.x2));
  const height = Math.max(0, ...nodes.map((n) => n.bounds.y2));
  for (const n of nodes) {
    if (!n.clickable || !n.enabled) continue;
    const x = (n.bounds.x1 + n.bounds.x2) >> 1;
    const y = (n.bounds.y1 + n.bounds.y2) >> 1;
    const area = (n.bounds.x2 - n.bounds.x1) * (n.bounds.y2 - n.bounds.y1);
    if (y > height * 0.8 && x > width / 2 && area < (width * height) / 4) return { x, y };
  }
  return null;
}
