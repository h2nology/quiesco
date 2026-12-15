'use strict';
/**
 * What `require('@quiesco/cucumber')` resolves to (the `require` condition in package.json). The package is
 * ES modules only; without this, Node fails with ERR_PACKAGE_PATH_NOT_EXPORTED, which does not say what to
 * change. Loading the ES modules from here instead would be wrong under tsx / ts-node: they compile a
 * second, CommonJS copy of the package, with a World and a session of its own next to the ones cucumber
 * imported.
 */
throw new Error(
  '@quiesco/cucumber is ES modules only, and it was loaded with require(): the support files run as CommonJS ' +
    '(usually TypeScript run by tsx or ts-node in a package without "type": "module"). ' +
    'Put a package.json containing { "type": "module" } in the directory of the support files ' +
    '(quiesco init creates features/package.json for this), or name the files .mts.',
);
