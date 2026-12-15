/**
 * `quiesco init [--platforms ios,android,web] [--runner vitest|jest|cucumber] [--packages <dir>] [--skip-install]`
 * (requirements.md §6.12): set Quiesco up in an Expo project, or in a React Native project without Expo
 * (no `expo` dependency: nothing of Expo is installed or run, see ../bare.ts). Without `--runner` it asks which test runner
 * to use when a person is at the terminal, and takes Vitest otherwise. Every step says what it did; existing files are never
 * overwritten — when one needs a change Quiesco cannot make safely, the step prints what to add.
 *
 * `--packages <dir>`: install Quiesco from the tarballs in <dir> (`pnpm pack` output) instead of the
 * npm registry, and point the packages' own @quiesco/* dependencies at those tarballs too.
 */
import path from 'node:path';

import type { BareApp, ProjectKind } from '../bare.js';
import { MIN_REACT_NATIVE, bareApp, nativeProjects, projectKind } from '../bare.js';
import type { CliContext, CliPlatform } from '../context.js';
import { PLATFORMS, takeFlag, takeOption } from '../context.js';
import { MIN_EXPO_SDK, UPGRADE_SDK_FIX, expoSdk } from '../expo-sdk.js';
import { installedVersion } from '../packages.js';
import { entryFile, htmlModuleEntry, registeredRoot, rootSourceFiles, wrapAppRegistryRoot, wrapRegisteredRoot, wrapViteConfig } from '../project.js';
import type { AppJson, InitStep, PackageJson, StepLog } from '../setup-steps.js';
import type { RunnerName } from '../runner.js';
import { RUNNER_LABELS, RUNNER_NAMES, RUNNER_PACKAGES, isRunnerName } from '../runner.js';
import { BARE_DEV, DEV, RUNTIME, WEB_DEV, detectPackageManager, ensureAppIds, ensureScripts, ensureTsconfig, execBin, firstScheme, installPackages, printSteps, readJson, runScript, writeJson } from '../setup-steps.js';
import { upgradeCommand } from './upgrade.js';
import { APP_DIR_OPTION, appContext } from '../app-dir.js';

export { detectPackageManager, findTarballs } from '../setup-steps.js';
export type { InitStep } from '../setup-steps.js';

const METRO_CONFIG = `// Learn more https://docs.expo.dev/guides/customizing-metro
const { getDefaultConfig } = require('expo/metro-config');
const { withQuiesco } = require('@quiesco/agent/metro');

// withQuiesco: the real agent when EXPO_PUBLIC_QUIESCO=1 (e2e builds), a no-op stub otherwise.
module.exports = withQuiesco(getDefaultConfig(__dirname));
`;

const VITE_CONFIGS = ['vite.config.ts', 'vite.config.mts', 'vite.config.js', 'vite.config.mjs'];

const BARE_METRO_CONFIG = `const { getDefaultConfig } = require('@react-native/metro-config');
const { withQuiesco } = require('@quiesco/agent/metro');

// withQuiesco: the real agent when EXPO_PUBLIC_QUIESCO=1 (e2e builds), a no-op stub otherwise.
module.exports = withQuiesco(getDefaultConfig(__dirname));
`;

/** The export of the community template's metro.config.js, which init wraps itself. */
const TEMPLATE_METRO_EXPORT = 'module.exports = mergeConfig(getDefaultConfig(__dirname), config);';

/**
 * Wrap the template's metro.config.js in withQuiesco(); null when the file is not the template's (init then
 * says what to add).
 */
export function wrapTemplateMetro(source: string): string | null {
  if (source.split(TEMPLATE_METRO_EXPORT).length !== 2) return null;
  const metroRequire = /^const \{[^}]*\} = require\('@react-native\/metro-config'\);\n/m;
  if (!metroRequire.test(source)) return null;
  return source
    .replace(metroRequire, (line) => `${line}const { withQuiesco } = require('@quiesco/agent/metro');\n`)
    .replace(TEMPLATE_METRO_EXPORT, '// withQuiesco: the real agent when EXPO_PUBLIC_QUIESCO=1 (e2e builds), a no-op stub otherwise.\nmodule.exports = withQuiesco(mergeConfig(getDefaultConfig(__dirname), config));');
}

/**
 * quiesco.config.mts of an app with native projects of its own (without Expo, or with it and ios/ and
 * android/ in git): a debug build that loads its JS from Metro, started the way the kind of project does.
 */
