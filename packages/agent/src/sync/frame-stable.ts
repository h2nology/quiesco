/**
 * Frame-stable tracker (requirements.md §6.2-5): the element tree's structure snapshot (type, testID,
 * text, rounded rect of every host node) is unchanged for N consecutive frames (default 2). Catches
 * UI-thread animations (e.g. Reanimated) that are invisible to the JS-side trackers.
 *
 * Sampling runs only while a waitForIdle is in progress (beginWait / endWait), so idle apps do not
 * pay for snapshotting the tree every frame. Outside a wait it reports idle.
 *
 * When the tree never settles, describeBusy() says how many frames were sampled in how long (very few
 * frames means a starved UI thread, not an animation) and which node differed between the last two
 * different frames, so a sync timeout names the element that keeps changing. It also keeps the latest
 * changes, and says when the same node keeps changing back and forth (issue #102: a FlatList adding and
 * removing a cell at the edge of its render window), which one "last change" cannot show.
 * The reasons of a wait that ended busy, or timed out while the tree kept changing (issue #110: the
 * timeout can land on a stable frame between two changes), stay available (describeLastWait) for the
 * failure evidence, which is collected after the wait.
 */
import { SyncDefaults } from '@quiesco/protocol';

import type { IdleTracker } from './tracker';

/** A frame's snapshot that can also say where a line's node is (`in #list`: its nearest ancestors with a testID). */
export interface FrameSnapshot {
  lines: readonly string[];
  where(index: number): string | undefined;
}

export interface FrameStableTrackerOptions {
  /** Structure snapshot of the current element tree, one line per host node. */
  snapshot: () => readonly string[] | FrameSnapshot;
  frames?: number;
  /** Default: `globalThis.requestAnimationFrame`. */
  requestFrame?: (cb: () => void) => unknown;
  cancelFrame?: (id: unknown) => void;
  /** Clock for the diagnostics. Default: `Date.now`. */
  now?: () => number;
  /**
   * Called in the frame that makes the tree stable (once per run of equal frames): the engine checks its
   * waits then, instead of at its next poll. React Native's timers fire with the frames, so a 16 ms poll
   * comes one to two frames later.
   */
  onStable?: () => void;
}

const MAX_LINE = 120;
/** Changes listed in "recent changes". */
const HISTORY = 6;
/** Changes kept to recognize one that keeps going back and forth. */
const WINDOW = 20;
/** Times each way the same node must change back and forth before it is reported (issue #102). */
const BACK_AND_FORTH = 2;

interface Change {
  /** ms since the wait began. */
  at: number;
  before: number;
  after: number;
  index: number;
  /** The first differing node before and after (clipped). */
  from: string;
  to: string;
  /** Where that node is (`in #list`), when the snapshot can say. */
  where?: string;
}

function firstDifference(a: readonly string[], b: readonly string[]): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

