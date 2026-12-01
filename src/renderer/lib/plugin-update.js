// plugin-update.js — whether the marketplace has an update for an installed
// plug-in that this app can run.
//
// The Plug-Ins page's update mark and the settings dialog's Update button
// both read this. A newer version that needs a newer app (its
// minAppVersion.desktop is above this app's) is not offered: main refuses to
// download it, so the button could only fail. The dialog says which Parachord
// it needs instead. Versions compare as numbers, so 1.10.0 is newer than
// 1.9.0. The floor rule is main-process/plugin-compat.js's, the one main
// applies before a download.
//
// Pure: loads under plain Node.

const { compareVersions, pluginCompatibility } = require('../../../main-process/plugin-compat');

// entry: the plug-in's marketplace-manifest.json entry ({ version,
// minAppVersion }), or null. installedVersion: the running copy's version.
// appVersion: this app's version, or null while it's unknown.
// Returns { available: true, version } for an update to offer;
// { available: false, version, requires } when a newer version needs a newer
// app; otherwise { available: false }.
function pluginUpdate(entry, installedVersion, appVersion) {
  if (!entry || !entry.version || !installedVersion) return { available: false };
  if (compareVersions(entry.version, installedVersion) <= 0) return { available: false };
  const compat = pluginCompatibility(entry, appVersion, 'desktop');
  if (!compat.ok) return { available: false, version: entry.version, requires: compat.requires };
  return { available: true, version: entry.version };
}

module.exports = { pluginUpdate };
