/**
 * A React Native app without Expo (made with `@react-native-community/cli init`): what kind of project a
 * package.json is, and what the native projects in ios/ and android/ say about the app. Nothing here
 * generates native code: the directories are the project's own.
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
 * `expo` when the project depends on it (also a React Native app that added Expo's modules: it is built
 * with `expo prebuild` only when it has a config, which `quiesco build` finds out), `react-native` when it
 * depends on React Native alone, null for anything else.
 */
export function projectKind(pkg: Deps | null): ProjectKind | null {
  if (pkg === null) return null;
  const has = (name: string): boolean => pkg.dependencies?.[name] !== undefined || pkg.devDependencies?.[name] !== undefined;
  if (has('expo')) return 'expo';
  return has('react-native') ? 'react-native' : null;
}

export interface BareApp {
  /** `name` of app.json: what the template names the Xcode project, its scheme and the `.app` after. */
  name: string | undefined;
  /** Whether `ios/<name>.xcodeproj` exists (the scheme and the `.app` are named after it). */
  iosProject: boolean;
  /** PRODUCT_BUNDLE_IDENTIFIER of the app target in the Xcode project. */
  bundleId: string | undefined;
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
  if (pbxproj === null) return undefined;
  const products = [...pbxproj.matchAll(/PRODUCT_NAME\s*=\s*"?([^";]+)"?\s*;/g)].map((m) => (m[1] as string).trim());
  const product = products.find((p) => !p.includes('$')) ?? (products.some((p) => /^\$[({]TARGET_NAME[)}]$/.test(p)) ? name : undefined);
  const ids = [...pbxproj.matchAll(/PRODUCT_BUNDLE_IDENTIFIER\s*=\s*"?([^";\s]+)"?\s*;/g)].map((m) => {
    const id = m[1] as string;
    if (product === undefined) return id;
    // rfc1034identifier: every character that is not a letter, a digit, "-" or "." becomes "-".
    return id.replace(/\$[({]PRODUCT_NAME:rfc1034identifier[)}]/g, product.replace(/[^A-Za-z0-9.-]/g, '-')).replace(/\$[({]PRODUCT_NAME[)}]/g, product);
  });
  return ids.find((id) => !id.includes('$') && !/tests?$/i.test(id));
}

export function bareApp(ctx: CliContext): BareApp {
  let name: string | undefined;
  try {
    const app = JSON.parse(ctx.readFile(path.join(ctx.cwd, 'app.json')) ?? '{}') as { name?: unknown };
    if (typeof app.name === 'string' && app.name !== '') name = app.name;
  } catch {
    // not JSON: the name stays unknown
  }
  const project = name === undefined ? null : path.join(ctx.cwd, 'ios', `${name}.xcodeproj`, 'project.pbxproj');
  const pbxproj = project === null ? null : ctx.readFile(project);
  const gradle = ctx.readFile(path.join(ctx.cwd, 'android/app/build.gradle')) ?? ctx.readFile(path.join(ctx.cwd, 'android/app/build.gradle.kts'));
  return { name, iosProject: pbxproj !== null, bundleId: xcodeBundleId(pbxproj, name), androidPackage: gradleApplicationId(gradle) };
}
