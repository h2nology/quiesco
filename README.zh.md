<p align="center">
  <a href="https://quiesco.dev"><img src="site/assets/og.png" alt="Quiesco：又快又稳的 E2E 测试。Android 完整测试套件耗时中位数：Quiesco 313 秒，Appium 495 秒，Detox 592 秒，Maestro 1090 秒。Detox 官方不支持 Expo SDK 58。" width="720"></a>
</p>

<p align="center"><a href="README.md">English</a> · <b>中文</b> · <a href="README.ja.md">日本語</a></p>

# Quiesco

[![npm](https://img.shields.io/npm/v/quiesco)](https://www.npmjs.com/package/quiesco)
[![ci](https://github.com/h2nology/quiesco/actions/workflows/ci.yml/badge.svg)](https://github.com/h2nology/quiesco/actions/workflows/ci.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

Quiesco 是面向 React Native App 的端到端（e2e）测试工具，支持 Expo，也支持不使用 Expo 的项目。测试只写一次，就能在 **iOS、Android 和 Web** 上运行，可以用 **Vitest**、**Jest**、**Cucumber** 或任何其他 Node.js 测试运行器来驱动。

[官网](https://quiesco.dev) · [文档](https://docs.quiesco.dev/zh) · [基准测试](https://quiesco.dev/benchmark)

## 为什么又快又稳

大多数 e2e 工具从外部观察 App，所以无法知道 App 什么时候加载完、动画什么时候结束。测试只好等待一段固定的时间（`sleep`），或者反复检查（轮询）。这样测试很慢，而且 App 比平时慢一点时仍然会失败。

Quiesco 在 App 的测试构建里加入一个小小的 agent。agent 知道 App 什么时候空闲——没有还在进行的网络请求、定时器、React 渲染或动画——并通知测试运行器。每一步都在 App 就绪的那一刻执行，所以你不需要写任何等待。这种做法叫做灰盒测试：测试工具在 App 内部有一个帮手。

```ts
import { test } from '@quiesco/vitest';

test('a new todo appears at the top of the list', async ({ app }) => {
  await app.backdoor('loginAs', 'a@example.com');             // 不经过登录页面，直接登录
  await app.tap('add-todo');                                  // 等到 App 空闲后再点击
  await app.type('todo-title', 'Buy milk');
  await app.tap({ role: 'button', text: 'Save' });
  await app.expectText({ id: 'todo-item', index: 0 }, 'Buy milk');
});
```

## 基准测试

跑完整个测试套件的耗时（10 次运行的中位数，越低越好）：

| | Quiesco | Appium | Detox\* | Maestro |
|---|---|---|---|---|
| iOS | **442 秒** | 676 秒 | 825 秒 | 845 秒 |
| Android | **313 秒** | 495 秒 | 592 秒 | 1090 秒 |

Quiesco 的耗时比第二快的工具（Appium）在 iOS 上少 35%，在 Android 上少 37%。

- **测量方式**——所有工具使用同一个 Expo SDK 58 release 构建和相同的场景，每个工具在每个平台上运行 10 次，机器是 Apple M5 Pro。测试之间重置 App 的时间也计算在内。
- **耗时的统计范围**——该平台上所有工具都能运行的场景：iOS 37 个（不含 Detox 做不到的 S22 和 S31），Android 36 个（不含 S10b 和 S22）。
- **稳定性**——10 次运行下，各工具之间没有可以宣称的差异：所有两两比较的 95% 区间都重叠。Appium 在 iOS 上 10 次中失败 2 次（S22，不在共同场景集），Detox 在 Android 上 10 次中失败 1 次（S23：点 Save 没有生效；没有修正也没有重跑，所以 Detox 的 Android 测试没有达到“连续 5 次全绿”的完成标准）。其余组合没有失败。
- **尚未测量**——施压条件（慢网络、慢 CPU、时序抖动）。

\* Detox 官方不支持 Expo SDK 58（React Native 0.88）。Detox 的构建另加了社区插件和 iOS 补丁，都在官方支持范围外。这里 Detox 的每个数字都适用这条说明。

本测量由 Quiesco 的作者发起；场景和方法在测量前预注册。

各场景的数据和测试方法见[基准测试页面](https://quiesco.dev/benchmark)，代码在 [rn-e2e-shootout](https://github.com/h2nology/rn-e2e-shootout)。

## 特性

- **不用写等待**——Quiesco 会跟踪网络请求、定时器、React 渲染、idle 回调和原生转场动画，并以检查画面是否不再变化作为兜底（[工作原理](https://docs.quiesco.dev/zh/sync)）。如果 App 一直没有空闲，错误信息会指出仍在忙碌的是什么。
- **真实输入**——在 iOS 和 Android 上通过 `@quiesco/native`、在 Web 上通过 Playwright 注入点击和文本。回调模式（`js`）无需原生代码即可工作。
- **每个测试都从干净的 App 开始**——每个测试开始前执行一次软重置：清空存储、运行你的重置钩子、重新挂载 App。Android 约 0.1 秒，iOS 约 0.5 秒。加上 `@hard-reset` 标签则改为重新启动 App。
- **后门**——在测试中直接准备状态，不必在 UI 上一步步点击（`app.backdoor('loginAs', …)`）。
- **实时进度**——`quiesco test` 在终端显示进度条。`quiesco ui` 可以在浏览器里运行测试，并显示每个失败对应的截图和元素树（[测试 UI](https://docs.quiesco.dev/zh/ui)）。
- **生产环境零残留**——只有以 `EXPO_PUBLIC_QUIESCO=1` 构建的 App 才包含 agent。在其他所有构建里，agent 会被替换为空实现的桩，原生模块也不会进入构建（由 CI 检查）。

## 快速开始（Web，约 10 分钟）

需要 Node.js 24+，以及一个基于 SDK 55 或更高版本的 Expo App（`npx create-expo-app@latest`）。

```sh
cd my-app
npx quiesco init          # 依赖、config plugin、Metro、入口文件、quiesco.config.mts，以及第一个测试
```

`init` 会询问使用哪个测试运行器：直接按回车选 Vitest（推荐），也可以选 Jest 或 Cucumber。`--runner vitest|jest|cucumber` 可以跳过询问直接指定。然后在你的 App 里：

1. 用 `<QuiescoRoot>` 包裹根布局（默认模板中是 `src/app/_layout.tsx`）：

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

2. 给首页加上 test id：在 `src/app/index.tsx` 中写 `<ThemedView style={styles.container} testID="home">`。生成的 `e2e/app.test.ts` 会检查它是否可见。

3. 可选——只有当首页上有一直在播放的动画时才需要这一步。Quiesco 会等画面稳定后再继续，持续数分钟的动画会让它一直等到 `SYNC_TIMEOUT`。SDK 55 的默认模板会让一个装饰性的光晕转动四分钟，之后版本的模板未必还有。在 `src/components/animated-icon.web.tsx`（iOS / Android 则是 `animated-icon.tsx`）中给这个元素加上 test id：

   ```tsx
   <Animated.View … style={styles.glow} testID="logo-glow">
   ```

   然后取消 `quiesco.config.mts` 中这一行的注释，让 Quiesco 忽略这个元素：

   ```ts
   sync: { ignoreElements: ['logo-glow'] },
   ```

4. 运行：

   ```sh
   npx playwright install chromium
   npm run e2e:web           # 以 EXPO_PUBLIC_QUIESCO=1 导出 web 构建，然后执行 quiesco test --platform web
   ```

   该模板在服务端渲染（`web.output: "server"`）；对于这种导出，Quiesco 会自行运行 `npx expo serve`。静态导出则直接托管。

遇到问题时有两个命令可以用：`npx quiesco doctor` 检查配置并说明如何补上缺少的部分，`npx quiesco tree` 打印正在运行的 App 的元素树，可以用来查找 test id。

### iOS 和 Android

在 iOS 和 Android 上，测试针对 App 的 e2e 构建运行：也就是以 `EXPO_PUBLIC_QUIESCO=1` 生成的构建，其中包含 agent 和 `@quiesco/native`。

```sh
npx expo install expo-dev-client
npx quiesco build ios       # 或者：npx quiesco build android
npx quiesco test --platform ios
```

- `quiesco build` 以 `EXPO_PUBLIC_QUIESCO=1` 执行 `expo prebuild` 和原生构建，并把 App 写到 `quiesco.config.mts` 中 `binaryPath` 指定的位置（生成的配置里已经是常用路径）。
- `quiesco test` 在 Metro 没有运行时为 dev client 启动它，测试结束后再停掉。
- 使用哪个模拟器在 `devices` 中设置（[配置](https://docs.quiesco.dev/zh/config)）。
- 在 CI 中，带 `EXPO_PUBLIC_QUIESCO=1` 的 EAS 构建 profile 可以生成同样的 e2e 构建，EAS Workflows 可以在 Expo 的 iOS 模拟器和 Android 模拟器上运行测试（[EAS](https://docs.quiesco.dev/zh/eas)）。

[examples/todo-app](examples/todo-app/README.md) 是一份完整且经过测试的三平台配置。

想学习怎样编写测试，可以跟着[教程](https://docs.quiesco.dev/zh/tutorial)做。教程为一个有三个页面的待办 App 编写测试，这些测试可以在 Web、iOS 和 Android 上运行。完成后的代码每个测试运行器各有一份：[examples/todo-tutorial-vitest](examples/todo-tutorial-vitest)、[examples/todo-tutorial-jest](examples/todo-tutorial-jest) 和 [examples/todo-tutorial-cucumber](examples/todo-tutorial-cucumber)。

## 测试运行器

`@quiesco/vitest`、`@quiesco/jest` 和 `@quiesco/cucumber` 的行为是一致的：

- 整次运行共用一个会话（设备和 App），每个测试开始前重置 App。
- 标记为其他平台的测试会被跳过（`@ios`、`@android`、`@web`、`@native`；以最内层的标签为准）。
- 测试失败时，错误信息会列出证据文件：截图、元素树、空闲状态、日志。

`quiesco init` 会配置好你选择的那一个。

**Vitest**（推荐）——`app` 是一个测试 fixture：

```ts
// vitest.config.mts
import { quiesco, quiescoPlugin } from '@quiesco/vitest/config';
import { defineConfig } from 'vitest/config';
export default defineConfig({ plugins: [quiescoPlugin()], test: { ...quiesco(), include: ['e2e/**/*.test.ts'] } });

// e2e/todo.test.ts
import { test } from '@quiesco/vitest';

test('a new todo appears at the top', async ({ app }) => {
  await app.tap('add-todo');                      // 等到 App 空闲后再点击
  await app.type('todo-title', 'Buy milk');
  await app.tap({ role: 'button', text: 'Save' });
  await app.expectText({ id: 'todo-item', index: 0 }, 'Buy milk');
});
test('Android only', { tags: ['@android'] }, async ({ app }) => { /* … */ });
```

`quiesco()` 让 App 在多个文件之间保持运行（`isolate: false`），逐个运行文件（或者用 `quiesco({ workers: N })` 在 N 台设备上运行），并声明平台标签。`quiescoPlugin()` 把进度发送给 `quiesco test` 和 `quiesco ui`。

**Jest**——一个 preset；测试通过全局的 `quiesco` 访问 App：

```js
// jest.config.cjs
module.exports = { preset: '@quiesco/jest', maxWorkers: 1, testTimeout: 120_000 }; // maxWorkers: N 表示 N 台设备

// e2e/todo.test.js
test('a new todo appears at the top @ios', async () => {
  await quiesco.app.tap('add-todo');
});
```

Jest 没有测试选项，所以平台标签写在测试或 `describe` 的标题里。如果配置里有自己的 `reporters`，加上 `'@quiesco/jest/reporter'` 才能显示进度。

**Cucumber**——Gherkin feature；步骤通过 `this.app` 访问 App：

```ts
When('they add a todo {string}', async function (this: QuiescoWorld, title: string) {
  await this.app.tap('add-todo');                 // 等到 App 空闲后再点击
  await this.app.type('todo-title', title);
  await this.app.tap({ role: 'button', text: 'Save' });
});
```

用 `npx quiesco test --platform ios` 运行测试，或者用 `quiesco ui` 在浏览器里运行。`quiesco test` 使用已安装的 `@quiesco` 包对应的运行器；`--runner vitest|jest|cucumber` 可以指定另一个。[examples/todo-app](examples/todo-app) 里三种都有；详细说明见[测试运行器](https://docs.quiesco.dev/zh/runners)。

## 包

| 包 | 说明 |
|---|---|
| [`quiesco`](packages/cli) | CLI：`init`、`build`、`test`（带进度条）、`ui`、`list`、`doctor`、`tree`、`devices`（[文档](https://docs.quiesco.dev/zh/cli)） |
| [`@quiesco/agent`](packages/agent) | App 内的 agent：元素查询、同步跟踪器、操作、重置、后门；用于 Metro 的 `withQuiesco()` |
| [`@quiesco/native`](packages/native) | 在 iOS / Android 上注入真实触摸和文本输入的 React Native TurboModule（仅限 e2e 构建；不需要 Expo） |
| [`@quiesco/expo-plugin`](packages/expo-plugin) | 面向 Expo 应用的 config plugin：在 e2e 构建中允许本地连接 |
| [`@quiesco/core`](packages/core) | host 端：WebSocket 服务器、`Driver`（测试中的 `app`）、会话、iOS / Android 设备提供者。与运行器无关 |
| [`@quiesco/vitest`](packages/vitest) | Vitest：带 `app` fixture 的 `test`、`quiesco()` 配置、`quiescoPlugin()` |
| [`@quiesco/jest`](packages/jest) | Jest：带 Quiesco 测试环境的 preset、全局 `quiesco` |
| [`@quiesco/cucumber`](packages/cucumber) | cucumber-js World（`this.app`）和生命周期钩子 |
| [`@quiesco/web`](packages/web) | Web 设备提供者（Playwright 库） |
| [`@quiesco/ui`](packages/ui) | `quiesco ui` 背后的测试 UI（React，在本地提供服务） |
| [`@quiesco/steps`](packages/steps/README.md) | 可选的中文、日文和英文通用步骤——仅用于原型验证 |
| [`@quiesco/protocol`](packages/protocol) | agent 与 host 端共用的类型和常量 |

## 文档

[https://docs.quiesco.dev/zh](https://docs.quiesco.dev/zh)——另有 [English](https://docs.quiesco.dev) 和[日本語](https://docs.quiesco.dev/ja)。

- [测试运行器](https://docs.quiesco.dev/zh/runners)——Vitest（推荐）、Jest 或 Cucumber
- [API 参考](https://docs.quiesco.dev/zh/api)——Driver（`app`）、匹配器、App 内 API、配置、错误
- [同步](https://docs.quiesco.dev/zh/sync)——“空闲”的含义，以及如何处理一直忙碌的 App
- [平台差异](https://docs.quiesco.dev/zh/platforms)——iOS、Android 和 Web 的对照，以及权限
- [Driver 模式](https://docs.quiesco.dev/zh/driver-pattern)——在 `this.app` 之上编写业务语言的步骤
- [并行运行](https://docs.quiesco.dev/zh/parallel)——每个 worker 一台设备，Vitest / Jest / cucumber-js
- [测试 UI](https://docs.quiesco.dev/zh/ui)——在浏览器里运行测试并实时查看
- [CLI](https://docs.quiesco.dev/zh/cli)
- [故障排查](https://docs.quiesco.dev/zh/troubleshooting)

## 使用尚未发布的改动

`npx quiesco init` 从 npm 安装各个包。要试用还没有发布的改动，可以从本仓库构建 tarball，让 `quiesco init` 改为安装它们：

```sh
git clone https://github.com/h2nology/quiesco.git && cd quiesco
pnpm install && pnpm build
mkdir -p /tmp/quiesco-packs && pnpm -r --filter "./packages/*" pack --pack-destination /tmp/quiesco-packs
cd /path/to/my-app
node /path/to/quiesco/packages/cli/dist/bin.js init --packages /tmp/quiesco-packs
```

`--packages` 会从这些 tarball 安装所有 Quiesco 包，并把它们彼此之间的依赖也固定到这些 tarball 上（npm 的 `overrides`、yarn 的 `resolutions`、pnpm 在 `pnpm-workspace.yaml` 中的 `overrides`）。

## 参与开发

开发 Quiesco 本身（包括文档站及其翻译）：[CONTRIBUTING](CONTRIBUTING.md)（英文）。发布流程：[releasing](docs/releasing.md)（英文）。需求和设计笔记：[requirements.md](requirements.md)。

## 许可证

[MIT](LICENSE)
