import type { LogLevel } from './events.js';
import type { Matcher, TextMatch } from './matcher.js';

export const TRACKER_NAMES = ['network', 'timer', 'react', 'idle-callback', 'frame-stable', 'native', 'native-module'] as const;
export type TrackerName = (typeof TRACKER_NAMES)[number];

/**
 * Agent-side settings derived from `quiesco.config.ts` (requirements.md §6.2, §6.13).
 * Sent by the host in the `hello` result, so trackers installed at app start can be configured later.
 */
export interface AgentConfig {
  sync: {
    timeoutMs: number;
    timerThresholdMs: number;
    countIntervals: boolean;
    stableFrames: number;
    /** URL patterns ignored by the network tracker. Strings match as substrings. */
    ignoreUrls: TextMatch[];
    /**
     * Per-tracker switch; omitted trackers are enabled. `native-module` omitted: on when the build wraps
     * native modules (issue #94; agents before 0.12: off unless `true`).
     */
    trackers: Partial<Record<TrackerName, boolean>>;
    /**
     * `native-module` tracker (issue #67): how long a pending native module call counts as busy, and the
     * calls ("Module.method") that never count. Optional for older hosts.
     */
    nativeCallThresholdMs?: number;
    ignoreNativeCalls?: TextMatch[];
    /** `false`: the agent's list of calls that wait for the user is not ignored (issue #93). Default true. */
    defaultIgnoreNativeCalls?: boolean;
    /**
     * Elements (and their subtrees) left out of the frame-stable check, e.g. a decorative animation that
     * runs for minutes. Optional for older hosts.
     */
    ignoreElements?: Matcher[];
  };
  /** Minimum console level forwarded as `log` events; `off` disables forwarding. */
  logLevel: LogLevel | 'off';
  /**
   * How far fingers move before the platform's gesture recognizers activate (they measure from there):
   * pinch / rotate move this much first, so the app sees the requested scale / angle (Phase 6.4).
   * Logical units and radians. Optional for older hosts (no compensation).
   */
  gestures?: GestureSlop;
  /**
   * Simulated offline mode (Phase 6.6 `app.device.setNetwork('offline')`): the agent fails the app's new
   * fetch / XMLHttpRequest / WebSocket connections, except its own connection and the dev server. Optional
   * for older hosts (online).
   */
  network?: { offline: boolean };
  /**
   * Index of the parallel test worker this app is connected to (0 when running serially; Phase 6.12).
   * Lets e2e code pick per-worker resources, e.g. a mock backend on `3001 + workerIndex`. Optional for
   * older hosts.
   */
  workerIndex?: number;
  /**
   * React Native's LogBox in dev builds (issue #31): `clear` its logs on every soft reset, `ignore` them
   * (no toasts at all), or `keep` them. Optional for older hosts (`keep`).
   */
  logBox?: LogBoxMode;
  /**
   * `block`: the URLs the app asks the system to open are reported but not opened (config `externalUrls`).
   * Optional for older hosts (opened).
   */
  externalUrls?: { block: boolean };
}

export type LogBoxMode = 'clear' | 'ignore' | 'keep';

export interface GestureSlop {
  /** Change of the distance between two fingers before a pinch recognizer activates. */
  pinch: number;
  /** Rotation before a rotation recognizer activates, in radians. */
  rotation: number;
}
