const path = require('node:path');

const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');
const { withQuiesco } = require('@quiesco/agent/metro');

// This example lives in Quiesco's repository and uses its packages from there (../../packages), so Metro
// watches the whole repository. An app of your own needs only the withQuiesco() line.
const repository = path.resolve(__dirname, '../..');

// withQuiesco: the real agent when EXPO_PUBLIC_QUIESCO=1, a no-op stub otherwise.
module.exports = withQuiesco(mergeConfig(getDefaultConfig(__dirname), { watchFolders: [repository] }));
