'use strict';
/**
 * What `require('@quiesco/steps')` resolves to (the `require` condition in package.json), for the reason
 * given in @quiesco/cucumber's require.cjs: the package is ES modules only, and its steps must register
 * with the cucumber that the ES modules import.
 */
throw new Error(
  '@quiesco/steps is ES modules only, and it was loaded with require(): the support files run as CommonJS ' +
    '(usually TypeScript run by tsx or ts-node in a package without "type": "module"). ' +
    'Put a package.json containing { "type": "module" } in the directory of the support files ' +
    '(quiesco init creates features/package.json for this), or name the files .mts.',
);
