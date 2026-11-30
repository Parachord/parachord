// sync-engine/playlist-twins.js: duplicate playlists, one copy from each service
// (parachord#1716).
//
// Before #1709 a copy another client made came in as a playlist of its own, and
// before #1717 a push could link a playlist's mirror to a playlist already
// imported as its own. Either way the person has two playlists here for what is
// one playlist to them. This finds those pairs; the playlist page offers to merge
// them, and nothing is merged without asking.
//
// The source rule (playlist-source-rule.js) decides which stays: per name, one
// source, and each playlist from another sync provider is its copy. A pair's
// shape says what keeping the source does to the links:
//   - 'shared-remote': the source already mirrors to the copy's remote (the
//     mirror was imported again). Its link stays.
//   - 'replaced-mirror': the source's mirror on that service was deleted, and
//     the copy is the replacement. The copy's remote becomes the mirror.
//   - 'unlinked': no link between them. The copy's remote becomes the mirror.
// A source with a live mirror elsewhere on that service is a different playlist,
// and two copies on one service are a guess, so neither is a pair.
//
// Pure, loads under plain Node.

const { playlistNameKey, pickPlaylistSource } = require('./playlist-source-rule');

/** A pair's id, the same whichever way round. */
function twinKey(a, b) {
  return [String(a), String(b)].sort().join('|');
}

const owned = (p) => p.source !== `${p.syncedFrom.resolver}-import`;

/**
 * @param {object[]} playlists - the local playlists
 * @param {object[]} providers - the sync providers (`id`, `playlistRules.sourceRank`)
 * @param {{ keptBoth?: string[] }} [options] - pairs the person chose to keep apart (twinKey)
 * @returns {Array<{ key, keepId, dropId, providerId, externalId, shape }>}
 */
function findPlaylistTwins(playlists, providers, { keptBoth = [] } = {}) {
  const byId = new Map((providers || []).filter(p => p && p.id).map(p => [p.id, p]));
  if (byId.size === 0) return [];
  const kept = new Set(keptBoth || []);

  const groups = new Map();
  for (const p of playlists || []) {
    if (!p || !p.id || !p.syncedFrom || !byId.has(p.syncedFrom.resolver) || !p.syncedFrom.externalId) continue;
    const key = playlistNameKey(p.title);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }

  const twins = [];
  for (const group of groups.values()) {
    if (new Set(group.map(p => p.syncedFrom.resolver)).size < 2) continue;
    const candidates = group.map(p => ({
      providerId: p.syncedFrom.resolver,
      externalId: String(p.syncedFrom.externalId),
      isOwnedByUser: owned(p),
      rank: byId.get(p.syncedFrom.resolver)?.playlistRules?.sourceRank,
      local: p,
    }));
    const pick = pickPlaylistSource(candidates);
    if (!pick) continue;
    const keep = pick.source.local;
    const perProvider = new Map();
    for (const c of pick.copies) {
      if (c.providerId === keep.syncedFrom.resolver) continue;
      perProvider.set(c.providerId, (perProvider.get(c.providerId) || []).concat(c.local));
    }
    for (const [providerId, copies] of perProvider) {
      if (copies.length !== 1) continue;
      const drop = copies[0];
      const externalId = String(drop.syncedFrom.externalId);
      const mirror = keep.syncedTo && keep.syncedTo[providerId];
      let shape;
      if (!mirror || !mirror.externalId) shape = 'unlinked';
      else if (String(mirror.externalId) === externalId) shape = 'shared-remote';
      else if (mirror.pendingAction === 'remote-deleted') shape = 'replaced-mirror';
      else continue;
      const key = twinKey(keep.id, drop.id);
      if (kept.has(key)) continue;
      twins.push({ key, keepId: keep.id, dropId: drop.id, providerId, externalId, shape });
    }
  }
  return twins;
}

/**
 * The playlist that stays, as Merge saves it. Songs added from the copy are an
 * edit (tracks, lastModified, locallyModified). Linking the copy's remote as
 * its mirror isn't: the mirror entry is replaced and locallyModified is set so
 * the push loop sends the tracks there, but lastModified stays, or a record
 * saved before the tracks fingerprint (where the playlist page's banner falls
 * back to "edited since the last sync") read as "You changed this playlist".
 * The same object back when nothing changes.
 *
 * @param {object} keep - the playlist that stays
 * @param {object} drop - the copy being removed
 * @param {object} twin - from findPlaylistTwins
 * @param {{ extras?: object[], now?: number }} [options] - songs to add (tracksOnlyIn)
 */
function mergedPlaylist(keep, drop, twin, { extras = [], now = Date.now() } = {}) {
  let next = keep;
  if (extras.length) {
    next = { ...next, tracks: [...(keep.tracks || []), ...extras], lastModified: now, locallyModified: true };
  }
  if (twin.shape !== 'shared-remote') {
    next = {
      ...next,
      syncedTo: {
        ...(keep.syncedTo || {}),
        [twin.providerId]: { externalId: twin.externalId, snapshotId: (drop && drop.syncedFrom && drop.syncedFrom.snapshotId) || null, syncedAt: now, unresolvedTracks: [], pendingAction: null },
      },
      locallyModified: true,
    };
  }
  return next;
}

module.exports = { findPlaylistTwins, twinKey, mergedPlaylist };
