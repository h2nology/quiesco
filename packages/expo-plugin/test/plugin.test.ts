import { createRequire } from 'node:module';

import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
type Config = { name: string; slug: string; mods?: Record<string, Record<string, unknown>> };
const plugin = require('../app.plugin.js') as ((config: Config, options?: { env?: Record<string, string | undefined> }) => Config) & {
  isE2E(env: Record<string, string | undefined>): boolean;
  restoreSettingsGradle(src: string): string;
  restorePodfile(src: string): string;
  AUTOLINKING_CACHE: string;
  networkSecurityXml(kind: 'localhost' | 'all'): string;
  allowLocalNetworking(plist: Record<string, unknown>): Record<string, unknown>;
};

const SETTINGS = `plugins {\n  id("expo-autolinking-settings")\n}\nexpoAutolinking.useExpoModules()\n\nrootProject.name = 'App'\n`;
// What versions ≤ 0.15 made of them in builds that were not e2e builds.
const OLD_SETTINGS = SETTINGS.replace('expoAutolinking.useExpoModules()', '// @quiesco/expo-plugin: @quiesco/native excluded from autolinking (not an e2e build)\nexpoAutolinking.exclude = ["@quiesco/native"]\nexpoAutolinking.useExpoModules()');
// The relevant part of the Podfile `expo prebuild` generates (SDK 58).
const PODFILE = `target 'App' do\n  use_expo_modules!\n\n  if ENV['EXPO_USE_COMMUNITY_AUTOLINKING'] == '1'\n    config_command = ['node', '--no-warnings']\n  end\nend\n`;

const OLD_PODFILE = PODFILE.replace('  use_expo_modules!\n', "  # @quiesco/expo-plugin: @quiesco/native excluded from autolinking (not an e2e build)\n  use_expo_modules!(exclude: ['@quiesco/native'])\n");

const base = (): Config => ({ name: 'App', slug: 'app' });
const modsOf = (c: Config): string[] =>
  Object.entries(c.mods ?? {})
    .flatMap(([platform, mods]) => Object.keys(mods).map((m) => `${platform}.${m}`))
    .sort();

describe('@quiesco/expo-plugin', () => {
  it('is an e2e build only with EXPO_PUBLIC_QUIESCO=1', () => {
    expect(plugin.isE2E({ EXPO_PUBLIC_QUIESCO: '1' })).toBe(true);
    expect(plugin.isE2E({ EXPO_PUBLIC_QUIESCO: 'true' })).toBe(false);
    expect(plugin.isE2E({})).toBe(false);
  });

  // Linking @quiesco/native is autolinking's work (its react-native.config.js), not the plugin's.
  const FRESH = ['android.dangerous', 'android.settingsGradle', 'ios.podfile'];

  it('production builds: only makes autolinking start afresh', () => {
    expect(modsOf(plugin(base(), { env: {} }))).toEqual(FRESH);
  });

  it('e2e builds: also configures local networking (manifest + xml, Info.plist)', () => {
    expect(modsOf(plugin(base(), { env: { EXPO_PUBLIC_QUIESCO: '1' } }))).toEqual([...FRESH, 'android.manifest', 'ios.infoPlist'].sort());
  });

  describe('Android', () => {
    it('takes back the exclusion of versions up to 0.15, and leaves any other settings.gradle alone', () => {
      expect(OLD_SETTINGS).not.toBe(SETTINGS);
      expect(plugin.restoreSettingsGradle(OLD_SETTINGS)).toBe(SETTINGS);
      expect(plugin.restoreSettingsGradle(SETTINGS)).toBe(SETTINGS);
      const own = SETTINGS.replace('expoAutolinking.useExpoModules()', 'expoAutolinking.exclude = ["other"]\nexpoAutolinking.useExpoModules()');
      expect(plugin.restoreSettingsGradle(own)).toBe(own);
    });

    it('knows where React Native keeps its autolinking cache', () => {
      expect(plugin.AUTOLINKING_CACHE.split(/[\\/]/)).toEqual(['build', 'generated', 'autolinking']);
    });

    it('allows cleartext to localhost only (release) or everything (debug)', () => {
      const local = plugin.networkSecurityXml('localhost');
      expect(local).toContain('<domain includeSubdomains="false">localhost</domain>');
      expect(local).toContain('<domain includeSubdomains="false">127.0.0.1</domain>');
      expect(local).not.toContain('base-config');
      expect(plugin.networkSecurityXml('all')).toContain('<base-config cleartextTrafficPermitted="true" />');
    });
  });

  describe('iOS', () => {
    it('takes back the exclusion of versions up to 0.15, and leaves any other Podfile alone', () => {
      expect(OLD_PODFILE).not.toBe(PODFILE);
      expect(plugin.restorePodfile(OLD_PODFILE)).toBe(PODFILE);
      expect(plugin.restorePodfile(PODFILE)).toBe(PODFILE);
      const own = PODFILE.replace('use_expo_modules!', "use_expo_modules!(exclude: ['other'])");
      expect(plugin.restorePodfile(own)).toBe(own);
    });

    it('allows local networking in ATS and keeps the other ATS keys', () => {
      expect(plugin.allowLocalNetworking({})).toEqual({ NSAppTransportSecurity: { NSAllowsLocalNetworking: true } });
      expect(plugin.allowLocalNetworking({ CFBundleName: 'App', NSAppTransportSecurity: { NSAllowsArbitraryLoads: false, NSAllowsLocalNetworking: false } })).toEqual({
        CFBundleName: 'App',
        NSAppTransportSecurity: { NSAllowsArbitraryLoads: false, NSAllowsLocalNetworking: true },
      });
    });
  });
});
