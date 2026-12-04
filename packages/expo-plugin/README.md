# @quiesco/expo-plugin

Expo config plugin for Quiesco. In e2e builds (`EXPO_PUBLIC_QUIESCO=1` at `expo prebuild`) it allows the
app's local connection to the test run. In every build it makes Gradle ask autolinking again, so that
[`@quiesco/native`](https://github.com/h2nology/quiesco/tree/main/packages/native) — which links itself
into e2e builds only — is in the builds it belongs in after you switch between the two kinds.

```sh
npm i -D @quiesco/expo-plugin
```

```json
{ "expo": { "plugins": ["@quiesco/expo-plugin"] } }
```

Part of [Quiesco](https://github.com/h2nology/quiesco): gray-box end-to-end testing for Expo apps on iOS, Android and the web. Setup: `npx quiesco init` ([quick start](https://github.com/h2nology/quiesco#quick-start-web-about-10-minutes)).

## License

MIT
