/**
 * Apple Music Sync Provider
 * Implements the SyncProvider interface for Apple Music library sync.
 *
 * Uses MusicKit JS in the renderer process to access the user's library.
 * Requires both a developer token (app-level) and user token (per-user auth).
 */

const APPLE_MUSIC_API_BASE = 'https://api.music.apple.com/v1';

const { pickConfidentMatch } = require('./confidence-scoring');
const { failureIsAnswer } = require('./lookup-outcome');

// ISRC of a track, normalized to Apple's expected upper-case form, or null.
// Walks top-level `track.isrc` first, then every `track.sources[*].isrc`
// (mirrors the renderer's window.pickTrackIsrc), so a Spotify- or
// localfiles-resolved track with no top-level ISRC still yields one. Validates
// the canonical ISRC shape [A-Z]{2}[A-Z0-9]{3}\d{7} so a malformed value never
// becomes a catalog filter.
const ISRC_RE = /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/;
function pickIsrc(track) {
  const norm = (v) => {
    if (!v) return null;
    const s = String(v).toUpperCase().trim();
    return ISRC_RE.test(s) ? s : null;
  };
  const top = norm(track && track.isrc);
  if (top) return top;
  const sources = track && track.sources;
  if (sources && typeof sources === 'object') {
    for (const key of Object.keys(sources)) {
      const v = norm(sources[key] && sources[key].isrc);
      if (v) return v;
    }
  }
  return null;
}

// The user's Apple Music storefront (e.g. 'gb', 'jp'), so catalog lookups hit
// the same storefront mobile uses — hardcoding 'us' made desktop + mobile mint
// DIFFERENT catalog IDs for the same recording (parachord#911 D-Legacy-2),
// producing a permanent AM duplicate (append-only PUT can't remove the other
// id). Falls back to 'us' if the lookup fails.
async function getUserStorefront(developerToken, userToken) {
  try {
    const resp = await fetch(`${APPLE_MUSIC_API_BASE}/me/storefront`, {
      headers: { 'Authorization': `Bearer ${developerToken}`, 'Music-User-Token': userToken },
    });
    if (resp.ok) {
      const data = await resp.json();
      const id = data && data.data && data.data[0] && data.data[0].id;
      if (id) return id;
    }
  } catch { /* fall through to default */ }
  return 'us';
}

// ISRC-exact catalog lookup against the user's storefront. Returns the catalog
// song id or null. This is the authoritative first tier (an ISRC match is a
// recording identity, not a fuzzy text guess) — mobile's
// AppleMusicSyncProvider.getCatalogSongIdByIsrc, so both clients mint the SAME
// catalog id for a given (ISRC, storefront).
async function getCatalogSongIdByIsrc(storefront, isrc, developerToken, userToken) {
  try {
    const resp = await fetch(
      `${APPLE_MUSIC_API_BASE}/catalog/${encodeURIComponent(storefront)}/songs?filter[isrc]=${encodeURIComponent(isrc)}`,
      { headers: { 'Authorization': `Bearer ${developerToken}`, 'Music-User-Token': userToken } }
    );
    if (resp.ok) {
      const data = await resp.json();
      const song = data && data.data && data.data[0];
      if (song && song.id) return song.id;
    }
  } catch { /* fall through to text search */ }
  return null;
}

// Session-scoped kill-switch for PUT /tracks (full-replace). Apple's public
// Library Playlists API documents only POST (append). Third-party clients
// (Cider, etc.) use PUT /tracks with the full desired tracklist to achieve
// replace semantics, but they route via Apple's private `amp-api.music.apple.com`
// host. On the public `api.music.apple.com` PUT may return 401/403/405 —
// Apple's developer forum threads confirm DELETE/PUT on library resources
// are "not supported" on the public API. If we see a hard rejection from
// PUT we flip this flag and degrade to append-only for the rest of the
// process, so the rest of the sync still makes progress. Resets on app
// restart so we re-probe after Apple or infra changes.
const amPutUnsupportedRef = { current: false };

// Session-scoped kill-switch for PATCH /me/library/playlists/{id}. Apple's
// public API also rejects library-playlist PATCH (rename/description) with
// 401/403/405 — same "library resources not supported" policy as PUT/DELETE.
// On first rejection we flip this flag so subsequent pushes don't block on
// the rename step and abort before tracks are pushed. Resets on restart.
const amPatchUnsupportedRef = { current: false };

// Normalize a string for ID generation: the one shared definition
// (sync-engine/collection-id.js; non-Latin names fold instead of collapsing,
// #1401). This provider keeps its own id wrappers below, which have no
// 'unknown'/'untitled' fallbacks, so its ids for empty fields don't move.
const { normalizeForId } = require('../sync-engine/collection-id');
// Sync's song identity by artist and title, for a track Apple lists under
// another catalog id (#1705).
const { nameKey } = require('../sync-engine/track-identity');

/**
 * Generate a consistent ID from artist, title, album
 */
const generateTrackId = (artist, title, album) => {
  return `${normalizeForId(artist)}-${normalizeForId(title)}-${normalizeForId(album)}`;
};

/**
 * Make an authenticated Apple Music API request with pagination
 */
const MAX_RETRIES = 5;