function bareQuiescoConfig(app: BareApp, platforms: readonly CliPlatform[], kind: ProjectKind = 'react-native'): string {
  const lines = [`import { defineConfig } from '@quiesco/core';`, '', 'export default defineConfig({', '  apps: {'];
  if (platforms.includes('ios')) {
    lines.push(
      '    ios: {',
      `      bundleId: '${app.bundleId ?? 'com.example.app'}',${app.bundleId === undefined ? ' // TODO: PRODUCT_BUNDLE_IDENTIFIER of the Xcode project' : ''}`,
      '      // Simulator build made with EXPO_PUBLIC_QUIESCO=1: `npx quiesco build ios` writes it here. The name is',
      '      // the Xcode scheme and workspace (ios/<Name>.xcworkspace).',
      `      binaryPath: 'ios/build/Build/Products/Debug-iphonesimulator/${app.name ?? 'App'}.app',${app.iosProject ? '' : ' // TODO: check the .app name'}`,
      '    },',
    );
  }
  if (platforms.includes('android')) {
    lines.push(
      '    android: {',
      `      package: '${app.androidPackage ?? 'com.example.app'}',${app.androidPackage === undefined ? ' // TODO: applicationId of android/app/build.gradle' : ''}`,
      "      // `npx quiesco build android` writes it here (EXPO_PUBLIC_QUIESCO=1).",
      "      binaryPath: 'android/app/build/outputs/apk/debug/app-debug.apk',",
      "      // A debug build loads its JS from Metro on the host's localhost.",
      '      reversePorts: [8081],',
      '    },',
    );
  }
  if (platforms.includes('web')) {
    lines.push(
      '    // The web build (Vite + react-native-web), from its dev server: quiesco test starts it when it is not',
      "    // running (npx vite). For a built one: web: { distDir: 'dist' }, made with EXPO_PUBLIC_QUIESCO=1 npx vite build.",
      "    web: { url: 'http://localhost:5173' },",
    );
  }
  lines.push('  },');
  if (platforms.some((p) => p !== 'web')) {
    lines.push(
      '  // The debug builds load their JS from Metro: quiesco test starts it when it is not running. Remove for',
      '  // release builds, which have their JS inside.',
      `  devServer: { url: 'http://localhost:8081', command: ['npx', ${kind === 'expo' ? "'expo'" : "'react-native'"}, 'start', '--port', '{port}'] },`,
      '  // Which simulator / emulator to use. Default: the booted one. To let Quiesco boot one, name it',
      '  // (`xcrun simctl list devices`, `emulator -list-avds`); `os` picks the runtime when several have it.',
      '  // devices: {',
      ...(platforms.includes('ios') ? ["  //   ios: { device: 'iPhone 17', os: '27.0' },"] : []),
      ...(platforms.includes('android') ? ["  //   android: { avd: 'Medium_Phone_API_37.0' },"] : []),
      '  // },',
    );
  }
  lines.push('});', '');
  return lines.join('\n');
}

/**
 * The `.app` that `expo prebuild` + xcodebuild produce: the Xcode project is named after `expo.name`,
 * reduced to ASCII letters and digits (as @expo/config-plugins' `sanitizedName` does; "my-app" ⇒ "myapp").
 * `exact` is false when the name has other characters: Expo transliterates some of them (ø ⇒ o), which
 * this does not attempt.
 */
export function iosAppName(name: string | undefined): { name: string; exact: boolean } {
  if (name === undefined) return { name: 'app', exact: false };
  const ascii = name
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/[\W_]+/g, '');
  return { name: ascii || 'app', exact: /^[\x20-\x7e]*$/.test(name) };
}

