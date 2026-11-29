// Playlist push-candidate eligibility + the opt-in gate for re-exporting a
// ListenBrainz-originated playlist to streaming services (parachord#911,
// parity with mobile ec526bb). PURE — no electron, no fetch.
//
// Desktop's background + post-wizard push loops ask createBlockedByRules and
// pushFailureBreaker (below), which read each provider's declared
// `playlistRules` (#1518) instead of naming services. The name-based functions
// here stay the Sync menu's rules and the mobile parity anchor; the matrix in
// tests/sync/playlist-push-rules.test.js holds the two to the same answers. The opt-in gate (autoMirrorsByDefault / isReexportOptInRequired)
// is the LOAD-BEARING flood guard and MUST be applied at every renderer site
// that can auto-create a remote mirror — otherwise enabling Spotify/AM sync
// would push a user's entire pulled ListenBrainz library at once (the
// duplicate-flood class).

// Streaming providers a ListenBrainz playlist can RE-EXPORT to — opt-in only.
const REEXPORT_PROVIDERS = ['spotify', 'applemusic'];

// The providers offered as Sync CHANNELS in the per-playlist Sync menu.
const SYNC_CHANNEL_PROVIDERS = ['spotify', 'applemusic', 'listenbrainz'];

function playlistId(playlist) {
  return playlist && typeof playlist.id === 'string' ? playlist.id : '';
}

function hasSpotifyId(playlist) {
  if (!playlist) return false;
  return !!(playlist.spotifyId || (playlist.sources && playlist.sources.spotify && playlist.sources.spotify.spotifyId));
}

/**
 * Mobile-parity push-candidate accept-list — whether `playlist` is ELIGIBLE to
 * push to `providerId` at all (independent of opt-in + already-linked state):
 *   local-* / hosted (sourceUrl)  -> any provider
 *   spotify-*                     -> applemusic, listenbrainz
 *   applemusic-*                  -> listenbrainz
 *   listenbrainz-*                -> spotify (unless it already has a Spotify id),
 *                                    applemusic                  ← NEW (ec526bb)
 * Spotify keeps the don't-write-back guard: a playlist that already carries a
 * Spotify id is not re-pushed to Spotify.
 * @param {{id?:string, sourceUrl?:string, spotifyId?:string, sources?:object}} playlist
 * @param {string} providerId
 * @returns {boolean}
 */
function isPlaylistPushCandidate(playlist, providerId) {
  const id = playlistId(playlist);
  const base = id.startsWith('local-') || !!(playlist && playlist.sourceUrl);
  switch (providerId) {
    case 'spotify':
      return !hasSpotifyId(playlist) && (base || id.startsWith('listenbrainz-'));
    case 'applemusic':
      return base || id.startsWith('spotify-') || id.startsWith('listenbrainz-');
    case 'listenbrainz':
      return base || id.startsWith('spotify-') || id.startsWith('applemusic-');
    default:
      return base;
  }
}

/**
 * Whether `playlist` AUTO-mirrors via a provider's DEFAULT push selection
 * (desktop: the background/post-wizard loop reaching the create branch), vs.
 * only when the user explicitly opts in. A ListenBrainz-imported playlist
 * (`listenbrainz-*`) is OPT-IN ONLY — eligible to re-export but never
 * auto-mirrored, so a pulled LB library can't flood Spotify / Apple Music.
 * @param {{id?:string}} playlist
 * @returns {boolean}
 */
function autoMirrorsByDefault(playlist) {
  return !playlistId(playlist).startsWith('listenbrainz-');
}

/**
 * Whether re-exporting `playlist` to `providerId` requires EXPLICIT opt-in —
 * i.e. the auto-push loops must NOT create the remote unless the user opted
 * this playlist into this provider. True only for a `listenbrainz-*` playlist
 * targeting a streaming provider; false for everything else (including a
 * listenbrainz-* pushing back to listenbrainz, which the id-prefix guard owns).
 * @param {{id?:string}} playlist
 * @param {string} providerId
 * @returns {boolean}
 */
function isReexportOptInRequired(playlist, providerId) {
  return !autoMirrorsByDefault(playlist) && REEXPORT_PROVIDERS.includes(providerId);
}

