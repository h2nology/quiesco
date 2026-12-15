import { createRequire } from 'node:module';

import { describe, expect, it } from 'vitest';

import * as stub from '../src/stub';

const jestStub = createRequire(import.meta.url)('../jest.cjs') as typeof stub;

describe('@quiesco/agent/jest', () => {
  it('exports what the production stub exports', () => {
    expect(Object.keys(jestStub).sort()).toEqual(Object.keys(stub).sort());
    expect(Object.keys(jestStub.quiesco).sort()).toEqual(Object.keys(stub.quiesco).sort());
  });

  it('behaves like it: QuiescoRoot renders its children, registrations return an unregister function', () => {
    expect(jestStub.QuiescoRoot({ children: 'app' })).toBe('app');
    expect(jestStub.QuiescoRoot({})).toBeNull();
    expect(typeof jestStub.quiesco.onReset(() => {})).toBe('function');
    expect(jestStub.quiesco.launchArgs()).toEqual({});
    expect(jestStub.quiesco.workerIndex()).toBeNull();
  });
});
