<!-- Generated from docs/vitest.mdx by scripts/build-plugin-refs.mjs — do not edit. -->

# Vitest

Set up @quiesco/vitest: vitest.config.mts, the quiesco() options and the app fixture.
`@quiesco/vitest` is the recommended runner. Tests are TypeScript, and they reach the app through the `app`
fixture. It needs Vitest 5.1 or later.

## Setup {#setup}

`quiesco init --runner vitest` installs `@quiesco/vitest` and `vitest`, and writes two files:

```ts
// vitest.config.mts
import { quiesco, quiescoPlugin } from '@quiesco/vitest/config';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [quiescoPlugin()],
  test: {
    ...quiesco(),
    include: ['e2e/**/*.test.ts'],
  },
});
```

```ts
// e2e/app.test.ts
import { test } from '@quiesco/vitest';

test('the home screen is shown', async ({ app }) => {
  await app.expectVisible({ id: 'home' });
});
```

If the project already has a `vitest.config.*` for its unit tests, `init` writes Quiesco's config to
`vitest.e2e.config.mts` instead, and the `e2e:*` scripts pass `--config vitest.e2e.config.mts`.

## `quiesco()` {#quiesco}

```ts
quiesco(options?: QuiescoVitestOptions): QuiescoTestConfig
```

Types: [`QuiescoVitestOptions`](./api-types.md#quiescovitestoptions) · [`QuiescoTestConfig`](./vitest.md#quiesco)

`quiesco()` returns the `test` options Quiesco needs. Spread it into `test` and add your own options after
it.

- **`workers`** (`number`, default `1`):
  How many workers run test files in parallel, each on a device of its own ([parallel runs](./parallel.md)).
  `1` runs the files one at a time.

- **`testTimeout`** (`number`, default `300000`):
  Timeout of each test and hook, in ms. The first test also waits for the session to start, and booting a
  device can take minutes.

- **`tags`** (`object`):
  The tag names, when `quiesco.config.mts` renames them with [`tags`](./config.md#tags). Pass the same object
  here.

- **`extraTags`** (`string[]`):
  Tags of your own to declare, e.g. `['@smoke']`. Vitest only accepts declared tags; the platform and
  browser tags are declared already.

What it sets:

| Vitest option | Value | Why |
|---|---|---|
| `pool` | `'forks'` | |
| `isolate` | `false` | A worker keeps its session (the device and the app) across test files |
| `fileParallelism` / `maxWorkers` | from `workers` | One device per worker |
| `testTimeout` / `hookTimeout` | `testTimeout` | |
| `teardownTimeout` | `120000` | Time to close the app |
| `tags` | the platform and browser tags, plus `extraTags` | |
| `includeTaskLocation` | `true` | `quiesco ui` runs a single test by its line |

`--fileParallelism --maxWorkers N` on the command line overrides `workers`.

## `quiescoPlugin()` {#quiesco-plugin}

```ts
quiescoPlugin(): QuiescoVitestPlugin
```

Types: [`QuiescoVitestPlugin`](./vitest.md#quiesco-plugin)

Sends the run's progress to the progress bar of `quiesco test` and to [`quiesco ui`](https://docs.quiesco.dev/ui). It adds its
reporter only when one of them runs Vitest, next to your own reporters. Without it, the tests still run,
and `quiesco test` prints a hint at the end.

## Hooks for every file {#setup-files}

Because of `isolate: false`, test files share their modules. A support module imported by every file runs
only once per worker, so a `test.beforeEach(…)` at its top level is registered for the first file that
imports it, and the other files run without it, silently. Register such hooks in each test file, or in a
setup file, which Vitest runs before every file:

```ts
// vitest.config.mts
test: {
  ...quiesco(),
  include: ['e2e/**/*.test.ts'],
  setupFiles: ['e2e/setup.ts'],
},
```

```ts
// e2e/setup.ts
import { test } from '@quiesco/vitest';

test.beforeEach(async ({ app }) => {
  await app.openUrl('myapp://home');
});
```

Something that runs once for the whole run, such as a mock backend, goes in `globalSetup`
(see the [example app](https://github.com/h2nology/quiesco/tree/main/examples/todo-app/e2e/vitest)).

## Writing tests {#writing-tests}

Import `test` (or `it`), `describe` and `expect` from `@quiesco/vitest`. Two fixtures reach the app:

- `app`: the [Driver](./api.md#driver-thisapp).
- `session`: the session, for what the Driver does not cover (`session.platform`, …).

Before each test that uses one of them, the app is reset. After a failed test, the evidence (screenshot,
element tree, idle state, logs) is written to the artifacts directory and listed in the failure message.

Platform tags go in the test or `describe` title, or in the test's `tags` option:

```ts
test('Android only', { tags: [Tag.android] }, async ({ app }) => {
  // …
});

describe(`settings ${Tag.native}`, () => {
  // runs on Android only: the innermost tag decides
  test(`the back button closes it ${Tag.android}`, async ({ app }) => {
    // …
  });
});
```

## Running {#running}

```sh
npx quiesco test --platform ios
```

`quiesco test` sets `QUIESCO_PLATFORM` and runs `vitest run`; other arguments go to Vitest
([`quiesco test`](../../setup/references/cli.md#quiesco-test)). Running `npx vitest run` yourself also works with
`QUIESCO_PLATFORM` set, but then Metro is not started for you.

### A test's console output {#console-output}

`quiesco test` does not touch what a test prints: Vitest collects `console.log` / `console.error` per test
and its reporter prints them (`stdout | file > test`). Which ones depends on the reporter:

- The `default` reporter prints them for every test.
- Run by an AI coding agent (Vitest sees the agent's environment variables, e.g. `AI_AGENT`, `CLAUDECODE`),
  Vitest uses its `minimal` reporter, which prints them **for failed tests only**. So a `console.log` in a
  passing test shows nothing, while `process.stdout.write` (not collected by Vitest) still shows.

To see the output of every test, pass `--silent=false` (or set `test.silent: false`), or choose the
reporter yourself:

```sh
npx quiesco test --platform ios --silent=false
npx quiesco test --platform ios --reporter=default
```

The app's own `console.*` is another thing: [`logLevel`](./config.md#top-level) forwards it.