/**
 * The per-playlist Sync menu's "where does this sync" decision (parity with
 * mobile's PlaylistSyncChannelManager.getChannels). For each sync-channel
 * provider, report whether the service is `connected` (set up in Settings),
 * whether this playlist is currently `enabled` (syncing) to it, and whether it's
 * an `available` target at all. `effective` = the channel override when the user
 * has set one (authoritative), else the playlist's current mirrors.
 * @param {{id?:string, sourceUrl?:string, spotifyId?:string, sources?:object}} playlist
 * @param {{enabledProviders?:string[], override?:string[]|null, currentMirrors?:string[]}} ctx
 * @returns {Array<{providerId:string, connected:boolean, enabled:boolean, available:boolean}>}
 */
function computeSyncChannels(playlist, { enabledProviders = [], override = null, currentMirrors = [] } = {}) {
  const effective = Array.isArray(override) ? override : (Array.isArray(currentMirrors) ? currentMirrors : []);
  const id = playlistId(playlist);
  return SYNC_CHANNEL_PROVIDERS.map((pid) => {
    const pushTarget = isPlaylistPushCandidate(playlist, pid);
    const isSource = id.startsWith(`${pid}-`); // imported FROM this provider
    return {
      providerId: pid,
      connected: enabledProviders.includes(pid),
      enabled: effective.includes(pid),
      // `available` = show the row at all. `pushTarget` = a togglable PUSH
      // destination; a source-only channel is shown (checked) but locked, since
      // detaching a pull source fights the imported-playlist `syncedFrom` heal.
      available: pushTarget || isSource,
      pushTarget,
      isSource,
    };
  });
}

/**
 * Whether the auto-push loops must NOT create a mirror of `playlist` on
 * `providerId` this cycle — the unified channel gate (parity with mobile's
 * `if (override != null) providerId in override else autoMirrorsByDefault && …`):
 *   - a per-playlist channel OVERRIDE is AUTHORITATIVE: block any provider not
 *     in it (the user manually chose where this playlist syncs);
 *   - with NO override, fall to the default — only a listenbrainz-* playlist
 *     targeting a streaming provider is blocked (the no-auto-flood opt-in).
 * Already-linked mirrors are gated by the caller (this is the CREATE gate only).
 * @param {{id?:string}} playlist
 * @param {string} providerId
 * @param {string[]|null|undefined} channelOverride - the playlist's override, or null/undefined for none
 * @returns {boolean}
 */
function channelGateBlocksCreate(playlist, providerId, channelOverride) {
  if (Array.isArray(channelOverride)) return !channelOverride.includes(providerId);
  // A hosted-XSPF playlist is read-only external content mirrored from a URL. It
  // auto-mirrors to streaming, but NOT to ListenBrainz by default: LB needs a
  // recording MBID per track, which hosted-XSPF tracks rarely carry, so the
  // create lands EMPTY — and the user never asked for it (parachord#937 sibling).
  // Require explicit opt-in (a channel override that includes listenbrainz).
  if (playlistId(playlist).startsWith('hosted-') && providerId === 'listenbrainz') return true;
  return isReexportOptInRequired(playlist, providerId);
}

/**
 * Whether a channel OVERRIDE, if present, EXCLUDES a provider — the gate for the
 * EDIT/update push branch (and sync:push-playlist). Distinct from the CREATE
 * gate: an ALREADY-LINKED mirror keeps receiving edits unless the user has set
 * an override that explicitly drops its provider (so a previously-opted-in
 * listenbrainz-* → Spotify mirror with NO override keeps syncing). This closes
 * the cross-snapshot race where a push cycle's stale snapshot still holds
 * syncedTo[X] after the user just disabled X (detach hadn't landed yet).
 * @param {string[]|null|undefined} channelOverride
 * @param {string} providerId
 * @returns {boolean}
 */
function channelOverrideExcludes(channelOverride, providerId) {
  return Array.isArray(channelOverride) && !channelOverride.includes(providerId);
}

