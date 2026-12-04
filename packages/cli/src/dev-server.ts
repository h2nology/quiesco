/**
 * The Metro dev server for `quiesco test` (issue #5), like Playwright's `webServer`: when the app loads its JS
 * from Metro (`devClient.metroUrl` or `devServer.url` on iOS / Android, `apps.web.url` on the web) and nothing answers there,
 * start Metro (`expo start`, or `react-native start` in a project without Expo) with EXPO_PUBLIC_QUIESCO=1, wait until it is ready, and stop it when the run ends. A
 * Metro that is already running is used as it is. Here, in the CLI, because it is the one process of the run:
 * parallel workers (cucumber-js child processes, Jest workers) would each start and stop their own.
 *
 * The web build of a project without Expo is not Metro's: `apps.web.url` is then another server (Vite's by
 * default, `apps.web.command`), which is ready when it answers at all.
 */
import path from 'node:path';

import type { QuiescoConfig } from '@quiesco/core';
import { REUSED_DEV_SERVER_ENV } from '@quiesco/core';

import { projectKind } from './bare.js';
import type { BackgroundProcess, CliContext, CliPlatform } from './context.js';

export const DEFAULT_DEV_SERVER_TIMEOUT_MS = 120_000;
const POLL_MS = 500;
const DEFAULT_METRO_URL = 'http://localhost:8081';

/** Where the app loads its JS from on `platform`, or null when it does not use a dev server. */
export function devServerUrl(config: QuiescoConfig, platform: CliPlatform): string | null {
  if (platform === 'web') return config.apps.web?.url ?? null;
  const dc = config.apps[platform]?.devClient;
  // No dev client: a React Native debug build without Expo names its Metro in devServer.url.
  return dc === undefined ? (config.devServer?.url ?? null) : (dc.metroUrl ?? DEFAULT_METRO_URL);
}

/** Whether Metro answers at `url` (its `/status` says `packager-status:running`). */
export async function metroRunning(ctx: CliContext, url: string): Promise<boolean> {
  const r = await ctx.httpGet(new URL('/status', url).toString(), 2000);
  return r !== null && r.body.includes('packager-status:running');
}

export interface DevServer {
  /** Stops Metro when this run started it; nothing otherwise. */
  stop(): Promise<void>;
  /** For the runner: QUIESCO_DEV_SERVER_REUSED=<url> when a Metro Quiesco did not start is used (issue #19). */
  env: Record<string, string>;
}

const NOTHING: DevServer = { stop: async () => {}, env: {} };

/**
 * Make sure the dev server the app needs is running. Returns how to stop what was started. Throws when it
 * was started but did not become ready (with the end of its log).
 */