const appleMusicFetch = async (endpoint, developerToken, userToken, allItems = [], onProgress, _retryCount = 0, isCancelled = null) => {
  // Mid-paginate cancel hook (parachord#820). When `isCancelled?.()` fires,
  // return null so the caller treats the result as "no change to apply"; the
  // next phase-boundary check in `sync:start` then routes to finalizeCancelled.
  if (isCancelled?.()) return null;
  const url = endpoint.startsWith('http') ? endpoint : `${APPLE_MUSIC_API_BASE}${endpoint}`;

  // Validate pagination URLs stay on the expected host
  if (endpoint.startsWith('http')) {
    const parsedUrl = new URL(endpoint);
    if (parsedUrl.hostname !== 'api.music.apple.com') {
      throw new Error(`Unexpected pagination hostname: ${parsedUrl.hostname}`);
    }
  }

  const response = await fetch(url, {
    headers: {
      'Authorization': `Bearer ${developerToken}`,
      'Music-User-Token': userToken,
      'Content-Type': 'application/json'
    }
  });

  if (!response.ok) {
    if (response.status === 429) {
      if (_retryCount >= MAX_RETRIES) {
        throw new Error('Apple Music API rate limit exceeded after maximum retries');
      }
      const retryAfter = parseInt(response.headers.get('Retry-After') || '5', 10);
      await new Promise(resolve => setTimeout(resolve, retryAfter * 1000));
      return appleMusicFetch(endpoint, developerToken, userToken, allItems, onProgress, _retryCount + 1, isCancelled);
    }
    if (response.status === 401 || response.status === 403) {
      throw new Error('Apple Music token expired or unauthorized. Please reconnect your Apple Music account.');
    }
    // The status and how many items came before this page, for a caller
    // that reads a 404 on the first page of a playlist's tracks as "empty"
    // (Apple's answer for a playlist with no tracks, #1705).
    const err = new Error(`Apple Music API error: ${response.status} ${response.statusText}`);
    err.status = response.status;
    err.itemsBefore = allItems.length;
    throw err;
  }

  const data = await response.json();
  const items = data.data || [];
  const combined = [...allItems, ...items];

  if (onProgress) {
    onProgress({ current: combined.length, total: data.meta?.total || combined.length });
  }

  // Handle pagination
  if (data.next) {
    await new Promise(resolve => setTimeout(resolve, 150));
    // data.next is a relative path like /v1/me/library/songs?offset=100
    // data.next already includes /v1, so use base domain only
    const nextUrl = data.next.startsWith('http')
      ? data.next
      : `https://api.music.apple.com${data.next}`;
    return appleMusicFetch(nextUrl, developerToken, userToken, combined, onProgress, 0, isCancelled);
  }

  return combined;
};

/**
 * Transform Apple Music library song to SyncTrack
 */
const transformTrack = (song) => {
  const attrs = song.attributes || {};
  const artistName = attrs.artistName || 'Unknown Artist';
  const albumName = attrs.albumName || 'Unknown Album';
  const title = attrs.name || 'Unknown Title';
  const duration = attrs.durationInMillis ? Math.round(attrs.durationInMillis / 1000) : 0;
  const albumArt = attrs.artwork?.url?.replace('{w}', '500').replace('{h}', '500') || null;
  const catalogId = attrs.playParams?.catalogId || song.id;
  return {
    id: generateTrackId(artistName, title, albumName),
    externalId: song.id,
    title,
    artist: artistName,
    album: albumName,
    duration,
    albumArt,
    addedAt: attrs.dateAdded ? new Date(attrs.dateAdded).getTime() : Date.now(),
    appleMusicId: catalogId,
    appleMusicUrl: attrs.url || `https://music.apple.com/us/song/${catalogId}`,
    // Pre-populate sources so the resolution system recognizes synced tracks
    // as already resolved for Apple Music (avoids redundant Search API calls)
    sources: {
      applemusic: {
        id: `applemusic-${catalogId}`,
        title,
        artist: artistName,
        album: albumName,
        duration,
        appleMusicId: catalogId,
        appleMusicUrl: attrs.url || `https://music.apple.com/us/song/${catalogId}`,
        albumArt,
        previewUrl: attrs.previews?.[0]?.url || null,
        confidence: 1.0
      }
    }
  };
};

/**
 * Transform Apple Music library album to SyncAlbum
 */
const transformAlbum = (album) => {
  const attrs = album.attributes || {};
  return {
    id: `${normalizeForId(attrs.artistName)}-${normalizeForId(attrs.name)}`,
    externalId: album.id,
    title: attrs.name || 'Unknown Album',
    artist: attrs.artistName || 'Unknown Artist',
    year: attrs.releaseDate ? parseInt(attrs.releaseDate.substring(0, 4), 10) : null,
    art: attrs.artwork?.url?.replace('{w}', '500').replace('{h}', '500') || null,
    addedAt: attrs.dateAdded ? new Date(attrs.dateAdded).getTime() : Date.now(),
    appleMusicId: attrs.playParams?.catalogId || album.id
  };
};

/**
 * Transform Apple Music library playlist to SyncPlaylist
 */
const transformPlaylist = (playlist) => {
  const attrs = playlist.attributes || {};
  // Track count: prefer relationships.tracks.meta.total, fall back to data length, then 0
  const tracksRel = playlist.relationships?.tracks;
  const trackCount = tracksRel?.meta?.total ?? tracksRel?.data?.length ?? 0;
  const artwork = attrs.artwork?.url?.replace('{w}', '500').replace('{h}', '500') || null;
  return {
    id: `applemusic-${playlist.id}`,
    externalId: playlist.id,
    name: attrs.name || 'Untitled Playlist',
    description: attrs.description?.standard || '',
    image: artwork,
    // The playlist's cover for the local record (sync-start.js stores it as
    // coverArt; see "Playlist covers" in docs/architecture/album-art.md).
    coverArt: artwork,
    trackCount,
    snapshotId: attrs.lastModifiedDate || null,
    folderId: null,
    folderName: null,
    isOwnedByUser: attrs.canEdit || false,
    ownerName: null,
    ownerId: null
  };
};

