# Unified Cross-Device Sync — Gap Analysis, Architecture Fixes & Two-Layer Plan

**Status:** accepted (D1–D5 decided 2026-12-24) · **Date:** 2026-12-22 · **Base:** `origin/main` at `340642f9`
**Applies to:** `parachord` (desktop) + `parachord-mobile` (Android + iOS via `shared/commonMain`)
**Related docs:**
- `docs/plans/2026-11-18-sync-providers-and-nway.md` (plug-in sync providers & finishing N-way, M1–M15)
- `docs/plans/2026-06-28-legacy-to-nway-sync-migration.md` (legacy → N-way cutover & coexistence rules)
- `docs/plans/2026-04-20-peer-sync-design.md` (initial WebDAV peer-sync draft)
- `parachord-mobile/docs/multi-device-sync.md` (current indirect convergence model)
**Related issues:** `#911`, `#802`, `#1556`, `#1559`, `#1746`, `#1818`, `#605`; mobile `#289`, `#699`, `#733`, `#861`, `#1034`
**Out of scope:** Jump Back In cross-device album resumption from listening history — already shipped in `#1812` (desktop) and `parachord-mobile#1035` (mobile). Section 6 adds only a brief note on other non-Jump-Back-In listening-history opportunities.
**Deferred into Layer 2:** Cross-device Jump Back In for playlists and mixes (`#1818`) now waits for Layer 2 instead of syncing through Achordion on its own (`jherskowitz/achordion#133` and `Parachord/parachord-mobile#1034` are on hold with it; see `recent_contexts` in Section 4.1).

---

## Summary

Today, Parachord has no device-to-device state sync: desktop and mobile converge strictly indirectly through third-party music services (Spotify, Apple Music, ListenBrainz). An audit of both codebases shows two distinct classes of problems preventing a unified cross-device experience for **loved tracks**, **saved tracks/albums/artists**, and **playlists**:

1. **Concrete implementation bugs and gaps in Layer 1 (music-service sync):**
   - **Mobile never pushes library additions at all:** `SpotifySyncProvider` implements `saveTracks`, `saveAlbums`, and `followArtists`, and `AppleMusicSyncProvider` implements `saveTracks` and `saveAlbums`, yet nothing in `parachord-mobile` calls them — only removals are wired (`SyncEngine.kt`). Saving an album or following an artist on mobile is 100% local-only, and loving a track on mobile never reaches Spotify Liked Songs or Apple Music Library. In addition, `AppleMusicSyncProvider.saveTracks`/`saveAlbums` currently swallow non-401 HTTP errors, and `SyncEngine.on*Removed` bypasses `syncingProviders()` and per-kind toggles.
   - **Desktop library pushes silently miss most manual saves (and removals have matching gaps):** `src/renderer/lib/collection-push.js` only pushes items carrying `syncSources.manual` and a native provider ID (`spotifyId` / `appleMusicId`). However, `addTrackToCollection`, `addAlbumToCollection`, and `addArtistToCollection` in `src/renderer/app.js` omit `syncSources.manual` (it is only backfilled on next launch by `migrateItem`), `addAlbumToCollection` and `addArtistToCollection` drop provider IDs and `sources` on save, immediate add/remove calls bypass the per-kind `syncTracks`/`syncAlbums`/`syncArtists` toggles and branch by service name, and neither platform hydrates missing catalog IDs for manual saves (e.g., following an artist from `src/renderer/components/artist-page.js` passes only `{ name, image }`).
   - **Love imports are manual-only on both platforms:** loving a track on Device A pushes to opted-in love providers (ListenBrainz, Last.fm, Subsonic, Plex, Apple Music favorites, Amazon), but Device B never auto-pulls from `love_import_cursor`. On both desktop (`loveRetryQueueRef`) and mobile (`LovesService.retryQueue`), pending ListenBrainz MBID retries live only in memory and are lost on restart.
   - **N-way playlist sync is still incomplete and off by default** (`legacy` remains `DEFAULT_MODE` on both platforms), desktop sync orchestration is still split between `main` and `renderer` (`#802`), and mobile lacks sync pause (`parachord-mobile#699`).

2. **Hard ceilings in third-party music services (why Layer 2 is still needed):**
   - Even after every Layer 1 bug is fixed, neither Spotify, Apple Music, nor ListenBrainz can serve as a lossless universal sync bus (Section 2 details why ListenBrainz alone cannot cover albums, artists, non-MBID items, deletions, or Parachord metadata).
   - `docs/plans/2026-04-20-peer-sync-design.md` already sketched a peer-sync subsystem, but it predates N-way, `#1559` loves, and `.pcbackup`, scopes out mobile and E2EE, couples transport to ownCloud/WebDAV, and has **five structural merge/concurrency/identity bugs** that would cause duplicate playlists or data loss if built as written (Section 4.1).

This document proposes a **two-layer plan**:
- **Layer 1 (immediate, zero new infrastructure):** Fix the desktop and mobile library add/remove push bugs, add strict lazy catalog-ID hydration, add opt-in background love import (off unless enabled per love provider; import stays a button otherwise, keeping "never unlove remotely"), finish N-way (M6–M10), and move `#802`'s scheduler/outbox skeleton earlier before Layer 2 (without blocking the N-way default flip).
- **Layer 2 (true Parachord-to-Parachord state sync):** Revise the 2026-04-20 Peer Sync design to fix its structural bugs, define canonical cross-platform IDs and safe N-way baseline coordination, make the wire format + E2EE cross-platform (Desktop + KMP Mobile) from v1 with per-device prefixes, decouple the merge engine from any single storage provider, and ship consumer clouds first (Google Drive `appDataFolder`, Dropbox, iCloud Drive on Apple) behind the 4-method encrypted blob contract (keeping an optional encrypted `achordion.xyz` store open later, and WebDAV/S3 as the test harness — D3).

---

## 1. Current State & Codebase Audit

### 1.1 Cross-device behavior today

