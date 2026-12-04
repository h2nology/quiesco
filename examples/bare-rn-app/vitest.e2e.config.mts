// `pnpm test:e2e:ios` / `pnpm test:e2e:android` (quiesco test --config vitest.e2e.config.mts).
import { quiesco, quiescoPlugin } from '@quiesco/vitest/config';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [quiescoPlugin()],
  test: {
    ...quiesco(),
    include: ['e2e/**/*.test.ts'],
  },
});
