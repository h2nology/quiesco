/**
 * The part of React Native's LogBox the agent uses. In a file of its own, without platform variants: an
 * app type-checking the agent's source with `moduleSuffixes: ['.native', '']` resolves `./logbox` in
 * logbox.native.ts to logbox.native.ts itself (TS2303, a circular import alias).
 */
export interface LogBoxLike {
  clearAllLogs(): void;
  ignoreAllLogs(value?: boolean): void;
}