| Action on Device A | Desktop → Remote | Mobile → Remote | Remote → Device B | Primary gap |
|---|---|---|---|---|
| **Love a track (Heart)** | Immediate Spotify/AM `saveTracks` *only if* ID already on object; batch `pushCollection` misses current-session adds until restart; love plug-in push is opt-in (default OFF) | Love plug-in push only (opt-in, default OFF); **never** calls Spotify/AM `saveTracks` | Spotify/AM library sync pulls tracks; love plug-ins (LB/LFM/Subsonic/Plex/Amazon) are **manual button-only** | Mobile doesn't push to Spotify/AM; desktop misses unhydrated IDs; love providers don't auto-pull |
| **Unlove / remove track** | Removes from **Spotify only** (`sync-providers/applemusic.js` has no `removeTracks`) + writes local tombstone; never unloves on love plug-ins | Removes from Spotify and Apple Music (`AppleMusicSyncProvider.kt` L815–828) + writes local tombstone (bypasses sync pause / per-kind toggles); never unloves on love plug-ins | Spotify removal propagates on next sync; Apple Music (from desktop), LB, LFM, and local removals stay alive on Device B | Tombstones (`removed_track_tombstones`) are strictly per-device; desktop has no AM library delete |
| **Add album to Collection** | Immediate Spotify/AM `saveAlbums` *only if* caller passed ID; saved record drops `spotifyId`/`appleMusicId`/`sources` and omits `syncSources.manual` | **100% local SQLite** (`LibraryRepository.addAlbumToCollection`) — never calls `saveAlbums` | Pulls from Spotify/AM only | Broken on mobile; broken on desktop whenever album comes from MusicBrainz/Search/Artist page without a pre-attached streaming ID |
| **Follow / add artist** | Immediate Spotify `followArtists` *only if* caller passed `spotifyId` (`src/renderer/components/artist-page.js` L219/L361 passes `{ name, image }` only); saved record drops IDs and omits `syncSources.manual` | **100% local SQLite** (`LibraryRepository.addArtistToCollection`) — never calls `followArtists` | Pulls from Spotify only (Apple Music has no follow API; LB has no artist library) | Completely broken on mobile and from desktop Artist pages; impossible without Spotify |
| **Create / edit playlist** | Syncs via Spotify / AM / opted-in LB (`legacy` default; N-way opt-in incomplete) | Same (`legacy` default; N-way opt-in incomplete) | Converges via shared service, subject to API limits (AM no delete/rename, LB MBID-only/private-only) | Concurrent edits collide in `legacy`; `localOnly`, hosted/kept-updated `sourceUrl`/`autoUpdate`, and per-playlist channel overrides don't sync |
| **Plug-in libraries (Subsonic / Plex)** | Read-only "shown, not saved" (`#1515`) | Read-only "shown, not saved" (`#872`) | Consistent if both devices connect to the same server | `collection_hidden_local_albums` and manual saves do not sync |

### 1.2 Verified implementation bugs to fix (Layer 1)

1. **Mobile collection push is unwired, and removal/error handling has gaps (`parachord-mobile`).**
   - `SpotifySyncProvider.kt` (L407–440) implements `saveTracks`, `saveAlbums`, and `followArtists`; `AppleMusicSyncProvider.kt` implements `saveTracks` (L802–812) and `saveAlbums` (L861–871) (inheriting the no-op default for `followArtists` at L911 because Apple Music has no follow API).
   - Searching `shared/src/commonMain/` shows **zero callers** for `saveTracks`, `saveAlbums`, or `followArtists`. Only `removeTracks`, `removeAlbums`, and `unfollowArtists` are called (`SyncEngine.kt` L4278–4308).
   - `LibraryRepository.addToCollection` (L163), `addAlbumToCollection` (L282), and `addArtistToCollection` (L295) never enqueue or fire library pushes to Spotify/Apple Music, and `SyncEngine.syncTracks`/`syncAlbums`/`syncArtists` only pull.
   - `AppleMusicSyncProvider.saveTracks` (L802–812) and `saveAlbums` (L861–871) only `Log.w` on non-401 HTTP failures (429/5xx/403) and return normally; wiring them as-is would silently mark failed pushes as synced.
   - `SyncEngine.onTrackRemoved`, `onAlbumRemoved`, and `onArtistRemoved` (`SyncEngine.kt` L4267–4315) call `provider.remove*` without checking `syncingProviders()` or `syncTracks`/`syncAlbums`/`syncArtists`, so removing an item while a service is paused still fires remote deletes.

2. **Desktop `add*ToCollection` and `remove*FromCollection` drift from `collection-push.js` (`parachord`).**
   - `src/renderer/lib/collection-push.js` (`collectionPushPlan`, L47–65) explicitly filters for `sources && sources.manual && !sources[provider.id]` and reads `nativeIdOf(item, provider)` (`item[key]` or `item.sources[provider.id][key]`).
   - Yet in `src/renderer/app.js`:
     - `addTrackToCollection` (L14058) builds `newTrack` without `syncSources: { manual: { addedAt } }` and without top-level `spotifyId`/`appleMusicId` (only `sources: track.sources || {}`).
     - `addAlbumToCollection` (L14214) builds `newAlbum` with only `{ id, title, artist, year, art, trackCount, addedAt }` — dropping `spotifyId`, `appleMusicId`, `sources`, and `syncSources.manual`.
     - `addArtistToCollection` (L14361) builds `newArtist` with only `{ id, name, image, addedAt }` — dropping `spotifyId`, `sources`, and `syncSources.manual`.
     - Because `syncSources.manual` is omitted, `pushCollection` skips every item added during the current session until the next restart triggers `migrateItem` (`app.js` L13202) — and even after restart, albums and artists have already lost their provider IDs.
     - Immediate pushes inside `add*ToCollection` branch by service name (`spotify`/`applemusic`), check only `syncSettings[provider]?.enabled` (ignoring `syncTracks`/`syncAlbums`/`syncArtists`), and never mark `syncSources[providerId]` on success.
     - Matching bugs exist on removal: `removeTrackFromCollection` (L14188), `removeAlbumFromCollection` (L14429), and `removeArtistFromCollection` (L14465) read only top-level `.spotifyId` (never `sources?.spotify?.spotifyId`) and ignore `syncTracks`/`syncAlbums`/`syncArtists` toggles.

3. **No catalog-ID hydration on manual library additions (both platforms).**
   - Playlist sync resolves missing Spotify/AM/LB IDs via catalog search/MBID lookup before pushing, but library saves do not.
   - Loving a track from ListenBrainz, Bandcamp, SoundCloud, Local Files, or Search, saving an album from MusicBrainz/Fresh Drops/Critical Darlings, or following an artist from `src/renderer/components/artist-page.js` (L219, L361) silently skips Spotify/AM push because no streaming ID was attached at click time.

4. **Love sync has no automatic pull and loses ListenBrainz MBID retries on restart.**
   - Both desktop (`src/renderer/hooks/use-loves.js`) and mobile (`LovesService.kt`) maintain incremental `love_import_cursor` state and idempotent `love_pushed_keys`, but import is strictly manual (button-only) per the 2026-11-24 decision.
   - Both desktop (`loveRetryQueueRef` in `use-loves.js`) and mobile (`retryQueue` in `LovesService.kt` L115) keep their 5-attempt MBID retry queue strictly in memory; quitting the app drops pending LB loves permanently until a manual backfill ("Send N loved tracks").

5. **Playlist sync & cross-platform drift.**
   - Both platforms still default to `legacy` because `new` mode lacks mirror creation, new playlist imports, renames, Achordion submits, and switch-back verification (`2026-11-18-sync-providers-and-nway.md` M6–M10).
   - Desktop and mobile diverge on conflict UX (banner vs. LWW), dead-mirror handling, and sync pause (`parachord-mobile#699` open).
   - Desktop's sync orchestration remains split across `main` and `renderer` (`#802`, currently deferred to M13 after legacy removal).

---

## 2. Why Two Layers — and Why ListenBrainz Alone Isn't Enough

It is tempting to avoid any new sync layer by routing all cross-device state through **ListenBrainz** (free, open, non-commercial, already connected by many Parachord users). In practice, ListenBrainz — like Spotify and Apple Music — hits hard API walls that make it unsuitable as Parachord's canonical cross-device store:

