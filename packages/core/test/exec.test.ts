import { describe, expect, it } from 'vitest';

import { execCommand, execFailure } from '../src/devices/exec';

describe('execFailure', () => {
  it('says when a command ran out of time, and how long it had', () => {
    expect(execFailure('adb', ['shell', 'pidof x'], { message: 'Command failed: adb shell pidof x', killed: true }, '', 120_000)).toBe(
      'adb shell pidof x did not finish within 120000ms and was stopped (is the device responding?)',
    );
  });

  it('keeps what a failed command printed, else the error message', () => {
    expect(execFailure('xcrun', ['simctl', 'boot'], { message: 'Command failed', killed: false }, 'No such device\n', 1000)).toBe('xcrun simctl boot failed: No such device');
    expect(execFailure('xcrun', ['simctl'], { message: 'spawn xcrun ENOENT' }, '', 1000)).toBe('xcrun simctl failed: spawn xcrun ENOENT');
  });
});

describe('execCommand', () => {
  it('stops a command at its timeout and reports it as one', async () => {
    await expect(execCommand(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { timeoutMs: 200 })).rejects.toThrow(/did not finish within 200ms and was stopped/);
  });
});
