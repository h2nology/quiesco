// Must stay the first import: installs Quiesco's React hook, scheduler patch and idle trackers before
// React Native's renderer loads. In builds without EXPO_PUBLIC_QUIESCO=1, metro.config.js swaps it for a
// no-op stub.
import '@quiesco/agent';

import { AppRegistry } from 'react-native';

import App from './App';
import { name as appName } from './app.json';

AppRegistry.registerComponent(appName, () => App);
