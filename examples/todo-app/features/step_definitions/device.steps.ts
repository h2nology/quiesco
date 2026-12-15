// Steps of features/device.feature (Phase 6.6: app.device device state).
import assert from 'node:assert/strict';

import { Given, Then, When } from '@cucumber/cucumber';
import { ColorScheme, NetworkState, Orientation, Permission, PermissionState } from '@quiesco/cucumber';
import type { QuiescoWorld } from '@quiesco/cucumber';

/** The page again, e.g. after the system killed the app (Android revoke) or a locale relaunch. */
async function openDevicePage(world: QuiescoWorld): Promise<void> {
  const [shown] = await world.app.query({ id: 'device' }, { sync: true });
  if (shown !== undefined) return;
  await world.app.backdoor('openDevice');
  await world.app.expectVisible('device');
}

/** Orientation when the page was first opened, before any scenario rotated the device (phone: portrait, desktop: landscape). */
let initialOrientation: string | null = null;

Given('打开设备状态页', async function (this: QuiescoWorld) {
  await this.app.backdoor('openDevice');
  await this.app.expectVisible('device');
  initialOrientation ??= (await this.app.attributes('orientation')).text;
});

When('把设备转到横屏', async function (this: QuiescoWorld) {
  await this.app.device.setOrientation(Orientation.landscape);
});

When('把设备切换到深色模式', async function (this: QuiescoWorld) {
  await this.app.device.setAppearance(ColorScheme.dark);
});

When('把系统字号设为 {float} 倍', async function (this: QuiescoWorld, scale: number) {
  await this.app.device.setFontScale(scale);
  await openDevicePage(this); // Android starts the app again
});

When('把 App 的语言设为 {string}', async function (this: QuiescoWorld, locale: string) {
  await this.app.device.setLocale(locale);
  await openDevicePage(this);
});

When('把设备位置设为北纬 {float}、东经 {float}', async function (this: QuiescoWorld, lat: number, lon: number) {
  await this.app.device.setLocation(lat, lon);
});

When('撤销 App 的定位权限', async function (this: QuiescoWorld) {
  await this.app.device.setPermission(Permission.location, PermissionState.revoke);
  await openDevicePage(this);
});

Given('定位权限尚未决定', async function (this: QuiescoWorld) {
  await this.app.device.setPermission(Permission.location, PermissionState.reset);
  await openDevicePage(this);
});

// Issue #66: the tap opens the permission dialog (the app goes to the background) and waits for idle as usual.
When('请求定位权限', async function (this: QuiescoWorld) {
  await this.app.tap('request-location');
});

When('读取位置', async function (this: QuiescoWorld) {
  await this.app.tap('read-location');
});

Then('设备状态页显示方向 {string}', async function (this: QuiescoWorld, orientation: string) {
  await this.app.expectText('orientation', orientation);
});

// The landscape layout: the state column on the left, the actions column to its right, tops aligned.
Then('设备状态页分成左右两栏', async function (this: QuiescoWorld) {
  const state = (await this.app.attributes('device-state')).rect;
  const actions = (await this.app.attributes('device-actions')).rect;
  assert.ok(state !== null && actions !== null, 'both columns are laid out');
  assert.ok(actions.x >= state.x + state.width, `actions column (x ${actions.x}) is right of the state column (ends at ${state.x + state.width})`);
  assert.ok(Math.abs(actions.y - state.y) < 1, `columns start at the same height (${state.y} / ${actions.y})`);
});

Then('设备状态页的方向与开始时相同', async function (this: QuiescoWorld) {
  assert.ok(initialOrientation !== null, 'the device page was never opened');
  await this.app.expectText('orientation', initialOrientation);
});

Then('设备状态页显示外观 {string}', async function (this: QuiescoWorld, scheme: string) {
  await this.app.expectText('color-scheme', scheme);
});

Then('设备状态页显示的字号倍数大于 {float}', async function (this: QuiescoWorld, min: number) {
  const el = await this.app.attributes('font-scale');
  assert.ok(Number(el.text) > min, `font scale ${el.text}`);
});

Then('设备状态页显示的语言是日语', async function (this: QuiescoWorld) {
  await this.app.expectText('locale', /^ja\b/);
});

