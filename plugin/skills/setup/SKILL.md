---
name: setup
description: This skill should be used when the user runs /quiesco:setup or asks to "set up Quiesco", "add Quiesco to my Expo app", "add Quiesco to my React Native app", "install Quiesco", "get e2e tests running with Quiesco", "quiesco doctor fails", "fix my Quiesco setup", or "add iOS / Android to Quiesco". Sets Quiesco up in an Expo project or in a React Native project without Expo (init, QuiescoRoot, testIDs, platform tools, native builds), loops on `quiesco doctor` until it passes, and runs the first feature.
argument-hint: "[web] [ios] [android]"
allowed-tools: Bash, Read, Edit, Write, Glob, Grep, AskUserQuestion
---

# Set up Quiesco in a React Native project

Take a React Native app, with or without Expo, from nothing (or a broken setup) to a passing first test.
Work in the user's project directory; run commands with the project's package manager (detect it from the
lock file).

## 1. Inspect the project

- Find out which kind of project it is from `package.json`; the rest of this workflow differs by it:
  - **Expo**: `expo` is a dependency (with `app.json` / `app.config.*`). Quiesco supports Expo SDK 55 and
    later.
  - **Without Expo** ("bare"): `react-native` is a dependency and `expo` is not; the project has its own
    `ios/` and / or `android/`. Quiesco supports React Native 0.83 and later (New Architecture). Never
    install `expo`, `expo-dev-client` or `@quiesco/expo-plugin` here, and never run `expo` commands.
  - Neither: not a React Native app. Stop and say so.
- Quiesco needs Node.js 24+: lower is a blocker. An older Expo SDK or React Native is not: `init` warns;
  tell the user it is unsupported and ask whether to continue.
- Note where the root component is. Expo: Expo Router (`app/` or `src/app/` with `_layout.tsx`), otherwise
  the entry's `registerRootComponent`. Without Expo: `index.js` with
  `AppRegistry.registerComponent(appName, () => App)`. For Expo, also note whether `react-native-web` is
  installed.
- If `quiesco.config.*` already exists, the project is set up: skip to step 5 (doctor) and treat the task
  as repair. When adding a platform to an existing setup, do only that platform's part of steps 3–4.

## 2. Choose the platforms

Platforms requested in `$ARGUMENTS` (`web`, `ios`, `android`) are the answer. Otherwise ask with
AskUserQuestion (multi-select), noting:

- **web** — about 10 minutes, needs only Playwright's Chromium; the fastest way to a first green run.
- **ios** — macOS with Xcode and a simulator; needs an e2e build (`quiesco build ios`, several minutes).
- **android** — Android SDK with an AVD or device; needs an e2e build (`quiesco build android`).

Web needs `react-native-web`. With Expo, offer `npx expo install react-native-web react-dom` when it is
missing. Without Expo the web build is the project's own and must be made with Vite (a `vite.config.*`
with `react-native` aliased to `react-native-web`): offer `web` only when the project has both, next to
the platforms it has a directory for (`ios/`, `android/`), and say so if `web` was requested without them.
There `quiesco init` adds `quiescoAgent()` (from `@quiesco/agent/vite`) to the Vite config's `plugins`
and the agent import to the web entry; do what it lists as left to you.

## 3. Run init and finish what it leaves

```sh
npx quiesco init --platforms web,ios --runner vitest   # the chosen platforms, comma-separated
```

Pass `--runner` (`vitest`, the recommended default; `jest`; or `cucumber`, which the user picks when they want
Gherkin features): without it `init` asks at the terminal, which a non-interactive shell cannot answer (it
then takes Vitest). `init` installs the packages, adds `withQuiesco()` in `metro.config.js`, the agent as
the entry's first import, `quiesco.config.mts`, the runner's config with a first test (`e2e/app.test.ts` for
Vitest, `features/app.feature` for Cucumber) and `e2e:*` scripts. In an Expo project it also adds the config
plugin and the app IDs to `app.json`; without Expo it leaves `app.json` alone, reads the app IDs from the
native projects and wraps the component `index.js` registers in `<QuiescoRoot>`. It never overwrites files;
it prints what it could not change. Read its output and do each remaining item:

- **`<QuiescoRoot>`** — in Expo Router apps wrap the root layout's returned tree
  (`import { QuiescoRoot } from '@quiesco/agent'`). Without Expo `init` does it in `index.js` when the entry
  has the template's shape; otherwise wrap the root component (usually `App.tsx`). The agent connects from
  it; without it the app never connects.
