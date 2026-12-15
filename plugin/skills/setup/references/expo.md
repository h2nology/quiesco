<!-- Generated from docs/expo.mdx by scripts/build-plugin-refs.mjs — do not edit. -->

# Set up an Expo app

What quiesco init sets up in an Expo app, and how to build and run the e2e app.
In an Expo app (SDK 55 or later) `quiesco init` does the setup and `quiesco build` makes the e2e build; the
[quick start](./quickstart.md) goes through both, from a new app to a passing test. This page says what is set
up, so that you can check a project or do a step by hand. For an app without Expo, see
[Set up a bare React Native app](./react-native.md).

```sh
npx quiesco init
```

`init` asks which test runner to use (Vitest, Jest or Cucumber), never overwrites a file and lists what it
left to you ([CLI](./cli.md#quiesco-init)).

## What is set up {#setup}

### Step 1: Packages

```sh
npx expo install expo-dev-client
npm install @quiesco/agent @quiesco/native
npm install --save-dev quiesco @quiesco/core @quiesco/expo-plugin @quiesco/vitest vitest
```

`expo-dev-client` makes the e2e build a development build, which loads its JS from Metro.
`@quiesco/vitest` is the Vitest integration; [Jest and Cucumber](../../quiesco-api/references/runners.md) work the same way.

### Step 2: The config plugin and the app IDs

```json app.json
{
  "expo": {
    "scheme": "myapp",
    "ios": { "bundleIdentifier": "com.example.myapp" },
    "android": { "package": "com.example.myapp" },
    "plugins": ["expo-router", "expo-dev-client", "@quiesco/expo-plugin"]
  }
}
```

`@quiesco/expo-plugin` lets an e2e build connect to the test run on `localhost`; it changes nothing in
other builds. `scheme`, `ios.bundleIdentifier` and `android.package` are named so that the build and
`quiesco.config.mts` mean the same app. With an `app.config.js` or `app.config.ts`, add them yourself.

### Step 3: Metro

```js metro.config.js
const { getDefaultConfig } = require('expo/metro-config');
const { withQuiesco } = require('@quiesco/agent/metro');

module.exports = withQuiesco(getDefaultConfig(__dirname));
```

`withQuiesco()` puts the agent into bundles made with `EXPO_PUBLIC_QUIESCO=1` and a no-op stub into
every other bundle.

### Step 4: The entry file

```ts index.ts
import '@quiesco/agent'; // must stay the first import
import 'expo-router/entry';
```

The agent must be the first import of the app. An Expo Router app gets this entry file, and
`"main": "index.ts"` in `package.json`.

### Step 5: The root component

```tsx src/app/_layout.tsx
import { QuiescoRoot } from '@quiesco/agent';
import { Stack } from 'expo-router';

export default function RootLayout() {
  return (
    <QuiescoRoot>
      <Stack />
    </QuiescoRoot>
  );
}
```

`init` leaves this one to you in an Expo Router app: wrap the root layout (`src/app/_layout.tsx`) in
`<QuiescoRoot>`.

### Step 6: The config

```ts quiesco.config.mts
import { defineConfig } from '@quiesco/core';

export default defineConfig({
  apps: {
    ios: {
      bundleId: 'com.example.myapp',
      binaryPath: 'ios/build/Build/Products/Debug-iphonesimulator/myapp.app',
      // A development build loads its JS from Metro.
      devClient: { metroUrl: 'http://localhost:8081' },
    },
    android: {
      package: 'com.example.myapp',
      binaryPath: 'android/app/build/outputs/apk/debug/app-debug.apk',
      devClient: { scheme: 'myapp', metroUrl: 'http://localhost:8081' },
    },
    web: { distDir: 'dist' },
  },
});
```

`devClient` says that the app is a development build: `quiesco test` starts Metro when it is not
running. Every option is in [configuration](../../quiesco-api/references/config.md); the runner's own config and a first test are in
[test runners](../../quiesco-api/references/runners.md).

## Build and run {#build}

**iOS:**

```sh
npx quiesco build ios
npx quiesco test --platform ios
```

**Android:**

```sh
npx quiesco build android
npx quiesco test --platform android
```

**Web:**

```sh
EXPO_PUBLIC_QUIESCO=1 npx expo export --platform web
npx quiesco test --platform web
```

`quiesco build` runs `expo prebuild` with `EXPO_PUBLIC_QUIESCO=1` and then the native build
([CLI](./cli.md#quiesco-build)); autolinking takes `@quiesco/native` only with that variable. To build on EAS
instead, see [EAS Build](../../eas/references/eas.md).

## Builds that are not e2e builds {#other-builds}

Without `EXPO_PUBLIC_QUIESCO=1` Metro bundles a stub in place of the agent, autolinking leaves
`@quiesco/native` out and the config plugin writes nothing, so a release contains nothing of Quiesco and
needs no setting for that. The native directories are made for one kind of build: after an e2e build, run
`npx expo prebuild --clean` without the variable before you build a release from the same checkout.

The app's unit tests (jest-expo) do not go through Metro, and jest does not compile `@quiesco/agent`: a test
that renders the root layout with `<QuiescoRoot>` fails to load it (`Must use import to load ES Module`). Map
it to the stub made for jest, in the jest config:

```js
moduleNameMapper: { '^@quiesco/agent$': '@quiesco/agent/jest' },
```
