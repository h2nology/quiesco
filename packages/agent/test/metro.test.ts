import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const { withQuiesco, watchMode } = require('../metro.cjs') as {
  watchMode: (env: Record<string, string>, argv: readonly string[]) => { watching: boolean; reason?: string };
  withQuiesco: <T extends object>(config: T, options?: { enabled?: boolean; env?: Record<string, string>; projectRoot?: string; artifactsDir?: string | false; nativeModules?: boolean; argv?: readonly string[] }) => T & {
    resolver: { resolveRequest: (ctx: unknown, name: string, platform: string | null) => unknown; blockList?: RegExp[] };
    serializer?: { getModulesRunBeforeMainModule?: (entry: string) => string[] };
    symbolicator?: { customizeFrame?: (frame: { file?: string }) => unknown };
  };
};

const agentSrc = path.resolve(__dirname, '../src');

function ctx() {
  return { originModulePath: '/app/App.tsx', resolveRequest: vi.fn(() => ({ type: 'sourceFile', filePath: '/resolved' })) };
}

describe('withQuiesco', () => {
  it('resolves @quiesco/agent to the stub in non-e2e builds and leaves other modules alone', () => {
    const c = ctx();
    const config = withQuiesco({ resolver: {} }, { env: {} });
    expect(config.resolver.resolveRequest(c, '@quiesco/agent', 'android')).toEqual({ type: 'sourceFile', filePath: path.join(agentSrc, 'stub.ts') });
    expect(config.resolver.resolveRequest(c, 'react', 'android')).toEqual({ type: 'sourceFile', filePath: '/resolved' });
  });

  it('keeps the real agent in e2e builds and swaps in a generated build-config', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quiesco-metro-'));
    const upstream = vi.fn(() => 'upstream');
    const config = withQuiesco({ projectRoot: root, resolver: { resolveRequest: upstream } }, { env: { EXPO_PUBLIC_QUIESCO: '1', EXPO_PUBLIC_QUIESCO_PORT: '7999' } });
    const c = ctx();
    expect(config.resolver.resolveRequest(c, '@quiesco/agent', 'ios')).toBe('upstream');
    const fromAgent = { ...c, originModulePath: path.join(agentSrc, 'runtime.ts') };
    const resolved = config.resolver.resolveRequest(fromAgent, './build-config', 'ios') as { filePath: string };
    expect(resolved.filePath).toBe(path.join(root, '.quiesco', 'build-config.dev.js'));
    // the directory ignores itself: nothing to add to the project's .gitignore
    expect(fs.readFileSync(path.join(root, '.quiesco', '.gitignore'), 'utf8')).toContain('\n*\n');
    expect(fs.readFileSync(resolved.filePath, 'utf8')).toMatch(/export const buildConfig = \{"port":7999,"session":null,"bundle":\{"builtAt":\d+,"watching":true\}\};/);
    // a './build-config' import from app code is not touched
    expect(config.resolver.resolveRequest(c, './build-config', 'ios')).toBe('upstream');
  });
});

describe('withQuiesco: build-config per mode (issue #73) and native modules (issue #74)', () => {
  const e2e = { EXPO_PUBLIC_QUIESCO: '1' };
  const fromAgent = { originModulePath: path.join(agentSrc, 'runtime.ts'), resolveRequest: vi.fn() };
  const buildConfigOf = (config: ReturnType<typeof withQuiesco>) => {
    const file = (config.resolver.resolveRequest(fromAgent, './build-config', 'ios') as { filePath: string }).filePath;
    return { file, source: fs.readFileSync(file, 'utf8') };
  };

  it('an export while the dev server is up leaves the dev server\'s build-config as it was', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quiesco-metro-'));
    const dev = buildConfigOf(withQuiesco({ projectRoot: root, resolver: {} }, { env: e2e, argv: ['start', '--dev-client'] }));
    const exported = buildConfigOf(withQuiesco({ projectRoot: root, resolver: {} }, { env: e2e, argv: ['export', '--platform', 'web'] }));
    expect(dev.file).toBe(path.join(root, '.quiesco', 'build-config.dev.js'));
    expect(exported.file).toBe(path.join(root, '.quiesco', 'build-config.export.js'));
    expect(fs.readFileSync(dev.file, 'utf8')).toBe(dev.source);
    expect(dev.source).toContain('"watching":true');
    expect(exported.source).toContain('"watching":false,"reason":"export"');
  });

  it('asks the agent to wrap native modules only with nativeModules: true or EXPO_PUBLIC_QUIESCO_NATIVE_MODULES=1', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quiesco-metro-'));
    const argv = ['start'];
    expect(buildConfigOf(withQuiesco({ projectRoot: root, resolver: {} }, { env: e2e, argv })).source).not.toContain('nativeModules');
    expect(buildConfigOf(withQuiesco({ projectRoot: root, resolver: {} }, { env: e2e, argv, nativeModules: true })).source).toContain('"nativeModules":true');
    expect(buildConfigOf(withQuiesco({ projectRoot: root, resolver: {} }, { env: { ...e2e, EXPO_PUBLIC_QUIESCO_NATIVE_MODULES: '1' }, argv })).source).toContain('"nativeModules":true');
    expect(buildConfigOf(withQuiesco({ projectRoot: root, resolver: {} }, { env: { ...e2e, EXPO_PUBLIC_QUIESCO_NATIVE_MODULES: '1' }, argv, nativeModules: false })).source).not.toContain('nativeModules');
  });
});

