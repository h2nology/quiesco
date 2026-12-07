/**
 * `quiesco build ios|android [--force] [--clean]` (issue #5): the e2e build of the app, written where the config's
 * `binaryPath` says, so `quiesco test` finds it. `expo prebuild` with EXPO_PUBLIC_QUIESCO=1, then
 * - iOS: `xcodebuild` for the simulator, with the derived data path, configuration and scheme read from
 *   `apps.ios.binaryPath` (`<derivedData>/Build/Products/<Configuration>-iphonesimulator/<Name>.app`);
 * - Android: `gradlew assemble<Variant>` (debug / release from `apps.android.binaryPath`), the APK copied to
 *   `binaryPath` when that is somewhere else.
 * A Debug build is skipped when its native inputs (app config, dependencies and their installed versions,
 * @quiesco/native's native sources) did not change since the last build and the binary is still there; `--force` builds anyway. Release builds
 * embed the JS bundle, so they are always built. `--clean` runs `expo prebuild --clean` (ios/ / android/ are
 * deleted and generated again) and so builds anyway too.
 *
 * A React Native app without Expo (no `expo` dependency) has native projects of its own, so nothing is
 * generated: `pod install` in ios/ (through Bundler when the project has a Gemfile.lock), or
 * React Native's autolinking list deleted in android/, then the same xcodebuild / gradle, all with
 * EXPO_PUBLIC_QUIESCO=1 (@quiesco/native is linked only then). It is always built (the native sources are
 * the project's, and the tools build incrementally); `--clean` deletes the build's own output first
 * (the derived data, or `gradlew clean`), never ios/ or android/.
 * With `appDir` (or `--app-dir`, issue #54) the app is built in that directory; `binaryPath` stays relative
 * to the working directory (the config's).
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import type { QuiescoConfig } from '@quiesco/core';
import { loadConfig } from '@quiesco/core';

import { APP_DIR_OPTION, appContext } from '../app-dir.js';
import { nativeProjects } from '../bare.js';
import type { CliContext } from '../context.js';
import { takeOption } from '../context.js';

export const BUILD_HELP = `Usage: quiesco build ios|android [--force] [--clean] [--app-dir <dir>]

Builds the app for e2e tests (EXPO_PUBLIC_QUIESCO=1: expo prebuild, then xcodebuild / gradle) and writes it
to apps.<platform>.binaryPath in quiesco.config. A Debug build is skipped when the native inputs (app config,
dependencies) did not change since the last one; --force builds anyway. --clean deletes ios/ / android/ and
generates them again (expo prebuild --clean; changes made by hand in them are lost), then builds. The app is the one in appDir
(quiesco.config) or --app-dir when the tests are in a package of their own.

In a React Native app without Expo nothing is generated: pod install (iOS) or a fresh autolinking list
(Android) with EXPO_PUBLIC_QUIESCO=1, then the same xcodebuild / gradle, every time. --clean deletes the
build's output first (the derived data / gradlew clean), not ios/ or android/.`;

export interface BuildDeps {
  loadConfig: (cwd: string) => Promise<QuiescoConfig>;
}

const defaultBuildDeps: BuildDeps = {
  loadConfig: async (cwd) => (await loadConfig({ cwd, worker: { workerIndex: 0, workerCount: 1 } })).config,
};

/** What `apps.ios.binaryPath` says about the xcodebuild that produces it, or null when it is not such a path. */
export function iosBuildTarget(binaryPath: string): { derivedData: string; configuration: string; name: string } | null {
  const m = /^(.*?)[\\/]Build[\\/]Products[\\/]([^\\/]+)-iphonesimulator[\\/]([^\\/]+)\.app[\\/]?$/.exec(binaryPath);
  if (m === null) return null;
  return { derivedData: m[1] as string, configuration: m[2] as string, name: m[3] as string };
}

/** The gradle variant for `apps.android.binaryPath`: release when the path says so, else debug. */
export function androidVariant(binaryPath: string): 'debug' | 'release' {
  return /(^|[\\/_-])release([\\/_.-]|$)/i.test(binaryPath) ? 'release' : 'debug';
}

const APP_CONFIGS = ['app.json', 'app.config.js', 'app.config.ts', 'app.config.mjs', 'app.config.cjs'];

/**
 * The native sources of @quiesco/native (its package.json `files`, kept in step by a test): a local
 * tarball or a patch can change them under the same version.
 */
