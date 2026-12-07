/**
 * `quiesco doctor [--platform ios|android|web] [--app-dir <dir>]` (requirements.md §6.12): check the
 * environment and the project's Quiesco setup. Every check says what is wrong and how to fix it; exit code
 * 1 when a check fails (warnings do not fail). With `appDir` (issue #54) the app's checks run in the app's
 * directory and the test setup's (runner, config, features) in the working directory.
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

import type { QuiescoConfig } from '@quiesco/core';
import { loadConfig, serverPort } from '@quiesco/core';

import { APP_DIR_OPTION, appContext, inApp } from '../app-dir.js';
import type { CliContext, CliPlatform } from '../context.js';
import { PLATFORMS, parsePlatform, takeOption } from '../context.js';
import type { NativeProjects } from '../bare.js';
import { MIN_REACT_NATIVE, bareApp, nativeProjects, projectKind } from '../bare.js';
import { MIN_EXPO_SDK, UPGRADE_SDK_FIX, expoSdk } from '../expo-sdk.js';
import { CLI_COMMANDS, installedVersion, isQuiescoPackage, scriptCommands } from '../packages.js';
import { rootSourceFiles } from '../project.js';
import { RUNNER_PACKAGES, projectRunner } from '../runner.js';

/** `info`: worth knowing, nothing is wrong (counted neither as a warning nor as a failure). */
export type CheckStatus = 'ok' | 'info' | 'warn' | 'fail';

export interface CheckResult {
  name: string;
  status: CheckStatus;
  detail: string;
  fix?: string;
}

export interface DoctorDeps {
  loadConfig: (cwd: string) => Promise<QuiescoConfig>;
  portFree: (port: number) => Promise<boolean>;
}

const MIN_NODE_MAJOR = 24;
const ICON: Record<CheckStatus, string> = { ok: '✅', info: 'ℹ️ ', warn: '⚠️ ', fail: '❌' };
/** How the fixes for older setups end (issues #34, #35). */
const UPGRADE_HINT = 'npx quiesco@latest init --upgrade fixes this';