describe('watchMode (issue #3)', () => {
  it('a one-off bundle or Metro with CI set does not follow source changes', () => {
    expect(watchMode({}, ['start'])).toEqual({ watching: true });
    expect(watchMode({ CI: '1' }, ['start'])).toEqual({ watching: false, reason: 'CI' });
    expect(watchMode({ CI: 'true' }, [])).toEqual({ watching: false, reason: 'CI' });
    expect(watchMode({ CI: 'false' }, [])).toEqual({ watching: true });
    expect(watchMode({ CI: '0' }, [])).toEqual({ watching: true });
    expect(watchMode({}, ['export', '--platform', 'web'])).toEqual({ watching: false, reason: 'export' });
    expect(watchMode({}, ['export:embed'])).toEqual({ watching: false, reason: 'export' });
  });
});

describe('withQuiesco: expo/fetch', () => {
  const shim = path.join(agentSrc, 'expo-fetch.js');

  it('sends the app\'s expo/fetch imports to the tracked re-export in e2e builds', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quiesco-metro-'));
    const upstream = vi.fn(() => 'upstream');
    const config = withQuiesco({ projectRoot: root, resolver: { resolveRequest: upstream } }, { env: { EXPO_PUBLIC_QUIESCO: '1' } });
    expect(config.resolver.resolveRequest(ctx(), 'expo/fetch', 'ios')).toEqual({ type: 'sourceFile', filePath: shim });
    const lib = { ...ctx(), originModulePath: '/app/node_modules/some-lib/index.js' };
    expect(config.resolver.resolveRequest(lib, 'expo/fetch', 'android')).toEqual({ type: 'sourceFile', filePath: shim });
    // the re-export itself reaches the real module
    expect(config.resolver.resolveRequest({ ...ctx(), originModulePath: shim }, 'expo/fetch', 'ios')).toBe('upstream');
  });

  it('leaves expo/fetch alone in production builds', () => {
    const c = ctx();
    const config = withQuiesco({ resolver: {} }, { env: {} });
    expect(config.resolver.resolveRequest(c, 'expo/fetch', 'ios')).toEqual({ type: 'sourceFile', filePath: '/resolved' });
  });
});

describe('withQuiesco: early module', () => {
  const early = fs.realpathSync(path.join(agentSrc, 'early.ts'));

  it('runs the agent early module before React Native setup in e2e builds', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quiesco-metro-'));
    const upstream = vi.fn(() => ['/rn/setup-env.js', '/expo/winter.js']);
    const config = withQuiesco({ projectRoot: root, resolver: {}, serializer: { getModulesRunBeforeMainModule: upstream } }, { env: { EXPO_PUBLIC_QUIESCO: '1' } });
    expect(config.serializer?.getModulesRunBeforeMainModule?.('/app/index.ts')).toEqual([early, '/rn/setup-env.js', '/expo/winter.js']);
    expect(upstream).toHaveBeenCalledWith('/app/index.ts');
    // Expo's export serializer holds on to the original serializer object: it must see the change too.
    const original = { getModulesRunBeforeMainModule: () => ['/rn/setup-env.js'] };
    withQuiesco({ projectRoot: root, resolver: {}, serializer: original }, { env: { EXPO_PUBLIC_QUIESCO: '1' } });
    expect(original.getModulesRunBeforeMainModule()).toEqual([early, '/rn/setup-env.js']);
    const bare = withQuiesco({ projectRoot: root, resolver: {} }, { env: { EXPO_PUBLIC_QUIESCO: '1' } });
    expect(bare.serializer?.getModulesRunBeforeMainModule?.('/app/index.ts')).toEqual([early]);
  });

  it("collapses the agent's frames in LogBox stacks, on top of the config's customizeFrame (issue #31)", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quiesco-metro-'));
    const expoFrame = vi.fn((f: { file?: string }) => ({ collapse: f.file?.includes('/react-native/') === true }));
    const config = withQuiesco({ projectRoot: root, resolver: {}, symbolicator: { customizeFrame: expoFrame } }, { env: { EXPO_PUBLIC_QUIESCO: '1' } });
    const customize = config.symbolicator?.customizeFrame as (f: { file?: string }) => unknown;
    expect(customize({ file: path.join(agentSrc, 'events.ts') })).toEqual({ collapse: true });
    expect(customize({ file: '/app/node_modules/.pnpm/@quiesco+agent@0.4.1/node_modules/@quiesco/agent/src/events.ts' })).toEqual({ collapse: true });
    expect(customize({ file: '/app/App.tsx' })).toEqual({ collapse: false });
    expect(customize({ file: '/app/node_modules/react-native/Libraries/x.js' })).toEqual({ collapse: true });
    expect(customize({})).toEqual({ collapse: false });
    // an async upstream, and none at all
    const asyncUp = withQuiesco({ projectRoot: root, resolver: {}, symbolicator: { customizeFrame: async () => ({ collapse: false, extra: 1 }) } }, { env: { EXPO_PUBLIC_QUIESCO: '1' } });
    await expect(asyncUp.symbolicator?.customizeFrame?.({ file: path.join(agentSrc, 'events.ts') })).resolves.toEqual({ collapse: true, extra: 1 });
    const bare = withQuiesco({ projectRoot: root, resolver: {} }, { env: { EXPO_PUBLIC_QUIESCO: '1' } });
    expect(bare.symbolicator?.customizeFrame?.({ file: '/app/App.tsx' })).toBeUndefined();
    expect(bare.symbolicator?.customizeFrame?.({ file: path.join(agentSrc, 'runtime.ts') })).toEqual({ collapse: true });
    // production builds have no agent: the config's own is left as it is
    expect(withQuiesco({ resolver: {}, symbolicator: { customizeFrame: expoFrame } }, { env: {} }).symbolicator?.customizeFrame).toBe(expoFrame);
  });

  it('leaves the serializer alone in production builds', () => {
    const before = () => ['/rn/setup-env.js'];
    const config = withQuiesco({ resolver: {}, serializer: { getModulesRunBeforeMainModule: before } }, { env: {} });
    expect(config.serializer?.getModulesRunBeforeMainModule).toBe(before);
  });
});

