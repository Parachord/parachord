// src/renderer/lib/collection-push.js: push the Collection's own additions (a
// track, album or artist you saved in Parachord: `syncSources.manual`) to a
// sync provider that doesn't have them yet (#1518 step 1).
//
// It asks the provider, never names one. `provider` is main's description
// from sync:get-providers: { id, capabilities, nativeIdKey }.
//   capabilities.tracks / .albums / .artists  which kinds it syncs
//   nativeIdKey                               the id it matches on (Spotify's
//                                             spotifyId, Apple Music's
//                                             appleMusicId); none means there
//                                             is nothing it can be sent.
// An item is sent when it was added here, isn't marked for this provider
// yet, and has the provider's id (its own, or on its source there); it's
// marked (syncSources[provider.id]) only when the call succeeded.
//
// Only the kinds switched on in the person's sync settings for that provider
// (syncedKinds; unset counts as on, as the setup dialog defaults them). It
// used to push every kind the provider syncs, whatever the switches said.
//
// It replaced two hand-written copies in app.js (the background sync and the
// manual sync) that branched on 'spotify' / 'applemusic'. Behaviour is the
// same; only the routing moved. Pure: the IPC calls are passed in.

const { albumVersionsGroup, isMusicBrainzId } = require('./album-catalog');

const KINDS = [
  { kind: 'tracks', call: 'saveTracks' },
  { kind: 'albums', call: 'saveAlbums' },
  { kind: 'artists', call: 'followArtists' },
];

// The provider's id for an item: its own (`item[nativeIdKey]`), else on its
// source there (`item.sources[provider.id][nativeIdKey]`), else null.
function nativeIdOf(item, provider) {
  const key = provider && provider.nativeIdKey;
  if (!item || !key) return null;
  return item[key] || (item.sources && item.sources[provider.id] && item.sources[provider.id][key]) || null;
}

// The kinds a provider's sync settings switch on: { tracks, albums, artists }.
// Unset counts as on (the setup dialog's default).
function syncedKinds(settings) {
  const s = settings || {};
  return { tracks: s.syncTracks !== false, albums: s.syncAlbums !== false, artists: s.syncArtists !== false };
}

// What to send: { tracks, albums, artists }, each { items, ids } in the
// Collection's order. `kinds` (syncedKinds) leaves out a switched-off kind.
function collectionPushPlan(collection, provider, { kinds } = {}) {
  const plan = {};
  for (const { kind } of KINDS) {
    const items = [];
    const ids = [];
    const switchedOn = !kinds || kinds[kind] !== false;
    const syncs = switchedOn && !!(provider && provider.capabilities && provider.capabilities[kind] && provider.nativeIdKey);
    for (const item of (syncs && collection && collection[kind]) || []) {
      const sources = item && item.syncSources;
      if (!sources || !sources.manual || sources[provider.id]) continue;
      const id = nativeIdOf(item, provider);
      if (!id) continue;
      items.push(item);
      ids.push(id);
    }
    plan[kind] = { items, ids };
  }
  return plan;
}

// Send it, kind by kind, and mark what each successful call sent. Mutates
// the collection's items (the caller saves it). True when anything changed.
//   deps: { saveTracks(providerId, ids), saveAlbums(providerId, ids),
//           followArtists(providerId, ids), now?(), log?(message) }
//   options: { kinds } (syncedKinds of the provider's settings)
async function pushCollection(collection, provider, deps, { kinds } = {}) {
  const plan = collectionPushPlan(collection, provider, { kinds });
  const now = deps.now || Date.now;
  let changed = false;
  for (const { kind, call } of KINDS) {
    const { items, ids } = plan[kind];
    if (ids.length === 0) continue;
    const result = await deps[call](provider.id, ids);
    if (!result || !result.success) continue;
    if (deps.log) deps.log(`[Sync] Pushed ${ids.length} local ${kind} to ${provider.id}`);
    const at = now();
    for (const item of items) {
      item.syncSources = { ...item.syncSources, [provider.id]: { addedAt: item.addedAt, syncedAt: at } };
    }
    changed = true;
  }
  return changed;
}