/**
 * Whether the push loops can clear a playlist's `locallyModified` flag: every
 * mirror they push to has synced since the last edit. Both loops in app.js
 * (the background sync and the setup dialog's) ask this after pushing.
 *
 * It counts only mirrors the push actually targets, because a mirror the loop
 * skips never gets a newer `syncedAt`:
 *   - an enabled provider with a remote id (`syncedTo[pid].externalId`);
 *   - not the playlist's source (`syncedFrom.resolver`);
 *   - no `pendingAction` (a `remote-deleted` mirror is skipped until the person
 *     decides; parachord#1705, where it held the flag on for six months and
 *     each sync appended the whole list to an Apple Music copy again);
 *   - not excluded by the playlist's channel override.
 * With none left the flag does nothing, so it clears. Mobile's rule 4 is the
 * same: the clear counts only mirrors the push targets.
 * @param {object} playlist
 * @param {{ enabledProviders: string[], channelOverride?: string[]|null }} opts
 * @returns {boolean} true when the flag is set and can be cleared
 */
function canClearLocallyModified(playlist, { enabledProviders = [], channelOverride = null } = {}) {
  if (!playlist?.locallyModified || !playlist.syncedTo) return false;
  const sourceProvider = playlist.syncedFrom?.resolver;
  const pushedMirrors = enabledProviders.filter(pid => {
    const mirror = playlist.syncedTo[pid];
    return mirror?.externalId
      && pid !== sourceProvider
      && !mirror.pendingAction
      && !channelOverrideExcludes(channelOverride, pid);
  });
  const lastModified = playlist.lastModified || 0;
  return pushedMirrors.every(pid => (playlist.syncedTo[pid].syncedAt || 0) >= lastModified);
}

/**
 * parachord#950 — the create gateway must NEVER create an OWNED copy of a
 * playlist the user doesn't own. A provider-imported MIRROR row
 * (`spotify-`/`applemusic-`/`listenbrainz-<id>`) re-exporting to a provider
 * where a FOLLOWED or COLLABORATIVE playlist (`isOwnedByUser === false`, i.e.
 * owner ≠ current user) of the same name already lives is re-exporting someone
 * else's playlist as an owned copy — the duplicate the user keeps deleting,
 * which reappears because the non-owned original is permanent.
 *
 * Returns the conflicting non-owned remote (so the caller can log its owner)
 * when the create should be SKIPPED, else null. Only fires when:
 *   - the local row is a provider-imported mirror (NOT a user-origin
 *     `local-`/`playlist-`/`hosted-`/`ai-chat-` row — those are the user's own
 *     content and may legitimately share a name with a followed playlist), AND
 *   - a non-owned same-name remote exists. (The caller runs its OWNED name-match
 *     first and links to an owned same-name remote before reaching this, so a
 *     playlist the user genuinely owns is reused, not skipped.)
 * Used at the `sync:create-playlist` chokepoint (defense-in-depth with the #941
 * import-match + #937 cleanup).
 *
 * @param {string|null|undefined} localPlaylistId
 * @param {string} name
 * @param {Array<{name?:string, isOwnedByUser?:boolean, ownerId?:string, ownerName?:string, externalId?:string}>} remotePlaylists
 * @returns {object|null}
 */
function findNonOwnedSourceConflict(localPlaylistId, name, remotePlaylists) {
  const id = typeof localPlaylistId === 'string' ? localPlaylistId : '';
  if (!/^(spotify|applemusic|listenbrainz)-/.test(id)) return null;
  const normalized = (name || '').trim().toLowerCase();
  if (!normalized) return null;
  const remotes = Array.isArray(remotePlaylists) ? remotePlaylists : [];
  return (
    remotes.find(
      (p) => p && p.isOwnedByUser === false && (p.name || '').trim().toLowerCase() === normalized
    ) || null
  );
}

/**
 * Per-copy writability for the N-way reconcile (parachord#911 per-copy-writable
 * contract). The reconcile gates the imported SOURCE copy on `playlist.writable`
 * (A3) and only writable copies become push targets (A9), so this decides whether
 * edits ROUND-TRIP back to the source playlist or the source is mirror-only.
 *
 * Rules:
 *   - OWNED playlist (`source` not `-import`) → writable.
 *   - COLLABORATIVE import (`-import` AND `syncedFrom.isCollaborator === true`) →
 *     writable: a collaborator can write back to the original (e.g. edits to a
 *     playlist owned by someone else who made you a collaborator round-trip to
 *     THEIR playlist, not a new owned copy).
 *   - FOLLOWED import (`-import`, not a collaborator) → NOT writable: read-only /
 *     mirror-only; its state reads into the merge but is never pushed back.
 *
 * The legacy `-import → false` rule wrongly classified collaborators as read-only,
 * so collaborative edits never round-tripped (they fell to the create path and
 * made an owned duplicate — parachord#950 — instead of updating the original).
 * @param {{source?:string, syncedFrom?:{isCollaborator?:boolean}}} playlist
 * @returns {boolean}
 */
