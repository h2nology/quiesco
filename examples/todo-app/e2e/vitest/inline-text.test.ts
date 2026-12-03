// A <Text> inside a <Text> (a link in a sentence) has no view of its own on iOS / Android (issue #136):
// it is where its characters are drawn, so it can be seen, scrolled to and tapped like any element.
import { Tag, describe, test } from '@quiesco/vitest';
import { expect } from 'vitest';

describe('句子里的链接', () => {
  test('有自己的位置：可见、可滚动到、可点击', async ({ app }) => {
    await app.backdoor('openControls');
    await app.scrollTo('controls', 'privacy-link');
    const [line] = await app.expectVisible('terms-line');
    const [terms] = await app.expectVisible('terms-link');
    const [privacy] = await app.expectVisible('privacy-link');
    // 链接比整句小，并且在句子里面；两个链接不在同一个位置
    for (const link of [terms, privacy]) {
      expect(link?.rect?.width).toBeGreaterThan(20);
      expect(link?.rect?.width).toBeLessThan((line?.rect?.width ?? 0) / 2);
      expect(link?.rect?.y).toBeGreaterThanOrEqual((line?.rect?.y ?? 0) - 1);
    }
    expect([terms?.rect?.x, terms?.rect?.y]).not.toEqual([privacy?.rect?.x, privacy?.rect?.y]);

    await app.tap('terms-link');
    await app.expectText('link-last', 'terms');
    await app.tap('privacy-link');
    await app.expectText('link-last', 'privacy');
  });

  test(`长按 ${Tag.native}`, async ({ app }) => {
    await app.backdoor('openControls');
    await app.scrollTo('controls', 'privacy-link');
    await app.longPress('privacy-link');
    await app.expectText('link-last', 'privacy-long');
  });

  test('被 numberOfLines 截掉的链接不可见', async ({ app }) => {
    await app.backdoor('openControls');
    await app.scrollTo('controls', 'link-cut');
    await app.expectExists('cut-link');
    await app.expectNotVisible('cut-link');
  });
});
