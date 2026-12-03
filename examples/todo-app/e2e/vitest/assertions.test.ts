// Assertions for conditions that used to need a polling loop (issue #134): one of several targets
// (`anyOf`), the selected state of a tab, the text of a container.
import { describe, test } from '@quiesco/vitest';
import { expect } from 'vitest';

describe('没有轮询的断言', () => {
  test('anyOf：几个目标之一出现即可，并知道是哪一个', async ({ app }) => {
    // 未登录：出现的是登录页，不是待办列表
    const [shown] = await app.expectVisible({ anyOf: ['todo-list', 'login-button', { text: '不存在的文字' }] });
    expect(shown?.testID).toBe('login-button');
    expect(shown?.alternative).toBe(1);
    await app.backdoor('loginAs', 'a@example.com');
    const [after] = await app.expectVisible({ anyOf: ['greeting', 'login-button'] });
    expect(after?.alternative).toBe(0);
    await app.expectNotVisible({ anyOf: ['login-button', { text: '不存在的文字' }] });
  });

  test('选中状态：expectSelected / expectNotSelected', async ({ app }) => {
    await app.backdoor('openControls');
    await app.scrollTo('controls', 'view-tab-2');
    await app.expectSelected('view-tab-0');
    await app.expectNotSelected('view-tab-2');
    await app.tap('view-tab-2');
    await app.expectSelected('view-tab-2');
    await app.expect('view-tab-0').not.toBeSelected();
    // 选中的那个标签，不管是哪一个
    const [selected] = await app.query({ role: 'tab', index: 2 });
    expect(selected?.selected).toBe(true);
  });

  test('容器的文本：子元素的文本按渲染顺序直接相连', async ({ app }) => {
    await app.backdoor('openControls');
    await app.scrollTo('controls', 'view-row');
    await app.expectText('view-row', '视图列表');
    await app.expectText('view-row', /视图[\s\S]*列表/);
    await app.tap('view-tab-1');
    await app.expectText('view-row', /看板$/);
    // 摘要里的 text 是给人读的：各段之间有空格
    expect((await app.attributes('view-row')).text).toBe('视图 看板');
  });
});
