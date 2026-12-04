/**
 * `@quiesco/native` on the web, for a bundler that checks imports (vite.mjs resolves the package to this
 * file): the package is a TurboModule spec, and react-native-web has no `TurboModuleRegistry` to import.
 * Metro needs nothing: there the import fails at run time, inside the `try` of platform.ts.
 */
export const QuiescoNative = null;
