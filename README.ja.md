<p align="center">
  <a href="https://quiesco.dev"><img src="site/assets/og.png" alt="Quiesco：速くて安定したE2Eテスト。Androidでのテストスイート全体の所要時間（中央値）：Quiesco 313秒、Appium 495秒、Detox 592秒、Maestro 1090秒。DetoxはExpo SDK 58を公式にはサポートしていません。" width="720"></a>
</p>

<p align="center"><a href="README.md">English</a> · <a href="README.zh.md">中文</a> · <b>日本語</b></p>

# Quiesco

[![npm](https://img.shields.io/npm/v/quiesco)](https://www.npmjs.com/package/quiesco)
[![ci](https://github.com/h2nology/quiesco/actions/workflows/ci.yml/badge.svg)](https://github.com/h2nology/quiesco/actions/workflows/ci.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

QuiescoはReact Nativeアプリ向けのエンドツーエンド（e2e）テストツールです。Expoにも、Expoを使わないプロジェクトにも対応しています。テストを一度書けば、**iOS・Android・Web**のすべてで実行できます。テストランナーには**Vitest**、**Jest**、**Cucumber**のほか、任意のNode.jsテストランナーを使えます。

[Webサイト](https://quiesco.dev) · [ドキュメント](https://docs.quiesco.dev/ja) · [ベンチマーク](https://quiesco.dev/benchmark)

## なぜ速くて安定しているのか

多くのe2eツールはアプリを外側から見ているため、読み込みやアニメーションがいつ終わったのかを判断できません。そのためテストは、決まった時間だけ待つ（`sleep`）か、何度も確認し直す（ポーリング）ことになります。これではテストが遅くなり、アプリがいつもより少し遅いだけで失敗します。

Quiescoは、アプリのテスト用ビルドに小さなエージェントを組み込みます。エージェントはアプリがアイドルになったこと（実行中のネットワークリクエスト、タイマー、Reactのレンダリング、アニメーションがない状態）を把握し、テストランナーに伝えます。各ステップはアプリの準備ができた瞬間に実行されるので、待機処理を書く必要がありません。この方式をグレーボックステストと呼びます。テストツールがアプリの内側に協力者を持つ、という意味です。

```ts
import { test } from '@quiesco/vitest';

test('a new todo appears at the top of the list', async ({ app }) => {
  await app.backdoor('loginAs', 'a@example.com');             // ログイン画面を通らずにログインする
  await app.tap('add-todo');                                  // アプリがアイドルになるのを待ってからタップする
  await app.type('todo-title', 'Buy milk');
  await app.tap({ role: 'button', text: 'Save' });
  await app.expectText({ id: 'todo-item', index: 0 }, 'Buy milk');
});
```

## ベンチマーク

テストスイート全体の所要時間です（10回実行した中央値。短いほど良い）。

| | Quiesco | Appium | Detox\* | Maestro |
|---|---|---|---|---|
| iOS | **442秒** | 676秒 | 825秒 | 845秒 |
| Android | **313秒** | 495秒 | 592秒 | 1090秒 |

Quiescoの所要時間は、2番目に速いツール（Appium）よりiOSで35%、Androidで37%短くなっています。

- **計測方法**：すべてのツールで同じExpo SDK 58のリリースビルドと同じシナリオを使い、ツールとプラットフォームの組み合わせごとにApple M5 Proで10回実行しました。テストの間にアプリをリセットする時間も含みます。
- **所要時間の対象**：そのプラットフォームですべてのツールが実行できるシナリオです。iOSは37（Detoxが操作できないS22とS31を除外）、Androidは36（S10bとS22を除外）です。
- **安定性**：10回の実行では、ツール間に主張できる差はありません。95%区間はすべての組み合わせで重なっています。AppiumはiOSで10回中2回（共通シナリオ外のS22）、DetoxはAndroidで10回中1回（S23。Saveのタップが効かなかったもので、修正も再実行もしていないため、DetoxのAndroidのテストは「5回連続オールグリーン」の完了基準を満たしていません）失敗しました。ほかの組み合わせに失敗はありません。
- **未計測**：負荷条件（遅いネットワーク、遅いCPU、タイミングのゆらぎ）。

\* DetoxはExpo SDK 58を公式にはサポートしていません（React Native 0.88）。Detoxのビルドにはコミュニティプラグインと iOS パッチを加えており、どちらも公式サポート外です。ここでのDetoxの数字すべてにこの注記が当てはまります。

この計測はQuiescoの作者が始めたもので、シナリオと方法は計測前に事前登録しています。

シナリオごとのデータと計測方法は[ベンチマークページ](https://quiesco.dev/benchmark)に、コードは[rn-e2e-shootout](https://github.com/h2nology/rn-e2e-shootout)にあります。

## 特長

- **待機処理を書かなくてよい**：Quiescoはネットワークリクエスト、タイマー、Reactのレンダリング、アイドルコールバック、ネイティブの画面遷移を追跡し、フォールバックとして画面の変化が止まったことも確認します（[仕組み](https://docs.quiesco.dev/ja/sync)）。アプリがいつまでもアイドルにならない場合は、まだビジーだったものをエラーに名前で示します。
- **実際の入力**：タップとテキストを、iOSとAndroidでは`@quiesco/native`、WebではPlaywrightで入力します。コールバックモード（`js`）ならネイティブコードなしでも動作します。
- **テストごとにまっさらなアプリ**：各テストの前にソフトリセットを行い、ストレージを消去し、独自のリセットフックを実行し、アプリを再マウントします。所要時間はAndroidで約0.1秒、iOSで約0.5秒です。`@hard-reset`タグを付けると、代わりにアプリを再起動します。
- **バックドア**：UIを順に操作する代わりに、テストから直接状態を準備できます（`app.backdoor('loginAs', …)`）。
- **進捗をその場で確認**：`quiesco test`はターミナルに進捗バーを表示します。`quiesco ui`はブラウザーからテストを実行し、失敗ごとにスクリーンショットと要素ツリーを表示します（[テスト UI](https://docs.quiesco.dev/ja/ui)）。
- **本番には何も残らない**：エージェントが入るのは`EXPO_PUBLIC_QUIESCO=1`を付けて作ったビルドだけです。それ以外のビルドでは、エージェントは何もしないスタブに置き換えられ、ネイティブモジュールもビルドに含まれません（CIで検証しています）。

## クイックスタート（Web、約10分）

Node.js 24以上と、SDK 55以降のExpoアプリ（`npx create-expo-app@latest`）が必要です。

```sh
cd my-app
npx quiesco init          # 依存関係、config plugin、Metro、エントリーファイル、quiesco.config.mts、最初のテスト
```

`init`はどのテストランナーを使うかを尋ねます。EnterキーでVitest（推奨）を選ぶか、JestまたはCucumberを選びます。`--runner vitest|jest|cucumber`を付けると、質問なしで指定できます。続いて、アプリ側で次の作業をします。

1. ルートレイアウトを`<QuiescoRoot>`で囲みます（デフォルトのテンプレートでは`src/app/_layout.tsx`）。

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

2. ホーム画面にtest idを付けます。`src/app/index.tsx`で`<ThemedView style={styles.container} testID="home">`とします。生成された`e2e/app.test.ts`が、この要素が表示されていることを確認します。

3. 任意の手順です。ホーム画面に動き続けるアニメーションがある場合だけ必要です。Quiescoは画面が落ち着くのを待つため、何分も続くアニメーションがあると`SYNC_TIMEOUT`になります。SDK 55のデフォルトテンプレートには装飾用のグローが4分間回転するアニメーションがありますが、以降のテンプレートにはないかもしれません。`src/components/animated-icon.web.tsx`（iOS / Androidでは`animated-icon.tsx`）で、その要素にtest idを付けます。

   ```tsx
   <Animated.View … style={styles.glow} testID="logo-glow">
   ```

   次に、`quiesco.config.mts`のこの行のコメントを外し、Quiescoがその要素を無視するようにします。

   ```ts
   sync: { ignoreElements: ['logo-glow'] },
   ```

4. 実行します。

   ```sh
   npx playwright install chromium
   npm run e2e:web           # EXPO_PUBLIC_QUIESCO=1でWebビルドをエクスポートし、quiesco test --platform webを実行する
   ```

   このテンプレートはサーバーでレンダリングします（`web.output: "server"`）。このエクスポートに対しては、Quiescoが自動で`npx expo serve`を実行します。静的エクスポートはそのまま配信します。

うまく動かないときは、2つのコマンドが役に立ちます。`npx quiesco doctor`はセットアップを確認し、足りないものの直し方を示します。`npx quiesco tree`は実行中のアプリの要素ツリーを表示するので、test idを調べられます。

### iOSとAndroid

iOSとAndroidでは、アプリのe2eビルドに対してテストを実行します。e2eビルドとは`EXPO_PUBLIC_QUIESCO=1`を付けて作ったビルドのことで、エージェントと`@quiesco/native`が含まれます。

```sh
npx expo install expo-dev-client
npx quiesco build ios       # または：npx quiesco build android
npx quiesco test --platform ios
```

- `quiesco build`は`EXPO_PUBLIC_QUIESCO=1`を付けて`expo prebuild`とネイティブビルドを実行し、`quiesco.config.mts`の`binaryPath`が示す場所にアプリを出力します（生成される設定には一般的なパスが入っています）。
- `quiesco test`は、Metroが動いていなければdev client用に起動し、終了後に停止します。
- 使用するシミュレーターやエミュレーターは`devices`で設定します（[設定](https://docs.quiesco.dev/ja/config)）。
- CIでは、`EXPO_PUBLIC_QUIESCO=1`を設定したEASのビルドプロファイルで同じe2eビルドを作成でき、EAS WorkflowsでExpoのiOSシミュレーターとAndroidエミュレーター上でテストを実行できます（[EAS](https://docs.quiesco.dev/ja/eas)）。

[examples/todo-app](examples/todo-app/README.md)は、3つのプラットフォームすべてを対象にした、テスト済みの完全なセットアップです。

テストの書き方を学ぶには、[チュートリアル](https://docs.quiesco.dev/ja/tutorial)を進めてください。3画面のTodoアプリのテストを書いていき、そのテストはWeb・iOS・Androidで動きます。完成したコードはテストランナーごとに用意しています：[examples/todo-tutorial-vitest](examples/todo-tutorial-vitest)、[examples/todo-tutorial-jest](examples/todo-tutorial-jest)、[examples/todo-tutorial-cucumber](examples/todo-tutorial-cucumber)。

## テストランナー

`@quiesco/vitest`、`@quiesco/jest`、`@quiesco/cucumber`はどれも同じように動作します。

- 実行全体で1つのセッション（デバイスとアプリ）を使い、各テストの前にアプリをリセットします。
- ほかのプラットフォーム向けのタグが付いたテストはスキップします（`@ios`、`@android`、`@web`、`@native`。最も内側のタグが優先されます）。
- テストが失敗すると、メッセージに証拠ファイル（スクリーンショット、要素ツリー、アイドル状態、ログ）の一覧が示されます。

`quiesco init`が、選んだランナーをセットアップします。

**Vitest**（推奨）：`app`はテストフィクスチャーです。

```ts
// vitest.config.mts
import { quiesco, quiescoPlugin } from '@quiesco/vitest/config';
import { defineConfig } from 'vitest/config';
export default defineConfig({ plugins: [quiescoPlugin()], test: { ...quiesco(), include: ['e2e/**/*.test.ts'] } });

// e2e/todo.test.ts
import { test } from '@quiesco/vitest';

test('a new todo appears at the top', async ({ app }) => {
  await app.tap('add-todo');                      // アプリがアイドルになるのを待ってからタップする
  await app.type('todo-title', 'Buy milk');
  await app.tap({ role: 'button', text: 'Save' });
  await app.expectText({ id: 'todo-item', index: 0 }, 'Buy milk');
});
test('Android only', { tags: ['@android'] }, async ({ app }) => { /* … */ });
```

`quiesco()`は、ファイルをまたいでアプリを維持し（`isolate: false`）、ファイルを1つずつ実行し（`quiesco({ workers: N })`ならN台のデバイスで実行）、プラットフォームタグを宣言します。`quiescoPlugin()`は進捗を`quiesco test`と`quiesco ui`に送ります。

**Jest**：プリセットです。テストはグローバルの`quiesco`からアプリを操作します。

```js
// jest.config.cjs
module.exports = { preset: '@quiesco/jest', maxWorkers: 1, testTimeout: 120_000 }; // maxWorkers: N = N台のデバイス

// e2e/todo.test.js
test('a new todo appears at the top @ios', async () => {
  await quiesco.app.tap('add-todo');
});
```

Jestにはテストオプションがないため、プラットフォームタグはテストまたは`describe`のタイトルに書きます。設定で独自の`reporters`を指定している場合は、進捗を表示するために`'@quiesco/jest/reporter'`を追加します。

**Cucumber**：Gherkinのフィーチャーです。ステップは`this.app`からアプリを操作します。

```ts
When('they add a todo {string}', async function (this: QuiescoWorld, title: string) {
  await this.app.tap('add-todo');                 // アプリがアイドルになるのを待ってからタップする
  await this.app.type('todo-title', title);
  await this.app.tap({ role: 'button', text: 'Save' });
});
```

テストは`npx quiesco test --platform ios`で実行するか、`quiesco ui`でブラウザーから実行します。`quiesco test`は、インストールされている`@quiesco`パッケージに対応するランナーを使います。`--runner vitest|jest|cucumber`で別のランナーを指定できます。[examples/todo-app](examples/todo-app)には3つすべてが入っています。詳しくは[テストランナー](https://docs.quiesco.dev/ja/runners)を参照してください。

## パッケージ

| パッケージ | 内容 |
|---|---|
| [`quiesco`](packages/cli) | CLI：`init`、`build`、`test`（進捗バー付き）、`ui`、`list`、`doctor`、`tree`、`devices`（[ドキュメント](https://docs.quiesco.dev/ja/cli)） |
| [`@quiesco/agent`](packages/agent) | アプリ内エージェント：要素の検索、同期トラッカー、アクション、リセット、バックドア。Metro用の`withQuiesco()` |
| [`@quiesco/native`](packages/native) | iOS / Androidで実際のタッチとテキスト入力を行うReact NativeのTurboModule（e2eビルドのみ。Expoは不要） |
| [`@quiesco/expo-plugin`](packages/expo-plugin) | Expoアプリ向けのconfig plugin：e2eビルドでローカル接続を許可する |
| [`@quiesco/core`](packages/core) | ホスト側：WebSocketサーバー、`Driver`（テストの`app`）、セッション、iOS / Androidのデバイスプロバイダー。ランナーに依存しない |
| [`@quiesco/vitest`](packages/vitest) | Vitest：`app`フィクスチャー付きの`test`、`quiesco()`設定、`quiescoPlugin()` |
| [`@quiesco/jest`](packages/jest) | Jest：Quiescoのテスト環境を含むプリセット、グローバルの`quiesco` |
| [`@quiesco/cucumber`](packages/cucumber) | cucumber-jsのWorld（`this.app`）とライフサイクルフック |
| [`@quiesco/web`](packages/web) | Webのデバイスプロバイダー（Playwrightライブラリ） |
| [`@quiesco/ui`](packages/ui) | `quiesco ui`のテスト UI（React、ローカルで配信） |
| [`@quiesco/steps`](packages/steps/README.md) | 中国語・日本語・英語の汎用ステップ（任意）。プロトタイピング専用 |
| [`@quiesco/protocol`](packages/protocol) | エージェントとホストで共有する型と定数 |

## ドキュメント

[https://docs.quiesco.dev/ja](https://docs.quiesco.dev/ja)（[English](https://docs.quiesco.dev)と[中文](https://docs.quiesco.dev/zh)もあります）

- [テストランナー](https://docs.quiesco.dev/ja/runners)：Vitest（推奨）、Jest、Cucumber
- [APIリファレンス](https://docs.quiesco.dev/ja/api)：Driver（`app`）、マッチャー、アプリ内API、設定、エラー
- [同期](https://docs.quiesco.dev/ja/sync)：「アイドル」の意味と、ビジーなアプリへの対処方法
- [プラットフォームの違い](https://docs.quiesco.dev/ja/platforms)：iOS・Android・Webの比較、権限
- [Driverパターン](https://docs.quiesco.dev/ja/driver-pattern)：`this.app`の上に業務の言葉でステップを書く
- [並列実行](https://docs.quiesco.dev/ja/parallel)：ワーカーごとに1台のデバイス、Vitest / Jest / cucumber-js
- [テスト UI](https://docs.quiesco.dev/ja/ui)：ブラウザーからテストを実行し、その場で確認する
- [CLI](https://docs.quiesco.dev/ja/cli)
- [トラブルシューティング](https://docs.quiesco.dev/ja/troubleshooting)

## 未リリースの変更を使う

`npx quiesco init`はパッケージをnpmからインストールします。まだリリースされていない変更を試すには、このリポジトリからtarballを作成し、`quiesco init`にそれをインストールさせます。

```sh
git clone https://github.com/h2nology/quiesco.git && cd quiesco
pnpm install && pnpm build
mkdir -p /tmp/quiesco-packs && pnpm -r --filter "./packages/*" pack --pack-destination /tmp/quiesco-packs
cd /path/to/my-app
node /path/to/quiesco/packages/cli/dist/bin.js init --packages /tmp/quiesco-packs
```

`--packages`は、すべてのQuiescoパッケージをそのtarballからインストールし、パッケージ同士の依存関係もtarballに固定します（npmの`overrides`、yarnの`resolutions`、`pnpm-workspace.yaml`内のpnpmの`overrides`）。

## 開発に参加する

Quiesco自体の開発（ドキュメントサイトとその翻訳を含む）：[CONTRIBUTING](CONTRIBUTING.md)（英語）。公開手順：[releasing](docs/releasing.md)（英語）。要件と設計メモ：[requirements.md](requirements.md)（中国語）。

## ライセンス

[MIT](LICENSE)
