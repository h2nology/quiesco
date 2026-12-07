/**
 * Where an Expo project renders its root (issue #20): the entry file, the component it registers, and
 * the files `<QuiescoRoot>` may be in.
 */
import path from 'node:path';

import type { CliContext } from './context.js';

const SOURCE_EXTENSIONS = ['.tsx', '.ts', '.jsx', '.js'];

/** Root layouts of Expo Router apps and the usual root component files. */
const ROOT_CANDIDATES = ['app/_layout', 'src/app/_layout', 'App', 'src/App'].flatMap((base) => SOURCE_EXTENSIONS.map((ext) => `${base}${ext}`));

/** `file` as given or with a source extension (or as a directory with an index file); null when none exists. */
export function resolveSource(ctx: CliContext, file: string): string | null {
  const candidates = [file, ...SOURCE_EXTENSIONS.map((ext) => `${file}${ext}`), ...SOURCE_EXTENSIONS.map((ext) => path.join(file, `index${ext}`))];
  return candidates.find((f) => /\.[cm]?[jt]sx?$/.test(f) && ctx.exists(f)) ?? null;
}

/** The project's entry file from package.json "main"; null for package entries (expo-router/entry) or when missing. */
export function entryFile(ctx: CliContext, main: string | undefined): string | null {
  return main === undefined ? null : resolveSource(ctx, path.join(ctx.cwd, main));
}

/**
 * The component an entry registers with `registerRootComponent(App)`, when `App` is imported (or required)
 * from a local file: its name and that file. null for anything else (inline components, packages, several calls).
 */
export function registeredRoot(ctx: CliContext, entry: string, source: string): { name: string; file: string | null; importPath: string; required: boolean } | null {
  const calls = [...source.matchAll(/registerRootComponent\(\s*([A-Za-z_$][\w$]*)\s*\)/g)];
  if (calls.length !== 1) return null;
  const name = (calls[0] as RegExpMatchArray)[1] as string;
  const imported =
    new RegExp(`import\\s+(?:${name}\\b|\\{[^}]*\\b(?:default\\s+as\\s+)?${name}\\b[^}]*\\})[^;'"]*from\\s+['"](\\.{1,2}/[^'"]+)['"]`).exec(source) ??
    // const App = require('./App') / const { App } = require('./App'): an entry that must run code before the app loads.
    new RegExp(`(?:const|let|var)\\s+(?:${name}\\b|\\{[^}]*\\b${name}\\b[^}]*\\})\\s*=\\s*require\\(\\s*['"](\\.{1,2}/[^'"]+)['"]\\s*\\)`).exec(source);
  if (imported === null) return null;
  const importPath = imported[1] as string;
  return { name, file: resolveSource(ctx, path.resolve(path.dirname(entry), importPath)), importPath, required: !imported[0].startsWith('import') };
}

/** The files `<QuiescoRoot>` is looked for in: the usual root files, the entry and the component it registers. */
export function rootSourceFiles(ctx: CliContext, main: string | undefined): string[] {
  const files = ROOT_CANDIDATES.map((f) => path.join(ctx.cwd, f));
  const entry = entryFile(ctx, main);
  if (entry !== null) {
    files.push(entry);
    const root = registeredRoot(ctx, entry, ctx.readFile(entry) ?? '');
    if (root?.file != null) files.push(root.file);
  }
  return [...new Set(files)].filter((f) => ctx.exists(f));
}

/**
 * Issue #20: wrap the component an entry registers in `<QuiescoRoot>`, without JSX (the entry is often
 * index.ts). Returns the new source, or null when the entry does not have the plain
 * `registerRootComponent(App)` shape with a local `App`, or already mentions QuiescoRoot.
 */
