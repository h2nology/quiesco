/**
 * A React Native app without Expo (no `expo` dependency): init, build, doctor and the dev server work on
 * the project's own ios/ and android/, and nothing of Expo is installed or run.
 */
import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import type { QuiescoConfig } from '@quiesco/core';

import { gradleApplicationId, projectKind, xcodeBundleId } from '../src/bare';
import { main } from '../src/cli';
import { buildCommand } from '../src/commands/build';
import { runChecks } from '../src/commands/doctor';
import { wrapTemplateMetro } from '../src/commands/init';
import { defaultCommand, devServerUrl } from '../src/dev-server';
import { wrapAppRegistryRoot } from '../src/project';
import { fakeContext } from './fake-context';
import type { FakeContext } from './fake-context';

const TEMPLATE_METRO = `const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');

/**
 * Metro configuration
 *
 * @type {import('@react-native/metro-config').MetroConfig}
 */
const config = {};

module.exports = mergeConfig(getDefaultConfig(__dirname), config);
`;

const TEMPLATE_INDEX = `/**
 * @format
 */

import { AppRegistry } from 'react-native';
import App from './App';
import { name as appName } from './app.json';

AppRegistry.registerComponent(appName, () => App);
`;

const PBXPROJ = `
				PRODUCT_BUNDLE_IDENTIFIER = "org.reactjs.native.example.$(PRODUCT_NAME:rfc1034identifier)";
				PRODUCT_BUNDLE_IDENTIFIER = com.example.MyAppTests;
				PRODUCT_BUNDLE_IDENTIFIER = "com.example.myapp";
`;

/** A freshly created app of `npx @react-native-community/cli init MyApp` (0.88 template shape). */
function freshBareApp(ctx: FakeContext): void {
  ctx.put('package.json', JSON.stringify({ name: 'MyApp', scripts: { start: 'react-native start' }, dependencies: { react: '19.3.0', 'react-native': '0.88.1' } }, null, 2));
  ctx.put('node_modules/react-native/package.json', JSON.stringify({ name: 'react-native', version: '0.88.1' }));
  ctx.put('app.json', JSON.stringify({ name: 'MyApp', displayName: 'MyApp' }));
  ctx.put('package-lock.json', '{}');
  ctx.put('metro.config.js', TEMPLATE_METRO);
  ctx.put('index.js', TEMPLATE_INDEX);
  ctx.put('App.tsx', 'export default function App() { return null; }\n');
  ctx.put('ios/MyApp.xcodeproj/project.pbxproj', PBXPROJ);
  ctx.put('android/app/build.gradle', 'android {\n  defaultConfig {\n    applicationId "com.example.myapp"\n  }\n}\n');
}

describe('a React Native project without Expo', () => {
  it('is told from an Expo project by its dependencies', () => {
    expect(projectKind({ dependencies: { 'react-native': '0.88.1' } })).toBe('react-native');
    expect(projectKind({ dependencies: { expo: '~58.0.0', 'react-native': '0.88.1' } })).toBe('expo');
    expect(projectKind({ devDependencies: { expo: '~58.0.0' } })).toBe('expo');
    expect(projectKind({ dependencies: { react: '19.3.0' } })).toBeNull();
    expect(projectKind(null)).toBeNull();
  });

  it('names its app in the native projects', () => {
    expect(xcodeBundleId(PBXPROJ)).toBe('com.example.myapp');
    expect(xcodeBundleId('PRODUCT_BUNDLE_IDENTIFIER = "$(BUNDLE_ID)";')).toBeUndefined();
    // React Native's template: the product name is part of the identifier
    const template = 'PRODUCT_BUNDLE_IDENTIFIER = "org.reactjs.native.example.$(PRODUCT_NAME:rfc1034identifier)";\nPRODUCT_NAME = ';
    expect(xcodeBundleId(`${template}FreshApp;`)).toBe('org.reactjs.native.example.FreshApp');
    expect(xcodeBundleId(`${template}"My App";`)).toBe('org.reactjs.native.example.My-App');
    expect(xcodeBundleId(`${template}"$(TARGET_NAME)";`, 'Fresh')).toBe('org.reactjs.native.example.Fresh');
    expect(xcodeBundleId(`${template}"$(TARGET_NAME)";`)).toBeUndefined();
    expect(xcodeBundleId(null)).toBeUndefined();
    expect(gradleApplicationId('applicationId "a.b"')).toBe('a.b');
    expect(gradleApplicationId('applicationId = "a.b"')).toBe('a.b');
    expect(gradleApplicationId('namespace "a.b"')).toBeUndefined();
  });
});

