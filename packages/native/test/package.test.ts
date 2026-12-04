/**
 * The Codegen spec, the two native implementations, the autolinking config and the published files must
 * agree, or a platform silently loses the module (TurboModuleRegistry.get returns null and Quiesco falls
 * back to js mode) or fails to compile in the app.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { ANDROID_ONLY, IOS_ONLY, METHODS, QuiescoNative, facade } from '../src/index';
import type { Spec } from '../src/NativeQuiescoNative';

const root = path.resolve(__dirname, '..');
const read = (p: string): string => fs.readFileSync(path.join(root, p), 'utf8');
const pkg = JSON.parse(read('package.json')) as {
  files: string[];
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  codegenConfig: { name: string; type: string; jsSrcsDir: string; android: { javaPackageName: string } };
};

const spec = read('src/NativeQuiescoNative.ts');
const kotlin = read('android/src/main/java/dev/quiesco/nativemodule/QuiescoNativeModule.kt');
const objc = read('ios/QuiescoNative.mm');
const swift = read('ios/QuiescoNativeImpl.swift');

/** Method names of the spec's interface, in order. */
const specMethods = [...spec.matchAll(/^ {2}(\w+)\(.*\): .+;$/gm)].map((m) => m[1] as string);

/** Whether a `files` pattern of package.json covers `file` (only `dir/*.ext`, `dir/name`, `name` and `dir` forms are used). */
function published(file: string): boolean {
  return pkg.files.some((pattern) => {
    if (pattern === file || file.startsWith(`${pattern}/`)) return true;
    const m = /^(.*)\/\*(\.\w+)$/.exec(pattern);
    return m !== null && path.dirname(file) === m[1] && file.endsWith(m[2] as string);
  });
}

describe('package.json', () => {
  it('needs React Native only: no dependency on expo', () => {
    expect(Object.keys(pkg.peerDependencies ?? {})).toEqual(['react-native']);
    expect(pkg.dependencies ?? {}).toEqual({});
    for (const file of ['src/index.ts', 'src/NativeQuiescoNative.ts', 'ios/QuiescoNative.mm', 'ios/QuiescoNativeImpl.swift', 'QuiescoNative.podspec', 'android/build.gradle']) {
      expect(read(file), file).not.toMatch(/ExpoModulesCore|expo-module-gradle-plugin|from 'expo'|import expo\./);
    }
    expect(fs.existsSync(path.join(root, 'expo-module.config.json'))).toBe(false);
  });

  it('tells Codegen where the spec is and which names the native code uses', () => {
    expect(pkg.codegenConfig).toEqual({ name: 'QuiescoNativeSpec', type: 'modules', jsSrcsDir: 'src', android: { javaPackageName: 'dev.quiesco.nativemodule' } });
    expect(objc).toContain(`#import <${pkg.codegenConfig.name}/${pkg.codegenConfig.name}.h>`);
    expect(kotlin).toContain(`package ${pkg.codegenConfig.android.javaPackageName}`);
    expect(spec).toContain("TurboModuleRegistry.get<Spec>('QuiescoNative')");
  });

  it('publishes every native source, the podspec and the autolinking config', () => {
    const ios = fs.readdirSync(path.join(root, 'ios')).map((f) => `ios/${f}`);
    const files = [...ios, 'QuiescoNative.podspec', 'react-native.config.js', 'android/build.gradle', 'android/src/main/AndroidManifest.xml', 'src/NativeQuiescoNative.ts'];
    expect(files.filter((f) => !published(f))).toEqual([]);
  });
});

describe('the spec and its implementations', () => {
  it('index.ts lists every method of the spec', () => {
    expect(specMethods.length).toBeGreaterThan(20);
    expect([...METHODS]).toEqual(specMethods);
  });

  it('Android overrides every method; the iOS-only ones reject', () => {
    const overrides = [...kotlin.matchAll(/^ {2}override fun (\w+)\(/gm)].map((m) => m[1] as string).filter((n) => n !== 'initialize' && n !== 'invalidate');
    expect(overrides.sort()).toEqual([...specMethods].sort());
    // idleState is synchronous: it answers "settled" instead.
    for (const name of IOS_ONLY.filter((n) => n !== 'idleState')) expect(kotlin, name).toMatch(new RegExp(`override fun ${name}\\(.*\\) = iosOnly\\("${name}", promise\\)`));
    expect(kotlin).toContain('class QuiescoNativeModule(context: ReactApplicationContext) : NativeQuiescoNativeSpec(context)');
  });

  it('iOS implements every method, handing all but the Android-only ones on to Swift', () => {
    const implemented = [...objc.matchAll(/^- \([^)]*\)(\w+)/gm)].map((m) => m[1] as string).filter((n) => n !== 'init' && n !== 'getTurboModule');
    expect(implemented.sort()).toEqual([...specMethods].sort());
    for (const name of specMethods.filter((n) => !ANDROID_ONLY.includes(n as keyof Spec))) {
      expect(objc, name).toMatch(new RegExp(`\\[QuiescoNativeImpl ${name}[:\\]]`));
      expect(swift, name).toMatch(new RegExp(`public static func ${name}\\(`));
    }
    expect(objc).toContain('@interface QuiescoNative : NSObject <NativeQuiescoNativeSpec>');
    expect(objc).toContain('return @"QuiescoNative";');
  });

  it('nothing is on both platforms\' "not here" lists', () => {
    expect(IOS_ONLY.filter((n) => ANDROID_ONLY.includes(n))).toEqual([]);
    for (const name of [...IOS_ONLY, ...ANDROID_ONLY]) expect(specMethods).toContain(name);
  });
});

