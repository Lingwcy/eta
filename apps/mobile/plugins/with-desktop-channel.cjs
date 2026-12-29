const { AndroidConfig, withAndroidManifest } = require("expo/config-plugins");

// OkHttp requires this for ws://, even though the desktop channel encrypts each frame.
module.exports = (config) =>
  withAndroidManifest(config, (config) => {
    AndroidConfig.Manifest.getMainApplicationOrThrow(config.modResults).$[
      "android:usesCleartextTraffic"
    ] = "true";
    return config;
  });
