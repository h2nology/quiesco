'use strict';
/**
 * `@quiesco/agent/jest`: the production stub (src/stub.ts) as CommonJS, for the app's unit tests. The
 * package's entry is TypeScript source that Metro compiles; jest does not transform node_modules, so a
 * component importing `@quiesco/agent` (the root layout with <QuiescoRoot>) fails to load there. In the
 * jest config:
 *
 *   moduleNameMapper: { '^@quiesco/agent$': '@quiesco/agent/jest' }
 *
 * Same exports as src/stub.ts (test/jest-stub.test.ts compares them).
 */
const noop = () => {};

exports.QuiescoRoot = function QuiescoRoot({ children }) {
  return children ?? null;
};

exports.quiesco = {
  backdoor: () => noop,
  onReset: () => noop,
  registerStorage: () => noop,
  launchArgs: () => ({}),
  workerIndex: () => null,
};
