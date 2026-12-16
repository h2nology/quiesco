// Whether a text shows all of its characters: `getTree({ include: ['truncated'] })` on the page of texts
// that fit their box and texts that do not (src/app/text-fit.tsx).
import type { TreeNode } from '@quiesco/core';
import { describe, test } from '@quiesco/vitest';
import { expect } from 'vitest';

/** `truncated` of every node with a testID. */
function byTestID(root: TreeNode | null, field: 'truncated' | 'overflows' = 'truncated'): Record<string, boolean | undefined> {
  const out: Record<string, boolean | undefined> = {};
  const visit = (n: TreeNode): void => {
    if (n.testID !== undefined) out[n.testID] = n[field];
    n.children.forEach(visit);
  };
  if (root !== null) visit(root);
  return out;
}

describe('文字是否被截断', () => {
  test('getTree 的 truncated：放得下、放不下、无法判断', async ({ app }) => {
    await app.backdoor('openTextFit');
    await app.expectVisible('fit-one');
    const tree = await app.getTree({ include: ['truncated'] });
    const cut = byTestID(tree);

    for (const id of ['fit-one', 'fit-two', 'fit-wrap', 'fit-emoji', 'fit-inline-view']) expect(cut[id], id).toBe(false);
    for (const id of ['cut-tail', 'cut-two', 'cut-head', 'cut-clip', 'cut-nested', 'cut-box']) expect(cut[id], id).toBe(true);
    // 嵌套的文字由外层回答；不是文字的节点、输入框没有这个字段
    for (const id of ['cut-nested-inner', 'text-fit', 'fit-input']) expect(cut[id], id).toBeUndefined();
    // 高度固定、没有 overflow: hidden 的文字：iOS 和 Android 在框的边上把它截掉；Web 把它画到框外面
    expect(cut['over-box'], 'over-box').toBe(app.platform !== 'web');
    const over = byTestID(tree, 'overflows');
    expect(Object.entries(over).filter(([, v]) => v === true).map(([id]) => id)).toEqual(app.platform === 'web' ? ['over-box'] : []);
    // 各平台答不了的文字没有这个字段，而不是答错
    expect(cut['cut-middle'], 'cut-middle').toBe(app.platform === 'android' ? undefined : true);
    if (app.platform !== 'web') expect(cut['shrink'], 'shrink').toBe(app.platform === 'ios' ? undefined : false);
  });

  test('不要求时，元素树里没有这个字段', async ({ app }) => {
    await app.backdoor('openTextFit');
    await app.expectVisible('fit-one');
    expect(Object.values(byTestID(await app.getTree())).every((v) => v === undefined)).toBe(true);
  });
});
