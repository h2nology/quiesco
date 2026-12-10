// Tiny i18n layer shared by every page.
// Static text: elements carry data-i18n="key"; their English markup in the HTML is the source,
// and zh / ja come from STATIC below. Dynamic text rendered by scripts uses t(key, vars) with DYN.
// Attributes: data-i18n-attr="content:key;aria-label:key2".
(function () {
  const SUPPORTED = ['en', 'zh', 'ja'];

  const STATIC = {
    zh: {
      /* shared */
      'nav.benchmark': '性能对比', 'nav.docs': '文档', 'nav.github': 'GitHub', 'nav.start': '开始使用',
      'ui.copy': '复制', 'ui.home': '首页',
      'foot.tag': 'Quiesco 源自拉丁语 <em>quiēscō</em>，意为“归于静止”。',
      /* home */
      'home.title': 'Quiesco — 等应用静下来，再测试',
      'home.desc': '面向 React Native 应用的灰盒端到端测试，用不用 Expo 都可以，支持 iOS、Android 和 Web。在 80 次运行的对比测试中，Quiesco 跑完同一套测试比第二快的工具少用 35%（iOS）和 37%（Android）的时间。',
      'hero.anno': 'React Native 应用的 E2E 测试 · iOS · Android · Web',
      'hero.h1a': 'E2E 测试，', 'hero.h1b': '本该这么快，这么稳。',
      'hero.lead': 'React Native 应用一空闲，Quiesco 就立刻执行下一步。不用 sleep()，不用轮询，也不用猜。',
      'bench.eyebrow': '<b>01</b> / 性能对比',
      'bench.h2': '同一个应用，同样的场景，四种工具。',
      'bench.lead': '用 Quiesco、Appium、Detox 和 Maestro 对同一个 Expo SDK 58 Release 构建做端到端测试。每个工具在每个平台运行 10 次，宿主机为 Apple M5 Pro。对比基于共同场景集（iOS 37 个，Android 36 个）的整套耗时中位数，包含重置时间。',
      'bench.note': '本测量由 Quiesco 的作者发起。* Detox 官方不支持 Expo SDK 58，Detox 的每个数字都适用这条说明。N = 10 时各工具的稳定性没有可以宣称的差异；施压条件还没有测。',
      'bench.more': '逐场景数据与测量方法',
      'bench.cap': '整套耗时中位数，Quiesco 对比各工具',
      'bench.code': '查看测试代码',
      'how.eyebrow': '<b>02</b> / 工作原理',
      'how.h2': '快，是因为从不靠猜。',
      'how.lead': '黑盒工具看不到应用内部，只能 sleep 固定时间，或者反复轮询屏幕直到某个元素出现。Quiesco 运行在 e2e 构建内部，追踪每一个工作来源。最后一个一结束，下一步立刻执行。',
      'how.tl.ex': '举个例子：测试点了<b>保存</b>之后，应用要忙 1.2 秒，发请求、重新渲染。下一步应该什么时候执行？',
      'how.tl.app': '应用', 'how.tl.app.n': '1.45 秒时空闲', 'how.tl.busy': '请求 + 渲染', 'how.tl.idle': '空闲', 'how.tl.next': '下一步',
      'how.tl.sleep': '固定 sleep', 'how.tl.sleep.n': '白等 1.8 秒',
      'how.tl.poll': '轮询屏幕', 'how.tl.poll.n': '早了 0.35 秒，可能失败',
      'how.tl.q.n': '正好在空闲时执行下一步', 'how.tl.others': '其他工具的等法',
      'how.tl.foot': '轮询每 0.3 秒看一次屏幕，按钮一出现就动手，哪怕应用还在忙。Quiesco 等的是工作本身结束。',
      'feat.eyebrow': '<b>03</b> / 功能',
      'feat.h2': '只为测试而生，不进生产环境。',
      'feat.lead': '下面这些只在 e2e 构建里运行，用户下载的 App 里一样都没有。',
      'feat.1.t': '不用再写等待', 'feat.1.d': '网络、计时器、动画、React 渲染都会自动跟踪。卡住时，报错会指出是谁。',
      'feat.2.t': '一份测试，三端运行', 'feat.2.d': 'iOS 和 Android 用真实触摸，Web 用 Playwright。不用写平台分支。',
      'feat.3.t': '每个测试都从干净状态开始', 'feat.3.d': '软重置 Android 约 0.1 秒，iOS 约 0.5 秒。需要完全重启时打上 <code>@hard-reset</code> 标签。',
      'feat.4.t': '跳过准备步骤', 'feat.4.d': '直接调用 App 里的函数来登录或准备数据，只测真正要测的部分。',
      'feat.5.t': '失败原因一目了然', 'feat.5.d': '在浏览器里运行测试，每个失败都附带截图和元素树。',
      'feat.6.t': '不会带给用户', 'feat.6.d': '发布构建里只剩空实现，也没有原生模块。每次改动都由 CI 检查。',
      'qs.eyebrow': '<b>04</b> / 快速开始',
      'qs.h2': '大约十分钟写出第一个测试。',
      'qs.lead': '准备一个 React Native 0.83 及以上的应用（用不用 Expo 都可以，Expo 需 SDK 55 及以上）和 Node.js 24。',
      'qs.1.t': '运行 <code>npx quiesco init</code>', 'qs.1.d': '安装依赖，配置 Metro（Expo 应用还会加上 config plugin），写好 <code>quiesco.config.mts</code> 和第一个测试。',
      'qs.2.t': '用 <code>&lt;QuiescoRoot&gt;</code> 包住根组件', 'qs.2.d': '一个组件，只在 e2e 构建里启用 agent。',
      'qs.3.t': '运行 <code>npx quiesco test</code>', 'qs.3.d': '在 Chromium、iOS 模拟器或 Android 模拟器上运行。',
      'qs.any': '任意 Node.js 测试运行器',
      'qs.c1': '// 不经过 UI 准备状态', 'qs.c2': '// 每一步都等应用空闲后执行',
      'close.h2': '快和稳，不必二选一。',
      'close.lead': '开源，MIT 许可证，npm 包名为 <code>quiesco</code>。',
      'close.bench': '查看性能对比',
      /* benchmark page */
      'bp.title': 'Quiesco 性能对比',
      'bp.desc': 'Quiesco、Appium、Detox、Maestro 在 iOS 和 Android 上的逐场景耗时与测试环境。',
      'bp.anno': '会话 m5-v25-final-none + m5-v26-final-none · 测量于 2026-12-07 → 10（JST）',
      'bp.h1': '四种 E2E 工具。<br>一个 Expo 应用。80 次运行。',
      'bp.lead': 'Quiesco、Appium、Detox 和 Maestro 各自对同一个 Expo SDK 58 Release 构建运行同一套场景（iOS 39 个，Android 38 个），每个平台 10 次，宿主机是同一台 Apple M5 Pro。下面是原始结果：中位数、波动、失败，以及每个工具赢在哪里。',
      'bp.disclose': '本测量由 Quiesco 的作者发起。场景和方法在测量前预注册，预注册的全部指标都会报告，包括 Quiesco 不占优的。<strong>* Detox</strong> 官方不支持 Expo SDK 58（React Native 0.88；官方支持 0.77–0.84）。Detox 的构建另加社区插件 <code>expo-detox-config-plugin</code> 和本测量自己的 iOS 补丁（冷启动深链接），都在官方支持范围外。本页 Detox 的每个数字都适用这条说明。',
      'bp.toc.suite': '整套结果', 'bp.toc.find': '先读这里', 'bp.toc.sc': '逐场景', 'bp.toc.env': '测试环境', 'bp.toc.method': '测量方法',
      'bp.suite.eyebrow': '<b>01</b> / 整套结果', 'bp.suite.h2': '共同场景集的整套耗时',
      'bp.suite.lead': '单位为秒，包含重置。共同场景集是该平台上每个工具都能运行的场景：iOS 37 个（去掉 S22 和 S31），Android 36 个（去掉 S10b 和 S22；S31 只在 iOS 上）。',
      'bp.suite.note': '安装、启动为中位数（秒）。失败的运行指有任何场景失败的运行，共同场景集以外的场景也算在内，括号内为 95% Wilson 区间。* Detox 官方不支持 Expo SDK 58。',
      'th.tool': '工具', 'th.median': '中位数', 'th.vsq': '对比 Quiesco', 'th.p90': 'p90', 'th.range': '最快 – 最慢', 'th.fail': '失败的运行', 'th.install': '安装', 'th.launch': '启动',
      'bp.find.eyebrow': '<b>02</b> / 先读这里', 'bp.find.h2': '这些数字说明了什么，没说明什么',
      'bp.sc.eyebrow': '<b>03</b> / 逐场景', 'bp.sc.h2': '每个场景，每个工具',
      'bp.sc.lead': '耗时中位数（秒），从场景前的重置开始到场景结束。每个场景最快的工具单独列出，并高亮它的耗时。点击一行查看 p90 和波动。',
      'bp.env.eyebrow': '<b>04</b> / 测试环境', 'bp.env.h2': '测试环境',
      'bp.method.eyebrow': '<b>05</b> / 测量方法', 'bp.method.h2': '怎样读这些数据',
    },
    ja: {
      'nav.benchmark': 'ベンチマーク', 'nav.docs': 'ドキュメント', 'nav.github': 'GitHub', 'nav.start': 'はじめる',
      'ui.copy': 'コピー', 'ui.home': 'ホーム',
      'foot.tag': 'Quiesco はラテン語の <em>quiēscō</em>（「静まる」）に由来します。',
      'home.title': 'Quiesco — アプリが静まってからテストする',
      'home.desc': 'React Native アプリ向けのグレーボックス E2E テスト。Expo の有無を問わず、iOS・Android・Web に対応。80 回の比較測定で、同じスイートを次に速いツールより 35%（iOS）、37%（Android）短い時間で完走しました。',
      'hero.anno': 'React Native アプリの E2E テスト · iOS · Android · Web',
      'hero.h1a': 'E2E テストは、', 'hero.h1b': 'こんなに速く、安定できる。',
      'hero.lead': 'React Native アプリがアイドルになった瞬間に、Quiesco は次のステップを実行します。sleep() もポーリングも、当て推量も要りません。',
      'bench.eyebrow': '<b>01</b> / ベンチマーク',
      'bench.h2': '同じアプリ、同じシナリオ、4 つのツール。',
      'bench.lead': '同じ Expo SDK 58 のリリースビルドを Quiesco、Appium、Detox、Maestro で E2E テストしました。ツールとプラットフォームごとに 10 回ずつ実行し、ホストは Apple M5 Pro です。共通シナリオ（iOS 37、Android 36）でのスイート全体の所要時間の中央値で、リセット時間を含みます。',
      'bench.note': 'この測定は Quiesco の作者が始めたものです。* Detox は Expo SDK 58 を公式にはサポートしておらず、Detox の数字すべてにこの注記が当てはまります。N = 10 では安定性に主張できる差はなく、負荷条件はまだ測定していません。',
      'bench.more': 'シナリオ別データと測定方法',
      'bench.cap': 'スイート全体の所要時間（中央値）、Quiesco と各ツールの比較',
      'bench.code': 'テストコードを見る',
      'how.eyebrow': '<b>02</b> / しくみ',
      'how.h2': '速いのは、推測しないから。',
      'how.lead': 'ブラックボックスのツールはアプリの中が見えないので、決まった時間 sleep するか、要素が現れるまで画面をポーリングするしかありません。Quiesco は e2e ビルドの中で動き、すべての処理の発生源を追跡します。最後のひとつが落ち着いた瞬間に、次のステップを実行します。',
      'how.tl.ex': '例：テストが<b>保存</b>をタップしたあと、アプリはリクエストと再レンダリングで 1.2 秒処理中になります。次のステップはいつ実行すべきでしょうか？',
      'how.tl.app': 'アプリ', 'how.tl.app.n': '1.45 秒でアイドル', 'how.tl.busy': 'リクエスト + 描画', 'how.tl.idle': 'アイドル', 'how.tl.next': '次へ',
      'how.tl.sleep': '固定の sleep', 'how.tl.sleep.n': '1.8 秒の無駄待ち',
      'how.tl.poll': '画面のポーリング', 'how.tl.poll.n': '0.35 秒早すぎ、失敗しうる',
      'how.tl.q.n': 'アイドルの瞬間に次のステップへ', 'how.tl.others': '他のツールの待ち方',
      'how.tl.foot': 'ポーリングは 0.3 秒ごとに画面を確認し、ボタンが見えた時点で操作します。アプリがまだ処理中でもです。Quiesco は処理そのものが終わるのを待ちます。',
      'feat.eyebrow': '<b>03</b> / 機能',
      'feat.h2': 'テストのためだけに。本番には残さない。',
      'feat.lead': 'ここにある機能は e2e ビルドでだけ動きます。ユーザーが手にするアプリには何も入りません。',
      'feat.1.t': '待ち処理はもう書かない', 'feat.1.d': 'ネットワーク、タイマー、アニメーション、React の描画を自動で追跡します。止まったときは、原因をエラーで示します。',
      'feat.2.t': '1 つのテストを 3 環境で', 'feat.2.d': 'iOS と Android は実際のタッチ、Web は Playwright。プラットフォームごとの分岐は不要です。',
      'feat.3.t': '毎回まっさらな状態から', 'feat.3.d': 'ソフトリセットは Android で約 0.1 秒、iOS で約 0.5 秒。再起動が必要なら <code>@hard-reset</code> タグを付けます。',
      'feat.4.t': '準備の画面操作を省く', 'feat.4.d': 'アプリ内の関数を呼んでログインやデータ投入を済ませ、肝心な部分だけをテストします。',
      'feat.5.t': '失敗の理由がすぐわかる', 'feat.5.d': 'ブラウザからテストを実行し、失敗ごとにスクリーンショットと要素ツリーを表示します。',
      'feat.6.t': 'ユーザーには届かない', 'feat.6.d': 'リリースビルドには何もしないスタブだけが残り、ネイティブモジュールも入りません。変更のたびに CI で確認しています。',
      'qs.eyebrow': '<b>04</b> / クイックスタート',
      'qs.h2': '最初のテストまで約 10 分。',
      'qs.lead': 'React Native 0.83 以降のアプリ（Expo を使う場合は SDK 55 以降）と Node.js 24 を用意してください。',
      'qs.1.t': '<code>npx quiesco init</code> を実行', 'qs.1.d': '依存関係を入れ、Metro を設定し（Expo アプリでは config plugin も追加）、<code>quiesco.config.mts</code> と最初のテストを用意します。',
      'qs.2.t': 'ルートコンポーネントを <code>&lt;QuiescoRoot&gt;</code> で囲む', 'qs.2.d': 'コンポーネントひとつで、e2e ビルドのときだけエージェントが有効になります。',
      'qs.3.t': '<code>npx quiesco test</code> を実行', 'qs.3.d': 'Chromium、iOS シミュレータ、Android エミュレータで実行できます。',
      'qs.any': '任意の Node.js テストランナー',
      'qs.c1': '// UI を操作せずに状態を用意', 'qs.c2': '// 各ステップはアプリがアイドルになってから実行',
      'close.h2': '速さか安定か、もう選ばなくていい。',
      'close.lead': 'オープンソース、MIT ライセンス。npm パッケージ名は <code>quiesco</code> です。',
      'close.bench': 'ベンチマークを見る',
      'bp.title': 'Quiesco ベンチマーク',
      'bp.desc': 'Quiesco、Appium、Detox、Maestro の iOS と Android でのシナリオ別所要時間とテスト環境。',
      'bp.anno': 'セッション m5-v25-final-none + m5-v26-final-none · 測定 2026-12-07 → 10（JST）',
      'bp.h1': '4 つの E2E ツール。<br>1 つの Expo アプリ。80 回の実行。',
      'bp.lead': 'Quiesco、Appium、Detox、Maestro が、同じ Expo SDK 58 のリリースビルドに対して同じスイート（iOS 39 シナリオ、Android 38 シナリオ）を、プラットフォームごとに 10 回ずつ、同じ Apple M5 Pro 上で実行しました。以下はその結果そのものです。中央値、ばらつき、失敗、そして各ツールが勝つ場面。',
      'bp.disclose': 'この測定は Quiesco の作者が始めたものです。シナリオと方法は測定前に事前登録しており、Quiesco が優位でないものも含め、登録したすべての指標を報告します。<strong>* Detox</strong> は Expo SDK 58 を公式にはサポートしていません（React Native 0.88。公式サポートは 0.77–0.84）。Detox のビルドにはコミュニティプラグイン <code>expo-detox-config-plugin</code> と、この測定独自の iOS パッチ（コールドスタートのディープリンク）を加えており、どちらも公式サポート外です。このページの Detox の数字すべてにこの注記が当てはまります。',
      'bp.toc.suite': 'スイート全体', 'bp.toc.find': 'まずここを', 'bp.toc.sc': 'シナリオ別', 'bp.toc.env': 'テスト環境', 'bp.toc.method': '測定方法',
      'bp.suite.eyebrow': '<b>01</b> / スイート全体', 'bp.suite.h2': '共通シナリオでのスイート全体の所要時間',
      'bp.suite.lead': '単位は秒で、リセットを含みます。共通シナリオは、そのプラットフォームで全ツールが実行できるシナリオです。iOS は 37（S22 と S31 を除外）、Android は 36（S10b と S22 を除外。S31 は iOS のみ）です。',
      'bp.suite.note': 'インストールと起動は中央値（秒）です。失敗した実行は、いずれかのシナリオが失敗した実行で、共通シナリオ以外のシナリオも含みます。括弧内は 95% Wilson 区間です。* Detox は Expo SDK 58 を公式にはサポートしていません。',
      'th.tool': 'ツール', 'th.median': '中央値', 'th.vsq': 'Quiesco 比', 'th.p90': 'p90', 'th.range': '最速 – 最遅', 'th.fail': '失敗した実行', 'th.install': 'インストール', 'th.launch': '起動',
      'bp.find.eyebrow': '<b>02</b> / まずここを', 'bp.find.h2': 'この数字からわかること、わからないこと',
      'bp.sc.eyebrow': '<b>03</b> / シナリオ別', 'bp.sc.h2': 'すべてのシナリオ、すべてのツール',
      'bp.sc.lead': '所要時間の中央値（秒）で、シナリオ前のリセット開始から終了までです。各シナリオで最速のツールを専用の列に示し、その時間を強調表示しています。行をクリックすると p90 とばらつきを表示します。',
      'bp.env.eyebrow': '<b>04</b> / テスト環境', 'bp.env.h2': 'テスト環境',
      'bp.method.eyebrow': '<b>05</b> / 測定方法', 'bp.method.h2': 'データの読み方',
    },
  };

  // Strings built by scripts. {name} placeholders are filled from vars.
  const DYN = {
    en: {
      'vs.title': 'vs {tool} · {plat}', 'vs.sub': 'suite time · {x}× faster · {s} s saved per run',
      's': 's',
      /* benchmark page */
      'kpi.next': '{plat} · vs next-fastest ({tool})', 'kpi.last': '{plat} · vs slowest ({tool})', 'kpi.meta': '{q} s vs {x} s · {r}×',
      'f.android.t': 'Quiesco is fastest in {n} of {total} shared Android scenarios{ties}',
      'f.android.b': '{rest} Across the shared suite Quiesco takes {sq} s against Appium\'s {sa} s, the next fastest: {sp}% less time.',
      'f.android.rest': '{tool} is {d} s quicker in {id}.',
      'f.ios.t': 'On iOS, Quiesco is fastest in {q} of {total} shared scenarios, Appium in {a}{ties}',
      'f.ties': ' ({n} tied)', 'f.android.tie': '{id}: tied with {tool}.',
      'f.ios.b': 'Across the shared suite Quiesco takes {sq} s against Appium\'s {sa} s: {sp}% less time. Where Appium is quicker, it is by {lo}–{hi} s: Quiesco waits until the app is fully idle (renders, timers, keyboard, transitions) before every action, while Appium moves on once an element appears. The widest gap is S6, scrolling a long list: Quiesco {s6q} s, Detox* {s6d} s, Appium {s6a} s, Maestro {s6m} s.',
      'f.stab.t': 'No difference in stability can be claimed',
      'f.stab.b': 'With 10 runs, even 0 failures leaves an upper bound of about {hi}%, and every pair of 95% intervals overlaps, so no tool is called steadier than another. Failed runs: Appium iOS 2/10 (S22, a notification scenario outside the shared set) and Detox* Android 1/10 (S23); every other combination 0/10. In the Detox* S23 failure the tap on Save didn\'t take effect. It was neither fixed nor re-run, so Detox* Android\'s final tests didn\'t meet the bar of 5 green runs in a row, and the 1/10 is counted as measured.',
      'f.wait.t': 'Waits each suite needed',
      'f.wait.b': 'Wait call sites in the final test code, whole suite: Quiesco W3 ×2 (both widen a timeout in S6); Detox* W1 ×2, W2 ×2, W3 ×17, X ×2; Appium W2 ×5, W3 ×16, X ×2; Maestro W2 ×2, W3 ×4. W1 is a fixed sleep, W2 a hand-written retry, W3 a conditional wait, X a sync bypass. Each tool\'s built-in waiting isn\'t counted.',
      'f.tag.android': 'Android', 'f.tag.ios': 'iOS', 'f.tag.stab': 'Stability', 'f.tag.wait': 'Waits',
      'sc.shared': 'Shared scenarios only',
      'sc.col.sc': 'Scenario', 'sc.col.best': 'Fastest', 'sc.col.q': 'Quiesco', 'sc.col.delta': 'vs best other',
      'sc.notshared': 'not shared',
      'd.p90': 'p90', 'd.range': 'Range', 'd.fail': 'Failed runs',
      'd.skipped': 'Skipped — the tool can\'t perform this action.', 'd.fastest': 'fastest',
      'st.skipped': 'Skipped', 'st.failed': 'All failed',
    },
    zh: {
      'vs.title': '对比 {tool} · {plat}', 'vs.sub': '整套耗时 · 快 {x} 倍 · 每次省 {s} 秒',
      's': '秒',
      'kpi.next': '{plat} · 对比第二快（{tool}）', 'kpi.last': '{plat} · 对比最慢（{tool}）', 'kpi.meta': '{q} 秒 vs {x} 秒 · {r} 倍',
      'f.android.t': '在 {total} 个 Android 共同场景中，Quiesco 有 {n} 个最快{ties}',
      'f.android.b': '{rest}共同场景集的整套耗时，Quiesco 为 {sq} 秒，次快的 Appium 为 {sa} 秒，少 {sp}%。',
      'f.android.rest': '{id} 上 {tool} 快 {d} 秒。',
      'f.ios.t': '在 {total} 个 iOS 共同场景中，Quiesco 有 {q} 个最快，Appium 有 {a} 个{ties}',
      'f.ties': '（{n} 个打平）', 'f.android.tie': '{id} 与 {tool} 打平。',
      'f.ios.b': '共同场景集的整套耗时，Quiesco 为 {sq} 秒，Appium 为 {sa} 秒，少 {sp}%。Appium 更快的场景里差距为 {lo}–{hi} 秒：Quiesco 每个操作前都等 app 完全空闲（渲染、定时器、键盘、转场），Appium 则在元素出现后就继续。差距最大的是 S6（长列表滚动）：Quiesco {s6q} 秒，Detox* {s6d} 秒，Appium {s6a} 秒，Maestro {s6m} 秒。',
      'f.stab.t': '稳定性上没有可以宣称的差异',
      'f.stab.b': 'N = 10 时，即使 0 次失败，上限仍约 {hi}%；所有两两比较的 95% 区间都重叠，所以不说哪个工具更稳定。失败的运行：Appium iOS 2/10（S22，通知场景，不在共同场景集），Detox* Android 1/10（S23），其余组合都是 0/10。Detox* 的 S23 失败是因为点 Save 没有生效。这个问题没有修正，也没有重跑，所以 Detox* Android 的正式版没有达到“连续 5 次全绿”的完成标准，1/10 按测得的结果计入。',
      'f.wait.t': '各套件需要的等待',
      'f.wait.b': '正式版测试代码中的等待，按调用点计数，套件合计：Quiesco W3 ×2（都在 S6 放宽超时）；Detox* W1 ×2、W2 ×2、W3 ×17、X ×2；Appium W2 ×5、W3 ×16、X ×2；Maestro W2 ×2、W3 ×4。W1 为固定 sleep，W2 为手写重试，W3 为条件等待，X 为同步绕过。各工具默认的等待行为不计数。',
      'f.tag.android': 'Android', 'f.tag.ios': 'iOS', 'f.tag.stab': '稳定性', 'f.tag.wait': '等待',
      'sc.shared': '只看共同场景',
      'sc.col.sc': '场景', 'sc.col.best': '最快', 'sc.col.q': 'Quiesco', 'sc.col.delta': '对比最快的其他工具',
      'sc.notshared': '不在共同集',
      'd.p90': 'p90', 'd.range': '范围', 'd.fail': '失败的运行',
      'd.skipped': '跳过：该工具做不到这个操作。', 'd.fastest': '最快',
      'st.skipped': '跳过', 'st.failed': '全部失败',
    },
    ja: {
      'vs.title': '{tool} 比 · {plat}', 'vs.sub': 'スイート全体 · {x} 倍速い · 1 回あたり {s} 秒短縮',
      's': '秒',
      'kpi.next': '{plat} · 次に速いツール（{tool}）比', 'kpi.last': '{plat} · 最も遅いツール（{tool}）比', 'kpi.meta': '{q} 秒 vs {x} 秒 · {r} 倍',
      'f.android.t': 'Android の共通シナリオ {total} 中 {n} で Quiesco が最速{ties}',
      'f.android.b': '{rest}共通シナリオのスイート全体では、Quiesco が {sq} 秒、次に速い Appium が {sa} 秒で、{sp}% 短い結果です。',
      'f.android.rest': '{id} では {tool} が {d} 秒速い結果でした。',
      'f.ios.t': 'iOS の共通シナリオ {total} 中、Quiesco が {q}、Appium が {a} で最速{ties}',
      'f.ties': '（{n} シナリオは同着）', 'f.android.tie': '{id} は {tool} と同着でした。',
      'f.ios.b': '共通シナリオのスイート全体では、Quiesco が {sq} 秒、Appium が {sa} 秒で、{sp}% 短い結果です。Appium が速いシナリオでの差は {lo}–{hi} 秒です。Quiesco は操作のたびにアプリが完全にアイドルになる（レンダリング、タイマー、キーボード、画面遷移）まで待ち、Appium は要素が現れた時点で次へ進みます。差が最も大きいのは S6（長いリストのスクロール）で、Quiesco {s6q} 秒、Detox* {s6d} 秒、Appium {s6a} 秒、Maestro {s6m} 秒です。',
      'f.stab.t': '安定性に主張できる差はない',
      'f.stab.b': 'N = 10 では失敗 0 回でも上限は約 {hi}% で、95% 区間はすべての組み合わせで重なるため、どのツールがより安定とも言いません。失敗した実行は Appium iOS 2/10（S22、共通シナリオ外の通知シナリオ）と Detox* Android 1/10（S23）で、ほかの組み合わせは 0/10 です。Detox* の S23 の失敗は Save のタップが効かなかったものです。修正も再実行もしていないため、Detox* Android の正式版は「5 回連続オールグリーン」の完了基準を満たしておらず、1/10 は測定どおりに計上しています。',
      'f.wait.t': '各スイートに必要だった待機',
      'f.wait.b': '正式版のテストコード中の待機を呼び出し箇所で数えた、スイート全体の合計です。Quiesco W3 ×2（どちらも S6 でタイムアウトを延長）、Detox* W1 ×2・W2 ×2・W3 ×17・X ×2、Appium W2 ×5・W3 ×16・X ×2、Maestro W2 ×2・W3 ×4。W1 は固定 sleep、W2 は手書きのリトライ、W3 は条件待ち、X は同期の回避です。各ツールの既定の待機動作は数えていません。',
      'f.tag.android': 'Android', 'f.tag.ios': 'iOS', 'f.tag.stab': '安定性', 'f.tag.wait': '待機',
      'sc.shared': '共通シナリオのみ',
      'sc.col.sc': 'シナリオ', 'sc.col.best': '最速', 'sc.col.q': 'Quiesco', 'sc.col.delta': '最速の他ツール比',
      'sc.notshared': '共通外',
      'd.p90': 'p90', 'd.range': '範囲', 'd.fail': '失敗した実行',
      'd.skipped': 'スキップ：このツールではこの操作ができません。', 'd.fastest': '最速',
      'st.skipped': 'スキップ', 'st.failed': '全失敗',
    },
  };

  // Scenario names (en is also in benchmark-data.js).
  const SCENARIOS = {
    zh: { S1: '登录成功后进入列表', S2: '错误邮箱的校验提示', S3: '防抖搜索', S4: '新增条目并在刷新后保留', S5: '删除条目，确认 Modal', S6: '长列表滚动到第 400 行', S7a: '中文 / 日文输入（文本 API）', S8: '原生控件', S9: 'WebView', S10a: '系统权限（预先授权）', S10b: '系统权限（点系统弹窗）', S11: '永不静止的动画', S12: '左滑删除', S13: '下拉刷新', S14: '长按菜单与拖拽排序', S15: 'Reanimated 动画', S16: '轮询与 WebSocket', S17: '自动消失的 Toast', S18: '错误态与重试', S19: 'Tab 与嵌套导航', S20: '键盘遮挡', S21: '深链接', S22: '本地通知', S23: '前后台切换与持久化', S24: '选择器（重复 testID、无障碍标签）', S25: '嵌套滚动（列表中的轮播）', S26: '启动阶段输入', S27: '远程图片', S28: '深色模式', S29: '横竖屏', S30: '系统分享面板', S31: '系统浏览器中的登录', S32: '无限滚动分页', S33: '多步表单向导', S34: '乐观更新失败后回滚', S35: '会话过期后重新登录', S36: '原生对话框与 ActionSheet', S37: 'Bottom sheet 手势', S38: '慢请求与骨架屏' },
    ja: { S1: 'ログインしてリストへ', S2: '不正なメールアドレスの検証メッセージ', S3: 'デバウンス検索', S4: '項目を追加し、リフレッシュ後も保持', S5: '確認モーダルで項目を削除', S6: '長いリストを 400 行目までスクロール', S7a: '中国語・日本語入力（テキスト API）', S8: 'ネイティブコントロール', S9: 'WebView', S10a: 'システム権限（事前許可）', S10b: 'システム権限（システムダイアログをタップ）', S11: '止まらないアニメーション', S12: 'スワイプで削除', S13: 'プル・トゥ・リフレッシュ', S14: '長押しメニューとドラッグで並べ替え', S15: 'Reanimated アニメーション', S16: 'ポーリングと WebSocket', S17: '自動で消えるトースト', S18: 'エラー状態とリトライ', S19: 'タブとネストしたナビゲーション', S20: 'キーボードによる入力欄の隠れ', S21: 'ディープリンク', S22: 'ローカル通知', S23: 'バックグラウンド・フォアグラウンド切り替えと永続化', S24: 'セレクタ（重複した testID、アクセシビリティラベル）', S25: 'ネストしたスクロール（リスト内のカルーセル）', S26: '起動中の入力', S27: 'リモート画像', S28: 'ダークモード', S29: '画面の回転', S30: 'システムの共有シート', S31: 'システムブラウザでのログイン', S32: 'ページングする無限スクロール', S33: '複数ステップのフォームウィザード', S34: '楽観的更新の失敗とロールバック', S35: 'セッション切れと再ログイン', S36: 'ネイティブのアラートとアクションシート', S37: 'ボトムシートのジェスチャー', S38: '遅いリクエストとスケルトン画面' },
  };

  const enCache = {};
  const enAttr = {};

  // The language: ?lang= in the URL, else one picked with the switch in this tab (sessionStorage, so it
  // carries from page to page but a new visit starts over), else the browser's languages, else English.
  function detect() {
    try { localStorage.removeItem('quiesco-lang'); } catch {} // an earlier version kept the pick for good
    try {
      const q = new URLSearchParams(location.search).get('lang');
      if (SUPPORTED.includes(q)) return q;
      const s = sessionStorage.getItem('quiesco-lang');
      if (SUPPORTED.includes(s)) return s;
    } catch {}
    for (const l of navigator.languages || [navigator.language || 'en']) {
      const p = l.toLowerCase().slice(0, 2);
      if (SUPPORTED.includes(p)) return p;
    }
    return 'en';
  }

  let lang = detect();

  function t(key, vars) {
    const s = (DYN[lang] && DYN[lang][key]) ?? DYN.en[key] ?? key;
    return vars ? s.replace(/\{(\w+)\}/g, (_, n) => (vars[n] ?? '')) : s;
  }
  function scenario(id, en) { return lang === 'en' ? en : (SCENARIOS[lang][id] ?? en); }
  // Pick from an inline {en, zh, ja} object.
  function pick(o) { return typeof o === 'string' ? o : (o[lang] ?? o.en); }

  function apply() {
    const root = document.documentElement;
    root.lang = lang === 'zh' ? 'zh-CN' : lang;
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const k = el.dataset.i18n;
      if (!(k in enCache)) enCache[k] = el.innerHTML;
      el.innerHTML = lang === 'en' ? enCache[k] : (STATIC[lang][k] ?? enCache[k]);
    });
    document.querySelectorAll('[data-i18n-attr]').forEach((el) => {
      for (const pair of el.dataset.i18nAttr.split(';')) {
        const [attr, k] = pair.split(':');
        const id = attr + '|' + k;
        if (!(id in enAttr)) enAttr[id] = el.getAttribute(attr);
        el.setAttribute(attr, lang === 'en' ? enAttr[id] : (STATIC[lang][k] ?? enAttr[id]));
      }
    });
    document.querySelectorAll('.lang [data-lang]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.lang === lang)));
    // Links into the docs open them in the same language (docs.quiesco.dev/zh/…, /ja/…).
    document.querySelectorAll('a[data-docs]').forEach((a) => { a.href = `https://docs.quiesco.dev${lang === 'en' ? '' : `/${lang}`}${a.dataset.docs}`; });
    document.dispatchEvent(new CustomEvent('langchange', { detail: lang }));
  }

  function set(next) {
    if (!SUPPORTED.includes(next) || next === lang) return;
    lang = next;
    try { sessionStorage.setItem('quiesco-lang', lang); } catch {}
    try {
      const u = new URL(location.href);
      if (u.searchParams.has('lang')) { u.searchParams.set('lang', lang); history.replaceState(null, '', u); }
    } catch {}
    apply();
  }

  document.addEventListener('click', (e) => {
    const b = e.target.closest('.lang [data-lang]');
    if (b) set(b.dataset.lang);
  });

  window.QI18N = { t, scenario, pick, get lang() { return lang; }, apply, set };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', apply); else apply();
})();