function quiescoConfig(app: AppJson, platforms: readonly CliPlatform[]): string {
  const scheme = firstScheme(app);
  const ios = iosAppName(app.expo?.name);
  const lines = [`import { defineConfig } from '@quiesco/core';`, '', 'export default defineConfig({', '  apps: {'];
  if (platforms.includes('ios')) {
    lines.push(
      '    ios: {',
      `      bundleId: '${app.expo?.ios?.bundleIdentifier ?? 'com.example.app'}',${app.expo?.ios?.bundleIdentifier === undefined ? ' // TODO: expo.ios.bundleIdentifier' : ''}`,
      '      // Simulator build made with EXPO_PUBLIC_QUIESCO=1: `npx quiesco build ios` writes it here (or an EAS e2e build).',
      `      binaryPath: 'ios/build/Build/Products/Debug-iphonesimulator/${ios.name}.app',${ios.exact ? '' : ' // TODO: check the .app name'}`,
      "      // A dev client loading JS from Metro (quiesco test starts it when it is not running). Remove for a bundled build.",
      "      devClient: { metroUrl: 'http://localhost:8081' },",
      '    },',
    );
  }
  if (platforms.includes('android')) {
    lines.push(
      '    android: {',
      `      package: '${app.expo?.android?.package ?? 'com.example.app'}',${app.expo?.android?.package === undefined ? ' // TODO: expo.android.package' : ''}`,
      "      // `npx quiesco build android` writes it here (EXPO_PUBLIC_QUIESCO=1).",
      "      binaryPath: 'android/app/build/outputs/apk/debug/app-debug.apk',",
      `      devClient: { scheme: '${scheme ?? 'myapp'}', metroUrl: 'http://localhost:8081' },${scheme === undefined ? ' // TODO: expo.scheme' : ''}`,
      '    },',
    );
  }
  if (platforms.includes('web')) {
    lines.push("    // Static export made with EXPO_PUBLIC_QUIESCO=1 npx expo export --platform web.", "    web: { distDir: 'dist' },");
  }
  lines.push('  },');
  const native = platforms.filter((p) => p !== 'web');
  if (native.length > 0) {
    lines.push(
      '  // Which simulator / emulator to use. Default: the booted one. To let Quiesco boot one, name it',
      '  // (`xcrun simctl list devices`, `emulator -list-avds`); `os` picks the runtime when several have it.',
      '  // devices: {',
      ...(native.includes('ios') ? ["  //   ios: { device: 'iPhone 17', os: '27.0' },"] : []),
      ...(native.includes('android') ? ["  //   android: { avd: 'Medium_Phone_API_37.0' },"] : []),
      '  // },',
    );
  }
  lines.push(
    '  // A decorative animation that runs for minutes (the default Expo template spins a glow on the home',
    "  // screen) never lets the screen settle: give it a testID and list it here.",
    "  // sync: { ignoreElements: ['logo-glow'] },",
    '});',
    '',
  );
  return lines.join('\n');
}

// No `paths`: cucumber-js already defaults to features/**/*.feature, and paths set here are merged with the
// ones given on the command line, so `quiesco test features/x.feature` would run every feature (issue #8).
const CUCUMBER_CONFIG = `export default {
  import: ['features/support/**/*.ts', 'features/step_definitions/**/*.ts'],
  format: ['progress'],
};
`;

const SUPPORT = `// this.app (the Quiesco driver) in every step, and the lifecycle hooks: one app session per run,
// a soft reset before each scenario, screenshot + element tree on failure.
//
// Step and support files run with Node's type stripping, not tsc: relative imports name the .ts file
// (import { TodoDriver } from './todo-driver.ts'), and TypeScript syntax that generates code is not
// supported (parameter properties such as constructor(private app: Driver), enum, namespace).
import '@quiesco/cucumber/register';
`;

const FEATURE = `Feature: The app starts
  Scenario: The home screen is shown
    Then the home screen is visible
`;

const STEPS = `import { Then } from '@cucumber/cucumber';
import type { QuiescoWorld } from '@quiesco/cucumber';

// Steps talk to the app through this.app and never wait or sleep: every call waits for the app to
// become idle first. Give the element testID="home" (or change the id here).
Then('the home screen is visible', async function (this: QuiescoWorld) {
  await this.app.expectVisible({ id: 'home' });
});
`;

const VITEST_CONFIG = `// Quiesco's e2e tests. quiesco(): one app session per worker, kept across files, run one file at a time
// (quiesco({ workers: N }) runs them on N devices); the platform tags (@ios, @android, @web …).
// quiescoPlugin(): the run's progress for \`quiesco test\` and \`quiesco ui\`.
import { quiesco, quiescoPlugin } from '@quiesco/vitest/config';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [quiescoPlugin()],
  test: {
    ...quiesco(),
    include: ['e2e/**/*.test.ts'],
    // Hooks shared by every test file (test.beforeEach …) go in a setup file: a module imported by several
    // files runs once per worker (files share their modules), so its hooks would only apply to the first.
    // setupFiles: ['e2e/setup.ts'],
  },
});
`;

const VITEST_TEST = `import { test } from '@quiesco/vitest';

// Tests talk to the app through the \`app\` fixture and never wait or sleep: every call waits for the app
// to become idle first. Give the element testID="home" (or change the id here).
test('the home screen is shown', async ({ app }) => {
  await app.expectVisible({ id: 'home' });
});
`;

