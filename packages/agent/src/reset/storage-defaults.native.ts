/**
 * Built-in stores cleared on soft reset, iOS / Android (Metro picks this over storage-defaults.ts).
 * AsyncStorage is optional: Metro treats a `require` directly inside a `try` block as an optional
 * dependency (transformer.allowOptionalDependencies, on by default), so apps without it still bundle.
 * Only the default (legacy) store is cleared; stores from `createAsyncStorage(name)` need an adapter.
 */
import type { StorageAdapter } from '../api-types';

declare const require: (id: string) => unknown;

interface AsyncStorageLike {
  clear(): Promise<void>;
}

/** The names AsyncStorage looks its native module up by (its RCTAsyncStorage.ts). */
export const ASYNC_STORAGE_NATIVE_MODULES = ['PlatformLocalStorage', 'RNC_AsyncSQLiteDBStorage', 'RNCAsyncStorage', 'AsyncSQLiteDBStorage', 'AsyncLocalStorage'];

interface NativeLookup {
  TurboModuleRegistry?: { get?(name: string): unknown };
  NativeModules?: Record<string, unknown>;
}

/**
 * Whether AsyncStorage's native module is in the app. The JS package can be there without it (installed
 * by another package of a monorepo, or by a dependency: autolinking takes only what the app's own
 * package.json names), and it throws when it is loaded then. A `require` made after startup reports
 * that as a fatal error of the app before the `try` around it sees anything, so ask first.
 */
export function hasAsyncStorageNative(rn: NativeLookup): boolean {
  return ASYNC_STORAGE_NATIVE_MODULES.some((name) => {
    try {
      return (rn.TurboModuleRegistry?.get?.(name) ?? rn.NativeModules?.[name] ?? null) !== null;
    } catch {
      return false;
    }
  });
}

export function defaultStorageAdapters(): StorageAdapter[] {
  let asyncStorage: AsyncStorageLike | undefined;
  try {
    if (!hasAsyncStorageNative(require('react-native') as NativeLookup)) return [];
    const mod = require('@react-native-async-storage/async-storage') as { default?: AsyncStorageLike } & Partial<AsyncStorageLike>;
    asyncStorage = mod.default ?? (mod as AsyncStorageLike);
  } catch {
    asyncStorage = undefined;
  }
  if (asyncStorage === undefined || typeof asyncStorage.clear !== 'function') return [];
  const s = asyncStorage;
  return [{ name: 'AsyncStorage', clear: () => s.clear() }];
}
