// sync-engine/playlist-twins.js: duplicate playlists, one copy from each service
// (parachord#1716).
//
// Before #1709 a copy another client made came in as a playlist of its own, and
// before #1717 a push could link a playlist's mirror to a playlist already
// imported as its own. Either way the person has two playlists here for what is
// one playlist to them. This finds those pairs; the playlist page offers to keep
// them as one, and nothing is merged without asking.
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

module.exports = { findPlaylistTwins, twinKey };