export function wrapRegisteredRoot(ctx: CliContext, entry: string, source: string): string | null {
  if (source.includes('QuiescoRoot')) return null;
  const root = registeredRoot(ctx, entry, source);
  // An entry written by hand around a require: its root file is only looked into, not rewritten.
  if (root === null || root.required) return null;
  const agentImport = /^import '@quiesco\/agent';/m;
  let out = agentImport.test(source)
    ? source.replace(agentImport, "import { QuiescoRoot } from '@quiesco/agent';")
    : `import { QuiescoRoot } from '@quiesco/agent'; // first: Quiesco hooks into React before the app loads\n${source}`;
  out = out.replace(/(import\s[^;]*?from\s+['"]expo['"];?\n|import\s+['"]expo['"];?\n)/, `$1import { createElement } from 'react';\n`);
  if (!out.includes("import { createElement } from 'react';")) out = out.replace(/(^import \{ QuiescoRoot \}[^\n]*\n)/m, `$1import { createElement } from 'react';\n`);
  const wrapper = [
    `// <QuiescoRoot> connects the app to Quiesco and remounts it for the soft reset before each scenario`,
    `// (it renders ${root.name} unchanged in builds without EXPO_PUBLIC_QUIESCO=1).`,
    `function QuiescoApp() {`,
    `  return createElement(QuiescoRoot, null, createElement(${root.name}));`,
    `}`,
    ``,
    `registerRootComponent(QuiescoApp)`,
  ].join('\n');
  return out.replace(/registerRootComponent\(\s*[A-Za-z_$][\w$]*\s*\)/, wrapper);
}

/**
 * A Vite config (the web build of a React Native app without Expo) with `quiescoAgent()` first in its
 * `plugins`. Null when it already has it, is not an ES module, or has no `plugins: [` to add it to.
 */
export function wrapViteConfig(source: string): string | null {
  if (source.includes('quiescoAgent') || !/^\s*(?:import|export)\s/m.test(source)) return null;
  const plugins = /\bplugins\s*:\s*\[/.exec(source);
  if (plugins === null) return null;
  const at = plugins.index + plugins[0].length;
  const empty = /^\s*\]/.test(source.slice(at));
  return `import { quiescoAgent } from '@quiesco/agent/vite';\n${source.slice(0, at)}quiescoAgent()${empty ? '' : ', '}${source.slice(at)}`;
}

/** The module script of an `index.html` (`<script type="module" src="/src/main.tsx">`), as a relative path. */
export function htmlModuleEntry(html: string): string | null {
  for (const [tag] of html.matchAll(/<script\b[^>]*>/gi)) {
    if (!/\btype\s*=\s*["']module["']/i.test(tag)) continue;
    const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    if (src !== undefined && !/^[a-z]+:\/\//i.test(src)) return src.replace(/^\.?\//, '');
  }
  return null;
}

/**
 * React Native's own entry (`AppRegistry.registerComponent(appName, () => App)` with a local `App`, as in
 * the community template): the same wrapping as wrapRegisteredRoot. Null for any other shape, or when the
 * entry already mentions QuiescoRoot.
 */
export function wrapAppRegistryRoot(source: string): { source: string; name: string } | null {
  if (source.includes('QuiescoRoot')) return null;
  const call = /AppRegistry\.registerComponent\(\s*([^,()]+?)\s*,\s*\(\)\s*=>\s*([A-Za-z_$][\w$]*)\s*,?\s*\)/g;
  const calls = [...source.matchAll(call)];
  if (calls.length !== 1) return null;
  const [whole, key, name] = calls[0] as unknown as [string, string, string];
  if (!new RegExp(`import\\s+(?:${name}\\b|\\{[^}]*\\b(?:default\\s+as\\s+)?${name}\\b[^}]*\\})[^;'"]*from\\s+['"]\\.{1,2}/`).test(source)) return null;
  const agentImport = /^import '@quiesco\/agent';[^\n]*\n/m;
  const first = "import { QuiescoRoot } from '@quiesco/agent'; // first: Quiesco hooks into React before the app loads\nimport { createElement } from 'react';\n";
  let out = agentImport.test(source) ? source.replace(agentImport, first) : `${first}${source}`;
  const wrapper = [
    `// <QuiescoRoot> connects the app to Quiesco and remounts it for the soft reset before each test`,
    `// (it renders ${name} unchanged in builds without EXPO_PUBLIC_QUIESCO=1).`,
    `function QuiescoApp() {`,
    `  return createElement(QuiescoRoot, null, createElement(${name}));`,
    `}`,
    ``,
    `AppRegistry.registerComponent(${key}, () => QuiescoApp)`,
  ].join('\n');
  out = out.replace(whole, wrapper);
  return { source: out, name };
}
