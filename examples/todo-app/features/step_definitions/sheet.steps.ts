// Steps of features/sheet.feature (issue #131: a Modal is drawn over the app, wherever it is in the tree).
import assert from 'node:assert/strict';

import { Given, Then, When } from '@cucumber/cucumber';
import { Direction, Platform } from '@quiesco/cucumber';
import type { QuiescoWorld } from '@quiesco/cucumber';

const fails = (errorName: string) => (e: Error & { errorName?: string }) => {
  assert.equal(e.errorName, errorName, e.message);
  return true;
};

Given('打开面板页', async function (this: QuiescoWorld) {
  await this.app.backdoor('openSheet');
  await this.app.expectVisible('sheet-screen');
});

Given('打开面板 {string}', async function (this: QuiescoWorld, kind: string) {
  await this.app.tap(`${kind}-open`);
  await this.app.expectVisible(kind);
});

Then('看得到 {string}', async function (this: QuiescoWorld, id: string) {
  await this.app.expectVisible(id);
});

Then('看不到 {string}', async function (this: QuiescoWorld, id: string) {
  await this.app.expectNotVisible(id);
});

When('点 {string}', async function (this: QuiescoWorld, id: string) {
  await this.app.tap(id);
});

When('把面板列表滚动到 {string}', async function (this: QuiescoWorld, id: string) {
  await this.app.scrollTo('sheet-list', id);
});

When('在面板列表上向上滑动', async function (this: QuiescoWorld) {
  await this.app.swipe('sheet-list', Direction.up);
});

Then('结果是 {string}', async function (this: QuiescoWorld, value: string) {
  await this.app.expectText('sheet-result', value);
});

Then('点 {string} 会报被遮挡', async function (this: QuiescoWorld, id: string) {
  await assert.rejects(this.app.tap(id, { timeoutMs: 3000 }), fails('ELEMENT_OBSCURED'));
  await this.app.expectText('sheet-result', '');
});

Then('点菜单 {string} 会报被遮挡', async function (this: QuiescoWorld, entry: string) {
  await assert.rejects(this.app.tap(`sheet-menu-${entry}`, { timeoutMs: 3000 }), fails('ELEMENT_OBSCURED'));
  await this.app.expectText('sheet-menu-picked', '');
});

// A finger dragged over the sheet scrolls nothing. Without real touches (js mode, web) there is nothing to
// scroll either: the scroll view of the screen is behind the Modal, so the action is refused.
When('试着在 {string} 上向下滚动', async function (this: QuiescoWorld, id: string) {
  await this.app.scroll(id, Direction.down, { timeoutMs: 3000 }).catch(fails('ACTION_NOT_SUPPORTED'));
});

// iOS and Android do not present a Modal whose host is not laid out (`display: none` above it); on the web
// the Modal is rendered into the page's body, where that style does not reach it.
Then('display none 里的面板在原生上看不到，在 Web 上看得到', async function (this: QuiescoWorld) {
  if (this.platform === Platform.web) {
    await this.app.expectVisible('gone-ok');
    return;
  }
  await this.app.expectNotVisible('gone-ok');
  await this.app.expectVisible('sheet-open');
});
