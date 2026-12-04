# @quiesco/native

React Native TurboModule for Quiesco: real touches and text input on iOS and Android. It needs React
Native (0.83 or later, New Architecture) only, so it works the same in an Expo app and in an app
without Expo.

```sh
npm i @quiesco/agent @quiesco/native
```

You do not call it yourself: `@quiesco/agent` uses it when it is present and falls back to JS
callbacks (`js` input mode) when it is not.

## e2e builds only

Autolinking takes the native code only into builds made with `EXPO_PUBLIC_QUIESCO=1` (the package's
`react-native.config.js`); every other build contains none of it, without any setting in the app. The
variable has to be set when the native project is put together:

- iOS: at `pod install` (`expo prebuild` runs it). Run it again when you switch between an e2e build and
  another one.
- Android: when Gradle runs. React Native's Gradle plugin caches the list of linked libraries
  (`android/build/generated/autolinking`) until a lockfile changes; delete that directory when you switch
  between an e2e build and another one. `quiesco build` and `expo prebuild` with
  [`@quiesco/expo-plugin`](https://github.com/h2nology/quiesco/tree/main/packages/expo-plugin) do that for
  you, and a build that would link the module without the variable stops with a message instead.

Part of [Quiesco](https://github.com/h2nology/quiesco): gray-box end-to-end testing for React Native apps on iOS, Android and the web. Setup: `npx quiesco init` ([quick start](https://github.com/h2nology/quiesco#quick-start-web-about-10-minutes)).

## License

MIT
