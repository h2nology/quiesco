import { ActionMode, defineConfig } from '@quiesco/core';

// A React Native app without Expo. The builds are plain React Native ones made with EXPO_PUBLIC_QUIESCO=1
// (`pnpm build:ios` / `pnpm build:android`); Debug builds load their JS from Metro on port 8081
// (`pnpm start:e2e`).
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
  },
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
