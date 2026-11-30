import { afterEach, describe, expect, it } from 'vitest';

import { addEvidence, beforeTest, fullName, quiesco, tagLevelsOf, vitestWorker } from '../src/index';

describe('tagLevelsOf', () => {
  it('groups title tags and own { tags } by level, outermost first', () => {
    const outer = { name: 'todos @native', tags: ['@smoke'] };
    const inner = { name: 'editing', tags: ['@smoke', '@slow'], suite: outer };
    const test = { name: 'renames a todo @android', tags: ['@smoke', '@slow', '@web'], suite: inner };
    expect(tagLevelsOf(test)).toEqual([['@native', '@smoke'], ['@slow'], ['@android', '@web']]);
    expect(fullName(test)).toBe('todos @native > editing > renames a todo @android');
  });

  it('handles a top-level test without tags', () => {
    expect(tagLevelsOf({ name: 'plain' })).toEqual([[]]);
  });
});

describe('addEvidence', () => {
  it('adds the evidence files to the first error message and stack', () => {
    const task = { name: 't', result: { state: 'fail', errors: [{ message: 'boom', stack: 'Error: boom\n    at x' }] } };
    addEvidence(task, ['/a/failure.png', '/a/element-tree.json']);
    expect(task.result.errors[0]?.message).toBe('boom\n\nQuiesco evidence:\n  /a/failure.png\n  /a/element-tree.json');
    expect(task.result.errors[0]?.stack).toContain('Error: boom\n\nQuiesco evidence:\n  /a/failure.png');
  });

  it('leaves a task without errors or files alone', () => {
    const task = { name: 't', result: { state: 'fail', errors: [{ message: 'boom' }] } };
    addEvidence(task, []);
    expect(task.result.errors[0]?.message).toBe('boom');
    expect(() => addEvidence({ name: 't' }, ['/x'])).not.toThrow();
  });
});

describe('quiesco()', () => {
  it('runs files one at a time in one worker and declares the platform and browser tags', () => {
    const c = quiesco({ tags: { web: '@browser' }, extraTags: ['@smoke'] });
    expect(c).toMatchObject({ pool: 'forks', isolate: false, fileParallelism: false, maxWorkers: 1, testTimeout: 300_000 });
    expect(c.tags.map((t) => t.name)).toEqual(['@ios', '@android', '@browser', '@native', '@chromium', '@firefox', '@webkit', '@hard-reset', '@smoke']);
  });

  it('runs files in parallel on `workers` devices (Phase 6.12)', () => {
    expect(quiesco({ workers: 3 })).toMatchObject({ isolate: false, fileParallelism: true, maxWorkers: 3 });
    expect(quiesco({ workers: 0 })).toMatchObject({ fileParallelism: false, maxWorkers: 1 });
  });
});

describe('vitestWorker', () => {
  const g = globalThis as { __vitest_worker__?: { config?: { maxWorkers?: number; fileParallelism?: boolean } } };
  const saved = g.__vitest_worker__;
  afterEach(() => {
    g.__vitest_worker__ = saved;
  });

  it('numbers workers from VITEST_POOL_ID; serial runs are worker 0 of 1', () => {
    expect(vitestWorker({ VITEST_POOL_ID: '2' }, { maxWorkers: 3, fileParallelism: true })).toEqual({ index: 1, count: 3 });
    expect(vitestWorker({ VITEST_POOL_ID: '2' }, { maxWorkers: 3, fileParallelism: false })).toEqual({ index: 0, count: 1 });
    expect(vitestWorker({ VITEST_POOL_ID: '1' }, { maxWorkers: 1 })).toEqual({ index: 0, count: 1 });
    expect(vitestWorker({}, {})).toEqual({ index: 0, count: 1 });
    g.__vitest_worker__ = { config: { maxWorkers: 2, fileParallelism: true } };
    expect(vitestWorker({ VITEST_POOL_ID: '2' })).toEqual({ index: 1, count: 2 });
  });
});

describe('beforeTest', () => {
  const task = { name: 'adds a todo @ios', suite: { name: 'todos' } };

  it('returns what Lifecycle.before returns and does not end a test that started', async () => {
    const calls: string[] = [];
    const lifecycle = {
      before: async () => (calls.push('before'), 'skipped' as const),
      after: async () => (calls.push('after'), { attachments: [], files: [] }),
    };
    expect(await beforeTest(lifecycle, task)).toBe('skipped');
    expect(calls).toEqual(['before']);
  });

  it('ends the test when the reset fails: evidence on the error, the failure passed on for bailOnRepeatedFailure', async () => {
    const failure = new Error('Soft reset failed at remount');
    const results: unknown[] = [];
    const sent: (readonly string[])[] = [];
    const lifecycle = {
      before: async () => Promise.reject(failure),
      after: async (r: unknown) => (results.push(r), { attachments: [], files: ['/a/failure.png'] }),
    };
    await expect(beforeTest(lifecycle, task, (f) => sent.push(f))).rejects.toBe(failure);
    expect(results).toEqual([{ tags: ['@ios'], failed: true, error: failure }]);
    expect(failure.message).toBe('Soft reset failed at remount\n\nQuiesco evidence:\n  /a/failure.png');
    expect(sent).toEqual([['/a/failure.png']]);
  });

  it('still fails with the reset error when collecting the evidence fails', async () => {
    const failure = new Error('CONNECT_TIMEOUT');
    const lifecycle = { before: async () => Promise.reject(failure), after: async () => Promise.reject(new Error('no device')) };
    await expect(beforeTest(lifecycle, task)).rejects.toBe(failure);
    expect(failure.message).toBe('CONNECT_TIMEOUT');
  });
});