Then('设备状态页显示的首选语言是 {string}', async function (this: QuiescoWorld, lang: string) {
  await this.app.expectText('preferred-language', new RegExp(`^${lang}\\b`));
});

Then('设备状态页显示位置 {string}', async function (this: QuiescoWorld, position: string) {
  await this.app.expectText('position', position);
});

When('把设备切换到离线', async function (this: QuiescoWorld) {
  await this.app.device.setNetwork(NetworkState.offline);
});

When('把设备切换到在线', async function (this: QuiescoWorld) {
  await this.app.device.setNetwork(NetworkState.online);
});

When('发送请求', async function (this: QuiescoWorld) {
  await this.app.tap('send-request');
});

Then('设备状态页显示请求结果 {string}', async function (this: QuiescoWorld, result: string) {
  await this.app.expectText('request-result', result);
});

Then('设备状态页显示网络 {string}', async function (this: QuiescoWorld, state: string) {
  await this.app.expectText('net-state', state);
});

When('把剪贴板设为 {string}', async function (this: QuiescoWorld, text: string) {
  await this.app.device.clipboard.set(text);
});

When('读取剪贴板', async function (this: QuiescoWorld) {
  await this.app.tap('read-clipboard');
});

Then('设备状态页显示剪贴板 {string}', async function (this: QuiescoWorld, text: string) {
  await this.app.expectText('clipboard-text', text);
});

When('在 App 里点击复制', async function (this: QuiescoWorld) {
  await this.app.tap('copy-text');
  await this.app.expectText('clipboard-text', '已复制'); // written (asynchronously) by then
});

Then('剪贴板内容是 {string}', async function (this: QuiescoWorld, text: string) {
  assert.equal(await this.app.device.clipboard.get(), text);
});

Given('不真的打开外部链接', async function (this: QuiescoWorld) {
  await this.app.device.setExternalUrls('block');
});

When('在 App 里点击服务条款', async function (this: QuiescoWorld) {
  await this.app.tap('open-terms');
});

When('在 App 里点击官网', async function (this: QuiescoWorld) {
  await this.app.tap('open-site');
});

When('在 App 里点击帮助', async function (this: QuiescoWorld) {
  await this.app.tap('open-help');
});

Then('设备状态页显示链接结果 {string}', async function (this: QuiescoWorld, result: string) {
  await this.app.expectText('link-result', result);
});

Then('App 依次打开过以 {string} 结尾的链接', async function (this: QuiescoWorld, end: string) {
  const urls = await this.app.device.openedUrls();
  assert.deepEqual(urls.map((u) => new URL(u).pathname), [end]);
});

Then('App 依次打开过以 {string} 和 {string} 结尾的链接', async function (this: QuiescoWorld, first: string, second: string) {
  const urls = await this.app.device.openedUrls();
  assert.deepEqual(urls.map((u) => new URL(u).pathname), [first, second]);
});

Then('App 没有打开过链接', async function (this: QuiescoWorld) {
  assert.deepEqual(await this.app.device.openedUrls(), []);
});

When('把状态栏设为 9:41、满电、信号满格', async function (this: QuiescoWorld) {
  await this.app.device.setStatusBar({ time: '9:41', batteryLevel: 100, charging: false, wifiBars: 3, cellularBars: 4 });
});

Then('截图附到报告', async function (this: QuiescoWorld) {
  const png = await this.app.device.screenshot();
  assert.ok(png.length > 0);
  this.attach(png, 'image/png');
});

// Phase 6.10: Quiesco waits for the late body of an `expo/fetch` response and for a WebSocket handshake.
// These steps read the result once, right after the action's wait for idle, without retrying: they
// fail if the network tracker let go too early.
When('通过 expo\\/fetch 读取一个响应体很慢的接口', async function (this: QuiescoWorld) {
  await this.app.tap('load-slow-body');
});

When('连接一个握手很慢的 WebSocket', async function (this: QuiescoWorld) {
  await this.app.tap('connect-socket');
});

Then('不重试，设备状态页的 {string} 立即是 {string}', async function (this: QuiescoWorld, id: string, text: string) {
  const [el] = await this.app.query({ id }, { sync: true });
  assert.equal(el?.text, text);
});
