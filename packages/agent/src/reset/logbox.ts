/**
 * React Native's LogBox (issue #31). Browsers have none: the web build gets this module, iOS / Android
 * get logbox.native.ts.
 */
import type { LogBoxLike } from './logbox-like';

export type { LogBoxLike } from './logbox-like';

export function appLogBox(): LogBoxLike | null {
  return null;
}