| Need | Spotify | Apple Music | ListenBrainz | Parachord Layer 2 (Peer Sync) |
|---|---|---|---|---|
| **Loved / saved tracks** | Read/write (Spotify catalog only) | Read/write (AM catalog only; favorites pull unavailable) | Push + pull via recording MBID only; **no unlove** | Lossless (all sources + tombstones) |
| **Saved albums** | Read/write (Spotify catalog only) | Read/write (AM catalog only) | **No API** | Lossless (all sources + hidden local albums) |
| **Followed artists** | Read/write (Spotify catalog only) | **No follow API** | **No API** (users only, not artists) | Lossless |
| **Playlists (create/edit/delete/rename)** | Full (subject to rate limits & local-track limits) | No remote delete (`401`), no rename (`401`), removals degrade to append-only | Create/edit/delete/rename, **private-only**, **MBID-required (lossy)** | Lossless (order, metadata, `localOnly`, custom art) |
| **Hosted XSPF & kept-updated links (`sourceUrl`, `autoUpdate`)** | Lost in transit | Lost in transit | Lost in transit | Preserved (each device polls `sourceUrl`) |
| **Per-playlist sync channels, `syncedTo`, `sync_playlist_links`** | Cannot carry | Cannot carry | `POST /1/playlist/create` ignores extra fields | Preserved (prevents duplicate remote mirrors) |
| **Deletions / tombstones / suppressions** | Partial (tracks/albums/artists only) | Broken on deletes | None | Replicated (`removed_track_tombstones`, `suppressed_sync_playlists`, `collection_hidden_local_albums`) |
| **Non-streaming / non-MBID items (Bandcamp, SoundCloud, Local, brand-new releases)** | Silently dropped | Silently dropped | Silently dropped (e.g. 100→84 and 59→48 in Nov 2026 incident) | Preserved verbatim |

Specifically on ListenBrainz:
1. **No album or artist library API** (`sync-providers/listenbrainz.js` L10–12). MusicBrainz Collections would require separate MusicBrainz OAuth, MBIDs for every entity, and a 1 req/sec rate limit.
2. **MBID-only is structurally lossy:** any track without a `recording_mbid` is dropped from both loves and JSPF playlists.
3. **No arbitrary metadata storage:** `POST /1/playlist/create` uses only `title` and track `identifier` URIs. Encoding Parachord state into a hidden playlist's `annotation` would have no optimistic concurrency, no privacy guarantees, and would abuse MetaBrainz's API.
4. **High round-trip cost:** `GET /1/user/{user}/playlists` omits track arrays, forcing N sequential `GET /1/playlist/{mbid}` calls under tight per-IP rate limits (`sync-providers/listenbrainz.js` L217–244).
5. **Users without ListenBrainz get nothing.**

### Clean separation of responsibilities

- **Layer 1 — Service Sync (external bridges):** Keeps Parachord connected to Spotify, Apple Music, ListenBrainz, Last.fm, Subsonic, Plex, and Amazon. Best-effort translation to each service's catalog and capabilities. Requires **zero** new accounts or infrastructure, and fixes the majority of everyday cross-device friction immediately.
- **Layer 2 — Device Sync (Parachord ↔ Parachord):** Replicates Parachord's own canonical state losslessly across desktop, Android, and iOS — including durable mirror links, tombstones, hosted playlist URLs, artists/albums/tracks regardless of streaming service, and channel overrides. When both layers are active, Layer 2 makes Layer 1 *safer* because every device shares the same mirror links and provenance, eliminating the multi-client source-flip class of bugs from November 2026 (`2026-06-28-legacy-to-nway-sync-migration.md`).

---

## 3. Layer 1 — Maximize Existing Music Services (Immediate Plan)

Every item in Layer 1 is independently shippable, stays inside the existing plug-in/sync architecture, and needs no new backend.

### 3.1 Library push/remove parity & lazy catalog-ID hydration (Desktop + Mobile)

**Desktop changes:**
1. **`addTrackToCollection`, `addAlbumToCollection`, `addArtistToCollection`, and `remove*FromCollection` (`src/renderer/app.js`):**
   - Always stamp `syncSources: { manual: { addedAt } }` on newly created rows.
   - Preserve `spotifyId`, `appleMusicId`, `mbid`, and `sources` on tracks, albums, and artists.
   - Route immediate add/remove calls through `syncProviderInfo` / `collection-push.js` (honoring `CLAUDE.md`'s plugin-registry invariant and `design-drift`'s `serviceNameBranches` ratchet instead of extending `spotify`/`applemusic` conditionals).
   - Gate both immediate adds and immediate removals on `syncedKinds(settings)[kind]` and `nativeIdOf(item, provider)` (checking both top-level native ID and `sources[providerId][nativeIdKey]`).
   - When an immediate push succeeds, record `syncSources[providerId] = { addedAt, syncedAt }` on the saved row so the next `pushCollection` cycle does not redundantly re-send it.
2. **Persistent pending-push pass + entity-appropriate lazy catalog-ID hydration:**
   - Run `pushCollection` both shortly after a user save (debounced) and during background sync.
   - If a `syncSources.manual` item lacks `nativeIdOf(item, provider)` for an enabled writable provider, hydrate it lazily via the provider's catalog search, bounded by a per-cycle hydration budget and persistent negative-cache cooldown (same discipline as `sync-engine/lb-hydration.js`, `#953`):
     - **Tracks:** reuse the canonical track scoring rules in `sync-providers/confidence-scoring.js` / `ResolverScoring.kt` (ISRC/MBID identity tier or artist+title above `MIN_CONFIDENCE_THRESHOLD`, album as tie-break).
     - **Albums:** require normalized `(artist, album)` match using `sync-providers/album-title.js` / `sync-engine/track-identity.js` edition and store-suffix rules.
     - **Artists:** require exact normalized artist name match **and** skip ambiguous multi-artist collisions (short/shared names like "Low", "Air", "Ghost") unless disambiguated by a known album/track or MBID/external URL — never follow a blind first search result.
   - Persist the resolved ID on the item's `sources[providerId]` (or native ID field) before pushing so hydration runs at most once per item/provider.
   - Explicitly respect the **local-files invariant** (`CLAUDE.md`): only saved Collection rows (`syncSources.manual` / `inCollection = true`) are pushed — never unhearted scanned local files or read-only Subsonic/Plex rows.

