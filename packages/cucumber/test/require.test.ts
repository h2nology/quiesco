import { createRequire } from 'node:module';

import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);

describe('require() of the package', () => {
  it.each(['@quiesco/cucumber', '@quiesco/cucumber/register'])('%s says what to change instead of ERR_PACKAGE_PATH_NOT_EXPORTED', (name) => {
    expect(() => require(name) as unknown).toThrow(/ES modules only.*"type": "module"/s);
  });
});