// The calls for each kind: a save here and a removal here go to a provider
// through these, never a per-service branch (#1813).
const CALLS = {
  tracks: { save: 'saveTracks', remove: 'removeTracks' },
  albums: { save: 'saveAlbums', remove: 'removeAlbums' },
  artists: { save: 'followArtists', remove: 'unfollowArtists' },
};

// A row saved in Parachord: the mark pushCollection reads. The add functions
// in app.js left it off, so nothing saved since launch was pushed until a
// restart's migration added it (#1813).
function manualSyncSources(addedAt) {
  return { manual: { addedAt } };
}

// The providers' ids an item came with, to keep on the saved row
// ({ spotifyId: '…' }): its own, or on its source there. Saving an album or
// an artist kept none, so the background push had nothing to send (#1813).
function nativeIdFields(item, providers) {
  const fields = {};
  for (const provider of providers || []) {
    const key = provider && provider.nativeIdKey;
    if (!key || fields[key]) continue;
    const id = nativeIdOf(item, provider);
    if (id) fields[key] = id;
  }
  return fields;
}

// What a new saved album or artist row keeps from the item it was saved from
// (#1823): the service ids (nativeIdFields), its MusicBrainz id (an album's
// release group as `releaseGroupMbid`, an artist's `mbid`) and an album's
// `sources`. It used to keep only the service ids, so a saved row was the
// weakest copy of an album or artist: nothing to match it to a catalogue by
// but its title. Only a real MusicBrainz id is kept: an album's own id may be
// a release (not its group) and an artist row's id is a slug.
function savedRowFields(kind, item, providers) {
  const fields = nativeIdFields(item, providers);
  if (!item) return fields;
  if (kind === 'albums') {
    const group = [albumVersionsGroup(item), item.releaseGroupId].find(isMusicBrainzId);
    if (group) fields.releaseGroupMbid = group;
    const { sources } = item;
    if (sources && typeof sources === 'object' && !Array.isArray(sources) && Object.keys(sources).length > 0) {
      fields.sources = sources;
    }
  } else if (kind === 'artists' && isMusicBrainzId(item.mbid)) {
    fields.mbid = item.mbid;
  }
  return fields;
}

// Where a save or a removal of one item goes now: each provider whose sync is
// on (`settings[provider.id].enabled`; a paused one is never called), that
// syncs this kind and has it switched on (syncedKinds), and whose id the item
// has. [{ provider, id }]. Used to check only Spotify's and Apple Music's
// switches by name and to ignore the per-kind ones.
function immediateTargets(item, kind, providers, settingsById) {
  const targets = [];
  for (const provider of providers || []) {
    if (!provider || !provider.nativeIdKey || !(provider.capabilities && provider.capabilities[kind])) continue;
    const settings = settingsById && settingsById[provider.id];
    if (!settings || !settings.enabled || !syncedKinds(settings)[kind]) continue;
    const id = nativeIdOf(item, provider);
    if (id) targets.push({ provider, id });
  }
  return targets;
}

// The row after a successful push to a provider: marked, so the background
// push doesn't send it again.
function markPushed(item, providerId, at) {
  return { ...item, syncSources: { ...item.syncSources, [providerId]: { addedAt: item.addedAt, syncedAt: at } } };
}

// Every provider id on the rows, for tombstones (#1815):
// [{ providerId, externalId }], each pair once. Both the row's own id and the
// one on its source there, when they differ, and for every provider with a
// nativeIdKey whatever its sync settings: a removal made while a sync is
// paused or a kind switched off must still hold when it's turned back on.
function serviceIdEntries(rows, providers) {
  const entries = [];
  const seen = new Set();
  for (const row of rows || []) {
    if (!row) continue;
    for (const provider of providers || []) {
      const key = provider && provider.nativeIdKey;
      if (!key) continue;
      for (const id of [row[key], row.sources && row.sources[provider.id] && row.sources[provider.id][key]]) {
        if (typeof id !== 'string' || id.length === 0) continue;
        const k = `${provider.id}\u0000${id}`;
        if (seen.has(k)) continue;
        seen.add(k);
        entries.push({ providerId: provider.id, externalId: id });
      }
    }
  }
  return entries;
}

module.exports = {
  nativeIdOf, syncedKinds, collectionPushPlan, pushCollection,
  CALLS, manualSyncSources, nativeIdFields, savedRowFields, immediateTargets, markPushed,
  serviceIdEntries,
};
