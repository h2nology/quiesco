import { ActionMode, defineConfig } from '@quiesco/core';

// A React Native app without Expo, on iOS, Android and (with react-native-web) the web. `quiesco build` makes
// plain React Native builds of ios/ and android/ with EXPO_PUBLIC_QUIESCO=1 (`pnpm build:ios` /
// `pnpm build:android`); the Debug builds load their JS from Metro on port 8081, which `quiesco test` starts
// when it is not running (devServer).
export default defineConfig({
  apps: {
    ios: {
      bundleId: 'dev.quiesco.bare',
      binaryPath: 'ios/build/Build/Products/Debug-iphonesimulator/QuiescoBare.app',
    },
    android: {
      package: 'dev.quiesco.bare',
      binaryPath: 'android/app/build/outputs/apk/debug/app-debug.apk',
      // Metro on the host's localhost, as the app's debug build expects it.
      reversePorts: [8081],
    },
    // The web build (Vite + react-native-web, vite.config.mts), from Vite's dev server: `quiesco test` starts
    // it when it is not running. A built one: web: { distDir: 'dist' } after EXPO_PUBLIC_QUIESCO=1 npx vite build.
    web: { url: 'http://localhost:5173' },
  },
  devServer: { url: 'http://localhost:8081', command: ['npx', 'react-native', 'start', '--port', '{port}'] },
  devices: {
    android: process.env['QUIESCO_AVD'] !== undefined ? { avd: process.env['QUIESCO_AVD'] } : {},
    ios: {
      ...(process.env['QUIESCO_IOS_DEVICE'] !== undefined ? { device: process.env['QUIESCO_IOS_DEVICE'] } : {}),
      ...(process.env['QUIESCO_IOS_OS'] !== undefined ? { os: process.env['QUIESCO_IOS_OS'] } : {}),
    },
  },
  // actions.mode is not set: `native` (real touches) because the app has @quiesco/native.
  ...(process.env['QUIESCO_ACTION_MODE'] === ActionMode.js ? { actions: { mode: ActionMode.js } } : {}),
});