describe('package', () => {
  it('AGENT_VERSION matches package.json', async () => {
    const { AGENT_VERSION } = await import('../src/version');
    expect(AGENT_VERSION).toBe((require('../package.json') as { version: string }).version);
  });

  describe('artifacts directory (Phase 6.12)', () => {
    // A watched file that changes makes Metro send every app an HMR update; the dev client's
    // "Refreshing..." window then covers the app while another parallel worker taps.
    it('keeps Metro from watching <projectRoot>/artifacts, after the existing blockList', () => {
      const existing = /\/__tests__\//;
      const config = withQuiesco({ projectRoot: '/work/my.app', resolver: { blockList: [existing] } }, { env: {} });
      const list = config.resolver.blockList ?? [];
      expect(list[0]).toBe(existing);
      const own = list[2] as RegExp;
      expect(own.test('/work/my.app/artifacts')).toBe(true);
      expect(own.test('/work/my.app/artifacts/20261113-ios-w0/001-x/failure.png')).toBe(true);
      expect(own.test('/work/my.app/artifacts-old/x.png')).toBe(false);
      expect(own.test('/work/myXapp/artifacts/x.png')).toBe(false);
      expect(own.test('/work/my.app/src/artifacts.ts')).toBe(false);
    });

    it('takes a single RegExp blockList, a custom directory, and e2e builds', () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quiesco-metro-'));
      const config = withQuiesco({ projectRoot: root, resolver: { blockList: /x/ } }, { env: { EXPO_PUBLIC_QUIESCO: '1' }, artifactsDir: 'out/e2e' });
      const list = config.resolver.blockList ?? [];
      expect(list).toHaveLength(3);
      expect(list[2]?.test(path.join(root, 'out', 'e2e', 'a.json'))).toBe(true);
      expect(list[2]?.test(path.join(root, 'artifacts', 'a.json'))).toBe(false);
    });

    it('blocks only .expo/devices.json with artifactsDir: false', () => {
      const existing = /x/;
      const list = withQuiesco({ projectRoot: '/p', resolver: { blockList: existing } }, { env: {}, artifactsDir: false }).resolver.blockList ?? [];
      expect(list).toHaveLength(2);
      expect(list[0]).toBe(existing);
    });

    // Expo's dev server rewrites it whenever a dev client app starts (one worker's launch would reload
    // the others); only that file: the rest of .expo is Expo's to decide.
    it('keeps Metro from watching .expo/devices.json, but not the rest of .expo', () => {
      const devices = withQuiesco({ projectRoot: '/p', resolver: {} }, { env: {} }).resolver.blockList?.[0] as RegExp;
      expect(devices.test('/p/.expo/devices.json')).toBe(true);
      expect(devices.test('/p/.expo/settings.json')).toBe(false);
      expect(devices.test('/p/.quiesco/build-config.dev.js')).toBe(false);
      expect(devices.test('/p/.expo/devices.json.bak')).toBe(false);
    });
  });
});