export const QUIESCO_NATIVE_SOURCES = [
  'QuiescoNative.podspec',
  'ios/QSTouchInjector.h',
  'ios/QSTouchInjector.m',
  'ios/QuiescoNative.mm',
  'ios/QuiescoNativeImpl.swift',
  'android/build.gradle',
  'android/src/main/AndroidManifest.xml',
  'android/src/main/java/dev/quiesco/nativemodule/QuiescoNativeInit.kt',
  'android/src/main/java/dev/quiesco/nativemodule/QuiescoNativeModule.kt',
  'android/src/main/java/dev/quiesco/nativemodule/QuiescoNativePackage.kt',
];

/**
 * A hash of what goes into the native project: the app config files, every dependency with its
 * installed version (a native module upgrade changes the build; JS-only ones only cost a rebuild), and
 * the native sources of @quiesco/native.
 */
export function nativeFingerprint(ctx: CliContext, platform: 'ios' | 'android', binaryPath: string): string {
  const h = createHash('sha256');
  h.update(`${platform}\n${binaryPath}\n`);
  for (const f of APP_CONFIGS) {
    const text = ctx.readFile(path.join(ctx.cwd, f));
    if (text !== null) h.update(`${f}\n${text}\n`);
  }
  const pkg = JSON.parse(ctx.readFile(path.join(ctx.cwd, 'package.json')) ?? '{}') as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  const deps = { ...pkg.devDependencies, ...pkg.dependencies };
  for (const name of Object.keys(deps).sort()) {
    const installed = ctx.readFile(path.join(ctx.cwd, 'node_modules', name, 'package.json'));
    const version = installed === null ? '' : ((JSON.parse(installed) as { version?: string }).version ?? '');
    h.update(`${name}@${deps[name] ?? ''}=${version}\n`);
  }
  for (const f of QUIESCO_NATIVE_SOURCES) {
    const text = ctx.readFile(path.join(ctx.cwd, 'node_modules', '@quiesco/native', f));
    if (text !== null) h.update(`@quiesco/native/${f}\n${text}\n`);
  }
  return h.digest('hex').slice(0, 16);
}

