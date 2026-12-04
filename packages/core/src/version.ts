/**
 * Issue #133: the host's own version, and what to say when the agent in the app is another one. Quiesco's
 * packages are released together and only work at the same version; the protocol version does not tell
 * two releases apart, so an app that still runs the previous agent (a dev server that serves it from its
 * cache, an app built before the upgrade) went unnoticed and its failures looked like regressions.
 */
import { createRequire } from 'node:module';

import type { BundleInfo } from '@quiesco/protocol';

/** The version of this `@quiesco/core` (every Quiesco package has the same). */
export const HOST_VERSION: string = (createRequire(import.meta.url)('../package.json') as { version: string }).version;

/**
 * The error message for an agent of another version, or null when it is the host's. What to do depends on
 * where the app's JS comes from: a dev server keeps the old agent in its cache; a bundle built into the
 * app (or a one-off export) is as old as its build.
 */
export function agentVersionMismatch(agent: string, bundle: BundleInfo | undefined, host: string = HOST_VERSION): string | null {
  if (agent === host) return null;
  const devServer = "restart the dev server with a cleared cache (npx expo start --clear, or npx react-native start --reset-cache without Expo; when quiesco test starts it, stop the one that is running and add '--clear' to devServer.command for one run)";
  const rebuild = "build the app's JS again with the installed version (the JS is built into the app or is a one-off export)";
  const fix = bundle === undefined ? `${devServer}, or ${rebuild}` : bundle.watching ? devServer : rebuild;
  return [
    `The app runs @quiesco/agent ${agent}, but the tests run Quiesco ${host}. Quiesco's packages only work at the same version.`,
    `If the project has ${host} installed everywhere (npx quiesco doctor checks this), the app's JS is older than the install: ${fix}.`,
  ].join('\n');
}
