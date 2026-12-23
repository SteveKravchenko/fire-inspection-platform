const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
// The browser build runs SQLite as WebAssembly. It is used for tests and demos.
config.resolver.assetExts.push('wasm');
module.exports = config;