**Mobile changes (`parachord-mobile`):**
1. Fix `AppleMusicSyncProvider.saveTracks` (L802–812) and `saveAlbums` (L861–871) to throw on non-2xx HTTP failures instead of swallowing errors with `Log.w`.
2. Record a `"manual"` row in `sync_sources` on user-intent `LibraryRepository.addToCollection`, `addAlbumToCollection`, and `addArtistToCollection` (never on sync pulls, `addImportedLoves`, or local scans), and audit SQL queries that aggregate across all `sync_sources` rows (`CollectionAddedAtRepair.kt` L49, `TrackDao.kt` L291) so `"manual"` rows don't skew synced-provider counts or timestamps.
3. Wire up `SyncProvider.saveTracks`, `saveAlbums`, and `followArtists` in two places:
   - Immediate best-effort push on user add (gated on `syncingProviders()` + `syncTracks`/`syncAlbums`/`syncArtists` settings), and
   - A `pushLocalCollectionAdditions()` pass in `SyncEngine` (matching desktop's `pushCollection`) so offline adds and newly-hydrated IDs catch up on the next sync cycle.
4. Gate `SyncEngine.onTrackRemoved` / `onAlbumRemoved` / `onArtistRemoved` (`SyncEngine.kt` L4267–4315) on `syncingProviders()` and `syncTracks`/`syncAlbums`/`syncArtists` so un-hearting/removing while paused never fires remote deletes.
5. Mirror the same per-entity catalog-ID hydration rules + negative-cache cooldown in `shared/commonMain`.

### 3.2 Opt-in background love import & retry persistence (Desktop + Mobile)

M5 (`#1559` / mobile `#861`) already gives both platforms:
- A capability-driven love provider contract (`loves` in manifest: `loveTrack`, `getLovedPage`),
- Persistent incremental cursors (`love_import_cursor`) that advance only on confirmed writes,
- Loop prevention (`love_pushed_keys`) so imported loves are never pushed back to their origin,
- Tombstone filtering (`removed_track_tombstones`) so previously unloved tracks are not resurrected on import.

**Planned additions:**
1. **Opt-in background love import (Decision D1 — decided: Option B):**
   - Background love import is **off unless turned on**, with one switch per love provider in `LovedTracks` (`src/renderer/components/plugin-extras.js` and mobile's equivalent), using `manifest.loves.verb` for copy (e.g. `"Auto-import loves"` / `"Auto-import stars"` / `"Auto-import likes"`, matching the existing verb-driven rows). Import stays a manual button otherwise.
   - For providers where the user turns the switch on, add an explicit `{ background: true }` mode to `runLoveImport` (`src/renderer/hooks/use-loves.js`) and `LovesService.runImport` (`LovesService.kt`) that:
     - Runs incrementally from `love_import_cursor` on the background sync schedule (throttled to every 15–30 min, skipped when paused by `#1445` / `parachord-mobile#699`),
     - Does not interrupt the user with `showConfirmDialog` or zero-change `"No new …"` toasts, and never fans out imported loves to other push providers without user confirmation,
     - Respects cancel-on-focus and caps/defers per-item MusicBrainz title lookups (`lookupRecordingTitle`, 1.1s/item) so background runs stay cheap.
   - **Cursor-less love providers:** Providers whose API returns `lovedAt: null` (e.g., Amazon Music, whose `love_import_cursor` never advances) must not re-scrape full lists every 15 minutes; either exclude cursor-less providers from frequent background import or gate them to a daily / manual cadence.
   - **Invariant preserved:** Parachord still **never** unloves a track on any love provider (`#1658` / 2026-11-24 decision). Background import is strictly additive and tombstone-filtered.
2. **Persist failed/unmatched ListenBrainz love pushes on both platforms:**
   - Move desktop's `loveRetryQueueRef` (`use-loves.js`) and mobile's `retryQueue` (`LovesService.kt` L115) to persisted storage with exponential backoff / mapper-outage awareness (matching scrobble retry behavior `#1698`) so offline loves or MBID-mapper blips survive app restarts.

### 3.3 Playlist convergence & scheduler sequencing

This layer builds directly on `docs/plans/2026-11-18-sync-providers-and-nway.md` without duplicating it, with three targeted adjustments:
1. **Keep M6–M10 as the top playlist priority** on both platforms (N-way creates, imports, renames, Achordion submits, switch-back verification, shared JSON vectors for `missingStreak` / `materialize` / `source-authority` / `#945`, then coordinated `DEFAULT_MODE` flip).
2. **Close mobile parity gaps blocking predictable cross-device behavior:**
   - `parachord-mobile#699` (pause a service's sync without stopping it, covering loves too),
   - Mobile's M6 (`new`-mode creates/imports) and M8 (vendored shared JSON vectors) in lockstep with desktop.
3. **Move `#802`'s scheduler & library/love outbox skeleton to `main` before Layer 2 (Decision D2 — decided: Option B):**
   - Currently `#802` is scheduled at M13 (after legacy removal). Meanwhile, desktop's library push, immediate save pushes, love sync, and background triggers all live in `src/renderer/app.js` / renderer hooks, creating a split-brain with `main`-owned N-way and `sync:start`, and halting sync whenever the macOS window is closed.
   - Moving the scheduler + collection/love outbox skeleton to `main` before Layer 2 (calling the renderer bridge for `.axe` loves/providers where needed) eliminates duplicate timer/cancel/pause logic before Layer 2 adds a second background loop. This must not hold up the N-way default flip; if the two collide, N-way goes first.

---

## 4. Layer 2 — Revised Cross-Platform Peer Sync Design

`docs/plans/2026-04-20-peer-sync-design.md` got the big idea right: **peer semantics** (no single authoritative device), **deterministic pure-function merge engine**, **never call `sync:create-playlist` from peer sync**, and a **pluggable storage contract** so the merge engine doesn't care where bytes live.

However, before implementing it, five structural bugs in the 2026-04-20 draft need to be fixed, and the scope needs to reflect today's Parachord (Desktop + Android + iOS, N-way, `#1559` loves, `.pcbackup` encryption).

### 4.1 Five structural fixes to the 2026-04-20 draft

#### Fix 1: Canonical peer playlist IDs, per-provider `syncedTo` merge, and safe N-way baseline coordination
- **Bugs in 2026-04-20 draft (L122–123, L244):**
  1. `syncedTo` and `syncedFrom` are treated as opaque whole-object LWW scalars. If Desktop links a playlist to Spotify (`syncedTo.spotify`) while Mobile links it to ListenBrainz (`syncedTo.listenbrainz`), whole-object LWW wipes one provider's link — causing the next service sync to create duplicate remote playlists.
  2. Desktop (`playlist-*`, `ai-chat-*`, `hosted-*`, `${providerId}-${externalId}`) and Mobile (`local-<uuid>`, `hosted-xspf-<uuid>`, `<provider>-import-<uuid>`, `${providerId}-${externalId}`) use incompatible local playlist IDs. Writing a desktop `playlist-*` ID verbatim into Mobile's DB breaks Mobile's hardcoded `playlist.id.startsWith("local-")` checks: `SyncSettings.kt` L43 (`isPlaylistPushCandidate` refuses to push/mirror it as local), `SyncEngine.kt` L702 (`keepPlaylistsWithGoneSource` detaches via the synced-source path instead of the push loop), `SyncEngine.kt` L1244 & L5148 (`migrateMergeCrossProviderDuplicates` and `findCrossProviderNameMatch` misclassify it as eligible for cross-provider name dedup), and `PlaylistSyncChannelManager.kt` L189 (fails to label its origin `"Local"`). And on first link, a playlist Desktop created as `playlist-1745…` and Mobile pulled from Spotify as `spotify-abc123` has two different local IDs.
- **Fix:**
  - **Canonical `peerPlaylistId` + first-link convergence:** Every playlist carries a platform-neutral `peerPlaylistId` (UUID), mapped locally via `peerPlaylistId ↔ localPlaylistId` so each client keeps its own local ID conventions — while Mobile also replaces `startsWith("local-")` ownership checks with explicit provenance (`syncedFrom == null`) and implements the transactional re-key helper (7 playlist tables + 2 settings keys) specified in `2026-06-28-legacy-to-nway-sync-migration.md` (L75–77) for first-link unification. To prevent split IDs across asymmetric or concurrent joins:
    1. *Pull-before-publish on join:* a newly linking device reads all existing peer prefixes before minting `peerPlaylistId`s, adopting an existing peer's `peerPlaylistId` whenever a local playlist shares any `(providerId, externalId)` in `syncedFrom`/`syncedTo` or matching `sourceUrl`.
    2. *Deterministic collision union:* if two concurrently published `peerPlaylistId`s overlap on any `(providerId, externalId)` link or `sourceUrl`, deterministically elect one canonical winner (preferring the entry carrying `syncedFrom` provenance, breaking ties by lexicographically smallest `peerPlaylistId`), unify their pre-existing tracks by `(trackKey, occurrenceIndex)`, and tombstone/redirect the losing `peerPlaylistId`.
  - **Per-provider `syncedTo` map (drop redundant top-level `sync_links` file):** Model `syncedTo` inside each playlist object as a **per-provider map** (`syncedTo[providerId]`), each entry carrying its own `(lamportVersion, deviceUuid)` and unlink tombstone. Derive each device's local `sync_playlist_links` directly from the merged per-provider `syncedTo` map (mapped via `peerPlaylistId → localPlaylistId`), eliminating a redundant top-level `sync_links.json` wire file that could split across divergent local playlist IDs.
  - **Immutable provenance:** Carry `syncedFrom` (`resolver`, `externalId`, plus provenance from `2026-06-28-legacy-to-nway-sync-migration.md` rule 4) as a merge-safe field so Desktop and Mobile never disagree on which service owns a playlist.
  - **Safe N-way baseline coordination (CRITICAL):** Both desktop (`makePlaylistSyncState`) and mobile (`SyncPlaylistBaseline.sq`) store **one playlist-wide agreed baseline** per playlist (`baseline.tracks` + `baselineSyncedAt`), strictly device-local.
    - *Why Peer Sync must never touch the baseline:* If Device A adds Track X locally (not yet pushed to Spotify) and Peer Sync replicates X to Device B, advancing Device B's baseline to include X would make Device B's N-way see `baseline = {…, X}`, `local = {…, X}`, `spotify = {…}` (missing X) — causing N-way to interpret Spotify as having **deleted** X and propagate that deletion back to local and all mirrors! Even advancing a baseline after a single mirror push would shift the 3-way ancestor out from under any unpushed second mirror.
    - *Rule:* **Peer Sync never writes or advances `sync_playlist_state` / `sync_playlist_baseline` at all** — Device B's own N-way reconcile handles unpushed edits, already-pushed convergence via 3-way merge, and unseeded playlists on its next cycle. Whenever a Peer Sync merge changes Device B's local playlist tracklist, **Peer Sync sets `locallyModified = true`** so N-way (`playlist-reconcile.js` L196 / `SyncEngine.kt` L1557) always treats `local` as modified even if Device A's LWW `lastModified` predates Device B's `baselineSyncedAt`.

#### Fix 2: Fix the contradictory track-key spec in playlists
- **Bug in 2026-04-20 draft (L129 vs. L245):** Line 129 defines playlist track keys as `hash(title + '|' + artist + '|' + album)`, while Line 245 says `crypto.randomUUID()`. Both fail:
  - `hash(title|artist|album)` silently collapses intentional duplicate tracks in a playlist AND re-keys a track whenever album metadata is enriched on one device (the exact bug `docs/architecture/sync.md` L35 warns against).
  - Pure `randomUUID()` duplicates every track when two devices with pre-existing copies of the same playlist link for the first time.
- **Fix:**
  - Each playlist track entry gets a stable `entryId` (`uuid` generated once at add time, preserved across edits/reorders) **plus** a canonical content key (`trackKey`, using the same normalized `artist|title` + optional MBID/ISRC identity already shared by N-way's `key-unify-fixtures.json` — **excluding album**, with NFKC/raw-lowercase fallback for non-Latin and punctuation-only titles).
  - Normal peer merges key on `entryId` (preserving duplicates and surviving metadata enrichment).
  - **First-link merge** (when a device joins Peer Sync with pre-existing local playlists unified by `peerPlaylistId` or shared `syncedFrom`/`syncedTo` link) aligns existing entries by `(trackKey, occurrenceIndex)` to assign shared `entryId`s once instead of doubling the playlist.

#### Fix 3: Replace wall-clock membership checks with Lamport-clocked tombstones
- **Bug in 2026-04-20 draft (L136):** Track membership is decided by `addedAt > tombstone.removedAt` using wall-clock timestamps. Clock skew between a laptop and a phone can silently resurrect removed tracks or drop freshly added tracks.
- **Fix:**
  - Every add and remove stamps a `(lamportVersion, deviceUuid)` tuple (observed-remove / LWW-Element-Set semantics keyed on Lamport clocks, not `Date.now()`).
  - Tie-break on equal Lamport counter: add wins on concurrent add vs. remove at the same counter; deterministic `deviceUuid` lex tie-break on same-kind scalar conflicts.
  - Retain tombstones for at least 90 days (playlists/tracks) and 365 days (collection removal tombstones, matching `sync-engine/tombstones.js`'s 365-day TTL), subject to the stale-device GC guard in Fix 5.

#### Fix 4: Key and shard Collection items by canonical identity, never local `trackId`
- **Bug in 2026-04-20 draft (L144):** Sharding `collection.json` by `hash(trackId) % 16` breaks Desktop ↔ Mobile convergence because `trackId` is import-order and platform-dependent (`spotify-<id>` vs. `applemusic-<id>` vs. `track-<slug>`). Desktop and Mobile hash the same song into different shards and create permanent duplicates.
- **Fix:**
  - Derive every Collection record's peer key and shard bucket from **canonical entity identity** using NFKC normalization with a raw-lowercase fallback for non-Latin and punctuation-only names (matching `sync-engine/collection-id.js` `#1401` and `loveNameKey`):
    - **Tracks:** **always shard tracks by `songKey = nfkcLower(artist) + '|' + nfkcLower(title)`** so all copies, album editions, and album-less love imports of a song land in the same shard. Inside that song bucket, key distinct saved editions (e.g., studio vs. live album) by normalized `editionKey` — folding placeholder/album-less rows into an existing concrete album row on merge (matching `docs/architecture/sync.md` tier 3) — while merging all known provider IDs (`spotifyId`, `appleMusicId`, `recordingMbid`, `isrc`) and per-provider `syncSources` maps on each record (and still honoring `SavedSongs` `#1240` / `parachord-mobile#1013` dedup on new hearts).
    - **Albums:** canonical `(nfkcLower(artist), normalizeAlbumTitle(title))` (matching `findSavedAlbumCopy` / `#1532`).
    - **Artists:** canonical `nfkcLower(artistName)`.
  - Never replicate unhearted local files or read-only plug-in library rows (`Subsonic`/`Plex`); only replicate **saved Collection records** (`inCollection = true` / `collectionData`) plus explicit local hides (`collection_hidden_local_albums`).

#### Fix 5: Transport-safe per-device layout, stale-device GC, modern state coverage, Mobile + E2EE from v1
- **Concurrency without fragile WebDAV `If-Match` (Decision D5 — decided: Option A):**
  - The 2026-04-20 draft requires strict HTTP `If-Match` ETag enforcement on every `PUT`. Many WebDAV servers, reverse proxies (nginx, Cloudflare, Synology), and consumer cloud APIs mangle weak ETags or silently ignore `If-Match`, risking silent lost updates.
  - **Fix — per-device prefixes (`devices/{deviceUuid}/...`):**
    - Each device writes **only** under its own `devices/{deviceUuid}/` prefix and reads all peer prefixes to run the pure merge locally. Zero cross-device write contention; works identically on every dumb blob store (WebDAV, S3, Google Drive, iCloud Drive, Dropbox, Achordion) without server-side atomic CAS.
    - **Write ordering & cheap change detection:** A device uploads all changed object blobs under `devices/{deviceUuid}/...` first and writes `devices/{deviceUuid}/manifest.json` **last** (preserving the 2026-04-20 manifest-last invariant so peers never read dangling pointers). On each tick, a peer checks each other device's small `manifest.json` (by ETag / `updatedAt` / per-object version) and fetches only blobs whose version changed.
    - **Stale-device GC & resurrection prevention:** Because each device keeps its own prefix, an abandoned/lost device's old snapshot would resurrect deleted items if active peers dropped tombstones at 90/365 days — and a stale device waking up after pruning must not self-unquarantine by publishing a fresh `lastSyncAt`. Enforce three rules:
      1. Active devices never prune a tombstone while any **non-quarantined, unforgotten** peer's `lastSyncAt` predates that tombstone.
      2. Active devices quarantine peers offline longer than the tombstone TTL (90 days playlists / 365 days collection), and publish a `tombstonesPrunedBefore` watermark plus `quarantinedPeers` / `forgottenPeers` sets inside their `manifest.json` (paired with a Settings **"Forget device"** action that marks the peer forgotten and deletes `devices/{staleUuid}/`).
      3. Before any device merges local state or writes under its prefix, it checks active peers' manifests: if its own `lastSyncAt` predates any active peer's `tombstonesPrunedBefore`, or its `deviceUuid` appears in `quarantinedPeers` / `forgottenPeers`, it **must refuse blind merge**, perform a pull-first re-link, **mint a fresh `deviceUuid`** (deleting its old quarantined `devices/{oldUuid}/` prefix if still present), and only then publish under the new prefix.
- **Complete modern state coverage (mapped cleanly at the platform boundary):**
  - `collection` (saved tracks, albums, artists with canonical keys and per-provider `syncSources`),
  - `playlists/{peerPlaylistId}` (scalars, `entryId`-keyed track set + ordering, per-provider `syncedTo`, `syncedFrom`/provenance, `localOnly`, `mirrorOnly`, per-playlist channel overrides, and `sourceUrl` + `autoUpdate`).
    - *Kept-updated playlists (`playlistUpdateMode === 'auto'`, covering `autoUpdate: true` and legacy hosted XSPFs with `autoUpdate` unset — both hosted XSPF 5-min polls and kept-updated service links' hourly polls):* replicate the playlist's `sourceUrl`, `autoUpdate`, and sync settings, **not** its polled track array, so each device refreshes from `sourceUrl` without fighting or triggering duplicate pushes to Spotify (`multi-device-sync.md`). Explicit trade-off: transient local edits made atop a kept-updated playlist stay device-local until the next upstream link refresh.
  - `tombstones` (`removed_track_tombstones`, `removed_album_tombstones`, `removed_artist_tombstones`, `collection_hidden_local_albums`, `suppressed_sync_playlists`),
  - `loves_pushed` — canonical-track-keyed love-push marks (`{ [canonicalTrackKey]: { [serviceId]: { at, mbid } } }`), mapped to/from each platform's local `trackId` at the Peer Sync boundary (because desktop keys `love_pushed_keys` by `generateTrackId`/`trackSlug` while mobile keys by `Track.id` like `spotify-<id>`/`love-…`). **`love_import_cursor` stays device-local**: canonical `collection` + canonical `loves_pushed` already makes incremental re-imports idempotent, and keeping the cursor local prevents a peer from advancing past tracks it hasn't merged yet.
  - `friends` (friends list + canonical `hiddenFriendKeys`, mapped to desktop's `hidden_friend_keys` and mobile's `deletedFriendKeys` / `DELETED_FRIEND_KEYS`).
  - `recent_contexts` (Jump Back In for playlists and mixes, `#1818`). Cross-device Jump Back In for playlists and mixes now waits for Layer 2 rather than syncing through Achordion on its own (`jherskowitz/achordion#133` and `Parachord/parachord-mobile#1034` are on hold with it). The recent-contexts record will be one of the first payloads carried by Layer 2 sync plug-ins on the four-method contract, encrypted on the device (per-key merge: union of `played`, newest `lastPlayedAt` wins the resume point; cap 20 entries / 14 days).
  - Explicitly excluded (stay device-local): caches (album art, track sources, MBID cache), active playback queue/position (recent-context resume points for playlists and mixes move into Layer 2 per `#1818` above), `sync_playlist_state` N-way baselines, `love_import_cursor`, local file scan index, credentials/tokens, and per-device sync pause switches.
- **Cross-platform from v1 (Desktop JS + Mobile KMP):**
  - Author the pure merge engine + shared JSON conformance fixture suite first, with identical runners in `sync-engine/` (JS) and `shared/commonMain` (Kotlin) — same discipline as N-way (`canonical-fixtures.json`).
- **End-to-end encryption from v1 (Decision D4 — decided: Option A):**
  - Reuse the cryptographic primitives already shipped on mobile in `.pcbackup` (Android JCE + iOS CommonCrypto, where GCM is not exposed through Kotlin/Native) and planned for desktop in `#1746`: **`PBKDF2-HMAC-SHA256` (600,000 iterations) + `AES-256-CTR` + `HMAC-SHA256`**.
  - **Key hierarchy & nonce discipline (adapted for multi-blob sync):**
    - *Vault header (`vault.json`):* Created once when the first device initializes the remote; stores `{ schemaVersion, salt (16B), iterations: 600000, keyCheckMac }`, where `keyCheckMac` authenticates `(schemaVersion, salt, iterations)` under a domain-separated label to prevent storage-side parameter downgrade. A second device connecting to an existing remote reads `vault.json` and unlocks it with the user's passphrase/recovery key (never overwrites an existing `vault.json`).
    - *Cached vault key:* Run 600k-iteration PBKDF2 **once** at setup/unlock (not per blob!) to derive a 256-bit vault master key cached in OS secure storage (Electron `safeStorage` / Android Keystore / iOS Keychain), from which separate encryption and MAC subkeys are derived via HMAC domain separation.
    - *Per-blob IV + authenticated context:* Every blob write generates a fresh CSPRNG 16-byte nonce (zero reuse under AES-256-CTR) and computes `HMAC-SHA256` over `(len(path) || path || len(deviceUuid) || deviceUuid || schemaVersion || nonce || ciphertext)` — matching `.pcbackup`'s frame-name authentication so a buggy or untrusted storage provider cannot swap, replay across paths, or truncate blobs.

### 4.2 Pluggable storage contract (decoupled from playback resolvers)

The 2026-04-20 draft bundled `collectionSync` into the ownCloud playback resolver (`capabilities.collectionSync`). Instead, keep **device-sync storage** as its own minimal capability (`deviceSync` / `syncStorage`), decoupled from playback:

```js
// Minimal transport contract — operates strictly on opaque encrypted blobs
{
  list(prefix, config)              // -> [{ path, size, updatedAt, etag? }]
  get(path, config)                 // -> Uint8Array | null (null ONLY on definite 404; throws on error)
  put(path, bytes, opts, config)    // -> { etag? } (throws on error; opts.ifMatch optional)
  delete(path, config)              // -> void (idempotent on 404; throws on error)
}
```

Any backend — consumer cloud, self-hosted WebDAV/S3, or an optional Parachord-hosted encrypted store — implements the same 4 methods. Only one device-sync backend is active at a time per install.

---

## 5. Decisions Made

All five decisions were settled by `@jherskowitz` on 2026-12-24 (`PR #1813` review comment: https://github.com/Parachord/parachord/pull/1813#issuecomment-8036372629).

### D1. Background love import (Layer 1) — **Decided: Option B (opt-in)**

The 2026-11-24 decision (`2026-11-18-sync-providers-and-nway.md` M5) kept import manual: *"Import stays a button. Automatic import is easy to add later, since each service remembers where its last import stopped (`love_import_cursor`)."*

- **Decision:** Background love import is **opt-in**, with one switch per love provider (off by default). Import stays a button unless the user turns it on. When turned on, it runs incrementally from `love_import_cursor`, honoring `removed_track_tombstones` and `#1445` sync pause, with zero unlove calls and no automatic cross-provider fan-out.
- **Alternatives considered:** Option A (strictly manual forever); Option C (auto-import on by default whenever signed in — rejected to avoid surprising users with noisy Last.fm/LB histories).

### D2. When to move desktop's sync scheduler & library/love outbox to `main` (`#802`) — **Decided: Option B (earlier, non-blocking)**

- **Decision:** Move the scheduler and outbox skeleton from `#802` earlier, before Layer 2, so desktop has one scheduler, one pause gate, and clean window-closed behavior before Layer 2 adds a second background loop. It must not hold up the N-way default flip; if the two collide, N-way goes first.
- **Alternative considered:** Option A (keep `#802` at M13 after legacy removal).

### D3. Layer 2 transport backend priority — **Decided: Option A (consumer clouds first)**

- **Decision:** **Consumer clouds come first** — Google Drive's `appDataFolder`, Dropbox, and iCloud Drive on Apple — each as a sync plug-in behind the same 4-method contract so any new backend is a drop-in. **Option B** (an optional encrypted store on `achordion.xyz`) stays open as a later option, since v1 should not depend on a solo maintainer running user accounts and storage. **WebDAV/S3** serves as the developer test harness.

| Option | Status | User experience | Parachord ops burden | Cross-platform reach |
|---|---|---|---|---|
| **A. Consumer one-click cloud first** (Google Drive `appDataFolder`, Dropbox, iCloud Drive on Apple) | **Chosen for v1** | Familiar "Sign in with Google / Dropbox / iCloud", no server to run | Zero storage/user-DB ops (only OAuth client registration) | Drive & Dropbox across Desktop + Android + iOS; iCloud is Apple-only |
| **B. Optional zero-knowledge E2EE blob sync on `achordion.xyz`** (same 4-method contract) | **Open as a later option** | One-click Parachord Sync with no third-party storage account | Non-zero: auth, blob storage, abuse/quota limits | 100% uniform across all platforms |
| **C. Self-hosted WebDAV / S3-compatible first** | **Test harness** | Requires existing Nextcloud/ownCloud/NAS/S3 bucket | Zero | 100% uniform (plain HTTP) |

Because the merge engine, wire format, and E2EE framing are backend-agnostic, adding another transport later is one ~200-line adapter with zero format migration.

### D4. E2EE in Layer 2 v1 vs. v2 — **Decided: Option A (E2EE from v1)**

- **Decision:** **Encrypted from v1**, reusing `.pcbackup`'s `PBKDF2-HMAC-SHA256` (600k iterations) + `AES-256-CTR` + `HMAC-SHA256` primitives with vault key caching and per-blob nonces (already shipped on mobile; desktop crypto tracked in `#1746`). Avoids a breaking plaintext → encrypted remote migration later.
- **Alternative considered:** Option B (plaintext JSON in v1).

### D5. Layer 2 remote layout — **Decided: Option A (per-device prefixes)**

- **Decision:** **Per-device prefixes (`devices/{deviceUuid}/...`)** with manifest-last writes and stale-device quarantine/forget. Each device writes only its own prefix and merges all peer prefixes locally — zero write contention, immune to broken WebDAV/proxy ETags, works uniformly on every cloud API.
- **Alternative considered:** Option B (shared files with `If-Match` CAS from the 2026-04-20 draft).

---

## 6. Brief Note: Non-Jump-Back-In Listening History Opportunities

Cross-device **Jump Back In** *for albums* from listening history is already done (`#1812` / `parachord-mobile#1035`) and is **out of scope** here; cross-device Jump Back In *for playlists and mixes* (`#1818`) now waits for Layer 2 (`recent_contexts`, Section 4.1), with `jherskowitz/achordion#133` and `Parachord/parachord-mobile#1034` on hold. Once `parachord#1556` (Spotify & Apple Music `listeningHistory` plug-ins) and `parachord-mobile#733` (mobile `HistoryRepository` on plug-in capabilities) land, sharing a small persisted recent-listens cache unlocks three high-value, low-scope surfaces without needing Layer 2:

1. **Cross-device cooldown for Collection Radio & autoplay:** Avoid replaying tracks you just listened to on another device in the last 2–4 hours.
2. **Derived play signals for Collection & Smart Playlists (`#605`):** Lightweight `lastPlayedAt` / recent-play index for filters like *"Loved, not played recently"* or *"Heavy rotation"*.
3. **Car surfaces (Android Auto / CarPlay):** Feed merged cross-device recently played albums/tracks into the headless car browse root alongside `parachord-mobile#1032`.

These are completely independent of Layers 1 and 2 and can be tracked separately once `#1556` and `parachord-mobile#733` ship.

---

## 7. Phased Implementation Sequence & Mobile Parity

All decisions (`D1`–`D5`) are settled (Section 5).

**Progress as of 2026-12-24:** P1 (`#1814`, plus MBID and `sources` preservation in `#1824`), album/artist tombstones (`#1819` / `parachord-mobile#1044`), and mobile MBID preservation (`parachord-mobile#1045`) have merged; `#1817` also fixed concurrent sync overwrites on desktop. P2 is partially merged: `parachord-mobile#1047` covers songs (`saveTracks`), the Apple Music non-2xx error throw, and `on*Removed` pause/kind gating, while album saves and artist follows remain open in `parachord-mobile#1046`.

| Phase | Scope | Repos | Depends on |
|---|---|---|---|
| **P1 — Desktop library push/remove fixes** *(merged `#1814`, `#1824`)* | Set `syncSources.manual` on `addTrackToCollection`/`addAlbumToCollection`/`addArtistToCollection`, preserve provider IDs & `sources` (`#1824` for MBIDs/`sources`), route immediate add/remove pushes through `syncProviderInfo` / `collection-push.js` (no service-name branches), gate adds & removals on `syncedKinds` + `nativeIdOf`, mark `syncSources[providerId]` on success. | `parachord` | None |
| **P2 — Mobile library push/remove parity** *(songs merged `parachord-mobile#1047`; albums/artists open `#1046`)* | Fix `AppleMusicSyncProvider.saveTracks`/`saveAlbums` to throw on failure; record `manual` `sync_sources` on user adds (and audit `sync_sources` aggregate queries); wire `saveTracks`, `saveAlbums`, `followArtists` for immediate + batch `SyncEngine` pushes; gate `on*Removed` on `syncingProviders()` + per-kind toggles. | `parachord-mobile` | None |
| **P3 — Lazy catalog-ID hydration for library pushes** | Bounded, negatively-cached strict-match catalog-ID lookup before pushing `manual` tracks/albums/artists lacking a provider ID (track scoring via `confidence-scoring.js`/`ResolverScoring.kt`, album via `album-title.js`, artist via exact non-ambiguous match; fixes `src/renderer/components/artist-page.js` follows, LB/Bandcamp/Search loves & album saves). Shared JSON test vectors. | `parachord` + `parachord-mobile` | P1, P2 |
| **P4 — Opt-in background love import + persistent LB retry** | Opt-in `{ background: true }` `runLoveImport` using `love_import_cursor` (D1 decided: off unless toggled on per love provider; verb-driven UI label, cursor-less provider guard); persist pending LB MBID retries across restarts on both platforms; land mobile sync pause (`parachord-mobile#699`). | `parachord` + `parachord-mobile` | None (D1 decided) |
| **P5 — Finish N-way & scheduler alignment** | Execute existing `2026-11-18-sync-providers-and-nway.md` M6–M10 (creates, imports, renames, rollback test, shared vectors, coordinated default flip) + pull `#802` scheduler/outbox skeleton earlier before Layer 2 (D2 decided: must not block N-way default flip). | `parachord` + `parachord-mobile` | None (D2 decided) |
| **P6 — Peer Sync pure merge engine + shared vectors + E2EE framing** | Standalone pure-function merge module (`sync-engine/peer-sync/` in JS + `shared/commonMain` in Kotlin) fixing all 5 bugs in Section 4.1 (canonical `peerPlaylistId`, per-provider `syncedTo`, safe N-way baseline rule, Lamport tombstones, canonical collection keys, stale-device quarantine), with byte-equivalent shared JSON test vectors and `.pcbackup`-compatible E2EE framing (D4, D5 decided). | `parachord` + `parachord-mobile` | `#1746` desktop crypto |
| **P7 — First Peer Sync storage adapter & soak test** | Implement the consumer-cloud 4-method encrypted blob adapters (D3 decided: Google Drive `appDataFolder`, Dropbox, iCloud Drive on Apple; WebDAV/S3 test harness), include `recent_contexts` (`#1818`) as one of the first carried payloads, wire local write hooks, mobile `startsWith("local-")` cleanup + transactional re-key helper (7 playlist tables + 2 settings keys), and `locallyModified` signaling for N-way; soak-test Desktop + Android + iOS behind a feature flag. | `parachord` + `parachord-mobile` | P6 |
| **P8 — General availability & additional backends** | Graduate Peer Sync out of Developer/opt-in after soak window; add secondary storage adapters (including optional encrypted `achordion.xyz` store if desired) on the same 4-method contract. | `parachord` + `parachord-mobile` | P7 |

**Mobile parity tickets to file as phases land** (per `CLAUDE.md` "Mobile parity"):
- **P2:** Mobile library push/remove parity (`saveTracks` / `saveAlbums` / `followArtists` + AM error throw + `on*Removed` pause/kind gating + `sync_sources` query audit) — *(songs, AM error throw, and removal gating done in `parachord-mobile#1036` / `#1047`; album saves and artist follows open in `parachord-mobile#1046`)*.
- **P3:** Shared per-entity catalog-ID hydration rules + negative-cache TTL + fixtures.
- **P4:** Opt-in background `LovesService.runImport` + persistent LB MBID retry queue (depends on `parachord-mobile#699` for pause gating).
- **P6–P7:** KMP `shared/commonMain` Peer Sync merge engine + vendored JSON test vectors + `startsWith("local-")` ownership cleanup + transactional re-key helper (7 playlist tables + 2 settings keys), written in lockstep with desktop, never hand-ported after the fact.

---

## 8. Safety Invariants

Every invariant in `docs/architecture/sync.md` continues to hold:

1. **No unlove on external love services.** Opt-in background love import is strictly additive and respects `removed_track_tombstones`; un-hearting never calls unlove on ListenBrainz, Last.fm, Subsonic, Plex, Apple Music favorites, or Amazon.
2. **Showing is not saving.** Unhearted local files and read-only plug-in libraries (Subsonic, Plex) never enter `syncSources.manual`, never get library-pushed, and never get replicated by Peer Sync.
3. **Peer Sync never calls `sync:create-playlist`.** Replicated playlists land as local state with their `syncedTo` / `syncedFrom` intact (and local `sync_playlist_links` derived from `syncedTo`); external service writes remain exclusively owned by the music-service sync engine.
4. **Never drop live mirror links or corrupt N-way baselines.** Per-provider map merging on `syncedTo` preserves `keepDroppedLinks` across devices; Peer Sync never writes or advances `sync_playlist_state` / `sync_playlist_baseline` directly, and sets `locallyModified = true` whenever a peer merge updates a local playlist's tracklist.
5. **No credentials in synced blobs or logs.** OAuth tokens, MusicKit tokens, WebDAV passwords, and scrobbler keys are never included in Peer Sync payloads; all diagnostic logs pass through `redactSecrets`.
6. **Strict validation before catalog-ID hydration.** A library push never writes a fuzzy first search result: tracks use `confidence-scoring.js` / `ResolverScoring.kt`, albums use normalized `(artist, album)` + `album-title.js` rules, and artists require an unambiguous exact match.
7. **One spec, two runners.** Every non-trivial merge, hydration, and identity rule ships with shared JSON test vectors executed in CI on both `parachord` (Jest) and `parachord-mobile` (Kotlin).