function isPlaylistWritable(playlist) {
  const src = playlist && playlist.source;
  if (typeof src === 'string' && src.endsWith('-import')) {
    return !!(playlist && playlist.syncedFrom && playlist.syncedFrom.isCollaborator === true);
  }
  return true;
}


// ── The push loops' create gate, from the providers' declared rules (#1518) ──
// The renderer's two push loops (background sync and manual sync) used to
// spell these rules out inline, naming ListenBrainz, Spotify and Apple Music.
// Now each provider declares `playlistRules` (sync-providers/*.js, passed on by
// sync:get-providers) and the loops ask this. Same answers as the inline rules
// (tests/sync/playlist-push-rules.test.js runs every combination). The
// name-based functions above stay: the Sync menu reads them.

// The provider a playlist was pulled from: its id starts with `${id}-`.
function sourceProviderOf(playlist, providers) {
  const id = playlistId(playlist);
  return (providers || []).find((p) => p && p.id && id.startsWith(`${p.id}-`)) || null;
}

/**
 * Whether a push loop must NOT create `playlist` on `target` this cycle.
 *   - A channel override is authoritative: only the providers it names.
 *   - With none, a playlist pulled from a provider with `mirrorsOnlyOnOptIn`
 *     isn't mirrored to another one, and a hosted XSPF isn't created on a
 *     target with `hostedNeedsOptIn`.
 *   - A target with `createNeedsOptIn` creates only with its
 *     `settings.pushLocalPlaylists` on, or an override naming it.
 * Already-linked mirrors are the caller's (this is the CREATE gate only).
 * @param {{id?:string}} playlist
 * @param {{id:string, playlistRules?:object}} target
 * @param {{providers?:object[], channelOverride?:string[]|null, settings?:object}} ctx
 */
function createBlockedByRules(playlist, target, { providers = [], channelOverride, settings } = {}) {
  if (!target || !target.id) return false;
  const rules = target.playlistRules || {};
  const override = Array.isArray(channelOverride) ? channelOverride : null;
  if (override) {
    if (!override.includes(target.id)) return true;
  } else {
    const source = sourceProviderOf(playlist, providers);
    if (source && source.id !== target.id && source.playlistRules && source.playlistRules.mirrorsOnlyOnOptIn) return true;
    if (rules.hostedNeedsOptIn && playlistId(playlist).startsWith('hosted-')) return true;
  }
  if (rules.createNeedsOptIn && !(settings && settings.pushLocalPlaylists === true) && !(override && override.includes(target.id))) return true;
  return false;
}

/**
 * A push loop's failure breaker for `target`: `note(ok)` after each write;
 * true once `playlistRules.pushFailureBreaker` writes in a row have failed (stop
 * this cycle, resume the next). A success resets it; no limit never trips.
 */
function pushFailureBreaker(target) {
  const limit = target && target.playlistRules && target.playlistRules.pushFailureBreaker;
  let failures = 0;
  return {
    note(ok) {
      if (!limit) return false;
      if (ok) { failures = 0; return false; }
      failures += 1;
      return failures >= limit;
    },
  };
}

module.exports = {
  sourceProviderOf,
  createBlockedByRules,
  pushFailureBreaker,
  REEXPORT_PROVIDERS,
  SYNC_CHANNEL_PROVIDERS,
  isPlaylistPushCandidate,
  autoMirrorsByDefault,
  isReexportOptInRequired,
  computeSyncChannels,
  channelGateBlocksCreate,
  channelOverrideExcludes,
  canClearLocallyModified,
  findNonOwnedSourceConflict,
  isPlaylistWritable,
};
