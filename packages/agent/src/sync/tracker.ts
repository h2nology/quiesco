/** Idle tracker contract (requirements.md §6.2). */
export interface IdleTracker {
  readonly name: string;
  isIdle(): boolean;
  /** Human-readable reasons, e.g. `GET https://api.example.com/todos (1200ms)`. Empty when idle. */
  describeBusy(): string[];
  install(): void;
  uninstall(): void;
  /** Optional: called when a waitForIdle starts / ends (frame-stable only samples while waiting). */
  beginWait?(): void;
  /** `timedOut`: the wait ended in a SYNC_TIMEOUT (issue #110). */
  endWait?(timedOut?: boolean): void;
  /**
   * Optional: for a tracker that only samples while waiting, its busy reasons when the latest wait ended
   * busy, or timed out after it had been busy (issue #110).
   */
  describeLastWait?(): string[];
  /**
   * Optional: what it saw going on between `from` and `to` (ms since the epoch), for the record of how a
   * wait ended (issue #107: the native calls that started or settled during the wait). Times relative to `from`.
   */
  describeActivity?(from: number, to: number): string[];
}

/** Timer functions the agent uses for its own scheduling. They must NOT be the tracked ones. */
export interface Clock {
  setTimeout(cb: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
  now(): number;
  /**
   * Optional: run `cb` in a later macrotask, as soon as possible. Default: `setTimeout(cb, 0)`, which on
   * Android waits for the frame after next (a timer made from JS is due only at a frame that starts after
   * it was made, about 33 ms).
   */
  nextTask?(cb: () => void): void;
}

type AnyFn = (...args: never[]) => unknown;

/** Replace `obj[key]` and return a function that restores it (only if nobody replaced it since). */
export function patch<T extends object, K extends keyof T>(obj: T, key: K, make: (original: T[K]) => T[K]): () => void {
  const original = obj[key];
  const replacement = make(original);
  obj[key] = replacement;
  return () => {
    if (obj[key] === replacement) obj[key] = original;
  };
}

export function isFunction(v: unknown): v is AnyFn {
  return typeof v === 'function';
}

/**
 * Real timers captured when this module is first evaluated, i.e. before any tracker patches the
 * globals (the agent is the first import of the app entry).
 */
const g = globalThis as unknown as {
  setTimeout: (cb: () => void, ms: number) => unknown;
  clearTimeout: (id: unknown) => void;
};
const realSetTimeout = g.setTimeout;
const realClearTimeout = g.clearTimeout;
/**
 * React Native's runtime scheduler (new architecture), the one React schedules its work with. A task given
 * to it runs on the JS thread right after the current task (a whole batch of due timers is one task), with
 * the microtasks drained in between, and is not bound to frames.
 */
interface RuntimeScheduler {
  unstable_scheduleCallback(priority: number, cb: () => void): unknown;
}
const NORMAL_PRIORITY = 3;
function runtimeScheduler(): RuntimeScheduler | undefined {
  const s = (globalThis as { nativeRuntimeScheduler?: Partial<RuntimeScheduler> }).nativeRuntimeScheduler;
  return typeof s?.unstable_scheduleCallback === 'function' ? (s as RuntimeScheduler) : undefined;
}

export const realClock: Clock = {
  setTimeout: (cb, ms) => realSetTimeout.call(globalThis, cb, ms),
  clearTimeout: (id) => realClearTimeout.call(globalThis, id),
  now: () => Date.now(),
  nextTask: (cb) => {
    const scheduler = runtimeScheduler();
    if (scheduler === undefined) realSetTimeout.call(globalThis, cb, 0);
    else scheduler.unstable_scheduleCallback(NORMAL_PRIORITY, cb);
  },
};
