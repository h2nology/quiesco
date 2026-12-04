// AsyncStorage's JS can be in the bundle without its native module (a monorepo, a dependency's
// dependency): the soft reset must not load it then (it throws, and the app reports a fatal error).
import { describe, expect, it } from 'vitest';

import { ASYNC_STORAGE_NATIVE_MODULES, hasAsyncStorageNative } from '../src/reset/storage-defaults.native';

describe('hasAsyncStorageNative', () => {
  it('finds the module under any of the names AsyncStorage uses, as a TurboModule or a legacy module', () => {
    for (const name of ASYNC_STORAGE_NATIVE_MODULES) {
      expect(hasAsyncStorageNative({ TurboModuleRegistry: { get: (n) => (n === name ? {} : null) } }), name).toBe(true);
      expect(hasAsyncStorageNative({ NativeModules: { [name]: {} } }), name).toBe(true);
    }
  });

  it('is false when the app has no such module', () => {
    expect(hasAsyncStorageNative({ TurboModuleRegistry: { get: () => null }, NativeModules: {} })).toBe(false);
    expect(hasAsyncStorageNative({})).toBe(false);
  });

  it('is false when the registry throws', () => {
    expect(
      hasAsyncStorageNative({
        TurboModuleRegistry: {
          get: () => {
            throw new Error('no registry');
          },
        },
      }),
    ).toBe(false);
  });
});
