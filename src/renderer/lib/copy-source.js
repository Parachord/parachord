// src/renderer/lib/copy-source.js: what a copy of a link-imported playlist
// names as its source (parachord#1710).
//
// A copy Parachord creates on a service carries "Synced by Parachord from
// <Service> · <link>" in its description (sync-engine/playlist-copies.js,
// #1707), so another client can tell it's a copy. Main builds that from the
// sync providers, which covers a playlist pulled from Spotify, Apple Music or
// ListenBrainz. A playlist imported from a plug-in's link (a Plex or Subsonic
// playlist from the plug-in's settings, or any link a plug-in routes) has no
// source there, and main has no plug-in registry, so the app names it: the
// plug-in's manifest name (pluginName, never a per-service branch) and the
// link it was imported from when that's a web link. Subsonic's
// `subsonic:playlist:<id>` isn't one, so its copies are named only.
//
// Sent with the create and the push; main uses it only for a playlist with no
// sync-provider source. Loads under plain Node.

const { pluginName, importSourcePluginId } = require('./plugin-names');

/**
 * @param {object|null|undefined} playlist - the local playlist record
 * @returns {{ serviceName: string, link: string|null }|null}
 */
function copySourceFor(playlist) {
  if (!playlist || typeof playlist.sourceUrl !== 'string' || !playlist.sourceUrl.trim()) return null;
  const pluginId = importSourcePluginId(playlist.source);
  if (!pluginId) return null;
  const url = playlist.sourceUrl.trim();
  return {
    serviceName: pluginName(pluginId),
    link: /^https?:\/\/\S+$/i.test(url) ? url : null,
  };
}

module.exports = { copySourceFor };
