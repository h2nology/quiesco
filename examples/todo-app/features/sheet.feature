@REQ-DEMO-012
Feature: Modal 画在页面之上
  React Native 的 Modal 显示在盖住 app 的另一个窗口里，和它在 React 树里的位置无关（issue #131）。
  面板里的元素不被 Modal 外层的视图裁剪、隐藏或遮挡；被面板盖住的页面元素点不到。

  Background:
    Given 打开面板页

  Scenario: 渲染在滚动视图里的面板，画在菜单之上的项可见，可以点
    Given 打开面板 "sheet"
    Then 看得到 "sheet-item-2"
    When 点 "sheet-item-2"
    Then 结果是 "2"

  Scenario: 滚动到面板列表下方的项
    Given 打开面板 "sheet"
    When 把面板列表滚动到 "sheet-item-8"
    And 点 "sheet-item-8"
    Then 结果是 "8"

  @needs-touch
  Scenario: 在面板列表上滑动
    Given 打开面板 "sheet"
    When 在面板列表上向上滑动
    Then 看不到 "sheet-item-1"

  @needs-touch
  Scenario: 面板盖住的菜单点不到
    Given 打开面板 "sheet"
    Then 点菜单 "搜索" 会报被遮挡

  Scenario: 面板里再开一层面板，画在第一层的列表之外
    Given 打开面板 "sheet"
    When 点 "nested-open"
    Then 看得到 "nested-ok"
    When 点 "nested-ok"
    Then 结果是 "nested"

  @needs-touch
  Scenario: 第二层面板盖住的第一层点不到
    Given 打开面板 "sheet"
    When 点 "nested-open"
    Then 看得到 "nested-ok"
    And 点 "sheet-ok" 会报被遮挡

  Scenario Outline: 渲染在<位置>的面板
    Given 打开面板 "<面板>"
    Then 看得到 "<面板>-title"
    When 点 "<面板>-ok"
    Then 结果是 "<面板>"

    Examples:
      | 位置                 | 面板  |
      | overflow hidden 的框里 | clip  |
      | opacity 0 的框里      | faded |
      | 树的最前面            | early |

  Scenario: display none 的框里的 Modal，和屏幕上一致
    When 点 "gone-open"
    Then display none 里的面板在原生上看不到，在 Web 上看得到

  Scenario: 在没有滚动视图的面板上滚动，不会滚动它后面的页面
    Given 打开面板 "clip"
    When 试着在 "clip-title" 上向下滚动
    And 点 "clip-ok"
    Then 看得到 "sheet-open"

  Scenario: 背景不接收触摸的 Modal，按钮可以点
    Given 打开面板 "clear"
    When 点 "clear-ok"
    Then 结果是 "clear"

  @needs-touch
  Scenario: 背景不接收触摸的 Modal 仍然挡住后面的菜单
    Given 打开面板 "clear"
    Then 点菜单 "搜索" 会报被遮挡

  Scenario: 页面式面板顶部的按钮
    Given 打开面板 "page"
    Then 看得到 "page-ok"
    When 点 "page-ok"
    Then 结果是 "page"

  Scenario: 页面式面板底部的按钮
    Given 打开面板 "page"
    When 点 "page-bottom"
    Then 结果是 "page-bottom"

  Scenario: zIndex 让靠前的视图画在后面的兄弟之上
    When 点 "z-front"
    Then 结果是 "z-front"