export async function buildCommand(args: readonly string[], ctx: CliContext, deps: BuildDeps = defaultBuildDeps): Promise<number> {
  if (args.includes('-h') || args.includes('--help')) {
    ctx.out(BUILD_HELP);
    return 0;
  }
  const clean = args.includes('--clean');
  const force = clean || args.includes('--force');
  const appDirOpt = takeOption(args.filter((a) => a !== '--force' && a !== '--clean'), APP_DIR_OPTION);
  const rest = takeOption(appDirOpt.rest, '--platform');
  const unknown = rest.rest.find((a) => a.startsWith('-'));
  if (unknown !== undefined) {
    ctx.err(`quiesco build: unknown option ${unknown}\n\n${BUILD_HELP}`);
    return 2;
  }
  const extra = rest.value === undefined ? rest.rest.slice(1) : rest.rest;
  if (extra.length > 0) {
    ctx.err(`quiesco build: unexpected argument ${extra[0]}\n\n${BUILD_HELP}`);
    return 2;
  }
  const platform = rest.value ?? rest.rest[0];
  if (platform !== 'ios' && platform !== 'android') {
    ctx.err(`quiesco build: choose ios or android (quiesco build ios). The web needs no build: quiesco test starts the dev server, or build it with EXPO_PUBLIC_QUIESCO=1 (npx expo export --platform web; npx vite build in a project without Expo).`);
    return 2;
  }
  let config: QuiescoConfig;
  try {
    config = await deps.loadConfig(ctx.cwd);
  } catch (e) {
    ctx.err(`quiesco build: ${(e as Error).message}`);
    return 1;
  }
  const app = appContext(ctx, config, appDirOpt.value);
  const binaryPath = config.apps[platform]?.binaryPath;
  if (binaryPath === undefined) {
    ctx.err(`quiesco build: apps.${platform}.binaryPath is not set in quiesco.config: that is where the build goes (npx quiesco init writes it).`);
    return 2;
  }
  const ios = platform === 'ios' ? iosBuildTarget(binaryPath) : null;
  if (platform === 'ios' && ios === null) {
    ctx.err(`quiesco build: apps.ios.binaryPath must look like <dir>/Build/Products/Debug-iphonesimulator/<Name>.app (xcodebuild -derivedDataPath <dir>); it is ${binaryPath}`);
    return 2;
  }
  const pkg = JSON.parse(app.readFile(path.join(app.cwd, 'package.json')) ?? 'null') as Parameters<typeof nativeProjects>[1];
  // Also an app with Expo that keeps ios/ and android/ in git: `expo prebuild` would generate them anew.
  if ((await nativeProjects(app, pkg)) === 'own') return buildBare(ctx, app, platform, binaryPath, ios, clean);
  const release = platform === 'ios' ? !/^debug$/i.test(ios?.configuration ?? '') : androidVariant(binaryPath) === 'release';
  const binary = path.resolve(ctx.cwd, binaryPath);
  // Next to what @quiesco/agent/metro generates; the directory ignores itself.
  const stampDir = path.join(app.cwd, '.quiesco');
  const stampFile = path.join(stampDir, `build-${platform}.json`);
  const fingerprint = nativeFingerprint(app, platform, binaryPath);
  if (!force && !release && ctx.exists(binary)) {
    const stamp = ctx.readFile(stampFile);
    if (stamp !== null && (JSON.parse(stamp) as { fingerprint?: string }).fingerprint === fingerprint) {
      ctx.out(`quiesco build: ${binaryPath} is up to date (the app config, the dependencies and @quiesco/native's native sources did not change; --force builds anyway).`);
      return 0;
    }
  }

  const env = { ...ctx.env, EXPO_PUBLIC_QUIESCO: '1' };
  const prebuild = ['expo', 'prebuild', '--platform', platform, ...(clean ? ['--clean'] : [])];
  ctx.out(`quiesco build: ${prebuild.join(' ')} (EXPO_PUBLIC_QUIESCO=1)`);
  if (app !== ctx) ctx.out(`quiesco build: the app in ${app.cwd}`);
  let code = await ctx.run('npx', prebuild, { cwd: app.cwd, env });
  if (code !== 0) return fail(ctx, 'expo prebuild', code);

  if (ios !== null) {
    const workspace = path.join('ios', `${ios.name}.xcworkspace`);
    if (!app.exists(path.join(app.cwd, workspace))) {
      ctx.err(`quiesco build: ${workspace} not found after prebuild. The .app name in apps.ios.binaryPath must be the Xcode scheme (expo prebuild names it after expo.name).`);
      return 1;
    }
    // binaryPath (and so the derived data) is relative to the working directory; xcodebuild runs in the app.
    const derivedData = path.relative(app.cwd, path.resolve(ctx.cwd, ios.derivedData)) || '.';
    const xcode = ['-workspace', workspace, '-scheme', ios.name, '-configuration', ios.configuration, '-sdk', 'iphonesimulator', '-destination', 'generic/platform=iOS Simulator', '-derivedDataPath', derivedData, '-quiet', 'build'];
    ctx.out(`quiesco build: xcodebuild ${xcode.join(' ')}`);
    code = await ctx.run('xcodebuild', xcode, { cwd: app.cwd, env });
    if (code !== 0) return fail(ctx, 'xcodebuild', code);
  } else {
    const variant = androidVariant(binaryPath);
    const task = `assemble${variant === 'release' ? 'Release' : 'Debug'}`;
    const gradlew = ctx.platform === 'win32' ? 'gradlew.bat' : './gradlew';
    ctx.out(`quiesco build: ${gradlew} ${task} (in android/)`);
    code = await ctx.run(gradlew, [task], { cwd: path.join(app.cwd, 'android'), env });
    if (code !== 0) return fail(ctx, `gradle ${task}`, code);
    copyApk(app, variant, binary);
  }
  if (!ctx.exists(binary)) {
    ctx.err(`quiesco build: the build finished but ${binaryPath} is not there; check apps.${platform}.binaryPath.`);
    return 1;
  }
  if (!ctx.exists(path.join(stampDir, '.gitignore'))) ctx.writeFile(path.join(stampDir, '.gitignore'), '# Generated by Quiesco.\n*\n');
  ctx.writeFile(stampFile, `${JSON.stringify({ fingerprint, binaryPath, builtAt: new Date().toISOString() }, null, 2)}\n`);
  ctx.out(`quiesco build: ${binaryPath} is ready.`);
  return 0;
}

/** The Android SDK's APK for `variant`, copied to `binary` when binaryPath is somewhere else. */
function copyApk(app: CliContext, variant: string, binary: string): void {
  const output = path.join(app.cwd, 'android', 'app', 'build', 'outputs', 'apk', variant, `app-${variant}.apk`);
  if (path.resolve(output) !== binary) {
    fs.mkdirSync(path.dirname(binary), { recursive: true });
    fs.copyFileSync(output, binary);
  }
}