- **App IDs marked `// TODO` in `quiesco.config.mts`** (without Expo, when `init` could not read them) —
  set `apps.ios.bundleId` to the Xcode target's bundle identifier and `apps.android.package` to
  `applicationId` in `android/app/build.gradle`.
- **An existing `metro.config.js`** — wrap its export:
  `const { withQuiesco } = require('@quiesco/agent/metro'); module.exports = withQuiesco(config);`
- **The first test's testID** — open the generated test (`e2e/app.test.ts`, or `features/app.feature`) to see which
  testID it expects, and put that `testID` on the home screen's root view.

Tell the user which app files were edited. Edit only what Quiesco needs.

## 4. Platform tools and builds

- **web:** `npx playwright install chromium`.
- **ios / android:** in an Expo project `npx expo install expo-dev-client` if missing (not without Expo),
  then `npx quiesco build ios` / `npx quiesco build android`. With Expo that is `expo prebuild` and the
  native build; without Expo it is `pod install` / gradle in the project's own `ios/` / `android/` with
  `EXPO_PUBLIC_QUIESCO=1`, and it never generates or deletes those directories. Builds take minutes: run them with `run_in_background`; meanwhile run
  doctor only for the other platforms (`--platform web`) or ignore its app-build check. Set `devices.ios.device` / `devices.android.avd` in `quiesco.config.mts` when doctor
  reports no simulator / AVD (list them with `xcrun simctl list devices available` /
  `emulator -list-avds`), asking the user when several fit.

## 5. Doctor loop

```sh
npx quiesco doctor                 # or --platform <p> to check one
```

Each failed check prints its fix. Apply the fixes, run doctor again, and repeat until it exits 0
(warnings do not fail). A missing app build while `quiesco build` is still running does not count as a
round. Stop after three rounds without progress and report the remaining checks with
their output instead of guessing. Mixed Quiesco versions: install every `quiesco` / `@quiesco/*` package
at the same exact version in one command.

## 6. First run

Run the generated script for one platform with the project's package manager (`pnpm e2e:web`,
`yarn e2e:web`, …), web first when chosen:

```sh
npm run e2e:web                    # Expo: exports the web build with EXPO_PUBLIC_QUIESCO=1, then quiesco test; without Expo: quiesco test starts Vite
npm run e2e:ios                    # quiesco test --platform ios; starts Metro by itself when it is not running
npm run e2e:android
```

Known first-run failures:

- **`SYNC_TIMEOUT` with `frame-stable` busy** — an endless decorative animation (the default template's
  spinning glow on the home screen). Give that element a testID and add it to
  `sync: { ignoreElements: ['<testID>'] }` in `quiesco.config.mts` (the generated config has the line
  commented out).
- **`CONNECT_TIMEOUT`** — not an e2e build (`EXPO_PUBLIC_QUIESCO=1` missing when the JS was bundled or the
  native project was built), `<QuiescoRoot>` not rendered, or Metro started before `withQuiesco()` was
  added or without the variable (restart it; `quiesco test` starts it correctly when none is running).
- **`native module false` in the run's log** — the build did not link `@quiesco/native`: it was made
  without `EXPO_PUBLIC_QUIESCO=1`. Build again with `npx quiesco build`.
- Anything else: follow the `/quiesco:debug` workflow, using
  `${CLAUDE_PLUGIN_ROOT}/skills/debug/references/troubleshooting.md`.

## 7. Report

Summarize: platforms set up, files created and edited (separating app code from test setup), the first
run's result, and next steps — write real scenarios (the `writing-tests` skill), `npx quiesco tree` to find
testIDs, `npx quiesco ui` for the browser test UI, and, for an Expo project, `/quiesco:eas` to build the app
and run the native tests on EAS.

## Additional resources

- **`references/quickstart.md`** — the quick start with an Expo app, step by step: web, iOS and Android
  (dev client, builds, devices).
- **`references/expo.md`** — what is set up in an Expo app, file by file.
- **`references/react-native.md`** — the same for a React Native app without Expo, building without the
  CLI, and what differs from an Expo app.
- **`references/cli.md`** — every CLI command and option (`init`, `build`, `test`, `ui`, `list`,
  `devices`, `doctor`, `tree`).
- **`${CLAUDE_PLUGIN_ROOT}/skills/quiesco-api/references/config.md`** — every configuration option.
