import { ErrorCode } from '@quiesco/protocol';
import type { ErrorName as AgentErrorName, JsonRpcErrorObject, JsonValue } from '@quiesco/protocol';

/** Errors raised only on the host side. */
export type HostErrorName =
  | 'CONNECT_TIMEOUT'
  | 'AGENT_TIMEOUT'
  | 'AGENT_DISCONNECTED'
  | 'DEVICE_ERROR'
  | 'CONFIG_ERROR'
  | 'AGENT_ERROR'
  /** The app was terminated / uninstalled by the test (`app.device.*`); relaunch it first. */
  | 'APP_NOT_RUNNING'
  /** The app was sent to the background by the test; bring it to the foreground first. */
  | 'APP_IN_BACKGROUND'
  /** A web page is blocked on a JS dialog (alert / confirm / prompt); answer it with app.device.system.tap first. */
  | 'DIALOG_OPEN'
  /** The app's process died (issue #76): the message carries the crash's reason when the device kept one. */
  | 'APP_CRASHED'
  /** The agent in the app is not the version of the test host (issue #133): the app's JS is older (or newer) than the installed packages. */
  | 'VERSION_MISMATCH';

export const HostErrorName = {
  CONNECT_TIMEOUT: 'CONNECT_TIMEOUT',
  AGENT_TIMEOUT: 'AGENT_TIMEOUT',
  AGENT_DISCONNECTED: 'AGENT_DISCONNECTED',
  DEVICE_ERROR: 'DEVICE_ERROR',
  CONFIG_ERROR: 'CONFIG_ERROR',
  AGENT_ERROR: 'AGENT_ERROR',
  APP_NOT_RUNNING: 'APP_NOT_RUNNING',
  APP_IN_BACKGROUND: 'APP_IN_BACKGROUND',
  DIALOG_OPEN: 'DIALOG_OPEN',
  APP_CRASHED: 'APP_CRASHED',
  VERSION_MISMATCH: 'VERSION_MISMATCH',
} as const satisfies { [K in HostErrorName]: K };

/**
 * Every `QuiescoError.errorName`, the agent's and the host's: `e.errorName === ErrorName.APP_NOT_RUNNING`.
 * A constant as well as a type.
 */
export const ErrorName = {
  ...(Object.fromEntries(Object.keys(ErrorCode).map((n) => [n, n])) as { readonly [K in AgentErrorName]: K }),
  ...HostErrorName,
} as const;
export type ErrorName = AgentErrorName | HostErrorName;

/**
 * Every failure surfaced by @quiesco/core. Agent errors keep their protocol code and structured data
 * (requirements.md §7), so runners can show "expected / actual / elements" etc.
 */
export class QuiescoError extends Error {
  readonly errorName: ErrorName;
  readonly code: number | undefined;
  readonly data: Record<string, unknown>;

  constructor(name: ErrorName, message: string, data: Record<string, unknown> = {}, code?: number) {
    super(message);
    this.name = 'QuiescoError';
    this.errorName = name;
    this.data = data;
    this.code = code;
  }

  /** Convert a JSON-RPC error object from the agent. */
  static fromRpc(error: JsonRpcErrorObject | { code: number; message: string; data?: unknown }): QuiescoError {
    const data = (typeof error.data === 'object' && error.data !== null ? error.data : {}) as Record<string, JsonValue>;
    const name = typeof data['name'] === 'string' ? (data['name'] as ErrorName) : 'AGENT_ERROR';
    return new QuiescoError(name, error.message, data, error.code);
  }
}

/** This package's own source / build directory (frames from here are plumbing to a test author). */
const OWN_DIR = new URL('.', import.meta.url).href;
const OWN_PATH = decodeURIComponent(new URL('.', import.meta.url).pathname);

/** A stack frame that tells a test author nothing: Quiesco's own code, the `ws` library, Node internals. */
function isInternalFrame(frame: string): boolean {
  return frame.includes(OWN_DIR) || frame.includes(OWN_PATH) || /[\\/]node_modules[\\/](?:\.pnpm[\\/][^\\/]+[\\/]node_modules[\\/])?ws[\\/]/.test(frame) || /\((?:node:|internal\/)|at (?:node:|internal\/)/.test(frame);
}

/**
 * The stack of the caller, taken where a driver call starts (issue #32). Errors that arrive later (an RPC
 * error response, a timeout, an app error) are created on a WebSocket / timer callback, whose stack
 * has only the transport's frames; {@link withCallSite} gives them this one instead.
 */
export function captureCallSite(): Error {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 50;
  try {
    return new Error('call site');
  } finally {
    Error.stackTraceLimit = limit;
  }
}

/**
 * Point `error`'s stack at the code that made the call: the frames of `site` without Quiesco's own,
 * `ws`'s and Node's. Keeps the error's stack when nothing would be left (e.g. a call made by Quiesco itself).
 */
export function withCallSite<E extends Error>(error: E, site: Error): E {
  const frames = (site.stack ?? '').split('\n').filter((l) => /^\s+at /.test(l) && !isInternalFrame(l));
  if (frames.length === 0) return error;
  Object.defineProperty(error, 'stack', { value: `${error.name}: ${error.message}\n${frames.join('\n')}`, writable: true, configurable: true });
  return error;
}