interface PackageJson {
  main?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

function readJson<T>(ctx: CliContext, file: string): T | null {
  const text = ctx.readFile(file);
  if (text === null) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

function hasDep(pkg: PackageJson, name: string): boolean {
  return pkg.dependencies?.[name] !== undefined || pkg.devDependencies?.[name] !== undefined;
}

/** The entry module's first import / require target, ignoring comments. */
export function firstImport(source: string): string | null {
  const stripped = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const m = /(?:^|\n)\s*(?:import\s+(?:[^'"]*?\s+from\s+)?|(?:const|let|var)\s+[^=]+=\s*require\(|require\()\s*['"]([^'"]+)['"]/.exec(stripped);
  return m?.[1] ?? null;
}

function androidTool(ctx: CliContext, rel: string, name: string): string {
  const home = ctx.env['ANDROID_HOME'] ?? ctx.env['ANDROID_SDK_ROOT'];
  if (home !== undefined) {
    const p = path.join(home, rel);
    if (ctx.exists(p)) return p;
  }
  return name;
}

function expoCheck(ctx: CliContext, pkg: PackageJson): CheckResult {
  if (projectKind(pkg) === 'react-native') {
    // Without Expo: React Native's own version decides (the New Architecture).
    const rn = installedVersion(ctx, 'react-native');
    const [major, minor] = (rn ?? '').split('.').map(Number);
    const [minMajor, minMinor] = MIN_REACT_NATIVE.split('.').map(Number) as [number, number];
    const old = rn !== null && major !== undefined && minor !== undefined && (major < minMajor || (major === minMajor && minor < minMinor));
    const detail = `react-native ${rn ?? `${pkg.dependencies?.['react-native'] ?? pkg.devDependencies?.['react-native'] ?? ''} (not installed)`}, without Expo`;
    return old
      ? { name: 'React Native project', status: 'fail', detail, fix: `Quiesco supports React Native ${MIN_REACT_NATIVE} and later (the New Architecture is always on from ${MIN_REACT_NATIVE}). Upgrade the app (https://react-native-community.github.io/upgrade-helper/).` }
      : { name: 'React Native project', status: 'ok', detail };
  }
  if (!hasDep(pkg, 'expo')) return { name: 'React Native project', status: 'fail', detail: 'neither expo nor react-native is a dependency', fix: 'Quiesco tests React Native apps, with or without Expo; run it in one (npx create-expo-app, or npx @react-native-community/cli init).' };
  const declared = pkg.dependencies?.['expo'] ?? pkg.devDependencies?.['expo'];
  const sdk = expoSdk(ctx, declared);
  if (sdk === null) return { name: 'Expo project', status: 'ok', detail: `expo ${declared ?? ''}` };
  const detail = `expo ${sdk.version} (SDK ${sdk.sdk}${sdk.installed ? '' : ', not installed'})`;
  return sdk.sdk >= MIN_EXPO_SDK ? { name: 'Expo project', status: 'ok', detail } : { name: 'Expo project', status: 'fail', detail, fix: UPGRADE_SDK_FIX };
}

/**
 * The app (expo, @quiesco/agent, config plugin, Metro, entry) in `app`, the test setup (runner packages,
 * older inits' files) in `ctx`: the same directory unless appDir is set (issue #54).
 */
function projectChecks(ctx: CliContext, app: CliContext, native: NativeProjects): CheckResult[] {
  const results: CheckResult[] = [];
  const separate = app !== ctx;
  const pkg = readJson<PackageJson>(app, path.join(app.cwd, 'package.json'));
  if (pkg === null) {
    return [
      {
        name: 'project',
        status: 'fail',
        detail: `no package.json in ${app.cwd}`,
        fix: separate ? 'appDir (quiesco.config) or --app-dir must name the app\'s directory.' : 'Run quiesco in the app\'s directory, or set appDir in quiesco.config to where the app is.',
      },
    ];
  }
  const testPkg = separate ? readJson<PackageJson>(ctx, path.join(ctx.cwd, 'package.json')) : pkg;
  results.push(expoCheck(app, pkg));
  // The app has the agent; the test project has the runner the commands use without --runner, with
  // Quiesco's integration and the runner itself.
  const runnerPkgs = RUNNER_PACKAGES[projectRunner(ctx)];
  const missing = [
    ...(hasDep(pkg, '@quiesco/agent') ? [] : [`@quiesco/agent${separate ? ` (in ${inApp(ctx, app)})` : ''}`]),
    ...runnerPkgs.filter((d) => testPkg === null || !hasDep(testPkg, d)),
  ];
  results.push(
    missing.length === 0
      ? { name: 'Quiesco packages', status: 'ok', detail: ['@quiesco/agent', ...runnerPkgs].join(', ') }
      : { name: 'Quiesco packages', status: 'fail', detail: `missing ${missing.join(', ')}`, fix: 'Run `npx quiesco init`, or install them.' },
  );

  results.push(...versionChecks(ctx, [{ ctx: app, pkg }, ...(separate && testPkg !== null ? [{ ctx, pkg: testPkg }] : [])]));
  results.push(...legacyChecks(ctx));

  const bare = projectKind(pkg) === 'react-native';
  const appJson = readJson<{ expo?: { plugins?: unknown[] } }>(app, path.join(app.cwd, 'app.json'));
  const plugins = appJson?.expo?.plugins ?? [];
  const listed = listsQuiescoPlugin(plugins);
  const dynamic = ['app.config.ts', 'app.config.js', 'app.config.mjs'].some((f) => app.exists(path.join(app.cwd, f)));
  // With Expo and ios/ and android/ in git: nothing is generated from the app config, so no plugin either.
  if (!bare && native === 'own') results.push({ name: 'native projects', status: 'ok', detail: "the project's own (ios/ or android/ is in git): built without expo prebuild, app IDs read from them" });
  // Without Expo there is no app config and no plugin to list.
  if (native === 'prebuild') results.push(
    listed
      ? { name: 'config plugin', status: 'ok', detail: '@quiesco/expo-plugin in app.json' }
      : dynamic
        ? { name: 'config plugin', status: 'warn', detail: 'app.config.* found; cannot check its plugins', fix: 'Make sure "@quiesco/expo-plugin" is in plugins (native e2e builds need it).' }
        : { name: 'config plugin', status: 'warn', detail: '@quiesco/expo-plugin is not in app.json plugins', fix: 'Add "@quiesco/expo-plugin" to expo.plugins (needed for iOS / Android e2e builds, not for web).' },
  );

  const metro = ['metro.config.js', 'metro.config.cjs', 'metro.config.mjs', 'metro.config.ts'].map((f) => path.join(app.cwd, f)).find((f) => app.exists(f));
  const metroSrc = metro !== undefined ? app.readFile(metro) : null;
  results.push(
    metroSrc !== null && metroSrc.includes('withQuiesco')
      ? { name: 'Metro', status: 'ok', detail: `${path.basename(metro as string)} uses withQuiesco()` }
      : {
          name: 'Metro',
          status: 'fail',
          detail: metro === undefined ? 'no metro.config.js' : `${path.basename(metro)} does not use withQuiesco()`,
          fix: "Wrap the exported config: module.exports = withQuiesco(getDefaultConfig(__dirname)) with const { withQuiesco } = require('@quiesco/agent/metro'). Without it production bundles keep the agent and e2e bundles start it too late.",
        },
  );

  // Without Expo the web build is Vite's: its config needs the plugin as Metro's needs withQuiesco().
  const vite = bare ? ['vite.config.ts', 'vite.config.mts', 'vite.config.js', 'vite.config.mjs'].map((f) => path.join(app.cwd, f)).find((f) => app.exists(f)) : undefined;
  if (vite !== undefined && pkg.dependencies?.['react-native-web'] !== undefined) {
    results.push(
      (app.readFile(vite) ?? '').includes('quiescoAgent')
        ? { name: 'Vite', status: 'ok', detail: `${path.basename(vite)} uses quiescoAgent()` }
        : {
            name: 'Vite',
            status: 'fail',
            detail: `${path.basename(vite)} does not use quiescoAgent()`,
            fix: "Add it to plugins: import { quiescoAgent } from '@quiesco/agent/vite'. Without it production web builds keep the agent.",
          },
    );
  }

  // React Native's own entry is index.js (the native projects name it), whatever "main" says.
  const main = bare ? bareMain(app, pkg.main) : pkg.main;
  if (main === undefined || /(^|\/)expo-router\/entry$/.test(main) || main === 'expo/AppEntry') {
    results.push({
      name: 'entry file',
      status: 'fail',
      detail: main === undefined ? 'package.json has no "main"' : `"main" is ${main}`,
      fix: "Create index.ts with `import '@quiesco/agent';` as the first line followed by the original entry (e.g. `import 'expo-router/entry';`), and set \"main\": \"index.ts\".",
    });
  } else {
    const entry = [main, `${main}.ts`, `${main}.tsx`, `${main}.js`].map((f) => path.join(app.cwd, f)).find((f) => app.exists(f));
    const src = entry !== undefined ? app.readFile(entry) : null;
    const first = src !== null ? firstImport(src) : null;
    results.push(
      first === '@quiesco/agent'
        ? { name: 'entry file', status: 'ok', detail: `${main} imports @quiesco/agent first` }
        : src !== null && src.includes('@quiesco/agent')
          ? { name: 'entry file', status: 'warn', detail: `${main} imports @quiesco/agent, but not first`, fix: "Move `import '@quiesco/agent';` to the first line, before anything that loads React Native." }
          : { name: 'entry file', status: 'fail', detail: `${main} does not import @quiesco/agent`, fix: "Add `import '@quiesco/agent';` as its first line." },
    );
  }
  return results;
}

/**
 * Issue #17: every Quiesco package in package.json is installed at one version, and every `quiesco <cmd>`
 * in the scripts exists in it. With appDir (issue #54) the app's and the test project's packages together.
 */
function versionChecks(ctx: CliContext, projects: readonly { ctx: CliContext; pkg: PackageJson }[]): CheckResult[] {
  const results: CheckResult[] = [];
  const declared = projects.flatMap((p) =>
    [...new Set([...Object.keys(p.pkg.dependencies ?? {}), ...Object.keys(p.pkg.devDependencies ?? {})])].filter(isQuiescoPackage).map((name) => ({ name, dir: p.ctx })),
  );
  const names = [...new Set(declared.map((d) => d.name))].sort();
  if (names.length === 0) return results;
  const installed = declared
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((d) => ({ name: d.dir === ctx ? d.name : `${d.name} (${inApp(ctx, d.dir)})`, version: installedVersion(d.dir, d.name) }));
  const missing = installed.filter((p) => p.version === null).map((p) => p.name);
  const versions = [...new Set(installed.flatMap((p) => (p.version !== null ? [p.version] : [])))];
  const list = installed.map((p) => `${p.name} ${p.version ?? '(not installed)'}`).join(', ');
  let project: string | undefined;
  if (missing.length > 0) {
    results.push({ name: 'Quiesco versions', status: 'fail', detail: `not installed: ${missing.join(', ')}`, fix: 'Install the dependencies (npm install / pnpm install).' });
  } else if (versions.length > 1) {
    const newest = [...versions].sort(compareVersions).at(-1) as string;
    results.push({
      name: 'Quiesco versions',
      status: 'fail',
      detail: `different versions: ${list}`,
      fix: `Quiesco's packages are released together and only work with the same version. Install one version of all of them, e.g. ${names.map((n) => `${n}@${newest}`).join(' ')}, or upgrade them all with npx quiesco@latest init --upgrade.`,
    });
  } else {
    project = versions[0] as string;
    results.push(
      project === ctx.version
        ? { name: 'Quiesco versions', status: 'ok', detail: `${names.length} packages at ${project}` }
        : {
            name: 'Quiesco versions',
            status: 'warn',
            detail: `the project has ${project}; this doctor is ${ctx.version}`,
            fix: "Run the project's own CLI (npx quiesco doctor in the project directory), or upgrade the project with npx quiesco@latest init --upgrade.",
          },
    );
  }
  const unknown = projects.flatMap((p) => scriptCommands(p.pkg.scripts)).filter((c) => !(CLI_COMMANDS as readonly string[]).includes(c.command));
  if (unknown.length > 0) {
    results.push({
      name: 'scripts',
      status: 'fail',
      detail: unknown.map((c) => `"${c.script}" runs \`quiesco ${c.command}\``).join(', '),
      fix: `quiesco ${ctx.version} has no such command (it has ${CLI_COMMANDS.join(', ')}). ${project !== undefined && project !== ctx.version ? `The project has Quiesco ${project}; upgrade it, or ` : ''}Fix the script.`,
    });
  }
  return results;
}

const CUCUMBER_FILES = ['cucumber.mjs', 'cucumber.js', 'cucumber.cjs', 'cucumber.json', 'cucumber.yaml', 'cucumber.yml'];
const CONFIG_FILES = ['quiesco.config.mts', 'quiesco.config.ts', 'quiesco.config.mjs', 'quiesco.config.js'];
const DYNAMIC_APP_CONFIGS = ['app.config.ts', 'app.config.js', 'app.config.mjs', 'app.config.cjs'];

/** The first step / support file under features/ that imports a relative .ts file, or null. */
function tsImport(ctx: CliContext): string | null {
  const dir = path.join(ctx.cwd, 'features');
  let files: string[];
  try {
    files = (fs.readdirSync(dir, { recursive: true }) as string[]).filter((f) => /\.[cm]?tsx?$/.test(f) && !f.split(path.sep).includes('node_modules'));
  } catch {
    return null;
  }
  const relTs = /(?:from\s+|import\s*\(?\s*)['"]\.{1,2}\/[^'"]+\.[cm]?tsx?['"]/;
  return files.find((f) => relTs.test(ctx.readFile(path.join(dir, f)) ?? '')) ?? null;
}

/**
 * Issue #35: files written by older inits that the current one writes differently. Reported only when
 * something is wrong.
 */
function legacyChecks(ctx: CliContext): CheckResult[] {
  const results: CheckResult[] = [];
  const cucumber = CUCUMBER_FILES.find((f) => ctx.exists(path.join(ctx.cwd, f)));
  if (cucumber !== undefined && /\bpaths\b["']?\s*:/.test(ctx.readFile(path.join(ctx.cwd, cucumber)) ?? '')) {
    results.push({
      name: 'cucumber paths',
      status: 'warn',
      detail: `${cucumber} sets paths`,
      fix: `cucumber-js adds them to the files given on the command line, so quiesco test features/x.feature runs every feature. Remove the line (features/**/*.feature is the default); ${UPGRADE_HINT}.`,
    });
  }
  const tsconfig = ctx.readFile(path.join(ctx.cwd, 'tsconfig.json'));
  if (tsconfig !== null && !/"allowImportingTsExtensions"\s*:\s*true/.test(tsconfig)) {
    const importer = tsImport(ctx);
    if (importer !== null) {
      results.push({
        name: 'tsconfig',
        status: 'fail',
        detail: `features/${importer} imports a .ts file, and tsconfig.json does not set allowImportingTsExtensions`,
        fix: `Add "allowImportingTsExtensions": true to compilerOptions: tsc fails with TS5097 without it (step files must name the .ts file for Node's type stripping); ${UPGRADE_HINT}.`,
      });
    }
  }
  return results;
}

/** e2e builds have a script for each native platform in the config (older inits did not write them). */
function buildScriptChecks(pkg: PackageJson | null, config: QuiescoConfig): CheckResult[] {
  const scripts = Object.values(pkg?.scripts ?? {});
  return (['ios', 'android'] as const)
    .filter((p) => config.apps[p] !== undefined && !scripts.some((s) => new RegExp(`\\bquiesco build ${p}\\b`).test(s)))
    .map((p) => ({
      name: 'build scripts',
      status: 'info' as const,
      detail: `no script runs quiesco build ${p}`,
      fix: `Add "e2e:build:${p}": "quiesco build ${p}" to package.json (or run npx quiesco build ${p}); ${UPGRADE_HINT}.`,
    }));
}

interface AppJsonIds {
  expo?: { scheme?: string | string[]; ios?: { bundleIdentifier?: string }; android?: { package?: string } };
}

type ExpoIds = NonNullable<AppJsonIds['expo']> & { plugins?: unknown[] };

function listsQuiescoPlugin(plugins: readonly unknown[]): boolean {
  return plugins.some((p) => p === '@quiesco/expo-plugin' || (Array.isArray(p) && p[0] === '@quiesco/expo-plugin'));
}


/**
 * The app config as Expo resolves it (issue #96: app.config.ts on top of app.json), with the environment of
 * an e2e build (EXPO_PUBLIC_QUIESCO=1). Null when `expo config` fails (it may need variables that are not
 * set) or prints something else than JSON.
 */
async function resolveAppConfig(app: CliContext): Promise<ExpoIds | null> {
  const r = await app.exec('npx', ['expo', 'config', '--json', '--type', 'public'], { cwd: app.cwd, env: { ...process.env, EXPO_PUBLIC_QUIESCO: '1' } }).catch(() => null);
  if (r === null || r.code !== 0) return null;
  try {
    const config: unknown = JSON.parse(r.stdout);
    return typeof config === 'object' && config !== null && !Array.isArray(config) ? (config as ExpoIds) : null;
  } catch {
    return null;
  }
}

/**
 * Issue #94: the native-module tracker needs the build to wrap native modules. Turned on in the config
 * without that, it counts nothing (the run warns too, once it connects).
 */
function nativeModuleChecks(app: CliContext, config: QuiescoConfig): CheckResult[] {
  if (config.sync?.trackers?.['native-module'] !== true) return [];
  const metro = ['metro.config.js', 'metro.config.cjs', 'metro.config.mjs', 'metro.config.ts'].map((f) => app.readFile(path.join(app.cwd, f))).find((src) => src !== null) ?? '';
  const scripts = Object.values(readJson<PackageJson>(app, path.join(app.cwd, 'package.json'))?.scripts ?? {});
  const wraps = /nativeModules\s*:\s*true/.test(metro) || [metro, ...scripts].some((s) => /EXPO_PUBLIC_QUIESCO_NATIVE_MODULES=1/.test(s));
  if (wraps) return [];
  return [
    {
      name: 'native-module tracker',
      status: 'warn',
      detail: "sync.trackers sets 'native-module': true, and metro.config does not pass nativeModules: true to withQuiesco()",
      fix: 'Build the app with withQuiesco(config, { nativeModules: true }) (or EXPO_PUBLIC_QUIESCO_NATIVE_MODULES=1); without it the tracker counts nothing. With it, the tracker is on by default.',
    },
  ];
}

/**
 * Issue #34: quiesco.config names the app that the build makes. Compared with app.json (what expo prebuild
 * uses) and, when they exist, with the prebuilt Android project and the iOS build. Placeholders left by
 * init fail.
 */
async function appIdChecks(ctx: CliContext, app: CliContext, config: QuiescoConfig, resolvedAppConfig: () => Promise<ExpoIds | null>): Promise<CheckResult[]> {
  const { ios, android } = config.apps;
  if (ios === undefined && android === undefined) return [];
  const configFile = CONFIG_FILES.find((f) => ctx.exists(path.join(ctx.cwd, f)));
  const todos = [...((configFile !== undefined ? ctx.readFile(path.join(ctx.cwd, configFile)) : null) ?? '').matchAll(/\/\/ TODO: (expo\.[\w.]+)/g)].map((m) => m[1] as string);
  if (todos.length > 0) {
    return [
      {
        name: 'app IDs',
        status: 'fail',
        detail: `${configFile as string} still has init's placeholders (TODO: ${todos.join(', ')})`,
        fix: `Set the IDs in app.json (expo.ios.bundleIdentifier, expo.android.package, expo.scheme) and the same values in quiesco.config; ${UPGRADE_HINT}.`,
      },
    ];
  }
  if ((await nativeProjects(app, readJson<PackageJson>(app, path.join(app.cwd, 'package.json')))) === 'own') return bareAppIdChecks(app, config);
  const dynamic = DYNAMIC_APP_CONFIGS.find((f) => app.exists(path.join(app.cwd, f)));
  const results: CheckResult[] = [];
  // A dynamic config (issue #96): resolved the way Expo does, with the environment the e2e build has.
  const resolved = dynamic !== undefined ? await resolvedAppConfig() : null;
  if (dynamic !== undefined && resolved === null) {
    results.push({ name: 'app IDs', status: 'warn', detail: `${dynamic} found, and \`npx expo config\` could not resolve it; cannot compare the app IDs`, fix: 'Make sure apps.ios.bundleId, apps.android.package and devClient.scheme are the values your app config sets.' });
  } else {
    const source = dynamic !== undefined ? `${dynamic} (resolved)` : 'app.json';
    const expo = resolved ?? readJson<AppJsonIds>(app, path.join(app.cwd, 'app.json'))?.expo ?? {};
    const schemes = expo.scheme === undefined ? [] : Array.isArray(expo.scheme) ? expo.scheme : [expo.scheme];
    const problems: string[] = [];
    const compare = (what: string, want: string, have: string | undefined): void => {
      if (have === undefined) problems.push(`${source} has no expo.${what} (the build gets Expo's default, not ${want})`);
      else if (have !== want) problems.push(`quiesco.config has ${want}, ${source} expo.${what} is ${have}`);
    };
    if (ios !== undefined) compare('ios.bundleIdentifier', ios.bundleId, expo.ios?.bundleIdentifier);
    if (android !== undefined) compare('android.package', android.package, expo.android?.package);
    const scheme = android?.devClient?.scheme;
    if (scheme !== undefined && !schemes.includes(scheme)) {
      problems.push(schemes.length === 0 ? `${source} has no expo.scheme (the dev client cannot be opened with ${scheme}://)` : `devClient.scheme is ${scheme}, ${source} expo.scheme is ${schemes.join(', ')}`);
    }
    results.push(
      problems.length === 0
        ? { name: 'app IDs', status: 'ok', detail: `quiesco.config matches ${source}` }
        : { name: 'app IDs', status: 'fail', detail: problems.join('; '), fix: `Use the same IDs in ${dynamic ?? 'app.json'} and quiesco.config, then build again (npx quiesco build ios / android).` },
    );
  }
  // The builds: an app built before the IDs changed is another app.
  if (android !== undefined) {
    const gradle = app.readFile(path.join(app.cwd, 'android/app/build.gradle'));
    const built = gradle === null ? undefined : /applicationId\s*(?:=\s*)?['"]([^'"]+)['"]/.exec(gradle)?.[1];
    const manifest = app.readFile(path.join(app.cwd, 'android/app/src/main/AndroidManifest.xml'));
    const scheme = android.devClient?.scheme;
    const wrong: string[] = [];
    if (built !== undefined && built !== android.package) wrong.push(`android/app/build.gradle has applicationId ${built}`);
    if (scheme !== undefined && manifest !== null && !manifest.includes(`android:scheme="${scheme}"`)) wrong.push(`AndroidManifest.xml registers no ${scheme}:// scheme`);
    if (wrong.length > 0) {
      results.push({ name: 'Android: app ID', status: 'fail', detail: `${wrong.join('; ')} (quiesco.config: ${android.package}${scheme !== undefined ? `, ${scheme}://` : ''})`, fix: 'Build again once app.json has the IDs quiesco.config names: npx quiesco build android (it runs expo prebuild with app.json).' });
    }
  }
  if (ios?.binaryPath !== undefined && ctx.platform === 'darwin') {
    const plist = path.join(path.resolve(ctx.cwd, ios.binaryPath), 'Info.plist');
    if (ctx.exists(plist)) {
      const r = await ctx.exec('plutil', ['-extract', 'CFBundleIdentifier', 'raw', plist]);
      const built = r.code === 0 ? r.stdout.trim() : '';
      if (built !== '' && built !== ios.bundleId) {
        results.push({ name: 'iOS: app ID', status: 'fail', detail: `${ios.binaryPath} is ${built} (quiesco.config: ${ios.bundleId})`, fix: 'Build again once app.json has the ID quiesco.config names: npx quiesco build ios.' });
      }
    }
  }
  return results;
}

/** Numeric semver order (prerelease tags compare as text). */
/** Without Expo the native projects are the app's own: quiesco.config must name what they build. */
function bareAppIdChecks(app: CliContext, config: QuiescoConfig): CheckResult[] {
  const { ios, android } = config.apps;
  const native = bareApp(app);
  const problems: string[] = [];
  const unknown: string[] = [];
  if (ios !== undefined) {
    if (native.bundleId === undefined) unknown.push('the bundle identifier of the Xcode project');
    else if (!native.bundleIds.includes(ios.bundleId)) problems.push(`quiesco.config has ${ios.bundleId}, ios/${native.name ?? ''}.xcodeproj has ${native.bundleIds.join(', ')}`);
  }
  if (android !== undefined) {
    if (native.androidPackage === undefined) unknown.push('the applicationId of android/app/build.gradle');
    else if (native.androidPackage !== android.package) problems.push(`quiesco.config has ${android.package}, android/app/build.gradle has applicationId ${native.androidPackage}`);
  }
  if (problems.length > 0) return [{ name: 'app IDs', status: 'fail', detail: problems.join('; '), fix: 'Set apps.ios.bundleId / apps.android.package in quiesco.config to the IDs of the native projects.' }];
  if (unknown.length > 0) return [{ name: 'app IDs', status: 'warn', detail: `cannot read ${unknown.join(' and ')}`, fix: 'Make sure apps.ios.bundleId and apps.android.package are the IDs your native projects build.' }];
  return [{ name: 'app IDs', status: 'ok', detail: 'quiesco.config matches the native projects' }];
}

function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/);
  const pb = b.split(/[.-]/);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? '';
    const y = pb[i] ?? '';
    const d = /^\d+$/.test(x) && /^\d+$/.test(y) ? Number(x) - Number(y) : x.localeCompare(y);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * Issue #20: the agent connects from <QuiescoRoot> and the soft reset remounts the app through it, so a
 * missing one fails (CONNECT_TIMEOUT on every run) whatever the reset mode.
 */
/** The entry of a React Native app without Expo: "main" when that file exists, else index. */
function bareMain(app: CliContext, main: string | undefined): string {
  return main !== undefined && [main, `${main}.ts`, `${main}.tsx`, `${main}.js`].some((f) => app.exists(path.join(app.cwd, f))) ? main : 'index';
}

function rootCheck(ctx: CliContext, main: string | undefined): CheckResult {
  const files = rootSourceFiles(ctx, main);
  const found = files.find((f) => (ctx.readFile(f) ?? '').includes('QuiescoRoot'));
  const rel = (f: string): string => path.relative(ctx.cwd, f);
  return found !== undefined
    ? { name: '<QuiescoRoot>', status: 'ok', detail: `in ${rel(found)}` }
    : {
        name: '<QuiescoRoot>',
        status: 'fail',
        detail: `not found in ${files.length > 0 ? files.map(rel).join(', ') : 'app/_layout, src/app/_layout, App or the entry file'}`,
        fix: "Wrap the app's root in it: import { QuiescoRoot } from '@quiesco/agent'; <QuiescoRoot>…</QuiescoRoot> (the root layout, or the component the entry registers). The app connects to Quiesco from it, and the soft reset before each scenario remounts the app through it: without it no test can run.",
      };
}

async function platformChecks(ctx: CliContext, platform: CliPlatform, config: QuiescoConfig | null): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  const abs = (p: string) => path.resolve(ctx.cwd, p);
  if (platform === 'ios') {
    if (ctx.platform !== 'darwin') return [{ name: 'iOS', status: 'fail', detail: `iOS simulators need macOS (this is ${ctx.platform})` }];
    const list = await ctx.exec('xcrun', ['simctl', 'list', 'devices', 'available', '--json']);
    if (list.code !== 0) {
      out.push({ name: 'iOS: simctl', status: 'fail', detail: 'xcrun simctl is not available', fix: 'Install Xcode and run `sudo xcode-select -s /Applications/Xcode.app` once.' });
    } else {
      let count = 0;
      let booted = 0;
      try {
        const devices = (JSON.parse(list.stdout) as { devices: Record<string, { state: string; name: string }[]> }).devices;
        for (const [runtime, ds] of Object.entries(devices)) {
          if (!runtime.includes('iOS')) continue;
          count += ds.length;
          booted += ds.filter((d) => d.state === 'Booted').length;
        }
      } catch {
        // counted as none
      }
      out.push(
        count > 0
          ? { name: 'iOS: simulators', status: 'ok', detail: `${count} available, ${booted} booted` }
          : { name: 'iOS: simulators', status: 'fail', detail: 'no iOS simulator available', fix: 'Install an iOS runtime in Xcode › Settings › Components.' },
      );
    }
    const bin = config?.apps.ios?.binaryPath;
    if (bin !== undefined) {
      out.push(
        ctx.exists(abs(bin))
          ? { name: 'iOS: app build', status: 'ok', detail: bin }
          : { name: 'iOS: app build', status: 'warn', detail: `${bin} not found`, fix: 'npx quiesco build ios (or, with Expo, an EAS e2e build made with EXPO_PUBLIC_QUIESCO=1).' },
      );
    }
  }
  if (platform === 'android') {
    const adb = androidTool(ctx, 'platform-tools/adb', 'adb');
    const version = await ctx.exec(adb, ['version']);
    if (version.code !== 0) {
      out.push({ name: 'Android: adb', status: 'fail', detail: 'adb not found', fix: 'Install the Android SDK platform-tools and set ANDROID_HOME.' });
    } else {
      out.push({ name: 'Android: adb', status: 'ok', detail: adb });
      const devices = await ctx.exec(adb, ['devices']);
      const online = devices.stdout.split('\n').filter((l) => /\tdevice$/.test(l)).length;
      const avds = await ctx.exec(androidTool(ctx, 'emulator/emulator', 'emulator'), ['-list-avds']);
      const avdNames = avds.code === 0 ? avds.stdout.split('\n').map((l) => l.trim()).filter((l) => l !== '' && !l.startsWith('INFO')) : [];
      out.push(
        online > 0 || avdNames.length > 0
          ? { name: 'Android: devices', status: 'ok', detail: `${online} online, AVDs: ${avdNames.join(', ') || 'none'}` }
          : { name: 'Android: devices', status: 'fail', detail: 'no device online and no AVD', fix: 'Create an emulator in Android Studio › Device Manager (or start a device).' },
      );
    }
    const bin = config?.apps.android?.binaryPath;
    if (bin !== undefined) {
      out.push(
        ctx.exists(abs(bin))
          ? { name: 'Android: app build', status: 'ok', detail: bin }
          : { name: 'Android: app build', status: 'warn', detail: `${bin} not found`, fix: 'npx quiesco build android (or, with Expo, an EAS e2e build made with EXPO_PUBLIC_QUIESCO=1).' },
      );
    }
  }
  if (platform === 'web') {
    // The browser the config runs (devices.web.browser), as Playwright names it.
    const browser = config?.devices?.web?.browser ?? 'chromium';
    const label = `Web: ${{ chromium: 'Chromium', firefox: 'Firefox', webkit: 'WebKit' }[browser]}`;
    const probe = await ctx.exec(
      'node',
      ['--input-type=module', '-e', `const pw = await import('playwright'); await import('@quiesco/web'); console.log(pw.${browser}.executablePath());`],
      { cwd: ctx.cwd },
    );
    if (probe.code !== 0) {
      out.push({ name: 'Web: packages', status: 'fail', detail: 'playwright or @quiesco/web cannot be loaded', fix: 'Install them: npm i -D @quiesco/web playwright' });
    } else {
      const exe = probe.stdout.trim();
      out.push(
        ctx.exists(exe)
          ? { name: label, status: 'ok', detail: exe }
          : { name: label, status: 'fail', detail: `Playwright ${browser} is not installed`, fix: `npx playwright install ${browser}` },
      );
    }
    const dist = config?.apps.web?.distDir;
    if (dist !== undefined) {
      out.push(
        ctx.exists(abs(dist))
          ? { name: 'Web: export', status: 'ok', detail: dist }
          : { name: 'Web: export', status: 'warn', detail: `${dist} not found`, fix: 'Build it with EXPO_PUBLIC_QUIESCO=1: npx expo export --platform web (npx vite build in a project without Expo).' },
      );
    }
  }
  return out;
}

export const defaultDoctorDeps: DoctorDeps = {
  loadConfig: async (cwd) => (await loadConfig({ cwd })).config,
  portFree: (port) =>
    new Promise((resolve) => {
      const srv = net.createServer();
      srv.once('error', () => resolve(false));
      srv.listen(port, () => srv.close(() => resolve(true)));
    }),
};

export async function runChecks(ctx: CliContext, only: CliPlatform | undefined, deps: DoctorDeps = defaultDoctorDeps, appDirFlag?: string): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  const major = Number.parseInt(ctx.nodeVersion, 10);
  results.push(
    major >= MIN_NODE_MAJOR
      ? { name: 'Node.js', status: 'ok', detail: `v${ctx.nodeVersion}` }
      : { name: 'Node.js', status: 'fail', detail: `v${ctx.nodeVersion}`, fix: `Quiesco needs Node.js ${MIN_NODE_MAJOR} or later.` },
  );
  // Issue #3: Metro is started without a file watcher when CI is set, so edits never reach the app.
  const ci = ctx.env['CI'];
  if (ctx.interactive && ci !== undefined && ci !== '' && ci !== '0' && ci.toLowerCase() !== 'false') {
    results.push({
      name: 'CI',
      status: 'warn',
      detail: `CI=${ci} is set in this terminal`,
      fix: 'Metro started with CI set does not watch files, so code changes do not reach the app under test. Unset it (unset CI) before you start Metro or run quiesco test.',
    });
  }
  // The config first: its appDir says where the app is (issue #54).
  let config: QuiescoConfig | null = null;
  let configError: string | null = null;
  try {
    config = await deps.loadConfig(ctx.cwd);
  } catch (e) {
    configError = (e as Error).message.split('\n')[0] ?? '';
  }
  const app = appContext(ctx, config, appDirFlag);
  if (app !== ctx) results.push({ name: 'app', status: 'ok', detail: `${inApp(ctx, app)} (${appDirFlag !== undefined ? APP_DIR_OPTION : 'appDir'}); the test setup in ${ctx.cwd}` });
  results.push(...projectChecks(ctx, app, await nativeProjects(app, readJson<PackageJson>(app, path.join(app.cwd, 'package.json')))));
  // Run once, when a check needs it (~0.5 s).
  let resolving: Promise<ExpoIds | null> | undefined;
  const resolvedAppConfig = (): Promise<ExpoIds | null> => (resolving ??= resolveAppConfig(app));
  // The config plugin of a dynamic app config (issue #96): from the config as Expo resolves it.
  const plugin = results.findIndex((r) => r.name === 'config plugin' && r.status === 'warn' && r.detail.startsWith('app.config'));
  const resolvedPlugins = plugin >= 0 ? (await resolvedAppConfig())?.plugins : undefined;
  if (resolvedPlugins !== undefined) {
    results[plugin] = listsQuiescoPlugin(resolvedPlugins)
      ? { name: 'config plugin', status: 'ok', detail: '@quiesco/expo-plugin in the resolved app config' }
      : { name: 'config plugin', status: 'warn', detail: '@quiesco/expo-plugin is not in the resolved app config plugins', fix: 'Add "@quiesco/expo-plugin" to plugins in your app config (needed for iOS / Android e2e builds, not for web).' };
  }
  const appPkg = readJson<PackageJson>(app, path.join(app.cwd, 'package.json'));
  results.push(rootCheck(app, projectKind(appPkg) === 'react-native' ? bareMain(app, appPkg?.main) : appPkg?.main));

  if (config !== null) {
    results.push({ name: 'quiesco.config', status: 'ok', detail: `apps: ${Object.keys(config.apps).join(', ') || 'none'}` });
    results.push(...(await appIdChecks(ctx, app, config, resolvedAppConfig)));
    // A script that builds may be in either package.json.
    const scripts = { ...readJson<PackageJson>(app, path.join(app.cwd, 'package.json'))?.scripts, ...readJson<PackageJson>(ctx, path.join(ctx.cwd, 'package.json'))?.scripts };
    results.push(...buildScriptChecks({ scripts }, config));
    results.push(...nativeModuleChecks(app, config));
  } else {
    results.push({ name: 'quiesco.config', status: 'fail', detail: configError ?? '', fix: 'Create quiesco.config.mts (npx quiesco init writes one), in the test project when the app is elsewhere (appDir).' });
  }

  const platforms = only !== undefined ? [only] : PLATFORMS.filter((p) => config?.apps[p] !== undefined);
  for (const p of platforms) results.push(...(await platformChecks(ctx, p, config)));

  if (config !== null) {
    const port = serverPort(config);
    results.push(
      (await deps.portFree(port))
        ? { name: 'port', status: 'ok', detail: `${port} is free` }
        : { name: 'port', status: 'warn', detail: `${port} is in use`, fix: 'Another test run (or quiesco tree) may be running; stop it or set server.port.' },
    );
  }
  return results;
}

export async function doctorCommand(args: readonly string[], ctx: CliContext, deps: DoctorDeps = defaultDoctorDeps): Promise<number> {
  const { value, rest: afterPlatform } = takeOption(args, '--platform');
  const appDir = takeOption(afterPlatform, APP_DIR_OPTION);
  if (appDir.rest.length > 0) {
    ctx.err(`quiesco doctor: unknown arguments ${appDir.rest.join(' ')}`);
    return 2;
  }
  const results = await runChecks(ctx, parsePlatform(value), deps, appDir.value);
  for (const r of results) {
    ctx.out(`${ICON[r.status]} ${r.name}: ${r.detail}`);
    if (r.fix !== undefined && r.status !== 'ok') ctx.out(`   → ${r.fix}`);
  }
  const failed = results.filter((r) => r.status === 'fail').length;
  const warned = results.filter((r) => r.status === 'warn').length;
  ctx.out('');
  ctx.out(failed === 0 ? `All required checks passed${warned > 0 ? ` (${warned} warning${warned > 1 ? 's' : ''})` : ''}.` : `${failed} check${failed > 1 ? 's' : ''} failed.`);
  return failed === 0 ? 0 : 1;
}
