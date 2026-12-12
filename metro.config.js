// Bundle on-device ML models (.tflite) as assets, so they ship with the app and with OTA updates.
const { getDefaultConfig } = require('expo/metro-config');
const config = getDefaultConfig(__dirname);
config.resolver.assetExts.push('tflite');
module.exports = config;