export async function ensureDevServer(ctx: CliContext, config: QuiescoConfig, platform: CliPlatform): Promise<DevServer> {
  const url = devServerUrl(config, platform);
  if (url === null) return NOTHING;
  // Metro serves the app: in appDir when the tests are a package of their own (issue #54).
  const appDir = config.appDir ?? ctx.cwd;
  const webCommand = platform === 'web' ? webServerCommand(ctx, config, appDir) : null;
  const name = webCommand === null ? 'Metro' : 'the web dev server';
  const running = webCommand === null ? () => metroRunning(ctx, url) : () => answers(ctx, url);
  if (await running()) {
    ctx.out(`quiesco: using ${webCommand === null ? 'the Metro dev server' : name} at ${url}`);
    return { ...NOTHING, env: { [REUSED_DEV_SERVER_ENV]: url } };
  }
  const opts = config.devServer ?? {};
  const where = new URL(url);
  if (opts.autoStart === false || !['localhost', '127.0.0.1', '[::1]'].includes(where.hostname)) {
    ctx.out(`quiesco: nothing answers at ${url}; start ${name} there with EXPO_PUBLIC_QUIESCO=1 — ${opts.autoStart === false ? 'devServer.autoStart is false' : 'it is not on this machine'}`);
    return NOTHING;
  }
  const port = where.port !== '' ? where.port : where.protocol === 'https:' ? '443' : '80';
  const [command, ...args] = (webCommand ?? opts.command ?? defaultCommand(ctx, appDir)).map((a) => a.replaceAll('{port}', port));
  if (command === undefined) throw new Error(`${webCommand === null ? 'devServer.command' : 'apps.web.command'} is empty`);
  const logFile = path.join(ctx.cwd, config.artifacts?.dir ?? 'artifacts', webCommand === null ? 'metro.log' : 'web-server.log');
  ctx.out(`quiesco: starting ${name} (${[command, ...args].join(' ')})${appDir !== ctx.cwd ? ` in ${appDir}` : ''} with EXPO_PUBLIC_QUIESCO=1; log: ${path.relative(ctx.cwd, logFile)}`);
  const proc = ctx.spawnBackground(command, args, { cwd: appDir, env: { ...ctx.env, EXPO_PUBLIC_QUIESCO: '1' }, logFile });
  const offInterrupt = ctx.onInterrupt(() => proc.stop());
  const server: DevServer = {
    env: {},
    stop: async () => {
      offInterrupt();
      await proc.stop();
    },
  };
  await waitReady(ctx, url, proc, opts.timeoutMs ?? DEFAULT_DEV_SERVER_TIMEOUT_MS, logFile, running, webCommand === null ? 'Metro' : 'The web dev server').catch(async (e: unknown) => {
    await server.stop();
    throw e;
  });
  ctx.out(`quiesco: ${name} is ready at ${url}`);
  return server;
}

/** Whether anything answers at `url` (a server that is not Metro has no `/status` to ask). */
async function answers(ctx: CliContext, url: string): Promise<boolean> {
  return (await ctx.httpGet(url, 2000)) !== null;
}

/** Vite's dev server; `--strictPort`: on another port the app would not be where `apps.web.url` says. */
export const DEFAULT_WEB_COMMAND = ['npx', 'vite', '--port', '{port}', '--strictPort'];

/**
 * The command of the server at `apps.web.url` when that is not Metro: `apps.web.command`, or Vite's in a
 * project without Expo (no Metro serves the web there). Null: Metro (`expo start`).
 */
export function webServerCommand(ctx: CliContext, config: QuiescoConfig, appDir: string): string[] | null {
  const own = config.apps.web?.command;
  if (own !== undefined) return own;
  return projectKind(readPackage(ctx, appDir)) === 'react-native' ? DEFAULT_WEB_COMMAND : null;
}

function readPackage(ctx: CliContext, appDir: string): Parameters<typeof projectKind>[0] {
  try {
    return JSON.parse(ctx.readFile(path.resolve(ctx.cwd, appDir, 'package.json')) ?? 'null') as Parameters<typeof projectKind>[0];
  } catch {
    return null; // not JSON: taken for an Expo project, as before
  }
}

/** Expo's dev server, or React Native's own in an app without Expo (there is no `expo` to run). */
export function defaultCommand(ctx: CliContext, appDir: string): string[] {
  return ['npx', ...(projectKind(readPackage(ctx, appDir)) === 'react-native' ? ['react-native'] : ['expo']), 'start', '--port', '{port}'];
}

async function waitReady(ctx: CliContext, url: string, proc: BackgroundProcess, timeoutMs: number, logFile: string, running: () => Promise<boolean>, name: string): Promise<void> {
  let exitCode: number | null = null;
  void proc.exited.then((c) => (exitCode = c));
  for (let waited = 0; ; waited += POLL_MS) {
    if (await running()) return;
    if (exitCode !== null) throw new Error(`${name} exited (code ${exitCode}) before it was ready.${tail(ctx, logFile)}`);
    if (waited >= timeoutMs) throw new Error(`${name} was not ready at ${url} within ${timeoutMs}ms (devServer.timeoutMs).${tail(ctx, logFile)}`);
    await ctx.sleep(POLL_MS);
  }
}

function tail(ctx: CliContext, logFile: string): string {
  const text = ctx.readFile(logFile);
  if (text === null || text.trim() === '') return '';
  return `\nLast lines of ${logFile}:\n${text.trimEnd().split('\n').slice(-15).join('\n')}`;
}
