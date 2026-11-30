// src/renderer/lib/playlist-mirrors.js: the remote copies of a playlist (its
// source and push mirrors) that deleting it could clean up, and the names
// shown for them. Pure; app.js's delete flow and the delete dialog share it.

const PROVIDER_LABEL = { spotify: 'Spotify', applemusic: 'Apple Music', listenbrainz: 'ListenBrainz' };

// Returns [{ providerId, externalId, role }], role 'source' or 'mirror'.
function getPlaylistMirrorTargets(playlist) {
  if (!playlist) return [];
  const out = [];
  if (playlist.syncedFrom?.resolver && playlist.syncedFrom?.externalId) {
    out.push({ providerId: playlist.syncedFrom.resolver, externalId: playlist.syncedFrom.externalId, role: 'source' });
  }
  for (const [pid, info] of Object.entries(playlist.syncedTo || {})) {
    if (info?.externalId) out.push({ providerId: pid, externalId: info.externalId, role: 'mirror' });
  }
  return out;
}

// The services a playlist pushes to, for the playlist page's "where it syncs"
// badges (#1640): its syncedTo providers, except the one it's pulled from,
// whose "Source: X" line already says it (a source that's also pushed back to
// is the source, not a mirror). A pulled playlist with mirrors used to show no
// badge at all. Mobile's rule: PlaylistOrigin.pushMirrors.
function pushMirrors(playlist) {
  if (!playlist || !playlist.syncedTo) return [];
  const source = playlist.syncedFrom && playlist.syncedFrom.resolver;
  return Object.keys(playlist.syncedTo).filter((pid) => pid !== source && playlist.syncedTo[pid]);
}

// Every remote a playlist has, for deleting it here: its source, its mirrors,
// and any durable link (sync_playlist_links) that syncedTo lost, each once.
// Stop syncing suppresses them all. Suppressing only the source let a mirror
// come back: ListenBrainz's sync imports every playlist you have there, and a
// mirror whose playlist is gone has nothing left to match, so it came in as a
// new playlist on the next sync.
function stopSyncingTargets(playlist, links) {
  if (!playlist) return [];
  const seen = new Set();
  const out = [];
  const add = (providerId, externalId) => {
    if (!providerId || externalId === undefined || externalId === null || externalId === '') return;
    const key = `${providerId}\u0000${externalId}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ providerId, externalId: String(externalId) });
  };
  for (const t of getPlaylistMirrorTargets(playlist)) add(t.providerId, t.externalId);
  for (const [providerId, link] of Object.entries((links && links[playlist.id]) || {})) add(providerId, link && link.externalId);
  return out;
}

// The services whose sync selection still ticks one of `targets`, each with
// that id removed (a new settings object; the rest untouched). Suppressing a
// deleted playlist isn't enough on its own: saving a service's settings lifts
// the suppression of every ticked id (#911, so ticking brings a playlist back),
// and the Sync menu's switch saves them, so a deleted Apple Music playlist left
// ticked was imported again after the next save.
function unselectTargets(settingsByProvider, targets) {
  const changed = {};
  for (const { providerId, externalId } of targets || []) {
    const current = changed[providerId] || (settingsByProvider && settingsByProvider[providerId]);
    const ids = current && current.selectedPlaylistIds;
    if (!Array.isArray(ids) || !ids.map(String).includes(String(externalId))) continue;
    changed[providerId] = { ...current, selectedPlaylistIds: ids.filter(id => String(id) !== String(externalId)) };
  }
  return changed;
}

module.exports = { PROVIDER_LABEL, getPlaylistMirrorTargets, pushMirrors, stopSyncingTargets, unselectTargets };
