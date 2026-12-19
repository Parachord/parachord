// Finding mirrors deleted on the provider. PURE apart from the injected provider
// call: no electron, no store.
//
// A push is the only other thing that notices a deleted playlist, and an
// unedited playlist never pushes, so a dead mirror could sit unnoticed for months
// (parachord#1269). Each sync compares the mirrors against the provider's full
// playlist list, then asks about each one that's missing. Being missing is only
// a suspicion, since a fetch can be partial: only a definite "gone" flags a mirror.
//
// A 404 counts only while the service is answering (parachord#1719): an outage can
// answer 404 for every playlist. So before anything is flagged, one playlist the
// service does list has to answer. A push's 404 goes through the same check
// (confirmRemoteGone). And a flagged mirror that's back in the list is unflagged.
//
// The flag is the same one a failed push sets. The playlist page shows a banner
// for it, and the push loops skip the mirror. Nothing here recreates or removes
// anything, because the person may have deleted the playlist on purpose.
//
// The rules follow mobile's DeadMirrorReconcile.kt, including the floor. Mobile
// detaches a confirmed mirror where desktop flags it.

// More than this many missing at once looks like a bad fetch, not deletions.
const DEAD_MIRROR_MASS_FLOOR = 30;
const CHECK_DELAY_MS = 250;

function suspectedDeadMirrors(playlists, providerId, remotePlaylists) {
  const remoteIds = new Set((remotePlaylists || []).map((p) => p.externalId));
  const suspects = [];
  (playlists || []).forEach((playlist, index) => {
    const mirror = playlist?.syncedTo?.[providerId];
    if (!mirror?.externalId || mirror.pendingAction) return;
    if (!remoteIds.has(mirror.externalId)) suspects.push({ index, externalId: mirror.externalId });
  });
  return suspects;
}

// Whether a provider's error says the playlist isn't there: its HTTP status, never
// the digits in its message, which can be an id or part of a response body.
function isRemoteMissing(error) {
  return error?.status === 404;
}

// Whether the service is answering, so a 404 from it means something: a playlist
// from its own list has to exist when asked for. With nothing to ask about (an
// empty list, or a provider with no status check), the list having loaded is the
// answer; someone who deleted every playlist there has an empty one.
async function serviceIsAnswering(provider, remotePlaylists, token) {
  const listed = (remotePlaylists || []).find((p) => p?.externalId);
  if (!listed || !provider?.playlistStatus) return true;
  try {
    return (await provider.playlistStatus(listed.externalId, token))?.exists === true;
  } catch {
    return false;
  }
}

// A push got a 404: is the playlist really gone? Only if the service's list loads
// without it and the service is answering. `fetchList` resolves to that list.
// False is "couldn't tell", and the next sync tries the push again.
async function confirmRemoteGone(externalId, provider, { token, fetchList, log = console }) {
  let remotePlaylists;
  try {
    remotePlaylists = await fetchList();
  } catch (error) {
    log.warn(`[Sync] Playlist ${externalId} answered 404, but the playlist list failed to load: ${error.message}`);
    return false;
  }
  if (!Array.isArray(remotePlaylists)) return false;
  if (remotePlaylists.some((p) => p?.externalId === externalId)) return false;
  return serviceIsAnswering(provider, remotePlaylists, token);
}

// Unflags each mirror the provider lists again: the flag was wrong, or the playlist
// came back. The push loops skipped it while it was flagged, so a playlist changed
// since its last sync is marked for the next push. Returns { playlists, cleared };
// `playlists` is the same array when nothing was cleared.
function clearReturnedMirrors(playlists, providerId, remotePlaylists) {
  const remoteIds = new Set((remotePlaylists || []).map((p) => p.externalId));
  let cleared = 0;
  const next = (playlists || []).map((playlist) => {
    const mirror = playlist?.syncedTo?.[providerId];
    if (mirror?.pendingAction !== 'remote-deleted' || !remoteIds.has(mirror.externalId)) return playlist;
    cleared += 1;
    const { pendingAction: _cleared, ...rest } = mirror;
    const behind = (playlist.lastModified || 0) > (mirror.syncedAt || 0);
    return {
      ...playlist,
      syncedTo: { ...playlist.syncedTo, [providerId]: rest },
      ...(behind ? { locallyModified: true } : {}),
    };
  });
  return { playlists: cleared ? next : playlists, cleared };
}

// Returns { playlists, flagged, suspects }. `playlists` is the same array when
// nothing was flagged.
async function flagDeadMirrors(playlists, remotePlaylists, provider, {
  providerId,
  token,
  isCancelled = () => false,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log = console,
}) {
  if (!provider?.playlistStatus) return { playlists, flagged: 0, suspects: 0 };
  const suspects = suspectedDeadMirrors(playlists, providerId, remotePlaylists);
  if (suspects.length > DEAD_MIRROR_MASS_FLOOR) {
    log.warn(`[Sync] ${suspects.length} ${providerId} mirrors missing at once; treating the fetch as partial and checking none`);
    return { playlists, flagged: 0, suspects: suspects.length };
  }
  const unchanged = { playlists, flagged: 0, suspects: suspects.length };
  const gone = [];
  for (let i = 0; i < suspects.length; i++) {
    if (isCancelled()) return unchanged;
    if (i > 0) await sleep(CHECK_DELAY_MS);
    const { externalId } = suspects[i];
    try {
      const status = await provider.playlistStatus(externalId, token);
      if (status?.exists === false) gone.push(suspects[i]);
    } catch (error) {
      log.warn(`[Sync] Could not check ${providerId} playlist ${externalId}: ${error.message}`);
    }
  }
  if (gone.length === 0 || isCancelled()) return unchanged;
  // Asked last, so an outage that began during the checks above is caught too.
  await sleep(CHECK_DELAY_MS);
  if (!(await serviceIsAnswering(provider, remotePlaylists, token))) {
    log.warn(`[Sync] ${gone.length} ${providerId} mirror(s) answered 404, but so did (or failed) a playlist it lists; flagging none`);
    return unchanged;
  }
  const next = [...playlists];
  for (const { index } of gone) {
    const playlist = next[index];
    next[index] = {
      ...playlist,
      syncedTo: {
        ...playlist.syncedTo,
        [providerId]: { ...playlist.syncedTo[providerId], pendingAction: 'remote-deleted' },
      },
    };
    log.log(`[Sync] "${playlist.title}" was deleted on ${providerId}; flagged its mirror`);
  }
  return { playlists: next, flagged: gone.length, suspects: suspects.length };
}

module.exports = {
  suspectedDeadMirrors,
  flagDeadMirrors,
  clearReturnedMirrors,
  isRemoteMissing,
  confirmRemoteGone,
  DEAD_MIRROR_MASS_FLOOR,
};
