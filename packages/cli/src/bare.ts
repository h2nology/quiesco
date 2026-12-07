/**
 * A React Native app whose native projects are its own (made with `@react-native-community/cli init`, or
 * an app with Expo's modules that keeps ios/ and android/ in git): what kind of project a package.json
 * is, who makes the native projects, and what they say about the app. Nothing here generates native
 * code: the directories are the project's own.
 */
import path from 'node:path';

import type { CliContext } from './context.js';

export type ProjectKind = 'expo' | 'react-native';

/** The oldest supported React Native: the New Architecture is always on from 0.83 (Expo SDK 55's). */
export const MIN_REACT_NATIVE = '0.83';

interface Deps {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

/**
 * `expo` when the project depends on it (also a React Native app that added Expo's modules: whether it is
 * built with `expo prebuild` is {@link nativeProjects}' question), `react-native` when it depends on React
 * Native alone, null for anything else. It decides the JavaScript side: Metro's config, the dev server,
 * the web build.
 */
export function projectKind(pkg: Deps | null): ProjectKind | null {
  if (pkg === null) return null;
  const has = (name: string): boolean => pkg.dependencies?.[name] !== undefined || pkg.devDependencies?.[name] !== undefined;
  if (has('expo')) return 'expo';
  return has('react-native') ? 'react-native' : null;
}

/** Who makes ios/ and android/: `expo prebuild`, from the app config, or the project itself. */
export type NativeProjects = 'prebuild' | 'own';

/**
 * `own` without Expo, and with Expo when git tracks files in ios/ or android/: the project maintains them
 * by hand, so nothing may be written into the app config for them and `expo prebuild` must not run (it
 * would generate them anew). A project that ignores the directories, has none yet or is not in git gets
 * them from `expo prebuild`.
 */
export async function nativeProjects(ctx: CliContext, pkg: Deps | null): Promise<NativeProjects> {
  if (projectKind(pkg) !== 'expo') return 'own';
  const dirs = ['ios', 'android'].filter((d) => ctx.exists(path.join(ctx.cwd, d)));
  if (dirs.length === 0) return 'prebuild';
  const tracked = await ctx.exec('git', ['ls-files', '--', ...dirs], { cwd: ctx.cwd }).catch(() => null);
  return tracked !== null && tracked.code === 0 && tracked.stdout.trim() !== '' ? 'own' : 'prebuild';
}

export interface BareApp {
  /** `name` of app.json: what the template names the Xcode project, its scheme and the `.app` after. */
  name: string | undefined;
  /** Whether `ios/<name>.xcodeproj` exists (the scheme and the `.app` are named after it). */
  iosProject: boolean;
  /** PRODUCT_BUNDLE_IDENTIFIER of the app target in the Xcode project. */
  bundleId: string | undefined;
  /** Every bundle identifier an app target may have: one per build configuration (Debug, a QA build …). */
  bundleIds: string[];
  /** `applicationId` of android/app/build.gradle(.kts). */
  androidPackage: string | undefined;
}

/** `applicationId "x"` / `applicationId = "x"` in a Gradle build file. */
export function gradleApplicationId(source: string | null): string | undefined {
  return source === null ? undefined : /applicationId\s*(?:=\s*)?['"]([^'"]+)['"]/.exec(source)?.[1];
}

/**
 * The bundle identifier of the app target: the first one that is not a test target's and has no build
 * setting left in it. `$(PRODUCT_NAME)` and `$(PRODUCT_NAME:rfc1034identifier)` (React Native's template:
 * `org.reactjs.native.example.$(PRODUCT_NAME:rfc1034identifier)`) are filled in with the product name of the
 * project, or `name` when that is `$(TARGET_NAME)`.
 */
export function xcodeBundleId(pbxproj: string | null, name?: string): string | undefined {
  return xcodeBundleIds(pbxproj, name)[0];
}

/**
 * The bundle identifiers of the project that are not a test target's and have no build setting left in
 * them, the app's first: an extension's (a widget, a notification service) starts with its app's, so the
 * ones others start with come before the rest.
 */
export function xcodeBundleIds(pbxproj: string | null, name?: string): string[] {
  if (pbxproj === null) return [];
  const products = [...pbxproj.matchAll(/PRODUCT_NAME\s*=\s*"?([^";]+)"?\s*;/g)].map((m) => (m[1] as string).trim());
  const product = products.find((p) => !p.includes('$')) ?? (products.some((p) => /^\$[({]TARGET_NAME[)}]$/.test(p)) ? name : undefined);
  const ids = [...pbxproj.matchAll(/PRODUCT_BUNDLE_IDENTIFIER\s*=\s*"?([^";\s]+)"?\s*;/g)].map((m) => {
    const id = m[1] as string;
    if (product === undefined) return id;
    // rfc1034identifier: every character that is not a letter, a digit, "-" or "." becomes "-".
    return id.replace(/\$[({]PRODUCT_NAME:rfc1034identifier[)}]/g, product.replace(/[^A-Za-z0-9.-]/g, '-')).replace(/\$[({]PRODUCT_NAME[)}]/g, product);
  });
  const usable = [...new Set(ids)].filter((id) => !id.includes('$') && !/tests?$/i.test(id));
  const apps = usable.filter((id) => usable.some((other) => other.startsWith(`${id}.`)));
  return [...apps, ...usable.filter((id) => !apps.includes(id))];
}

export function bareApp(ctx: CliContext): BareApp {
  let name: string | undefined;
  try {
    const app = JSON.parse(ctx.readFile(path.join(ctx.cwd, 'app.json')) ?? '{}') as { name?: unknown };
    if (typeof app.name === 'string' && app.name !== '') name = app.name;
  } catch {
    // not JSON: the name stays unknown
  }
  const pbx = (n: string): string | null => ctx.readFile(path.join(ctx.cwd, 'ios', `${n}.xcodeproj`, 'project.pbxproj'));
  let pbxproj = name === undefined ? null : pbx(name);
  if (pbxproj === null) {
    // app.json does not name it (an app with Expo has `expo.name`, and a project of any name): the one
    // Xcode project in ios/.
    const projects = ctx.listDir(path.join(ctx.cwd, 'ios')).filter((f) => f.endsWith('.xcodeproj'));
    if (projects.length === 1) {
      name = (projects[0] as string).slice(0, -'.xcodeproj'.length);
      pbxproj = pbx(name);
    }
  }
  const gradle = ctx.readFile(path.join(ctx.cwd, 'android/app/build.gradle')) ?? ctx.readFile(path.join(ctx.cwd, 'android/app/build.gradle.kts'));
  const bundleIds = xcodeBundleIds(pbxproj, name);
  return { name, iosProject: pbxproj !== null, bundleId: bundleIds[0], bundleIds, androidPackage: gradleApplicationId(gradle) };
}
