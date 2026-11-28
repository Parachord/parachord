// src/renderer/lib/sync-setup-defaults.js: the sync setup dialog's defaults,
// from the provider's declared `playlistRules` (sync-providers/, passed on by
// sync:get-providers) instead of `providerId === 'listenbrainz'` (#1518 step 3).
//
//   createNeedsOptIn     the dialog offers "Push my Parachord playlists to
//                        <service>", off by default (no flood of private
//                        playlists on a service that keeps everything you send)
//   importsAllPlaylists  the service imports every playlist unless excluded:
//                        the playlist step pre-ticks all but the excluded ones,
//                        and unticking one excludes it (suppressSync)
// ListenBrainz declares both; Spotify and Apple Music neither. Pure.

const rulesOf = (provider) => (provider && provider.playlistRules) || {};

// Whether the dialog offers "Push my Parachord playlists to <service>".
function offersPushLocalPlaylists(provider) {
  return !!rulesOf(provider).createNeedsOptIn;
}

// The saved choice, else on unless creates need the opt-in.
function pushLocalPlaylistsDefault(provider, existingSettings) {
  const saved = existingSettings && existingSettings.pushLocalPlaylists;
  return typeof saved === 'boolean' ? saved : !rulesOf(provider).createNeedsOptIn;
}

// Whether the playlist selection is an exclude list.
function selectionExcludes(provider) {
  return !!rulesOf(provider).importsAllPlaylists;
}

// Every fetched playlist's id but the excluded (suppressed) ones.
function preselectAllBut(playlists, suppressedIds) {
  const supp = new Set(suppressedIds || []);
  return (playlists || []).map(p => p && p.externalId).filter(id => id && !supp.has(id));
}

// Every fetched playlist's id the person left unticked.
function uncheckedIds(playlists, selectedIds) {
  const checked = new Set(selectedIds || []);
  return (playlists || []).map(p => p && p.externalId).filter(id => id && !checked.has(id));
}

module.exports = { offersPushLocalPlaylists, pushLocalPlaylistsDefault, selectionExcludes, preselectAllBut, uncheckedIds };