describe('quiesco init without Expo', () => {
  it('sets up the template app: no Expo package, the IDs of the native projects, Metro and the entry wrapped', async () => {
    const ctx = fakeContext();
    freshBareApp(ctx);
    expect(await main(['init'], ctx)).toBe(0);
    expect(ctx.calls.map((c) => `${c.command} ${c.args.join(' ')}`)).toEqual([
      'npm install @quiesco/agent@9.9.9 @quiesco/native@9.9.9',
      'npm install --save-dev quiesco@9.9.9 @quiesco/core@9.9.9 @quiesco/vitest@9.9.9 vitest',
    ]);
    expect(ctx.calls.flatMap((c) => c.args).join(' ')).not.toMatch(/expo/);
    // app.json is React Native's ({ name, displayName }): untouched
    expect(JSON.parse(ctx.file('app.json') as string)).toEqual({ name: 'MyApp', displayName: 'MyApp' });
    const metro = ctx.file('metro.config.js') as string;
    expect(metro).toContain("const { withQuiesco } = require('@quiesco/agent/metro');");
    expect(metro).toContain('module.exports = withQuiesco(mergeConfig(getDefaultConfig(__dirname), config));');
    const index = ctx.file('index.js') as string;
    expect(index.startsWith("import { QuiescoRoot } from '@quiesco/agent';")).toBe(true);
    expect(index).toContain('return createElement(QuiescoRoot, null, createElement(App));');
    expect(index).toContain('AppRegistry.registerComponent(appName, () => QuiescoApp);');
    const pkg = JSON.parse(ctx.file('package.json') as string);
    expect(pkg.main).toBeUndefined();
    expect(pkg.scripts).toMatchObject({
      start: 'react-native start',
      'e2e:start': 'EXPO_PUBLIC_QUIESCO=1 react-native start',
      'e2e:build:ios': 'quiesco build ios',
      'e2e:ios': 'quiesco test --platform ios',
      'e2e:build:android': 'quiesco build android',
      'e2e:android': 'quiesco test --platform android',
    });
    expect(pkg.scripts['e2e:web']).toBeUndefined();
    const config = ctx.file('quiesco.config.mts') as string;
    expect(config).toContain("bundleId: 'com.example.myapp',\n");
    expect(config).toContain("binaryPath: 'ios/build/Build/Products/Debug-iphonesimulator/MyApp.app',\n");
    expect(config).toContain("package: 'com.example.myapp',\n");
    expect(config).toContain('reversePorts: [8081],');
    expect(config).toContain("devServer: { url: 'http://localhost:8081', command: ['npx', 'react-native', 'start', '--port', '{port}'] },");
    expect(config).not.toMatch(/devClient|web:|TODO/);
    const out = ctx.lines.join('\n');
    expect(out).toMatch(/= app IDs — read from the native projects \(com\.example\.myapp\)/);
    expect(out).toMatch(/~ metro\.config\.js — wrapped the exported config in withQuiesco\(\)/);
    expect(out).toMatch(/~ index\.js — added import '@quiesco\/agent' as the first line; wrapped App in <QuiescoRoot>/);
    expect(out).not.toMatch(/Wrap the root/);
    // a second run changes nothing
    const before = ['metro.config.js', 'index.js', 'quiesco.config.mts', 'package.json'].map((f) => ctx.file(f));
    expect(await main(['init', '--skip-install'], ctx)).toBe(0);
    expect(['metro.config.js', 'index.js', 'quiesco.config.mts', 'package.json'].map((f) => ctx.file(f))).toEqual(before);
  });

  it('sets up only the platforms the project has, and has no web', async () => {
    const ctx = fakeContext();
    freshBareApp(ctx);
    ctx.put('android/app/build.gradle', '');
    expect(await main(['init', '--platforms', 'web'], ctx)).toBe(2);
    expect(ctx.errors.join('\n')).toMatch(/the web needs react-native-web and a web build of the app \(Vite\)/);
    const only = fakeContext();
    only.put('package.json', JSON.stringify({ name: 'MyApp', dependencies: { 'react-native': '0.88.1' } }));
    only.put('app.json', JSON.stringify({ name: 'MyApp' }));
    only.put('ios/MyApp.xcodeproj/project.pbxproj', PBXPROJ);
    expect(await main(['init', '--skip-install'], only)).toBe(0);
    const config = only.file('quiesco.config.mts') as string;
    expect(config).toContain('ios: {');
    expect(config).not.toContain('android: {');
    expect(JSON.parse(only.file('package.json') as string).scripts['e2e:android']).toBeUndefined();
    // no Metro config: one is written; no entry file: said so
    expect(only.file('metro.config.js')).toContain("require('@react-native/metro-config')");
    expect(only.lines.join('\n')).toMatch(/! entry file — cannot find "index"/);
  });

  it('sets up the web build too when the project has one (react-native-web and a Vite config)', async () => {
    const ctx = fakeContext();
    freshBareApp(ctx);
    const pkg = JSON.parse(ctx.file('package.json') as string);
    ctx.put('package.json', JSON.stringify({ ...pkg, dependencies: { ...pkg.dependencies, 'react-native-web': '^0.21.4' }, devDependencies: { ...pkg.devDependencies, vite: '8.3.6' } }));
    ctx.put('vite.config.mts', "import { defineConfig } from 'vite';\n\nexport default defineConfig({\n  plugins: [],\n  resolve: { alias: { 'react-native': 'react-native-web' } },\n});\n");
    ctx.put('index.html', '<div id="root"></div>\n<script src="https://example.com/x.js"></script>\n<script type="module" src="/index.web.js"></script>\n');
    ctx.put('index.web.js', "import { AppRegistry } from 'react-native';\n");
    expect(await main(['init', '--skip-install'], ctx)).toBe(0);
    expect(ctx.file('vite.config.mts')).toBe(
      "import { quiescoAgent } from '@quiesco/agent/vite';\nimport { defineConfig } from 'vite';\n\nexport default defineConfig({\n  plugins: [quiescoAgent()],\n  resolve: { alias: { 'react-native': 'react-native-web' } },\n});\n",
    );
    expect((ctx.file('index.web.js') as string).startsWith("import '@quiesco/agent';")).toBe(true);
    const config = ctx.file('quiesco.config.mts') as string;
    expect(config).toContain("web: { url: 'http://localhost:5173' },");
    expect(config).toContain("devServer: { url: 'http://localhost:8081'");
    expect(JSON.parse(ctx.file('package.json') as string).scripts['e2e:web']).toBe('quiesco test --platform web');
    const out = ctx.lines.join('\n');
    expect(out).toMatch(/~ vite\.config\.mts — added quiescoAgent\(\) to plugins/);
    expect(out).toMatch(/~ index\.web\.js — added import '@quiesco\/agent' as the first line/);
    expect(out).toMatch(/playwright install chromium/);
    // a second run changes nothing
    const before = ['vite.config.mts', 'index.web.js'].map((f) => ctx.file(f));
    expect(await main(['init', '--skip-install'], ctx)).toBe(0);
    expect(['vite.config.mts', 'index.web.js'].map((f) => ctx.file(f))).toEqual(before);
  });

  it('the web alone, with a Vite config it cannot change: says what to add', async () => {
    const ctx = fakeContext();
    ctx.put('package.json', JSON.stringify({ name: 'MyApp', dependencies: { 'react-native': '0.88.1', 'react-native-web': '^0.21.4' } }));
    ctx.put('app.json', JSON.stringify({ name: 'MyApp' }));
    ctx.put('vite.config.js', "module.exports = require('./vite.base');\n");
    expect(await main(['init', '--skip-install', '--platforms', 'web'], ctx)).toBe(0);
    const config = ctx.file('quiesco.config.mts') as string;
    expect(config).toContain("web: { url: 'http://localhost:5173' },");
    expect(config).not.toMatch(/devServer|ios: \{|android: \{/);
    const out = ctx.lines.join('\n');
    expect(out).toMatch(/! vite\.config\.js — import \{ quiescoAgent \} from '@quiesco\/agent\/vite' and put quiescoAgent\(\) in plugins/);
    expect(out).toMatch(/! web entry — import '@quiesco\/agent' on the first line/);
  });

  it('says what to do with files it cannot change safely, and what it could not read', async () => {
    const ctx = fakeContext();
    freshBareApp(ctx);
    ctx.put('metro.config.js', "module.exports = require('./my-metro');\n");
    ctx.put('index.js', "import { AppRegistry } from 'react-native';\nAppRegistry.registerComponent('MyApp', () => require('./App').default);\n");
    ctx.put('app.json', JSON.stringify({ name: 'Other' }));
    // app.json names no project, and ios/ has not one but two
    ctx.put('ios/Second.xcodeproj/project.pbxproj', PBXPROJ);
    expect(await main(['init', '--skip-install'], ctx)).toBe(0);
    const out = ctx.lines.join('\n');
    expect(out).toMatch(/! metro\.config\.js — wrap the exported config/);
    expect(out).toMatch(/! app IDs — could not read the bundle identifier \(ios\/Other\.xcodeproj not found or without one\)/);
    expect(out).toMatch(/Wrap the root component in <QuiescoRoot>/);
    expect(ctx.file('index.js')).toMatch(/^import '@quiesco\/agent';/);
    expect(ctx.file('quiesco.config.mts')).toContain("bundleId: 'com.example.app', // TODO: PRODUCT_BUNDLE_IDENTIFIER of the Xcode project");
  });

  it('warns below React Native 0.83, and refuses a project that is not React Native', async () => {
    const ctx = fakeContext();
    freshBareApp(ctx);
    ctx.put('node_modules/react-native/package.json', JSON.stringify({ version: '0.82.4' }));
    expect(await main(['init', '--skip-install'], ctx)).toBe(0);
    expect(ctx.errors.join('\n')).toMatch(/warning: this app is on React Native 0\.82\.4\. Quiesco supports React Native 0\.83 and later/);
    const web = fakeContext();
    web.put('package.json', JSON.stringify({ dependencies: { react: '19.3.0' } }));
    expect(await main(['init'], web)).toBe(1);
    expect(web.errors.join('\n')).toMatch(/is not a React Native project \(neither expo nor react-native/);
  });

  it('wraps only the template shapes', () => {
    expect(wrapTemplateMetro(TEMPLATE_METRO)).toContain('withQuiesco(mergeConfig(getDefaultConfig(__dirname), config))');
    expect(wrapTemplateMetro("module.exports = require('./x');")).toBeNull();
    expect(wrapAppRegistryRoot(TEMPLATE_INDEX)?.name).toBe('App');
    // the agent's import that is already there becomes the import of QuiescoRoot: still first
    const again = wrapAppRegistryRoot(`import '@quiesco/agent';\n${TEMPLATE_INDEX}`)?.source as string;
    expect(again.match(/@quiesco\/agent/g)).toHaveLength(1);
    expect(wrapAppRegistryRoot("AppRegistry.registerComponent('a', () => App);")).toBeNull(); // App is not a local import
    expect(wrapAppRegistryRoot(`${TEMPLATE_INDEX}AppRegistry.registerComponent('b', () => App);`)).toBeNull();
    expect(wrapAppRegistryRoot(TEMPLATE_INDEX.replace('App);', 'App); // QuiescoRoot'))).toBeNull();
  });
});

describe('quiesco build without Expo', () => {
  const IOS_BIN = 'ios/build/Build/Products/Debug-iphonesimulator/MyApp.app';
  const APK = 'android/app/build/outputs/apk/debug/app-debug.apk';

  function project(config: QuiescoConfig, opts: { fail?: string } = {}) {
    const ctx: FakeContext = fakeContext((command, args) => {
      if (opts.fail !== undefined && [command, ...args].join(' ').includes(opts.fail)) return { code: 65 };
      if ([command, ...args].join(' ').endsWith('pod install')) ctx.put('ios/MyApp.xcworkspace/contents.xcworkspacedata', '');
      if (command === 'xcodebuild') ctx.put(`${args[args.indexOf('-derivedDataPath') + 1]}/Build/Products/Debug-iphonesimulator/${args[args.indexOf('-scheme') + 1]}.app/Info.plist`, '');
      if (command === './gradlew') ctx.put(APK, 'apk');
      return { code: 0 };
    });
    freshBareApp(ctx);
    const steps = () => ctx.calls.map((c) => `${c.cwd !== undefined ? `[${path.basename(c.cwd)}] ` : ''}${c.command} ${c.args.join(' ')}`);
    return { ctx, deps: { loadConfig: async () => config }, steps };
  }

  it('iOS: pod install and xcodebuild in the project\'s own ios/, with EXPO_PUBLIC_QUIESCO=1, every time', async () => {
    const { ctx, deps, steps } = project({ apps: { ios: { bundleId: 'b', binaryPath: IOS_BIN } } });
    expect(await buildCommand(['ios'], ctx, deps)).toBe(0);
    expect(steps()).toEqual([
      '[ios] pod install',
      'xcodebuild -workspace ios/MyApp.xcworkspace -scheme MyApp -configuration Debug -sdk iphonesimulator -destination generic/platform=iOS Simulator -derivedDataPath ios/build -quiet build',
    ]);
    expect(ctx.calls.every((c) => c.env?.['EXPO_PUBLIC_QUIESCO'] === '1')).toBe(true);
    expect(ctx.lines.at(-1)).toBe(`quiesco build: ${IOS_BIN} is ready.`);
    // the native sources are the project's own: no "up to date"
    ctx.calls.length = 0;
    expect(await buildCommand(['ios'], ctx, deps)).toBe(0);
    expect(steps()).toHaveLength(2);
    expect(ctx.file('.quiesco/build-ios.json')).toBeNull();
  });

  it('iOS: CocoaPods through Bundler when the project installed its Gemfile; --clean deletes the derived data only', async () => {
    const { ctx, deps, steps } = project({ apps: { ios: { bundleId: 'b', binaryPath: IOS_BIN } } });
    ctx.put('Gemfile.lock', '');
    ctx.put('ios/build/old', 'x');
    expect(await buildCommand(['ios', '--clean'], ctx, deps)).toBe(0);
    expect(steps()[0]).toBe('[ios] bundle exec pod install');
    expect(ctx.file('ios/build/old')).toBeNull();
    expect(ctx.file('ios/MyApp.xcodeproj/project.pbxproj')).not.toBeNull();
  });

  it('Android: a fresh autolinking list, then gradle; --clean runs gradle\'s clean', async () => {
    const { ctx, deps, steps } = project({ apps: { android: { package: 'p', binaryPath: APK } } });
    ctx.put('android/build/generated/autolinking/autolinking.json', '{}');
    expect(await buildCommand(['android'], ctx, deps)).toBe(0);
    expect(steps()).toEqual(['[android] ./gradlew assembleDebug']);
    expect(ctx.calls[0]?.env?.['EXPO_PUBLIC_QUIESCO']).toBe('1');
    expect(ctx.file('android/build/generated/autolinking/autolinking.json')).toBeNull();
    ctx.calls.length = 0;
    expect(await buildCommand(['android', '--clean'], ctx, deps)).toBe(0);
    expect(steps()).toEqual(['[android] ./gradlew clean assembleDebug']);
    expect(ctx.file('android/app/build.gradle')).not.toBeNull();
  });

  it('never runs expo, and says which step failed', async () => {
    const pod = project({ apps: { ios: { bundleId: 'b', binaryPath: IOS_BIN } } }, { fail: 'pod install' });
    expect(await buildCommand(['ios'], pod.ctx, pod.deps)).toBe(65);
    expect(pod.ctx.errors.join('\n')).toMatch(/pod install failed \(exit code 65\)/);
    expect(pod.steps().join(' ')).not.toMatch(/expo|xcodebuild/);
    const none = project({ apps: { android: { package: 'p', binaryPath: APK } } });
    none.ctx.put('package.json', JSON.stringify({ dependencies: { 'react-native': '0.88.1' } }));
    fs.rmSync(`${none.ctx.cwd}/android`, { recursive: true });
    expect(await buildCommand(['android'], none.ctx, none.deps)).toBe(1);
    expect(none.ctx.errors.join('\n')).toMatch(/has no android\/ directory/);
  });
});

describe('quiesco test / doctor without Expo', () => {
  it('Metro of a debug build is devServer.url; an app without one has its JS inside', () => {
    const apps = { ios: { bundleId: 'b' } };
    expect(devServerUrl({ apps, devServer: { url: 'http://localhost:8081' } }, 'ios')).toBe('http://localhost:8081');
    expect(devServerUrl({ apps }, 'ios')).toBeNull();
    // a dev client's own URL wins
    expect(devServerUrl({ apps: { ios: { bundleId: 'b', devClient: { metroUrl: 'http://localhost:8082' } } }, devServer: { url: 'http://localhost:8081' } }, 'ios')).toBe('http://localhost:8082');
  });

  it('Metro is started with React Native\'s own CLI when the config names no command', () => {
    const ctx = fakeContext();
    freshBareApp(ctx);
    expect(defaultCommand(ctx, ctx.cwd)).toEqual(['npx', 'react-native', 'start', '--port', '{port}']);
    ctx.put('app/package.json', JSON.stringify({ dependencies: { expo: '~58.0.0', 'react-native': '0.88.1' } }));
    expect(defaultCommand(ctx, 'app')).toEqual(['npx', 'expo', 'start', '--port', '{port}']);
    // no package.json there: Expo's, as before
    expect(defaultCommand(ctx, 'nowhere')).toEqual(['npx', 'expo', 'start', '--port', '{port}']);
  });

  it('init --upgrade wraps the registered component of index.js in <QuiescoRoot>', async () => {
    const ctx = fakeContext();
    freshBareApp(ctx);
    ctx.put('index.js', `import '@quiesco/agent';\n${TEMPLATE_INDEX}`);
    const config: QuiescoConfig = { apps: { ios: { bundleId: 'com.example.myapp' } } };
    const { upgradeCommand } = await import('../src/commands/upgrade');
    expect(await upgradeCommand(['--skip-install'], ctx, { loadConfig: async () => config })).toBe(0);
    expect(ctx.file('index.js')).toContain('AppRegistry.registerComponent(appName, () => QuiescoApp);');
    expect(ctx.lines.join('\n')).toMatch(/~ index\.js — wrapped App in <QuiescoRoot>/);
    expect(ctx.calls.flatMap((c) => c.args).join(' ')).not.toMatch(/expo/);
    expect(JSON.parse(ctx.file('app.json') as string)).toEqual({ name: 'MyApp', displayName: 'MyApp' });
  });

  it('doctor checks the project as React Native: no config plugin, IDs against the native projects', async () => {
    const ctx = fakeContext();
    freshBareApp(ctx);
    expect(await main(['init', '--skip-install'], ctx)).toBe(0);
    const config: QuiescoConfig = { apps: { ios: { bundleId: 'com.example.myapp' }, android: { package: 'com.example.other' } } };
    const results = await runChecks(ctx, undefined, { loadConfig: async () => config, portFree: async () => true });
    const byName = Object.fromEntries(results.map((r) => [r.name, r]));
    expect(byName['React Native project']).toMatchObject({ status: 'ok', detail: 'react-native 0.88.1, without Expo' });
    expect(byName['Expo project']).toBeUndefined();
    expect(byName['config plugin']).toBeUndefined();
    expect(byName['Metro']?.status).toBe('ok');
    expect(byName['entry file']).toMatchObject({ status: 'ok', detail: 'index imports @quiesco/agent first' });
    expect(byName['<QuiescoRoot>']).toMatchObject({ status: 'ok', detail: 'in index.js' });
    expect(byName['app IDs']).toMatchObject({ status: 'fail', detail: 'quiesco.config has com.example.other, android/app/build.gradle has applicationId com.example.myapp' });
    config.apps.android = { package: 'com.example.myapp' };
    expect((await runChecks(ctx, undefined, { loadConfig: async () => config, portFree: async () => true })).find((r) => r.name === 'app IDs')).toMatchObject({ status: 'ok' });
  });
});
