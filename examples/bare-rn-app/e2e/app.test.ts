// A React Native app without Expo: real touches, text through the keyboard's path, the URL the app was
// opened with. On iOS and Android through @quiesco/native (a TurboModule), in the browser (the Vite +
// react-native-web build) through Playwright.
import { Platform } from '@quiesco/core';
import { describe, test } from '@quiesco/vitest';
import { expect } from 'vitest';

describe('React Native without Expo', () => {
  test('a tap is a real touch: a covered button does not get it', async ({ app }) => {
    await app.expectVisible('home');
    await app.tap('increment');
    await app.tap('increment');
    await app.expectText('count', 'Count: 2');

    await app.tap('toggle-cover');
    await app.expectVisible('cover');
    // In js mode the button's onPress would be called all the same.
    if (process.env['QUIESCO_ACTION_MODE'] !== 'js') {
      await expect(app.tap('increment')).rejects.toMatchObject({ errorName: 'ELEMENT_OBSCURED' });
      await app.expectText('count', 'Count: 2');
    }
  });

  test('typing goes through the text field', async ({ app }) => {
    await app.expectText('greeting', 'Hello!');
    await app.type('name', 'Ada');
    await app.expectText('greeting', 'Hello, Ada!');
  });

  test('scrolling to a row and tapping it', async ({ app }) => {
    await app.scrollTo('list', 'row-30');
    await app.tap('row-30');
    await app.expectText('picked', 'Picked: 30');
  });

  test('the app starts with the URL of relaunch({ url }), and gets later links', async ({ app }) => {
    await app.device.relaunch({ url: 'quiescobare://rows/7' });
    if (app.platform === Platform.web) {
      // In the browser a link is a path of the page, and opening another one loads the page again.
      await app.expectText('initial-url', /^Opened with: http:\/\/localhost:\d+\/rows\/7$/);
      return;
    }
    // React Native's own Linking.getInitialURL(): there is no expo-linking in this app.
    await app.expectText('initial-url', 'Opened with: quiescobare://rows/7');
    await app.openUrl('quiescobare://rows/9');
    await app.expectText('last-url', 'Last link: quiescobare://rows/9');
  });

  test('a launch without a URL starts with none', async ({ app }) => {
    await app.device.relaunch();
    // The browser always has one: the page's own.
    await app.expectText('initial-url', app.platform === Platform.web ? /^Opened with: http:\/\/localhost:\d+\/$/ : 'Opened with: nothing');
  });
});
