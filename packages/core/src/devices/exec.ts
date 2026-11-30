import { execFile, spawn } from 'node:child_process';

export interface ExecResult {
  stdout: Buffer;
  stderr: string;
}

/** Run a command; rejects on non-zero exit. Injected in tests. */
export type Exec = (file: string, args: readonly string[], options?: { timeoutMs?: number }) => Promise<ExecResult>;

/** How long a command may run when the caller sets no timeout. */
export const DEFAULT_EXEC_TIMEOUT_MS = 120_000;

/**
 * The message of a failed command. One that ran out of time was killed by execFile (`killed`), usually
 * without printing anything: say so and how long it had, instead of a bare "Command failed".
 */
export function execFailure(file: string, args: readonly string[], err: { message: string; killed?: boolean }, stderr: string, timeoutMs: number): string {
  const command = `${file} ${args.join(' ')}`;
  const output = stderr.trim();
  if (err.killed === true) return `${command} did not finish within ${timeoutMs}ms and was stopped (is the device responding?)${output !== '' ? `: ${output}` : ''}`;
  return `${command} failed: ${output || err.message}`;
}

export const execCommand: Exec = (file, args, options = {}) =>
  new Promise((resolve, reject) => {
    const timeoutMs = options.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS;
    execFile(file, args, { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs }, (err, stdout, stderr) => {
      if (err !== null) {
        reject(new Error(execFailure(file, args, err, stderr.toString(), timeoutMs)));
        return;
      }
      resolve({ stdout, stderr: stderr.toString() });
    });
  });

/** Start a long-running process detached from ours (the emulator). */
export type Spawn = (file: string, args: readonly string[]) => void;

export const spawnDetached: Spawn = (file, args) => {
  const child = spawn(file, args, { detached: true, stdio: 'ignore' });
  child.unref();
};

/** Single-quote for the device-side `sh` (`adb shell` joins its arguments into one shell command). */
export function shq(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}