describe('facade', () => {
  const native = Object.fromEntries(specMethods.map((name) => [name, vi.fn((...args: unknown[]) => [name, ...args])])) as unknown as Spec;

  it('offers the methods of the platform only', () => {
    expect(Object.keys(facade(native, 'ios')).sort()).toEqual(specMethods.filter((n) => !ANDROID_ONLY.includes(n as keyof Spec)).sort());
    expect(Object.keys(facade(native, 'android')).sort()).toEqual(specMethods.filter((n) => !IOS_ONLY.includes(n as keyof Spec)).sort());
  });

  it('hands the arguments on and the result back', () => {
    expect(facade(native, 'ios').tap(7, 1, 2, 50, 1)).toEqual(['tap', 7, 1, 2, 50, 1]);
    expect(facade(native, 'android').getLaunchParams()).toEqual(['getLaunchParams']);
  });

  it('is null where there is no React Native (this test, the web)', () => {
    expect(QuiescoNative).toBeNull();
  });
});

describe('autolinking (react-native.config.js)', () => {
  const load = (value: string | undefined): { dependency: { platforms: Record<string, unknown> } } => {
    const before = process.env['EXPO_PUBLIC_QUIESCO'];
    if (value === undefined) delete process.env['EXPO_PUBLIC_QUIESCO'];
    else process.env['EXPO_PUBLIC_QUIESCO'] = value;
    try {
      const require = createRequire(import.meta.url);
      const file = path.join(root, 'react-native.config.js');
      delete require.cache[file];
      return require(file) as { dependency: { platforms: Record<string, unknown> } };
    } finally {
      if (before === undefined) delete process.env['EXPO_PUBLIC_QUIESCO'];
      else process.env['EXPO_PUBLIC_QUIESCO'] = before;
    }
  };

  it('links both platforms in e2e builds', () => {
    expect(load('1').dependency.platforms).toEqual({ ios: {}, android: {} });
  });

  it('links nothing in any other build', () => {
    for (const value of [undefined, '', '0', 'true']) expect(load(value).dependency.platforms, String(value)).toEqual({ ios: null, android: null });
  });

  it('Android: the library stops a build that links it without the switch, and drops the autolinking cache', () => {
    const gradle = read('android/build.gradle');
    expect(gradle).toContain("providers.environmentVariable('EXPO_PUBLIC_QUIESCO').orNull != '1'");
    expect(gradle).toContain("new File(rootProject.projectDir, 'build/generated/autolinking')");
    expect(gradle.indexOf('throw new GradleException')).toBeLessThan(gradle.indexOf("apply plugin: 'com.android.library'"));
    expect(gradle).toContain("apply plugin: 'com.facebook.react'");
  });

  it('Android: captures the launch parameters from process start', () => {
    const manifest = read('android/src/main/AndroidManifest.xml');
    expect(manifest).toContain('android:name="dev.quiesco.nativemodule.QuiescoNativeInit"');
    expect(manifest).toContain('android:authorities="${applicationId}.quiesco-native-init"');
    expect(read('android/src/main/java/dev/quiesco/nativemodule/QuiescoNativePackage.kt')).toContain('true, // needsEagerInit');
  });

  it('iOS: the podspec is at the package root, takes the package version, links IOKit and compiles every source', () => {
    const podspec = read('QuiescoNative.podspec');
    expect(podspec).toContain("package['version']");
    expect(podspec).toContain("s.frameworks = 'IOKit'");
    expect(podspec).toContain("s.source_files = 'ios/**/*.{h,m,mm,swift}'");
    expect(podspec).toContain('install_modules_dependencies(s)');
    expect(fs.readdirSync(root).filter((f) => f.endsWith('.podspec'))).toEqual(['QuiescoNative.podspec']);
  });
});
