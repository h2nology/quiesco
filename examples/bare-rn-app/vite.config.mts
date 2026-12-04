// The web build of the app: Vite + react-native-web. quiescoAgent() does what withQuiesco() does in
// metro.config.js: the agent in builds with EXPO_PUBLIC_QUIESCO=1, a no-op stub in every other build.
import { quiescoAgent } from '@quiesco/agent/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [quiescoAgent()],
  resolve: {
    alias: [{ find: /^react-native$/, replacement: 'react-native-web' }],
    extensions: ['.web.tsx', '.web.ts', '.web.jsx', '.web.js', '.mjs', '.js', '.mts', '.ts', '.jsx', '.tsx', '.json'],
  },
});