/** Where React Native's Gradle plugin keeps the autolinking list (until a lockfile changes). */
export const AUTOLINKING_CACHE = path.join('android', 'build', 'generated', 'autolinking');

/** The e2e build of an app with native projects of its own (no Expo, or ios/ and android/ in git), see the file comment. */
async function buildBare(
  ctx: CliContext,
  app: CliContext,
  platform: 'ios' | 'android',
  binaryPath: string,
  ios: ReturnType<typeof iosBuildTarget>,
  clean: boolean,
  remove: (dir: string) => void = (dir) => fs.rmSync(dir, { recursive: true, force: true }),
): Promise<number> {
  const env = { ...ctx.env, EXPO_PUBLIC_QUIESCO: '1' };
  const binary = path.resolve(ctx.cwd, binaryPath);
  if (app !== ctx) ctx.out(`quiesco build: the app in ${app.cwd}`);
  if (!app.exists(path.join(app.cwd, platform))) {
    ctx.err(`quiesco build: ${app.cwd} has no ${platform}/ directory. An app that does not use expo prebuild is built from its own native project.`);
    return 1;
  }
  let code: number;
  if (ios !== null) {
    const iosDir = path.join(app.cwd, 'ios');
    const derivedData = path.resolve(ctx.cwd, ios.derivedData);
    if (clean) {
      ctx.out(`quiesco build: deleting ${path.relative(ctx.cwd, derivedData) || '.'} (--clean)`);
      remove(derivedData);
    }
    // The Gemfile of React Native's template pins CocoaPods: use it when the project installed it.
    const bundler = app.exists(path.join(app.cwd, 'Gemfile.lock'));
    const [pod, podArgs] = bundler ? ['bundle', ['exec', 'pod', 'install']] : ['pod', ['install']];
    ctx.out(`quiesco build: ${[pod, ...podArgs].join(' ')} (in ios/, EXPO_PUBLIC_QUIESCO=1)`);
    code = await ctx.run(pod, podArgs, { cwd: iosDir, env });
    if (code !== 0) return fail(ctx, 'pod install', code);
    const workspace = path.join('ios', `${ios.name}.xcworkspace`);
    if (!app.exists(path.join(app.cwd, workspace))) {
      ctx.err(`quiesco build: ${workspace} not found. The .app name in apps.ios.binaryPath must be the Xcode workspace and scheme (ios/<Name>.xcworkspace).`);
      return 1;
    }
    const xcode = ['-workspace', workspace, '-scheme', ios.name, '-configuration', ios.configuration, '-sdk', 'iphonesimulator', '-destination', 'generic/platform=iOS Simulator', '-derivedDataPath', path.relative(app.cwd, derivedData) || '.', '-quiet', 'build'];
    ctx.out(`quiesco build: xcodebuild ${xcode.join(' ')}`);
    code = await ctx.run('xcodebuild', xcode, { cwd: app.cwd, env });
    if (code !== 0) return fail(ctx, 'xcodebuild', code);
  } else {
    // The list is kept until a lockfile changes: one made without the variable leaves @quiesco/native out.
    remove(path.join(app.cwd, AUTOLINKING_CACHE));
    const variant = androidVariant(binaryPath);
    const task = `assemble${variant === 'release' ? 'Release' : 'Debug'}`;
    const tasks = clean ? ['clean', task] : [task];
    const gradlew = ctx.platform === 'win32' ? 'gradlew.bat' : './gradlew';
    ctx.out(`quiesco build: ${gradlew} ${tasks.join(' ')} (in android/, EXPO_PUBLIC_QUIESCO=1)`);
    code = await ctx.run(gradlew, tasks, { cwd: path.join(app.cwd, 'android'), env });
    if (code !== 0) return fail(ctx, `gradle ${task}`, code);
    copyApk(app, variant, binary);
  }
  if (!ctx.exists(binary)) {
    ctx.err(`quiesco build: the build finished but ${binaryPath} is not there; check apps.${platform}.binaryPath.`);
    return 1;
  }
  ctx.out(`quiesco build: ${binaryPath} is ready.`);
  return 0;
}

function fail(ctx: CliContext, step: string, code: number): number {
  ctx.err(`quiesco build: ${step} failed (exit code ${code}).`);
  return code === 0 ? 1 : code;
}