const JEST_CONFIG = `// Quiesco's e2e tests. The preset: the Quiesco test environment (the global \`quiesco\`) and the reporter for
// \`quiesco test\` / \`quiesco ui\`. maxWorkers: N runs the files on N devices; testTimeout covers Quiesco's waits.
module.exports = {
  preset: '@quiesco/jest',
  rootDir: __dirname,
  testMatch: ['<rootDir>/e2e/**/*.test.js'],
  transform: {},
  maxWorkers: 1,
  testTimeout: 120_000,
};
`;

const JEST_TEST = `// Tests talk to the app through quiesco.app and never wait or sleep: every call waits for the app to
// become idle first. Give the element testID="home" (or change the id here).
test('the home screen is shown', async () => {
  await quiesco.app.expectVisible({ id: 'home' });
});
`;

/** Steps made in the app when the tests are elsewhere (--app-dir): they say where. */
function labelAppSteps(steps: InitStep[], from: number, appRel: string): void {
  for (let i = from; i < steps.length; i++) steps[i] = { ...(steps[i] as InitStep), what: `${appRel}: ${(steps[i] as InitStep).what}` };
}

/**
 * The config for tests in a directory of their own: `appDir`, and the build outputs where the app is
 * (`binaryPath` and `distDir` are relative to the config file, not to the app).
 */
