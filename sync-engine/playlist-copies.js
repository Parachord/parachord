/**
 * The source rule (playlist-source-rule.js) applied to sync's records
 * (parachord#1707, step 2): the description a copy is created or pushed with,
 * and which local playlist a pulled remote is a copy of.
 *
 * Providers come from the sync registry (sync-engine getAllProviders): their
 * `displayName`, `playlistUrl(externalId)` / `playlistIdFromUrl(url)` when they
 * have public links, and `playlistRules` (`sourceRank`, `descriptionMaxLength`).
 * Never a branch on a provider's id.
 */

const {
  markerLine,
  parseMarker,
  withMarker,
  playlistNameKey,
  pickPlaylistSource,
} = require('./playlist-source-rule');

const byId = (providers, id) => (providers || []).find(p => p && p.id === id) || null;
const rankOf = (provider) => provider?.playlistRules?.sourceRank;

/**
 * The description a copy of `playlist` gets on `targetProviderId`: its own
 * text, then the marker naming its source, when the source is a playlist on
 * another sync provider. A playlist with no such source can still be named by
 * `copySource`, which the app works out from the plug-in registry for a link
 * import (src/renderer/lib/copy-source.js, #1710): a sync-provider source
 * always wins over it. A playlist made here (neither) keeps its text as is,
 * and so does a push back to the source itself.
 * @param {object} playlist - the local playlist record
 * @param {string} targetProviderId
 * @param {object[]} providers - the sync providers
 * @param {{ serviceName: string, link?: string|null }|null} [copySource]
 * @returns {string}
 */
function copyDescription(playlist, targetProviderId, providers, copySource = null) {
  const own = playlist?.description || '';
  const target = byId(providers, targetProviderId);
  const sourceId = playlist?.syncedFrom?.resolver;
  const externalId = playlist?.syncedFrom?.externalId;
  const source = byId(providers, sourceId);
  let marker = null;
  if (source && externalId) {
    if (sourceId === targetProviderId) return own;
    const link = typeof source.playlistUrl === 'function' ? source.playlistUrl(externalId) : null;
    marker = markerLine({ serviceName: source.displayName || sourceId, link });
  } else if (copySource && typeof copySource.serviceName === 'string' && copySource.serviceName.trim()) {
    const link = typeof copySource.link === 'string' && /^https?:\/\/\S+$/i.test(copySource.link.trim()) ? copySource.link.trim() : null;
    marker = markerLine({ serviceName: copySource.serviceName.trim().slice(0, 100), link });
  }
  if (!marker) return own;
  return withMarker(own, marker, target?.playlistRules?.descriptionMaxLength);
}

/**
 * The playlist a parsed marker names: by its link (a provider that knows the
 * link), else by its service name (no link: an Apple Music library playlist).
 * @param {{ serviceName: string, link: string|null }|null} marker
 * @param {object[]} providers
 * @returns {{ providerId: string, externalId: string|null }|null}
 */
function resolveMarker(marker, providers) {
  if (!marker) return null;
  if (marker.link) {
    for (const p of providers || []) {
      if (typeof p?.playlistIdFromUrl !== 'function') continue;
      const id = p.playlistIdFromUrl(marker.link);
      if (id) return { providerId: p.id, externalId: id };
    }
  }
  const name = marker.serviceName.toLowerCase();
  const named = (providers || []).find(p => p && String(p.displayName || '').toLowerCase() === name);
  return named ? { providerId: named.id, externalId: null } : null;
}

// Owned unless the import said someone else's (`<provider>-import`).
const sourceOwned = (playlist) => playlist.source !== `${playlist.syncedFrom.resolver}-import`;

/**
 * The local playlist a pulled remote, not linked to anything, is a copy of,
 * or null. The local's source and the remote go to the source rule; the remote
 * is a copy only when the rule says so (it carries a marker naming the local's
 * source, or the local's source isn't yours, or it ranks higher).
 *
 * A local is a candidate when its source is a playlist on another sync
 * provider, it has no link to this provider yet, and it shares the remote's
 * name (or, with a marker that has a link, is exactly the playlist it names).
 * More than one name match decides nothing: the remote is imported as before.
 * @param {object} remote - a provider's playlist from fetchPlaylists
 * @param {string} providerId - the provider it came from
 * @param {object[]} localPlaylists
 * @param {object[]} providers
 * @returns {object|null} the local playlist to link it to
 */
function findCopyOwner(remote, providerId, localPlaylists, providers) {
  if (!remote?.externalId || remote.isOwnedByUser === false) return null;
  const markedFrom = resolveMarker(parseMarker(remote.description), providers);
  const linkable = (p) => p?.syncedFrom?.resolver
    && p.syncedFrom.externalId
    && p.syncedFrom.resolver !== providerId
    && byId(providers, p.syncedFrom.resolver)
    && !p.syncedTo?.[providerId]?.externalId;

  let candidates;
  if (markedFrom?.externalId) {
    candidates = (localPlaylists || []).filter(p => linkable(p)
      && p.syncedFrom.resolver === markedFrom.providerId
      && String(p.syncedFrom.externalId) === String(markedFrom.externalId));
  } else {
    const key = playlistNameKey(remote.name);
    if (!key) return null;
    candidates = (localPlaylists || []).filter(p => linkable(p)
      && playlistNameKey(p.title) === key
      && (!markedFrom || p.syncedFrom.resolver === markedFrom.providerId));
  }
  if (candidates.length !== 1) return null;
  const local = candidates[0];

  const pick = pickPlaylistSource([
    {
      providerId: local.syncedFrom.resolver,
      externalId: String(local.syncedFrom.externalId),
      isOwnedByUser: sourceOwned(local),
      rank: rankOf(byId(providers, local.syncedFrom.resolver)),
    },
    {
      providerId,
      externalId: String(remote.externalId),
      isOwnedByUser: remote.isOwnedByUser,
      rank: rankOf(byId(providers, providerId)),
      markedFrom,
    },
  ]);
  const isCopy = pick
    && pick.source.providerId === local.syncedFrom.resolver
    && pick.copies.some(c => c.providerId === providerId);
  return isCopy ? local : null;
}

