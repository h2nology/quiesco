/* global document */
// The web entry (Vite + react-native-web). As in index.js, the agent must stay the first import; in builds
// without EXPO_PUBLIC_QUIESCO=1, vite.config.mts swaps it for a no-op stub.
import '@quiesco/agent';

import { AppRegistry } from 'react-native';

import App from './App';
import { name as appName } from './app.json';

AppRegistry.registerComponent(appName, () => App);
AppRegistry.runApplication(appName, { rootTag: document.getElementById('root') });
