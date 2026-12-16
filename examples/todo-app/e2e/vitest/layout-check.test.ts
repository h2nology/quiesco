// What a layout check reads from the app: `getTree({ include })` (colors and font size, what takes a
// press, what is clipped or covered, the focused input) and `getWindowInfo()` (safe area, keyboard), on
// the page made for it (src/app/layout-check.tsx).
import type { TreeNode } from '@quiesco/core';
import { describe, test } from '@quiesco/vitest';
import { expect } from 'vitest';

function byTestID(root: TreeNode | null): Record<string, TreeNode> {
  const out: Record<string, TreeNode> = {};
  const visit = (n: TreeNode): void => {
    if (n.testID !== undefined) out[n.testID] = n;
    n.children.forEach(visit);
  };
  if (root !== null) visit(root);
  return out;
}

describe('布局检查用的数据', () => {
  test('getTree：样式、可点击、可见比例与遮挡', async ({ app }) => {
    await app.backdoor('openLayoutCheck');
    await app.expectVisible('lc-title');
    const n = byTestID(await app.getTree({ include: ['style', 'clickable', 'visibility'] }));

    // 样式：原生端是写在样式里的值，Web 端是计算后的值
    const web = app.platform === 'web';
    expect(n['lc-title']?.style).toEqual(web ? { color: 'rgb(17, 24, 39)', fontSize: 24 } : { color: '#111827', fontSize: 24 });
    // 嵌套的文字没有写字号，取外层的
    expect(n['lc-title-accent']?.style).toEqual(web ? { color: 'rgb(220, 38, 38)', fontSize: 24 } : { color: '#dc2626', fontSize: 24 });
    expect(n['lc-button']?.style?.backgroundColor).toBe(web ? 'rgb(37, 99, 235)' : '#2563eb');

    // 可点击：启用的按钮；按钮里的文字、停用的按钮不是
    expect(n['lc-button']?.clickable).toBe(true);
    expect(n['lc-small']?.clickable).toBe(true);
    expect(n['lc-button-text']?.clickable).toBeUndefined();
    expect(n['lc-disabled']?.clickable).toBeUndefined();
    // 24 × 24 的小按钮，hitSlop 让它的点击区域成为 44 × 44
    expect(n['lc-small']?.rect).toMatchObject({ width: 24, height: 24 });
    expect(n['lc-small']?.hitRect).toMatchObject({ width: 44, height: 44 });
    expect(n['lc-button']?.hitRect).toBeUndefined();

    // 可见比例：被裁掉一半；遮挡：徽标盖在横幅中间
    expect(n['lc-clipped']?.visibleRatio).toBe(0.5);
    expect(n['lc-title']?.visibleRatio).toBe(1);
    expect(n['lc-banner']?.obscured).toBe(true);
    for (const id of ['lc-badge', 'lc-note', 'lc-button', 'lc-title', 'layout-check']) expect(n[id]?.obscured, id).toBeUndefined();
  });

  test('getWindowInfo：窗口、安全区域、键盘', async ({ app }) => {
    await app.backdoor('openLayoutCheck');
    await app.expectVisible('lc-input');
    const before = await app.getWindowInfo();
    expect(before.width).toBeGreaterThan(300);
    expect(before.height).toBeGreaterThan(before.width);
    expect(before.keyboard).toBeNull();
    // 手机顶部有状态栏；浏览器页面没有
    expect(before.safeArea?.top ?? -1).toBeGreaterThanOrEqual(app.platform === 'web' ? 0 : 20);

    await app.tap('lc-input');
    let tree = byTestID(await app.getTree({ include: ['focused'] }));
    // 焦点在点击之后才到：轮询
    await expect.poll(async () => (tree = byTestID(await app.getTree({ include: ['focused'] })))['lc-input']?.focused, { timeout: 5000 }).toBe(true);
    if (app.platform === 'web') return;

    // 键盘在获得焦点后才滑上来，Quiesco 不等它：轮询到它出现为止
    await expect.poll(async () => (await app.getWindowInfo()).keyboard, { timeout: 5000 }).not.toBeNull();
    // 再等它停下来
    let after = await app.getWindowInfo();
    await expect.poll(async () => { const prev = after; after = await app.getWindowInfo(); return after.keyboard?.y === prev.keyboard?.y; }, { timeout: 5000, interval: 300 }).toBe(true);
    // 键盘和窗口一样宽，底边贴着窗口底边（Android：贴着导航栏上沿）
    expect(after.keyboard?.width).toBeCloseTo(after.width, 0);
    const bottom = (after.keyboard?.y ?? 0) + (after.keyboard?.height ?? 0);
    expect(bottom).toBeLessThanOrEqual(after.height + 0.5);
    expect(bottom).toBeGreaterThanOrEqual(after.height - (after.safeArea?.bottom ?? 0) - 0.5);
    expect(after.keyboard?.height).toBeGreaterThan(150);
    // 输入框在键盘上方
    const input = tree['lc-input']?.rect;
    expect((input?.y ?? 0) + (input?.height ?? 0)).toBeLessThanOrEqual(after.keyboard?.y ?? 0);
  });
});