/**
 * The copies this provider holds that should carry the marker and don't yet
 * (parachord#1707, step 3). Desktop created every mirror it has, so its links
 * are the playlist's real history: writing the marker into each copy lets
 * another client read that history (rule 1) instead of guessing by name and
 * service order. Only the description changes; no tracks are pushed.
 *
 * A mirror is one this provider holds for a playlist whose source is on another
 * sync provider: `syncedTo[providerId]` with no pending action, not excluded by
 * the playlist's channel override, found in the provider's playlist list and
 * yours. One whose marker already names the right source is left alone.
 *
 * A provider that can't change a description after creation
 * (`playlistRules.descriptionFixedAtCreate`, Apple Music) can't be marked. For
 * those, the rule is asked as another client would ask it, and a copy the rule
 * would take for the source is returned in `disagree` (logged, never changed:
 * desktop's record is the true one).
 * @param {object[]} localPlaylists
 * @param {object[]} remotePlaylists - this provider's playlists (fetchPlaylists)
 * @param {string} providerId
 * @param {object[]} providers
 * @param {{ channelOverrideFor?: (localId: string) => string[]|null|undefined }} [opts]
 * @returns {{ mark: { local: object, remote: object, description: string }[], disagree: { local: object, remote: object }[] }}
 */
function copiesToMark(localPlaylists, remotePlaylists, providerId, providers, { channelOverrideFor = () => null } = {}) {
  const provider = byId(providers, providerId);
  const mark = [];
  const disagree = [];
  if (!provider) return { mark, disagree };
  const remoteById = new Map((remotePlaylists || []).map(r => [String(r.externalId), r]));
  const fixed = !!provider.playlistRules?.descriptionFixedAtCreate;
  for (const local of localPlaylists || []) {
    const mirror = local?.syncedTo?.[providerId];
    const sourceId = local?.syncedFrom?.resolver;
    if (!mirror?.externalId || mirror.pendingAction) continue;
    if (!sourceId || sourceId === providerId || !local.syncedFrom.externalId || !byId(providers, sourceId)) continue;
    const override = channelOverrideFor(local.id);
    if (Array.isArray(override) && !override.includes(providerId)) continue;
    const remote = remoteById.get(String(mirror.externalId));
    if (!remote || remote.isOwnedByUser === false) continue;

    const wanted = copyDescription(local, providerId, providers);
    const want = parseMarker(wanted);
    const have = parseMarker(remote.description);
    if (want && have && have.serviceName === want.serviceName && have.link === want.link) continue;

    if (!fixed) {
      mark.push({ local, remote, description: wanted });
      continue;
    }
    const pick = pickPlaylistSource([
      {
        providerId: sourceId,
        externalId: String(local.syncedFrom.externalId),
        isOwnedByUser: sourceOwned(local),
        rank: rankOf(byId(providers, sourceId)),
      },
      {
        providerId,
        externalId: String(remote.externalId),
        isOwnedByUser: remote.isOwnedByUser,
        rank: rankOf(provider),
        markedFrom: resolveMarker(have, providers),
      },
    ]);
    if (pick && pick.source.providerId === providerId) disagree.push({ local, remote });
  }
  return { mark, disagree };
}

/**
 * The playlists on `providerId` that belong to a local playlist other than
 * `localPlaylistId`: one it was pulled from (`syncedFrom`), or one it mirrors to
 * (`syncedTo`, or its durable link in `syncLinks`). The create gateway's
 * name-match must not take one of these: that pushed one playlist's tracks
 * over another's source, leaving one remote under two local playlists (an
 * Apple Music playlist's mirror that was also its own ListenBrainz import,
 * 2026-11-29; #1716).
 *
 * @param {string} providerId
 * @param {string|null} localPlaylistId - the playlist asking; its own links don't count
 * @param {object[]} localPlaylists
 * @param {Object<string, Object<string, {externalId: string}>>} [syncLinks]
 * @returns {Set<string>} external ids
 */
function remotesClaimedElsewhere(providerId, localPlaylistId, localPlaylists, syncLinks = {}) {
  const claimed = new Set();
  const add = (id) => { if (id !== undefined && id !== null && id !== '') claimed.add(String(id)); };
  for (const p of localPlaylists || []) {
    if (!p || p.id === localPlaylistId) continue;
    if (p.syncedFrom?.resolver === providerId) add(p.syncedFrom.externalId);
    add(p.syncedTo?.[providerId]?.externalId);
  }
  for (const [id, byProvider] of Object.entries(syncLinks || {})) {
    if (id === localPlaylistId) continue;
    add(byProvider?.[providerId]?.externalId);
  }
  return claimed;
}

module.exports = { copyDescription, resolveMarker, findCopyOwner, copiesToMark, remotesClaimedElsewhere };
