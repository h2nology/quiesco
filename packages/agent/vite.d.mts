export interface QuiescoAgentOptions {
  /** Whether this is an e2e build. Default: `EXPO_PUBLIC_QUIESCO=1`. */
  enabled?: boolean;
  env?: NodeJS.ProcessEnv;
}

/**
 * Vite plugin: puts the agent into e2e builds (`EXPO_PUBLIC_QUIESCO=1`) and a no-op stub into every other
 * build, as `withQuiesco()` does for Metro.
 */
export function quiescoAgent(options?: QuiescoAgentOptions): {
  name: string;
  enforce: 'pre';
  config(config: { root?: string }, when: { command: string }): Record<string, unknown>;
  resolveId(source: string, importer: string | undefined): string | null;
};
