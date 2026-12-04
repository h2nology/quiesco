// @ts-check
/**
 * Vite integration: what `withQuiesco()` (metro.cjs) is for Metro, for a React Native app whose web build
 * is made with Vite and react-native-web.
 *
 *   // vite.config.mts
 *   import { quiescoAgent } from '@quiesco/agent/vite';
 *   export default defineConfig({ plugins: [quiescoAgent()], resolve: { alias: { 'react-native': 'react-native-web' } } });
 *
 * - Not an e2e build (`EXPO_PUBLIC_QUIESCO !== '1'`): `@quiesco/agent` resolves to the stub, so no agent
 *   code reaches the bundle.
 * - e2e build (`vite build`): the agent's `build-config` module is replaced by a generated file carrying
 *   the bundle identity (when it was built; it does not follow source changes), as in a Metro export.
 * - e2e dev server (`vite`): the agent is pre-bundled (`optimizeDeps.include`). It is written for Metro
 *   and calls `require()` for the modules it must not load at import time (react-native, scheduler); the
 *   dev server serves a package that is not pre-bundled as it is, and a browser has no `require`.
 *   A package installed from the registry is pre-bundled anyway; a linked one (a monorepo) is not.
 *
 * The connection parameters need nothing here: @quiesco/web gives them to the page before its scripts run.
 * Nothing puts the agent first either: `import '@quiesco/agent'` must be the entry's first import.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
/** @type {{ isE2E(env: NodeJS.ProcessEnv): boolean; writeBuildConfig(projectRoot: string, env: NodeJS.ProcessEnv, argv: readonly string[], now: number, opts: { watch: { watching: boolean; reason?: string } }): string }} */
const metro = require('./metro.cjs');

const AGENT = '@quiesco/agent';
const AGENT_SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'src');
const STUB = path.join(AGENT_SRC, 'stub.ts');
const NO_NATIVE = path.join(AGENT_SRC, 'no-native.ts');

/**
 * @param {{ enabled?: boolean; env?: NodeJS.ProcessEnv }} [options]
 *   `enabled`: whether this is an e2e build (default: `EXPO_PUBLIC_QUIESCO=1`).
 */
export function quiescoAgent(options = {}) {
  const env = options.env ?? process.env;
  const enabled = options.enabled ?? metro.isE2E(env);
  /** @type {string | null} */
  let buildConfigFile = null;
  return {
    name: 'quiesco-agent',
    /** @type {'pre'} */
    enforce: 'pre',
    /**
     * @param {{ root?: string }} config
     * @param {{ command: string }} when
     */
    config(config, { command }) {
      if (!enabled) return { resolve: { alias: [{ find: /^@quiesco\/agent$/, replacement: STUB }] } };
      // The web has no native module, and react-native-web none of what its spec imports.
      const resolve = { alias: [{ find: /^@quiesco\/native$/, replacement: NO_NATIVE }] };
      if (command !== 'build') return { resolve, optimizeDeps: { include: [AGENT] } };
      buildConfigFile = metro.writeBuildConfig(path.resolve(config.root ?? process.cwd()), env, ['export'], Date.now(), { watch: { watching: false, reason: 'export' } });
      return { resolve };
    },
    /**
     * @param {string} source
     * @param {string | undefined} importer
     */
    resolveId(source, importer) {
      if (buildConfigFile !== null && source === './build-config' && importer !== undefined && path.dirname(importer.split('?')[0] ?? '') === AGENT_SRC) return buildConfigFile;
      return null;
    },
  };
}
