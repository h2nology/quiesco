import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { quiescoAgent } from '../vite.mjs';

const agentSrc = path.resolve(__dirname, '../src');
const e2e = { EXPO_PUBLIC_QUIESCO: '1' };
const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'quiesco-vite-'));

describe('quiescoAgent (Vite)', () => {
  it('resolves @quiesco/agent to the stub in builds that are not e2e builds, and nothing else', () => {
    const root = tmp();
    for (const command of ['build', 'serve']) {
      const config = quiescoAgent({ env: {} }).config({ root }, { command }) as { resolve: { alias: { find: RegExp; replacement: string }[] }; optimizeDeps?: unknown };
      expect(config.resolve.alias).toEqual([{ find: /^@quiesco\/agent$/, replacement: path.join(agentSrc, 'stub.ts') }]);
      expect(config.optimizeDeps).toBeUndefined();
      expect(config.resolve.alias[0]?.find.test('@quiesco/agent/vite')).toBe(false);
    }
    expect(fs.existsSync(path.join(root, '.quiesco'))).toBe(false);
    expect(fs.existsSync(path.join(agentSrc, 'stub.ts'))).toBe(true);
  });

  it('e2e build: the real agent, without @quiesco/native, with a generated build-config', () => {
    const root = tmp();
    const plugin = quiescoAgent({ env: e2e });
    const config = plugin.config({ root }, { command: 'build' }) as { resolve: { alias: { find: RegExp; replacement: string }[] }; optimizeDeps?: unknown };
    // react-native-web has no TurboModuleRegistry for the native package's spec to import
    expect(config.resolve.alias).toEqual([{ find: /^@quiesco\/native$/, replacement: path.join(agentSrc, 'no-native.ts') }]);
    expect(fs.existsSync(path.join(agentSrc, 'no-native.ts'))).toBe(true);
    const file = path.join(root, '.quiesco', 'build-config.export.js');
    expect(plugin.resolveId('./build-config', path.join(agentSrc, 'runtime.ts'))).toBe(file);
    expect(plugin.resolveId('./build-config', `${path.join(agentSrc, 'runtime.ts')}?v=1`)).toBe(file);
    expect(fs.readFileSync(file, 'utf8')).toMatch(/export const buildConfig = \{"port":null,"session":null,"bundle":\{"builtAt":\d+,"watching":false,"reason":"export"\}\};/);
    expect(fs.readFileSync(path.join(root, '.quiesco', '.gitignore'), 'utf8')).toContain('\n*\n');
    // a './build-config' of the app, and everything else, is left alone
    expect(plugin.resolveId('./build-config', '/app/src/main.ts')).toBeNull();
    expect(plugin.resolveId('./build-config', undefined)).toBeNull();
    expect(plugin.resolveId('@quiesco/agent', '/app/src/main.ts')).toBeNull();
  });

  it('e2e dev server: pre-bundles the agent (it calls require()), and writes nothing', () => {
    const root = tmp();
    const plugin = quiescoAgent({ env: e2e });
    const config = plugin.config({ root }, { command: 'serve' }) as { optimizeDeps: { include: string[] } };
    expect(config.optimizeDeps.include).toEqual(['@quiesco/agent']);
    expect(plugin.resolveId('./build-config', path.join(agentSrc, 'runtime.ts'))).toBeNull();
    expect(fs.existsSync(path.join(root, '.quiesco'))).toBe(false);
  });

  it('`enabled` decides over the environment', () => {
    const on = quiescoAgent({ env: {}, enabled: true }).config({ root: tmp() }, { command: 'serve' }) as { optimizeDeps?: unknown };
    expect(on.optimizeDeps).toBeDefined();
    const off = quiescoAgent({ env: e2e, enabled: false }).config({ root: tmp() }, { command: 'serve' }) as { optimizeDeps?: unknown };
    expect(off.optimizeDeps).toBeUndefined();
  });

  it('is published with its types', () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8')) as { files: string[]; exports: Record<string, unknown> };
    expect(pkg.exports['./vite']).toEqual({ types: './vite.d.mts', default: './vite.mjs' });
    expect(pkg.files).toEqual(expect.arrayContaining(['vite.mjs', 'vite.d.mts', 'metro.cjs', 'src']));
  });
});
