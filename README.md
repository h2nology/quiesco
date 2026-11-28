<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo/logo-dark.svg">
    <img src="docs/logo/logo.svg" alt="Quiesco" height="52">
  </picture>
</h1>

[![npm](https://img.shields.io/npm/v/quiesco)](https://www.npmjs.com/package/quiesco)
[![ci](https://github.com/h2nology/quiesco/actions/workflows/ci.yml/badge.svg)](https://github.com/h2nology/quiesco/actions/workflows/ci.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

Gray-box end-to-end testing for Expo apps on **iOS, Android and the web**, driven by **Vitest**,
**Jest**, **Cucumber** or any other Node.js test runner. Website: [quiesco.dev](https://quiesco.dev).

| Median full-suite time | Quiesco | Appium | Detox | Maestro |
|---|---|---|---|---|
| iOS | **276 s** | 456 s | 505 s | 518 s |
| Android | **191 s** | 314 s | 375 s | 715 s |

The same Expo SDK 58 release build and 22 scenarios, 20 runs per tool and platform on an Apple M5 Pro,
resets included: about 39% less time than the next-fastest tool on both platforms. The times cover the
22 scenarios every tool can run on that platform; on iOS that leaves out S21, which Detox failed in all
20 runs, and S22, which Appium failed in 3. On Android, Detox failed S23 in 1 of 20 runs. Per-scenario
data and method on the
[benchmark page](https://quiesco.dev/benchmark), code in
[rn-e2e-shootout](https://github.com/h2nology/rn-e2e-shootout).

A small agent inside the e2e build of your app tells the test runner when the app is idle — no pending
network requests, timers, React renders or animations — so tests never sleep and never poll. The same
tests run unchanged on an iOS simulator, an Android emulator and Chromium. Vitest (recommended), Jest
and Cucumber get ready-made integrations (`@quiesco/vitest`, `@quiesco/jest`, `@quiesco/cucumber`;
[test runners](#test-runners)).

```ts
import { test } from '@quiesco/vitest';

test('a new todo appears at the top of the list', async ({ app }) => {
  await app.backdoor('loginAs', 'a@example.com');             // state set up without driving the UI
  await app.tap('add-todo');                                  // waits until the app is idle, then taps
  await app.type('todo-title', 'Buy milk');
  await app.tap({ role: 'button', text: 'Save' });
  await app.expectText({ id: 'todo-item', index: 0 }, 'Buy milk');
});
```

- **Automatic synchronization** — network, timers, React scheduler, idle callbacks, native transitions
  and a frame-stability fallback ([how it works](https://docs.quiesco.dev/sync)). A sync timeout names what was still busy.
- **Real input** — touches and text through `@quiesco/native` (iOS / Android) or Playwright (web); a
  callback mode (`js`) works without native code.
- **Fast resets** — a soft reset (storage, your reset hooks, remount) before every test, about
  0.1 s on Android and 0.5 s on iOS; `@hard-reset` relaunches the app.
- **Backdoors** — set up state from tests without driving the UI (`app.backdoor('loginAs', …)`).
- **Live progress** — `quiesco test` keeps a progress bar on the last line of the terminal; `quiesco ui`
  runs tests from the browser with a click and shows failures with their screenshot and element tree
  ([test UI](https://docs.quiesco.dev/ui)).
- **Nothing in production** — without `EXPO_PUBLIC_QUIESCO=1` the agent is replaced by a no-op stub and
  the native module is excluded from the build (checked in CI).

## Quick start (web, about 10 minutes)

Requirements: Node.js 24+, an Expo app on SDK 55 or later (`npx create-expo-app@latest`).

```sh
cd my-app
npx quiesco init          # dependencies, config plugin, Metro, entry file, quiesco.config.mts, a first test
```

`init` asks which test runner to use: press Enter for Vitest (recommended), or choose Jest or Cucumber
(`--runner vitest|jest|cucumber` chooses without the question). Then, in your app:

1. Wrap the root layout in `<QuiescoRoot>` (`src/app/_layout.tsx` in the default template):

   ```tsx
   import { QuiescoRoot } from '@quiesco/agent';

   export default function TabLayout() {
     // …
     return (
       <QuiescoRoot>
         <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>…</ThemeProvider>
       </QuiescoRoot>
     );
   }
   ```

2. Give the home screen a test id: `<ThemedView style={styles.container} testID="home">` in
   `src/app/index.tsx`. The generated `e2e/app.test.ts` checks that it is visible.

3. Optional — let the home screen settle. Only needed if the home screen has an animation that keeps
   running: Quiesco waits for the screen to settle, so a minutes-long animation runs into `SYNC_TIMEOUT`.
   The SDK 55 default template spins a decorative glow for four minutes; later templates may not. Give it
   a test id in `src/components/animated-icon.web.tsx` (and `animated-icon.tsx` for iOS / Android):

   ```tsx
   <Animated.View … style={styles.glow} testID="logo-glow">
   ```

   Then uncomment this line in `quiesco.config.mts`:

   ```ts
   sync: { ignoreElements: ['logo-glow'] },
   ```

4. Run it:

   ```sh
   npx playwright install chromium
   npm run e2e:web           # exports the web build with EXPO_PUBLIC_QUIESCO=1, then quiesco test --platform web
   ```

   The template renders on the server (`web.output: "server"`); Quiesco runs `npx expo serve` for that
   export by itself. Static exports are served directly.

`npx quiesco doctor` checks the setup and says how to fix what is missing.
`npx quiesco tree` prints the element tree of the running app to find test ids.

### iOS and Android

Native runs need an e2e build of the app (made with `EXPO_PUBLIC_QUIESCO=1`, so it contains the agent
and `@quiesco/native`):

```sh
npx expo install expo-dev-client
npx quiesco build ios       # or: npx quiesco build android
npx quiesco test --platform ios
```

`quiesco build` runs `expo prebuild` with `EXPO_PUBLIC_QUIESCO=1` and the native build, and writes the app
where `binaryPath` in `quiesco.config.mts` says (the generated config has the usual paths). `quiesco test`
starts Metro for the dev client when it is not running, and stops it afterwards. Set the emulator / simulator in `devices` (see [configuration](https://docs.quiesco.dev/config)). For CI, an
EAS build profile with `EXPO_PUBLIC_QUIESCO=1` produces the same e2e build, and EAS Workflows can run the
tests on Expo's iOS simulators and Android emulators ([EAS](https://docs.quiesco.dev/eas)); see
[examples/todo-app](examples/todo-app/README.md) for a complete, tested setup on all three platforms.

To learn writing tests on a small app, follow the [tutorial](https://docs.quiesco.dev/tutorial):
a three-screen todo app with its tests, which run on the web, iOS and Android, once per test runner:
[examples/todo-tutorial-vitest](examples/todo-tutorial-vitest),
[examples/todo-tutorial-jest](examples/todo-tutorial-jest) and
[examples/todo-tutorial-cucumber](examples/todo-tutorial-cucumber).

## Test runners

`@quiesco/vitest`, `@quiesco/jest` and `@quiesco/cucumber` all work the same way: one session (device and
app) for the whole run, a reset before every test, tests tagged for another platform skipped (`@ios`,
`@android`, `@web`, `@native`; the innermost level wins), and a failure's message lists the evidence files
(screenshot, element tree, idle state, logs). `quiesco init` sets up the one you choose.

**Vitest** (recommended) — `app` is a test fixture:

```ts
// vitest.config.mts
import { quiesco, quiescoPlugin } from '@quiesco/vitest/config';
import { defineConfig } from 'vitest/config';
export default defineConfig({ plugins: [quiescoPlugin()], test: { ...quiesco(), include: ['e2e/**/*.test.ts'] } });

// e2e/todo.test.ts
import { test } from '@quiesco/vitest';

test('a new todo appears at the top', async ({ app }) => {
  await app.tap('add-todo');                      // waits until the app is idle, then taps
  await app.type('todo-title', 'Buy milk');
  await app.tap({ role: 'button', text: 'Save' });
  await app.expectText({ id: 'todo-item', index: 0 }, 'Buy milk');
});
test('Android only', { tags: ['@android'] }, async ({ app }) => { /* … */ });
```

`quiesco()` keeps the app across files (`isolate: false`), runs them one at a time (or on N devices with
`quiesco({ workers: N })`) and declares the platform tags; `quiescoPlugin()` sends the progress to
`quiesco test` and `quiesco ui`.

**Jest** — a preset; tests reach the app through the global `quiesco`:

```js
// jest.config.cjs
module.exports = { preset: '@quiesco/jest', maxWorkers: 1, testTimeout: 120_000 }; // maxWorkers: N = N devices

// e2e/todo.test.js
test('a new todo appears at the top @ios', async () => {
  await quiesco.app.tap('add-todo');
});
```

Platform tags go in test or `describe` titles (Jest has no test options); a config with its own
`reporters` adds `'@quiesco/jest/reporter'` for the progress.

**Cucumber** — Gherkin features, steps that reach the app through `this.app`:

```ts
When('they add a todo {string}', async function (this: QuiescoWorld, title: string) {
  await this.app.tap('add-todo');                 // waits until the app is idle, then taps
  await this.app.type('todo-title', title);
  await this.app.tap({ role: 'button', text: 'Save' });
});
```

Run the tests with `npx quiesco test --platform ios` (it uses the runner whose `@quiesco` package is
installed; `--runner vitest|jest|cucumber` picks another), or from the browser with `quiesco ui`. All three
are in [examples/todo-app](examples/todo-app); details in
[test runners](https://docs.quiesco.dev/runners).

## Packages

| Package | What it is |
|---|---|
| [`quiesco`](packages/cli) | CLI: `init`, `build`, `test` (with a progress bar), `ui`, `list`, `doctor`, `tree`, `devices` ([docs](https://docs.quiesco.dev/cli)) |
| [`@quiesco/agent`](packages/agent) | In-app agent: element queries, sync trackers, actions, reset, backdoors; `withQuiesco()` for Metro |
| [`@quiesco/native`](packages/native) | Expo module for real touches and text input on iOS / Android (e2e builds only) |
| [`@quiesco/expo-plugin`](packages/expo-plugin) | Config plugin: excludes the native module from production builds, allows the local connection in e2e builds |
| [`@quiesco/core`](packages/core) | Host side: WebSocket server, `Driver` (the `app` of a test), sessions, iOS / Android device providers. Runner-independent |
| [`@quiesco/vitest`](packages/vitest) | Vitest: `test` with the `app` fixture, `quiesco()` config, `quiescoPlugin()` |
| [`@quiesco/jest`](packages/jest) | Jest: preset with the Quiesco test environment, global `quiesco` |
| [`@quiesco/cucumber`](packages/cucumber) | cucumber-js World (`this.app`) and lifecycle hooks |
| [`@quiesco/web`](packages/web) | Web device provider (Playwright library) |
| [`@quiesco/ui`](packages/ui) | The test UI behind `quiesco ui` (React, served locally) |
| [`@quiesco/steps`](packages/steps/README.md) | Optional generic steps in Chinese, Japanese and English — for prototyping only |
| [`@quiesco/protocol`](packages/protocol) | Types and constants shared by agent and host |

## Documentation

[https://docs.quiesco.dev](https://docs.quiesco.dev) — in English, [中文](https://docs.quiesco.dev/zh) and [日本語](https://docs.quiesco.dev/ja).

- [Test runners](https://docs.quiesco.dev/runners) — Vitest (recommended), Jest or Cucumber
- [API reference](https://docs.quiesco.dev/api) — the Driver (`app`), matchers, the in-app API, configuration, errors
- [Synchronization](https://docs.quiesco.dev/sync) — what "idle" means and how to deal with busy apps
- [Platform differences](https://docs.quiesco.dev/platforms) — iOS, Android and web side by side, permissions
- [Driver pattern](https://docs.quiesco.dev/driver-pattern) — business-language steps on top of `this.app`
- [Parallel runs](https://docs.quiesco.dev/parallel) — a device per worker, Vitest / Jest / cucumber-js
- [Test UI](https://docs.quiesco.dev/ui) — run tests from the browser and watch them live
- [CLI](https://docs.quiesco.dev/cli)
- [Troubleshooting](https://docs.quiesco.dev/troubleshooting)

## Using unreleased changes

`npx quiesco init` installs the packages from npm. To try changes that are not released yet, build
tarballs from this repository and let `quiesco init` install them instead:

```sh
git clone https://github.com/h2nology/quiesco.git && cd quiesco
pnpm install && pnpm build
mkdir -p /tmp/quiesco-packs && pnpm -r --filter "./packages/*" pack --pack-destination /tmp/quiesco-packs
cd /path/to/my-app
node /path/to/quiesco/packages/cli/dist/bin.js init --packages /tmp/quiesco-packs
```

`--packages` installs every Quiesco package from those tarballs and pins their dependencies on each
other to them (npm `overrides`, yarn `resolutions`, pnpm `overrides` in `pnpm-workspace.yaml`).

Developing Quiesco itself, including the documentation site and its translations:
[CONTRIBUTING](CONTRIBUTING.md). Publishing: [releasing](docs/releasing.md). Requirements and design notes:
[requirements.md](requirements.md) (in Chinese).

## License

[MIT](LICENSE)