export function configForAppDir(source: string, appRel: string): string {
  return source
    .replace('export default defineConfig({\n', `export default defineConfig({\n  // The app; the tests are here.\n  appDir: '${appRel}',\n`)
    .replace(/\b(binaryPath|distDir): '/g, `$1: '${appRel}/`);
}

const VITEST_CONFIGS = ['ts', 'mts', 'cts', 'js', 'mjs', 'cjs'].map((e) => `vitest.config.${e}`);
const JEST_CONFIGS = ['js', 'ts', 'mjs', 'cjs', 'json'].map((e) => `jest.config.${e}`);

export async function initCommand(args: readonly string[], ctx: CliContext): Promise<number> {
  if (args.includes('--upgrade')) return upgradeCommand(args.filter((a) => a !== '--upgrade'), ctx);
  let rest = [...args];
  const platformsOpt = takeOption(rest, '--platforms');
  rest = platformsOpt.rest;
  const packagesOpt = takeOption(rest, '--packages');
  rest = packagesOpt.rest;
  const skipInstall = takeFlag(rest, '--skip-install');
  rest = skipInstall.rest;
  const runnerOpt = takeOption(rest, '--runner');
  rest = runnerOpt.rest;
  const appDirOpt = takeOption(rest, APP_DIR_OPTION);
  rest = appDirOpt.rest;
  if (rest.length > 0) {
    ctx.err(`quiesco init: unknown arguments ${rest.join(' ')}`);
    return 2;
  }
  if (runnerOpt.value !== undefined && !isRunnerName(runnerOpt.value)) {
    ctx.err(`quiesco init: unknown runner "${runnerOpt.value}" (${RUNNER_NAMES.join(', ')}).`);
    return 2;
  }

  // The app's side (packages, app.json, Metro, the entry) goes to `appCtx`, the tests' side (config, runner,
  // a first test, scripts) to `ctx`: the same directory unless --app-dir names the app.
  const appCtx = appContext(ctx, null, appDirOpt.value);
  const separate = appCtx !== ctx;
  /** The app's directory in the config and the scripts, relative to the test project. */
  const appRel = path.relative(ctx.cwd, appCtx.cwd).split(path.sep).join('/');
  const pkgFile = path.join(appCtx.cwd, 'package.json');
  const pkg = readJson<PackageJson>(appCtx, pkgFile);
  const kind = projectKind(pkg);
  if (pkg === null || kind === null) {
    ctx.err(
      `quiesco init: ${appCtx.cwd} is not a React Native project (neither expo nor react-native is a dependency in package.json).${separate ? '' : ' Tests in a directory of their own: run it there with --app-dir <the app>.'}`,
    );
    return 1;
  }
  if (separate && readJson<PackageJson>(ctx, path.join(ctx.cwd, 'package.json')) === null) {
    ctx.err(`quiesco init: no package.json in ${ctx.cwd} (the test project): the runner and the e2e scripts go there. Create one (npm init -y) and run this again.`);
    return 1;
  }
  const bare = kind === 'react-native';
  // With Expo too when ios/ and android/ are in git: no config plugin, no IDs written into app.json.
  const ownNative = (await nativeProjects(appCtx, pkg)) === 'own';
  if (bare) {
    const rn = installedVersion(appCtx, 'react-native');
    const [major, minor] = (rn ?? '').split('.').map(Number);
    const [minMajor, minMinor] = MIN_REACT_NATIVE.split('.').map(Number) as [number, number];
    if (rn !== null && major !== undefined && minor !== undefined && (major < minMajor || (major === minMajor && minor < minMinor))) {
      ctx.err(`quiesco init: warning: this app is on React Native ${rn}. Quiesco supports React Native ${MIN_REACT_NATIVE} and later (the New Architecture is always on from ${MIN_REACT_NATIVE}).`);
    }
  } else {
    const sdk = expoSdk(appCtx, pkg.dependencies?.['expo'] ?? pkg.devDependencies?.['expo']);
    if (sdk !== null && sdk.sdk < MIN_EXPO_SDK) ctx.err(`quiesco init: warning: this app is on Expo SDK ${sdk.sdk} (expo ${sdk.version}). ${UPGRADE_SDK_FIX}`);
  }
  const hasWebDeps = pkg.dependencies?.['react-native-web'] !== undefined;
  // Without Expo the web build is the project's own (Vite): there when it has a Vite config.
  const viteConfig = bare ? VITE_CONFIGS.map((f) => path.join(appCtx.cwd, f)).find((f) => appCtx.exists(f)) : undefined;
  // Without Expo: the platforms the project has a native directory for, and the web when it has a web build.
  const bareNative = (['ios', 'android'] as const).filter((p) => appCtx.exists(path.join(appCtx.cwd, p)));
  const bareDefault: CliPlatform[] = [...(bareNative.length > 0 ? bareNative : (['ios', 'android'] as const)), ...(hasWebDeps && viteConfig !== undefined ? (['web'] as const) : [])];
  const platforms: CliPlatform[] =
    platformsOpt.value !== undefined
      ? platformsOpt.value.split(',').map((p) => {
          if (!(PLATFORMS as readonly string[]).includes(p)) throw new Error(`Unknown platform "${p}"`);
          return p as CliPlatform;
        })
      : bare
        ? bareDefault
        : ['ios', 'android', ...(hasWebDeps ? (['web'] as const) : [])];
  if (bare && platforms.includes('web') && !hasWebDeps) {
    ctx.err('quiesco init: the web needs react-native-web and a web build of the app (Vite); react-native-web is not a dependency of this project. Add them, or choose ios and / or android.');
    return 2;
  }

  const runner: RunnerName =
    runnerOpt.value !== undefined
      ? (runnerOpt.value as RunnerName)
      : ctx.interactive
        ? ((await ctx.choose(
            'Which test runner should drive Quiesco?',
            RUNNER_NAMES.map((r) => ({ value: r, label: RUNNER_LABELS[r] })),
            'vitest',
          )) as RunnerName)
        : 'vitest';

  const steps: InitStep[] = [];
  const log: StepLog = { ctx, steps, dryRun: false };
  // The app's steps; the same as `log` unless the app is elsewhere.
  const appLog: StepLog = { ...log, ctx: appCtx };
  const pm = detectPackageManager(ctx);

  // 1. Dependencies: one project, or the app's own packages in the app and the rest here.
  const dev = [...(ownNative ? BARE_DEV : DEV), ...RUNNER_PACKAGES[runner], ...(platforms.includes('web') ? WEB_DEV : [])];
  const inApp = (name: string): boolean => name === '@quiesco/expo-plugin';
  const sets: { log: StepLog; runtime: string[]; dev: string[] }[] = separate
    ? [
        { log: appLog, runtime: [...RUNTIME], dev: dev.filter(inApp) },
        { log, runtime: [], dev: dev.filter((n) => !inApp(n)) },
      ]
    : [{ log, runtime: [...RUNTIME], dev }];
  for (const set of sets) {
    const from = steps.length;
    const installed = await installPackages(set.log, {
      pm: detectPackageManager(set.log.ctx),
      runtime: set.runtime,
      dev: set.dev,
      ...(packagesOpt.value !== undefined ? { packagesDir: path.resolve(ctx.cwd, packagesOpt.value) } : {}),
      skipInstall: skipInstall.present,
    });
    if (!installed) return 1;
    if (set.log === appLog) labelAppSteps(steps, from, appRel);
  }
  const appStepsFrom = steps.length;

  // 2. Config plugin in app.json.
  const appFile = path.join(appCtx.cwd, 'app.json');
  const app = readJson<AppJson>(appCtx, appFile) ?? {};
  const native = ownNative ? bareApp(appCtx) : null;
  if (native !== null) {
    // Nothing is generated from an app config, so there is no plugin: the IDs are the native projects' own.
    const missing = [
      ...(platforms.includes('ios') && native.bundleId === undefined ? [`the bundle identifier (ios/${native.name ?? '<Name>'}.xcodeproj not found or without one)`] : []),
      ...(platforms.includes('android') && native.androidPackage === undefined ? ['the applicationId (android/app/build.gradle)'] : []),
    ];
    steps.push(
      missing.length === 0
        ? { status: 'skipped', what: 'app IDs', note: `read from the native projects (${[native.bundleId, native.androidPackage].filter((v, i, a) => v !== undefined && a.indexOf(v) === i).join(', ')})` }
        : { status: 'todo', what: 'app IDs', note: `could not read ${missing.join(' and ')}; set them in quiesco.config.mts` },
    );
  } else if (app.expo !== undefined) {
    const plugins = app.expo.plugins ?? [];
    if (plugins.some((p) => p === '@quiesco/expo-plugin' || (Array.isArray(p) && p[0] === '@quiesco/expo-plugin'))) {
      steps.push({ status: 'skipped', what: 'app.json', note: '@quiesco/expo-plugin already listed' });
    } else {
      app.expo.plugins = [...plugins, '@quiesco/expo-plugin'];
      writeJson(appCtx, appFile, app);
      steps.push({ status: 'updated', what: 'app.json', note: 'added "@quiesco/expo-plugin" to expo.plugins' });
    }
  } else {
    steps.push({ status: 'todo', what: 'app config', note: 'add "@quiesco/expo-plugin" to the plugins of your app config' });
  }

  // 2b. App IDs (issue #34): app.json without them builds an app with Expo's defaults, not the config's.
  const appWithIds = ownNative ? app : ensureAppIds(appLog, platforms);

  // 3. Metro.
  const metro = ['metro.config.js', 'metro.config.cjs', 'metro.config.mjs', 'metro.config.ts'].map((f) => path.join(appCtx.cwd, f)).find((f) => appCtx.exists(f));
  const wrappedMetro = bare && metro !== undefined ? wrapTemplateMetro(appCtx.readFile(metro) ?? '') : null;
  if (metro === undefined) {
    appCtx.writeFile(path.join(appCtx.cwd, 'metro.config.js'), bare ? BARE_METRO_CONFIG : METRO_CONFIG);
    steps.push({ status: 'created', what: 'metro.config.js', note: 'wrapped with withQuiesco()' });
  } else if ((appCtx.readFile(metro) ?? '').includes('withQuiesco')) {
    steps.push({ status: 'skipped', what: path.basename(metro), note: 'already uses withQuiesco()' });
  } else if (wrappedMetro !== null) {
    appCtx.writeFile(metro, wrappedMetro);
    steps.push({ status: 'updated', what: path.basename(metro), note: 'wrapped the exported config in withQuiesco()' });
  } else {
    steps.push({
      status: 'todo',
      what: path.basename(metro),
      note: "wrap the exported config: const { withQuiesco } = require('@quiesco/agent/metro'); module.exports = withQuiesco(config);",
    });
  }

  // 3b. Without Expo, the web build is Vite's: its config and its own entry (index.html names it).
  if (bare && platforms.includes('web')) {
    const add = "import { quiescoAgent } from '@quiesco/agent/vite' and put quiescoAgent() in plugins";
    const source = viteConfig !== undefined ? (appCtx.readFile(viteConfig) ?? '') : null;
    const wrappedVite = source !== null ? wrapViteConfig(source) : null;
    if (viteConfig === undefined || source === null) {
      steps.push({ status: 'todo', what: 'Vite config', note: `no vite.config found: the web build needs one (react-native aliased to react-native-web); ${add}` });
    } else if (source.includes('quiescoAgent')) {
      steps.push({ status: 'skipped', what: path.basename(viteConfig), note: 'already uses quiescoAgent()' });
    } else if (wrappedVite !== null) {
      appCtx.writeFile(viteConfig, wrappedVite);
      steps.push({ status: 'updated', what: path.basename(viteConfig), note: 'added quiescoAgent() to plugins' });
    } else {
      steps.push({ status: 'todo', what: path.basename(viteConfig), note: add });
    }
    const rel = htmlModuleEntry(appCtx.readFile(path.join(appCtx.cwd, 'index.html')) ?? '');
    const webEntry = rel !== null ? path.join(appCtx.cwd, rel) : null;
    const webSource = webEntry !== null ? appCtx.readFile(webEntry) : null;
    if (webEntry === null || webSource === null) {
      steps.push({ status: 'todo', what: 'web entry', note: "import '@quiesco/agent' on the first line of the web build's entry file (the module script of index.html)" });
    } else if (webSource.includes('@quiesco/agent')) {
      steps.push({ status: 'skipped', what: rel as string, note: 'already imports @quiesco/agent' });
    } else {
      appCtx.writeFile(webEntry, `import '@quiesco/agent'; // first: Quiesco hooks into React before the app loads\n${webSource}`);
      steps.push({ status: 'updated', what: rel as string, note: "added import '@quiesco/agent' as the first line" });
    }
  }

  // 4. Entry file: @quiesco/agent first.
  const latest = readJson<PackageJson>(appCtx, pkgFile) as PackageJson;
  // React Native's own entry is index.js whatever "main" says (the native projects name it).
  const main = bare ? (latest.main !== undefined && entryFile(appCtx, latest.main) !== null ? latest.main : 'index') : latest.main;
  if (main === undefined || /(^|\/)expo-router\/entry$/.test(main) || main === 'expo/AppEntry') {
    const entryFile = path.join(appCtx.cwd, 'index.ts');
    if (appCtx.exists(entryFile)) {
      steps.push({ status: 'todo', what: 'index.ts', note: `exists but "main" is ${main ?? 'unset'}; import '@quiesco/agent' on its first line and set "main": "index.ts"` });
    } else {
      const original = main ?? 'expo/AppEntry';
      appCtx.writeFile(
        entryFile,
        `// Must stay the first import: Quiesco's agent hooks into React before the app loads.\n// In builds without EXPO_PUBLIC_QUIESCO=1, metro.config.js swaps it for a no-op stub.\nimport '@quiesco/agent';\nimport '${original}';\n`,
      );
      latest.main = 'index.ts';
      writeJson(appCtx, pkgFile, latest);
      steps.push({ status: 'created', what: 'index.ts', note: `imports @quiesco/agent, then ${original}; package.json "main" set to index.ts` });
    }
  } else {
    const entry = entryFile(appCtx, main);
    const src = entry !== null ? (appCtx.readFile(entry) ?? '') : null;
    if (src === null || entry === null) {
      steps.push({ status: 'todo', what: 'entry file', note: `cannot find "${main}"; import '@quiesco/agent' on its first line` });
    } else {
      let next = src;
      const notes: string[] = [];
      if (!src.includes('@quiesco/agent')) {
        next = `import '@quiesco/agent'; // first: Quiesco hooks into React before the app loads\n${src}`;
        notes.push("added import '@quiesco/agent' as the first line");
      }
      // Issue #20: registerRootComponent(App) with a local App (the blank templates): wrap it here.
      const wrapped = wrapRegisteredRoot(appCtx, entry, next);
      if (wrapped !== null) {
        next = wrapped;
        notes.push(`wrapped ${registeredRoot(appCtx, entry, src)?.name ?? 'the root component'} in <QuiescoRoot>`);
      }
      // The same for AppRegistry.registerComponent(appName, () => App) (React Native's template).
      const registered = bare ? wrapAppRegistryRoot(next) : null;
      if (registered !== null) {
        next = registered.source;
        notes.push(`wrapped ${registered.name} in <QuiescoRoot>`);
      }
      if (next === src) {
        steps.push({ status: 'skipped', what: path.basename(entry), note: 'already imports @quiesco/agent' });
      } else {
        appCtx.writeFile(entry, next);
        steps.push({ status: 'updated', what: path.basename(entry), note: notes.join('; ') });
      }
    }
  }

  if (separate) labelAppSteps(steps, appStepsFrom, appRel);

  // 5. quiesco.config.mts (.mts: an ES module whatever package.json says), the runner's config, a first test.
  const write = (rel: string, content: string, note: string, alternatives: readonly string[] = [rel]): void => {
    const existing = alternatives.find((f) => ctx.exists(path.join(ctx.cwd, f)));
    if (existing !== undefined) {
      steps.push({ status: 'skipped', what: existing, note: 'already exists' });
      return;
    }
    ctx.writeFile(path.join(ctx.cwd, rel), content);
    steps.push({ status: 'created', what: rel, note });
  };
  const configSource = native !== null ? bareQuiescoConfig(native, platforms, kind) : quiescoConfig(appWithIds, platforms);
  write('quiesco.config.mts', separate ? configForAppDir(configSource, appRel) : configSource, `apps: ${platforms.join(', ')}${separate ? `; appDir: ${appRel}` : ''}`, ['quiesco.config.ts', 'quiesco.config.mts', 'quiesco.config.js', 'quiesco.config.mjs']);
  /** A config of the runner's own name may be the unit tests': then Quiesco's goes next to it and the scripts name it. */
  let testArgs = '';
  let firstTest: string;
  if (runner === 'cucumber') {
    write('cucumber.mjs', CUCUMBER_CONFIG, 'step files and format (features/**/*.feature by default)', ['cucumber.mjs', 'cucumber.js', 'cucumber.cjs', 'cucumber.json', 'cucumber.yaml', 'cucumber.yml']);
    write('features/package.json', '{ "type": "module" }\n', 'step files are ES modules');
    write('features/support/quiesco.ts', SUPPORT, 'this.app and the lifecycle hooks');
    write('features/app.feature', FEATURE, 'a first scenario');
    write('features/step_definitions/app.steps.ts', STEPS, 'its step');
    firstTest = 'features/step_definitions/app.steps.ts';
  } else {
    const [names, standard, e2eName, content] =
      runner === 'vitest' ? [VITEST_CONFIGS, 'vitest.config.mts', 'vitest.e2e.config.mts', VITEST_CONFIG] : [JEST_CONFIGS, 'jest.config.cjs', 'jest.e2e.config.cjs', JEST_CONFIG];
    const testPkg = separate ? readJson<PackageJson>(ctx, path.join(ctx.cwd, 'package.json')) : latest;
    const own = names.find((f) => ctx.exists(path.join(ctx.cwd, f))) ?? (runner === 'jest' && testPkg?.jest !== undefined ? 'package.json "jest"' : undefined);
    const configFile = own === undefined ? standard : e2eName;
    write(configFile, content, own === undefined ? 'Quiesco for the e2e tests in e2e/' : `next to ${own} (your unit tests'); the e2e scripts pass --config ${e2eName}`);
    if (own !== undefined) testArgs = `--config ${configFile}`;
    firstTest = runner === 'vitest' ? 'e2e/app.test.ts' : 'e2e/app.test.js';
    write(firstTest, runner === 'vitest' ? VITEST_TEST : JEST_TEST, 'a first test');
  }

  // 5b. tsconfig.json (issue #21): step files import each other with .ts (Node's type stripping needs it).
  if (runner === 'cucumber') ensureTsconfig(log);

  // 6. Scripts.
  ensureScripts(log, platforms, testArgs, kind, separate ? appRel : undefined);

  printSteps(ctx, steps);
  ctx.out('');
  ctx.out('Next:');
  const next: string[] = [];
  const finalMain = bare ? main : (readJson<PackageJson>(appCtx, pkgFile) as PackageJson).main;
  if (!rootSourceFiles(appCtx, finalMain).some((f) => (ctx.readFile(f) ?? '').includes('QuiescoRoot'))) {
    next.push(`Wrap the ${bare ? 'root component' : 'root layout'} in <QuiescoRoot> (import { QuiescoRoot } from '@quiesco/agent'): the app connects to Quiesco from it, and the soft reset remounts it.`);
  }
  next.push(`Give the home screen testID="home" (${firstTest} looks for it).`);
  if (platforms.includes('web')) next.push(`${execBin(pm, 'playwright install chromium')}, then ${runScript(pm, 'e2e:web')}`);
  next.forEach((line, i) => ctx.out(`  ${i + 1}. ${line}`));
  if (platforms.some((p) => p !== 'web')) {
    ctx.out(`  •  iOS / Android: ${runScript(pm, 'e2e:build:ios')} (or :android) builds the app into binaryPath, then ${runScript(pm, 'e2e:ios')}; quiesco test starts Metro when it is not running. \`${execBin(pm, 'quiesco doctor')}\` checks the setup.`);
  }
  if (bare && platforms.includes('web')) ctx.out('  •  Web: quiesco test starts the Vite dev server (npx vite) with EXPO_PUBLIC_QUIESCO=1 when it is not running; quiescoAgent() in vite.config puts the agent into that build only.');
  if (ownNative && platforms.some((p) => p !== 'web')) ctx.out(`  •  ${bare ? 'Without Expo' : 'ios/ and android/ are in git, so expo prebuild is not used'}: quiesco build runs pod install / gradle in your own ios/ and android/ with EXPO_PUBLIC_QUIESCO=1 (only then is @quiesco/native linked); a release build needs the same variable and, on Android, cleartext traffic to localhost allowed.`);
  else ctx.out('  •  A SYNC_TIMEOUT that names a decorative animation (the default template spins a glow): give it a testID and add it to sync.ignoreElements.');
  return 0;
}
