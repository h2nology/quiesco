@REQ-DEMO-005
Feature: 设备状态（设备状态页）
  屏幕方向、深色模式、字号、语言、定位、运行时权限、离线、剪贴板与状态栏。每个场景开始时 Quiesco 会把上一个场景改过的设备状态恢复。
  （演示 Phase 6.6。浏览器没有系统字号，字号场景只在 iOS / Android 上跑；iOS 模拟器没有设备级断网，NetInfo 感知不到离线，该场景只在 Android / Web 上跑。）

  Background:
    Given 打开设备状态页

  Scenario: 横屏
    When 把设备转到横屏
    Then 设备状态页显示方向 "landscape"
    And 设备状态页分成左右两栏

  # 依赖场景顺序（Cucumber 按文件顺序执行）：紧接在「横屏」之后，确认它在本场景开始前被恢复。
  Scenario: 上一个场景的横屏已恢复
    Then 设备状态页的方向与开始时相同

  Scenario: 深色模式
    When 把设备切换到深色模式
    Then 设备状态页显示外观 "dark"

  @native
  Scenario: 放大字号
    When 把系统字号设为 1.25 倍
    Then 设备状态页显示的字号倍数大于 1.2

  Scenario: 切换语言
    When 把 App 的语言设为 "ja-JP"
    Then 设备状态页显示的语言是日语

  # 示例 App 只声明了 en / ja（CFBundleLocalizations）。只在 JS 里本地化的 App 也能切到别的语言（issue #53）。
  Scenario: 切换到 App 没有声明的语言
    When 把 App 的语言设为 "fr-FR"
    Then 设备状态页显示的首选语言是 "fr"

  Scenario: 模拟定位
    When 把设备位置设为北纬 35.68、东经 139.76
    And 读取位置
    Then 设备状态页显示位置 "35.68,139.76"

  Scenario: 运行时撤销定位权限
    When 撤销 App 的定位权限
    And 读取位置
    Then 设备状态页显示位置 "无权限"

  # 系统的权限对话框打开期间 App 在后台（Android 暂停 JS 计时器）：点击后的等待照样结束（issue #66）。
  @native
  Scenario: 请求定位权限并在系统对话框中允许
    Given 定位权限尚未决定
    When 请求定位权限
    And 在系统对话框中允许
    Then 设备状态页显示位置 "已允许"

  Scenario: 离线时请求失败
    When 把设备切换到离线
    And 发送请求
    Then 设备状态页显示请求结果 "失败"

  # 依赖场景顺序：紧接在「离线时请求失败」之后，确认离线在本场景开始前被恢复。
  Scenario: 上一个场景的离线已恢复
    When 发送请求
    Then 设备状态页显示请求结果 "成功"

  @android @web
  Scenario: App 感知到离线与恢复
    When 把设备切换到离线
    Then 设备状态页显示网络 "offline"
    When 把设备切换到在线
    Then 设备状态页显示网络 "online"
    When 发送请求
    Then 设备状态页显示请求结果 "成功"

  # Phase 6.10：直接 import 的 expo/fetch、响应头先到响应体后到、WebSocket 握手，Quiesco 都会等到结束。
  Scenario: 等待 expo/fetch 的慢响应体
    When 通过 expo/fetch 读取一个响应体很慢的接口
    Then 不重试，设备状态页的 "slow-body-result" 立即是 "3 条"

  Scenario: 离线时 expo/fetch 也失败
    When 把设备切换到离线
    And 通过 expo/fetch 读取一个响应体很慢的接口
    Then 不重试，设备状态页的 "slow-body-result" 立即是 "失败"

  Scenario: 等待 WebSocket 握手
    When 连接一个握手很慢的 WebSocket
    Then 不重试，设备状态页的 "socket-result" 立即是 "已连接"

  Scenario: App 读到测试写入的剪贴板
    When 把剪贴板设为 "Quiesco 剪贴板"
    And 读取剪贴板
    Then 设备状态页显示剪贴板 "Quiesco 剪贴板"

  Scenario: 测试读到 App 复制的文字
    When 在 App 里点击复制
    Then 剪贴板内容是 "来自 App 的文字"

  # externalUrls: 'block'（这里用 app.device.setExternalUrls 只对本场景打开）：链接被记下，但不真的打开，App 一直在前台。
  Scenario: 记下 App 打开的外部链接，但不真的打开
    Given 不真的打开外部链接
    When 在 App 里点击服务条款
    And 在 App 里点击帮助
    Then 设备状态页显示链接结果 "帮助已关闭"
    And App 依次打开过以 "/terms" 和 "/help" 结尾的链接

  # 依赖场景顺序：紧接在上一个场景之后，确认记录在本场景开始前被清空。
  Scenario: 上一个场景打开的链接不算在本场景里
    Then App 没有打开过链接

  # web：没有 onPress、由浏览器自己打开的链接（react-native-web 的 href，target=_blank）。
  @web
  Scenario: 记下浏览器自己打开的链接，但不真的打开
    Given 不真的打开外部链接
    When 在 App 里点击官网
    Then App 依次打开过以 "/site" 结尾的链接

  @web
  Scenario: 记下浏览器自己在新窗口打开的链接
    When 在 App 里点击官网
    Then App 依次打开过以 "/site" 结尾的链接

  # 真的打开：iOS 把链接交给 Safari，App 退到后台；记录照样拿得到，再把 App 拉回前台。
  @ios
  Scenario: 真的打开外部链接后回到 App
    When 在 App 里点击服务条款
    Then App 依次打开过以 "/terms" 结尾的链接
    When 把 App 切回前台
    Then 设备状态页显示链接结果 "条款已打开"

  Scenario: 截图用的状态栏
    When 把状态栏设为 9:41、满电、信号满格
    Then 截图附到报告
