<p align="center">
  <a href="https://quiesco.dev"><img src="site/assets/og.png" alt="Quiesco: E2E tests, finally fast and steady. Android median full-suite time: Quiesco 313 s, Appium 495 s, Detox 592 s, Maestro 1090 s. Detox does not officially support Expo SDK 58." width="720"></a>
</p>

<p align="center"><b>English</b> · <a href="README.zh.md">中文</a> · <a href="README.ja.md">日本語</a></p>

# Quiesco

[![npm](https://img.shields.io/npm/v/quiesco)](https://www.npmjs.com/package/quiesco)
[![ci](https://github.com/h2nology/quiesco/actions/workflows/ci.yml/badge.svg)](https://github.com/h2nology/quiesco/actions/workflows/ci.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

Quiesco is an end-to-end (e2e) testing tool for React Native apps, with or without Expo. You write a test once and run it on
**iOS, Android and the web**, with **Vitest**, **Jest**, **Cucumber** or any other Node.js test runner.

[Website](https://quiesco.dev) · [Documentation](https://docs.quiesco.dev) · [Benchmark](https://quiesco.dev/benchmark)

## Why it is fast and steady

Most e2e tools watch the app from the outside, so they cannot tell when it has finished loading or
animating. Tests then wait a fixed time (`sleep`) or check again and again (polling). That makes them
slow, and they still fail when the app takes longer than usual.

Quiesco adds a small agent to the test build of your app. The agent knows when the app is idle — no
network request, timer, React render or animation is still running — and tells the test runner. Each
step runs the moment the app is ready, so you never write a wait. This approach is called gray-box
testing: the test tool has a helper inside the app.

```ts
import { test } from '@quiesco/vitest';

test('a new todo appears at the top of the list', async ({ app }) => {
  await app.backdoor('loginAs', 'a@example.com');             // log in without going through the login screen
  await app.tap('add-todo');                                  // waits until the app is idle, then taps
  await app.type('todo-title', 'Buy milk');
  await app.tap({ role: 'button', text: 'Save' });
  await app.expectText({ id: 'todo-item', index: 0 }, 'Buy milk');
});
```

## Benchmark

Time to run the whole test suite (median of 10 runs, lower is better):

| | Quiesco | Appium | Detox\* | Maestro |
|---|---|---|---|---|
| iOS | **442 s** | 676 s | 825 s | 845 s |
| Android | **313 s** | 495 s | 592 s | 1090 s |

Quiesco takes 35% less time than the next-fastest tool (Appium) on iOS and 37% less on Android.

- **What was measured** — the same Expo SDK 58 release build and the same scenarios for every tool,
  10 runs per tool and platform on an Apple M5 Pro. The time for resetting the app between tests is
  included.
- **What the times cover** — the scenarios that every tool can run on that platform: 37 on iOS
  (leaving out S22 and S31, which Detox can't drive) and 36 on Android (leaving out S10b and S22).
- **Stability** — with 10 runs, no difference between the tools can be claimed: every pair of 95%
  intervals overlaps. Appium failed 2 of 10 runs on iOS (S22, outside the shared set), and Detox failed
  1 of 10 on Android (S23: the tap on Save didn't take effect; it was neither fixed nor re-run, so
  Detox's Android tests didn't meet the benchmark's bar of 5 green runs in a row). Every other
  combination had no failed runs.
- **Not measured yet** — the stress conditions (slow network, slow CPU, timing jitter).

\* Detox doesn't officially support Expo SDK 58 (React Native 0.88). Its build adds a community
plugin and an iOS patch, both outside official support. This applies to every Detox number here.

The benchmark was started by the author of Quiesco; the scenarios and the method were registered
before measuring.

Per-scenario data and the method are on the [benchmark page](https://quiesco.dev/benchmark); the code
is in [rn-e2e-shootout](https://github.com/h2nology/rn-e2e-shootout).

## Features

- **No waits to write** — Quiesco tracks network requests, timers, React rendering, idle callbacks and
  native screen transitions, and as a fallback checks that the screen has stopped changing
  ([how it works](https://docs.quiesco.dev/sync)). If the app never becomes idle, the error names what
  was still busy.
- **Real input** — taps and text go through `@quiesco/native` on iOS and Android and through Playwright
  on the web. A callback mode (`js`) works without native code.
- **A clean app for every test** — before each test a soft reset clears storage, runs your reset hooks
  and remounts the app. It takes about 0.1 s on Android and 0.5 s on iOS. The `@hard-reset` tag
  relaunches the app instead.
- **Backdoors** — prepare state directly from a test instead of clicking through the UI
  (`app.backdoor('loginAs', …)`).
- **Live progress** — `quiesco test` shows a progress bar in the terminal. `quiesco ui` runs tests from
  the browser and shows each failure with its screenshot and element tree
  ([test UI](https://docs.quiesco.dev/ui)).
- **Nothing in production** — only builds made with `EXPO_PUBLIC_QUIESCO=1` contain the agent. In every
  other build it is replaced by an empty stub and the native module is left out (checked in CI).

## Quick start (web, about 10 minutes)

You need Node.js 24+ and an Expo app on SDK 55 or later (`npx create-expo-app@latest`).

```sh
cd my-app
npx quiesco init          # dependencies, config plugin, Metro, entry file, quiesco.config.mts, a first test
```

`init` asks which test runner to use: press Enter for Vitest (recommended), or choose Jest or Cucumber.
`--runner vitest|jest|cucumber` chooses without the question. Then, in your app:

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

3. Optional — skip this unless the home screen has an animation that keeps running. Quiesco waits for
   the screen to settle, so an animation that runs for minutes ends in `SYNC_TIMEOUT`. The SDK 55
   default template spins a decorative glow for four minutes; later templates may not. Give that
   element a test id in `src/components/animated-icon.web.tsx` (and `animated-icon.tsx` for iOS /
   Android):

   ```tsx
   <Animated.View … style={styles.glow} testID="logo-glow">
   ```

   Then uncomment this line in `quiesco.config.mts`, so that Quiesco ignores the element:

   ```ts
   sync: { ignoreElements: ['logo-glow'] },
   ```

4. Run it:

   ```sh
   npx playwright install chromium
   npm run e2e:web           # exports the web build with EXPO_PUBLIC_QUIESCO=1, then quiesco test --platform web
   ```

   The template renders on the server (`web.output: "server"`); for that export Quiesco runs
   `npx expo serve` by itself. Static exports are served directly.

Two commands help when something does not work: `npx quiesco doctor` checks the setup and says how to
fix what is missing, and `npx quiesco tree` prints the element tree of the running app, where you can
look up test ids.

### iOS and Android

On iOS and Android the tests run against an e2e build of the app: a build made with
`EXPO_PUBLIC_QUIESCO=1`, which contains the agent and `@quiesco/native`.

```sh
npx expo install expo-dev-client
npx quiesco build ios       # or: npx quiesco build android
npx quiesco test --platform ios
```

- `quiesco build` runs `expo prebuild` and the native build with `EXPO_PUBLIC_QUIESCO=1`, and writes
  the app to the `binaryPath` in `quiesco.config.mts` (the generated config has the usual paths).
- `quiesco test` starts Metro for the dev client when it is not running, and stops it afterwards.
- The simulator or emulator to use is set in `devices`
  ([configuration](https://docs.quiesco.dev/config)).
- In CI, an EAS build profile with `EXPO_PUBLIC_QUIESCO=1` produces the same e2e build, and EAS
  Workflows can run the tests on Expo's iOS simulators and Android emulators
  ([EAS](https://docs.quiesco.dev/eas)).

[examples/todo-app](examples/todo-app/README.md) is a complete, tested setup for all three platforms.

To learn how to write tests, follow the [tutorial](https://docs.quiesco.dev/tutorial). It builds the
tests for a three-screen todo app, and they run on the web, iOS and Android. The finished code exists
once per test runner:
[examples/todo-tutorial-vitest](examples/todo-tutorial-vitest),
[examples/todo-tutorial-jest](examples/todo-tutorial-jest) and
[examples/todo-tutorial-cucumber](examples/todo-tutorial-cucumber).

## Test runners

`@quiesco/vitest`, `@quiesco/jest` and `@quiesco/cucumber` behave the same way:

- One session (device and app) is used for the whole run, and the app is reset before every test.
- A test tagged for another platform is skipped (`@ios`, `@android`, `@web`, `@native`; the innermost
  tag wins).
- When a test fails, the message lists the evidence files: screenshot, element tree, idle state, logs.

`quiesco init` sets up the one you choose.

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

`quiesco()` keeps the app across files (`isolate: false`), runs the files one at a time (or on N
devices with `quiesco({ workers: N })`) and declares the platform tags. `quiescoPlugin()` sends the
progress to `quiesco test` and `quiesco ui`.

**Jest** — a preset; tests reach the app through the global `quiesco`:

```js
// jest.config.cjs
module.exports = { preset: '@quiesco/jest', maxWorkers: 1, testTimeout: 120_000 }; // maxWorkers: N = N devices

// e2e/todo.test.js
test('a new todo appears at the top @ios', async () => {
  await quiesco.app.tap('add-todo');
});
```

Jest has no test options, so platform tags go in the title of a test or a `describe`. A config with its
own `reporters` adds `'@quiesco/jest/reporter'` to get the progress.

**Cucumber** — Gherkin features; steps reach the app through `this.app`:

```ts
When('they add a todo {string}', async function (this: QuiescoWorld, title: string) {
  await this.app.tap('add-todo');                 // waits until the app is idle, then taps
  await this.app.type('todo-title', title);
  await this.app.tap({ role: 'button', text: 'Save' });
});
```

Run the tests with `npx quiesco test --platform ios`, or from the browser with `quiesco ui`.
`quiesco test` uses the runner whose `@quiesco` package is installed; `--runner vitest|jest|cucumber`
picks another. [examples/todo-app](examples/todo-app) has all three; details are in
[test runners](https://docs.quiesco.dev/runners).

## Packages

| Package | What it is |
|---|---|
| [`quiesco`](packages/cli) | CLI: `init`, `build`, `test` (with a progress bar), `ui`, `list`, `doctor`, `tree`, `devices` ([docs](https://docs.quiesco.dev/cli)) |
| [`@quiesco/agent`](packages/agent) | In-app agent: element queries, sync trackers, actions, reset, backdoors; `withQuiesco()` for Metro |
| [`@quiesco/native`](packages/native) | React Native TurboModule for real touches and text input on iOS / Android (e2e builds only; no Expo needed) |
| [`@quiesco/expo-plugin`](packages/expo-plugin) | Config plugin for Expo apps: allows the local connection in e2e builds |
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

## Contributing

Developing Quiesco itself, including the documentation site and its translations:
[CONTRIBUTING](CONTRIBUTING.md). Publishing: [releasing](docs/releasing.md). Requirements and design
notes: [requirements.md](requirements.md) (in Chinese).

## License

[MIT](LICENSE)
