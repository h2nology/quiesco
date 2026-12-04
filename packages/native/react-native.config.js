// @ts-check
/**
 * Autolinking config of @quiesco/native, read by React Native's CLI (`npx @react-native-community/cli
 * config`) and by Expo's autolinking (`expo-modules-autolinking react-native-config`) at `pod install`
 * and when Gradle evaluates settings.gradle.
 *
 * The native code (touch injection; private UIKit API on iOS) is linked only into e2e builds
 * (EXPO_PUBLIC_QUIESCO=1, the switch the agent's Metro config uses too): everywhere else the package
 * has no native platforms, so a production binary contains none of it without the app doing anything.
 *
 * Android: React Native's Gradle plugin caches the autolinking result until a lockfile changes, so a
 * build may still see the previous answer. android/build.gradle stops a build that links the module
 * without the switch; @quiesco/expo-plugin and `quiesco build` clear the cache
 * (android/build/generated/autolinking).
 */
const e2e = process.env.EXPO_PUBLIC_QUIESCO === '1';

module.exports = {
  dependency: {
    platforms: e2e ? { ios: {}, android: {} } : { ios: null, android: null },
  },
};
