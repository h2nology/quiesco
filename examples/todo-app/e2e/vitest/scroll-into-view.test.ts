// scrollIntoView (issue #135): scroll to an element without naming its scroll view, whichever scroll
// views hold it: one, a list inside a list, or the list of a sheet (a Modal).
import { describe, test } from '@quiesco/vitest';
import { expect } from 'vitest';

describe('scrollIntoView', () => {
  test('列表里的横向列表：外层和内层依次滚动到位', async ({ app }) => {
    await app.backdoor('openPlayground');
    // 轮播在长列表的表头里：把它滚出去，第 9 张又在轮播的右边很远
    await app.scroll('long-list', 'down', { distance: 150 });
    await app.expectNotVisible('slide-1');
    await app.expectExists('slide-9');
    const shown = await app.scrollIntoView('slide-9');
    expect(shown?.visible).toBe(true);
    await app.tap('slide-9');
    await app.expectText('tap-result', '第 9 张');
    // 已经可见：什么都不动
    const again = await app.scrollIntoView('slide-9');
    expect(again?.rect).toEqual(shown?.rect);
  });

  test('只有一层滚动视图', async ({ app }) => {
    await app.backdoor('openControls');
    await app.scrollToEdge('controls', 'bottom');
    const top = await app.scrollIntoView('volume');
    expect(top?.visible).toBe(true);
    await app.expectVisible('volume');
  });

  test('tap 的 scroll 选项：弹层（Modal）里的列表，滚动后点击', async ({ app }) => {
    await app.backdoor('openSheet');
    await app.tap('sheet-open');
    await app.expectNotVisible('sheet-item-8');
    await app.tap('sheet-item-8', { scroll: true });
    await app.expectText('sheet-result', '8');
  });
});
