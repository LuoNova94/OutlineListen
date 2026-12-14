// Expo loads .env.local before evaluating this file. Keep signing in Xcode.
module.exports = ({ config }) => {
  const bundleIdentifier = process.env.OUTLINE_IOS_BUNDLE_ID || config.ios.bundleIdentifier;
  return {
    ...config,
    scheme: process.env.OUTLINE_URL_SCHEME || config.scheme,
    ios: {
      ...config.ios,
      bundleIdentifier,
      infoPlist: {
        ...config.ios.infoPlist,
        BGTaskSchedulerPermittedIdentifiers: [`${bundleIdentifier}.speech.*`],
      },
    },
    android: {
      ...config.android,
      package: process.env.OUTLINE_ANDROID_PACKAGE || config.android.package,
    },
  };
};
