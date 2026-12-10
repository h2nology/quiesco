# quiesco

[![npm](https://img.shields.io/npm/v/quiesco)](https://www.npmjs.com/package/quiesco)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/h2nology/quiesco/blob/main/LICENSE)

Fast, steady end-to-end tests for React Native apps, with or without Expo, on **iOS, Android and the web**. A small agent inside the
e2e build tells the test runner when the app is idle, so each step runs the moment the app settles: no
`sleep()`, no polling. Works with Vitest, Jest, Cucumber or any Node.js test runner.

[Website](https://quiesco.dev) · [Docs](https://docs.quiesco.dev) · [GitHub](https://github.com/h2nology/quiesco)

```ts
import { test } from '@quiesco/vitest';

test('a new todo appears at the top', async ({ app }) => {
  await app.backdoor('loginAs', 'a@example.com');   // state set up without driving the UI
  await app.tap('add-todo');                        // waits until the app is idle, then taps
  await app.type('todo-title', 'Buy milk');
  await app.tap({ role: 'button', text: 'Save' });
  await app.expectText({ id: 'todo-item', index: 0 }, 'Buy milk');
});
```

## Benchmark

| Median full-suite time | Quiesco | Appium | Detox\* | Maestro |
|---|---|---|---|---|
| iOS | **442 s** | 676 s | 825 s | 845 s |
| Android | **313 s** | 495 s | 592 s | 1090 s |

The same Expo app and the scenarios every tool can run (37 on iOS, 36 on Android), 10 runs per tool
and platform, resets included. Run by the author of Quiesco; at 10 runs no difference in stability can
be claimed. Failed runs and the method: [quiesco.dev/benchmark](https://quiesco.dev/benchmark).

\* Detox doesn't officially support Expo SDK 58; this applies to every Detox number.

## Why Quiesco

- **No waits to write** — network, timers, animations and React renders are tracked; a sync timeout
  names what was still busy.
- **One test, three platforms** — real touches on iOS and Android, Playwright on the web.
- **A clean slate per test** — soft reset in about 0.1 s on Android and 0.5 s on iOS.
- **Nothing in production** — release builds get a no-op stub and no native module.

## Get started

Requirements: Node.js 24+, an Expo app on SDK 55 or later (the steps below), or a React Native app without
Expo on 0.83 or later ([setup](https://docs.quiesco.dev/react-native)).

```sh
npx quiesco init      # dependencies, config plugin, Metro, quiesco.config.mts and a first test
```

Then wrap your root layout in `<QuiescoRoot>` and run `npx quiesco test`. Full walkthrough:
[quick start](https://docs.quiesco.dev/quickstart).

## Commands

```sh
npx quiesco init      # set Quiesco up in an Expo project (asks for the runner: Vitest, Jest or Cucumber)
npx quiesco doctor    # check tools and project setup, with fixes
npx quiesco build ios|android   # the e2e build (expo prebuild + native build with EXPO_PUBLIC_QUIESCO=1)
npx quiesco test --platform ios|android|web [--runner vitest|jest|cucumber]   # with a progress bar
npx quiesco ui --platform ios|android|web    # the test UI in the browser (needs @quiesco/ui)
npx quiesco list      # the tests the runner would run, without running them
npx quiesco tree      # print the element tree of the running app
npx quiesco devices   # list / prune the worker devices of parallel runs
```

Every command and option: [CLI docs](https://docs.quiesco.dev/cli).

## License

MIT