function sameLines(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

const isLines = (snapshot: readonly string[] | FrameSnapshot): snapshot is readonly string[] => Array.isArray(snapshot);

const clip = (line: string | undefined): string =>
  line === undefined ? '(none)' : line.length > MAX_LINE ? `${line.slice(0, MAX_LINE - 1)}…` : line;

/**
 * Where two snapshots first differ, as a short human-readable line. `where` (`in #list`) names the
 * ancestors of that node: a line alone (`RCTView @10,20 30x40`) does not say which element it is.
 */
export function describeChange(before: readonly string[], after: readonly string[], where?: string): string {
  const i = firstDifference(before, after);
  const count = before.length === after.length ? '' : `node count ${before.length} → ${after.length}; `;
  return `${count}first difference at node ${i}${where === undefined ? '' : ` ${where}`}: ${clip(before[i])} → ${clip(after[i])}`;
}

export class FrameStableTracker implements IdleTracker {
  readonly name = 'frame-stable';
  private frames: number;
  private waiting = 0;
  private frameId: unknown = null;
  private last: readonly string[] | null = null;
  /** The snapshot before the most recent change (for describeBusy), and where the node that changed is. */
  private beforeChange: readonly string[] | null = null;
  private changeWhere: string | undefined;
  /** Consecutive sampled frames with the same snapshot, including the first. */
  private same = 0;
  private sampled = 0;
  private startedAt = 0;
  private changes = 0;
  /** The latest changes, oldest first (at most WINDOW). */
  private recent: Change[] = [];
  private lastWait: string[] = [];

  constructor(private readonly options: FrameStableTrackerOptions) {
    this.frames = Math.max(1, options.frames ?? SyncDefaults.stableFrames);
  }

  setFrames(frames: number): void {
    this.frames = Math.max(1, frames);
  }

  isIdle(): boolean {
    return this.waiting === 0 || this.same >= this.frames;
  }

  describeBusy(): string[] {
    return this.isIdle() ? [] : this.describe();
  }

  /**
   * What describeBusy() said when the latest wait for idle ended while the tree was still changing, or
   * timed out after it changed (issue #110).
   */
  describeLastWait(): string[] {
    return this.lastWait;
  }

  private describe(): string[] {
    if (this.sampled === 0) return ['no frame rendered yet (is the app in the foreground?)'];
    const elapsed = this.now() - this.startedAt;
    const head =
      this.same >= this.frames
        ? `element tree changed ${this.changes} times, stable for ${this.same}/${this.frames} frames when the wait ended`
        : `element tree changing: stable for ${this.same}/${this.frames} frames`;
    const lines = [`${head} (${this.sampled} frames sampled in ${elapsed}ms)`];
    if (this.beforeChange === null || this.last === null) return lines;
    lines.push(`last change: ${describeChange(this.beforeChange, this.last, this.changeWhere)}`);
    const backAndForth = this.describeBackAndForth();
    if (backAndForth !== undefined) lines.push(backAndForth);
    const shown = this.recent.slice(-HISTORY).map((c) => `+${c.at}ms ${c.before === c.after ? `${c.after} nodes` : `${c.before}→${c.after} nodes`} @${c.index}`);
    lines.push(`recent changes (${this.changes} in ${elapsed}ms): ${shown.join(', ')}`);
    return lines;
  }

  /**
   * The node whose change (first difference, from → to) went back and forth most often among the latest
   * changes, both ways at least BACK_AND_FORTH times. Other parts of the tree may change in between (a
   * list rendering more rows when an item above it appears), so whole trees are not compared.
   */
  private describeBackAndForth(): string | undefined {
    const pairs = new Map<string, { forth: Change; there: number; back: number; nodes: boolean }>();
    for (const c of this.recent) {
      const there = pairs.get(`${c.from}\n${c.to}`);
      const back = there === undefined ? pairs.get(`${c.to}\n${c.from}`) : undefined;
      const pair = there ?? back ?? { forth: c, there: 0, back: 0, nodes: false };
      if (there === undefined && back === undefined) pairs.set(`${c.from}\n${c.to}`, pair);
      if (back === undefined) pair.there++;
      else pair.back++;
      pair.nodes ||= c.before !== c.after;
    }
    let best: { forth: Change; there: number; back: number; nodes: boolean } | undefined;
    for (const p of pairs.values()) {
      if (Math.min(p.there, p.back) >= BACK_AND_FORTH && (best === undefined || p.there + p.back > best.there + best.back)) best = p;
    }
    if (best === undefined) return undefined;
    const what =
      `the same change went back and forth in ${best.there + best.back} of the last ${this.recent.length} changes ` +
      `(since +${best.forth.at}ms${best.forth.where === undefined ? '' : `, ${best.forth.where}`}): ${best.forth.from} ↔ ${best.forth.to}`;
    if (!best.nodes) return `${what}: something toggles, e.g. a blinking cursor or indicator; if it is decoration, list it in sync.ignoreElements`;
    return (
      `${what}, an element added and removed: a list adding and removing an item at the edge of its render window? ` +
      'A FlatList / VirtualizedList without getItemLayout can do this when row heights differ; getItemLayout or fixed row heights usually stop it'
    );
  }

  install(): void {}

  uninstall(): void {
    this.waiting = 0;
    this.stop();
  }

  beginWait(): void {
    if (this.waiting++ > 0) return;
    this.last = null;
    this.beforeChange = null;
    this.changeWhere = undefined;
    this.same = 0;
    this.sampled = 0;
    this.startedAt = this.now();
    this.changes = 0;
    this.recent = [];
    this.schedule();
  }

  endWait(timedOut = false): void {
    if (this.waiting === 0 || --this.waiting > 0) return;
    this.lastWait = this.same < this.frames || (timedOut && this.changes > 0) ? this.describe() : [];
    this.stop();
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private schedule(): void {
    const raf = this.options.requestFrame ?? (globalThis as { requestAnimationFrame?: (cb: () => void) => unknown }).requestAnimationFrame;
    if (raf === undefined) return;
    this.frameId = raf(() => {
      this.frameId = null;
      if (this.waiting === 0) return;
      this.sample();
      this.schedule();
    });
  }

  private sample(): void {
    let snap: readonly string[];
    let where: FrameSnapshot['where'] | undefined;
    try {
      const taken = this.options.snapshot();
      if (isLines(taken)) snap = taken;
      else {
        snap = taken.lines;
        where = (i) => taken.where(i);
      }
    } catch (e) {
      snap = [`error: ${String(e)}`];
    }
    this.sampled++;
    if (this.last !== null && sameLines(snap, this.last)) {
      this.same++;
      if (this.same === this.frames) this.notifyStable();
    } else {
      if (this.last !== null) this.noteChange(this.last, snap, where);
      this.same = 1;
    }
    this.last = snap;
    // `frames` of 1: the first sample is stable already.
    if (this.same === 1 && this.frames === 1) this.notifyStable();
  }

  private notifyStable(): void {
    try {
      this.options.onStable?.();
    } catch {
      // The sampling goes on whatever the listener does.
    }
  }

  /** `where` is asked now: it answers for the frame of `after` only. */
  private noteChange(before: readonly string[], after: readonly string[], where: FrameSnapshot['where'] | undefined): void {
    const index = firstDifference(before, after);
    let at: string | undefined;
    try {
      at = where?.(index);
    } catch {
      // diagnostics only
    }
    this.beforeChange = before;
    this.changeWhere = at;
    this.changes++;
    this.recent.push({ at: this.now() - this.startedAt, before: before.length, after: after.length, index, from: clip(before[index]), to: clip(after[index]), ...(at !== undefined ? { where: at } : {}) });
    if (this.recent.length > WINDOW) this.recent.shift();
  }

  private stop(): void {
    if (this.frameId !== null) {
      const cancel = this.options.cancelFrame ?? (globalThis as { cancelAnimationFrame?: (id: unknown) => void }).cancelAnimationFrame;
      cancel?.(this.frameId);
      this.frameId = null;
    }
  }
}