/**
 * Apple Music Sync Provider implementation
 */
const AppleMusicSyncProvider = {
  id: 'applemusic',
  displayName: 'Apple Music',

  // The id this provider matches a track, album or artist on (#1518): the
  // renderer reads it from sync:get-providers instead of naming the service
  // (src/renderer/lib/collection-push.js).
  nativeIdKey: 'appleMusicId',
  // Its playlist push rules (#1518; sync-engine/playlist-push-candidate.js
  // createBlockedByRules): none, so the defaults apply.
  // descriptionFixedAtCreate: Apple refuses a description change after a
  // playlist is created (PATCH, amPatchUnsupportedRef), so a copy here is
  // marked only when it's created (#1707).
  playlistRules: { sourceRank: 2, descriptionFixedAtCreate: true },
  capabilities: {
    tracks: true,
    albums: true,
    artists: false,
    playlists: true,
    playlistFolders: false,
    // N-way materialize dispatch (parachord#911). The HONEST WORST CASE:
    // Apple Music's public API rejects PUT/PATCH/DELETE on library playlist
    // resources (documented policy — Apple Developer Forum 107807), so there
    // is NO track-removal path: removals are surfaced to the user, never
    // forced. PUT degrades to POST-append (`amPutUnsupportedRef`), PATCH
    // (rename) is a silent no-op (`amPatchUnsupportedRef`), playlist DELETE
    // is unsupported. Declared statically; the runtime kill-switches stay as
    // defensive downgrade if Apple's behavior shifts mid-session.
    trackRemoveMode: 'Unsupported',
    canReorder: false,
    supportsPlaylistDelete: false,
    supportsPlaylistRename: false
  },

  /**
   * Fetch all library songs from Apple Music
   * @param {string} token - JSON string with { developerToken, userToken }
   * @param {function} onProgress - Progress callback
   */
  async fetchTracks(token, onProgress, _refreshToken, { isCancelled } = {}) {
    const { developerToken, userToken } = JSON.parse(token);
    const items = await appleMusicFetch(
      '/me/library/songs?limit=100',
      developerToken,
      userToken,
      [],
      onProgress,
      0,
      isCancelled
    );
    // appleMusicFetch returns null when isCancelled fires; propagate up so
    // syncDataType treats it as "no change" (parachord#820).
    if (items === null) return null;
    return items.map(transformTrack);
  },

  /**
   * Fetch all saved albums from Apple Music
   */
  async fetchAlbums(token, onProgress, _refreshToken, { isCancelled } = {}) {
    const { developerToken, userToken } = JSON.parse(token);
    const items = await appleMusicFetch(
      '/me/library/albums?limit=100',
      developerToken,
      userToken,
      [],
      onProgress,
      0,
      isCancelled
    );
    if (items === null) return null;
    return items.map(transformAlbum);
  },

  /**
   * Artists are not available via Apple Music API
   */
  async fetchArtists(_token, _onProgress) {
    return [];
  },

  /**
   * Fetch all user playlists from Apple Music
   */
  async fetchPlaylists(token, onProgress) {
    const { developerToken, userToken } = JSON.parse(token);
    const items = await appleMusicFetch(
      '/me/library/playlists?limit=100',
      developerToken,
      userToken,
      [],
      onProgress
    );

    const playlists = items.map(transformPlaylist);

    // Fetch track counts individually (library playlists API doesn't include them)
    const headers = {
      'Authorization': `Bearer ${developerToken}`,
      'Music-User-Token': userToken
    };
    await Promise.all(playlists.map(async (playlist) => {
      try {
        const resp = await fetch(
          `${APPLE_MUSIC_API_BASE}/me/library/playlists/${playlist.externalId}/tracks?limit=1`,
          { headers }
        );
        if (resp.ok) {
          const data = await resp.json();
          playlist.trackCount = data.meta?.total ?? data.data?.length ?? 0;
        }
      } catch {
        // Leave trackCount as 0 on failure
      }
    }));

    return {
      playlists,
      folders: []
    };
  },

  /**
   * Fetch tracks for a specific playlist
   */
  async fetchPlaylistTracks(playlistId, token, onProgress) {
    const { developerToken, userToken } = JSON.parse(token);
    const items = await appleMusicFetch(
      `/me/library/playlists/${playlistId}/tracks?limit=100`,
      developerToken,
      userToken,
      [],
      onProgress
    );
    return items.map(transformTrack);
  },

  /**
   * Get change detection snapshot for a playlist
   * Apple Music uses lastModifiedDate instead of Spotify's snapshot_id
   */
  async getPlaylistSnapshot(playlistId, token) {
    const { developerToken, userToken } = JSON.parse(token);
    const url = `${APPLE_MUSIC_API_BASE}/me/library/playlists/${playlistId}`;

    const response = await fetch(url, {
      headers: {
        'Authorization': `Bearer ${developerToken}`,
        'Music-User-Token': userToken
      }
    });

    if (!response.ok) {
      throw new Error(`Apple Music API error: ${response.status}`);
    }

    const data = await response.json();
    const playlist = data.data?.[0];
    return playlist?.attributes?.lastModifiedDate || null;
  },

  /**
   * Get recommended delay between API calls
   */
  getRateLimitDelay() {
    return 150;
  },

  /**
   * Check if tokens are valid
   */
  async checkAuth(token) {
    return (await this.checkAuthStatus(token)).ok;
  },

  /**
   * Like checkAuth, but also returns Apple's HTTP status, so the sync setup can
   * tell a rejected sign-in (401, which signing in again may fix) from any other
   * refusal, and say which it was. parachord#1288: with only ok/not-ok, every
   * refusal re-authorized and then said "Unknown error".
   * status is null when there was no answer (no token, or no connection).
   * A 403 on the library can mean no subscription or Sync Library off, or a
   * user token Apple no longer accepts at all (2026-11: a stale token MusicKit
   * JS restored over every sign-in). On a 403 it asks /me/storefront, which
   * needs only a valid user token: refused there too, `tokenRejected` is set,
   * and signing in again is the fix.
   * @returns {Promise<{ok: boolean, status: number|null, tokenRejected?: boolean}>}
   */
  async checkAuthStatus(token) {
    let developerToken, userToken;
    try {
      ({ developerToken, userToken } = JSON.parse(token));
    } catch {
      return { ok: false, status: null };
    }
    if (!developerToken || !userToken) return { ok: false, status: null };
    try {
      const response = await fetch(`${APPLE_MUSIC_API_BASE}/me/library/songs?limit=1`, {
        headers: {
          'Authorization': `Bearer ${developerToken}`,
          'Music-User-Token': userToken
        }
      });
      if (response.status === 403) {
        try {
          const storefront = await fetch(`${APPLE_MUSIC_API_BASE}/me/storefront`, {
            headers: {
              'Authorization': `Bearer ${developerToken}`,
              'Music-User-Token': userToken
            }
          });
          if (storefront.status === 401 || storefront.status === 403) {
            return { ok: false, status: 403, tokenRejected: true };
          }
        } catch {
          // No answer: keep the library's 403 as it is.
        }
      }
      return { ok: response.ok, status: response.status };
    } catch {
      return { ok: false, status: null };
    }
  },

  /**
   * What to tell the person when checkAuthStatus failed. Names Apple's status
   * so a bug report carries it, and says what's worth checking. Hints only:
   * Apple doesn't say why it refused.
   * @param {number|null} status
   * @returns {string}
   */
  describeAuthFailure(status, { tokenRejected = false } = {}) {
    if (!status) return "Couldn't reach Apple Music. Check your connection and try again.";
    if (status === 401) return "Apple Music didn't accept the sign-in (HTTP 401). Try Settings → Apple Music → Connect again.";
    if (tokenRejected) return `Apple Music no longer accepts this sign-in (HTTP ${status}). Reconnect it in Settings → Apple Music.`;
    if (status === 403) return 'Apple Music refused access to your library (HTTP 403). Check that your Apple Music subscription is active and Sync Library is on in the Music app.';
    if (status === 404) return "Apple Music couldn't find your library (HTTP 404). Check that Sync Library is on in the Music app.";
    if (status === 429) return 'Apple Music is limiting requests (HTTP 429). Try again in a few minutes.';
    if (status >= 500) return `Apple Music is having trouble right now (HTTP ${status}). Try again later.`;
    return `Apple Music refused the request (HTTP ${status}).`;
  },

  /**
   * Attempt to delete a playlist from the user's Apple Music library.
   *
   * Apple's public Library Playlists API documents no DELETE — the
   * endpoint returns 401/403 for MusicKit-issued user tokens. Cider and
   * other third-party clients reach a working DELETE via the private
   * `amp-api.music.apple.com` host, which we don't use. So this is
   * strictly best-effort: we try DELETE on the documented host once and
   * report the outcome honestly. Callers should tolerate failure and
   * surface "delete it manually in the Music app" to the user.
   *
   * Returns `{ success: true }` on a successful delete. Returns
   * `{ success: false, reason, status }` when Apple rejects the request —
   * callers can distinguish this from a thrown error (network failure,
   * unexpected 5xx) which still throws.
   *
   * @param {string} playlistId - Apple Music library playlist ID
   * @param {string} token - JSON string with developerToken and userToken
   * @param {function} [_refreshTokenCb] - Accepted for interface parity with other
   *     providers but intentionally unused. Apple's public API rejects
   *     `DELETE /me/library/playlists/{id}` with 401 as a permanent
   *     endpoint-level restriction (Apple Developer Forum 107807) — a
   *     refreshed user token cannot fix it. Calling the refresh callback
   *     here was previously "defensive" but actively harmful: when the
   *     MusicKit bridge happens to return no token during that refresh
   *     attempt, `buildAppleMusicRefreshCb` emits `applemusic:reauth-required`,
   *     and the user gets force-walked through the System Settings revoke
   *     dance for an auth that was never broken. We now go straight to
   *     the `endpoint-unsupported` return on 401/403/405.
   */
  // ── N-way incremental write primitives (parachord#911) ────────────
  // Apple Music is `trackRemoveMode: 'Unsupported'` — the public library API
  // has no track-removal path, so the executor never asks AM to remove. It
  // still exposes nativeIdOf for parity (used by the source-authority gate +
  // the ReplaceOnly coverage check on other providers' shapes). The remove
  // primitives intentionally do NOT exist here; the throwing default applies.
  nativeIdOf(track) {
    if (!track) return null;
    return track.appleMusicId || track.appleMusicCatalogId || null;
  },

  // N-way ADD primitive (parachord#956 §2c). AM has no removal API (Unsupported),
  // but it CAN append via POST — without this, the executor's Unsupported-branch
  // appendAdds hit the throwing default (incremental-primitives.js) and armed AM
  // mirrors silently never received any additions. token is the JSON
  // { developerToken, userToken } the N-way driver binds onto the call.
  async addPlaylistTracks(externalId, catalogIds, token) {
    if (!Array.isArray(catalogIds) || catalogIds.length === 0) return 0;
    const { developerToken, userToken } = JSON.parse(token);
    return this._postTracksToPlaylist(externalId, catalogIds, developerToken, userToken);
  },

  async deletePlaylist(playlistId, token, _refreshTokenCb) {
    const { developerToken, userToken } = JSON.parse(token);
    const resp = await fetch(
      `${APPLE_MUSIC_API_BASE}/me/library/playlists/${playlistId}`,
      {
        method: 'DELETE',
        headers: {
          'Authorization': `Bearer ${developerToken}`,
          'Music-User-Token': userToken
        }
      }
    );

    if (resp.ok || resp.status === 204 || resp.status === 202) {
      return { success: true };
    }

    // 404: already gone — idempotent success.
    if (resp.status === 404) {
      return { success: true, alreadyGone: true };
    }

    // 401/403/405: endpoint-level rejection. Known behavior on the
    // public Apple Music API. Report honestly instead of retrying with
    // a no-op rename (PATCH returns the same 401).
    if (resp.status === 401 || resp.status === 403 || resp.status === 405) {
      console.warn(`[AppleMusic] DELETE playlist ${playlistId} rejected by Apple (${resp.status}). Public API does not support library playlist deletion; user must remove it in the Music app.`);
      return {
        success: false,
        reason: 'endpoint-unsupported',
        status: resp.status,
        message: 'Apple Music\u2019s public API doesn\u2019t support deleting library playlists. Remove it manually in the Music app.'
      };
    }

    // Unexpected — let callers handle.
    throw new Error(`Failed to delete Apple Music playlist ${playlistId}: ${resp.status}`);
  },

  /**
   * Save tracks to user's Apple Music library
   * @param {string[]} trackIds - Array of Apple Music catalog song IDs
   * @param {string} token - JSON string with developerToken and userToken
   * @returns {Object} - { success: boolean, saved: number }
   */
  async saveTracks(trackIds, token) {
    if (!trackIds || trackIds.length === 0) {
      return { success: true, saved: 0 };
    }

    const { developerToken, userToken } = JSON.parse(token);

    // Apple Music allows adding multiple items via POST /me/library with ids query param
    // Batch in groups of 25 to stay within limits
    const batches = [];
    for (let i = 0; i < trackIds.length; i += 25) {
      batches.push(trackIds.slice(i, i + 25));
    }

    let totalSaved = 0;
    for (const batch of batches) {
      const idsParam = batch.map(id => `ids[songs]=${id}`).join('&');
      const response = await fetch(`${APPLE_MUSIC_API_BASE}/me/library?${idsParam}`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${developerToken}`,
          'Music-User-Token': userToken
        }
      });
      if (!response.ok && response.status !== 202) {
        console.warn(`[AppleMusic] Failed to save tracks batch: ${response.status}`);
      } else {
        totalSaved += batch.length;
      }
      await new Promise(resolve => setTimeout(resolve, 150));
    }

    return { success: true, saved: totalSaved };
  },

  /**
   * Save albums to user's Apple Music library
   * @param {string[]} albumIds - Array of Apple Music catalog album IDs
   * @param {string} token - JSON string with developerToken and userToken
   * @returns {Object} - { success: boolean, saved: number }
   */
  async saveAlbums(albumIds, token) {
    if (!albumIds || albumIds.length === 0) {
      return { success: true, saved: 0 };
    }

    const { developerToken, userToken } = JSON.parse(token);

    const batches = [];
    for (let i = 0; i < albumIds.length; i += 25) {
      batches.push(albumIds.slice(i, i + 25));
    }

    let totalSaved = 0;
    for (const batch of batches) {
      const idsParam = batch.map(id => `ids[albums]=${id}`).join('&');
      const response = await fetch(`${APPLE_MUSIC_API_BASE}/me/library?${idsParam}`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${developerToken}`,
          'Music-User-Token': userToken
        }
      });
      if (!response.ok && response.status !== 202) {
        console.warn(`[AppleMusic] Failed to save albums batch: ${response.status}`);
      } else {
        totalSaved += batch.length;
      }
      await new Promise(resolve => setTimeout(resolve, 150));
    }

    return { success: true, saved: totalSaved };
  },

  // Resolve local tracks to Apple Music catalog IDs by searching
  async resolveTracks(tracks, token) {
    const { developerToken, userToken } = JSON.parse(token);
    const resolved = [];
    const unresolved = [];
    // Lookups that went unanswered (429, 5xx, the sign-in, the network): never
    // a miss, or a push would remove the track from the mirror (#1637,
    // sync-engine/push-hold.js, sync-providers/lookup-outcome.js).
    const unreachable = [];

    // Storefront-aware (parachord#911 D-Legacy-2): all catalog lookups below
    // hit the user's storefront, not a hardcoded 'us', so desktop + mobile
    // mint the same catalog id for the same recording.
    const storefront = await getUserStorefront(developerToken, userToken);

    for (const track of tracks) {
      // Skip tracks that already have an Apple Music catalog ID
      const existingId = track.appleMusicCatalogId || track.appleMusicId || track.sources?.applemusic?.appleMusicId;
      if (existingId) {
        resolved.push({ ...track, appleMusicCatalogId: existingId, appleMusicId: existingId });
        continue;
      }

      try {
        // ── Tier 1: ISRC-exact catalog lookup (authoritative) ──────────
        // An ISRC match is recording identity, not a fuzzy guess. Tried
        // before text search so desktop + mobile converge on one catalog id.
        const isrc = pickIsrc(track);
        if (isrc) {
          const byIsrc = await getCatalogSongIdByIsrc(storefront, isrc, developerToken, userToken);
          if (byIsrc) {
            resolved.push({ ...track, appleMusicId: byIsrc, appleMusicCatalogId: byIsrc });
            await new Promise(resolve => setTimeout(resolve, 150));
            continue;
          }
        }

        // ── Tier 2: confidence-gated text search ───────────────────────
        const query = `${track.title} ${track.artist}`;
        const resp = await fetch(
          `${APPLE_MUSIC_API_BASE}/catalog/${encodeURIComponent(storefront)}/search?term=${encodeURIComponent(query)}&types=songs&limit=5`,
          {
            headers: {
              'Authorization': `Bearer ${developerToken}`,
              'Music-User-Token': userToken
            }
          }
        );

        if (!resp.ok) {
          (failureIsAnswer(resp.status) ? unresolved : unreachable).push({ artist: track.artist, title: track.title });
          await new Promise(resolve => setTimeout(resolve, 150));
          continue;
        }

        const data = await resp.json();
        const items = data.results?.songs?.data || [];

        // Confidence-gated match (parachord#911 D-Legacy-1) — replaces the
        // legacy `... || items[0]` that minted the top hit's id with no floor
        // (e.g. "Intro" by The xx → "Intro" by Alt-J). Drop on sub-floor.
        const candidates = items.map(item => ({
          title: item.attributes?.name,
          artist: item.attributes?.artistName,
        }));
        const picked = pickConfidentMatch(track, candidates);

        if (picked) {
          const match = items[picked.index];
          resolved.push({
            ...track,
            appleMusicId: match.id,
            appleMusicCatalogId: match.id
          });
        } else {
          unresolved.push({ artist: track.artist, title: track.title });
        }

        await new Promise(resolve => setTimeout(resolve, 150));
      } catch (error) {
        console.error(`Failed to resolve track "${track.title}" by "${track.artist}":`, error.message);
        unreachable.push({ artist: track.artist, title: track.title });
      }
    }

    return { resolved, unresolved, unreachable };
  },

  // Find an existing user-owned playlist by exact name (case-insensitive).
  // Returns the best match (most tracks) or null.
  async findPlaylistByName(name, token) {
    const { developerToken, userToken } = JSON.parse(token);
    const items = await appleMusicFetch(
      '/me/library/playlists?limit=100',
      developerToken,
      userToken
    );
    const normalizedName = (name || '').trim().toLowerCase();
    const matches = items
      .filter(p => {
        const pName = (p.attributes?.name || '').trim().toLowerCase();
        return pName === normalizedName && (p.attributes?.canEdit !== false);
      });

    if (matches.length === 0) return null;

    // If multiple matches, prefer the one with the most tracks
    // (fetch track counts to decide)
    if (matches.length === 1) {
      const p = matches[0];
      return {
        externalId: p.id,
        snapshotId: p.attributes?.lastModifiedDate || null
      };
    }

    // Fetch track counts for each match to pick the best one
    const headers = {
      'Authorization': `Bearer ${developerToken}`,
      'Music-User-Token': userToken
    };
    const withCounts = await Promise.all(matches.map(async (p) => {
      let trackCount = 0;
      try {
        const resp = await fetch(
          `${APPLE_MUSIC_API_BASE}/me/library/playlists/${p.id}/tracks?limit=1`,
          { headers }
        );
        if (resp.ok) {
          const data = await resp.json();
          trackCount = data.meta?.total ?? data.data?.length ?? 0;
        }
      } catch { /* leave as 0 */ }
      return { playlist: p, trackCount };
    }));

    withCounts.sort((a, b) => b.trackCount - a.trackCount);
    const best = withCounts[0].playlist;
    return {
      externalId: best.id,
      snapshotId: best.attributes?.lastModifiedDate || null
    };
  },

  // Create a new playlist on Apple Music, or adopt an existing one with the same name
  async createPlaylist(name, description, token) {
    // Check for an existing playlist with the same name to avoid duplicates.
    try {
      const existing = await this.findPlaylistByName(name, token);
      if (existing) {
        console.log(`[AppleMusic] Adopting existing playlist "${name}" (${existing.externalId}) instead of creating duplicate`);
        return existing;
      }
    } catch (err) {
      // Non-fatal — fall through to create
      console.warn(`[AppleMusic] Failed to check for existing playlist "${name}":`, err.message);
    }

    const { developerToken, userToken } = JSON.parse(token);

    const resp = await fetch(`${APPLE_MUSIC_API_BASE}/me/library/playlists`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${developerToken}`,
        'Music-User-Token': userToken,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        attributes: {
          name,
          description: description || ''
        }
      })
    });

    if (!resp.ok) {
      throw new Error(`Failed to create Apple Music playlist: ${resp.status}`);
    }

    const data = await resp.json();
    const playlist = data.data?.[0];

    return {
      externalId: playlist.id,
      snapshotId: playlist.attributes?.lastModifiedDate || new Date().toISOString()
    };
  },

  // Sync `tracks` to an Apple Music playlist with full-replace semantics.
  //
  // Apple's *documented* Library Playlists API exposes only POST (append)
  // for playlist tracks. Empirically, third-party clients (Cider in
  // particular) achieve full-replace semantics by calling PUT on the same
  // `/me/library/playlists/{id}/tracks` endpoint with the full desired
  // tracklist in the body — Apple's private `amp-api.music.apple.com` host
  // serves this reliably; the public host is documented as not supporting
  // DELETE/PUT on library resources. We still try it first on the public
  // host since POST works there and PUT on the same resource is the
  // cleanest path if Apple lets it through.
  //
  // Algorithm:
  //   1. Dedupe the requested catalog IDs, preserve order.
  //   2. Fetch current remote state so we can report accurate added /
  //      removed counts (PUT doesn't echo a diff). A read that fails fails
  //      the push (the next sync retries it): it never appends the whole
  //      list on the guess that the playlist is empty (#1705).
  //   3. A wanted track the remote lists under another catalog id (Apple
  //      keeps the same song from another release) counts as present, by
  //      artist and title, so it isn't posted again on every push (#1705).
  //   4. If nothing changed, skip entirely.
  //   5. If changes are purely additive (no removals), POST them — both
  //      paths work equivalently when only adding, and POST is the
  //      documented path, so prefer it.
  //   6. Otherwise PUT the full desired list. On failure, flip the
  //      session kill-switch and degrade to append-only (POST just the
  //      new additions). The removals persist on the remote but the
  //      additions still land — same failure mode as the previous DELETE
  //      implementation.
  async updatePlaylistTracks(playlistId, tracks, token) {
    const { developerToken, userToken } = JSON.parse(token);

    // Dedupe requested catalog IDs, preserve order.
    const seen = new Set();
    const desiredCatalog = [];
    const desiredNameById = new Map();
    for (const t of tracks || []) {
      const id = String(t?.appleMusicCatalogId || t?.appleMusicId || '');
      if (!id || seen.has(id)) continue;
      seen.add(id);
      desiredCatalog.push(id);
      desiredNameById.set(id, nameKey(t || {}));
    }

    // Fetch current remote state. Needed both for (a) computing the diff
    // counts we return to callers, and (b) deciding whether a removal is
    // actually required (if everything on the remote is still desired,
    // we can POST-append and avoid even attempting PUT). A failed or
    // incomplete read fails the push: guessing "empty" appended every track
    // again on each sync, thousands of duplicates in a big playlist (#1705).
    let current;
    try {
      current = await this.fetchPlaylistTracks(playlistId, token);
    } catch (err) {
      // Apple answers 404 for the tracks of a playlist that has none (a new
      // one included). Only on the first page: a 404 after some tracks is an
      // incomplete read. A playlist that's really gone 404s on the POST too,
      // which the push reports as deleted.
      if (err?.status === 404 && err.itemsBefore === 0) {
        current = [];
      } else {
        // Apple's error is logged, not passed on: the push loops read a "404"
        // in the message as a deleted playlist, and this one may be live.
        console.warn(`[AppleMusic] Reading playlist ${playlistId}'s tracks failed:`, err?.message);
        throw new Error(`Couldn't read the tracks of Apple Music playlist ${playlistId}, so nothing was added; the next sync tries again`);
      }
    }
    if (!Array.isArray(current)) {
      throw new Error(`Couldn't read the tracks of Apple Music playlist ${playlistId}, so nothing was added; the next sync tries again`);
    }
    const remoteCount = current.length;
    const currentCatalog = new Set(
      current.map(r => String(r?.appleMusicId || '')).filter(Boolean)
    );
    // The remote's songs by artist and title (sync-engine/track-identity.js,
    // the same names the library match uses): a wanted id that isn't on the
    // remote but whose song is, under Apple's own id, is already there.
    const remoteNames = new Map();
    for (const r of current) {
      const key = nameKey(r || {});
      const id = String(r?.appleMusicId || '');
      if (key && id && !remoteNames.has(key)) remoteNames.set(key, id);
    }
    const aliasOf = new Map(); // remote id -> the wanted id it stands for
    for (const id of desiredCatalog) {
      if (currentCatalog.has(id)) continue;
      const remoteId = remoteNames.get(desiredNameById.get(id));
      if (remoteId && !seen.has(remoteId) && !aliasOf.has(remoteId)) aliasOf.set(remoteId, id);
    }
    const aliased = new Set(aliasOf.values());

    const toAdd = desiredCatalog.filter(id => !currentCatalog.has(id) && !aliased.has(id));
    const removedCount = [...currentCatalog].filter(id => !seen.has(id) && !aliasOf.has(id)).length;
    // Collapse duplicate remote rows that would otherwise persist after
    // an additive-only push. If the remote has 2 copies of a catalog ID
    // that we want to keep exactly 1 copy of, we need PUT to rewrite the
    // list — a naive POST-append wouldn't fix it.
    const duplicateCount = Math.max(0, remoteCount - currentCatalog.size);
    const needsReplace = removedCount > 0 || duplicateCount > 0;

    // Nothing to do.
    if (toAdd.length === 0 && !needsReplace) {
      const snapshot = await this.getPlaylistSnapshot(playlistId, token);
      return { success: true, snapshotId: snapshot, added: 0, removed: 0 };
    }

    // Purely additive and no duplicates to collapse — POST is enough.
    if (!needsReplace && toAdd.length > 0) {
      const added = await this._postTracksToPlaylist(
        playlistId, toAdd, developerToken, userToken
      );
      const snapshot = await this.getPlaylistSnapshot(playlistId, token);
      console.log(`[AppleMusic] Playlist ${playlistId}: +${added} / −0 (POST append)`);
      return { success: true, snapshotId: snapshot, added, removed: 0 };
    }

    // Need full replace. Try PUT (unless the session kill-switch fired).
    if (!amPutUnsupportedRef.current) {
      try {
        // An aliased song is kept under the id Apple already lists it as.
        const remoteIdFor = new Map([...aliasOf].map(([remoteId, id]) => [id, remoteId]));
        await this._putTracksToPlaylist(
          playlistId, desiredCatalog.map(id => remoteIdFor.get(id) || id), developerToken, userToken
        );
        const snapshot = await this.getPlaylistSnapshot(playlistId, token);
        console.log(`[AppleMusic] Playlist ${playlistId}: +${toAdd.length} / −${removedCount}${duplicateCount > 0 ? ` (−${duplicateCount} dup)` : ''} (PUT replace)`);
        return {
          success: true,
          snapshotId: snapshot,
          added: toAdd.length,
          removed: removedCount + duplicateCount
        };
      } catch (err) {
        // Treat 401/403/405 as endpoint-level rejection: flip the
        // session kill-switch so we don't retry every playlist. Other
        // errors we let bubble up if the additive fallback also fails.
        if (err?.status === 401 || err?.status === 403 || err?.status === 405) {
          amPutUnsupportedRef.current = true;
          console.warn(`[AppleMusic] PUT /tracks returned ${err.status} — disabling PUT replace for this session. Playlists will push additions only (removals persist on remote).`);
        } else {
          console.warn(`[AppleMusic] PUT /tracks failed for ${playlistId}: ${err.message}. Falling back to append-only.`);
        }
      }
    }

    // Degraded path: POST the additions, leave removals in place.
    let added = 0;
    if (toAdd.length > 0) {
      added = await this._postTracksToPlaylist(
        playlistId, toAdd, developerToken, userToken
      );
    }
    const snapshot = await this.getPlaylistSnapshot(playlistId, token);
    console.log(`[AppleMusic] Playlist ${playlistId}: +${added} / −0 (PUT unsupported — ${removedCount + duplicateCount} track(s) retained on remote)`);
    return {
      success: true,
      snapshotId: snapshot,
      added,
      removed: 0,
      replaceUnsupported: true
    };
  },

  // Internal: POST an add-batch of catalog IDs to the playlist's tracks
  // endpoint. Returns the number added (equals input length on success).
  async _postTracksToPlaylist(playlistId, catalogIds, developerToken, userToken) {
    const body = {
      data: catalogIds.map(id => ({ id: String(id), type: 'songs' }))
    };
    const resp = await fetch(
      `${APPLE_MUSIC_API_BASE}/me/library/playlists/${playlistId}/tracks`,
      {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${developerToken}`,
          'Music-User-Token': userToken,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(body)
      }
    );
    if (!resp.ok) {
      throw new Error(`Failed to add tracks to Apple Music playlist: ${resp.status}`);
    }
    return catalogIds.length;
  },

  // Internal: PUT the full desired tracklist to the playlist's tracks
  // endpoint. On success Apple replaces the playlist's contents with the
  // given list (replace-all semantics, matching Spotify's PUT behavior).
  //
  // Throws an Error whose `.status` field matches the HTTP response for
  // non-2xx outcomes, so the caller can distinguish endpoint-rejection
  // (401/403/405) from transient failures.
  async _putTracksToPlaylist(playlistId, catalogIds, developerToken, userToken) {
    const body = {
      data: catalogIds.map(id => ({ id: String(id), type: 'songs' }))
    };
    const resp = await fetch(
      `${APPLE_MUSIC_API_BASE}/me/library/playlists/${playlistId}/tracks`,
      {
        method: 'PUT',
        headers: {
          'Authorization': `Bearer ${developerToken}`,
          'Music-User-Token': userToken,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(body)
      }
    );
    if (!resp.ok) {
      const err = new Error(`PUT /tracks returned ${resp.status}`);
      err.status = resp.status;
      throw err;
    }
    return catalogIds.length;
  },

  // Update playlist name and description on Apple Music.
  //
  // Apple's public API rejects PATCH on library playlists with 401/403/405
  // (documented as unsupported; see Apple Developer Forum thread 107807).
  // This method therefore degrades gracefully rather than throwing: a
  // rejection flips a session kill-switch so subsequent pushes skip the
  // PATCH attempt entirely, which is load-bearing — `sync:push-playlist`
  // runs this BEFORE the track push, and a throw here would abort the
  // whole push before any tracks are uploaded. Returning success lets the
  // track push proceed even though the rename didn't stick on the remote.
  async updatePlaylistDetails(playlistId, metadata, token) {
    // Session kill-switch: we've already seen Apple reject PATCH this run.
    if (amPatchUnsupportedRef.current) {
      return { success: true, skipped: 'endpoint-unsupported' };
    }

    const { developerToken, userToken } = JSON.parse(token);

    const attributes = {};
    if (metadata.name) attributes.name = metadata.name;
    if (metadata.description !== undefined) attributes.description = metadata.description || '';

    if (Object.keys(attributes).length === 0) {
      return { success: true };
    }

    const resp = await fetch(
      `${APPLE_MUSIC_API_BASE}/me/library/playlists/${playlistId}`,
      {
        method: 'PATCH',
        headers: {
          'Authorization': `Bearer ${developerToken}`,
          'Music-User-Token': userToken,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ attributes })
      }
    );

    if (!resp.ok) {
      if (resp.status === 401 || resp.status === 403 || resp.status === 405) {
        amPatchUnsupportedRef.current = true;
        console.warn(`[AppleMusic] PATCH /playlists returned ${resp.status} — disabling rename/description updates for this session. Track pushes will still run.`);
        return { success: true, skipped: 'endpoint-unsupported', status: resp.status };
      }
      // Unexpected non-auth failure: surface it so the caller can decide.
      console.warn(`[AppleMusic] PATCH /playlists failed with ${resp.status}; continuing without rename.`);
      return { success: false, status: resp.status };
    }

    return { success: true };
  }
};

AppleMusicSyncProvider.transformPlaylist = transformPlaylist;
module.exports = AppleMusicSyncProvider;
