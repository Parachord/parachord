// Source of truth for plugins/amazonmusic.axe v1.29.0.
// Imported from the .axe by `node scripts/build-axes.js --import`.
// Edit here, bump manifest.version in manifest.json, then run `node scripts/build-axes.js`.
// The functions materialize fully isolated (resolver-loader.js uses
// new Function) — no shared scope between them; helpers shared across
// functions live in the _lib factory below (evaluated once per resolver
// instance, pure: helpers and constants only — no I/O, no timers, no window;
// per-instance state lives on `this`).
//
// ── The searches, the catalog, the playlist import, the recommendations, the
// DRM pair AND the session surfaces run in the plugin (#1356 M5–M10) ───────
// The spec-search runner family (the SpecSearchSeeMorePage capture-and-replay
// flows: the track search, M5, plus the album search and the artist-image
// lookup, M6), the album-detail flow (lookupAlbum's candidate-ranking replay),
// the artist's top tracks (1.28.0 — the artists-tab name → ASIN hop and the
// artist page's TopSongsPage popular-songs read, the
// capabilities.artistTopTracks answer for a user with neither a Last.fm key
// nor a ListenBrainz sign-in),
// the playlist import (M7 — the playlistDetail capture, the verbatim replay
// and the token-driven pagination), the recommendations (M8 — the
// music-home walk, the see-more route and the synthesized playlists section),
// the DRM pair (M9 — getPlaybackManifest + relayLicense, the dmls
// provider's flows with the csrf mint, the rendition-group refusal cache
// and the streaming telemetry) and the
// session surfaces (M10 — the status reply, sign-in, sign-out) are the
// plugin's: they drive the ONE host web-session instance (registered
// as 'amazon-music') through the webSession bridge (this.host.webSession,
// the plug-in host contract, #1561; window.electron.webSession on older apps) —
// pageFetch replays the captured request from the page world, load(url,
// {capture}) runs the chained page flow with the capture window inside the
// load (the quiet-bounded returned captures replace the old in-flow poll; our
// own replay traffic arrives as echo-flagged captures and is never trusted),
// fetch carries the session's cookie jar for the config/dmls/telemetry
// requests, state() supplies the facts the signed-in verdict composes — and
// the session generation whose change (a sign-out the plugin cannot see the
// event of) drops its session-scoped caches — signIn() opens the visible
// sign-in window with the plugin's own decide rule, and clear() behind
// signOut() wipes the partition. The host-side runner that used to serve the
// album/artist tabs, the host-side playlist import, the host-side
// recommendations flows, the amazon-dmls.js provider (with its
// main-process/amazon-telemetry.js reporter), the host's sign-in/out and its
// getStatus (with its stopgap plan read) are deleted; every helper those
// flows use lives here (copies of the deleted amazon-music-logic.js
// originals). Since the teardown (#1356 M11) nothing remains host-side but
// the view machinery (main-process/web-session.js behind the ONE instance
// main-process/amazon-web-session.js owns) — even the diagnostic capture is
// this plugin's (debugCaptureGql below).
module.exports = {
  // ── The plugin library (#1356) ────────────────────────────────────────
  // Pure helpers and constants, evaluated once per resolver instance and
  // frozen by the loader. Every copy below mirrors its original (deleted
  // with the M11 teardown) in amazon-music-logic.js / amazon-web-player.js.
  // The copies whose flows
  // have moved (the track search in #1356 M5; the album search, album lookup
  // and artist images in M6; the playlist import in M7; the recommendations
  // in M8; the dmls bodies, the licence-refusal semantics, the MPD KID parse
  // and the telemetry envelope in M9; the sign-in verdict, the sign-in
  // window's completion gate, the prompt rule and the playback-limit mapping
  // in M10) are now the ONLY copy — the host's died with its flows. The rest
  // still serve the host-side flow that has not moved (the diagnostic
  // capture); each copy notes which, and dies when its flow moves in.
  _lib: function () {
    // The session this plugin drives — the id main.js registered the ONE
    // host instance under (registerWebSession('amazon-music', …)). The
    // plugin owns the knowledge of which session it drives.
    const SESSION = 'amazon-music';
    const GQL_URL = 'https://gql.music.amazon.com/';
    const CONFIG_URL = 'https://music.amazon.com/config.json';

    // The page flow's capture window: the bridge's load returns its
    // captures once the page's request burst goes quiet, never later than
    // this budget after the load finishes — the same 15s window the old
    // in-flow poll (60 × 250ms) allowed a slow page (and, since the host's
    // zero-capture fix, a page that has fired nothing yet waits this budget
    // rather than closing early).
    const PAGE_CAPTURE_BUDGET_MS = 15000;
    // The quiet window is explicit, NOT the host's 1000ms default: a COLD
    // view's first gql fires well after load-finish (boot + query is ~1-3s
    // on a warm view — amazon-web-player.js's old poll comment — and a cold
    // view pays the view mint and its config fetch first). Under the default
    // a cold view whose first gql lands >1s after its SECOND request would
    // come back captures: [] — "the page never fired the search", a breaker
    // tick. 2500ms past the last captured request keeps that late follow-up
    // inside the window — the gap the old poll's unconditional 15s coverage
    // existed to close.
    const PAGE_CAPTURE_QUIET_MS = 2500;
    // The album page's own stop condition and quiet window. The page fires
    // AlbumSeo (header-only) FIRST and the detail op can lag it by more than
    // one gap — the #1135 review class, where a lagging detail op read as a
    // bogus "0 of 12 tracks" miss — so the old in-flow poll waited it out to
    // the END of its 20s window. The load's capture now ends the moment the
    // DETAIL op itself lands: doneWhen (the host's data-only stop condition,
    // rule 5) names the operation-name value the plugin's matcher ranks
    // first, quoted so it can only match the gql body's operationName field —
    // a hornet rename of the op never matches and falls back to the quiet
    // window, and the judgement on the returned captures stays the plugin's
    // (the response's tracksConnection, never the name). The quiet window is
    // the FALLBACK, and it is sized to the renderer's catalog-step budget —
    // withCatalogTimeout gives the whole lookup CATALOG_STEP_TIMEOUT_MS
    // (8000ms, src/renderer/app.js; the plugin mirrors it as
    // ALBUM_JOB_STALE_MS below and cannot read the renderer constant), so
    // load + quiet must finish comfortably inside it: 4500ms past the last
    // capture keeps the pinned 4s detail-op lag inside while a page that
    // loads in ~2s still ends its window by ~7s, still capped by the shared
    // 15s budget.
    const ALBUM_CAPTURE_QUIET_MS = 4500;
    // The playlist page's own stop condition and quiet window — the same
    // two-mechanism rule as the album page's, sized for the import flow.
    // The window ends the moment the page's own playlistDetail op lands:
    // doneWhen (the host's data-only stop condition, rule 5) names the
    // operation-name value the plugin's matcher keys on (the SAME quoted
    // needle shape as the album's — the quoted JSON string can only match
    // the gql body's operationName field, never another operation's GraphQL
    // document text, and a hornet rename never matches and falls back to
    // the quiet window). That restores #1423's slow-subresource fix the
    // RIGHT way: on `main` the import went ahead the moment playlistDetail
    // was captured, and doneWhen ends the window AT the op — before
    // did-finish-load — instead of waiting out the 30s load budget for the
    // budget escape to fire. The quiet window is the FALLBACK for a
    // playlistDetail that never comes (deleted/private/other-region — or
    // renamed), and it may NOT be the shared 2.5s: the #1437 round-2 miss
    // had an early unrelated gql at 1s, did-finish-load at 4s and
    // playlistDetail at 4.5s — a 3.5s gap after the last capture that the
    // shared window closed on, reading a live playlist as "not found".
    // 4500ms — the album layer's calibrated reference (the same SPA
    // gql-burst page class, with a pinned 4s detail-op lag) — covers that
    // miss with margin. The import has no renderer step budget the way the
    // album catalog step does (it paginates up to 120s), so the window could
    // stretch to ~8s, but the only case that ever pays the full window is
    // the not-found/renamed miss whose answer is null either way — the
    // calibrated reference beats the headroom. Still capped by the shared
    // 15s budget; the found case pays nothing (doneWhen ends the window at
    // the match).
    const PLAYLIST_CAPTURE_QUIET_MS = 4500;
    const PLAYLIST_DETAIL_OP_NAME = 'playlistDetail';
    // The operation-name value the album page fires for the album's detail —
    // live-captured 2026-10 (variables.id = the ASIN). The doneWhen needle is
    // the quoted JSON value, so it cannot match inside another operation's
    // GraphQL document text (names there are unquoted), and a rename falls
    // back to the quiet window instead of matching the SEO sibling.
    const ALBUM_DETAIL_OP_NAME = 'AlbumDetailPage';

    // The playlist import's busy-backoff bound. The import's pagination
    // replays run PARALLEL-SAFE — after the load phase the page-flow queue is
    // free — so a queued page flow's load takes the host's readers/writer
    // gate WHILE the import paginates, and every sendPlaylistQuery through
    // that window answers { error: 'busy' }. A load holds the gate for its
    // whole navigation budget (loadTimeoutMs, 30s — the host default, since
    // the plugin's load passes no timeoutMs), so the backoff must OUTLAST
    // that budget or the import truncates on page-error (or fails the
    // lookup on 'busy') while the queued load is still holding the gate.
    // 30s + 15s of margin (the retry cadence plus scheduling jitter — the
    // worst case observes the busy the moment the navigation takes the gate)
    // covers any one load. The bound still ends: a genuinely stuck gate
    // fails the import honestly instead of hanging a 120s import's every
    // page on it.
    const PLAYLIST_BUSY_BACKOFF_MAX_MS = 45000;

    // The album catalog fallback on the renderer bounds each catalog step
    // (withCatalogTimeout / CATALOG_STEP_TIMEOUT_MS in src/renderer/app.js),
    // and getArtistImage bounds each chain step the same way
    // (ARTIST_IMAGE_STEP_TIMEOUT_MS in src/renderer/lib/artist-image-chain.js
    // — a Home or Search page can ask for 5-20 artist photos at once). An
    // album or artist-image job that waits behind the plugin's page-flow
    // chain longer than that budget has a caller that already moved on:
    // skip its page load and return the miss, so track resolution is not
    // starved behind catalog/image jobs. Mirrors the renderer budget on
    // purpose (#1135) — the plugin cannot read the renderer constant.
    const ALBUM_JOB_STALE_MS = 8000;

    // #1220: the plan is read from config.json. The TTLs are the host dmls
    // gate's (30 min / 1 min) — but only an UNLIMITED reading earns the long
    // one: getPlan explains why (the plugin cannot hear the plan-changed
    // event that refreshes the host's dmls cache).
    const PLAN_TTL_MS = 30 * 60 * 1000;
    const PLAN_UNKNOWN_TTL_MS = 60 * 1000;

    function notReady(reason, message) {
      const err = new Error(message || reason);
      err.reason = reason;
      return err;
    }

    // ── Walls and session cookies (the ONLY copies since #1356 M11 deleted
    // the host modules — M10 moved the host's sign-in/status flows here, the
    // teardown moved the diagnostic capture that owned the
    // originals) ───────────────────────────────────────────────────────────

    // Amazon's web player is not usable for search or play while it is still
    // on the account sign-in page or the post-login profile picker. Cookies
    // can already exist at that point; the URL is the signal that selection
    // finished.
    function pageBlocksPlayback(url) {
      const value = url || '';
      if (/\/identity\/who-is-listening/i.test(value)) return 'not-signed-in';
      if (/\/ap\/signin/i.test(value)) return 'not-signed-in';
      // The sign-in portal is every /ap/ path on an Amazon account host, not
      // only /ap/signin: 2FA (/ap/mfa), push approval and verification
      // (/ap/cvf/...), challenges and account fixes all come before the
      // session is usable (#1166).
      if (/^https?:\/\/[^/?#]*amazon\.[^/?#]+\/ap\//i.test(value)) return 'not-signed-in';
      return null;
    }

    // Which Amazon session cookies a jar holds, by NAME:
    //   'known'   — the auth cookies isSignedIn has always keyed on
    //               (at-main / sess-at-main / at-acb, prefix-matched);
    //   'rotated' — none of those, but another auth-shaped cookie (x-main, or
    //               any at-* / sess-at-*): Amazon renamed its cookies, and
    //               the session is still live;
    //   'none'    — signed out.
    function amazonAuthCookieState(names) {
      const list = Array.isArray(names) ? names.filter(n => typeof n === 'string') : [];
      if (list.some(n => /^(at-main|sess-at-main|at-acb)/.test(n))) return 'known';
      if (list.some(n => /^(x-main|at-|sess-at-)/.test(n))) return 'rotated';
      return 'none';
    }

    // Whether a URL is a music.amazon.com page (host equality — the sign-in
    // portal's URLs carry music.amazon.com in their return_to query, so a
    // substring match passes them).
    function isAmazonMusicPage(url) {
      try {
        return new URL(url).origin === 'https://music.amazon.com';
      } catch {
        return false;
      }
    }

    // ── The search URL and request matching (the ONLY copies since the M11
    // teardown deleted amazon-music-logic.js) ──────────────────────────────

    // A loose "Stations Warning" search misses the song, so both terms are
    // quoted — but quoting alone imposes phrase ORDER, and Amazon's matching is
    // order-sensitive in both directions (live-verified 2026-10 and again
    // 2026-12): Warning's "Stations" only surfaces as '"Stations" "Warning"'
    // while ХЛЕБ's "Яйца" only surfaces as '"ХЛЕБ" "Яйца"'. That is why a
    // search asks more than one question.
    //
    // The old answer was ONE query ORing both orders and a natural-language
    // by-clause. It is not a union: the LEADING clause sets the ranking and the
    // rest rewrites it, so the union is worse than its own first clause. Live
    // 2026-12, through this plugin on a signed-in Music Unlimited account, over
    // 52 tracks (one organ album's whole tracklist, which is the report behind
    // this change, plus the account's resolved sources and the search cases the
    // old union existed for) — how many put the right artist+title in the rows:
    //
    //   'track:"T" artist:"A"'                                     47
    //   '"A" "T"'                                                  46
    //   '"T" "A"'                                                  42
    //   '"T" by "A" OR "T" "A" OR "A" "T"'  (the old query)        41
    //   '"T" by "A"'                                              38
    //   '"A"' alone                                                20
    //
    // Inge Bønnerup's "Præludium D-dur (BuxWV 139)": 18 rows with the track at
    // row 1 for '"A" "T"', and ZERO for '"T" "A"' and for the old union —
    // that album resolved 2 of its 14 tracks. Reversal hurts the other way: the
    // title-first quoted order is the only one that finds Warning's "Stations"
    // and the long Japanese titles, while '"A" "T"' finds 9 tracks it cannot.
    // The by-clause finds nothing the two orders miss (its motivating track,
    // Backstabbed's "Out Of Body Experience", now surfaces only for
    // 'track:"…" artist:"…"' and for the artist alone), so it is gone rather
    // than kept as a third request.
    //
    // So a title+artist search sends TWO queries and merges them (the app's
    // matcher picks from the rows; noise is dropped there, as always):
    //   1. the field-scoped form — Amazon's own `field:"value"` search syntax,
    //      which its search box accepts and which answered most tracks at row 1
    //      (all 14 of that album, at row 1);
    //   2. the quoted title-first phrase pair, the only order that finds the
    //      title-first class above.
    // Together: 52 of 52, in two separate runs. Two gql replays instead of one,
    // in parallel-safe form — the price of an answer that is the whole list and
    // not the first clause's list. Either query failing fails the search (never a
    // partial answer: the half that failed may be the only half that had the
    // track, and a partial resolve is what the app caches as a miss).
    //
    // A free-text query (the Search page) stays one query: it is the user's own
    // words, already ordered. Returns [{ url, searchText, kind }] — searchText is
    // the exact string the page puts in variables.searchText, so the caller can
    // find its own request among everything the page fires. The songs tab is
    // always used: that is the page which fires the track search.
    const cleanSearchText = (value) => String(value || '').replace(/[\p{Cc}]+/gu, ' ');
    function amazonSongSearchUrls(input) {
      const opts = typeof input === 'string' ? { query: input } : (input || {});
      // Titles and artists are track metadata, not typed text: control
      // characters never belong in them. One surviving into searchText and
      // being normalized differently by hornet would leave the runner waiting
      // out its capture window for a request it can never match — one junk
      // string tripping the shared search breaker (the same fold
      // amazonArtistSearchUrl applies to a name). An embedded quote is stripped
      // for the same reason in reverse: it would end the phrase early.
      const term = (value) => cleanSearchText(value).replace(/"/g, '').trim();
      const title = term(opts.title);
      const artist = term(opts.artist);
      const texts = [];
      if (title && artist) {
        texts.push({ text: 'track:"' + title + '" artist:"' + artist + '"', kind: 'field' });
        texts.push({ text: '"' + title + '" "' + artist + '"', kind: 'quoted' });
      } else if (title || artist) {
        texts.push({ text: '"' + (title || artist) + '"', kind: 'text' });
      } else {
        texts.push({ text: cleanSearchText(opts.query).trim(), kind: 'text' });
      }
      const out = [];
      for (const entry of texts) {
        if (!entry.text) continue;
        let url;
        try {
          url = 'https://music.amazon.com/search/' + encodeURIComponent(entry.text) + '/songs';
        } catch (e) {
          // A lone surrogate in metadata makes encodeURIComponent throw; a
          // query that malformed is garbage, not a search — miss, never an
          // exception (the callers' catch would cache it as a noMatch).
          continue;
        }
        out.push({ url, searchText: entry.text, kind: entry.kind });
      }
      return out;
    }

    // The structured track search: the internal gql's PER-FIELD form of the
    // same search — `searchTracks(searchOptions: { searchFilters: [{ field,
    // query }], limit })`. It is the shape Amazon's documented Music Web API
    // exposes (developer.amazon.com/docs/music/API_web_search*.html: SearchTrackFilter /
    // TrackFieldType, `name`, `artistName`, `isrc`, …), and the internal gql
    // behind music.amazon.com takes it too — live-verified 2026-12 on a
    // signed-in session: `name`, `artistName` and `isrc` filter exactly, an
    // unknown `field` folds to a free match, and the nodes carry the same Track
    // entity the spec search returns (contributingArtists, album.shortTitle,
    // images, parentalSettings). The documented partner API itself is out of
    // reach for us — it wants an LWA token plus a Security Profile ID the
    // Amazon Music service has enabled (closed beta), not the user's web
    // session — but its schema is this one.
    //
    // Why it is tried first, and why the two quoted queries stay: ONE request
    // answers what the page-fired pair answers, and at least as well. Live
    // 2026-12 over the 52-track sample (the organ album, the account's resolved
    // sources, the old union's cases): this found 52/52 (51 by a strict
    // single-artist comparison — the one difference is the split "Philip
    // Bailey, Phil Collins" credit the app's own matcher folds), where the
    // quoted pair found 52/52 over two requests, and the `track:"T"
    // artist:"A"` string form missed five tracks this returns (Warning's
    // "Stations" at row 1 among them). But the WEB APP NEVER FIRES THIS
    // OPERATION — no `searchTracks` document exists in the hornet bundle (the
    // page only fires SpecSearchSeeMorePage / SpecSearchPage) — so it is not
    // covered by the page's own request contract and Amazon can gate or rename
    // it independently of the web UI. It is therefore an OPTIMISATION with the
    // page-fired pair as its fallback (structuredTrackSearch), never the only
    // path: a failure marks it off for a minute and the pair answers, so a
    // gated field costs one extra request a minute rather than one per resolve.
    //
    // The filter values are JSON-escaped, and JSON string syntax is GraphQL
    // string syntax for everything a title or artist name holds (\", \n,
    // \uXXXX), so a quote in a title cannot break out of the literal.
    const STRUCTURED_SEARCH_RETRY_MS = 60 * 1000;
    function amazonStructuredTrackQuery({ title, artist, limit = 100 } = {}) {
      const literal = (value) => JSON.stringify(String(value == null ? '' : value));
      const filters = [];
      if (title) filters.push('{ field: "name", query: ' + literal(title) + ' }');
      if (artist) filters.push('{ field: "artistName", query: ' + literal(artist) + ' }');
      if (!filters.length) return null;
      return 'query ParachordTrackSearch { searchTracks(searchOptions: { limit: ' + Number(limit) + ', searchFilters: [' + filters.join(', ') + '] }) { pageInfo { hasNextPage } edges { node { __typename id title duration contributingArtists { edges { role node { name } } } album { id title shortTitle } images { url width height imageType } parentalSettings { hasExplicitLanguage } } } } }';
    }

    // The structured answer -> the same rows every other search maps. An ABSENT
    // (or null) searchTracks envelope is a miss for THIS path and benches it —
    // the caller falls back to the page-fired queries. A present envelope with
    // no edges is not a verdict either: the caller asks the page-fired pair too
    // (an empty answer is the shape a silently degraded filter takes) and does
    // not bench the field.
    function tracksFromStructuredSearch(data) {
      const connection = data && data.searchTracks;
      if (!connection || typeof connection !== 'object') return { tracks: [], envelope: false };
      const edges = Array.isArray(connection.edges) ? connection.edges : [];
      return { tracks: edges.map(trackFromGqlEdge).filter(Boolean), envelope: true };
    }

    // The search request the page fired for OUR query — matched on
    // variables.searchText (case-insensitive equality), NOT the
    // operationName: the text is unique among the page's requests and
    // survives an operation rename. Only the TRACK spec is accepted by
    // default: an album/artist/playlist spec for the same text is a
    // different entity whose ASIN must never reach playback — an album-shaped
    // edge maps to a track-shaped row and a self-titled release passes the
    // confidence gate, the album-ASIN failure the DOM-era exclusion dance
    // existed to prevent. A body with no specType at all is accepted (older
    // deploys). With { anySpec: true } the first searchText match of ANY spec
    // is returned — used only to detect "the page searched our text, but the
    // wanted spec never came" (the grace decision), never for replay.
    function amazonSpecSearchRequest(bodies, searchText, { anySpec = false, spec = 'track' } = {}) {
      const wanted = String(searchText || '').trim().toLowerCase();
      if (!wanted) return null;
      for (const raw of (Array.isArray(bodies) ? bodies : [])) {
        let parsed;
        try { parsed = JSON.parse(raw); } catch (e) { continue; }
        const batch = Array.isArray(parsed) ? parsed : [parsed];
        for (const req of batch) {
          const vars = req && req.variables;
          if (!vars || typeof vars.searchText !== 'string') continue;
          if (String(vars.searchText).trim().toLowerCase() !== wanted) continue;
          if (anySpec || vars.specType == null || vars.specType === spec) return req;
        }
      }
      return null;
    }

    // The albums tab of the same spec search (the plugin's albumSearch
    // capability). ONE quoted pair, artist first: an album search is one album
    // and the album tab is not the track search's order lottery — live
    // 2026-12, the artist-first pair returned the album (and its siblings, e.g.
    // all six Buxtehude Orgelværker volumes) where the old OR union returned one
    // row, so there is nothing for a second request to buy here. A free-text
    // query is the user's own words, passed through trimmed. (The host copy in
    // amazon-music-logic.js died with the host-side album search — this is the
    // only one now.)
    function amazonAlbumSearchUrl(input) {
      const opts = typeof input === 'string' ? { query: input } : (input || {});
      const term = (value) => cleanSearchText(value).replace(/"/g, '').trim();
      const title = term(opts.title);
      const artist = term(opts.artist);
      const q = title && artist
        ? '"' + artist + '" "' + title + '"'
        : title || artist
          ? '"' + (title || artist) + '"'
          : cleanSearchText(opts.query).trim();
      if (!q) return null;
      let url;
      try {
        url = 'https://music.amazon.com/search/' + encodeURIComponent(q) + '/albums';
      } catch (e) {
        return null;
      }
      return { url, searchText: q };
    }

    // The artists tab URL for an artist NAME (the artist-image chain passes a
    // bare name, never the search object's title/artist pair). The name is
    // quoted like the single-artist album query: Amazon's matching is
    // order/phrase-sensitive, and a quoted name is the closest thing to an
    // exact-name search the page offers. Returns { url, searchText } (searchText
    // is what the page puts in variables.searchText, so the runner can find its
    // own request), null when there is nothing to search.
    function amazonArtistSearchUrl(artistName) {
      // The name is track metadata, not typed text: control characters never
      // belong in it. One surviving into searchText and being normalized
      // differently by hornet would leave the runner waiting out its capture
      // window for a request it can never match — one junk name tripping the
      // shared search breaker.
      const name = String(artistName || '').replace(/"/g, '').replace(/[\p{Cc}]+/gu, ' ').trim();
      if (!name) return null;
      const q = '"' + name + '"';
      let url;
      try {
        url = 'https://music.amazon.com/search/' + encodeURIComponent(q) + '/artists';
      } catch (e) {
        // A lone surrogate in metadata makes encodeURIComponent throw; a name
        // that malformed is garbage, not a search — miss, never an exception.
        return null;
      }
      return { url, searchText: q };
    }

    // The album page lives at /albums/<ASIN> — a 10-char uppercase ASIN,
    // unlike the long token playlist ids use. The gql search response carries
    // node.url with a ?ref= tracker; both that and the bare canonical form
    // yield the ASIN.
    function amazonAlbumAsinFromUrl(url) {
      const m = String(url || '').match(/music\.amazon\.com\/albums\/([A-Za-z0-9]{10})(?:[/?#]|$)/i);
      return m ? m[1].toUpperCase() : null;
    }

    // ── Spec-search request templates (replay-first) ────────────────────────
    // Within a deploy+session the page's own captured request is reusable: a
    // search replays it with the variables patched from the still-warm view —
    // no page load, and replays run in parallel. Any template miss (none,
    // stale, view cold/parked, replay error) falls back to the chained page
    // flow, whose capture re-mints.

    // Hard cap on template age, past which the page flow runs anyway: session
    // headers (csrf-ts rotation) have no verified TTL, so fresh means low-risk
    // rather than exactly right.
    const SPEC_TEMPLATE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

    function makeSpecSearchTemplate({ url, headers, body, capturedAt }) {
      if (!url || !headers || !body || typeof body !== 'object') return null;
      if (!(body.extensions && body.extensions.persistedQuery && body.extensions.persistedQuery.sha256Hash)) return null;
      if (!(body.variables && typeof body.variables === 'object')) return null;
      return JSON.parse(JSON.stringify({
        url,
        headers,
        body,
        capturedAt: typeof capturedAt === 'number' ? capturedAt : Date.now()
      }));
    }

    function specTemplateIsFresh(template, now) {
      if (!template || typeof template !== 'object') return false;
      if (typeof template.url !== 'string' || !template.url) return false;
      if (!template.headers || typeof template.headers !== 'object') return false;
      if (!(template.body && template.body.variables && template.body.extensions)) return false;
      const at = typeof template.capturedAt === 'number' ? template.capturedAt : 0;
      return (typeof now === 'number' ? now : Date.now()) - at < SPEC_TEMPLATE_MAX_AGE_MS;
    }

    // A deep clone of the template's request body with the search variables
    // patched. Everything else — firstLimit, feature flags, the APQ hash —
    // stays byte-identical to the capture.
    function specBodyWithVars(body, { searchText, specType } = {}) {
      const out = JSON.parse(JSON.stringify(body || {}));
      if (!out.variables || typeof out.variables !== 'object') out.variables = {};
      if (searchText != null) out.variables.searchText = searchText;
      if (specType != null) out.variables.specType = specType;
      return out;
    }

    // The structural-failure circuit breaker: after 3 consecutive structural
    // failures it opens for 10 min, failing fast instead of burning the
    // capture window on every search of a resolution run (which would starve
    // everything else sharing the host's load chain). After the cooldown the
    // next search is a probe; any success closes it.
    function createSearchBreaker({ threshold = 3, cooldownMs = 10 * 60 * 1000, now = Date.now } = {}) {
      let failures = 0;
      let openUntil = 0;
      const open = () => failures >= threshold && now() < openUntil;
      return {
        allows: () => !open(),
        isProbe: () => failures >= threshold && now() >= openUntil,
        recordFailure() {
          failures += 1;
          if (failures >= threshold) openUntil = now() + cooldownMs;
        },
        recordSuccess() {
          failures = 0;
          openUntil = 0;
        },
        state: () => ({ failures, openUntil, open: open() })
      };
    }

    // The per-instance page-flow queue, the plugin's mirror of the host's
    // own load-chain lanes (createLaneQueue in main-process/web-session.js,
    // whose #1423 semantics these are): one job at a time — real page
    // navigation on the shared view and the single webRequest listener slot
    // — in TWO LANES. A FOREGROUND job (something the user is waiting on,
    // such as a playlist they opened) starts before every queued BACKGROUND
    // job (the spec searches, album lookups, artist-photo jobs); FIFO within
    // a lane; a running job is never interrupted. A job that throws rejects
    // its own promise only; the queue moves on.
    function createLaneQueue() {
      const lanes = { foreground: [], background: [] };
      let running = false;
      const pump = () => {
        if (running) return;
        const job = lanes.foreground.shift() || lanes.background.shift();
        if (!job) return;
        running = true;
        Promise.resolve()
          .then(job.fn)
          .then(job.resolve, job.reject)
          .then(() => { running = false; pump(); });
      };
      return {
        run(fn, { lane = 'background' } = {}) {
          return new Promise((resolve, reject) => {
            lanes[lane === 'foreground' ? 'foreground' : 'background'].push({ fn: fn, resolve: resolve, reject: reject });
            pump();
          });
        },
        // Jobs waiting (not counting the one running), per lane.
        pending() {
          return { foreground: lanes.foreground.length, background: lanes.background.length };
        },
        isRunning() { return running; }
      };
    }

    // ── Replay plumbing ──────────────────────────────────────────────────────

    // Diagnostic for the miss log: the gql operations the page fired. When
    // hornet renames the search, every search reads as "never searched" —
    // this turns that into a one-line diagnosis.
    function capturedOperationNames(bodies) {
      const names = new Set();
      for (const raw of (Array.isArray(bodies) ? bodies : [])) {
        let parsed;
        try { parsed = JSON.parse(raw); } catch (e) { continue; }
        const batch = Array.isArray(parsed) ? parsed : [parsed];
        for (const req of batch) {
          if (req && req.operationName) names.add(String(req.operationName));
        }
      }
      return [...names];
    }

    // Headers to copy onto the replayed gql fetch. The request the page made
    // is authoritative (x-api-key, csrf-*, music-territory, x-amzn-*); the
    // browser adds cookies (credentials: 'include') and origin/referer/sec-*
    // itself, and setting them from JS is either forbidden or wrong.
    const GQL_REPLAY_DROP_HEADERS = new Set([
      'cookie', 'origin', 'referer', 'user-agent', 'accept-encoding', 'accept-language',
      'sec-fetch-dest', 'sec-fetch-mode', 'sec-fetch-site', 'sec-fetch-user',
      'sec-ch-ua', 'sec-ch-ua-mobile', 'sec-ch-ua-platform', 'host', 'connection',
      'content-length'
    ]);

    function amazonGqlFetchHeaders(headers) {
      const out = {};
      for (const [k, v] of Object.entries(headers || {})) {
        if (!GQL_REPLAY_DROP_HEADERS.has(String(k).toLowerCase())) out[k] = v;
      }
      return out;
    }

    // HTTP 294 is the gql server's PARTIAL-SUCCESS status: a resolver for one
    // field failed, the response carries `errors` for that path, and `data`
    // still holds everything else. It is not always a refusal. A community
    // playlist (/user-playlists/<id>) answers playlistDetail with 294 to
    // Amazon's own page, because playlist.capabilities.setOnDemand calls a
    // collaborators service that fails (500) for a playlist the user doesn't
    // own, while data.playlist (title, tracks, pageInfo) is complete, and the
    // page renders it (live-captured 2026-11-15, #1423). Other 294s carry no
    // usable data: a Prime account's MusicHomePage, and a home walk with
    // firstLimit above 20. So a 294 is accepted only by a flow that asks, and
    // only when its own predicate finds the data it needs (`acceptPartial`
    // (parsed)); every other non-200 is a failure carrying its status (the
    // host's music-home fallback reads that status — nothing else opts in).
    // This is the plugin's copy of amazon-music-logic.js's rule (the host
    // copy serves the host's remaining replay flows); the playlist import is
    // the only flow here that passes a predicate (#1356 M7).
    const GQL_PARTIAL_STATUS = 294;

    // The replay's raw { status, text } (or { error }) -> { parsed } or
    // { error, status? } (and { partial: true } for an accepted 294). Pure,
    // so the status rules are unit-tested; replayGql below is the caller.
    function gqlReplayOutcome(replay, { acceptPartial = null } = {}) {
      if (!replay || replay.error) return { error: (replay && replay.error) || 'Amazon gql query failed' };
      const status = replay.status;
      const failed = () => ({ error: 'Amazon gql query failed (' + status + ')', status: status });
      const partialAllowed = status === GQL_PARTIAL_STATUS && typeof acceptPartial === 'function';
      if (status !== 200 && !partialAllowed) return failed();
      let parsed = null;
      try { parsed = JSON.parse(replay.text); } catch (e) { /* leave null */ }
      if (status !== 200) {
        // A partial answer the flow can't use (or that isn't JSON) is the plain
        // failure, status and all.
        let usable = false;
        try { usable = !!(parsed && acceptPartial(parsed)); } catch (e) { usable = false; }
        return usable ? { parsed: parsed, partial: true } : failed();
      }
      if (!parsed) return { error: 'Amazon gql response was not JSON' };
      if (Array.isArray(parsed.errors) && parsed.errors.length && !parsed.data) {
        return { error: String((parsed.errors[0] || {}).message || 'Amazon gql query error') };
      }
      return { parsed: parsed };
    }

    // The playlist flow's partial-answer predicate: data.playlist present,
    // with track edges where playlistEdgesFromGql finds them. A null
    // playlist, or one with no track rows block, is not a playlist we can
    // import.
    function playlistPartialIsUsable(parsed) {
      const data = parsed && parsed.data;
      return !!(data && data.playlist && Array.isArray(playlistEdgesFromGql(data)));
    }

    // ── The track mapper (shared by the spec search and the playlist import:
    // both responses return the same Track entity. The host's twin copy,
    // playlistTrackFromGqlEdge, died with the playlist import's move — this
    // is the only one) ─────────────────────────────────────────────────

    function gqlPrimaryImageUrl(images) {
      const list = (Array.isArray(images) ? images : []).filter(i => i && i.url);
      const widest = (l) => (l.length ? l.reduce((a, b) => ((b.width || 0) >= (a.width || 0) ? b : a)) : null);
      return (widest(list.filter(i => i.imageType === 'PRIMARY')) || widest(list) || {}).url || null;
    }

    // Amazon renders the explicit tag as a marker INSIDE the title text
    // ("Kunnioita [Explicit]") — the gql Track node carries no explicit
    // field. Strip a TRAILING bracketed/parenthesized "explicit" marker (the
    // only shape Amazon uses) and report it, so the edge mapper can set the
    // flag the payload lacks. A bare word ("Sexually Explicit") is the
    // track's real title and is left alone.
    function stripAmazonTitleMarker(title) {
      const raw = String(title || '');
      const m = raw.match(/^(.*?)\s*[[(]\s*explicit\s*[\])]\s*$/i);
      if (!m) return { title: raw.trim(), explicit: false };
      return { title: m[1].trim(), explicit: true };
    }

    // The joined artist credit: the PRIMARY-role artists, else every named
    // artist.
    function gqlPrimaryArtistNames(connection) {
      const artists = (connection && Array.isArray(connection.edges)) ? connection.edges : [];
      const primary = artists.filter(a => a && a.node && a.node.name && a.role === 'PRIMARY');
      const all = artists.filter(a => a && a.node && a.node.name);
      const chosen = primary.length ? primary : all;
      return chosen.map(a => a.node.name).join(', ');
    }

    // Only Track entities import: the response asks for __typename, and an
    // album/artist-spec edge (an Album node) must never become a track — an
    // album ASIN in the track slot passes the confidence gate on self-titled
    // releases. Absent __typename is allowed.
    function trackFromGqlEdge(edge) {
      const node = edge && edge.node;
      if (!node || !node.id || !node.title) return null;
      if (node.__typename && node.__typename !== 'Track') return null;
      const artist = gqlPrimaryArtistNames(node.contributingArtists);
      if (!artist) return null;
      const cleaned = stripAmazonTitleMarker(node.title);
      if (!cleaned.title) return null;
      const album = node.album || {};
      return {
        asin: node.id,
        title: cleaned.title.slice(0, 200),
        artist: artist.slice(0, 200),
        album: String(album.shortTitle || album.title || '').slice(0, 200),
        albumAsin: album.id || null,
        albumArt: gqlPrimaryImageUrl(node.images) || null,
        duration: typeof node.duration === 'number' ? node.duration : 0,
        explicit: cleaned.explicit
      };
    }

    // The SpecSearchSeeMorePage response -> the searchTracks result. The
    // response answers with data.specificationSearch.result[], the spec
    // result carrying edges[] whose nodes are the same Track entity the
    // playlist detail returns. A miss is a present envelope with no usable
    // edges; an ABSENT envelope (hornet renamed the field) is a structural
    // failure — the caller must throw not-ready, never cache a 30-day
    // noMatch. (The host's copy died with its track search; this is the
    // only one now.)
    function searchTracksFromGql(data) {
      const search = data && data.specificationSearch;
      if (!search || typeof search !== 'object') return { tracks: [], envelope: false };
      const results = Array.isArray(search.result) ? search.result : [];
      let spec = null;
      for (const r of results) {
        if (r && Array.isArray(r.edges) && r.edges.length) { spec = r; break; }
      }
      if (!spec) {
        for (const r of results) {
          if (r && Array.isArray(r.edges)) { spec = r; break; }
        }
      }
      const tracks = ((spec && spec.edges) || [])
        .map(trackFromGqlEdge)
        .filter(Boolean);
      return { tracks, envelope: true };
    }

    // ── The album catalog (M6: album search, album detail, artist images) ───
    // The album-spec SpecSearchSeeMorePage response and the AlbumDetailPage
    // response (both shapes live-verified 2026-10 via the page's own
    // requests, replayed verbatim like the track search). These are the only
    // copies — the host's died with the album/artist flows.

    // The album-spec response's Album node → the searchAlbums row. Only
    // Album nodes map: a Track edge in the album slot is the same
    // ASIN-in-the-wrong-slot failure the track parser guards against, in
    // reverse. The node carries no releaseDate/trackCount in the search spec
    // (the plugin contract allows both null), and its own url carries a
    // ?ref= tracker — the canonical album URL (the form lookupAlbum parses)
    // is minted from the ASIN.
    function albumFromGqlSearchNode(node) {
      if (!node || node.__typename !== 'Album' || !node.id) return null;
      const artist = gqlPrimaryArtistNames(node.contributingArtists);
      if (!artist) return null;
      const cleaned = stripAmazonTitleMarker(node.title || node.shortTitle || '');
      if (!cleaned.title) return null;
      return {
        asin: node.id,
        name: cleaned.title.slice(0, 200),
        artist: artist.slice(0, 200),
        albumArt: gqlPrimaryImageUrl(node.images) || null,
        url: 'https://music.amazon.com/albums/' + node.id,
        explicit: cleaned.explicit || !!(node.parentalSettings && node.parentalSettings.hasExplicitLanguage)
      };
    }

    // The album-spec response → the searchAlbums rows. Same envelope
    // semantics as searchTracksFromGql: a miss is a present envelope with no
    // usable edges; an absent envelope (hornet renamed the field) is
    // structural.
    function searchAlbumsFromGql(data) {
      const search = data && data.specificationSearch;
      if (!search || typeof search !== 'object') return { albums: [], envelope: false };
      const results = Array.isArray(search.result) ? search.result : [];
      let spec = null;
      for (const r of results) {
        if (r && Array.isArray(r.edges) && r.edges.length) { spec = r; break; }
      }
      if (!spec) {
        for (const r of results) {
          if (r && Array.isArray(r.edges)) { spec = r; break; }
        }
      }
      const albums = ((spec && spec.edges) || [])
        .map(e => albumFromGqlSearchNode(e && e.node))
        .filter(Boolean);
      return { albums, envelope: true };
    }

    // Mirrors normalizeArtistName in src/renderer/lib/album-catalog.js (the
    // normalization the Deezer step of the artist-image chain matches on):
    // case, diacritic marks, a leading "The", "&" and punctuation are folded
    // away. Kept as a local copy — the plugin cannot depend on renderer
    // sources.
    function amazonNormalizeArtistName(name) {
      let out = String(name || '');
      try { out = out.normalize('NFKD').replace(/\p{M}/gu, ''); } catch (e) { /* old engines */ }
      return out.toLowerCase().replace(/^the\s+/, '').replace(/&/g, 'and').replace(/[^\p{L}\p{N}]+/gu, '');
    }

    // One artist-spec edges[] entry → { asin, name, imageUrl }. Only Artist
    // nodes map: a Track/Album/Station edge in the artist slot is the
    // ASIN-in-the-wrong-slot failure the track and album parsers guard
    // against, and a misfiled entity here would pin the wrong photo on the
    // artist for 90 days (the renderer persists artist images). The photo pick
    // is the widest PROFILE image (the square artist photo; BACKGROUND is a
    // wide banner — albums use PRIMARY, artists do not have one), else the
    // widest image overall. Only a bare https URL on Amazon's m.media-amazon
    // CDN qualifies: the photo goes into the persisted cache, so anything
    // else — another host (a third-party tracking pixel would persist and
    // load on every render) or a query string (Amazon has never signed these;
    // a '?' would be new, and a credential-bearing URL must not be stored) —
    // is skipped. imageUrl is null when the artist has no usable photo at
    // all — the caller reports a miss for that artist, never another
    // artist's photo.
    function artistFromGqlSearchNode(node) {
      if (!node || node.__typename !== 'Artist' || !node.id || !node.name) return null;
      const usable = (Array.isArray(node.images) ? node.images : [])
        .filter(i => i && typeof i.url === 'string' && /^https:\/\/m\.media-amazon\.com\//i.test(i.url) && !i.url.includes('?'));
      const widest = (l) => (l.length ? l.reduce((a, b) => ((b.width || 0) >= (a.width || 0) ? b : a)) : null);
      const picked = widest(usable.filter(i => i.imageType === 'PROFILE')) || widest(usable);
      return { asin: node.id, name: String(node.name).slice(0, 200), imageUrl: picked ? picked.url : null };
    }

    // The identity key for a name → ARTIST hop, where the match decides whose
    // catalogue is read rather than which photo is shown: case, diacritics and
    // punctuation folded, but a leading "The" and "&" KEPT. They are
    // cosmetic for a photo pick and are exactly what folds two different
    // artists into one key — "Cure"/"The Cure", "Band"/"The Band",
    // "Used"/"The Used" — and Amazon's own ranking puts the folded twin
    // first ('warning' leads with 'The Warning', the case the photo lookup's
    // comment records), so the lenient fold would play a namesake's popular
    // songs. The plugin plays exactly the artist it was asked about, or
    // nothing.
    function amazonArtistIdentityKey(name) {
      let out = String(name || '');
      try { out = out.normalize('NFKD').replace(/\p{M}/gu, ''); } catch (e) { /* old engines */ }
      return out.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    }

    // The artist-spec response → the artist whose normalized name equals the
    // requested one: { artist: { asin, name, imageUrl } | null, envelope }.
    // Same envelope semantics as searchAlbumsFromGql. The edges are ranked by
    // Amazon and the top hit is not always the exact name ('warning' leads
    // with 'The Warning', and both fold to the same key anyway). The match
    // comes only from the FIRST node whose normalized name equals the
    // requested one — never from another artist the search happened to rank
    // higher, however similar ('Fates Warning' is not 'Warning'). The one
    // matcher serves both callers: the artist photo (searchArtistImageFromGql,
    // the LENIENT fold — a photo is cosmetic) and the artist entry the
    // top-songs flow needs ({ strict: true }, the identity fold above).
    function artistMatchFromGqlSearch(data, artistName, { strict = false } = {}) {
      const search = data && data.specificationSearch;
      if (!search || typeof search !== 'object') return { artist: null, envelope: false };
      const results = Array.isArray(search.result) ? search.result : [];
      let spec = null;
      for (const r of results) {
        if (r && Array.isArray(r.edges) && r.edges.length) { spec = r; break; }
      }
      if (!spec) {
        for (const r of results) {
          if (r && Array.isArray(r.edges)) { spec = r; break; }
        }
      }
      const artists = ((spec && spec.edges) || [])
        .map(e => artistFromGqlSearchNode(e && e.node))
        .filter(Boolean);
      const key = strict ? amazonArtistIdentityKey : amazonNormalizeArtistName;
      const wanted = key(artistName);
      if (!wanted) return { artist: null, envelope: true };
      const match = artists.find(a => key(a.name) === wanted);
      return { artist: match || null, envelope: true };
    }

    // The artist-spec response → the artist's photo URL, or null (the artist
    // image chain's answer; artistMatchFromGqlSearch does the matching).
    function searchArtistImageFromGql(data, artistName) {
      const out = artistMatchFromGqlSearch(data, artistName);
      return { url: (out.artist && out.artist.imageUrl) || null, envelope: out.envelope };
    }

    // Write-shaped gql names (a replay would repeat the action on the user's
    // account) never become album-detail candidates, and never get replayed
    // by the diagnostic capture's subject matcher (gqlRequestIsAboutSubject
    // shares the same two shapes — #1356 M11 moved the capture into the
    // plugin with its helpers).
    const GQL_WRITE_OP = /^(?:add|remove|delete|update|set|put|create|follow|unfollow|like|unlike|save|record|log|report|send|post|mark)[A-Z_]|^track[A-Z]/;
    const GQL_MUTATION_NAME = /mutation/i;

    // The album-detail candidates the album page fired for OUR album. The
    // page fires AlbumDetailPage as variables.id = the ASIN (live-captured
    // 2026-10), but it also fires OTHER reads whose variables carry the
    // ASIN: AlbumSeo (the header-only op — its response has data.album with
    // title/trackCount but no tracksConnection) arrives FIRST on a real page,
    // and an unrelated read that happens to carry the ASIN may too. So
    // first-arrival must not win: candidates are ranked — detail-named, then
    // album-named, then (with { anyName: true }, the hornet-rename hedge)
    // any read carrying the ASIN — and the caller verifies the REPLAY
    // carries data.album.tracksConnection (albumTracksConnectionIn) before
    // accepting one.
    function amazonAlbumDetailCandidates(bodies, asin, { anyName = false } = {}) {
      const wanted = String(asin || '').toUpperCase();
      if (!wanted || wanted === 'UNDEFINED' || wanted === 'NULL') return [];
      const detail = [];
      const named = [];
      const other = [];
      for (const raw of (Array.isArray(bodies) ? bodies : [])) {
        let parsed;
        try { parsed = JSON.parse(raw); } catch (e) { continue; }
        const batch = Array.isArray(parsed) ? parsed : [parsed];
        for (const req of batch) {
          const opName = String((req && req.operationName) || '');
          if (GQL_WRITE_OP.test(opName) || GQL_MUTATION_NAME.test(opName)) continue;
          if (/^\s*mutation\b/.test(String((req && req.query) || ''))) continue;
          const vars = req && req.variables;
          if (!vars || typeof vars !== 'object') continue;
          if (String(vars.id || '').toUpperCase() !== wanted) continue;
          if (/detail/i.test(opName)) detail.push(req);
          else if (/album/i.test(opName)) named.push(req);
          else if (anyName) other.push(req);
        }
      }
      return [...detail, ...named, ...other];
    }

    // Whether a replayed response IS the album detail: data.album carrying a
    // tracksConnection with an edges array (empty edges are fine — a pre-order /
    // fully-delisted album still comes from the detail op; the header-only
    // AlbumSeo response has data.album WITHOUT tracksConnection).
    function albumTracksConnectionIn(data) {
      const album = data && data.album;
      const tc = album && album.tracksConnection;
      return !!(tc && Array.isArray(tc.edges));
    }

    // One tracksConnection.edges[] entry → the album track row. Per-track
    // contributingArtists (a VA compilation keeps its own artists), the
    // title-marker strip, trackNumber, seconds duration.
    function albumTrackFromGqlEdge(edge) {
      const node = edge && edge.node;
      if (!node || !node.id || !node.title) return null;
      if (node.__typename && node.__typename !== 'Track') return null;
      const artist = gqlPrimaryArtistNames(node.contributingArtists);
      if (!artist) return null;
      const cleaned = stripAmazonTitleMarker(node.title);
      if (!cleaned.title) return null;
      return {
        asin: node.id,
        title: cleaned.title.slice(0, 200),
        artist: artist.slice(0, 200),
        duration: typeof node.duration === 'number' ? node.duration : 0,
        trackNumber: typeof node.trackNumber === 'number' ? node.trackNumber : null,
        explicit: cleaned.explicit || !!(node.parentalSettings && node.parentalSettings.hasExplicitLanguage)
      };
    }

    // The album detail response numbers tracks per disc (1..n, 1..m — verified
    // on 2-disc, 3-disc and 100-track sets) but carries no discNumber field
    // anywhere: a trackNumber that does not advance past the previous one
    // starts a new disc. Rows without a trackNumber keep discNumber null (the
    // plugin contract has it "when known").
    function assignDiscNumbers(tracks) {
      let disc = 1;
      let prev = 0;
      for (const t of tracks) {
        if (typeof t.trackNumber === 'number') {
          if (t.trackNumber <= prev) disc += 1;
          prev = t.trackNumber;
          t.discNumber = disc;
        } else {
          t.discNumber = null;
        }
      }
      return tracks;
    }

    // The AlbumDetailPage response's data.album → the lookupAlbum row. The
    // tracksConnection has no pageInfo at all (a 100-track album answers all
    // 100 edges in one response — live-verified), so unlike playlistDetail
    // there is no continuation to follow; trackCount above the edge count is
    // logged by the caller as a truncation, the way a short playlist page is.
    // Returns { album, envelope }: data.album null is a legitimate not-found
    // (deleted / other region), a data object with no 'album' field at all is
    // a hornet rename (structural — the caller throws instead of reporting a
    // miss).
    function albumDetailFromGql(data) {
      if (!data || typeof data !== 'object' || !('album' in data)) {
        return { album: null, envelope: false };
      }
      const album = data.album;
      if (!album || typeof album !== 'object') return { album: null, envelope: true };
      const artist = gqlPrimaryArtistNames(album.contributingArtists);
      const cleaned = stripAmazonTitleMarker(album.title || album.shortTitle || '');
      const edges = (album.tracksConnection && Array.isArray(album.tracksConnection.edges))
        ? album.tracksConnection.edges : [];
      const tracks = assignDiscNumbers(edges.map(albumTrackFromGqlEdge).filter(Boolean));
      return {
        album: {
          asin: album.id || null,
          // The full title (editions distinguish releases), not shortTitle.
          name: (cleaned.title || album.shortTitle || '').slice(0, 200),
          artist: artist.slice(0, 200) || null,
          albumArt: gqlPrimaryImageUrl(album.images) || null,
          releaseDate: typeof album.releaseDate === 'string' ? album.releaseDate : null,
          trackCount: typeof album.trackCount === 'number' ? album.trackCount : tracks.length,
          url: album.id ? 'https://music.amazon.com/albums/' + album.id : null,
          explicit: cleaned.explicit || !!(album.parentalSettings && album.parentalSettings.hasExplicitLanguage),
          tracks
        },
        envelope: true
      };
    }

    // ── An artist's popular songs (capabilities.artistTopTracks) ─────────────
    // The artist's "Popular Songs" list lives at
    // https://music.amazon.com/browse/tracks/artist/<artist ASIN>/popular-songs
    // and the page fires ONE read for it — TopSongsPage, live-captured
    // 2026-12 from Pink Floyd's page:
    //
    //   variables  { id: <artist ASIN>, firstLimit: 20, isAuthenticated }
    //   answer     data.artist.tracks { edges[] of Track nodes,
    //                                  pageInfo { hasNextPage, token } }
    //
    // The nodes are the SAME Track entity the searches return, so the rows
    // map with the shared trackFromGqlEdge (a Track-spec guard included: an
    // Album/Artist edge in the track slot must never become a song). Two
    // differences from a search's edges, both live-verified: the nodes carry
    // NO `duration` (a search's is seconds, and this contract speaks ms), so
    // the answer leaves the length out entirely — the playbar reads the real
    // one as the track plays, never a guessed or wrong-unit one — and the
    // connection paginates by pageInfo.token passed back as the `afterCursor`
    // variable (firstLimit is honored to at least 100, unlike the home
    // connection's ceiling at 20; the walk still pages rather than trusting
    // one big request).
    const TOP_SONGS_OP = 'TopSongsPage';
    // The page asks for 20 rows; the walk asks for its own limit on the first
    // page and follows the token only when a caller wants more. Bounded like
    // every other connection walk here.
    const TOP_SONGS_MAX_PAGES = 3;
    const TOP_SONGS_DEFAULT_LIMIT = 10;
    const TOP_SONGS_MAX_LIMIT = 100;
    // An artist's popular list is Amazon's ranking of the artist's catalogue,
    // not the account's own data: it changes over weeks, not seconds. Kept 30
    // min like the recommendations' parsed home (RECOMMENDATIONS_CACHE_TTL_MS),
    // so Spinoff's top-ups and a re-press of Play do not each pay a page load.
    // A successful EMPTY answer is a real answer and is kept too (the same
    // rule as every other cache here); failures are never cached.
    const TOP_SONGS_CACHE_TTL_MS = 30 * 60 * 1000;
    const TOP_SONGS_CACHE_MAX = 50;
    // A name → artist ASIN mapping is stable metadata (an artist's ASIN never
    // changes), so it is kept far longer than the list itself. A MISS is kept
    // for 1h only: Amazon's artist ranking/coverage does change for the
    // obscure end, and an artist that appears there later must be found
    // without waiting a day.
    const ARTIST_ASIN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
    const ARTIST_ASIN_MISS_TTL_MS = 60 * 60 * 1000;
    const ARTIST_ASIN_CACHE_MAX = 200;

    // The artist's popular-songs page URL. The ASIN shape is checked only
    // loosely (alphanumeric, a sane length): a stricter 10-char rule would
    // reject any future id shape and turn a working artist into a miss, while
    // a malformed one would only 404 into a not-ready load failure.
    function amazonTopSongsUrl(artistAsin) {
      const id = String(artistAsin || '').trim().toUpperCase();
      if (!/^[A-Z0-9]{5,32}$/.test(id)) return null;
      return 'https://music.amazon.com/browse/tracks/artist/' + id + '/popular-songs';
    }

    // The page's own TopSongsPage request among captured bodies: matched on
    // the operation name AND variables.id (the artist ASIN), never on
    // first-arrival — the page fires other reads carrying the same id. A
    // write-shaped operation never matches (a replay would repeat an action
    // on the account), and with the hornet-rename hedge the LAST read
    // carrying the artist id is the fallback; the replay's parse proves which
    // one answered.
    function amazonTopSongsRequest(bodies, artistAsin) {
      const wanted = String(artistAsin || '').trim().toUpperCase();
      if (!wanted) return null;
      let named = null;
      let other = null;
      for (const raw of (Array.isArray(bodies) ? bodies : [])) {
        let parsed;
        try { parsed = JSON.parse(raw); } catch (e) { continue; }
        const batch = Array.isArray(parsed) ? parsed : [parsed];
        for (const req of batch) {
          const opName = String((req && req.operationName) || '');
          if (GQL_WRITE_OP.test(opName) || GQL_MUTATION_NAME.test(opName)) continue;
          if (/^\s*mutation\b/.test(String((req && req.query) || ''))) continue;
          const vars = req && req.variables;
          if (!vars || typeof vars !== 'object') continue;
          if (String(vars.id || '').toUpperCase() !== wanted) continue;
          if (opName === TOP_SONGS_OP) named = req;
          else other = req;
        }
      }
      return named || other;
    }

    // A deep clone of a TopSongsPage request body with the artist, page size
    // and cursor patched. Everything else — isAuthenticated, the feature
    // flags, extensions with the APQ hash — stays byte-identical to the
    // capture (the "replay verbatim" rule: the page's own isAuthenticated is
    // the session's truth, never ours to assert).
    function topSongsBodyWithVars(body, { artistAsin, firstLimit, afterCursor } = {}) {
      const out = JSON.parse(JSON.stringify(body || {}));
      if (!out.variables || typeof out.variables !== 'object') out.variables = {};
      const id = String(artistAsin || '').trim().toUpperCase();
      if (id) out.variables.id = id;
      if (Number.isFinite(firstLimit)) out.variables.firstLimit = firstLimit;
      if (afterCursor != null) out.variables.afterCursor = afterCursor;
      else delete out.variables.afterCursor;
      return out;
    }

    // The TopSongsPage response → the next page of an artist's popular songs.
    // Only a PRESENT connection is an answer: `artist.tracks` with an
    // `edges` array. Everything else is structural — no `data.artist` (a
    // hornet rename), `artist: null` (an id Amazon doesn't know: with the
    // strict name hop that means our own ASIN is wrong, and a partial answer's
    // null must not be memoized as a real empty), no `tracks` key, or a
    // connection with no `edges` (a rename inside the connection, which would
    // otherwise read as "no top tracks" for 30 minutes). The caller throws
    // not-ready for all of them, never an empty list. `artist.tracks: null` is
    // the one real empty answer (an artist with nothing popular to list).
    function topSongsFromGql(data) {
      if (!data || typeof data !== 'object' || !('artist' in data)) return { tracks: [], nextCursor: null, envelope: false };
      const artist = data.artist;
      if (!artist || typeof artist !== 'object' || !('tracks' in artist)) return { tracks: [], nextCursor: null, envelope: false };
      const tracks = artist.tracks;
      if (tracks === null) return { tracks: [], nextCursor: null, envelope: true, empty: true };
      if (!tracks || typeof tracks !== 'object' || !Array.isArray(tracks.edges)) return { tracks: [], nextCursor: null, envelope: false };
      const edges = tracks.edges;
      const pageInfo = (tracks && tracks.pageInfo) || {};
      const nextCursor = pageInfo.hasNextPage && typeof pageInfo.token === 'string' && pageInfo.token
        ? pageInfo.token
        : null;
      return {
        tracks: edges.map(trackFromGqlEdge).filter(Boolean),
        nextCursor: nextCursor,
        envelope: true
      };
    }

    // ── The playlist import (M7) ────────────────────────────────────────────
    // The playlist page's own request, response and pagination (the shapes
    // live-verified 2026-10 against a 977-track playlist; see
    // docs/architecture/amazon-music.md, "Playlist import" — every sentence
    // there is a requirement). These are the only copies — the host's died
    // with the flow's move off amazon-web-player.js.

    // A playlist page lives at /playlists/<id> (shared/brand playlists),
    // /my/playlists/<id> (the user's own) or /user-playlists/<id> (the
    // share-link shape for user-created playlists). The id is a long token —
    // PP… (brand), a bare hex uuid, or a dashed uuid — not the 10-char ASIN
    // a track uses (brand playlists use those too). The id class must accept
    // dashes: a dashed-uuid id truncated at its first dash never matches the
    // page's own playlistDetail request (variables.id), and the import times
    // out into "Playlist not found".
    function amazonPlaylistIdFromUrl(url) {
      const m = String(url || '').match(/music\.amazon\.com\/(?:my\/)?(?:user-)?playlists\/([A-Za-z0-9-]+)/i);
      return m ? m[1] : null;
    }

    // The page fetches its playlist via a persisted GraphQL query (APQ)
    // against gql.music.amazon.com: {operationName: 'playlistDetail',
    // variables: {id, firstLimit: 100, ...}, extensions: {persistedQuery:
    // {sha256Hash}}}. The hash renumbers on every hornet redeploy, so nothing
    // is hardcoded: the request the page itself made for OUR playlist is
    // captured and replayed verbatim. Given the captured request bodies
    // (strings), return the parsed playlistDetail request for our playlist id,
    // or null when the page never made one (deleted / private / other
    // region — or the operation was renamed).
    function amazonPlaylistDetailRequest(bodies, playlistId) {
      const wanted = String(playlistId || '').toLowerCase();
      for (const raw of (Array.isArray(bodies) ? bodies : [])) {
        let parsed;
        try { parsed = JSON.parse(raw); } catch (e) { continue; }
        const batch = Array.isArray(parsed) ? parsed : [parsed];
        for (const req of batch) {
          if (!req || req.operationName !== 'playlistDetail') continue;
          const id = req.variables && req.variables.id;
          if (!id) continue;
          if (wanted && String(id).toLowerCase() !== wanted) continue;
          return req;
        }
      }
      return null;
    }

    // The gql response's data.playlist -> the lookupPlaylist result shape.
    // Picks the cover (imageType PRIMARY, else the widest) and a best-effort
    // owner. Returns null when data.playlist is null (deleted / private /
    // other region). The rows map with the shared trackFromGqlEdge — the
    // playlistDetail response returns the same Track entity the spec search
    // does (album is shortTitle: the detail response has no full album
    // title; the detail edges carry no images, so albumArt is null there).
    function playlistFromGql(data) {
      const playlist = data && data.playlist;
      if (!playlist) return null;
      const cover = gqlPrimaryImageUrl(playlist.images);
      const curator = playlist.curator;
      const owner = (curator && typeof curator === 'object' && curator.name) || (typeof curator === 'string' ? curator : null);
      const tracks = (playlist.tracks && Array.isArray(playlist.tracks.edges))
        ? playlist.tracks.edges.map(trackFromGqlEdge).filter(Boolean)
        : [];
      return {
        id: playlist.id,
        name: playlist.title || 'Amazon Music Playlist',
        owner,
        albumArt: cover,
        trackCount: typeof playlist.trackCount === 'number' ? playlist.trackCount : tracks.length,
        tracks
      };
    }

    // The connection's pageInfo, when the response carries one. hasNextPage
    // null = absent; endCursor null = absent. Returns null when there is no
    // pageInfo at all.
    function playlistPageInfoFromGql(data) {
      const tracks = data && data.playlist && data.playlist.tracks;
      const pageInfo = tracks && tracks.pageInfo;
      if (!pageInfo || typeof pageInfo !== 'object') return null;
      const endCursor = pageInfo.endCursor == null ? null : String(pageInfo.endCursor);
      const hasNextPage = typeof pageInfo.hasNextPage === 'boolean' ? pageInfo.hasNextPage : null;
      // token is the page's OWN continuation state (a composite base64
      // blob) — the value the next request passes as afterCursor.
      // Live-verified 2026-10: the token advances the pages; the Relay-style
      // endCursor is a decoy the server ignores (it answers page 1 again),
      // the dependent blob alone errors, and every other variable name is
      // dropped. Only the composite token advances, page over page.
      const token = typeof pageInfo.token === 'string' && pageInfo.token ? pageInfo.token : null;
      return { hasNextPage, endCursor, token };
    }

    // The response's track edges. The playlistDetail envelope is
    // data.playlist.tracks.edges; a continuation operation may answer with a
    // different envelope, so fall back to a bounded scan for any edges[]
    // whose nodes look like playlist rows (id + title).
    function playlistEdgesFromGql(data) {
      const tracks = data && data.playlist && data.playlist.tracks;
      if (tracks && Array.isArray(tracks.edges)) return tracks.edges;
      const looksLikeRow = (edges) =>
        Array.isArray(edges) && edges.some(e => e && e.node && e.node.id && e.node.title);
      const scan = (value, depth) => {
        if (depth > 4 || !value || typeof value !== 'object') return null;
        if (looksLikeRow(value.edges)) return value.edges;
        for (const key of Object.keys(value)) {
          const found = scan(value[key], depth + 1);
          if (found) return found;
        }
        return null;
      };
      return scan(data, 0);
    }

    // Follow a playlist's own pagination to the end of the list. The gql
    // server serves one page per request however high firstLimit is raised
    // (100 rows observed at firstLimit 500), and the ONLY continuation it
    // accepts is the response's pageInfo.token passed as the afterCursor
    // variable — each response's own token drives the next page. Pure except
    // the injected fetchPage (one gql page by token: { error } or { data })
    // and now() (the time cap) — the poller pattern, so every stop condition
    // is unit-testable.
    //
    // Progress is judged on RAW edges, never mapped tracks (review feedback
    // on #1072): a page that is entirely delisted rows (node:null) maps to
    // zero tracks but still advances — later pages can exist after a label
    // pulls its catalog — and a duplicate track that happens to be first on
    // two consecutive pages is not a repeated window. The per-edge cursor
    // (position-encoded, present even on node:null edges) distinguishes a
    // genuine advance from the same window served again.
    //
    // Returns { playlist, pages, stop }:
    //   'complete'    — every row merged (tracks >= trackCount)
    //   'exhausted'   — the server is out of pages (no token / hasNextPage false)
    //   'page-error'  — fetchPage answered an error (a later page may exist)
    //   'empty-page'  — a page with zero raw edges
    //   'no-advance'  — a page starting at the same cursor as the previous one
    //   'page-limit'  / 'time-limit' — the caps
    //   'no-playlist' — the first page has no playlist (deleted/private/region)
    // Every stop keeps what was merged; rows are appended, never deduped
    // (cursor pages tile exactly, and a likes playlist CAN legitimately hold
    // the same track at two positions).
    async function paginatePlaylistTracks({ firstPageData, fetchPage, maxPages = 40, maxMs = 120000, now = Date.now, log = () => {} }) {
      const playlist = playlistFromGql(firstPageData);
      if (!playlist) return { playlist: null, pages: 0, stop: 'no-playlist' };
      const firstEdges = playlistEdgesFromGql(firstPageData) || [];
      let lastFirstCursor = firstEdges.length && firstEdges[0] && firstEdges[0].cursor != null
        ? String(firstEdges[0].cursor) : null;
      let pageInfo = playlistPageInfoFromGql(firstPageData);
      const startedAt = now();
      let pages = 0;
      let stop = null;
      while (!stop) {
        if (playlist.tracks.length >= playlist.trackCount) { stop = 'complete'; break; }
        if (!pageInfo || !pageInfo.token || pageInfo.hasNextPage === false) { stop = 'exhausted'; break; }
        if (pages >= maxPages) { stop = 'page-limit'; break; }
        if (now() - startedAt >= maxMs) { stop = 'time-limit'; break; }
        pages += 1;
        const page = await fetchPage(pageInfo.token);
        if (!page || page.error) { stop = 'page-error'; break; }
        const data = page.data;
        const edges = (data && playlistEdgesFromGql(data)) || [];
        if (!edges.length) { stop = 'empty-page'; break; }
        const firstCursor = edges[0] && edges[0].cursor != null ? String(edges[0].cursor) : null;
        if (firstCursor != null && firstCursor === lastFirstCursor) { stop = 'no-advance'; break; }
        lastFirstCursor = firstCursor;
        let mappedAdded = 0;
        for (const edge of edges) {
          const track = trackFromGqlEdge(edge);
          if (track) {
            playlist.tracks.push(track);
            mappedAdded++;
          }
        }
        const info = data ? playlistPageInfoFromGql(data) : null;
        if (info) pageInfo = info;
        const respCount = data && data.playlist && data.playlist.trackCount;
        if (typeof respCount === 'number' && respCount > playlist.trackCount) playlist.trackCount = respCount;
        log(`page ${pages}: +${edges.length} rows (+${mappedAdded} tracks, ${playlist.tracks.length}/${playlist.trackCount})`);
      }
      return { playlist, pages, stop };
    }

    // ── The bought tracks (#1494): what a Prime account plays ────────────────
    // A track bought from Amazon plays on any plan; only Music Unlimited plays
    // the rest of the catalog. Amazon's search never says what the account
    // owns (every search Track reads purchaseContext.isPurchased false, bought
    // ones included); the library does. The Purchased page (/my/purchases)
    // loads one gql operation, LibraryPurchasedPageQuery (variables
    // firstLimit 50, isAuthenticated; live-captured 2026-11-21), answering
    // data.user.purchased: a connection of Track nodes, each with
    // purchaseContext.isPurchased true and its catalog ASIN as the node id,
    // which is what the stream request plays. It pages by pageInfo.token as
    // afterCursor (a 365-track library: 8 pages, ending on hasNextPage
    // false). The Songs page (/my/songs, LikedSongsPage) lists bought and
    // liked songs together and was the first candidate; the Purchased page
    // lists only what was bought.
    const OWNED_PAGE_URL = 'https://music.amazon.com/my/purchases';
    const OWNED_OPERATION = 'LibraryPurchasedPageQuery';
    // How long a loaded list stands: purchases change rarely, and a new one
    // shows after this or a restart. The session generation drops it sooner.
    const OWNED_TTL_MS = 3 * 60 * 60 * 1000;
    // The walk's caps: 40 pages of the page's own 50 is 2000 bought songs
    // (a page took about 0.6s live); the time cap keeps a slow library from
    // holding the background lane.
    const OWNED_MAX_PAGES = 40;
    const OWNED_MAX_MS = 90000;

    // A bought Track's catalog ASIN: the node id, else the /tracks/<ASIN>/
    // url (the same ASIN, for a node whose id is shaped differently).
    function ownedTrackAsin(node) {
      const ASIN = /^[A-Z0-9]{10}$/;
      if (node && typeof node.id === 'string' && ASIN.test(node.id)) return node.id;
      const m = node && typeof node.url === 'string' && node.url.match(/\/tracks\/([A-Z0-9]{10})(?:[/?#]|$)/);
      return m ? m[1] : null;
    }

    // The library response's song connection: the first { edges } whose
    // nodes are Tracks, found by a bounded scan (the envelope's own path
    // was never relied on, the way playlistEdgesFromGql treats continuation
    // pages). null when the response carries no such connection at all.
    function ownedSongsConnection(data) {
      const isTrackEdge = (e) => e && e.node && typeof e.node === 'object'
        && (e.node.__typename === 'Track' || 'purchaseContext' in e.node);
      let emptyConnection = null;
      const scan = (value, depth) => {
        if (depth > 5 || !value || typeof value !== 'object') return null;
        if (Array.isArray(value.edges)) {
          if (value.edges.some(isTrackEdge)) return value;
          if (!value.edges.length && !emptyConnection) emptyConnection = value;
        }
        for (const key of Object.keys(value)) {
          if (key === 'edges') continue;
          const found = scan(value[key], depth + 1);
          if (found) return found;
        }
        return null;
      };
      return scan(data, 0) || emptyConnection;
    }

    // One library page → { tracks, nextCursor, firstCursor, rawCount,
    // envelope }. tracks are the BOUGHT ones only (trackFromGqlEdge's row
    // with the catalog ASIN): every row of the Purchased page says so, and a
    // row that doesn't (a liked-only song, a node without a
    // purchaseContext) is never taken as bought. nextCursor is pageInfo.token, the
    // continuation the playlist pages and the home connection also take as
    // afterCursor (the Relay endCursor is a decoy there), when hasNextPage
    // allows it. envelope false means the response had no song connection
    // at all: a renamed operation or field, never "owns nothing".
    // The purchased copy's library object id (COID) from a library row's
    // playParams ("mrn:1.0:library:track:objectid:<id>"), or null. The library
    // locker streams a purchase by it (#1612).
    const OWNED_COID_RE = /^mrn:1\.0:library:track:objectid:([^\s/?#]+)$/;
    function ownedTrackCoid(node) {
      const id = node && node.playParams && node.playParams.id;
      const m = typeof id === 'string' ? OWNED_COID_RE.exec(id) : null;
      return m ? m[1] : null;
    }

    function ownedTracksFromLibraryGql(data) {
      const conn = ownedSongsConnection(data);
      if (!conn) return { tracks: [], nextCursor: null, firstCursor: null, rawCount: 0, envelope: false };
      const edges = conn.edges;
      const tracks = [];
      for (const edge of edges) {
        const node = edge && edge.node;
        if (!node || !node.purchaseContext || node.purchaseContext.isPurchased !== true) continue;
        const asin = ownedTrackAsin(node);
        if (!asin) continue;
        const row = trackFromGqlEdge({ ...edge, node: { ...node, id: asin } });
        if (!row) continue;
        const coid = ownedTrackCoid(node);
        tracks.push(coid ? { ...row, coid } : row);
      }
      const pageInfo = conn.pageInfo && typeof conn.pageInfo === 'object' ? conn.pageInfo : {};
      const token = typeof pageInfo.token === 'string' && pageInfo.token ? pageInfo.token : null;
      const nextCursor = pageInfo.hasNextPage === false ? null : token;
      const firstCursor = edges.length && edges[0] && edges[0].cursor != null ? String(edges[0].cursor) : null;
      return { tracks, nextCursor, firstCursor, rawCount: edges.length, envelope: true };
    }

    // Walk the library to the end, keeping the bought tracks, deduped by
    // ASIN. Pure but for the injected fetchPage (one page by cursor:
    // { error } or { data }) and now(), like paginatePlaylistTracks. Stops:
    //   'exhausted'  — no next cursor (the end of the library)
    //   'page-error' — a page answered an error
    //   'not-envelope' — a later page was not a song connection
    //   'empty-page' — a page with no rows
    //   'no-advance' — the same page served again (its first row's cursor
    //                  repeats, or the cursor sent came back unchanged)
    //   'page-limit' / 'time-limit' — the caps
    // The first page must be an envelope (the caller checks): a later stop
    // keeps what was merged, so a partial list still plays what it has.
    async function paginateOwnedTracks({ firstPageData, fetchPage, maxPages = OWNED_MAX_PAGES, maxMs = OWNED_MAX_MS, now = Date.now }) {
      const first = ownedTracksFromLibraryGql(firstPageData);
      const byAsin = new Map();
      const add = (rows) => { for (const t of rows) if (!byAsin.has(t.asin)) byAsin.set(t.asin, t); };
      add(first.tracks);
      let cursor = first.nextCursor;
      let lastFirstCursor = first.firstCursor;
      let pages = 1;
      let stop = null;
      const startedAt = now();
      while (!stop) {
        if (!cursor) { stop = 'exhausted'; break; }
        if (pages >= maxPages) { stop = 'page-limit'; break; }
        if (now() - startedAt >= maxMs) { stop = 'time-limit'; break; }
        pages += 1;
        const page = await fetchPage(cursor);
        if (!page || page.error) { stop = 'page-error'; break; }
        const parsed = ownedTracksFromLibraryGql(page.data);
        if (!parsed.envelope) { stop = 'not-envelope'; break; }
        if (!parsed.rawCount) { stop = 'empty-page'; break; }
        if (parsed.firstCursor != null && parsed.firstCursor === lastFirstCursor) { stop = 'no-advance'; break; }
        lastFirstCursor = parsed.firstCursor;
        add(parsed.tracks);
        if (parsed.nextCursor === cursor) { stop = 'no-advance'; break; }
        cursor = parsed.nextCursor;
      }
      return { tracks: Array.from(byAsin.values()), pages, stop };
    }

    // Folded for matching: case, accents and punctuation away (the explicit
    // marker is already off a parsed title).
    function ownedFold(s) {
      let out = String(s || '');
      try { out = out.normalize('NFKD').replace(/\p{M}/gu, ''); } catch (e) { /* old engines */ }
      return out.toLowerCase().replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    }

    // The bought tracks a search asks for. An { artist, title } query (a
    // resolve) matches when the titles and the artists each contain one
    // another, folded, either way round (resolve's own gate then decides, as
    // it does for a catalog search); a missing side matches anything. A
    // string query (the Search page) matches when every word of it is in
    // the track's title, artist or album. Capped, in the list's own order.
    function ownedTracksMatching(tracks, query, { limit = 30 } = {}) {
      const list = Array.isArray(tracks) ? tracks : [];
      const both = (a, b) => !!a && !!b && (a.indexOf(b) !== -1 || b.indexOf(a) !== -1);
      let test;
      if (typeof query === 'string') {
        const words = ownedFold(query).split(' ').filter(Boolean);
        if (!words.length) return [];
        test = (t) => {
          const hay = ' ' + ownedFold([t.title, t.artist, t.album].join(' ')) + ' ';
          return words.every((w) => hay.indexOf(w) !== -1);
        };
      } else {
        const title = ownedFold(query && query.title);
        const artist = ownedFold(query && query.artist);
        if (!title && !artist) return [];
        test = (t) => (!title || both(ownedFold(t.title), title)) && (!artist || both(ownedFold(t.artist), artist));
      }
      return list.filter(test).slice(0, limit);
    }

    // The bought copy's COID for a track (#1629). By the track's ASIN first;
    // on Music Unlimited, resolution plays a catalog copy, often another
    // release than the one bought, so then by the song: the same title
    // (folded, whole: "Overthrown (Live)" is another recording) and an artist
    // that contains the other, folded, either way round (a credit that names
    // more artists). Several copies: the closest length, and none more than
    // OWNED_LENGTH_SLACK_S off when both lengths are known (another
    // recording, not this song). Only rows with a COID; null when none fits.
    const OWNED_LENGTH_SLACK_S = 15;
    function ownedCoidFor(tracks, { asin, title, artist, duration } = {}) {
      const rows = (Array.isArray(tracks) ? tracks : []).filter((t) => t && t.coid);
      const byAsin = asin ? rows.find((t) => t.asin === asin) : null;
      if (byAsin) return byAsin.coid;
      const wantTitle = ownedFold(title);
      const wantArtist = ownedFold(artist);
      if (!wantTitle || !wantArtist) return null;
      const both = (a, b) => !!a && !!b && (a.indexOf(b) !== -1 || b.indexOf(a) !== -1);
      const same = rows.filter((t) => ownedFold(t.title) === wantTitle && both(ownedFold(t.artist), wantArtist));
      if (!same.length) return null;
      const length = typeof duration === 'number' && duration > 0 ? duration : null;
      if (length == null) return same[0].coid;
      let best = null;
      let bestGap = Infinity;
      for (const t of same) {
        const gap = typeof t.duration === 'number' && t.duration > 0 ? Math.abs(t.duration - length) : null;
        if (gap == null) { if (!best) best = t; continue; }
        if (gap <= OWNED_LENGTH_SLACK_S && gap < bestGap) { best = t; bestGap = gap; }
      }
      if (best && bestGap === Infinity && same.every((t) => typeof t.duration === 'number' && t.duration > 0)) return null;
      return best ? best.coid : null;
    }

    // ── Loves (#1559): the like and the likes list ────────────────────────────
    // Amazon's love signal is the track's LIKE (the Like/Unlike button on
    // every track row — a signal separate from the library: purchases and
    // playlists are not it, and nothing else in Parachord writes it). Live-
    // captured 2026-11-27 against the signed-in web session:
    // docs/architecture/amazon-music.md "Loves" — every sentence there is a
    // requirement.

    // The page that answers the likes list: /my/songs (the Songs page) fires
    // LikedSongsPage on load, one request, paginated by its pageInfo token
    // (the continuation the playlist pages and the purchased page also take
    // as afterCursor). The response's rows are ONLY likes (live-verified: a
    // 250-purchase account showed one overlap — a song both bought and
    // liked — across the whole list), but a row is still taken only when its
    // own likesContext says LIKE: the belt against a page that starts folding
    // purchases in (the visible Songs page lists both).
    const LIKED_SONGS_PAGE_URL = 'https://music.amazon.com/my/songs';
    const LIKED_SONGS_OPERATION = 'LikedSongsPage';
    // The page's own request replays verbatim — firstLimit 50 and all (a
    // continuation's firstLimit is ignored: the token encodes the window,
    // live-verified) — so 50 is the page size the manifest's `loves` declares.
    // The server caps every likes page at 99 rows whatever firstLimit asks
    // (live: 50/100/200/500/1000 all answered ≤99).
    const LIKED_SONGS_PAGE_SIZE = 50;

    // The like itself: the likeTrack mutation, as FULL TEXT — no persisted-query
    // hash. A hash renumbers on every hornet redeploy (the spec-template rule),
    // and no page fires the mutation on load, so there is no capture to harvest
    // a current hash from; the text path asks the server to resolve the
    // document itself (live-verified 2026-11-27: 200, data.setTrackLikeState.
    // track.likesContext.state echoes the state written; LIKE on an already-
    // liked track is idempotent).
    const LIKE_TRACK_MUTATION = 'mutation likeTrack($trackId: String!, $likeState: String!) { setTrackLikeState(trackId: $trackId, likeState: $likeState) { track { id likesContext { state } } } }';

    // The likeTrack request body for a track's catalog ASIN (likeState 'LIKE'
    // — Parachord never unloves, so nothing else is ever asked for).
    function likeTrackBody(asin) {
      return {
        operationName: 'likeTrack',
        variables: { trackId: String(asin), likeState: 'LIKE' },
        query: LIKE_TRACK_MUTATION
      };
    }

    // Whether a likeTrack reply says the like landed: the state Amazon
    // echoed back is the like (the caller hands the reply's `data`, what
    // replayGqlPatiently returns). Anything else (a gql error, a null track,
    // another state) is the caller's failure to raise.
    function likeTrackReplyOk(data) {
      const track = data && data.setTrackLikeState && data.setTrackLikeState.track;
      return !!(track && track.likesContext && track.likesContext.state === 'LIKE');
    }

    // The page's own LikedSongsPage request among captured bodies (the
    // amazonMusicHomeRequest pattern: operationName + a variables object), or
    // null when the page never fired it.
    function likedSongsRequest(bodies) {
      return amazonMusicHomeRequest(bodies, LIKED_SONGS_OPERATION);
    }

    // One likes page → { items, skipped, envelope }, each item the love
    // provider's shape ({ artist, title, album, lovedAt, source }). Amazon
    // publishes NO like dates and NO recency sort (sortBy: name only,
    // live-verified), so lovedAt is null on every row — the import walk keeps
    // them all and its cursor never advances, so every run re-reads the list
    // and the dedupe absorbs it. `source` is the row's own catalog record on
    // this service (the search mapper's shape, no credential): an imported
    // love arrives playable from Amazon at once. `playableAsins` decides
    // which rows carry one: null — every row plays (Music Unlimited); a Set
    // of ASINs — only those (every other plan: the bought ones; a source is a
    // promise this plug-in plays it, the same rule its searches follow, and a
    // row without one still lands, to resolve elsewhere like any other
    // track). The envelope needs the connection's own edges array (the
    // sibling parsers' rule): a connection with no edges is a renamed shape,
    // never "no likes at all".
    function lovedItemsFromLikedSongsGql(data, playableAsins) {
      const connection = data && data.user && data.user.tracks;
      const edges = connection && Array.isArray(connection.edges) ? connection.edges : null;
      const items = [];
      let skipped = 0;
      for (const edge of (edges || [])) {
        const state = edge && edge.node && edge.node.likesContext && edge.node.likesContext.state;
        if (state !== 'LIKE') { skipped++; continue; }
        const track = trackFromGqlEdge(edge);
        if (!track) { skipped++; continue; }
        const item = {
          artist: track.artist,
          title: track.title,
          album: track.album || '',
          lovedAt: null
        };
        if (playableAsins == null || playableAsins.has(track.asin)) {
          item.source = {
            title: track.title,
            artist: track.artist,
            album: track.album || '',
            duration: track.duration || 0,
            albumArt: track.albumArt || null,
            amazonAsin: track.asin,
            albumAsin: track.albumAsin || null,
            explicit: !!track.explicit
          };
        }
        items.push(item);
      }
      return { items, skipped, envelope: !!(connection && edges) };
    }

    // ── The recommendations (#1356 M8) ───────────────────────────────────────
    // The home page's MUSIC tab and the see-more route: the request, response
    // and pagination shapes (live-captured 2026-11; see
    // docs/architecture/amazon-music.md, "Recommendations" — every sentence
    // there is a requirement). These are the only copies — the host's died in
    // amazon-music-logic.js with the flow's move off amazon-web-player.js.

    // How long the parsed home-page sections stay fresh in the session cache:
    // the Recommendations page refreshes at most hourly, and a replay is not
    // free (a stale template costs a page load).
    const RECOMMENDATIONS_CACHE_TTL_MS = 30 * 60 * 1000;

    // Upper bound on cached see-more expansion pages (one entry per
    // section+cursor a user expanded; the map is dropped with the session
    // generation).
    const SEE_MORE_CACHE_MAX = 40;

    // The home-connection walk: the section pages are fetched with firstLimit
    // MUSIC_HOME_FIRST_LIMIT (live-verified 2026-11: the server honors it — the
    // page's own is 5, and 25/30/50/100 answer HTTP 294), and the walk stops
    // at MUSIC_HOME_MAX_PAGES no matter what the cursor says (a pathological
    // rotation could keep serving fresh offsets of re-ranked sections
    // forever).
    const MUSIC_HOME_FIRST_LIMIT = 20;
    const MUSIC_HOME_MAX_PAGES = 4;

    // The home pages the recommendations flow reads, in order. The music tab
    // is the first choice (no stations or audiobooks mixed in, #1310). A Prime
    // account's music tab is refused: its MusicHomePage answers HTTP 294 to
    // the page itself as well as to a replay, while the same account's full
    // home answers BrowseHomePage with 200, in the same envelope, and walks
    // the same way (firstLimit 5/10/20 and the offset cursor; live-verified
    // 2026-11-11, #1328). So a 294 on the music tab switches the session to
    // the full home.
    const AMAZON_HOMES = {
      music: { url: 'https://music.amazon.com/music', operationName: 'MusicHomePage' },
      browse: { url: 'https://music.amazon.com/', operationName: 'BrowseHomePage' }
    };
    const HOME_REFUSED_STATUS = 294;

    // The home page's playlists strategy — the "Playlists for You" section
    // (the user's mixes: "My Discovery Mix", "My Recent Plays and More", plus
    // curated playlists). A stable strategy URI (Amazon's own ids, the same
    // class of identifier as the see-more route path — NOT an APQ hash, which
    // would renumber per redeploy and must never be hardcoded). The home page
    // rotates its sections per load and often does not render this one; the
    // see-more route answers it regardless (live-verified 2026-11).
    const PLAYLISTS_SECTION_ID = 'uri:///recommendations/browse-home/browse-home_playlistStrategy';

    // One replay is bounded by the host's pageFetch timeout (12s); the
    // multi-page home walk additionally bounds the WHOLE walk with the same
    // budget — one slow page must not stretch a walk of four into a minute.
    const RECOMMENDATIONS_WALK_TIMEOUT_MS = 12000;

    // One recommendation item from a gql entity node. Only music entities
    // map; Audiobook / PodcastEpisode / PodcastShow / Station / merch nodes
    // are dropped at parse time (the replay stays verbatim, so
    // audiobooksEnabled / merchEnabled ride the page's own variables and the
    // parser keeps the music). URLs keep Amazon's ?ref= trackers OFF the item
    // (the node url carries one; the canonical form is what the host's URL
    // routing parses).
    function recommendationItemFromGqlNode(node) {
      if (!node || typeof node !== 'object') return null;
      const bareUrl = (u) => (typeof u === 'string' && u ? u.split('?')[0] : null);
      const artist = gqlPrimaryArtistNames(node.contributingArtists);
      if (node.__typename === 'Track') {
        const cleaned = stripAmazonTitleMarker(node.title || node.shortTitle || '');
        if (!node.id || !cleaned.title || !artist) return null;
        return {
          type: 'song',
          id: node.id,
          name: cleaned.title.slice(0, 200),
          artist: artist.slice(0, 200),
          imageUrl: gqlPrimaryImageUrl(node.images) || null,
          url: bareUrl(node.url),
          duration: typeof node.duration === 'number' ? node.duration : null
        };
      }
      if (node.__typename === 'Album') {
        const cleaned = stripAmazonTitleMarker(node.title || node.shortTitle || '');
        if (!node.id || !cleaned.title || !artist) return null;
        return {
          type: 'album',
          id: node.id,
          name: cleaned.title.slice(0, 200),
          artist: artist.slice(0, 200),
          imageUrl: gqlPrimaryImageUrl(node.images) || null,
          url: bareUrl(node.url) || ('https://music.amazon.com/albums/' + node.id)
        };
      }
      if (node.__typename === 'Artist') {
        if (!node.id || !node.name) return null;
        // The artist-image pick (same rules as artistFromGqlSearchNode):
        // widest PROFILE else widest overall, bare m.media-amazon.com URLs
        // only.
        const usable = (Array.isArray(node.images) ? node.images : [])
          .filter(i => i && typeof i.url === 'string' && /^https:\/\/m\.media-amazon\.com\//i.test(i.url) && !i.url.includes('?'));
        const widest = (l) => (l.length ? l.reduce((a, b) => ((b.width || 0) >= (a.width || 0) ? b : a)) : null);
        const picked = widest(usable.filter(i => i.imageType === 'PROFILE')) || widest(usable);
        return {
          type: 'artist',
          id: node.id,
          name: String(node.name).slice(0, 200),
          imageUrl: picked ? picked.url : null,
          url: bareUrl(node.url) || ('https://music.amazon.com/artists/' + node.id)
        };
      }
      if (node.__typename === 'Playlist') {
        const name = node.title || node.name;
        if (!node.id || !name) return null;
        return {
          type: 'playlist',
          id: node.id,
          name: String(name).slice(0, 200),
          imageUrl: gqlPrimaryImageUrl(node.images) || null,
          url: bareUrl(node.url)
        };
      }
      return null;
    }

    // Find the page's own MusicHomePage among captured request bodies (the
    // MUSIC tab of the home page, https://music.amazon.com/music, fires it —
    // the music-only home; the full home at / fires BrowseHomePage with
    // stations and audiobooks mixed in). Matched on operationName — the page
    // fires exactly one op under this name (unlike SpecSearchSeeMorePage,
    // where the SAME operation carries the track/album/artist specs, which is
    // why the spec matcher matches on variables.searchText instead). The LAST
    // match wins: a re-render fires it again, and the freshest headers ride
    // the last one. Returns the request or null.
    // operationName picks the home: 'MusicHomePage' (the music tab, the
    // default) or 'BrowseHomePage' (the full home, the fallback for an
    // account whose music tab is refused, #1328).
    function amazonMusicHomeRequest(bodies, operationName = 'MusicHomePage') {
      let found = null;
      for (const raw of (Array.isArray(bodies) ? bodies : [])) {
        let parsed;
        try { parsed = JSON.parse(raw); } catch (e) { continue; }
        const batch = Array.isArray(parsed) ? parsed : [parsed];
        for (const req of batch) {
          if (req && req.operationName === operationName && req.variables && typeof req.variables === 'object') found = req;
        }
      }
      return found;
    }

    // The MusicHomePage response -> the recommendations provider shape:
    // { sections: [{ id: strategy uri, title, description, items }],
    // nextCursor, envelope }. nextCursor is the home connection's OFFSET
    // cursor (pageInfo.token: firstLimit-multiples — 5, 10, 20, 40 …,
    // live-verified 2026-11; hasNextPage gates it, the Relay-style endCursor
    // is a null decoy) — the page walk passes it back as the afterCursor
    // variable. EVERY section propagates — a station-only one has no mappable
    // items (a Station node never maps), so it disappears on its own; mixed
    // sections keep their mappable items. An absent data.browse (hornet
    // renamed the field) is envelope false — structural, the caller must
    // throw not-ready rather than cache a miss. data.t1r is skipped on
    // purpose (the user's station-mix top row — stations are not playable in
    // Parachord); data.genres is navigation chips, not things to play.
    function recommendationsFromMusicHome(data) {
      if (!data || typeof data !== 'object' || !('browse' in data)) {
        return { sections: [], nextCursor: null, envelope: false };
      }
      const conn = data.browse && data.browse.recommendationConnection;
      const edges = (conn && Array.isArray(conn.edges)) ? conn.edges : [];
      const sections = [];
      for (const edge of edges) {
        const node = edge && edge.node;
        if (!node || typeof node !== 'object' || !node.id) continue;
        const items = ((node.recommendedContent && Array.isArray(node.recommendedContent.edges)) ? node.recommendedContent.edges : [])
          .map(e => recommendationItemFromGqlNode(e && e.node))
          .filter(Boolean);
        if (!items.length) continue;
        const section = { id: String(node.id).slice(0, 300), title: null, items };
        if (typeof node.name === 'string' && node.name.trim()) section.title = node.name.trim().slice(0, 200);
        if (typeof node.description === 'string' && node.description.trim()) section.description = node.description.trim().slice(0, 300);
        sections.push(section);
      }
      const pageInfo = (conn && conn.pageInfo) || {};
      const nextCursor = pageInfo && pageInfo.hasNextPage && typeof pageInfo.token === 'string' && pageInfo.token
        ? pageInfo.token
        : null;
      return { sections, nextCursor, envelope: true };
    }

    // A deep clone of a MusicHomePage request body with the home-connection
    // pagination variables patched: firstLimit (the page's own is 5 — the
    // walk asks for 20, live-verified 2026-11: honored; 25/30/50/100 answer
    // HTTP 294) and afterCursor (the previous page's pageInfo.token; dropped
    // for page 1). Everything else — type: 'music-home', the feature flags,
    // extensions with the APQ hash — stays byte-identical to the capture
    // (the "replay verbatim" rule: audiobooksEnabled/merchEnabled ride the
    // page's own variables, so an audiobooks-only section simply disappears).
    function musicHomeBodyWithVars(body, { firstLimit, afterCursor } = {}) {
      const out = JSON.parse(JSON.stringify(body || {}));
      if (!out.variables || typeof out.variables !== 'object') out.variables = {};
      if (Number.isFinite(firstLimit)) out.variables.firstLimit = firstLimit;
      if (afterCursor != null) out.variables.afterCursor = afterCursor;
      else delete out.variables.afterCursor;
      return out;
    }

    // Merge a home-connection page walk into one section list:
    // first-appearance order, deduped by section id — the server re-ranks
    // sections per request, so an offset page can re-serve a section an
    // earlier page already carried (live-observed 2026-11: page 2 of a
    // firstLimit-20 walk re-served 3 of 5).
    function mergeMusicHomeSectionPages(pages) {
      const seen = new Set();
      const sections = [];
      for (const page of (Array.isArray(pages) ? pages : [])) {
        for (const section of ((page && page.sections) || [])) {
          if (!section || !section.id || seen.has(section.id)) continue;
          seen.add(section.id);
          sections.push(section);
        }
      }
      return sections;
    }

    // Find the page's own RecommenderSeeMorePage among captured bodies (the
    // see-more route's request). Matched on operationName, last match wins,
    // same reasoning as amazonMusicHomeRequest.
    function amazonSeeMoreRequest(bodies) {
      let found = null;
      for (const raw of (Array.isArray(bodies) ? bodies : [])) {
        let parsed;
        try { parsed = JSON.parse(raw); } catch (e) { continue; }
        const batch = Array.isArray(parsed) ? parsed : [parsed];
        for (const req of batch) {
          if (req && req.operationName === 'RecommenderSeeMorePage' && req.variables && typeof req.variables === 'object') found = req;
        }
      }
      return found;
    }

    // A section's strategy suffix: the last path segment of the recommender
    // uri ('uri:///recommendations/browse-home/<strategy>' — what the see-more
    // route URL and the see-more request's variables.id both key on). Accepts
    // the full uri or a bare strategy.
    function recommendationStrategyId(sectionId) {
      const raw = String(sectionId || '').split('?')[0];
      if (!raw) return null;
      const seg = raw.split('/').filter(Boolean).pop();
      return seg || null;
    }

    // The see-more page URL for a section: the SPA route the home page's
    // "See More" button navigates to (live-verified 2026-11), which fires
    // RecommenderSeeMorePage. Accepts the section's full uri or a bare
    // strategy.
    function amazonSeeMorePageUrl(sectionId) {
      const strategy = recommendationStrategyId(sectionId);
      if (!strategy) return null;
      return 'https://music.amazon.com/browse/music-items/home/recommendation/' + encodeURIComponent(strategy);
    }

    // The variables.id a section's see-more REQUEST carries. The see-more
    // page always prefixes the uri with browse-home — even for a music-home
    // strategy (a music-home section's own id is
    // uri:///recommendations/music-home/<strategy>, but its see-more request
    // asks for uri:///recommendations/browse-home/<strategy>, live-verified
    // 2026-11 on the page's own See More button) — so the echo guard and the
    // replay's id patch must use THIS id, never the section's own. Browse-home
    // ids (the playlists strategy) are already in this form and pass through
    // unchanged. Accepts the section's full uri or a bare strategy.
    function seeMoreSectionIdFor(sectionId) {
      const strategy = recommendationStrategyId(sectionId);
      if (!strategy) return null;
      return 'uri:///recommendations/browse-home/' + strategy;
    }

    // A deep clone of a see-more request body with the section variables
    // patched: id (the template was captured with a different section's uri)
    // and afterCursor (the previous page's pageInfo.token). Everything else —
    // firstLimit, feature flags, extensions with the APQ hash — stays
    // byte-identical to the capture.
    function seeMoreBodyWithVars(body, { sectionId, afterCursor } = {}) {
      const out = JSON.parse(JSON.stringify(body || {}));
      if (!out.variables || typeof out.variables !== 'object') out.variables = {};
      if (sectionId != null) out.variables.id = sectionId;
      if (afterCursor != null) out.variables.afterCursor = afterCursor;
      else delete out.variables.afterCursor;
      return out;
    }

    // The RecommenderSeeMorePage response -> { section, nextCursor, envelope
    // }: section is the provider's { title, items } for one expansion page,
    // nextCursor is pageInfo.token when hasNextPage (the offset cursor the
    // next request passes as afterCursor; endCursor is a decoy), null when
    // done. An absent data.recommender is envelope false — structural (hornet
    // rename), never a miss; a present connection with no usable node/edges
    // is a real "nothing more" (envelope true, section null).
    function recommendationsFromSeeMore(data) {
      if (!data || typeof data !== 'object' || !('recommender' in data)) {
        return { section: null, nextCursor: null, envelope: false };
      }
      const recommender = data.recommender;
      const edges = (recommender && Array.isArray(recommender.edges)) ? recommender.edges : [];
      const node = edges.length && edges[0] && edges[0].node;
      if (!node || typeof node !== 'object') return { section: null, nextCursor: null, envelope: true };
      const content = node.recommendedContent;
      const items = ((content && Array.isArray(content.edges)) ? content.edges : [])
        .map(e => recommendationItemFromGqlNode(e && e.node))
        .filter(Boolean);
      const pageInfo = (content && content.pageInfo) || {};
      const nextCursor = pageInfo && pageInfo.hasNextPage && typeof pageInfo.token === 'string' && pageInfo.token
        ? pageInfo.token
        : null;
      const section = { title: null, items };
      if (typeof node.name === 'string' && node.name.trim()) section.title = node.name.trim().slice(0, 200);
      return { section, nextCursor, envelope: true };
    }

    // ── The plan gate (#1220, #1494) ─────────────────────────────────────────
    // The plugin's own DRM gate (assertPlanPlaysAsin in getPlaybackManifest)
    // reads the same file for playback; these copies feed the plugin's own
    // search gate. UNLIMITED… → unlimited (the catalog plays), PRIME → prime,
    // anything else, missing or unreadable → unknown. Prime and unknown both
    // play only the account's bought tracks, which every Amazon plan covers,
    // so a format change on Amazon's side shows up as a message, never as
    // plays a plan may not cover.

    function isUnlimitedTier(tier) {
      return typeof tier === 'string' && /^UNLIMITED/i.test(tier.trim());
    }

    function amazonPlanFromTier(tier) {
      if (isUnlimitedTier(tier)) return 'unlimited';
      if (typeof tier === 'string' && tier.trim().toUpperCase() === 'PRIME') return 'prime';
      return 'unknown';
    }

    // config.json's tier: a plain string, or an object carrying it under
    // .name / .tier (amazonNativeSessionFromConfig's read, copied).
    function tierFromConfig(json) {
      const j = json && typeof json === 'object' ? json : {};
      if (typeof j.tier === 'string') return j.tier;
      if (j.tier && typeof j.tier === 'object') {
        if (typeof j.tier.name === 'string' && j.tier.name) return j.tier.name;
        if (typeof j.tier.tier === 'string' && j.tier.tier) return j.tier.tier;
      }
      return null;
    }

    // One wording for the refusal (the host's settings panel and tile show
    // the same messages from its own copy).
    // Every plan but Music Unlimited plays the account's bought tracks
    // (#1494): a purchase plays on any Amazon account. `unknown` is a free
    // Amazon Music account, or a plan Parachord couldn't read; either way it
    // plays only purchases, which every plan covers, so a format change on
    // Amazon's side shows as this message, never as plays a plan may not
    // cover.
    const AMAZON_PLAN_MESSAGES = {
      prime: "Amazon Prime: Parachord plays the songs you've bought from Amazon. Playing anything else from Amazon needs Music Unlimited.",
      unknown: "Parachord plays the songs you've bought from Amazon. Playing anything else from Amazon needs Music Unlimited, which Parachord couldn't find on your account."
    };

    function amazonPlanMessage(plan) {
      return AMAZON_PLAN_MESSAGES[plan] || null;
    }

    // The playbackLimit entry for the plugin's own plan reading (the mapping
    // src/renderer/lib/playback-limits.js's amazonPlaybackLimit ran on the
    // host's getStatus reply — the wording is unchanged): null when there is
    // no reading (signed out, or the read failed before the plugin knew),
    // unblocked with searchesHeldBack on unlimited (an upgrade from a blocked
    // reading must re-search). Every other plan (#1494) — Prime, a free
    // account, one Parachord couldn't read — is unblocked but ownedOnly:
    // Amazon plays, and the plugin itself keeps it to the account's bought
    // tracks (search answers only them, the stream request refuses the
    // rest), so the host needs no per-track rule. The label and message say
    // so on the tile and in Settings. Nothing here is ever blocked: a
    // purchase plays on any plan.
    const AMAZON_TILE_LABELS = {
      prime: 'Prime: purchases only',
      unknown: 'Purchases only'
    };

    function amazonPlaybackLimit(plan) {
      if (!plan) return null;
      if (plan === 'unlimited') {
        return { blocked: false, planKey: 'unlimited', label: null, message: null, searchesHeldBack: true };
      }
      return {
        blocked: false,
        ownedOnly: true,
        planKey: plan,
        label: AMAZON_TILE_LABELS[plan] || AMAZON_TILE_LABELS.unknown,
        message: amazonPlanMessage(plan) || amazonPlanMessage('unknown'),
        searchesHeldBack: true
      };
    }

    // ── The session surfaces (#1356 M10): the sign-in verdict and the prompt rule ──
    // The sign-in window's completion gate and the not-signed-in prompt rule,
    // moved from amazon-music-logic.js's signInLanded and
    // src/renderer/lib/amazon-signin-prompt.js (whose copies died with the
    // host's sign-in flows). Pure pieces only: the window itself opens through
    // the webSession bridge's signIn protocol (the signIn method below).

    // The home page the sign-in window opens. The visible window's size (the
    // host's openLogin carried the same); the window's TITLE is host config
    // (#1432 review, finding 3), never a caller choice.
    const HOME_URL = 'https://music.amazon.com/';
    const SIGN_IN_WINDOW = { width: 980, height: 760 };

    // Whether a URL is a music.amazon.com page: HOST equality — the sign-in
    // portal's URLs carry music.amazon.com in their return_to query, so a
    // substring match passes them.
    function onMusicHost(url) {
      try {
        return new URL(url).hostname.toLowerCase() === 'music.amazon.com';
      } catch (e) {
        return false;
      }
    }

    // The sign-in window's completion gate (openLogin's, moved): "the URL is
    // not a known wall" alone fails open — music.amazon.com/ itself is not a
    // wall, and a logged-out first paint can sit there (or redirect slowly)
    // for a second or more, which used to close the window and report success
    // before the user touched the password field. Require a positive signal:
    // a non-wall music.amazon.com URL stable for two consecutive ticks AND
    // either an auth cookie, or — the fallback for Amazon rotating the
    // at-main/sess-at-main/at-acb cookie names — a page off the bare home path
    // or a third stable tick, but only once this window has been through
    // Amazon's sign-in pages (`sawSignInPage`: any host other than
    // music.amazon.com). Without that last condition the fallback closed the
    // window on a logged-out visitor: Amazon Music shows a signed-out person
    // its home page rather than sending them to sign in, so a fresh profile's
    // window sat on / for three ticks and closed, reporting success, before
    // the person could click Sign in (2026-11-17).
    function signInLanded({ url, lastUrl = null, stableTicks = 0, hasCookie = false, sawSignInPage = false } = {}) {
      const okUrl = !!url && onMusicHost(url) && !pageBlocksPlayback(url);
      const ticks = okUrl ? (lastUrl === url ? stableTicks + 1 : 1) : 0;
      let landed = false;
      if (ticks >= 2) {
        let path = '';
        try { path = new URL(url).pathname; } catch (e) { /* not a URL */ }
        landed = !!hasCookie || (!!sawSignInPage && (path !== '/' || ticks >= 3));
      }
      return { landed, stableTicks: ticks };
    }

    // Whether a sign-in window tick shows it off music.amazon.com: the
    // password, 2FA and account pages live on Amazon's account hosts, so a
    // window that has been on one has been through sign-in.
    function signInTickLeftMusicHost(url) {
      return !!url && !onMusicHost(url) && /^https:/i.test(String(url));
    }

    // Should a not-signed-in open the sign-in prompt? While the auth cookies
    // say the session is live, a not-signed-in is first treated as a hiccup —
    // Amazon refreshes its session token every so often (session-token
    // reissued, the auth cookies untouched), and a page load caught in that
    // refresh can be redirected to a sign-in or profile page; the prompt used
    // to open on an app signed in for hours while the very next search
    // worked. Only a streak of them lasting HICCUP_GRACE_MS (consecutive
    // failures less than STREAK_GAP_MS apart) is real — most likely Amazon's
    // profile picker waiting for a choice. No cookies, or another reason,
    // prompts at once. streak: { firstAt, lastAt } (zeros when none); the
    // caller keeps the returned streak between calls.
    const HICCUP_GRACE_MS = 60 * 1000;
    const STREAK_GAP_MS = 2 * 60 * 1000;

    function signInPromptDecision({ reason, cookiesSignedIn, streak, now }) {
      const none = { firstAt: 0, lastAt: 0 };
      if (reason !== 'not-signed-in' || !cookiesSignedIn) return { prompt: true, streak: none };
      const s = streak || none;
      const continuing = s.lastAt && now - s.lastAt <= STREAK_GAP_MS;
      const firstAt = continuing ? s.firstAt : now;
      if (now - firstAt >= HICCUP_GRACE_MS) return { prompt: true, streak: none };
      return { prompt: false, streak: { firstAt, lastAt: now } };
    }

    // ── The DRM pair (#1356 M4, live for Amazon since M9) ───────────────────
    // The dmls request bodies, the licence-refusal semantics, the MPD KID
    // parse and the telemetry envelope builders — moved from
    // amazon-music-logic.js / main-process/amazon-telemetry.js, whose host
    // copies died with the dmls provider. Pure pieces only; the flow state
    // (the session context, the cert warm, the telemetry health) lives on
    // `this` in the methods below.

    const AMAZON_DEVICE_TYPE_ID = 'A16ZV8BU3SN1N3';
    const DML_TARGET_PREFIX = 'com.amazon.digitalmusiclocator.DigitalMusicLocatorServiceExternal.';
    // An empty Widevine challenge the hornet page sends before its first real
    // per-track license exchange (session/cert init). Mimic it once per session.
    const WIDEVINE_CERT_CHALLENGE = 'CAQ=';
    // A format-valid musicAgent is required by the dmls requests; the raw SDK
    // pair alone is rejected. The app version rides the string like the old
    // provider's did.
    const MUSIC_AGENT_SDK = 'Vinyl/2.0';
    const MUSIC_AGENT_CLIENT = 'GreenHornet_Web/1.0.1458';
    // The mint page flow's capture lens: only the gql host (it always carries
    // the csrf triplet, and capturing /api/* adds dozens of noisy responses
    // that repeatedly reset quietMs).
    const MINT_CAPTURE_URL_PREFIXES = [GQL_URL + '*'];
    // The benign mint query before the plugin has seen a search of its own
    // (the old host mint's default).
    const MINT_BENIGN_QUERY = 'the';
    // How long the csrf triplet a page flow's own requests carried stands in
    // for a mint (#1603): the purchases read loads a page whose gql requests
    // carry a live triplet, and a mint queued right behind it takes those
    // instead of loading the songs search too. A minted context already lives
    // until the dmls refuses it, so this bounds only how old the page's
    // values may be when the mint takes them.
    const CSRF_HARVEST_MAX_AGE_MS = 10 * 60 * 1000;
    // The plan read's config.json serves a mint that starts within this long
    // (a play reads the plan, then mints: one read, not two).
    const CONFIG_REUSE_MS = 10000;

    // The csrf triplet from a page load's captures, or null. The page emits
    // PLACEHOLDER csrf values (literally foo/bar) on requests that do not need
    // them; only real spec-search-class requests carry live ones. A dmls call
    // made with placeholders fails server-side (its "REQUIRED_COOKIES_MISSING"
    // is the bad-csrf symptom, live-verified 2026-10), so only values that
    // look real count. The page's OWN request is preferred over our echo (an
    // echoed capture is a replay of a template minted under this session:
    // valid, but session-aged).
    function csrfHeadersFromCaptures(captures) {
      const looksReal = (h) =>
        typeof h['csrf-token'] === 'string' && h['csrf-token'].length >= 20
        && /^\d+$/.test(String(h['csrf-rnd'] || '')) && /^\d+$/.test(String(h['csrf-ts'] || ''));
      const real = (captures || []).filter((r) => r && r.headers && looksReal(r.headers));
      const entry = real.find((r) => !r.echo) || real[0] || null;
      if (!entry) return null;
      return {
        csrfToken: entry.headers['csrf-token'],
        csrfRnd: entry.headers['csrf-rnd'] || null,
        csrfTs: entry.headers['csrf-ts'] || null,
        deviceId: entry.headers['x-amzn-device-id'] || null
      };
    }

    // license-400 denialReason semantics (live captures): only these mean the
    // build's certificate (development VMP) is what Amazon is refusing — the
    // `licenseDenied` "no point trying another Amazon track" class. Everything
    // else (HD entitlement, region, ...) is a per-content refusal the player
    // routes around.
    const CERTIFICATE_DENIAL_REASONS = new Set([
      'UNTRUSTED_DEVICE_CERTIFICATE',
      'DEVELOPMENT_CERTIFICATE_NOT_ALLOWED'
    ]);
    // Eligibility denials that mean the ACCOUNT lacks the HD tier (the Prime
    // capture: CUSTOMER_NOT_ELIGIBLE on the HD KID group while the opus groups
    // played fine). The renderer's #1262 family-failure table is the live
    // latch on this class — the old provider's own hdSessionBlockedByPlan
    // flag was set but never read, and is not ported.
    const HD_CONTENT_DENIAL_REASONS = new Set([
      'CUSTOMER_NOT_ELIGIBLE'
    ]);
    // A license denial's message is a sentence, then " - " and a dump of the
    // account's and the title's eligibility that starts
    // `CustomerEligibility(customerId=…, marketplaceId=…, …)`. The message ends
    // up in logs and error text, and logs get pasted into issues, so keep the
    // sentence only, and scrub an account identifier that turns up anyway.
    const LICENSE_DENIAL_SUMMARY_MAX = 200;
    function licenseDenialSummary(message) {
      if (typeof message !== 'string') return null;
      let text = message;
      const separator = text.indexOf(' - ');
      if (separator !== -1) text = text.slice(0, separator);
      const eligibility = text.search(/\b(?:Customer|Content)Eligibility\s*\(/);
      if (eligibility !== -1) text = text.slice(0, eligibility);
      text = text
        .replace(/\b(customerId|marketplaceId|deviceId)("?\s*[=:]\s*"?)[^,)"\s]+/gi, '$1$2<redacted>')
        .trim();
      if (text.length > LICENSE_DENIAL_SUMMARY_MAX) text = `${text.slice(0, LICENSE_DENIAL_SUMMARY_MAX)}…`;
      return text || null;
    }

    // Region segment in the dmls URL, derived from the session territory.
    const AMAZON_FE_TERRITORIES = new Set(['JP', 'AU', 'NZ', 'SG', 'MY', 'ID', 'TH', 'PH', 'KR', 'TW', 'IN', 'HK']);
    const AMAZON_EU_TERRITORIES = new Set(['GB', 'DE', 'FR', 'IT', 'ES', 'NL', 'BE', 'AT', 'IE', 'SE', 'DK', 'NO', 'FI', 'PL', 'PT', 'CH', 'CZ', 'GR', 'HU', 'RO', 'TR']);
    function amazonDmlsRegion(territoryId) {
      const t = String(territoryId || '').toUpperCase();
      if (AMAZON_FE_TERRITORIES.has(t)) return 'FE';
      if (AMAZON_EU_TERRITORIES.has(t)) return 'EU';
      return 'NA';
    }

    function amazonDmlsManifestBody({ asin, customerId, marketplaceId, territoryId, deviceId, musicAgent, dashVersions, tryAsinSubstitution } = {}) {
      if (!asin || !customerId || !deviceId) return null;
      return {
        appInfo: { musicAgent: String(musicAgent || '') },
        customerId,
        customerInfo: {
          marketplaceId: String(marketplaceId || 'ATVPDKIKX0DER'),
          territoryId: String(territoryId || 'US')
        },
        contentIdList: [{ identifier: String(asin), identifierType: 'ASIN' }],
        deviceToken: { deviceTypeId: AMAZON_DEVICE_TYPE_ID, deviceId: String(deviceId) },
        musicDashVersionList: Array.isArray(dashVersions) && dashVersions.length ? dashVersions.map(String) : ['SIREN_KATANA'],
        contentProtectionList: ['TRACK_PSSH'],
        // Opt-IN, never the default: a substituted pressing can be a
        // stereo-only deliverable while the ASIN we were handed carries the
        // Atmos sets (see getPlaybackManifest's substitution note, #1744).
        tryAsinSubstitution: tryAsinSubstitution === true
      };
    }

    // The licence request is the same call for Widevine and FairPlay: Safari
    // sends a FairPlay SPC through getLicenseForPlaybackV2 with DrmType
    // FAIRPLAY (Safari 27.2, 2026-11-22, #1627), not the
    // getLicenseForPlaybackV3 its manifest reply's keyHeaders name.
    function amazonDmlsLicenseBody({ challenge, customerId, deviceId, musicAgent, drmType } = {}) {
      if (!challenge || !customerId || !deviceId) return null;
      return {
        DrmType: drmType === 'FAIRPLAY' ? 'FAIRPLAY' : 'WIDEVINE',
        licenseChallenge: String(challenge),
        customerId,
        deviceToken: { deviceTypeId: AMAZON_DEVICE_TYPE_ID, deviceId: String(deviceId) },
        appInfo: { musicAgent: String(musicAgent || '') }
      };
    }

    // A purchase's plain stream from the library locker (#1612): the request
    // Amazon's own web player sends from Purchased (live capture,
    // parachord-mobile#780: Safari played a bought track as a progressive
    // MP3 from a signed CloudFront URL, no DRM, no licence). Keyed by the
    // purchased copy's COID, not the catalog ASIN.
    const STREAMING_URLS_TARGET = 'getStreamingURLs';
    const STREAMING_BIT_RATE = 'HIGH';
    const WEB_APP_ID = 'GreenHornet_Web';
    const WEB_APP_VERSION = MUSIC_AGENT_CLIENT.split('/')[1] || '1.0';
    function amazonStreamingUrlsBody({ coid, customerId, deviceId, userAgent, requestId } = {}) {
      if (!coid || !customerId || !deviceId) return null;
      return {
        contentIdList: [{ identifier: String(coid), identifierType: 'COID' }],
        bitRate: STREAMING_BIT_RATE,
        deviceToken: { deviceTypeId: AMAZON_DEVICE_TYPE_ID, deviceId: String(deviceId) },
        appMetadata: { https: true, appId: WEB_APP_ID, appVersion: WEB_APP_VERSION, userAgent: String(userAgent || '') },
        clientMetadata: { clientId: 'WebCP', clientRequestId: String(requestId || '') },
        customerId
      };
    }
    // The first https URL of a SUCCESS answer, or null.
    function streamingUrlFromReply(json) {
      const list = json && Array.isArray(json.contentResponseList) ? json.contentResponseList : [];
      const item = list[0];
      if (!item || item.statusCode !== 'SUCCESS' || !Array.isArray(item.urlList)) return null;
      return item.urlList.find((u) => typeof u === 'string' && /^https:\/\//.test(u)) || null;
    }

    // FairPlay HLS for a catalog track, for a host without Widevine (iOS,
    // #1627): the request Amazon's web player sends from Safari
    // (parachord-mobile#780). Keyed by the catalog ASIN. The reply is HLS,
    // AAC only (256 AAC-LC, 128 / 48 HE-AAC), so FairPlay tops out at
    // 256 kbps whatever the plan. `entitlementList` is the plan's codes
    // (amazonEntitlementList); an account with none gets no list, and Amazon
    // refuses the manifest, as it does the web player's.
    const FAIRPLAY_MANIFEST_TARGET = 'getStreamingURLsWithFirstChunkV2';
    // The plan's codes the FairPlay manifest request needs in
    // customerInfo.entitlementList: without them Amazon answers 400
    // INVALID_MISSING_CUSTOMER_INFO, and it serves only what the codes cover
    // (live, #1629). Amazon's web player builds them from the account's tier
    // (convertTierToEntitlementList in its bundle, 2026-11-22; its own enum:
    // KATANA = Unlimited HD, HAWKFIRE = Unlimited, SONIC_RUSH = augmented
    // Prime, ROBIN = Prime, NIGHTWING = Free). Mirrored on config.json's tier
    // (UNLIMITED_HD and the like), so the plug-in never claims a plan the
    // account doesn't have. Anything else: none, as the web player sends.
    const AMAZON_ENTITLEMENTS = {
      unlimited: ['KATANA', 'HAWKFIRE', 'SONIC_RUSH', 'ROBIN', 'NIGHTWING'],
      prime: ['SONIC_RUSH', 'ROBIN', 'NIGHTWING'],
      free: ['NIGHTWING']
    };
    function amazonEntitlementList(tier) {
      if (isUnlimitedTier(tier)) return AMAZON_ENTITLEMENTS.unlimited.slice();
      const t = typeof tier === 'string' ? tier.trim().toUpperCase() : '';
      if (t === 'PRIME') return AMAZON_ENTITLEMENTS.prime.slice();
      if (t === 'FREE') return AMAZON_ENTITLEMENTS.free.slice();
      return [];
    }
    function amazonFairPlayManifestBody({ asin, customerId, marketplaceId, territoryId, entitlementList, deviceId, userAgent, requestId } = {}) {
      if (!asin || !customerId || !deviceId) return null;
      const customerInfo = {
        marketplaceId: String(marketplaceId || 'ATVPDKIKX0DER'),
        territoryId: String(territoryId || 'US')
      };
      if (Array.isArray(entitlementList) && entitlementList.length) customerInfo.entitlementList = entitlementList.map(String);
      return {
        contentIdList: [{ identifier: String(asin), identifierType: 'ASIN' }],
        customerId,
        customerInfo,
        protocol: 'HLS',
        format: 'ENCRYPTED_AAC',
        drmType: 'FAIRPLAY',
        deviceToken: { deviceTypeId: AMAZON_DEVICE_TYPE_ID, deviceId: String(deviceId) },
        appMetadata: { https: true, appId: WEB_APP_ID, appVersion: WEB_APP_VERSION, userAgent: String(userAgent || '') },
        clientMetadata: { clientId: 'WebCP', clientRequestId: String(requestId || '') }
      };
    }
    // What an iOS engine needs from a SUCCESS answer: the https m3u8, Amazon's
    // FairPlay application certificate (inline; no separate request), and the
    // header lists the manifest, segment and key requests each carry (a
    // per-play `rid` cookie, the key's x-amz-music-* headers). Null for
    // anything else. The URL and headers are per-play credentials: passed to
    // the host, never logged.
    function fairPlayStreamFromReply(json) {
      const list = json && Array.isArray(json.contentResponseList) ? json.contentResponseList : [];
      const item = list[0];
      if (!item || item.statusCode !== 'SUCCESS' || !Array.isArray(item.urlList)) return null;
      const url = item.urlList.find((u) => typeof u === 'string' && /^https:\/\//.test(u)) || null;
      const fp = json.drmPlaybackResource && json.drmPlaybackResource.fairplay;
      const certificate = fp && typeof fp.applicationCertificate === 'string' && fp.applicationCertificate ? fp.applicationCertificate : null;
      if (!url || !certificate) return null;
      const pairs = (v) => (Array.isArray(v) ? v : [])
        .filter((h) => h && typeof h.name === 'string' && typeof h.value === 'string')
        .map((h) => ({ name: h.name, value: h.value }));
      const h = item.httpHeaders || {};
      return {
        url,
        certificate,
        headers: { manifest: pairs(h.manifestHeaders), segments: pairs(h.audioSegmentHeaders), key: pairs(h.keyHeaders) }
      };
    }

    // GET https://music.amazon.com/config.json answers the session facts the
    // DRM pair needs in one shot (cookies only, no CSRF): customer,
    // marketplace, territory, the dmls region segment itself (siteRegion) and
    // the registered device. Parse defensively — every field degrades to
    // null. (The host's copy in amazon-music-logic.js serves its getStatus
    // plan stopgap; the plugin's mint is this one.)
    function amazonNativeSessionFromConfig(json) {
      const j = json && typeof json === 'object' ? json : {};
      const str = (v) => (typeof v === 'string' && v ? v : null);
      return {
        customerId: str(j.customerId),
        marketplaceId: str(j.marketplaceId),
        territoryId: str(j.musicTerritory),
        region: str(j.siteRegion),
        deviceId: str(j.deviceId),
        deviceType: str(j.deviceType),
        tier: tierFromConfig(j)
      };
    }

    // Codec bucket of a DASH codec string (mpdAudioRepresentations rep.codec).
    function dashCodecFamily(codec) {
      const c = String(codec || '').toLowerCase();
      if (c.startsWith('flac')) return 'flac';
      if (c.startsWith('opus')) return 'opus';
      if (c.startsWith('mp4a') || c.startsWith('aac')) return 'aac';
      return c || null;
    }

    // The manifest already says which playback tier carries which protection:
    // every adaptation set's ContentProtection@default_KID. Amazon issues
    // DIFFERENT Widevine keys per rendition group (lossy sets, FLAC set,
    // spatial sets) — shaka 4012 (RESTRICTIONS_CANNOT_BE_MET) usually means a
    // specific KID is missing output-absolution in the license, and the tier to
    // blame is exactly the one named by its KID group. Pure parse from the MPD
    // (defensive about malformed input). The player's protectionSets extras
    // ride the plugin reply so per-KID error attribution keeps working.
    function mpdContentProtectionSets(xml) {
      const text = String(xml || '');
      const sets = [];
      if (!text) return sets;
      const attr = (name, tag) => {
        // (?:^|\s) left boundary: an unanchored `value="…"` also matches
        // INSIDE `subvalue="9"`. Same helper shape the group-label reader
        // falls back to.
        const m = (tag || '').match(new RegExp('(?:^|\\s)' + name + '="([^"]*)"'));
        return m ? m[1] : null;
      };
      for (const match of text.matchAll(/<AdaptationSet[\s\S]*?<\/AdaptationSet>/g)) {
        const set = match[0];
        const setTag = set.slice(0, set.indexOf('>') + 1);
        const kids = [...set.matchAll(/cenc:default_KID="([^"]+)"/g)].map((m) => m[1]);
        const kid = kids.length ? kids[0] : null;
        const reps = [];
        for (const rep of set.matchAll(/<Representation ([^>]*)>>?/g)) {
          reps.push({
            id: attr('id', rep[1]),
            codecs: attr('codecs', rep[1]),
            bandwidth: Number(attr('bandwidth', rep[1])) || null
          });
        }
        const family = reps.length ? dashCodecFamily(reps[0].codecs) : null;
        // What KIND of set this is, for the playability guard: Amazon's audio
        // sets say contentType="audio"; mimeType is the fallback. null when
        // the document types nothing.
        const contentType = attr('contentType', setTag) || (String(attr('mimeType', setTag) || '').split('/')[0] || null);
        // Every KID the set declares, not just the first (a set may carry more
        // than one ContentProtection), and the set's OWN rendition-group
        // label — the stable name for what a license refusal was about. See
        // mpdRenditionGroupLabel.
        sets.push({ kid, kids, family, groupLabel: mpdRenditionGroupLabel(set, attr), contentType, reps });
      }
      return sets;
    }

    // Does this document still carry something the player could play? Tag
    // counting is not enough (a leftover self-closing set or a VIDEO set with
    // representations passes it) — the engine dies at "manifest carried no
    // audio variant this build can play". Typed sets decide when the document
    // types its sets; when nothing is typed, any set with representations
    // counts.
    function mpdHasPlayableAudio(xml) {
      const sets = mpdContentProtectionSets(xml).filter((s) => s.reps.length);
      if (!sets.length) return false;
      const typed = sets.filter((s) => s.contentType);
      return typed.length ? typed.some((s) => s.contentType === 'audio') : true;
    }

    // Amazon tags every audio adaptation set with its rendition tier:
    //   <SupplementalProperty schemeIdUri="amz-music:trackType" value="LD"/>
    // Live capture over seven plays SERVED TO THE UNVERIFIED BUILD: the TIER
    // SET is what is stable (an Ultra-HD account is served a wider answer —
    // five sets / nine renditions including two FLAC rungs and spatial tiers,
    // see the synthesized five-set fixture in tests/test-utils/
    // amazon-live-mpd.js):
    //   value="LD" selectionPriority 500  opus, 2 rungs 51-63k + 163-180k   (one KID)
    //   value="SD" selectionPriority 1000 opus, 3 rungs 51-63k + 195-213k + 323-346k (one KID)
    //   value="HD" selectionPriority 2000 fLaC, 1-4 rungs 0.88-4.37M        (one KID)
    // The RUNG COUNT varies per track (one title carries one FLAC rung,
    // another four); the tier, its key group, and the label do not.
    // The KID cannot be a cross-track cache key — it is per-asset (live:
    // KID-536f9d, KID-1bc225, KID-a0d737 over three tracks) — but the LABEL is
    // the same string on every track, and it is the SAME vocabulary the
    // license refusal comes back with (`not eligible for SD content`), which
    // is what makes a refused rendition group cacheable at all. The label is
    // an opaque name here: nothing in this file interprets LD/SD/HD, and it is
    // NOT the playback_quality tier vocabulary (saver/standard/high/max) — do
    // not conflate them.
    const AMAZON_TRACK_TYPE_SCHEME = 'amz-music:trackType';
    function mpdRenditionGroupLabel(setBlock, attr) {
      const tag = String(setBlock || '');
      const read = attr || ((name, t) => {
        // Anchored like mpdContentProtectionSets' own reader — `value="…"`
        // must not match inside e.g. `subvalue="9"`.
        const m = (t || '').match(new RegExp('(?:^|\\s)' + name + '="([^"]*)"'));
        return m ? m[1] : null;
      });
      for (const sp of tag.matchAll(/<SupplementalProperty[^>]*\/?>/g)) {
        if (read('schemeIdUri', sp[0]) === AMAZON_TRACK_TYPE_SCHEME) {
          const value = read('value', sp[0]);
          if (value) return value;
        }
      }
      return null;
    }

    // The group a license refusal is about, from Amazon's own sentence. Live
    // shape: `UNVERIFIED request not eligible for HD content
    // (EligibilityException VMP_VALIDATION_FAILED)` — the level word is the
    // set's trackType label. No match → null, and the caller keeps today's
    // unfiltered behavior.
    // The label's first character may be a DIGIT: the spatial family's tier
    // label is `3D` (live, 2026-11-30 — the `ec-3` JOC and `ac-4` sets ride
    // it), so a refusal reading "not eligible for 3D content" has to be
    // cacheable, or every track re-pays the round-trip.
    const AMAZON_GROUP_LABEL_RE = /not\s+eligible\s+for\s+([A-Za-z0-9][A-Za-z0-9_-]*)\s+content/i;
    function amazonGroupLabelFromDenial(message) {
      const m = AMAZON_GROUP_LABEL_RE.exec(String(message || ''));
      return m ? m[1].toUpperCase() : null;
    }

    // The scope a rendition-group refusal is cached at, when to cache it at
    // all: 'build-refused' is a BUILD fact (this build's VMP signature was
    // refused — it survives a sign-out; another account changes nothing about
    // the signature), 'license-denied' is an ACCOUNT fact (sign-out and a plan
    // upgrade end it). Both marks need a POSITIVE, RECOGNIZED reason — the
    // VMP_VALIDATION_FAILED reason or Amazon's own "UNVERIFIED request"
    // sentence (matched ANCHORED at the start of the RAW message so a
    // redacted PII tail cannot impersonate it) say build, CUSTOMER_NOT_ELIGIBLE
    // says account, and ANYTHING ELSE says null: an unrecognized reason (a
    // per-title HD refusal, a reason Amazon invents tomorrow) records
    // NOTHING — a recorded label keeps a tier out of the session's later
    // manifests, and an unrecognized one must never take a tier away.
    function amazonGroupRefusalScope(denialReason, message) {
      if (denialReason === 'VMP_VALIDATION_FAILED') return 'build-refused';
      if (/^UNVERIFIED request/i.test(String(message || ''))) return 'build-refused';
      if (denialReason === 'CUSTOMER_NOT_ELIGIBLE') return 'license-denied';
      return null;
    }

    // Drop whole rendition groups from the MPD text — the only way to stop
    // the license requests for them, since a key group in the manifest is a
    // key request Shaka will make whether or not anything selects it (the
    // license body carries no ASIN and no quality level, and the KIDs inside
    // the challenge are opaque). Returns the manifest and which labels were
    // dropped (ordered unique — two sets can share a tier: the five-set
    // capture shape carries TWO FLAC sets both value="HD", and the drop is
    // per TIER, so it reports ['HD'] once); refuses to empty the manifest (a
    // Period with no playable audio set is an unplayable track, and an
    // over-eager cache must not cause that).
    // THE LABEL IS A TIER NAME, NOT A CODEC FAMILY. Family-scoping the
    // refusal was considered and rejected: the refusal is about the tier
    // ("not eligible for HD content"), and a family-scoped drop re-pays the
    // refusal round-trip on the next track whose refused tier rides a
    // different codec family (SD and LD are both opus today, so the shapes
    // coincide on this capture — the Ultra-HD answer, where FLAC and a
    // spatial set share no family with the lossy tiers, is where they
    // differ).
    function mpdDropRenditionGroups(xml, wantLabels) {
      const text = String(xml || '');
      const want = new Set((wantLabels || []).map((l) => String(l || '').toUpperCase()).filter(Boolean));
      if (!text || !want.size) return { manifest: text, dropped: [] };
      // DASH's AdaptationSetType permits NESTED sets and self-closing sets; a
      // non-greedy match over the whole document would cut a nested block at
      // the INNER close tag and mispair a self-closing one — the vendored
      // Shaka parser then rejects the result with "Unexpected close tag", a
      // hard manifest error instead of a graceful degrade. So NESTED answers
      // bail out BEFORE the rewrite (an `<AdaptationSet` that opens another
      // `<AdaptationSet` before any `</AdaptationSet>`): matching is
      // innermost-only, so a nested document would be partially rewritten —
      // the inner block removed, its OUTER shell left standing — which is
      // neither the refused group nor a whole removal. And documents whose
      // open/close counts disagree (self-closing, unbalanced) bail before the
      // rewrite. The post-rewrite count guard can no longer be the nesting
      // answer — innermost-only matching always removes one open with its
      // close — so it stays as insurance against a rewrite bug only. None of
      // this is reachable with today's flat Amazon audio answers: it is
      // insurance, and it leaves a non-flat answer unfiltered.
      const opens = (s) => (s.match(/<AdaptationSet/g) || []).length;
      const closes = (s) => (s.match(/<\/AdaptationSet>/g) || []).length;
      if (/<AdaptationSet(?:(?!<\/AdaptationSet>)[\s\S])*?<AdaptationSet/.test(text)) return { manifest: text, dropped: [] };
      if (opens(text) !== closes(text)) return { manifest: text, dropped: [] };
      const dropped = [];
      const out = text.replace(/<AdaptationSet(?:(?!<AdaptationSet)[\s\S])*?<\/AdaptationSet>/g, (block) => {
        const label = mpdRenditionGroupLabel(block);
        if (label && want.has(label.toUpperCase())) {
          const up = label.toUpperCase();
          if (!dropped.includes(up)) dropped.push(up);
          return '';
        }
        return block;
      });
      if (opens(out) !== closes(out)) return { manifest: text, dropped: [] };
      // Playability, not tag counting: an `<AdaptationSet` merely PRESENT can
      // be a leftover self-closing set or a VIDEO set — every audio set can
      // still be gone, and the engine then dies at "manifest carried no audio
      // variant this build can play". Require that the filtered document
      // still carries playable AUDIO (a video set's representations are not a
      // substitute).
      if (!mpdHasPlayableAudio(out)) return { manifest: text, dropped: [] };
      return { manifest: out, dropped };
    }

    // hornet reports times relative to this offset format.
    function deviceTimeZoneString() {
      try {
        const offsetMinutes = -new Date().getTimezoneOffset();
        const sign = offsetMinutes >= 0 ? '+' : '-';
        const abs = Math.abs(offsetMinutes);
        return `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
      } catch {
        return null;
      }
    }

    // A randomUUID without a crypto binding requirement: the renderer's
    // window.crypto.randomUUID when present (secure contexts only), else a
    // Math.random uuid4 (session ids are unique-enough, not secret).
    function uuid4() {
      try {
        if (typeof crypto === 'object' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
      } catch { /* old engines */ }
      return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
      });
    }

    // ── Streaming telemetry (the hornet /telemetry/v1/events vocabulary) ──
    // Live-captured 2026-10: the web player reports streamingInitiated on
    // play start, streamingTerminated at seek/pause/teardown/end, and
    // trackStreamed paired with the FINAL terminated (carrying the
    // accumulated durationSecondsSum). terminationReason: trackScrub (seek),
    // userStop (pause), systemStop (teardown/advance), trackFinished (natural
    // end). These builders produce clientActionList entries in that exact
    // shape; the reporter (createAmazonTelemetry) owns session ids and sums.
    // Dependency-injected for tests: { post, context, now, randomUUID }. All
    // fields are strings, mirroring hornet's serialization.

    const AMAZON_TELEMETRY_CONSTANTS = Object.freeze({
      appVersion: '1.0.1458',
      productId: '803',
      productVersion: 'GREENHORNET',
      platformName: 'WebPlayer',
      mediaPlayerName: 'VINYL',
      playbackSourceType: 'stream',
      playbackCurrentSpeed: 'ONE',
      pageType: 'trackDetail',
      streamOrDRMTech: 'DASH_DRM',
      cacheHitStatus: 'NONE',
      enqueueState: 'audio',
      offlineMode: 'ONLINE_MODE',
      isOnDemandQueue: 'true',
      isDirectedPlay: 'true',
      isShufflePlay: 'false',
      isVoiceInitiated: 'false',
      isAugmentedTrack: 'false',
      isExplicitLanguageFilterOn: 'false',
      isCustomerSelectedEntity: 'true',
      source: 'WIFI',
      deviceConnectivity: 'WiFi',
      locale: 'en_US'
    });

    const TELEMETRY_TERMINATION = Object.freeze({
      scrub: 'trackScrub',
      userStop: 'userStop',
      systemStop: 'systemStop',
      finished: 'trackFinished'
    });

    // Amazon's bitrate-tier labels (from captured UHD48 for 24/48 FLAC). The
    // ladder below is approximate — conservative family+rate naming.
    function amazonTelemetryBitrateLabel({ codec, sampleRate, bitDepth } = {}) {
      const family = dashCodecFamily(codec);
      const rate = Number(sampleRate) || 44.1;
      const depth = Number(bitDepth) || 16;
      if (family === 'flac') return depth >= 24 ? (rate > 44.1 ? 'UHD48' : 'UHD44') : (rate > 44.1 ? 'HD48' : 'HD44');
      return 'SD';
    }

    function amazonClientAction(actionName, details, { timestampSeconds, sdkEventId } = {}) {
      if (!actionName || !details) return null;
      return {
        actionName: String(actionName),
        timestamp: Number(timestampSeconds) || 0,
        contentInfo: [],
        additionalDetails: {
          ...details,
          ...(sdkEventId ? { sdkEventId: String(sdkEventId) } : {})
        }
      };
    }

    // Streaming facts shared by all three event kinds (mirroring the captured
    // blocks; every undefined input simply drops out).
    function amazonStreamingDetails({
      asin, albumAsin, territory, tier, playbackInstanceId, playQueueId,
      subscriptionMode, resourceType, bitrates, durationSeconds, durationSecondsSum,
      terminationReason, trackProgress, trackCount, initialPlaybackDelaySeconds,
      rebufferCount, transferSpeedBPS, cdnType, customSessionId, csrf, deviceTimeZone,
      appVersion
    } = {}) {
      const d = {
        customSessionId,
        customSessionType: 'foreground_session',
        asin,
        appVersion: appVersion || AMAZON_TELEMETRY_CONSTANTS.appVersion,
        deviceTimeZone,
        isDirectedPlay: AMAZON_TELEMETRY_CONSTANTS.isDirectedPlay,
        isExplicitLanguageFilterOn: AMAZON_TELEMETRY_CONSTANTS.isExplicitLanguageFilterOn,
        isShufflePlay: AMAZON_TELEMETRY_CONSTANTS.isShufflePlay,
        isVoiceInitiated: AMAZON_TELEMETRY_CONSTANTS.isVoiceInitiated,
        ...(albumAsin ? {
          selectionSourceId: albumAsin,
          selectionSourceSessionId: playQueueId,
          selectionSourceType: 'ALBUM',
          fulfillmentSourceId: albumAsin,
          fulfillmentSourceType: 'ALBUM'
        } : {}),
        contentSubscriptionMode: subscriptionMode || tier,
        subContentSubscriptionMode: subscriptionMode || tier,
        pageType: AMAZON_TELEMETRY_CONSTANTS.pageType,
        playbackCurrentSpeed: AMAZON_TELEMETRY_CONSTANTS.playbackCurrentSpeed,
        playbackInstanceId,
        playbackSourceType: AMAZON_TELEMETRY_CONSTANTS.playbackSourceType,
        platformName: AMAZON_TELEMETRY_CONSTANTS.platformName,
        isOnDemandQueue: AMAZON_TELEMETRY_CONSTANTS.isOnDemandQueue,
        mediaPlayerName: AMAZON_TELEMETRY_CONSTANTS.mediaPlayerName,
        playQueueId,
        isCustomerSelectedEntity: AMAZON_TELEMETRY_CONSTANTS.isCustomerSelectedEntity,
        productVersion: AMAZON_TELEMETRY_CONSTANTS.productVersion,
        mrn: asin ? `mrn:1.0:catalog:track:asin:${asin}?territory=${territory || 'US'}` : undefined,
        isAugmentedTrack: AMAZON_TELEMETRY_CONSTANTS.isAugmentedTrack,
        source: AMAZON_TELEMETRY_CONSTANTS.source,
        enqueueState: AMAZON_TELEMETRY_CONSTANTS.enqueueState,
        deviceConnectivity: AMAZON_TELEMETRY_CONSTANTS.deviceConnectivity,
        offlineMode: AMAZON_TELEMETRY_CONSTANTS.offlineMode,
        productId: AMAZON_TELEMETRY_CONSTANTS.productId,
        locale: AMAZON_TELEMETRY_CONSTANTS.locale
      };
      // event-specific fields only when meaningful
      if (bitrates != null) d.bitrates = String(bitrates);
      if (durationSeconds != null) d.durationSeconds = String(Number(durationSeconds.toFixed ? durationSeconds.toFixed(3) : durationSeconds));
      if (durationSecondsSum != null) d.durationSecondsSum = String(Number(durationSecondsSum.toFixed ? durationSecondsSum.toFixed(3) : durationSecondsSum));
      if (terminationReason != null) d.terminationReason = String(terminationReason);
      if (trackProgress != null) d.trackProgress = String(Math.round(trackProgress));
      if (trackCount != null) d.trackCount = String(trackCount);
      if (initialPlaybackDelaySeconds != null) d.initialPlaybackDelaySeconds = String(initialPlaybackDelaySeconds);
      if (rebufferCount != null) d.rebufferCount = String(rebufferCount);
      if (transferSpeedBPS != null) d.transferSpeedBPS = String(Math.round(transferSpeedBPS));
      if (cdnType != null) d.cdnType = String(cdnType);
      if (resourceType != null) d.resourceType = String(resourceType);
      if (csrf && csrf.csrfToken) {
        d.csrf = JSON.stringify({ token: csrf.csrfToken, rnd: csrf.csrfRnd, ts: csrf.csrfTs });
      }
      // hornet serializes everything as strings; undefined never survives
      const out = {};
      for (const [k, v] of Object.entries(d)) {
        if (v === undefined || v === null) continue;
        out[k] = typeof v === 'string' ? v : String(v);
      }
      return out;
    }

    // The telemetry reporter, dependency-injected ({ post, context, now,
    // randomUUID }) — moved from main-process/amazon-telemetry.js unchanged
    // apart from the uuid fallback (the main process could require('crypto')).
    //   post(envelope)      — one /telemetry/v1/events POST ({deviceId,
    //                         deviceType, clientActionList})
    //   context()           — { tier, territory, csrf…, deviceTimeZone }
    //   now()               — seconds (Date.now()/1000)
    //   randomUUID()        — session ids
    // Player events (the host's handlePlayerEvent payload shapes):
    //   play-started { asin, albumAsin?, durationMs?, initialDelaySeconds?,
    //                  bitratesLabel?, cdnType? }
    //   seek      { positionMs }
    //   pause     { positionMs }
    //   resume    { positionMs }
    //   ended     { positionMs, durationMs }
    //   stopped   { positionMs }   (teardown/skip/replace)
    function createAmazonTelemetry({ post, context, now, randomUUID } = {}) {
      const time = typeof now === 'function' ? now : () => Date.now() / 1000;
      const uuid = typeof randomUUID === 'function' ? randomUUID : uuid4;
      const send = (actions) => {
        if (!actions.length || typeof post !== 'function') return null;
        const ctx = typeof context === 'function' ? (context() || {}) : {};
        try {
          // The post's promise rides out: onStopped's callers await it —
          // signOut posts the FINAL accounting before the session clears.
          // The catch stays: telemetry never throws into playback, and a
          // caller that drops the promise (the generation drop) can never
          // see a rejection.
          return Promise.resolve(post({
            deviceId: ctx.deviceId || null,
            deviceType: AMAZON_DEVICE_TYPE_ID,
            clientActionList: actions
          })).catch(() => {});
        } catch { /* telemetry never throws into playback */ return null; }
      };

      const state = {
        customSessionId: uuid(), // one per session (hornet's foreground session)
        playbackInstanceId: null,
        playQueueId: null,
        current: null, // { asin, albumAsin, bitratesLabel, cdnType, durationMs }
        segmentStartSecs: null,
        durationSumSecs: 0,
        trackTerminated: true
      };

      const ctxNow = () => (typeof context === 'function' ? (context() || {}) : {});
      const sdkEventId = () => uuid();

      const baseDetails = (extra) => {
        const ctx = ctxNow();
        return amazonStreamingDetails({
          asin: state.current && state.current.asin,
          albumAsin: state.current && state.current.albumAsin,
          territory: ctx.territoryId,
          tier: ctx.tier,
          resourceType: isUnlimitedTier(ctx.tier) ? 'UNLIMITED_MUSIC' : 'PRIME_MUSIC',
          playbackInstanceId: state.playbackInstanceId,
          playQueueId: state.playQueueId,
          subscriptionMode: ctx.tier,
          bitrates: state.current && state.current.bitratesLabel,
          cdnType: state.current && state.current.cdnType,
          customSessionId: state.customSessionId,
          csrf: ctx,
          deviceTimeZone: ctx.deviceTimeZone,
          ...extra
        });
      };

      const emit = (actionName, extra) => send([amazonClientAction(actionName, baseDetails(extra), {
        timestampSeconds: time(),
        sdkEventId: sdkEventId()
      })]);

      const emitPair = (reason, { segmentSecs, progressSecs, final = false } = {}) => {
        // streamingTerminated always; trackStreamed only for the track's FINAL
        // termination (hornet pairs it there with the aggregate only). Both are
        // built through ONE derivation (baseDetails) — re-serializing a flattened
        // entry through the builder drops subscription/csrf/fulfillment fields
        // and the territory (review B2).
        const terminated = baseDetails({
          durationSeconds: segmentSecs,
          durationSecondsSum: state.durationSumSecs,
          terminationReason: reason,
          trackProgress: progressSecs,
          trackCount: 1
        });
        const stamp = time();
        const actions = [amazonClientAction('streamingTerminated', terminated, { timestampSeconds: stamp, sdkEventId: sdkEventId() })];
        if (final) {
          // trackStreamed: same facts, minus the per-segment durationSeconds —
          // the aggregate travels in durationSecondsSum.
          const streamed = baseDetails({
            durationSecondsSum: state.durationSumSecs,
            terminationReason: reason,
            trackProgress: progressSecs,
            trackCount: 1
          });
          actions.push(amazonClientAction('trackStreamed', streamed, { timestampSeconds: stamp, sdkEventId: sdkEventId() }));
        }
        return send(actions);
      };

      const segmentElapsedSecs = () => (state.segmentStartSecs == null ? 0 : Math.max(0, time() - state.segmentStartSecs));

      const closeSegment = (reason, progressSecs) => {
        if (!state.current || state.trackTerminated) return;
        const segmentSecs = segmentElapsedSecs();
        state.durationSumSecs += segmentSecs;
        state.segmentStartSecs = null;
        state.trackTerminated = true;
        emitPair(reason, { segmentSecs, progressSecs, final: true });
      };

      return {
        onPlayStarted({ asin, albumAsin, durationMs, initialDelaySeconds, bitratesLabel, variantFacts, cdnType } = {}) {
          if (!asin) return;
          // Replacing a track without an explicit stop: hornet's flow shows the
          // previous session closed as systemStop first.
          closeSegment(TELEMETRY_TERMINATION.systemStop, 0);
          state.playbackInstanceId = uuid();
          state.playQueueId = uuid();
          const label = bitratesLabel || (variantFacts ? amazonTelemetryBitrateLabel(variantFacts) : null);
          state.current = {
            asin: String(asin),
            albumAsin: albumAsin ? String(albumAsin) : null,
            durationMs: Number(durationMs) || 0,
            bitratesLabel: label,
            cdnType: cdnType || null
          };
          state.durationSumSecs = 0;
          state.segmentStartSecs = time();
          state.trackTerminated = false;
          emit('streamingInitiated', {
            timestamp: String(Math.round(time())),
            initialPlaybackDelaySeconds: initialDelaySeconds != null
              ? String(Number(initialDelaySeconds).toFixed(3))
              : undefined
          });
        },

        onSeek({ positionMs } = {}) {
          if (!state.current || state.trackTerminated) return;
          const segmentSecs = segmentElapsedSecs();
          state.durationSumSecs += segmentSecs;
          state.segmentStartSecs = time();
          emitPair(TELEMETRY_TERMINATION.scrub, { segmentSecs, progressSecs: Math.round((Number(positionMs) || 0) / 1000) });
          // A scrub opens a new segment with a fresh initiated, matching hornet.
          emit('streamingInitiated', { timestamp: String(Math.round(time())) });
        },

        onPause({ positionMs } = {}) {
          if (!state.current || state.trackTerminated) return;
          const segmentSecs = segmentElapsedSecs();
          state.durationSumSecs += segmentSecs;
          state.segmentStartSecs = null;
          state.trackTerminated = true;
          emitPair(TELEMETRY_TERMINATION.userStop, { segmentSecs, progressSecs: Math.round((Number(positionMs) || 0) / 1000) });
        },

        onResume(_args) {
          if (!state.current || !state.trackTerminated) return;
          state.segmentStartSecs = time();
          state.trackTerminated = false;
          emit('streamingInitiated', { timestamp: String(Math.round(time())) });
        },

        onEnded({ positionMs, durationMs } = {}) {
          if (!state.current) return;
          const segmentSecs = state.trackTerminated ? 0 : segmentElapsedSecs();
          state.durationSumSecs += segmentSecs;
          state.segmentStartSecs = null;
          state.trackTerminated = true;
          const durationSecs = Math.round(((Number(durationMs) > 0 ? Number(durationMs) : 0) || state.current.durationMs || Number(positionMs) || 0) / 1000);
          emitPair(TELEMETRY_TERMINATION.finished, { segmentSecs, progressSecs: durationSecs, final: true });
          state.current = null;
        },

        onStopped({ positionMs } = {}) {
          // Guard on the track session, not the open segment: pause-then-skip
          // still owes its FINAL trackStreamed (review I6; hornet's flow).
          // Returns the post's promise: signOut awaits it before clearing
          // the session, so the final accounting goes out while it lives.
          if (!state.current) return null;
          const segmentSecs = state.trackTerminated ? 0 : segmentElapsedSecs();
          state.durationSumSecs += segmentSecs;
          state.segmentStartSecs = null;
          state.trackTerminated = true;
          const post = emitPair(TELEMETRY_TERMINATION.systemStop, { segmentSecs, progressSecs: Math.round((Number(positionMs) || 0) / 1000), final: true });
          state.current = null;
          return post;
        },

        // debug visibility
        _state: state
      };
    }

    // ── The diagnostic capture's helpers (#1356 M11, moved from the deleted
    // amazon-music-logic.js) — pure, and the only copy since the teardown.
    // The capture is how a NEW flow is learned: load a live page, list every
    // gql operation it fires, replay only the page's own reads about its
    // subject, and redact what comes back. ────────────────────────────────

    // Which page a capture URL names: an album page (/albums/<ASIN>) or a
    // search page (/search/<text>/<tab>). Everything else is refused — the
    // capture loads a real page and matches its requests against the
    // subject, so a URL that names neither has nothing to match.
    function gqlCaptureSubject(rawUrl) {
      let u;
      try { u = new URL(rawUrl); } catch { return null; }
      if (u.origin !== 'https://music.amazon.com') return null;
      const album = /^\/albums\/([A-Z0-9]{10})(?:\/|$)/i.exec(u.pathname);
      if (album) return { kind: 'album', asin: album[1].toUpperCase() };
      const search = /^\/search\/([^/]+)(?:\/([a-z]+))?\/?$/i.exec(u.pathname);
      if (search) {
        let text;
        try { text = decodeURIComponent(search[1]); } catch { text = search[1]; }
        return { kind: 'search', searchText: text, tab: search[2] ? search[2].toLowerCase() : null };
      }
      return null;
    }

    // The requests in one captured body: a single request or a batch.
    function gqlRequestsIn(raw) {
      let parsed;
      try { parsed = JSON.parse(raw); } catch { return []; }
      return (Array.isArray(parsed) ? parsed : [parsed]).filter(r => r && typeof r === 'object');
    }

    // Whether a captured request is the page's own read query for what it
    // shows: its variables name the album ASIN, or carry the search text.
    // Only these are replayed (to read their response shape); everything else
    // is listed by name. Writes are NEVER replayed, even when their variables
    // name the album — a replay would repeat the action ("add to library",
    // "record a view") on the user's account. (Shares GQL_WRITE_OP /
    // GQL_MUTATION_NAME with the album-detail candidate filter.)
    function gqlRequestIsAboutSubject(req, subject) {
      if (!req || !subject || !req.variables || typeof req.variables !== 'object') return false;
      if (/^\s*mutation\b/.test(String(req.query || ''))) return false;
      const opName = String(req.operationName || '');
      if (GQL_WRITE_OP.test(opName) || GQL_MUTATION_NAME.test(opName)) return false;
      if (subject.kind === 'album') {
        return JSON.stringify(req.variables).toUpperCase().includes(subject.asin);
      }
      if (subject.kind === 'search') {
        const text = req.variables.searchText;
        return typeof text === 'string' && text.toLowerCase() === String(subject.searchText).toLowerCase();
      }
      return false;
    }

    // Keys whose values could identify or authenticate the user.
    const GQL_SECRET_KEY = /token|cookie|session|auth|csrf|secret|password|credential|signature|customer|device|email/i;

    // A copy of a gql value that is safe to log and share: secret-looking
    // keys redacted, query strings cut from URLs (signed CDN URLs carry
    // credentials), long strings and long arrays trimmed. The shape survives;
    // that is what a parser needs.
    function redactGqlSample(value, opts = {}, depth = 0) {
      const maxArray = opts.maxArray || 3;
      const maxString = opts.maxString || 300;
      if (depth > 40) return '[too deep]';
      if (Array.isArray(value)) {
        const out = value.slice(0, maxArray).map(v => redactGqlSample(v, opts, depth + 1));
        if (value.length > maxArray) out.push(`[${value.length - maxArray} more]`);
        return out;
      }
      if (value && typeof value === 'object') {
        const out = {};
        for (const [k, v] of Object.entries(value)) {
          out[k] = GQL_SECRET_KEY.test(k) ? '[redacted]' : redactGqlSample(v, opts, depth + 1);
        }
        return out;
      }
      if (typeof value === 'string') {
        let s = value;
        if (/^https?:\/\//i.test(s) && s.includes('?')) s = `${s.slice(0, s.indexOf('?'))}?[query removed]`;
        return s.length > maxString ? `${s.slice(0, maxString)}…` : s;
      }
      return value;
    }

    // One captured request as written to a capture: never header values (they
    // carry the session), only their names.
    function summarizeGqlRequest(entry, req) {
      let endpoint = null;
      try {
        const u = new URL(entry && entry.url);
        endpoint = u.origin + u.pathname;
      } catch { /* leave null */ }
      return {
        operationName: (req && req.operationName) || null,
        endpoint,
        persistedQuery: !!(req && req.extensions && req.extensions.persistedQuery),
        hasQueryText: !!(req && req.query),
        variables: redactGqlSample(req && req.variables, { maxArray: 10 }),
        headerNames: Object.keys((entry && entry.headers) || {}).sort()
      };
    }

    return {
      SESSION, GQL_URL, CONFIG_URL,
      PAGE_CAPTURE_BUDGET_MS, PAGE_CAPTURE_QUIET_MS, ALBUM_CAPTURE_QUIET_MS, ALBUM_DETAIL_OP_NAME, ALBUM_JOB_STALE_MS,
      PLAYLIST_CAPTURE_QUIET_MS, PLAYLIST_DETAIL_OP_NAME,
      PLAN_TTL_MS, PLAN_UNKNOWN_TTL_MS,
      RECOMMENDATIONS_CACHE_TTL_MS, SEE_MORE_CACHE_MAX,
      MUSIC_HOME_FIRST_LIMIT, MUSIC_HOME_MAX_PAGES,
      AMAZON_HOMES, HOME_REFUSED_STATUS, PLAYLISTS_SECTION_ID,
      RECOMMENDATIONS_WALK_TIMEOUT_MS,
      OWNED_PAGE_URL, OWNED_OPERATION, OWNED_TTL_MS, OWNED_MAX_PAGES, OWNED_MAX_MS,
      LIKED_SONGS_PAGE_URL, LIKED_SONGS_OPERATION, LIKED_SONGS_PAGE_SIZE,
      LIKE_TRACK_MUTATION, likeTrackBody, likeTrackReplyOk, likedSongsRequest, lovedItemsFromLikedSongsGql,
      STREAMING_URLS_TARGET,
      amazonStreamingUrlsBody,
      streamingUrlFromReply,
      ownedCoidFor,
      CSRF_HARVEST_MAX_AGE_MS, CONFIG_REUSE_MS,
      csrfHeadersFromCaptures,
      notReady,
      pageBlocksPlayback,
      amazonAuthCookieState,
      isAmazonMusicPage,
      amazonSongSearchUrls,
      amazonStructuredTrackQuery,
      tracksFromStructuredSearch,
      STRUCTURED_SEARCH_RETRY_MS,
      amazonSpecSearchRequest,
      amazonAlbumSearchUrl,
      amazonArtistSearchUrl,
      amazonAlbumAsinFromUrl,
      makeSpecSearchTemplate,
      specTemplateIsFresh,
      specBodyWithVars,
      createSearchBreaker,
      createLaneQueue,
      capturedOperationNames,
      amazonGqlFetchHeaders,
      GQL_PARTIAL_STATUS,
      gqlReplayOutcome,
      playlistPartialIsUsable,
      gqlCaptureSubject,
      gqlRequestsIn,
      gqlRequestIsAboutSubject,
      redactGqlSample,
      summarizeGqlRequest,
      trackFromGqlEdge,
      searchTracksFromGql,
      searchAlbumsFromGql,
      albumFromGqlSearchNode,
      searchArtistImageFromGql,
      artistMatchFromGqlSearch,
      artistFromGqlSearchNode,
      amazonArtistIdentityKey,
      TOP_SONGS_OP,
      TOP_SONGS_MAX_PAGES,
      TOP_SONGS_DEFAULT_LIMIT,
      TOP_SONGS_MAX_LIMIT,
      TOP_SONGS_CACHE_TTL_MS,
      TOP_SONGS_CACHE_MAX,
      ARTIST_ASIN_TTL_MS,
      ARTIST_ASIN_MISS_TTL_MS,
      ARTIST_ASIN_CACHE_MAX,
      amazonTopSongsUrl,
      amazonTopSongsRequest,
      topSongsBodyWithVars,
      topSongsFromGql,
      amazonAlbumDetailCandidates,
      albumTracksConnectionIn,
      albumDetailFromGql,
      albumTrackFromGqlEdge,
      assignDiscNumbers,
      amazonPlaylistIdFromUrl,
      amazonPlaylistDetailRequest,
      playlistFromGql,
      playlistPageInfoFromGql,
      playlistEdgesFromGql,
      paginatePlaylistTracks,
      ownedTracksFromLibraryGql,
      paginateOwnedTracks,
      ownedTracksMatching,
      PLAYLIST_BUSY_BACKOFF_MAX_MS,
      amazonNormalizeArtistName,
      recommendationItemFromGqlNode,
      amazonMusicHomeRequest,
      recommendationsFromMusicHome,
      musicHomeBodyWithVars,
      mergeMusicHomeSectionPages,
      amazonSeeMoreRequest,
      recommendationStrategyId,
      amazonSeeMorePageUrl,
      seeMoreSectionIdFor,
      seeMoreBodyWithVars,
      recommendationsFromSeeMore,
      amazonPlanFromTier,
      tierFromConfig,
      amazonPlanMessage,
      amazonPlaybackLimit,
      HOME_URL,
      SIGN_IN_WINDOW,
      onMusicHost,
      signInLanded,
      signInTickLeftMusicHost,
      signInPromptDecision,
      HICCUP_GRACE_MS,
      STREAK_GAP_MS,
      AMAZON_DEVICE_TYPE_ID,
      DML_TARGET_PREFIX,
      WIDEVINE_CERT_CHALLENGE,
      CERTIFICATE_DENIAL_REASONS,
      HD_CONTENT_DENIAL_REASONS,
      licenseDenialSummary,
      amazonDmlsRegion,
      amazonDmlsManifestBody,
      amazonDmlsLicenseBody,
      FAIRPLAY_MANIFEST_TARGET,
      amazonEntitlementList,
      amazonFairPlayManifestBody,
      fairPlayStreamFromReply,
      amazonNativeSessionFromConfig,
      dashCodecFamily,
      mpdContentProtectionSets,
      mpdHasPlayableAudio,
      mpdRenditionGroupLabel,
      amazonGroupLabelFromDenial,
      amazonGroupRefusalScope,
      mpdDropRenditionGroups,
      MUSIC_AGENT_SDK,
      MUSIC_AGENT_CLIENT,
      MINT_CAPTURE_URL_PREFIXES,
      MINT_BENIGN_QUERY,
      deviceTimeZoneString,
      uuid4,
      AMAZON_TELEMETRY_CONSTANTS,
      TELEMETRY_TERMINATION,
      amazonTelemetryBitrateLabel,
      amazonClientAction,
      amazonStreamingDetails,
      createAmazonTelemetry
    };
  },

  // The one place this plugin reaches the host (the plug-in host contract,
  // #1561; docs/architecture/plugins.md "The plug-in host contract"): a
  // bridge its manifest declares, from this.host. An app whose loader
  // predates the contract sets no this.host; then the bridge comes from where
  // older desktop builds put it. The fallback goes once minAppVersion is past
  // the first release that builds this.host on every platform.
  hostBridge: function (name) {
    if (this.host) return this.host[name] || null;
    if (typeof window === 'undefined') return null;
    if (name === 'widevine') return window.__parachordWidevine || null;
    return (window.electron && window.electron[name]) || null;
  },

  // The compat guard (#1402's documented pattern): an app whose loader
  // predates _lib materializes the factory as an inert method and every
  // this.lib read is a null deref. Ship the readable error instead. Every
  // library-using method opens with this.
  requireLib: function () {
    if (!this.lib) {
      // The notReady shape (not a plain Error — the library is what is
      // missing, so lib.notReady is not available here): the callers' catch
      // would otherwise swallow the update message into a cached miss.
      const err = new Error('Amazon Music needs a newer Parachord — please update the app.');
      err.reason = 'not-ready';
      err.notReady = true;
      err.code = 'not-ready';
      throw err;
    }
    return this.lib;
  },

  // The per-instance page-flow queue: one job at a time (the plugin's whole
  // page flows — load + the verbatim replay after it — serialized on the
  // shared view), in TWO LANES mirroring the host's own (#1423's semantics,
  // createLaneQueue in _lib — the host's enqueue(fn, { lane }) in
  // main-process/web-session.js is the original). The FOREGROUND lane is for
  // a job the user is waiting on (a playlist they opened — lookupPlaylistFlow
  // — or a play needing a fresh session context — the csrf-triplet mint): it
  // starts before every queued BACKGROUND job (the
  // spec searches, album lookups, artist-photo jobs), FIFO within a lane, and
  // a running job is never interrupted. The queue lives on the instance
  // (per-resolver state, dropped with it).
  enqueuePageFlow: function (fn, { lane = 'background' } = {}) {
    const lib = this.requireLib();
    if (!this._pageFlowQueue) this._pageFlowQueue = lib.createLaneQueue();
    return this._pageFlowQueue.run(fn, { lane });
  },

  // ── The spec-search runner (#1356 M5) ──────────────────────────────────────
  // The track search's two paths, moved from amazon-web-player.js and
  // rewritten against the webSession bridge:
  //
  //   FAST PATH (trySpecReplay) — the last captured request, patched
  //   (searchText/specType) and replayed from the still-warm view via
  //   webSession.pageFetch: no page load, and replays run in parallel.
  //
  //   PAGE FLOW (specSearchPageFlow) — webSession.load(url, {capture}): the
  //   host serializes the navigation on its load chain, waits out in-flight
  //   replays (the readers/writer gate), and returns the captures once the
  //   page's request burst goes quiet — the quiet window that replaces the
  //   old in-flow 250ms poll, with the same 15s budget. Our own replay
  //   traffic arrives as echo-flagged captures and is never trusted: the
  //   matcher may take one (it answers the right search) but the template is
  //   never re-minted from it, and an echo never reads as the page having
  //   searched another spec (#1152's rules, on the data the bridge provides).
  //
  // Failure semantics unchanged: structural failures (the page never
  // searched, another spec searched but ours never came, or the response
  // carried no spec search envelope) throw not-ready and trip the breaker so
  // a hornet rename fails fast; a present envelope with empty edges is a
  // real miss and returns [].

  // Structural failure reporting: record on the search breaker (which opens
  // after consecutive failures) and make the not-ready error. A hornet rename
  // must never be confused with a miss, which resolution caches for 30 days.
  specStructuralError: function (message) {
    const lib = this.requireLib();
    if (!this._searchBreaker) this._searchBreaker = lib.createSearchBreaker();
    this._searchBreaker.recordFailure();
    const state = this._searchBreaker.state();
    if (state.open) console.warn('[Amazon] search breaker open for ' + Math.max(0, state.openUntil - Date.now()) + 'ms (' + state.failures + ' consecutive structural failures)');
    return lib.notReady('not-ready', message);
  },

  // Replay a captured gql request from the page world — webSession.pageFetch
  // (the host supplies the origin, cookies and CORS; the bridge scopes the
  // URL to the session's cookie domains). The APQ hash in the body comes
  // from the request the page itself made, so it is always current for this
  // hornet deploy. Never throws for a failed fetch: every failure is a
  // recoverable { error }, so the fast path degrades to the page flow.
  // `options.acceptPartial` opts a flow into HTTP 294 partial answers (see
  // GQL_PARTIAL_STATUS in _lib): a predicate over the parsed body that says
  // whether the data the flow needs came back. Without it a 294 is a failure
  // with its status — every flow here passes none, and the host's
  // music-home fallback depends on the same rule holding there. The status
  // rules live in the pure gqlReplayOutcome (unit-tested).
  replayGql: async function (entry, body, options = {}) {
    const lib = this.requireLib();
    const ws = this.hostBridge('webSession');
    if (!ws) return { error: 'Amazon webSession bridge not available' };
    const replayUrl = (entry && entry.url) || lib.GQL_URL;
    const headers = lib.amazonGqlFetchHeaders(entry && entry.headers);
    const raw = JSON.stringify(body);
    const replay = await ws.pageFetch(lib.SESSION, { url: replayUrl, method: 'POST', headers, body: raw });
    if (!replay || !replay.success) return { error: (replay && replay.error) || 'Amazon web-session bridge unavailable' };
    return lib.gqlReplayOutcome(replay, { acceptPartial: (options && options.acceptPartial) || null });
  },

  // The shared runner for the spec searches — the track search, the album
  // search and the artist-image lookup all ride it (the albums/artists tabs
  // fire the same SpecSearchSeeMorePage operation, differing only in
  // variables.specType). The fast path first; any template miss falls to the
  // chained page flow, whose capture re-mints the template — the fallback IS
  // the old flow, so the failure semantics never change. Only real page
  // navigation is serialized (the per-instance page flow chain below + the
  // host's load chain); replays run in parallel. `staleCheck` (the album
  // catalog / artist-image jobs' #1135 budget) short-circuits a job whose
  // caller already moved on — before any path selection, and again after
  // the chain wait — returning [] without a page load.
  specSearch: async function ({ url, searchText, specType, parse, noun, staleCheck = null }) {
    const lib = this.requireLib();
    if (staleCheck && staleCheck()) {
      console.log('[Amazon] ' + specType + ' search skipped: past the ' + lib.ALBUM_JOB_STALE_MS + 'ms budget before it started — the caller already moved on');
      return [];
    }
    if (!this._searchBreaker) this._searchBreaker = lib.createSearchBreaker();
    if (!this._searchBreaker.allows()) {
      const probe = this._searchBreaker.isProbe() ? ' (probing after cooldown)' : '';
      throw lib.notReady('not-ready', 'Amazon search is cooling down after repeated structural failures' + probe);
    }
    const fast = await this.trySpecReplay({ searchText, specType, parse, noun });
    if (fast !== null) return fast;
    // The per-instance page-flow queue: the host's load chain serializes the
    // LOADS; this queue serializes the plugin's whole page flows (load + the
    // verbatim replay after it) so one flow's re-minted template heals every
    // search queued behind it, and one flow's replay is never run into the
    // teeth of the next flow's navigation (a pageFetch arriving while a
    // navigation holds the gate answers { error: 'busy' }). Two lanes,
    // mirroring the host's own (#1423's semantics, createLaneQueue in _lib):
    // this is the BACKGROUND lane — the spec searches are speculative work;
    // the album lookup and the recommendations flows ride the same lane, and
    // a job the user is waiting on (a playlist they opened —
    // lookupPlaylistFlow — or a play's csrf-triplet mint, the foreground
    // lane) goes ahead of every job queued here. The host's own remaining loads
    // (the diagnostic capture) serialize against them on
    // the host's chain.
    const run = this.enqueuePageFlow(() => {
      if (staleCheck && staleCheck()) {
        console.log('[Amazon] ' + specType + ' search skipped: queued past the ' + lib.ALBUM_JOB_STALE_MS + 'ms budget — the caller already moved on');
        return [];
      }
      return this.specSearchPageFlow({ url, searchText, specType, parse, noun });
    });
    return run;
  },

  // specSearch's fast path: replay the cached request with fresh variables
  // from the warm view. Returns the parsed rows, or null for any template
  // miss (the caller then runs the page flow, which re-mints the template).
  // A wall URL on the warm view is one of those misses, NOT a throw: the
  // view keeps whatever URL its last navigation left behind, so a
  // token-refresh redirect can park it on a wall with a LIVE session, and a
  // throw would block the very page flow that navigates it off — the page
  // flow's own after-load URL re-check (it loads a fresh page, so its
  // verdict is current) is where a genuinely dead session surfaces
  // not-signed-in. A
  // structural-looking response (200 with data but no spec search envelope)
  // is NOT judged here: on the page flow that can only mean a hornet rename
  // (its request was captured seconds earlier), but on the fast path it can
  // equally mean the template went bad (the auth-failed-field shape of
  // rotated session headers). Replay-and-throw here made every later search
  // fail identically, probe included, with nothing able to heal the template
  // for 24h (#1152). So a missing envelope drops the template and defers to
  // the chained page flow, which makes the structural call with a fresh
  // capture.
  trySpecReplay: async function ({ searchText, specType, parse, noun }) {
    const lib = this.requireLib();
    const template = this._specSearchTemplate;
    if (!lib.specTemplateIsFresh(template, Date.now())) return null;
    // A replay needs an Amazon-origin page world (cookies, CORS): a parked
    // or never-loaded view means the page flow runs instead, and a wall URL
    // means the session died mid-flight (the same URL re-check every load
    // does). The state read also runs the session-generation check (see
    // sessionState): a template minted under the previous account is
    // dropped before it can replay into this one.
    const state = await this.sessionState();
    if (!state) return null;
    // The generation check inside sessionState may have dropped the template
    // (a sign-out the plugin cannot see the event of): the local snapshot
    // belongs to the previous account — its csrf headers must never replay
    // into this one. A template replaced meanwhile (a page flow re-mint) is
    // simply a miss — the caller falls to its page flow.
    if (this._specSearchTemplate !== template) return null;
    const href = state.url;
    if (!href || !lib.isAmazonMusicPage(href)) return null;
    if (lib.pageBlocksPlayback(href)) {
      // A MISS, not a throw: the view keeps whatever URL its last navigation
      // left behind, so a token-refresh redirect can park it on a wall with a
      // LIVE session — and a throw here would block the very page flow that
      // navigates it off. The page flow's own after-load URL re-check is
      // where a genuinely dead session surfaces not-signed-in (it loads a
      // fresh page, so its verdict is current).
      console.warn('[Amazon] ' + specType + ' replay blocked: ' + href + '; the page flow will navigate it off');
      return null;
    }
    const body = lib.specBodyWithVars(template.body, { searchText, specType });
    let outcome;
    try {
      outcome = await this.replayGql(template, body);
    } catch (error) {
      // A HARD rejection — the invoke refused, the view destroyed mid-replay
      // (signOut, host close) — is the same miss as an error envelope: the
      // fallback page flow re-evaluates view state itself. The fast path must
      // never break specSearch's throw contract.
      outcome = { error: (error && error.message) || String(error) };
    }
    if (outcome.error) {
      // A navigation holds the readers/writer gate: not a template miss (the
      // bridge answers 'busy'), just fall to the page flow without dropping
      // anything.
      if (outcome.error === 'busy') return null;
      console.warn('[Amazon] ' + specType + ' template replay failed (' + outcome.error + '); refreshing via a page load');
      // Drop only if nobody re-minted meanwhile — a page flow that ran in
      // parallel already put a fresh template in place.
      if (this._specSearchTemplate === template) this._specSearchTemplate = null;
      return null;
    }
    const parsed = outcome.parsed;
    const { rows, envelope } = parse(parsed && parsed.data);
    if (!envelope) {
      // Defer structure to the page flow (see the method comment): the
      // template may be stale, and only a fresh capture can prove a hornet
      // rename. The breaker gets involved only if the page flow also fails
      // structurally.
      console.warn('[Amazon] ' + specType + ' template replay was not a spec search envelope for ' + JSON.stringify(searchText) + '; dropping the template');
      if (this._specSearchTemplate === template) this._specSearchTemplate = null;
      return null;
    }
    if (this._searchBreaker) this._searchBreaker.recordSuccess();
    const fromSpec = template.body && template.body.variables && template.body.variables.specType;
    console.log('[Amazon] ' + specType + ' replay' + (fromSpec && fromSpec !== specType ? ' (' + fromSpec + ' template)' : '') + ' returning ' + rows.length + ' ' + noun + ' for ' + JSON.stringify(searchText));
    return rows;
  },

  // The page flow behind specSearch: load the tab page through the bridge
  // with the capture window inside the load, match the page's own search
  // request on the RETURNED captures, replay it, parse pure. Mint the
  // template the fast path replays. The load is serialized on the host's
  // chain (it waits out in-flight replays rather than tearing their frame
  // down mid-fetch) and its captures come back when the page's request burst
  // goes quiet (PAGE_CAPTURE_QUIET_MS — sized for a cold view's late first
  // request, not the host's 1000ms default — never later than
  // PAGE_CAPTURE_BUDGET_MS, the old in-flow poll's 15s window).
  specSearchPageFlow: async function ({ url, searchText, specType, parse, noun }) {
    const lib = this.requireLib();
    const ws = this.hostBridge('webSession');
    if (!ws) throw lib.notReady('not-ready', 'Amazon webSession bridge not available');
    // The page flow that ran while this one waited the per-instance chain
    // may have refreshed the template — one refresh heals every search
    // queued behind it.
    const warmed = await this.trySpecReplay({ searchText, specType, parse, noun });
    if (warmed !== null) return warmed;
    const load = await ws.load(lib.SESSION, url, {
      capture: {
        urlPrefixes: [lib.GQL_URL + '*'],
        quietMs: lib.PAGE_CAPTURE_QUIET_MS,
        budgetMs: lib.PAGE_CAPTURE_BUDGET_MS
      }
    });
    if (!load || !load.success) {
      // A refused load: 'load-failed' (the page never finished), 'superseded'
      // (a sign-out cleared the session mid-load), 'not-ready' (no host
      // window). Transient/wiring classes, never a miss and never a sign-in
      // prompt.
      throw lib.notReady((load && load.reason) || 'load-failed', (load && load.error) || 'Amazon search page did not finish loading');
    }
    // The after-load URL re-check: a genuinely dead session is caught
    // mid-flight (the page redirected to a sign-in wall while it loaded).
    if (lib.pageBlocksPlayback(load.finalUrl)) {
      console.warn('[Amazon] search blocked: ' + load.finalUrl);
      throw lib.notReady('not-signed-in', 'Choose an Amazon Music profile');
    }
    this.keepCsrfHeaders(load.captures);
    // The entries must have their headers — the host pairs bodies with
    // headers by request id (onBeforeSendHeaders fires milliseconds after
    // onBeforeRequest), and ALL header-complete bodies go to the matcher:
    // the matcher only ever accepts the wanted spec, so a different-spec
    // request that arrived first cannot win by first-arrival.
    const captured = (load.captures || []).filter(r => r.headers);
    const bodies = captured.map(r => r.body);
    const request = lib.amazonSpecSearchRequest(bodies, searchText, { spec: specType });
    if (!request) {
      // The page loaded but never ran our search: a hornet rename of the
      // operation (or the search page itself), or an SPA failure. Log what
      // the page did fire so a rename reads as a rename instead of a silent
      // run of empty searches each cached as a 30-day noMatch.
      // The old other-spec grace (a same-text different-spec request meant
      // "the page searched the wrong tab", concluded structurally early):
      // on the returned captures the window has already closed, so the grace
      // is a diagnosis, not a wait — and an echo-flagged capture is never
      // evidence. Echoes are OUR replay traffic (this plugin's — track,
      // album or artist spec replays share the one template): reading one
      // as "the page searched another spec" is exactly the #1152 poisoning,
      // so an echoed candidate degrades the diagnosis to "never searched".
      const otherSpec = captured.find(r => !r.echo && lib.amazonSpecSearchRequest([r.body], searchText, { anySpec: true }));
      const seen = lib.capturedOperationNames(bodies).join(', ') || 'none';
      if (otherSpec) {
        console.warn('[Amazon] search: a non-' + specType + ' spec searched for ' + JSON.stringify(searchText) + ' but the ' + specType + ' spec never came; gql operations seen: ' + seen);
        throw this.specStructuralError('Amazon search page searched our text with another spec but never the ' + specType);
      }
      console.warn('[Amazon] search: page never fired the ' + specType + ' search for ' + JSON.stringify(searchText) + '; gql operations seen: ' + seen);
      throw this.specStructuralError('Amazon search page never issued its ' + specType + ' search');
    }
    if (!request.variables || typeof request.variables !== 'object') {
      throw this.specStructuralError('Unexpected Amazon search query shape');
    }
    // The page's OWN capture is preferred over our echo (both match; the
    // echo's headers are session-aged) — for the replay either answers, but
    // the mint must take the page's.
    const match = (r) => lib.amazonSpecSearchRequest([r.body], searchText, { spec: specType });
    const entry = captured.find(r => !r.echo && match(r)) || captured.find(match);

    // Replay the page's own request verbatim. (Capturing the page's own
    // response in the page world instead — the stream-capture pattern —
    // does NOT work here: hornet binds its fetch at module init, before
    // any preload-injected wrapper can install, so the page's own search
    // bypasses the wrapper. The replay's cost is one request on top of the
    // ~9 ops the page load itself fires.)
    // Mint BEFORE this flow's own replay runs: the template captures the
    // page's own fresh request, which is valid whether or not the replay
    // that follows answers well — a later replay error drops it again
    // anyway. NEVER mint from OUR OWN echo (echo: true), whatever the
    // existing template's state: the echoed capture is a replay of some
    // template, and minting from it would re-store session-aged headers
    // with a fresh capturedAt, keeping a stale header set certified-fresh
    // indefinitely (#1152 — bodyMatchesTemplate in the host copy guarded
    // this by comparing bytes; the bridge's echo flag says it outright).
    // The rows are still correct — the replay below answers the same search
    // either way; an echo-only match just stays page-load-per-search.
    if (entry.echo) {
      console.log('[Amazon] search matched our own replay in the capture; not minting from it');
    } else {
      const template = lib.makeSpecSearchTemplate({ url: entry.url, headers: entry.headers, body: request, capturedAt: Date.now() });
      if (template) this._specSearchTemplate = template;
      else console.warn('[Amazon] spec search captured a request that is not template-shaped; staying page-load-per-search');
    }
    let outcome;
    // A busy gate is transient (a concurrent navigation — the host's session
    // mint or diagnostic capture, or a playlist import's pagination replay
    // riding out this load — holds the readers/writer gate), not a
    // structural failure: the capture already succeeded. A short bounded
    // retry rides it out; anything still busy after it is not-ready.
    for (let attempt = 0; ; attempt++) {
      try {
        outcome = await this.replayGql(entry, request);
      } catch (error) {
        // A HARD rejection — the invoke refused, the view destroyed mid-replay —
        // is the same as an error envelope: not-ready, never a raw throw the
        // callers would map to a cached miss.
        outcome = { error: (error && error.message) || String(error) };
      }
      if (outcome.error !== 'busy') break;
      // Back off within a ~12s bound: a real navigation can hold the gate
      // for its whole load budget, and the capture already succeeded — the
      // flow is one gate away from its answer.
      const wait = attempt < 3 ? 400 : 1000;
      if (attempt >= 3 && (attempt - 3 + 1) * 1000 > 12000) break;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
    if (outcome.error) throw lib.notReady('not-ready', outcome.error);
    const parsed = outcome.parsed;
    const { rows, envelope } = parse(parsed && parsed.data);
    if (!envelope) {
      // The response carried no spec search envelope: hornet renamed the
      // response field. A rename must surface as not-ready, not as a cached
      // miss.
      console.warn('[Amazon] search response was not a spec search envelope for ' + JSON.stringify(searchText));
      throw this.specStructuralError('Amazon search response was not a spec search envelope');
    }
    if (this._searchBreaker) this._searchBreaker.recordSuccess();
    console.log('[Amazon] search returning ' + rows.length + ' ' + noun + ' for ' + JSON.stringify(searchText));
    return rows;
  },

  // ── The diagnostic capture (#1356 M11, moved from the deleted host module) ─
  // Diagnostic (a developer tool, no UI): load one Amazon Music album page
  // (/albums/<ASIN>) or search page (/search/<text>/<tab>) in the offscreen
  // view and record the gql operations it fires — the tool the album search,
  // the album lookup, the artist-image lookup and the recommendations flows
  // were built from, since those shapes are only visible from a live
  // signed-in session. Every operation is listed (name, endpoint, redacted
  // variables, header NAMES only: their values carry the session); only the
  // page's own read queries about its subject (gqlRequestIsAboutSubject) are
  // replayed once each, so their response shapes can be read, and those
  // responses are redacted and trimmed (redactGqlSample) before they leave
  // the method. The caller decides what to do with the reply — DevTools
  // reaches it through the renderer's window.__parachordResolver helper
  // (src/renderer/app.js) and copies the JSON out:
  //
  //   const out = await window.__parachordResolver('amazonmusic')
  //     .debugCaptureGql('https://music.amazon.com/albums/<ASIN>');
  //   copy(JSON.stringify(out, null, 2));   // DevTools clipboard
  //
  // (the old IPC handler wrote the capture to userData; the plugin has no
  // file access, and copy() from the console replaces the file). Rides the
  // plugin's page-flow chain like every other page flow (serialized against
  // the spec-search/catalog/playlist/recommendation flows; the host's own
  // load chain serializes the navigation itself).
  debugCaptureGql: async function (rawUrl) {
    const lib = this.requireLib();
    const ws = this.hostBridge('webSession');
    if (!ws) throw lib.notReady('not-ready', 'Amazon webSession bridge not available');
    const subject = lib.gqlCaptureSubject(rawUrl);
    if (!subject) {
      throw lib.notReady('not-ready', 'Pass a music.amazon.com album URL (/albums/<ASIN>) or search URL (/search/<text>/<tab>)');
    }
    if (!(await this.isSignedIn())) {
      throw lib.notReady('not-signed-in', 'Sign in and choose an Amazon Music profile');
    }
    const run = (this._pageFlowChain || Promise.resolve()).then(() => this.debugCapturePageFlow(rawUrl, subject));
    this._pageFlowChain = run.then(() => {}, () => {});
    return run;
  },

  // The capture's own page flow (the chain wrapper above serializes it): one
  // load with the gql capture window inside it, then the subject reads
  // replayed once each. The quiet window is the old host flow's (3s with no
  // new captured request, at most 20s — a diagnostic wants the page's whole
  // burst, not the flows' tighter 2.5s/15s window).
  debugCapturePageFlow: async function (rawUrl, subject) {
    const lib = this.requireLib();
    const ws = this.hostBridge('webSession');
    if (!ws) throw lib.notReady('not-ready', 'Amazon webSession bridge not available');
    const load = await ws.load(lib.SESSION, rawUrl, {
      capture: {
        urlPrefixes: [lib.GQL_URL + '*'],
        quietMs: 3000,
        budgetMs: 20000
      }
    });
    if (!load || !load.success) {
      throw lib.notReady((load && load.reason) || 'load-failed', (load && load.error) || 'Amazon capture page did not finish loading');
    }
    // A wall the page redirected to while it loaded (the same after-load
    // re-check every page flow runs).
    if (lib.pageBlocksPlayback(load.finalUrl)) {
      throw lib.notReady('not-signed-in', 'Choose an Amazon Music profile');
    }
    // Headers must be attached before an entry counts (the host pairs bodies
    // with headers by request id; onBeforeSendHeaders fires milliseconds
    // after onBeforeRequest).
    const captured = (load.captures || []).filter(r => r.headers);
    const operations = [];
    for (const entry of captured) {
      for (const req of lib.gqlRequestsIn(entry.body)) {
        const op = lib.summarizeGqlRequest(entry, req);
        if (lib.gqlRequestIsAboutSubject(req, subject)) {
          // A busy gate (a concurrent navigation holds the host's
          // readers/writer gate) is transient: the same bounded backoff the
          // other replay flows carry, then whatever error remains is recorded
          // on the operation — a diagnostic reports it, never hides it.
          let out;
          for (let attempt = 0; ; attempt++) {
            try {
              out = await this.replayGql(entry, req);
            } catch (error) {
              out = { error: (error && error.message) || String(error) };
            }
            if (!out || out.error !== 'busy') break;
            const wait = attempt < 3 ? 400 : 1000;
            if (attempt >= 3 && (attempt - 3 + 1) * 1000 > 12000) break;
            await new Promise((resolve) => setTimeout(resolve, wait));
          }
          op.replayed = true;
          op.response = (!out || out.error) ? { error: (out && out.error) || 'Amazon gql query failed' } : lib.redactGqlSample(out.parsed);
        }
        operations.push(op);
      }
    }
    console.log('[Amazon] gql capture ' + rawUrl + ': ' + operations.length + ' operation(s), ' + operations.filter(o => o.replayed).length + ' replayed');
    return {
      capturedAt: new Date().toISOString(),
      page: rawUrl,
      finalUrl: load.finalUrl,
      subject,
      operations
    };
  },

  // ── The session generation (the sign-out the plugin cannot see) ───────────
  // The host's clear() bumps a session generation and state() carries it:
  // the plugin cannot see the sign-out EVENT, but every state read can
  // compare the generation against the one this instance cached under. Sign
  // out → sign in as another account with no search between would otherwise
  // serve account A's plan reading (up to 30 min) and spec-search template
  // (up to 24h — its headers embed the OLD session's csrf tokens, the same
  // reason amazon-web-player.js's signOut nulls its own templates). Every
  // state read goes through here (isSignedIn, trySpecReplay), so the drop
  // lands on the first read after the switch — before any cache is served.
  // The drop itself is dropSessionState below (the shared sign-out reset
  // list; signOut calls it directly, a generation change lands here).
  sessionState: async function () {
    const lib = this.requireLib();
    const ws = this.hostBridge('webSession');
    if (!ws) return null;
    const state = await ws.state(lib.SESSION);
    if (!state || !state.success) return null;
    if (typeof state.generation === 'number') {
      if (this._sessionGeneration === undefined) {
        this._sessionGeneration = state.generation;
      } else if (state.generation !== this._sessionGeneration) {
        this._sessionGeneration = state.generation;
        this.dropSessionState();
      }
    }
    return state;
  },

  // The sign-out reset list (the M9 generation drop, named): everything the
  // plugin holds that belongs to the signed-in account dies — the plan
  // reading (the next sign-in may be another plan), the spec-search template
  // and the recommendations state (M5/M8 — the templates embed the old
  // session's csrf headers, the parsed caches carry the old account's
  // content, and the music-home variant belongs to the old account), the
  // search breaker (its failure counts may be session-shaped; a fresh session
  // is the recovery path), the DRM state (M9 — the session context embeds
  // the old session's csrf triplet; the cert warm, the telemetry instance
  // and its health are session-scoped the same way) and the mint's benign
  // query source (account A's last search is not "already in the user's
  // history" under account B). The stream the old account was playing gets
  // its FINAL accounting first (the old dmls onSignOut's
  // trackStreamed-before-the-clear): the post's promise is RETURNED, and
  // signOut awaits it before the clear, so the accounting goes out while the
  // session still lives. The generation-drop caller cannot rely on it — the
  // plugin only sees the generation change on its first state read AFTER
  // webSession.clear(), so the onStopped there always fires once the cookies
  // are gone and its post fails (best-effort, fire-and-forget); what posts
  // the final pair in practice is the Settings sign-out button stopping the
  // engine BEFORE it calls sign-out — that 'stopped' reaches
  // handlePlayerEvent while the session still lives. _cdmProbe is process
  // state, not session state — a CDM does not leave with the account.
  dropSessionState: function () {
    this._planState = null;
    this._planPromise = null;
    // Rendition-group refusals split the same way as the engine's family
    // table: an eligibility refusal ('license-denied') is the ACCOUNT's —
    // the next account's plan may cover the group — while an UNVERIFIED-
    // request refusal ('build-refused') is this BUILD's and stays (a
    // different account changes nothing about this build's VMP signature).
    if (this._refusedGroups) {
      for (const label of Array.from(this._refusedGroups.keys())) {
        if (this._refusedGroups.get(label) === 'license-denied') this._refusedGroups.delete(label);
      }
    }
    this._specSearchTemplate = null;
    this._musicHomeTemplate = null;
    this._seeMoreTemplate = null;
    // An artist's popular songs (capabilities.artistTopTracks): the template
    // embeds the old session's csrf headers, the parsed lists are the old
    // account's read, and the name→ASIN map is that account's search result.
    this._topSongsTemplate = null;
    this._topSongsCache = null;
    this._artistAsinCache = null;
    this._recommendationsCache = null;
    this._seeMorePages = new Map();
    this._musicHomeVariant = null;
    this._searchBreaker = null;
    // The structured search's "field unavailable" marker: 60s bounded and
    // self-healing, but it belongs to the session like the breaker's counts —
    // a fresh session is the recovery path.
    this._structuredSearchOffUntil = 0;
    // The final accounting (the returned promise is signOut's to await
    // before the clear; every other caller fires it best-effort).
    let finalPost = null;
    try {
      if (this._telemetry) finalPost = this._telemetry.onStopped({});
    } catch (e) { /* best-effort */ }
    this._drmSessionContext = null;
    this._drmSessionContextPromise = null;
    this._certSessionReady = false;
    this._telemetry = null;
    this._telemetryHealth = { last: null, dropped: 0 };
    this._lastSearchText = null;
    this._cookieWarned = false;
    // The account's bought tracks (#1494), and a read of them in flight.
    this._ownedTracks = null;
    this._ownedPromise = null;
    // The loves caches (#1559): the mutation's gql entry and the kept likes
    // list request — both minted under the session that signed out — and the
    // minute the purchases read last failed (the next account's read starts
    // clean).
    this._lovesEntry = null;
    this._lovesList = null;
    this._lovesOwnedFailedAt = null;
    // The top-songs list's purchases read (plugin 1.28.x): the same remembered
    // failure, for the same reason — and it belongs to the account too.
    this._topSongsOwnedFailedAt = null;
    this._csrfHarvest = null;
    this._configRead = null;
    return finalPost;
  },

  // ── The signed-in verdict ──────────────────────────────────────────────────
  // The plugin's composition of the host's facts (webSession.state() →
  // { url, signInUrl, cookieNames } — read through sessionState, which also
  // runs the generation check) with Amazon's pure predicates — the
  // composition the host's isSignedIn ran until #1356 M10 moved every
  // session surface here. Ready means signed in AND a profile chosen (a window still on the
  // profile picker is not ready, even with a cookie set); a page is never
  // proof of a session, and only the sign-in window's URL is authoritative
  // (the hidden view keeps whatever URL its last navigation left behind).
  isSignedIn: async function () {
    const lib = this.requireLib();
    const state = await this.sessionState();
    if (!state) return false;
    const cookies = lib.amazonAuthCookieState(state.cookieNames);
    if (cookies === 'none') return false;
    // The auth-cookie names are an implementation detail Amazon can rotate.
    // A jar with no known name but another auth-shaped one (x-main, at-*,
    // sess-at-*) is a live session under new names: trust it, and say so
    // once.
    if (cookies === 'rotated' && !this._cookieWarned) {
      this._cookieWarned = true;
      console.warn('[Amazon] no auth cookie matched (at-main|sess-at-main|at-acb) but other Amazon session cookies are set — Amazon may have rotated cookie names');
    }
    if (state.signInUrl && lib.pageBlocksPlayback(state.signInUrl)) return false;
    return true;
  },

  // ── The plan gate (#1220): only Music Unlimited plays ──────────────────────
  // The plugin's copy of the gate the deleted amazonmusic-search-tracks
  // handler ran (amazonDmls.assertPlanPlays): the plan is config.json's
  // `tier`, read through the webSession bridge (the jar's cookies ride the
  // fetch), mapped by amazonPlanFromTier, cached 30 min ONLY when the reading
  // is unlimited — a refusal (prime/unknown) re-reads within the 1-min TTL —
  // and unknown BLOCKS (a format change on Amazon's side must show up as a
  // message, not as plays the plan may not cover). Search checks it only when
  // signed in — a signed-out search must still answer not-signed-in, the
  // sign-in prompt — and before searching. The plugin has no refresh channel,
  // so the refusal TTL is the upgrade path's backstop: an upgrade unblocks
  // the search a minute later at the worst. { refresh: true } skips the TTL
  // cache (the status read's "read it from Amazon, not the cache" — the old
  // host getStatus's refreshPlan).
  getPlan: async function ({ refresh } = {}) {
    const lib = this.requireLib();
    const ws = this.hostBridge('webSession');
    if (!ws) return 'unknown';
    const now = Date.now();
    const s = this._planState;
    // dmls's own shape (amazon-dmls.js getPlan): a FORCED re-read skips the
    // cache entirely — it exists to catch a change — and a scheduled read
    // serves it within the TTL. Only an UNLIMITED reading earns the 30-min
    // TTL. The plugin has no refresh channel, so a refused reading (prime /
    // unknown) re-reads within the 1-min TTL: an upgrade unblocks search a
    // minute later at the worst, and the status read (refresh: true) catches
    // it at once where the person is looking. The harmful error is a false
    // refusal (an Unlimited account blocked); a false unlimited reading costs
    // at most one failed play's manifest refusal.
    if (!refresh && s) {
      const ttl = s.plan === 'unlimited' ? lib.PLAN_TTL_MS : lib.PLAN_UNKNOWN_TTL_MS;
      if (now - s.at < ttl) return s.plan;
    }
    // Join an in-flight read only when it started under the same session
    // generation — a read that started before a sign-out belongs to the old
    // account, and joining it would gate the new account on the old plan.
    if (this._planPromise && this._planPromiseGeneration === this._sessionGeneration) {
      return this._planPromise;
    }
    const startedGeneration = this._sessionGeneration;
    this._planPromiseGeneration = startedGeneration;
    const myPlanPromise = this._planPromise = (async () => {
      let config = {};
      try {
        const out = await ws.fetch(lib.SESSION, {
          url: lib.CONFIG_URL,
          method: 'GET',
          headers: { Accept: 'application/json', Referer: 'https://music.amazon.com/' }
        });
        if (out && out.success && typeof out.text === 'string') {
          config = JSON.parse(out.text); // a bad reply reads as no tier → unknown
          // A mint right after this read takes it (#1603).
          if (this._sessionGeneration === startedGeneration) {
            this._configRead = { config, at: Date.now(), generation: startedGeneration };
          }
        }
      } catch (e) { /* a failed fetch reads as no tier → unknown */ }
      const plan = lib.amazonPlanFromTier(lib.tierFromConfig(config));
      // The dmls gate's rule, exactly (amazon-dmls.js getPlan): only a FORCED
      // re-read that comes back without a tier (offline, a bad reply) keeps a
      // known plan — that would otherwise block an Unlimited account for a
      // minute because Settings opened — and it keeps the reading WITHOUT
      // re-caching it (the stale timestamp stands, so a scheduled re-read
      // that follows stays the judge). The generation check is the plugin's
      // equivalent of dmls's onSignOut-forgets: a known plan from before a
      // sign-out belongs to the old account. A SCHEDULED re-read stays the
      // judge: it reads what came back (unknown), so a hornet rename of
      // `tier` surfaces as plan-ineligible here exactly as it does host-side,
      // never as this plugin serving its last Unlimited reading until a
      // restart or sign-out.
      if (
        refresh && plan === 'unknown' &&
        s && s.plan !== 'unknown' &&
        this._sessionGeneration === startedGeneration
      ) {
        return s.plan;
      }
      // A sign-out raced the read (the generation bumped): the reading
      // belongs to the old account — don't cache it under the new one (the
      // generation drop in sessionState is worthless if this write lands
      // after it).
      if (this._sessionGeneration === startedGeneration) {
        this.notePlanReading(plan);
      }
      return plan;
    })();
    try {
      return await this._planPromise;
    } finally {
      // Clear only this call's slot: an overlapping read that started after a
      // generation bump owns the field now, and a third read must join it,
      // not start a third fetch.
      if (this._planPromise === myPlanPromise) this._planPromise = null;
    }
  },

  // The plan-reading write: every `_planState` write site goes through here.
  // A reading that turns `unlimited` FROM non-unlimited clears the
  // ACCOUNT-scoped rendition-group refusals (the `license-denied` entries —
  // the next reading's plan may cover the group; the `build-refused` ones
  // stay: the build's VMP signature did not change with the plan). Off
  // Music Unlimited only a bought track reaches a licence (#1494,
  // assertPlanPlaysAsin), and a group refused for it (HD on Prime, say)
  // must not outlive an upgrade: the return to unlimited is the moment the
  // old refusals go. A RE-read of an already-unlimited plan clears nothing (the
  // first-ever reading counts as the turn: there is nothing older to keep,
  // and the worst case is one extra refusal round-trip on the next track).
  notePlanReading: function (plan) {
    const previous = this._planState && this._planState.plan;
    this._planState = { plan, at: Date.now() };
    if (plan === 'unlimited' && previous !== 'unlimited' && this._refusedGroups) {
      for (const label of Array.from(this._refusedGroups.keys())) {
        if (this._refusedGroups.get(label) === 'license-denied') this._refusedGroups.delete(label);
      }
    }
  },

  // The stream request's plan gate for one ASIN (#1220, #1494), judging
  // the one plan reading this call makes (a second read can land on the
  // next account's plan when a sign-out races it, the generation rule).
  // plan-ineligible is not-ready to the resolver, so nothing is cached as a
  // 30-day noMatch and an upgrade re-resolves. Music Unlimited plays
  // anything; every other plan (Prime, a free account, one Parachord
  // couldn't read) plays a track the account bought, checked against
  // the plugin's OWN list of bought tracks (never a flag on the track, which
  // a cached source or a caller could carry); everything else refuses as
  // plan-ineligible, the engine's cue to play another source. A list that
  // can't be read is a plain not-ready ("try again"), not a plan refusal: the
  // track may well be one the account bought.
  assertPlanPlaysAsin: async function (asin) {
    const lib = this.requireLib();
    const plan = await this.getPlan();
    if (plan === 'unlimited') return plan;
    // plugins.md's contract for the DRM pair: a refusal carries the plan as
    // the service names it (.planKey), the field the engine's refusal
    // handlers read.
    let owned;
    try {
      owned = await this.getOwnedTracks();
    } catch (error) {
      console.warn('[Amazon] bought tracks unavailable for a play: ' + ((error && error.message) || error));
      throw lib.notReady('not-ready', "Couldn't read your Amazon purchases. Try again in a minute.");
    }
    if (owned.byAsin.has(asin)) return plan;
    const err = lib.notReady('plan-ineligible', lib.amazonPlanMessage(plan) || lib.amazonPlanMessage('unknown'));
    err.planKey = plan;
    throw err;
  },

  // The account's bought tracks (#1494): { tracks, byAsin, at, stop }, read
  // by the library page flow on the BACKGROUND lane, joined while in flight
  // and kept OWNED_TTL_MS. The sign-out reset list drops both the list and
  // the read in flight, and a read that started before a sign-out never
  // lands: it is no longer this._ownedPromise when it settles, so it
  // answers superseded instead of storing the old account's purchases.
  getOwnedTracks: async function ({ refresh = false } = {}) {
    const lib = this.requireLib();
    const have = this._ownedTracks;
    if (!refresh && have && Date.now() - have.at < lib.OWNED_TTL_MS) return have;
    if (this._ownedPromise) return this._ownedPromise;
    const promise = this.enqueuePageFlow(() => this.ownedTracksPageFlow(), { lane: 'background' })
      .then((result) => {
        if (this._ownedPromise !== promise) throw lib.notReady('superseded', 'Signed out while reading Amazon purchases');
        this._ownedTracks = result;
        return result;
      })
      .finally(() => {
        if (this._ownedPromise === promise) this._ownedPromise = null;
      });
    this._ownedPromise = promise;
    return promise;
  },

  // A search off Music Unlimited (#1494): the bought tracks matching the query
  // (ownedTracksMatching), as catalog rows. An { artist, title } query with
  // no bought match answers plan-ineligible, which is not-ready: never a
  // cached miss, so the track is searched again after an upgrade or a new
  // purchase. A Search-page string with no match is simply no rows.
  searchOwned: async function (payload, plan) {
    const lib = this.requireLib();
    const owned = await this.getOwnedTracks();
    const rows = lib.ownedTracksMatching(owned.tracks, payload);
    if (!rows.length && typeof payload !== 'string') {
      const err = lib.notReady('plan-ineligible', lib.amazonPlanMessage(plan) || lib.amazonPlanMessage('unknown'));
      err.planKey = plan || 'unknown';
      throw err;
    }
    return rows;
  },

  // A gql replay that rides out a busy gate (a concurrent navigation holds
  // the host's readers/writer gate): the same bounded backoff the playlist
  // import uses, three 400ms retries then 1s steps. Answers { data } or
  // { error }; a gql error with no data is an error.
  replayGqlPatiently: async function (entry, body, { maxWaitMs = 12000 } = {}) {
    let outcome;
    for (let attempt = 0; ; attempt++) {
      try {
        outcome = await this.replayGql(entry, body);
      } catch (error) {
        outcome = { error: (error && error.message) || String(error) };
      }
      if (outcome.error !== 'busy') break;
      const wait = attempt < 3 ? 400 : 1000;
      const waited = attempt < 3 ? (attempt + 1) * 400 : 1200 + (attempt - 2) * 1000;
      if (waited > maxWaitMs) break;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
    if (outcome.error) return { error: outcome.error };
    const parsed = outcome.parsed || {};
    if (Array.isArray(parsed.errors) && parsed.errors.length && !parsed.data) {
      return { error: String((parsed.errors[0] || {}).message || 'Amazon gql error') };
    }
    return { data: parsed.data };
  },

  // The library page flow behind getOwnedTracks: load /my/purchases with
  // the capture window inside the load, take the page's own
  // LibraryPurchasedPageQuery request (the freshest csrf-ts among the page's own, never an echo, as
  // the home flow does), replay it and follow its pages
  // (paginateOwnedTracks: pageInfo.token as afterCursor, the continuation
  // the playlist pages take). A page that never asked for its songs, or a
  // first answer that isn't a song connection, is structural: not-ready,
  // never "owns nothing".
  ownedTracksPageFlow: async function () {
    const lib = this.requireLib();
    const ws = this.hostBridge('webSession');
    if (!ws) throw lib.notReady('not-ready', 'Amazon webSession bridge not available');
    const load = await ws.load(lib.SESSION, lib.OWNED_PAGE_URL, {
      capture: {
        urlPrefixes: [lib.GQL_URL + '*'],
        quietMs: lib.PAGE_CAPTURE_QUIET_MS,
        budgetMs: lib.PAGE_CAPTURE_BUDGET_MS
      }
    });
    if (!load || !load.success) {
      throw lib.notReady((load && load.reason) || 'load-failed', (load && load.error) || 'Amazon library page did not finish loading');
    }
    if (lib.pageBlocksPlayback(load.finalUrl)) {
      console.warn('[Amazon] bought tracks blocked: ' + load.finalUrl);
      throw lib.notReady('not-signed-in', 'Choose an Amazon Music profile');
    }
    this.keepCsrfHeaders(load.captures);
    const captured = (load.captures || []).filter(r => r.headers && !r.echo);
    let entry = null;
    let request = null;
    let bestTs = -1;
    for (const r of captured) {
      const req = lib.amazonMusicHomeRequest([r.body], lib.OWNED_OPERATION);
      if (!req) continue;
      const ts = Number(r.headers['csrf-ts'] || r.headers['Csrf-ts']) || 0;
      if (ts >= bestTs) { bestTs = ts; entry = r; request = req; }
    }
    if (!entry || !request) {
      const ops = lib.capturedOperationNames((load.captures || []).map(r => r.body)).join(', ') || 'none';
      console.warn('[Amazon] ' + lib.OWNED_PAGE_URL + ' never fired ' + lib.OWNED_OPERATION + '; gql operations seen: ' + ops);
      throw lib.notReady('not-ready', 'Amazon library page never asked for its songs');
    }
    const first = await this.replayGqlPatiently(entry, request);
    if (first.error) throw lib.notReady('not-ready', first.error);
    if (!lib.ownedTracksFromLibraryGql(first.data).envelope) {
      throw lib.notReady('not-ready', 'Amazon library response was not the expected shape');
    }
    const walked = await lib.paginateOwnedTracks({
      firstPageData: first.data,
      fetchPage: (cursor) => this.replayGqlPatiently(entry, {
        ...request,
        variables: { ...request.variables, afterCursor: cursor }
      })
    });
    console.log('[Amazon] bought tracks: ' + walked.tracks.length + ' over ' + walked.pages + ' page(s), stopped: ' + walked.stop);
    return {
      tracks: walked.tracks,
      byAsin: new Set(walked.tracks.map(t => t.asin)),
      // The purchased copy's COID by catalog ASIN: the library locker
      // streams a purchase by it (getStreamUrl, #1612).
      coidByAsin: new Map(walked.tracks.filter(t => t.coid).map(t => [t.asin, t.coid])),
      at: Date.now(),
      stop: walked.stop
    };
  },

  // ── Loves (#1559): the like and the likes list ──────────────────────────
  // The heart's reach on Amazon (the manifest's `loves`, needs: 'serviceId'
  // — the host finds the track's Amazon source and hands it in
  // track.sources.amazonmusic): the likeTrack mutation writes the like, the
  // LikedSongsPage query lists them. Both ride the ONE host web-session
  // instance like every other flow; the shapes are live-captured (2026-11-27,
  // docs/architecture/amazon-music.md "Loves" — every sentence there is a
  // requirement). Amazon publishes no like dates and no recency sort, so a
  // listed love carries no lovedAt and every import re-reads the whole list
  // (the dedupe absorbs it). Never an unlike: likeState stays 'LIKE'.

  // The last likes page flow's gql entry (the mutation's mint: headers are
  // operation-agnostic, and the mutation has no page to capture its own),
  // kept with the session generation and the harvest TTL. The spec-search
  // template is NOT taken as one: its 24h freshness outlives the csrf values
  // (the 10-min harvest bound), and a stale set is a failed push.
  lovedGqlEntry: function () {
    const e = this._lovesEntry;
    if (!e || e.generation !== this._sessionGeneration) return null;
    if (Date.now() - e.at > this.requireLib().CSRF_HARVEST_MAX_AGE_MS) return null;
    return e;
  },

  // The kept likes list state (the captured LikedSongsPage request and its
  // entry) a continuation page replays; same generation and TTL rules.
  lovedListState: function () {
    const s = this._lovesList;
    if (!s || s.generation !== this._sessionGeneration) return null;
    if (Date.now() - s.at > this.requireLib().CSRF_HARVEST_MAX_AGE_MS) return null;
    return s;
  },

  // The ONE page flow behind both loves paths (the owned flow's pattern on
  // the Songs page): load /my/songs with the capture window INSIDE the load,
  // take the page's own LikedSongsPage request (the freshest csrf-ts among
  // the page's own captures, never an echo — an echoed one is our own replay
  // traffic, and minting from it re-certifies session-aged headers, the
  // #1152 poisoning), keep the entry for the mutation and the csrf harvest
  // for a dmls mint, then replay the first page. The window ends AT the
  // page's own request (doneWhen, the playlist-import class: the op always
  // fires on load) and judges a half-loaded page's captures on timeout
  // (returnOnTimeout) — the flow reads LikedSongsPage off whatever the window
  // holds, and a capture with no request is the structural miss below.
  likedSongsPageFlow: async function () {
    const lib = this.requireLib();
    const ws = this.hostBridge('webSession');
    if (!ws) throw lib.notReady('not-ready', 'Amazon webSession bridge not available');
    const load = await ws.load(lib.SESSION, lib.LIKED_SONGS_PAGE_URL, {
      capture: {
        urlPrefixes: [lib.GQL_URL + '*'],
        quietMs: lib.PAGE_CAPTURE_QUIET_MS,
        budgetMs: lib.PAGE_CAPTURE_BUDGET_MS,
        doneWhen: { bodyIncludes: '"' + lib.LIKED_SONGS_OPERATION + '"' },
        returnOnTimeout: true
      }
    });
    if (!load || !load.success) {
      throw lib.notReady((load && load.reason) || 'load-failed', (load && load.error) || 'Amazon likes page did not finish loading');
    }
    // The after-load URL re-check: a wall means the session died mid-flight
    // (the page redirected to a sign-in wall while it loaded).
    if (lib.pageBlocksPlayback(load.finalUrl)) {
      console.warn('[Amazon] likes page blocked: ' + load.finalUrl);
      throw lib.notReady('not-signed-in', 'Choose an Amazon Music profile');
    }
    const captured = (load.captures || []).filter(r => r.headers && !r.echo);
    let entry = null;
    let request = null;
    let bestTs = -1;
    for (const r of captured) {
      const req = lib.likedSongsRequest([r.body]);
      if (!req) continue;
      const ts = Number(r.headers['csrf-ts'] || r.headers['Csrf-ts']) || 0;
      if (ts >= bestTs) { bestTs = ts; entry = r; request = req; }
    }
    if (!entry || !request) {
      const ops = lib.capturedOperationNames((load.captures || []).map(r => r.body)).join(', ') || 'none';
      console.warn('[Amazon] ' + lib.LIKED_SONGS_PAGE_URL + ' never fired ' + lib.LIKED_SONGS_OPERATION + '; gql operations seen: ' + ops);
      throw lib.notReady('not-ready', 'Amazon likes page never asked for your likes');
    }
    if (!request.variables || typeof request.variables !== 'object') {
      throw lib.notReady('not-ready', 'Unexpected Amazon likes query shape');
    }
    this.keepCsrfHeaders(load.captures);
    this._lovesEntry = { url: entry.url, headers: entry.headers, at: Date.now(), generation: this._sessionGeneration };
    this._lovesList = { entry: this._lovesEntry, request, at: Date.now(), generation: this._sessionGeneration };
    const first = await this.replayGqlPatiently(entry, request);
    if (first.error) throw lib.notReady('not-ready', first.error);
    return { entry: this._lovesEntry, request, data: first.data };
  },

  // A heart's like (lib/love-providers.js pluginLoveProvider, needs:
  // 'serviceId'): the track arrives with its Amazon source in
  // track.sources.amazonmusic — the same dig the DRM pair makes of a track
  // (drmAsinFromTrack). A track with no ASIN is no-match, never a guess (the
  // host only searches when the plug-in asks for it, and it doesn't: the
  // source must be one Amazon itself returned). A failed request THROWS (the
  // push queues a retry) and drops the entry, so the next attempt re-mints
  // instead of failing on the same stale headers until the TTL.
  loveTrack: async function (track, config) {
    const lib = this.requireLib();
    const asin = this.drmAsinFromTrack(track);
    if (!asin) return { ok: false, reason: 'no-match' };
    if (!(await this.isSignedIn())) {
      throw lib.notReady('not-signed-in', 'Sign in and choose an Amazon Music profile');
    }
    let entry = this.lovedGqlEntry();
    if (!entry) {
      // The entry check runs INSIDE the queued job: two hearts pushed while
      // no entry exists share one mint — the second takes the fresh entry the
      // first left instead of a second page flow (which, seconds after the
      // first /my/songs load, can hit the SPA no-refire below).
      const page = await this.enqueuePageFlow(async () => {
        const cached = this.lovedGqlEntry();
        return cached ? { entry: cached } : this.likedSongsPageFlow();
      }, { lane: 'foreground' });
      entry = page.entry;
    }
    const outcome = await this.replayGqlPatiently(entry, lib.likeTrackBody(asin));
    if (outcome.error || !lib.likeTrackReplyOk(outcome.data)) {
      // The MUTATION's entry only is dropped (a track-specific gql failure — a
      // delisted ASIN — must not take an in-flight import's kept list with
      // it): the list fails on its own terms and heals on its own next run.
      this._lovesEntry = null;
      throw new Error('Amazon Music: liking "' + ((track && track.title) || 'the track') + '" failed' + (outcome.error ? ' (' + outcome.error + ')' : ''));
    }
    console.log('[Amazon] liked ' + asin + ' ("' + ((track && track.title) || '') + '")');
    return { ok: true };
  },

  // One page of the user's likes (Import; the provider wraps this in the
  // contract's cursor paging — `cursor` is the previous page's `next`, null
  // for the first). The first page rides the page flow (the mint); a
  // continuation replays the kept request with afterCursor. Amazon carries
  // no like dates, so `total` stays 0 (unknown) and every item's lovedAt is
  // null — the walk reads the whole list each run and the dedupe absorbs it.
  //
  // THE LOVES ARE NEVER PLAN-GATED: every like lands whatever the account's
  // plan (a lapsed listener with a Prime or free account still imports the
  // whole library of likes — they arrive like Last.fm's, with no playable
  // source from the origin). Only the SOURCE is plan-honest: a source on a
  // row is a promise this plug-in plays it, and off Music Unlimited only the
  // bought tracks pass (#1494), so only those carry one — the same rule its
  // searches follow. A purchases read that fails attaches no source at all
  // (every love still lands); the next run retries it.
  getLovedPage: async function (args, config) {
    const lib = this.requireLib();
    const cursor = args && typeof args.cursor !== 'undefined' && args.cursor !== null ? args.cursor : null;
    if (!(await this.isSignedIn())) {
      throw lib.notReady('not-signed-in', 'Sign in and choose an Amazon Music profile');
    }
    let data;
    if (cursor === null) {
      const page = await this.enqueuePageFlow(() => this.likedSongsPageFlow(), { lane: 'foreground' });
      data = page.data;
    } else {
      const kept = this.lovedListState();
      if (!kept) throw new Error('The likes list read expired — run the import again');
      const outcome = await this.replayGqlPatiently(kept.entry, {
        ...kept.request,
        variables: { ...kept.request.variables, afterCursor: cursor }
      });
      if (outcome.error) {
        // The LIST's kept state only is dropped (its own terms — the mutation's
        // entry is a separate cache with the same headers, and a failure here
        // says nothing about a like the same session could still write).
        this._lovesList = null;
        throw new Error('Amazon Music: a likes page failed (' + outcome.error + ')');
      }
      data = outcome.data;
    }
    // The envelope is judged BEFORE the plan/purchases work (the parse's own
    // check is the belt): a structurally-bad response throws without paying a
    // purchases page flow for a page it wasn't going to use.
    const connection = data && data.user && data.user.tracks;
    if (!(connection && Array.isArray(connection.edges))) {
      throw lib.notReady('not-ready', 'Amazon likes response was not the expected shape');
    }
    // Which rows this account's plan plays: every one on Music Unlimited, the
    // bought ones on every other plan (the same reading the play gates use —
    // cached, warm off Unlimited: getStatus starts the purchases read). A
    // purchases read that fails is remembered for a minute (the plan's own
    // refused-reading window), so a persistent failure costs one page flow per
    // minute, not one per imported page.
    let playableAsins = null;
    if ((await this.getPlan()) !== 'unlimited') {
      const failedAt = this._lovesOwnedFailedAt;
      if (failedAt != null && Date.now() - failedAt < lib.PLAN_UNKNOWN_TTL_MS) {
        playableAsins = new Set();
      } else {
        try {
          playableAsins = (await this.getOwnedTracks()).byAsin;
          this._lovesOwnedFailedAt = null;
        } catch (error) {
          this._lovesOwnedFailedAt = Date.now();
          console.warn('[Amazon] likes: the purchases could not be read, so no row carries an Amazon source: ' + ((error && error.message) || error));
          playableAsins = new Set();
        }
      }
    }
    const page = lib.lovedItemsFromLikedSongsGql(data, playableAsins);
    const info = connection && connection.pageInfo;
    const next = info && info.token && info.hasNextPage !== false ? info.token : null;
    return { items: page.items, skipped: page.skipped, total: 0, returned: connection.edges.length, next };
  },

  // ── The session surfaces (#1356 M10): the status reply, sign-in, sign-out ──
  // The host's sign-in window, sign-out and getStatus died with this move; the
  // plugin is the session authority (docs/architecture/amazon-music.md,
  // "Sign-in"). All three ride the ONE host web-session instance through the
  // webSession bridge like every other flow.

  // The status reply (capabilities.status, docs/architecture/plugins.md
  // "Status and playback limits"): one answer feeds the playback limit map
  // (pluginStatusLimit over playbackLimit), the resolver tile and the
  // Settings sign-in row (pluginStatusRow over statusLabel/statusMessage).
  // The plan is read FRESH — the old getStatus's refreshPlan: the read runs
  // on the settings path (startup, Settings open, the panel, a plan
  // refusal), where an upgrade must show at once, and a signed-out reply
  // reads no plan at all (config.json needs the session). `cdm` is the
  // build's Widevine verdict (cdmAvailable below) — an extra field the
  // sign-in prompt gate reads so it never opens a window a build can't play
  // from; everything else in the reply is the documented shape.
  getStatus: async function () {
    const lib = this.requireLib();
    const signedIn = await this.isSignedIn();
    let plan = null;
    if (signedIn) {
      try {
        // FRESH on purpose, on every call — the background not-signed-in
        // prompt decisions go through this reply too, so the prompt gate
        // always sees the current plan (the one config.json round trip it
        // costs is the price of that; #1440 review, note 4).
        plan = await this.getPlan({ refresh: true });
      } catch (e) { plan = 'unknown'; }
    }
    const cdm = await this.cdmAvailable();
    const limit = signedIn ? lib.amazonPlaybackLimit(plan) : null;
    // Off Music Unlimited the searches answer from the bought tracks
    // (#1494): start reading them now, so the first searches after launch
    // join a read already under way. Never awaited — the status reply has
    // its own budget.
    if (plan && plan !== 'unlimited') this.getOwnedTracks().catch(() => {});
    return {
      signedIn,
      playbackLimit: limit,
      // 'Setup required' is the signed-out wording — the tile's own badge
      // and the Settings row agree (a signed-out Amazon still searches and
      // plays nothing until the sign-in; the dialog opens only when the
      // user asks for Amazon).
      statusLabel: signedIn ? null : 'Setup required',
      statusMessage: signedIn
        // The blocked plan's message; nothing to add on unlimited. Signed out,
        // the profile-picker hint rides along — choosing a profile is the
        // step people miss (the docs' sign-in section exists because of it).
        ? (limit && limit.message ? limit.message : null)
        : (cdm
          ? 'Sign in with your Amazon Music account, then choose a profile if Amazon asks.'
          : 'This build cannot play DRM-protected Amazon streams'),
      cdm
    };
  },

  // Does this build carry a Widevine CDM at all? The old host read
  // (electron.components.status() in main, via the IPC status) died with
  // this move; the plugin's DRM pair runs in the renderer, and the
  // renderer's own EME probe is the honest fact — requestMediaKeySystemAccess
  // is the same gate playback itself passes (the shared engine's
  // getSupportedCodecFamilies probes the same way; the minimal config, never
  // a stricter robustness ask — one false-negatives on working L3 CDMs).
  // Only a TRUE answer caches: a CDM never leaves a process, but a FALSE can
  // be a moment, not a verdict — on a first launch the probe can run while
  // castlabs is still installing the CDM (main.js's waitForWidevine gives up
  // after 10s and opens the window anyway), and the old host read saw the
  // install finish because it re-read components.status() on every
  // getStatus. A latched false would show "cannot play DRM-protected streams"
  // and turn every Sign in into the no-CDM toast until a restart, so a false
  // re-probes on the next read; an in-flight probe is joined, never
  // duplicated.
  cdmAvailable: async function () {
    if (this._cdmProbe !== true) {
      const probe = this._cdmProbeInFlight || (this._cdmProbeInFlight = (async () => {
        const nav = (typeof window !== 'undefined' && window.navigator) || (typeof navigator !== 'undefined' ? navigator : null);
        if (!nav || typeof nav.requestMediaKeySystemAccess !== 'function') return false;
        try {
          const access = await nav.requestMediaKeySystemAccess('com.widevine.alpha', [{
            initDataTypes: ['cenc'],
            audioCapabilities: [{ contentType: 'audio/mp4; codecs="mp4a.40.2"' }]
          }]);
          return !!access;
        } catch (e) {
          return false;
        }
      })());
      // Latch only a true. A false stays a false for THIS reply alone; the
      // slot clears so the next read probes again — and an overlapping call
      // joins this probe rather than starting a second one.
      probe.then(
        (verdict) => { this._cdmProbe = verdict; },
        () => { this._cdmProbe = false; }
      ).finally(() => {
        if (this._cdmProbeInFlight === probe) this._cdmProbeInFlight = null;
      });
      try {
        return await probe;
      } catch (e) {
        return false;
      }
    }
    return true;
  },

  // The prompt rule for the renderer's sign-in flow (the pure decision the
  // renderer's manageAmazonMusic calls through the loaded resolver): while
  // the auth cookies say the session is live, a not-signed-in is a hiccup
  // (Amazon's periodic session-token refresh catching a page load) — retry
  // quietly; only a streak lasting a minute (most likely the profile picker
  // waiting for a choice) prompts. See _lib's signInPromptDecision.
  signInPromptDecision: function (inputs) {
    return this.requireLib().signInPromptDecision(inputs);
  },

  // Sign-in: the visible window over the bridge's signIn protocol — the host
  // shows the window (no preload; it must behave like a normal browser
  // window), loads the page (unbudgeted on purpose: this is the one window
  // the person watches) and ticks once a second with
  // { url, cookieNames }; the plugin supplies the verdict, Amazon's own
  // positive-signal rule (signInLanded: a non-wall music.amazon.com URL —
  // HOST equality, never a substring — stable two ticks AND an auth cookie,
  // or, once the window has been through Amazon's sign-in pages, a path off
  // the bare home page or a third stable tick; the cookie is one accepted
  // signal, not a requirement, so Amazon rotating the cookie names cannot
  // leave the window waiting forever, and a logged-out visitor parked on the
  // home page is never taken for a sign-in). lastUrl/stableTicks are kept
  // here because signInLanded's tick counting is its own. Resolves
  // { success, signedIn } — the same shape the old host openLogin answered.
  signIn: async function () {
    const lib = this.requireLib();
    const ws = this.hostBridge('webSession');
    if (!ws || typeof ws.signIn !== 'function') {
      return { success: false, error: 'no web-session bridge' };
    }
    let lastUrl = null;
    let stableTicks = 0;
    let sawSignInPage = false;
    const out = await ws.signIn(lib.SESSION, lib.HOME_URL, {
      window: { width: lib.SIGN_IN_WINDOW.width, height: lib.SIGN_IN_WINDOW.height },
      decide: (tick) => {
        const hasCookie = lib.amazonAuthCookieState(tick.cookieNames) !== 'none';
        if (lib.signInTickLeftMusicHost(tick.url)) sawSignInPage = true;
        const verdict = lib.signInLanded({ url: tick.url, lastUrl, stableTicks, hasCookie, sawSignInPage });
        lastUrl = tick.url;
        stableTicks = verdict.stableTicks;
        return verdict.landed;
      }
    });
    return out || { success: false };
  },

  // Sign-out. The partition (persist:amazon-music) is Amazon-only, so the
  // whole-session clear is correctly scoped — the machinery half is the
  // host's clear() behind the bridge: the views die, the sign-in window
  // closes, the webRequest capture detaches, the chain cuts and the storage
  // clears. The plugin's half runs FIRST: every session-scoped state this
  // instance holds drops (dropSessionState, which also posts the final
  // telemetry accounting — the stream the old account was playing gets its
  // trackStreamed pair), and the returned post is AWAITED before the clear:
  // the accounting goes out while the session still lives, never racing the
  // clear that destroys the cookies it needs. clear() bumps the generation
  // too, but the next getStatus must not serve the old account's plan
  // reading for even one read.
  signOut: async function () {
    const lib = this.requireLib();
    const ws = this.hostBridge('webSession');
    if (!ws || typeof ws.clear !== 'function') {
      return { success: false, error: 'no web-session bridge' };
    }
    const finalPost = this.dropSessionState();
    // Re-learn the generation on the next state read: the drop above already
    // ran for THIS sign-out, and clear()'s bump must not run it twice.
    this._sessionGeneration = null;
    // The final accounting goes out while the session still lives: the post
    // is AWAITED here, before the clear — its fetch needs the cookies the
    // clear destroys. best-effort still: a failed post (or none) never
    // blocks the sign-out.
    if (finalPost) await finalPost;
    const out = await ws.clear(lib.SESSION);
    if (!out || out.success !== true) {
      return { success: false, error: (out && out.error) || 'sign-out failed' };
    }
    return out;
  },

  // ── The DRM pair (#1356 M4, live since M9) ─────────────────────────────
  // getPlaybackManifest + relayLicense, moved from amazon-dmls.js (the
  // main-side provider died with this move). The flows ride the same ONE host
  // web-session instance through the webSession bridge (this.hostBridge): the
  // dmls POSTs and the telemetry events go out via webSession.fetch (the
  // session's cookie jar rides them — Amazon's licence server needs the
  // auth cookies, and Electron's net module attaches them reliably only that
  // way), and the csrf triplet mints via a page flow's own capture (the old
  // host mint's pattern, `load(url, {capture})` + the placeholder filter).
  // The engine prefers this pair when it exists (use-playback-engine's
  // pluginWidevine gate); main's widevine provider registration for
  // 'amazonmusic' is gone, and the bridge's gates (sender, session, cap, the
  // shared manifest rate window) still apply — the plugin hands the manifest
  // UP through widevine:open-session and answers licence challenges forwarded
  // back from main.

  // The requested ASIN out of the WHOLE track the engine hands the plugin
  // (M4: the plugin digs its own identifier; the host stopped pre-extracting
  // one). The dig is the old host extraction's inputs verbatim — the track's
  // amazonmusic source record carries `amazonAsin`.
  drmAsinFromTrack: function (track) {
    const t = track && typeof track === 'object' ? track : {};
    const sources = t.sources && typeof t.sources === 'object' ? t.sources : {};
    const byId = sources[this.id] || sources.amazonmusic;
    return t.amazonAsin
      || (byId && byId.amazonAsin)
      || t.asin
      || null;
  },

  // A purchase as a plain stream URL from the library locker (#1612): what
  // Amazon's own web player plays a bought track from, a progressive MP3
  // from a signed URL that expires in about 25 minutes, with no DRM. Only
  // for a track on the plug-in's own purchases list (never a flag on the
  // track, as assertPlanPlaysAsin); null for anything else. The host plays
  // it where it has no Widevine engine, or when the DRM stream didn't start
  // (use-playback-engine.js). The URL is built at play time and never kept
  // or logged: it is a replayable credential for that file.
  getStreamUrl: async function (track, config) {
    const lib = this.requireLib();
    const asin = this.drmAsinFromTrack(track);
    if (!asin) return null;
    if (!(await this.isSignedIn())) {
      throw lib.notReady('not-signed-in', 'Sign in and choose an Amazon Music profile');
    }
    let owned;
    try {
      owned = await this.getOwnedTracks();
    } catch (error) {
      console.warn('[Amazon] bought tracks unavailable for a purchase stream: ' + ((error && error.message) || error));
      throw lib.notReady('not-ready', "Couldn't read your Amazon purchases. Try again in a minute.");
    }
    // By the ASIN, else by the song: on Unlimited the source is a catalog
    // copy, often not the release that was bought (#1629).
    const coid = lib.ownedCoidFor(owned.tracks, {
      asin,
      title: track && track.title,
      artist: track && track.artist,
      duration: track && track.duration
    });
    if (!coid) return null;
    const ctx = await this.ensureSessionContext();
    const body = lib.amazonStreamingUrlsBody({
      coid,
      customerId: ctx.customerId,
      deviceId: ctx.deviceId,
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
      requestId: (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2)
    });
    const { status, text } = await this.dmls(ctx, lib.STREAMING_URLS_TARGET, body);
    if (status !== 200) {
      throw lib.notReady('load-failed', 'Amazon Music: the purchase stream request failed (HTTP ' + status + ')');
    }
    let json = null;
    try { json = JSON.parse(text); } catch (e) { /* below */ }
    const url = lib.streamingUrlFromReply(json);
    if (!url) throw lib.notReady('load-failed', 'Amazon Music: no stream for this purchase');
    console.log('[Amazon] purchase stream ready');
    return url;
  },

  getPlaybackManifest: async function (track, config) {
    const lib = this.requireLib();
    const asin = this.drmAsinFromTrack(track);
    if (!asin) {
      throw lib.notReady('invalid', 'Amazon Music: no ASIN to play');
    }
    if (!(await this.isSignedIn())) {
      throw lib.notReady('not-signed-in', 'Sign in and choose an Amazon Music profile');
    }
    // Music Unlimited plays everything; Prime only the account's bought
    // tracks (#1220, #1494): refused BEFORE any manifest request. The gate
    // runs before the mint (#1603): off Unlimited it waits on the purchases
    // read, whose page leaves the csrf triplet the mint then takes, so a
    // first play after launch costs one page load, not that read and a
    // second page. The mint reuses the gate's config.json read.
    await this.assertPlanPlaysAsin(asin);
    const ctx = await this.ensureSessionContext();
    if (this.wantsFairPlay()) return this.fairPlayManifest(asin, ctx);
    // THE CATALOGUE ASIN FIRST, substitution only as a rescue (#1744).
    // `tryAsinSubstitution: true` lets Amazon hand over whichever pressing it
    // prefers, and that pressing can be a STEREO-ONLY deliverable: live, the
    // catalogue ASIN B07N7PMRKJ ("bury a friend") carries the Atmos sets
    // (`ec-3` JOC 770k + `ac-4` IMS under the `3D` rendition label — live,
    // 2026-11-30, over ten Atmos tracks on one account) while the
    // deliverable it substitutes to (B07ZJWCMTG) answers with the SD/LD/HD
    // ladder only — so the spatial opt-in had nothing to pick and every play
    // fell back to HD FLAC. Asking for the ASIN we were handed is one request
    // (the client the track came from found it playable) and is what the
    // native apps get; the substitutable request stays as the fallback for a
    // catalogue ASIN that is not deliverable on its own
    // (CONTENT_NOT_ELIGIBLE / NOT_FOUND / an empty manifest).
    const musicAgent = await this.musicAgent();
    const fetchManifest = async (substitute) => {
      // The session FIRST, every attempt: dmls()'s own auth-rot retry may have
      // re-minted (a 400 that smells like auth drops the context and retries
      // once), and a rescue built from the previous context's csrf triplet
      // would be refused for a session that is fine.
      const session = await this.ensureSessionContext();
      const body = lib.amazonDmlsManifestBody({
        asin,
        customerId: session.customerId,
        marketplaceId: session.marketplaceId,
        territoryId: session.territoryId,
        deviceId: session.deviceId,
        musicAgent,
        tryAsinSubstitution: substitute
      });
      if (!body) throw lib.notReady('invalid', 'Amazon Music: manifest body incomplete');
      const { status, text } = await this.dmls(session, 'getDashManifestsV2', body);
      let json = null;
      try { json = JSON.parse(text); } catch { /* fall through */ }
      return { status, text, json, entry: json && json.contentResponseList && json.contentResponseList[0] };
    };
    const answerPlayable = (answer) => !!(answer && answer.status === 200 && answer.entry
      && answer.entry.contentResponseStatusCode === 'SUCCESS' && answer.entry.manifest
      && lib.mpdHasPlayableAudio(answer.entry.manifest));
    // Only a CONTENT refusal is substitutable: Amazon answered 200 and said
    // something about this ASIN (the refusal vocabulary rides the 200 body —
    // no non-200 content refusal has been observed for manifests). A
    // bridge/transport failure (status -1), a rate limit or a 5xx says
    // nothing about the pressing, so a second POST cannot fix it; it would
    // only spend another fetch timeout out of the play's manifest budget.
    const answerRefused = (answer) => !!(answer && answer.status === 200 && !answerPlayable(answer));
    let answer = await fetchManifest(false);
    if (answerRefused(answer)) {
      const firstShot = answer;
      const why = firstShot.entry ? firstShot.entry.contentResponseStatusCode : 'no content response';
      try {
        const rescued = await fetchManifest(true);
        if (answerPlayable(rescued)) {
          console.log('[Amazon dmls] manifest ' + asin + ': the catalogue ASIN answered ' + why
            + ' — retried with ASIN substitution → ' + String(rescued.entry.substituteAsin || 'no substitute'));
          answer = rescued;
        } else {
          // The rescue answered about the content too, and was refused as
          // well: the catalogue answer's refusal is the honest one (it is the
          // ASIN the user asked for), so it stays — but the retry ran, and the
          // log says so instead of explaining only the first failure.
          console.log('[Amazon dmls] manifest ' + asin + ': the catalogue ASIN answered ' + why
            + '; the substitution retry answered '
            + (rescued.entry ? rescued.entry.contentResponseStatusCode : 'HTTP ' + rescued.status));
        }
      } catch (substituteErr) {
        // The catalogue attempt's own error is the real one: it is the request
        // the user's track failed on, and the substitute request only exists
        // to rescue it.
        console.log('[Amazon dmls] manifest ' + asin + ': substitution retry threw ('
          + String(substituteErr && substituteErr.message || substituteErr).slice(0, 120) + ')');
      }
    }
    const { status, text, json, entry } = answer;
    if (status !== 200 || !json) {
      throw lib.notReady(status === -1 ? 'load-failed' : 'playback-failed',
        'Amazon Music: manifest HTTP ' + status + ': ' + (lib.licenseDenialSummary(text) || '').slice(0, 160));
    }
    if (!entry || entry.contentResponseStatusCode !== 'SUCCESS' || !entry.manifest) {
      throw lib.notReady('playback-failed',
        ('Amazon Music: manifest error ' + (entry ? entry.contentResponseStatusCode : 'empty') + ': ' + ((entry && entry.contentResponseStatusMessage) || '')).trim());
    }
    const substituteAsin = entry.substituteAsin || null;
    const cdnType = entry.cdnType || null;
    const musicDashVersion = entry.musicDashVersion || null;
    // A key group in the manifest is a license request Shaka will make whether
    // or not anything selects it, so a refusal that is only remembered at
    // selection time still pays the round-trip on every track. Drop the
    // refused groups from the manifest we hand the player instead — BEFORE
    // the protectionSets are computed, so the reply's sets describe the SERVED
    // manifest (a dropped group can never be blamed by error attribution).
    let manifest = entry.manifest;
    let droppedGroups = [];
    if (this._refusedGroups && this._refusedGroups.size) {
      const filtered = lib.mpdDropRenditionGroups(manifest, Array.from(this._refusedGroups.keys()));
      if (filtered.dropped.length) {
        manifest = filtered.manifest;
        droppedGroups = filtered.dropped;
      }
    }
    const protectionSets = lib.mpdContentProtectionSets(manifest);
    // The full rung/KID shape, not just one KID per set: which rungs a track
    // offers and which rendition group each set rides is what every
    // license-shaped investigation needs, and it is otherwise only readable
    // from a pasted MPD. The roster is built from the SERVED manifest — when
    // filtering changed the document, print served/original so the size next
    // to the roster can not be misread as the raw answer's.
    const roster = protectionSets
      .map((g) => g.family + (g.groupLabel ? '/' + g.groupLabel : '')
        + '(' + ((g.kids || []).length
          ? (g.kids.length === 1 ? 'KID-' + String(g.kids[0]).slice(0, 6) : g.kids.length + ' KIDs')
          : 'clear') + ') '
        + g.reps.map((r) => (r.codecs || '?') + '@' + Math.round((r.bandwidth || 0) / 1000) + 'k').join(' '))
      .join(' | ');
    const sizeNote = manifest === entry.manifest
      ? Math.round(entry.manifest.length / 1024) + 'KB'
      : Math.round(manifest.length / 1024) + '/' + Math.round(entry.manifest.length / 1024) + 'KB';
    console.log('[Amazon dmls] manifest ' + asin + (substituteAsin ? ' → substitute ' + substituteAsin : '')
      + ' (' + sizeNote + ', ' + roster + ')'
      + (droppedGroups.length ? ' [dropped refused groups: ' + droppedGroups.join(',') + ']' : ''));
    // CAQ= cert pre-charge once per session (the page world used to do this
    // in its Shaka setup; warm it lazily on the first successful manifest).
    this.kickCertWarm();
    // The LIVE context if anything re-minted mid-request (dmls's auth-rot
    // retry), else the one this play opened with. NOT ensureSessionContext():
    // a null here means a sign-out raced the fetch, and minting would both
    // add a page flow to the manifest's budget and hand the relay a NEW
    // account's triplet for the OLD account's manifest.
    const replySession = this._drmSessionContext || ctx;
    return {
      manifest,
      type: 'dash',
      drm: 'widevine',
      // The plugin's identifier extraction, riding the reply's optional
      // extras: the host's trackSession entity keys provenance and
      // play-started telemetry off it, layering the SERVED asin over it when
      // Amazon substitutes one.
      asin: String(asin),
      substituteAsin,
      musicDashVersion,
      cdnType,
      protectionSets,
      // The opaque context relayLicense + telemetry need, carried main-side on
      // the licence session and forwarded back with every challenge (data,
      // never closures — it crosses IPC by value).
      // The CURRENT session, not the one read before the request: an auth-rot
      // retry inside dmls() (or the rescue's) re-mints, and the licence relay
      // must carry the triplet that mint produced.
      context: {
        customerId: replySession.customerId,
        marketplaceId: replySession.marketplaceId,
        territoryId: replySession.territoryId,
        region: replySession.region,
        tier: replySession.tier,
        deviceType: replySession.deviceType,
        deviceId: replySession.deviceId,
        csrfToken: replySession.csrfToken,
        csrfRnd: replySession.csrfRnd,
        csrfTs: replySession.csrfTs,
        substituteAsin,
        musicDashVersion,
        cdnType
      }
    };
  },

  // A host with no Widevine engine plays FairPlay instead (#1627): iOS. The
  // host says which it is in this.host.platform (the plug-in host contract);
  // an app without the contract is desktop or Android, both Widevine.
  wantsFairPlay: function () {
    return !!(this.host && this.host.platform === 'ios');
  },

  // getPlaybackManifest's FairPlay half (#1627): the HLS URL, Amazon's
  // certificate and the header lists, as { type: 'hls-fairplay', ... }. The
  // host's engine builds each SPC with the certificate and hands it to
  // relayLicense with this reply's context. Called after the plan gate.
  fairPlayManifest: async function (asin, ctx) {
    const lib = this.requireLib();
    const body = lib.amazonFairPlayManifestBody({
      asin,
      customerId: ctx.customerId,
      marketplaceId: ctx.marketplaceId,
      territoryId: ctx.territoryId,
      entitlementList: lib.amazonEntitlementList(ctx.tier),
      deviceId: ctx.deviceId,
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
      requestId: (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2)
    });
    if (!body) throw lib.notReady('invalid', 'Amazon Music: manifest body incomplete');
    const { status, text } = await this.dmls(ctx, lib.FAIRPLAY_MANIFEST_TARGET, body);
    let json = null;
    try { json = JSON.parse(text); } catch { /* fall through */ }
    if (status !== 200 || !json) {
      throw lib.notReady(status === -1 ? 'load-failed' : 'playback-failed',
        'Amazon Music: FairPlay manifest HTTP ' + status + ': ' + (lib.licenseDenialSummary(text) || '').slice(0, 160));
    }
    const stream = lib.fairPlayStreamFromReply(json);
    if (!stream) {
      const entry = json.contentResponseList && json.contentResponseList[0];
      throw lib.notReady('playback-failed', 'Amazon Music: FairPlay manifest error ' + ((entry && entry.statusCode) || 'empty'));
    }
    console.log('[Amazon dmls] FairPlay manifest ' + asin);
    return {
      type: 'hls-fairplay',
      drm: 'fairplay',
      url: stream.url,
      certificate: stream.certificate,
      headers: stream.headers,
      asin: String(asin),
      context: {
        drmType: 'FAIRPLAY',
        customerId: ctx.customerId,
        marketplaceId: ctx.marketplaceId,
        territoryId: ctx.territoryId,
        region: ctx.region,
        tier: ctx.tier,
        deviceType: ctx.deviceType,
        deviceId: ctx.deviceId,
        csrfToken: ctx.csrfToken,
        csrfRnd: ctx.csrfRnd,
        csrfTs: ctx.csrfTs
      }
    };
  },

  relayLicense: async function (challengeB64, context) {
    const lib = this.requireLib();
    const challenge = String(challengeB64 || '');
    // CDM challenges are ~7KB observed; b64 alphabet only. An oversize or
    // non-b64 blob would 400 opaquely downstream.
    if (!/^[A-Za-z0-9+/=]+$/.test(challenge) || challenge.length > 65536) {
      throw new Error('Amazon Music: invalid license challenge');
    }
    // The licence body's session bits: the passed context is the snapshot the
    // session opened with; the plugin's own mint is at least as fresh (an
    // auth-rot re-mint updates it mid-session and the passed snapshot cannot —
    // it is frozen main-side on the session). Prefer the live mint, fall back
    // to the passed snapshot, and let the auth-rot retry below refresh
    // whichever was used. The cert warm calls this with no context at all.
    const ctx = this._drmSessionContext
      || (context && typeof context === 'object' && context.customerId && context.csrfToken ? context : null)
      || (await this.ensureSessionContext());
    // FairPlay or Widevine: the session's own context says (the reply that
    // opened it), else the host (#1627). The live mint carries no DRM type.
    const drmType = (context && context.drmType === 'FAIRPLAY') || this.wantsFairPlay() ? 'FAIRPLAY' : 'WIDEVINE';
    const body = lib.amazonDmlsLicenseBody({
      challenge,
      customerId: ctx.customerId,
      deviceId: ctx.deviceId,
      musicAgent: await this.musicAgent(),
      drmType
    });
    if (!body) throw new Error('Amazon Music: license body incomplete');
    const { status, text } = await this.dmls(ctx, 'getLicenseForPlaybackV2', body);
    if (status === 400) {
      // A 400 is NOT always the certificate. Parse Amazon's body and branch
      // on denialReason: only the cert reasons mean the build's VMP signature
      // (licenseDenied — no point trying another Amazon track). Every other
      // denial (CUSTOMER_NOT_ELIGIBLE for HD on a Prime plan, region, …) is a
      // per-kid-group refusal the player must route around; carry Amazon's
      // denialReason + message through, logging no session material. (The
      // old provider's hdSessionBlockedByPlan latch is not ported — the
      // renderer's #1262 family-failure table is the live mechanism.)
      let refusal = null;
      try { refusal = JSON.parse(text); } catch { /* opaque */ }
      const denialReason = refusal && typeof refusal.denialReason === 'string' ? refusal.denialReason : null;
      // Amazon's message carries the account's customer ID after its first
      // sentence; only the sentence reaches the error and the log.
      const message = lib.licenseDenialSummary(refusal && refusal.message);
      if (lib.CERTIFICATE_DENIAL_REASONS.has(denialReason)) {
        // NO rendition-group label is recorded here, on purpose: a
        // certificate-class refusal means NO license works at all on this
        // build — caching groups from it would be noise (and the message tail
        // of such a refusal is not a per-group sentence).
        const err = new Error('Amazon refused the Widevine license. This build needs a production VMP signature.');
        err.reason = 'playback-failed';
        err.licenseDenied = true;
        throw err;
      }
      // The refusal names the rendition group it is about in the manifest's own
      // vocabulary — `not eligible for SD content` against the set tagged
      // <SupplementalProperty schemeIdUri="amz-music:trackType" value="SD"/>.
      // That label, not the per-asset KID, is what carries to the next track, so
      // it is what the manifest filter drops. The LABEL is read from the SUMMARY,
      // never the raw message: after the first sentence Amazon dumps
      // `CustomerEligibility(customerId=…, note=not eligible for HD content)` —
      // a label must never be mined from that PII tail. The SCOPE reads the RAW
      // message instead: its build signal is ANCHORED at the sentence start, so
      // the redacted tail cannot trip it, and the summary's " - " cut can drop
      // the very sentence that says build.
      const groupLabel = lib.amazonGroupLabelFromDenial(message);
      let groupRefused = false;
      if (groupLabel) {
        // The scope decides WHETHER the label is recorded at all: an
        // unrecognized reason (amazonGroupRefusalScope → null) records
        // nothing — a per-title HD refusal must never take a tier away from
        // the whole session.
        const scope = lib.amazonGroupRefusalScope(denialReason, refusal && refusal.message);
        // Never DOWNGRADE a build-scoped entry: `build-refused` means this
        // build's VMP signature was refused, and a later refusal for the same
        // label with an account-shaped reason does not unsay that —
        // overwriting would quietly hand the entry back to sign-out and let
        // the refused group walk into every later manifest again.
        if (scope) {
          groupRefused = true;
          if (!this._refusedGroups) this._refusedGroups = new Map();
          if (this._refusedGroups.get(groupLabel) !== 'build-refused') {
            this._refusedGroups.set(groupLabel, scope);
          }
        }
      }
      const err = new Error('Amazon refused the license for this content'
        + (denialReason ? ' (' + denialReason + ')' : '')
        + (message ? ': ' + message : ''));
      err.reason = 'playback-failed';
      err.licenseDenied = false;
      err.denialReason = denialReason;
      err.groupRefused = groupRefused;
      // Provider-local diagnostics (the test ring reads it). The bridge
      // forwards reason/licenseDenied/denialReason/groupRefused/message —
      // never the provider-dialect groupLabel.
      err.groupLabel = groupLabel;
      console.warn('[Amazon dmls] license denied (' + (denialReason || 'unknown') + ')' + (message ? ': ' + message : '')
        + (groupLabel ? ' — rendition group ' + groupLabel + ' is out of this session\'s manifests' : ''));
      throw err;
    }
    let json = null;
    try { json = JSON.parse(text); } catch { /* fall through */ }
    if (status !== 200 || !json || typeof json.license !== 'string' || !/^[A-Za-z0-9+/=]+$/.test(json.license)) {
      throw lib.notReady(status === -1 ? 'load-failed' : 'playback-failed',
        'Amazon Music: license HTTP ' + status + ': ' + (lib.licenseDenialSummary(text) || '').slice(0, 160));
    }
    return json.license;
  },

  // One dmls POST over the webSession bridge. The session's cookie jar rides
  // the fetch (the host owns cookies in both directions; the old provider's
  // explicit Cookie header existed because a bare net.request does not attach
  // the partition's jar — the bridge's fetch does). Session rot — a 400 that
  // smells like auth — drops the cached context, re-mints once, retries once.
  // A second refusal is the session ITSELF being dead: map to not-signed-in
  // so the renderer's prompt-then-retry contract applies (review I7).
  dmls: async function (ctx, target, body, opts) {
    const lib = this.requireLib();
    const authRetry = !(opts && opts.authRetry === false);
    const ws = this.hostBridge('webSession');
    if (!ws) throw lib.notReady('not-ready', 'Amazon webSession bridge not available');
    const out = await ws.fetch(lib.SESSION, {
      url: 'https://music.amazon.com/' + ctx.region + '/api/dmls/',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Encoding': 'amz-1.0',
        'X-Amz-Target': lib.DML_TARGET_PREFIX + target,
        'csrf-token': ctx.csrfToken,
        'csrf-rnd': ctx.csrfRnd,
        'csrf-ts': ctx.csrfTs,
        Referer: 'https://music.amazon.com/',
        Origin: 'https://music.amazon.com',
        Accept: '*/*'
      },
      body: JSON.stringify(body)
    });
    if (!out || !out.success) {
      throw lib.notReady((out && out.reason) || 'load-failed',
        'Amazon Music: dmls request failed (' + ((out && out.error) || (out && out.reason) || 'bridge unavailable') + ')');
    }
    if (out.status === 400 && /Unauthorized|Authentication|REQUIRED_COOKIES/i.test(out.text || '')) {
      // The refused triplet may be a kept one: the re-mint loads a page.
      this._csrfHarvest = null;
      if (!authRetry) {
        this._drmSessionContext = null;
        throw lib.notReady('not-signed-in', 'Amazon Music session expired — sign in again');
      }
      console.log('[Amazon dmls] session rejected — refreshing context and retrying once');
      this._drmSessionContext = null;
      let fresh;
      try {
        fresh = await this.ensureSessionContext();
      } catch (mintErr) {
        this._drmSessionContext = null;
        throw mintErr;
      }
      return this.dmls(fresh, target, body, { authRetry: false });
    }
    return { status: out.status, text: out.text };
  },

  // The DRM session context, single-flight. The mint's config.json read also
  // records the plan (the old notePlan seam): a mint under an Unlimited tier
  // feeds the gate below without a second read.
  ensureSessionContext: async function () {
    if (this._drmSessionContext) return this._drmSessionContext;
    if (this._drmSessionContextPromise) return this._drmSessionContextPromise;
    const startedGeneration = this._sessionGeneration;
    this._drmSessionContextPromise = this.mintSessionContext().then((ctx) => {
      this._drmSessionContextPromise = null;
      // A sign-out raced the mint: the context belongs to the previous
      // account and must not serve the next (the generation drop below is
      // worthless if this write lands after it).
      if (this._sessionGeneration === startedGeneration) {
        this._drmSessionContext = ctx;
        this.notePlanReading(this.requireLib().amazonPlanFromTier(ctx.tier));
        console.log('[Amazon dmls] session context ok (territory ' + ctx.territoryId + ', region ' + ctx.region + ', tier ' + (ctx.tier || 'unknown') + ')');
        return ctx;
      }
      console.log('[Amazon dmls] session context minted under a new session — dropping it');
      return ctx;
    }).catch((err) => {
      this._drmSessionContextPromise = null;
      throw err;
    });
    return this._drmSessionContextPromise;
  },

  mintSessionContext: async function () {
    const lib = this.requireLib();
    if (!(await this.isSignedIn())) {
      throw lib.notReady('not-signed-in', 'Sign in to Amazon Music first');
    }
    // config.json (the jar's cookies ride the fetch) plus the csrf triplet,
    // minted by a page flow: one load of the songs search for a BENIGN query —
    // the plugin's own last search text (it is already in the user's Amazon
    // history, so the one-shot page flow pollutes nothing; the old host mint
    // used the host store's search_history for the same reason), falling back
    // to a constant when no search has run yet. Difference from the old host
    // mint, known and accepted (#1439 review): _lastSearchText is in-memory
    // only, while the host read the persisted search_history[0] — so the
    // first mint after every launch uses the benign constant, not the user's
    // last search.
    const query = (this._lastSearchText && String(this._lastSearchText).trim()) || lib.MINT_BENIGN_QUERY;
    const [config, headers] = await Promise.all([
      this.fetchConfigJson(),
      this.mintCsrfHeaders(query)
    ]);
    const session = lib.amazonNativeSessionFromConfig(config);
    const ctx = {
      customerId: session.customerId,
      marketplaceId: session.marketplaceId || 'ATVPDKIKX0DER',
      territoryId: session.territoryId || 'US',
      region: session.region || lib.amazonDmlsRegion(session.territoryId),
      tier: session.tier,
      deviceType: session.deviceType || null,
      // config.json's deviceId is the registered device; the captured header
      // is the fallback (the page sometimes reports placeholder values).
      deviceId: session.deviceId || (headers && headers.deviceId) || null,
      csrfToken: headers && headers.csrfToken,
      csrfRnd: headers && headers.csrfRnd,
      csrfTs: headers && headers.csrfTs
    };
    if (!ctx.deviceId || !ctx.csrfToken) {
      // transient — never a sign-in prompt
      throw lib.notReady('load-failed', 'Amazon session context incomplete (no device id / csrf)');
    }
    return ctx;
  },

  fetchConfigJson: async function () {
    const lib = this.requireLib();
    const read = this._configRead;
    if (read && read.generation === this._sessionGeneration && Date.now() - read.at < lib.CONFIG_REUSE_MS) {
      return read.config;
    }
    const ws = this.hostBridge('webSession');
    if (!ws) throw lib.notReady('not-ready', 'Amazon webSession bridge not available');
    const out = await ws.fetch(lib.SESSION, {
      url: lib.CONFIG_URL,
      method: 'GET',
      headers: { Accept: 'application/json', Referer: 'https://music.amazon.com/' }
    });
    if (!out || !out.success || typeof out.text !== 'string') return {};
    try { return JSON.parse(out.text); } catch { return {}; }
  },

  // The csrf-triplet mint, as its own page flow on the plugin's two-lane
  // page-flow queue (serialized against the spec searches, the album
  // lookups, the playlist import and the recommendations — one flow's
  // navigation never interleaves another's capture). It rides the FOREGROUND
  // lane: a play that needs a fresh session context is a click the user is
  // waiting on, so it starts before every queued background flow (a spec
  // search, an album lookup, a recommendations refresh — each a page load
  // that can hold the queue for 15-30s), behind at most the one in progress.
  mintCsrfHeaders: async function (query) {
    const lib = this.requireLib();
    const q = String(query || lib.MINT_BENIGN_QUERY).slice(0, 120);
    return this.enqueuePageFlow(() => this.mintCsrfPageFlow(q), { lane: 'foreground' });
  },

  // The csrf triplet a page flow's own requests carried (#1603), kept with
  // the session generation it was read under, for a mint that follows.
  keepCsrfHeaders: function (captures) {
    const headers = this.requireLib().csrfHeadersFromCaptures(captures);
    if (headers) this._csrfHarvest = { headers, at: Date.now(), generation: this._sessionGeneration };
  },

  keptCsrfHeaders: function () {
    const h = this._csrfHarvest;
    if (!h || h.generation !== this._sessionGeneration) return null;
    if (Date.now() - h.at > this.requireLib().CSRF_HARVEST_MAX_AGE_MS) return null;
    return h.headers;
  },

  mintCsrfPageFlow: async function (q) {
    const lib = this.requireLib();
    const ws = this.hostBridge('webSession');
    if (!ws) throw lib.notReady('not-ready', 'Amazon webSession bridge not available');
    // A page flow that ran just before this one (the purchases read a Prime
    // play waits on, #1603) left its own live triplet: take it instead of a
    // second page load.
    const kept = this.keptCsrfHeaders();
    if (kept) {
      console.log('[Amazon] session-headers mint: the last page flow\'s headers');
      return kept;
    }
    console.log('[Amazon] session-headers mint: page flow for "' + q + '"');
    // The capture window is the spec searches' (the quiet window sized for a
    // cold view's late first gql), and the lens is the old host mint's (the
    // gql host always carries the csrf triplet).
    const load = await ws.load(lib.SESSION, 'https://music.amazon.com/search/' + encodeURIComponent(q) + '/songs', {
      capture: {
        urlPrefixes: lib.MINT_CAPTURE_URL_PREFIXES,
        quietMs: lib.PAGE_CAPTURE_QUIET_MS,
        budgetMs: lib.PAGE_CAPTURE_BUDGET_MS,
        returnOnTimeout: true
      }
    });
    if (!load || !load.success) {
      throw lib.notReady((load && load.reason) || 'load-failed',
        (load && load.error) || 'Amazon session-headers mint did not finish loading');
    }
    // A genuinely dead session is caught mid-flight (the page redirected to a
    // sign-in wall while it loaded).
    if (lib.pageBlocksPlayback(load.finalUrl)) {
      console.warn('[Amazon] session-headers mint blocked: ' + load.finalUrl);
      throw lib.notReady('not-signed-in', 'Choose an Amazon Music profile');
    }
    const headers = lib.csrfHeadersFromCaptures(load.captures);
    if (headers) {
      console.log('[Amazon] session-headers mint ok');
      return headers;
    }
    // transient — never a sign-in prompt
    throw lib.notReady('load-failed', 'session headers: the page fired no captured request');
  },

  // The app version for musicAgent: this.host.appVersion() (the plug-in host
  // contract, #1561), else, on an older desktop build, the renderer's own
  // version surface (window.electron.updater.getVersion — the same IPC
  // app.js's about line reads). The resolver config the engine hands the
  // pair is the user's saved service settings, not app facts, so it is not
  // that seam.
  appVersion: async function () {
    try {
      if (this.host && typeof this.host.appVersion === 'function') {
        const v = await this.host.appVersion();
        if (typeof v === 'string' && v) return v;
        return 'dev';
      }
      const getter = typeof window !== 'undefined' && window.electron && window.electron.updater && window.electron.updater.getVersion;
      if (typeof getter === 'function') {
        const v = await getter();
        if (typeof v === 'string' && v) return v;
      }
    } catch { /* not ready */ }
    return 'dev';
  },

  musicAgent: async function () {
    const lib = this.requireLib();
    return lib.MUSIC_AGENT_SDK + ' ' + lib.MUSIC_AGENT_CLIENT + ' (Parachord/' + (await this.appVersion()) + ')';
  },

  // CAQ= cert pre-charge once per session (the page world used to do this in
  // its Shaka setup; the relay necessitates our side).
  kickCertWarm: function () {
    if (this._certSessionReady || this._certWarmInFlight) return;
    this._certWarmInFlight = true;
    void this.warmCertSession().catch(() => {}).finally(() => { this._certWarmInFlight = false; });
  },

  warmCertSession: async function () {
    const lib = this.requireLib();
    if (this._certSessionReady) return;
    try {
      await this.relayLicense(lib.WIDEVINE_CERT_CHALLENGE);
      console.log('[Amazon dmls] license cert session warm');
    } catch (e) {
      // Tolerated: some sessions accept first-party challenges without it;
      // the real per-track exchange decides.
      console.log('[Amazon dmls] cert pre-charge failed (continuing):', e && e.message);
    }
    this._certSessionReady = true;
  },

  // ── Telemetry (the hornet /telemetry/v1/events streaming reports) ───────
  // The player events the host's shared engine reports (handlePlayerEvent,
  // wired through playPlugin's playerEvents since M9 — no main-side provider
  // exists to receive them on the plugin path), mapped by _lib's
  // createAmazonTelemetry onto the captured envelope and posted via the
  // webSession bridge.
  handlePlayerEvent: function (event) {
    try {
      const t = this.telemetry();
      const e = event || {};
      switch (e.type) {
        case 'play-started': return t.onPlayStarted(e);
        case 'seek': return t.onSeek(e);
        case 'pause': return t.onPause(e);
        case 'resume': return t.onResume(e);
        case 'ended': return t.onEnded(e);
        case 'stopped': return t.onStopped(e);
        default: return undefined;
      }
    } catch (e) {
      console.log('[Amazon telemetry] event dropped:', e && e.message);
      return undefined;
    }
  },

  telemetry: function () {
    if (!this._telemetry) {
      const lib = this.requireLib();
      this._telemetry = lib.createAmazonTelemetry({
        post: (envelope) => this.postTelemetryEvent(envelope),
        context: () => ({
          ...(this._drmSessionContext || {}),
          deviceTimeZone: lib.deviceTimeZoneString()
        }),
        randomUUID: () => lib.uuid4()
      });
    }
    return this._telemetry;
  },

  postTelemetryEvent: async function (envelope) {
    const lib = this.requireLib();
    const ws = this.hostBridge('webSession');
    if (!ws) return { status: -1 };
    const ctx = await this.ensureSessionContext();
    // Captured hornet telemetry headers: csrf triplet + device registration
    // (x-amz- spellings, distinct from the gql template's x-amzn-device-id).
    const headers = {
      'Content-Type': 'application/json',
      'csrf-token': ctx.csrfToken,
      'csrf-rnd': ctx.csrfRnd,
      'csrf-ts': ctx.csrfTs,
      'x-amz-device-type': ctx.deviceType || lib.AMAZON_DEVICE_TYPE_ID,
      'x-amz-device-id': ctx.deviceId,
      Referer: 'https://music.amazon.com/',
      Origin: 'https://music.amazon.com',
      Accept: '*/*'
    };
    const actionName = envelope.clientActionList && envelope.clientActionList[0] && envelope.clientActionList[0].actionName;
    let status = -1;
    let text = '';
    try {
      const out = await ws.fetch(lib.SESSION, {
        url: 'https://music.amazon.com/telemetry/v1/events',
        method: 'POST',
        headers,
        body: JSON.stringify({ ...envelope, deviceId: ctx.deviceId || envelope.deviceId })
      });
      if (out && out.success) {
        status = out.status;
        text = out.text || '';
      } else {
        text = String((out && out.error) || (out && out.reason) || 'webSession bridge unavailable');
      }
    } catch (e) {
      // bookkeeping still runs on a failed post
      text = String((e && e.message) || e);
    }
    // Telemetry health is plugin state, never on the status surface (the
    // DevTools read is the architecture doc's checking recipe): plays must be
    // reported or the subscription accounting drifts silently. Console.warn +
    // the dropped counter make a rotated header set loud instead of invisible.
    if (!this._telemetryHealth) this._telemetryHealth = { last: null, dropped: 0 };
    this._telemetryHealth.last = { status, at: Date.now(), actionName: actionName || null };
    if (status !== 200) {
      this._telemetryHealth.dropped += 1;
      console.warn('[Amazon telemetry] POST ' + (actionName || 'event') + ' -> ' + status + ': ' + (text || '').slice(0, 120));
    }
    return { status };
  },

  search: async function (query, config) {
    let lib = null;
    try {
      if (!this.hostBridge('webSession')) {
        console.warn('Amazon Music: webSession bridge not available');
        return [];
      }
      lib = this.requireLib();
      var payload = query;
      if (typeof query === 'string') {
        if (!query.trim() || query.trim().length < 2) return [];
        payload = query.trim();
      } else if (
        !query ||
        (!(query.title && String(query.title).trim()) &&
          !(query.artist && String(query.artist).trim()))
      ) {
        return [];
      }
      // #1220: off Music Unlimited, offer no playable tracks. Checked only
      // when signed in (a signed-out search must still answer not-signed-in,
      // the sign-in prompt) and before searching. plan-ineligible is
      // not-ready rather than a miss, so an upgrade re-resolves instead of
      // finding cached misses.
      if (!(await this.isSignedIn())) {
        // Sign-out invalidates the plan cache: the next sign-in may be
        // another account (the host's dmls clears its own copy on sign-out
        // the same way).
        this._planState = null;
        throw lib.notReady('not-signed-in', 'Sign in and choose an Amazon Music profile');
      }
      // #1494: off Music Unlimited the searches answer from the account's
      // bought tracks, the only ones it plays; no catalog search at all.
      const plan = await this.getPlan();
      let rows;
      if (plan !== 'unlimited') {
        rows = await this.searchOwned(payload, plan);
      } else {
        const specs = lib.amazonSongSearchUrls(payload);
        if (!specs.length) return [];
        // The DRM session-context mint's benign query (#1356 M9): the plugin's
        // own most recent search text, already in the user's Amazon history via
        // this very search — the old host mint read the host store's
        // search_history for the same reason (the plugin cannot read the host
        // store, so it keeps its own). The natural-language one (a title+artist
        // search's last query), never the field-scoped syntax. Recorded before
        // either path so the mint's query is the same whichever answered.
        this._lastSearchText = specs[specs.length - 1].searchText;
        // ONE structured request first (see amazonStructuredTrackQuery), and
        // the page-fired pair when it cannot answer — the web app never fires
        // searchTracks, so it can never be the only path.
        rows = await this.structuredTrackSearch(payload);
        if (rows === null) rows = await this.specTrackSearch(specs);
      }
      console.log('[Amazon] resolver search', payload, rows.length);
      return rows.map(function (t) {
        return {
          id: 'amazonmusic-' + t.asin,
          title: t.title,
          artist: t.artist,
          album: t.album,
          duration: t.duration || 0,
          sources: ['amazonmusic'],
          amazonAsin: t.asin,
          amazonUniqueId: t.uniqueId,
          genre: t.genre || null,
          explicit: !!t.explicit,
          // The gql search response carries the track's own cover art (the
          // DOM scrape never had it) — getAlbumArtFromResolvers can hit it.
          albumArt: t.albumArt || null,
        };
      });
    } catch (error) {
      if (error && error.notReady) throw error;
      var reason = error && error.reason;
      // plan-ineligible / not-signed-in / load-failed / superseded / a
      // structural not-ready: readiness failures are never cached as a miss
      // (the resolver would store a 30-day noMatch for them).
      if (
        reason === 'not-ready' ||
        reason === 'not-signed-in' ||
        reason === 'no-cdm' ||
        reason === 'load-failed' ||
        reason === 'plan-ineligible' ||
        reason === 'superseded'
      ) {
        var err = new Error('Amazon Music not ready');
        err.notReady = true;
        err.code = reason;
        throw err;
      }
      // Any other error (a requireLib throw, a bridge 'invalid'/'denied', a
      // plain bug) is notReady too, never a cached miss — the recommendations
      // path's rule: "an error is never 'no results'" (playback.md), and more
      // failure classes reach this catch since the runner moved into the
      // plugin. The reason (when the error carries one) still rides along as
      // the code.
      console.error('Amazon Music search error:', error);
      var unknownErr = new Error('Amazon Music not ready');
      unknownErr.notReady = true;
      unknownErr.code = reason || 'not-ready';
      throw unknownErr;
    }
  },
  // The structured track search (see amazonStructuredTrackQuery in _lib): one
  // request when the session's request headers are already in hand — a fresh
  // spec-search template, which also means the page-fired path has run once
  // this session (it is what mints one). Returns null whenever it cannot
  // answer, so the caller runs the page-fired pair; a failure marks it off for
  // STRUCTURED_SEARCH_RETRY_MS, so a gated or renamed field costs one extra
  // request a minute instead of one per resolve. Never throws for its own
  // failures: it is an optimisation, and the page-fired path owns the
  // not-ready contract.
  structuredTrackSearch: async function (payload) {
    const lib = this.requireLib();
    if (!payload || typeof payload !== 'object') return null;
    if (!payload.title || !payload.artist) return null;
    const now = Date.now();
    if (now < (this._structuredSearchOffUntil || 0)) return null;
    const template = this._specSearchTemplate;
    if (!lib.specTemplateIsFresh(template, now)) return null;
    // A replay needs an Amazon-origin page world (cookies, CORS), the rule
    // every other replay fast path follows: the show view parks on about:blank
    // 30s after activity ends, and a fetch from there cannot work. A parked
    // view (or a wall) is a MISS that leaves no mark — the page-fired path
    // runs instead and its page flow navigates the view off — never "the
    // field is gone", which would bench the optimisation for a minute after
    // every idle gap. The state read also runs the session-generation check,
    // which may drop the template.
    const state = await this.sessionState();
    if (!state) return null;
    if (this._specSearchTemplate !== template) return null;
    const href = state.url;
    if (!href || !lib.isAmazonMusicPage(href)) return null;
    if (lib.pageBlocksPlayback(href)) {
      console.log('[Amazon] structured track search skipped: the view is on ' + href + '; the page flow will navigate it off');
      return null;
    }
    const query = lib.amazonStructuredTrackQuery(payload);
    if (!query) return null;
    let outcome;
    try {
      outcome = await this.replayGql({ url: template.url, headers: template.headers }, { query });
    } catch (error) {
      // A HARD rejection (the invoke refused, the view destroyed mid-replay)
      // is the same "cannot answer" as an error envelope: the page-fired pair
      // re-decides view state itself.
      outcome = { error: (error && error.message) || String(error) };
    }
    // A navigation holds the host's readers/writer gate: transient, NOT a
    // verdict on the field (the same rule trySpecReplay follows) — the
    // page-fired path queues behind that navigation anyway.
    if (outcome && outcome.error === 'busy') return null;
    if (outcome && !outcome.error) {
      const { tracks, envelope } = lib.tracksFromStructuredSearch(outcome.parsed && outcome.parsed.data);
      if (envelope && tracks.length) {
        console.log('[Amazon] structured track search (' + tracks.length + ')', payload.title, '—', payload.artist);
        return tracks;
      }
      if (envelope) {
        // The field answered but found nothing. Let the page-fired pair ask
        // too, with no cooldown: an empty answer is the one shape a silently
        // degraded filter takes (a `field` that stops matching folds to a
        // free-text or no match), and the app would cache the miss for 30
        // days. An empty answer is also what a genuine miss looks like, and
        // the host caches that, so the second ask costs one miss, not one
        // per resolve.
        console.log('[Amazon] structured track search found nothing; asking the page-fired queries too');
        return null;
      }
    }
    this._structuredSearchOffUntil = Date.now() + lib.STRUCTURED_SEARCH_RETRY_MS;
    console.warn('[Amazon] structured track search unavailable (' + ((outcome && outcome.error) || 'no searchTracks envelope') + '); using the page-fired queries for ' + Math.round(lib.STRUCTURED_SEARCH_RETRY_MS / 1000) + 's');
    return null;
  },

  // The page-fired track search: the queries amazonSongSearchUrls builds, one
  // lookup each, merged by ASIN in query order (the app's matcher picks from
  // the rows, and the plugin's own order is its tie-break). Sequential on
  // purpose: the first search is the one that pays a page load when the
  // template is cold, and a later one replays that template (unless its replay
  // fails, which re-mints via the page flow) — asking them in parallel would
  // load two pages.
  specTrackSearch: async function (specs) {
    const lib = this.requireLib();
    const parse = (data) => {
      const out = lib.searchTracksFromGql(data);
      return { rows: out.tracks, envelope: out.envelope };
    };
    const rows = [];
    const seen = new Set();
    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i];
      let part;
      try {
        part = await this.specSearch({
          url: spec.url,
          searchText: spec.searchText,
          specType: 'track',
          noun: 'tracks',
          parse
        });
      } catch (error) {
        // ANY query's failure fails the search — the single-query contract this
        // replaced, kept deliberately. A partial answer would be worse than an
        // error here: the rows in hand may be exactly the ones the failed query
        // was needed for (the quoted order is the only one that finds Warning's
        // "Stations"), the app would find no match, and it would cache a 30-day
        // `noMatch` for a track the plug-in could not ask about — while a
        // readiness failure (load-failed, not-signed-in, superseded, not-ready)
        // is never cached and is re-asked next time. The log names the query so
        // a failure reads as which half of the search broke.
        console.warn('[Amazon] search: the ' + spec.kind + ' query failed (' + (error && (error.code || error.reason || error.message)) + ')');
        throw error;
      }
      for (const t of part) {
        const key = t.asin || (String(t.artist || '').toLowerCase() + '|' + String(t.title || '').toLowerCase());
        if (seen.has(key)) continue;
        seen.add(key);
        rows.push(t);
      }
      console.log('[Amazon] resolver search query (' + spec.kind + ', ' + part.length + ')', spec.searchText);
    }
    return rows;
  },

  resolve: async function (artist, track, album, config) {
    // The search's results, unfiltered: which one is the track is the app's
    // choice now (parachord#1258 step 2), made by the shared matcher in
    // sync-providers/resolve-answer.js and track-match.js. Two things this
    // function used to do belong there: the platform's artist/title gate (an
    // .axe can't import sync-providers/confidence-scoring.js, so it was a copy
    // that a reviewer had to hold to the original), and picking — where the app
    // has the album, so a studio cut beats the live album's copy of it, and it
    // knows the version words a service's own catalog doesn't tag.
    //
    // What stays is the search itself, which is service-specific: the two
    // queries a title+artist search sends (see amazonSongSearchUrls on why it
    // is two), the plan gate that keeps a Prime account's search to what it
    // bought, and the not-ready throws. Noise rows are the app gate's business,
    // as they always were for the rows this function never saw.
    console.log('[Amazon] resolver resolve', artist, track);
    var results = await this.search({ title: track, artist: artist }, config);
    return results || [];
  },
  play: async function (track, config) {
    // Host-owned: with capabilities.widevine the host's handlePlay drives the
    // shared Widevine player (Shaka on the shared audio element, the manifest
    // and license bytes supplied by this plugin's own DRM pair —
    // getPlaybackManifest/relayLicense over the renderer-mediated path). What
    // used to live here — playTrack IPC, prompt-then-retry — lives in the
    // host's widevine branch, which also keeps the not-signed-in → prompt →
    // retry contract.
    console.log('Amazon Music: play() is host-owned (capabilities.widevine branch in handlePlay); not handled here');
    return false;
  },
  init: async function (config) {
    console.log('Amazon Music resolver initialized');
    return true;
  },
  cleanup: async function () {
    console.log('Amazon Music resolver cleanup');
    try {
      // An optional bridge: a host without a shared Widevine player (the
      // phones) leaves it off this.host, and there is nothing to stop.
      const widevine = this.hostBridge('widevine');
      if (widevine && typeof widevine.stop === 'function') {
        await widevine.stop();
      }
    } catch (e) {}
  },
  // ── The album catalog (#1356 M6: album search, album lookup, artist images) ──
  // The three flows that used to live in amazon-web-player.js, moved onto the
  // webSession bridge. NOT plan-gated (#1220: the plan gate stops playback,
  // not discovery — the deleted amazonmusic-search-albums /
  // -search-artist-image / -lookup-album handlers never read the plan, and
  // neither do these): a Prime account still gets album search, album
  // lookups and artist photos.

  // capabilities.albumSearch (docs/architecture/plugins.md, "searchAlbums"):
  // the album-page catalog fallback. searchAlbums finds an album by
  // artist+title or free text over the albums tab of the same spec search the
  // track search uses (SpecSearchSeeMorePage with variables.specType 'album'
  // — live-verified 2026-10), parsed by searchAlbumsFromGql (only Album
  // nodes; the search spec carries no releaseDate/trackCount, so both stay
  // null in the mapped result). Throwing notReady only on sign-in/readiness
  // failures — the same rule as search — and returning [] on a miss.
  searchAlbums: async function (query, config) {
    try {
      if (!this.hostBridge('webSession')) {
        console.warn('Amazon Music: webSession bridge not available');
        return [];
      }
      const lib = this.requireLib();
      var payload = query;
      if (typeof query === 'string') {
        if (!query.trim() || query.trim().length < 2) return [];
        payload = query.trim();
      } else if (
        !query ||
        (!(query.title && String(query.title).trim()) &&
          !(query.artist && String(query.artist).trim()))
      ) {
        return [];
      }
      const spec = lib.amazonAlbumSearchUrl(typeof payload === 'string' ? { query: payload } : payload);
      if (!spec) return [];
      if (!(await this.isSignedIn())) {
        throw lib.notReady('not-signed-in', 'Sign in and choose an Amazon Music profile');
      }
      const queuedAt = Date.now();
      const albums = await this.specSearch({
        url: spec.url,
        searchText: spec.searchText,
        specType: 'album',
        noun: 'albums',
        staleCheck: () => Date.now() - queuedAt > lib.ALBUM_JOB_STALE_MS,
        parse: (data) => {
          const out = lib.searchAlbumsFromGql(data);
          return { rows: out.albums, envelope: out.envelope };
        }
      });
      console.log('[Amazon] resolver album search', payload, albums.length);
      return (albums || []).map(function (a) {
        return {
          id: 'amazonmusic-album-' + a.asin,
          name: a.name,
          artist: a.artist || null,
          albumArt: a.albumArt || null,
          // The album search spec carries no releaseDate or trackCount; the
          // plugin contract allows both to be null.
          releaseDate: null,
          trackCount: null,
          url: a.url,
          explicit: !!a.explicit,
        };
      });
    } catch (error) {
      if (error && error.notReady) throw error;
      var reason = error && error.reason;
      // not-ready / not-signed-in / load-failed / superseded (a sign-out
      // cleared the session mid-load): readiness failures are never cached
      // as a miss (the album pages would store a 30-day noMatch for them)
      // — the same rule as search.
      if (
        reason === 'not-ready' ||
        reason === 'not-signed-in' ||
        reason === 'no-cdm' ||
        reason === 'load-failed' ||
        reason === 'superseded'
      ) {
        var err = new Error('Amazon Music not ready');
        err.notReady = true;
        err.code = reason;
        throw err;
      }
      // Any other error (a requireLib throw, a bridge 'invalid'/'denied', a
      // plain bug) is notReady too, never a cached miss — search()'s rule
      // ("an error is never 'no results'", playback.md): the album search
      // shares the runner's failure classes, and a miss here caches a
      // 30-day noMatch against every album page that asked.
      console.error('Amazon Music album search error:', error);
      var unknownErr = new Error('Amazon Music not ready');
      unknownErr.notReady = true;
      unknownErr.code = reason || 'not-ready';
      throw unknownErr;
    }
  },

  // capabilities.artistImage (docs/architecture/plugins.md,
  // "searchArtistImage"): a photo of an artist by name, from the artists tab
  // of the same spec search the track and album searches use. The lookup
  // rides the shared runner with its never-throw wrapper + the #1135
  // staleness check: not signed in is null WITHOUT a request (the
  // artist-image chain just asks the next source — Deezer needs no account),
  // the runner's structural notReady (which trips the shared breaker)
  // degrades to null too, since a photo is always optional. The name match
  // happens in the parser (searchArtistImageFromGql — only an exact
  // normalized name's photo is returned, never the top hit's when Amazon
  // ranks a different artist first), and the bare-https re-check below keeps
  // anything but a credential-free CDN URL out of the persisted image cache.
  searchArtistImage: async function (artistName, config) {
    try {
      if (!this.hostBridge('webSession')) return null;
      const lib = this.requireLib();
      var name = (artistName || '').trim();
      if (name.length < 2) return null;
      const spec = lib.amazonArtistSearchUrl(name);
      if (!spec) return null;
      if (!(await this.isSignedIn())) {
        console.log('[Amazon] artist image for ' + name + ' skipped: not signed in');
        return null;
      }
      const queuedAt = Date.now();
      const rows = await this.specSearch({
        url: spec.url,
        searchText: spec.searchText,
        specType: 'artist',
        noun: 'artist image',
        staleCheck: () => Date.now() - queuedAt > lib.ALBUM_JOB_STALE_MS,
        parse: (data) => {
          const out = lib.searchArtistImageFromGql(data, name);
          return { rows: out.url ? [out.url] : [], envelope: out.envelope };
        }
      });
      var url = (rows && rows[0]) || null;
      // The parser only returns credential-free https CDN URLs, but this URL
      // is persisted in the image cache — check before trusting.
      if (typeof url !== 'string' || !/^https:\/\//i.test(url) || url.indexOf('?') !== -1) return null;
      return url;
    } catch (error) {
      // Catches the runner's structural notReady (which trips the shared
      // breaker) and anything the URL builder or sign-in check throws: the
      // artist-image chain contracts a miss, never an exception.
      console.warn('[Amazon] artist image for ' + String(artistName) + ' failed: ' + (error && error.reason) + ' ' + (error && error.message));
      return null;
    }
  },

  // ── An artist's top tracks (capabilities.artistTopTracks) ──────────────────
  // The plug-in side of "Play top tracks" on an artist, Add Top 10 to Queue,
  // Spinoff's top-up and an artist-only radio seed (docs/architecture/
  // plugins.md, "An artist's top tracks"; #1539 step 2 put the capability on
  // the plug-ins, and this makes a music plug-in the answer when the account
  // has neither Last.fm nor ListenBrainz). The host asks every plug-in
  // declaring the capability and plays the FIRST non-empty list in the user's
  // order — never a merge — so the list's own ranking is what matters:
  // Amazon's Popular Songs for the artist, top to bottom.
  //
  // Contract: getArtistTopTracks({ name, mbid?, limit? }, config) →
  // [{ title, artist, album?, duration? (ms), mbid?, listens? }], most
  // played first; a miss is [] and a readiness failure THROWS notReady (the
  // probe rule every capability here follows — an empty answer is a real one
  // and must never stand in for "signed out"). mbid is accepted and unused:
  // Amazon keys its catalogue by ASIN, and the name→ASIN hop is the artist
  // search (artistAsinFor). Only the artist's name is matched, so nothing is
  // guessed from an id Amazon never issued.
  //
  // NOT plan-gated: this is discovery, like the album catalog, artist photos
  // and the recommendations — a Prime account's artist page still lists its
  // popular songs. What plays is the plan's own business: a row carries its
  // `source` only when this account can play it (playableTopSongSources —
  // everything on Music Unlimited, the bought tracks off it), and a row
  // without one is resolved per track by the app exactly as a Last.fm list
  // is. Never a promise this plug-in cannot keep.
  getArtistTopTracks: async function (artist, config) {
    try {
      if (!this.hostBridge('webSession')) {
        console.warn('Amazon Music: webSession bridge not available');
        return [];
      }
      const lib = this.requireLib();
      const name = String((artist && artist.name) || '').trim();
      // A name is all this can be asked with: no artist, no list (never a
      // throw — the caller has nothing to fix).
      if (name.length < 2) return [];
      const wanted = Number(artist && artist.limit);
      const limit = Number.isFinite(wanted) && wanted > 0
        ? Math.min(Math.floor(wanted), lib.TOP_SONGS_MAX_LIMIT)
        : lib.TOP_SONGS_DEFAULT_LIMIT;
      // Signed out is notReady('not-signed-in'), never an empty list (the rule
      // every Amazon capability follows; the sign-out also drops the plan
      // cache). What the app makes of that rejection is the app's: today
      // findArtistTopTracks treats it as a failed ask and the artist page says
      // "Couldn't load … top tracks. Try again." — there is no sign-in prompt
      // on this path (#1624's prompt flow covers refused plays, a plug-in's own
      // search and import, not a capability that threw).
      if (!(await this.isSignedIn())) {
        this._planState = null;
        throw lib.notReady('not-signed-in', 'Sign in and choose an Amazon Music profile');
      }
      const asin = await this.artistAsinFor(name);
      if (!asin) {
        console.log('[Amazon] top tracks for ' + name + ': no Amazon artist match');
        return [];
      }
      // The cache answers when the walk that filled it ran the connection to
      // its end (so it IS the whole list, however short — an artist with two
      // popular songs, or none) or when it holds at least the caller's limit.
      // A list read for Play's 10 is not "the artist has 10 popular songs":
      // a later ask for 50 re-reads rather than reporting a short list.
      const cached = this.topSongsCache().get(asin);
      if (cached && Date.now() - cached.fetchedAt < lib.TOP_SONGS_CACHE_TTL_MS
        && (cached.complete || cached.rows.length >= limit)) {
        console.log('[Amazon] top tracks for ' + name + ' (' + asin + ') from the cache: ' + cached.rows.length);
        const cachedRows = cached.rows.slice(0, limit);
        const cachedSources = await this.playableTopSongSources(cachedRows);
        return cachedRows.map((t) => this.topSongsContractRow(t, cachedSources.get(t.asin) || null));
      }
      const answer = await this.topSongs(asin, limit);
      // A SKIP (null): the job waited past the page-flow budget, so this ask
      // gets no list and — the important half — caches nothing. Storing the
      // empty answer would tell the next 30 minutes that this artist has no
      // popular songs.
      if (!answer) return [];
      // A successful answer — empty included — is kept: an artist with no
      // popular list is a real answer, and re-asking on every Play would pay
      // a page load each time. Failures threw above and cache nothing.
      this.rememberTopSongs(asin, answer.rows, answer.complete);
      const rows = answer.rows.slice(0, limit);
      const sources = await this.playableTopSongSources(rows);
      console.log('[Amazon] top tracks for ' + name + ' (' + asin + '): ' + answer.rows.length + ', ' + sources.size + ' playable source(s)');
      return rows.map((t) => this.topSongsContractRow(t, sources.get(t.asin) || null));
    } catch (error) {
      if (error && error.notReady) throw error;
      var reason = error && error.reason;
      // Readiness failures are never a miss (the rule search() spells out):
      // not-signed-in asks for the sign-in, the rest are transient.
      if (
        reason === 'not-ready' ||
        reason === 'not-signed-in' ||
        reason === 'load-failed' ||
        reason === 'superseded'
      ) {
        var err = new Error('Amazon Music not ready');
        err.notReady = true;
        err.code = reason;
        throw err;
      }
      console.error('Amazon Music top tracks error:', error);
      var unknownErr = new Error('Amazon Music not ready');
      unknownErr.notReady = true;
      unknownErr.code = reason || 'not-ready';
      throw unknownErr;
    }
  },

  // The name → artist ASIN hop, through the artists tab of the same spec
  // search the artist-photo lookup uses (amazonArtistSearchUrl + the one
  // name matcher, artistMatchFromGqlSearch) — the artist page's URL is keyed
  // on the ASIN and the plugin has no other way to name an artist. Kept per
  // instance: an ASIN never changes, so a hit lasts a week and a miss an hour
  // (a fresh account or a newly covered artist must be found without waiting
  // a day). Returns null for "Amazon doesn't know this name" — a miss, not a
  // failure; a structural search failure throws (the runner's notReady), and
  // the caller maps it.
  artistAsinFor: async function (name) {
    const lib = this.requireLib();
    // Keyed on the STRICT identity fold for the same reason the match is: with
    // the lenient fold a miss cached for "Warning" would answer "The Warning"
    // (and a hit for one would answer the other) without a request.
    const key = lib.amazonArtistIdentityKey(name) || String(name || '').toLowerCase();
    if (!key) return null;
    this.artistAsinCache();
    const cached = this._artistAsinCache.get(key);
    if (cached) {
      const ttl = cached.asin ? lib.ARTIST_ASIN_TTL_MS : lib.ARTIST_ASIN_MISS_TTL_MS;
      if (Date.now() - cached.at < ttl) return cached.asin;
      this._artistAsinCache.delete(key);
    }
    const spec = lib.amazonArtistSearchUrl(name);
    if (!spec) return null;
    const rows = await this.specSearch({
      url: spec.url,
      searchText: spec.searchText,
      specType: 'artist',
      noun: 'artist match',
      // The STRICT identity fold: this match decides whose catalogue is read,
      // so a namesake Amazon ranks first must never answer for the artist
      // asked about ('Cure' is not 'The Cure').
      parse: (data) => {
        const out = lib.artistMatchFromGqlSearch(data, name, { strict: true });
        return { rows: out.artist ? [out.artist] : [], envelope: out.envelope };
      }
    });
    const hit = (rows && rows[0]) || null;
    const asin = (hit && hit.asin) || null;
    this.rememberArtistAsin(key, asin);
    return asin;
  },

  topSongsCache: function () {
    if (!this._topSongsCache) this._topSongsCache = new Map();
    return this._topSongsCache;
  },

  // Bounded like every other per-session cache here: the oldest entry goes.
  rememberTopSongs: function (asin, rows, complete = false) {
    const lib = this.requireLib();
    const cache = this.topSongsCache();
    cache.delete(asin);
    cache.set(asin, { rows: Array.isArray(rows) ? rows : [], complete: complete === true, fetchedAt: Date.now() });
    while (cache.size > lib.TOP_SONGS_CACHE_MAX) {
      const oldest = cache.keys().next();
      if (oldest.done) break;
      cache.delete(oldest.value);
    }
  },

  artistAsinCache: function () {
    if (!this._artistAsinCache) this._artistAsinCache = new Map();
    return this._artistAsinCache;
  },

  rememberArtistAsin: function (key, asin) {
    const lib = this.requireLib();
    const cache = this.artistAsinCache();
    cache.delete(key);
    cache.set(key, { asin: asin || null, at: Date.now() });
    while (cache.size > lib.ARTIST_ASIN_CACHE_MAX) {
      const oldest = cache.keys().next();
      if (oldest.done) break;
      cache.delete(oldest.value);
    }
  },

  // An artist's popular songs: the warm template first (no page load), and on
  // any template miss the queued page flow, whose capture re-mints it — the
  // spec-search runner's shape, and its lane (BACKGROUND: a Play on an artist
  // page is speculative next to a playlist the user opened).
  topSongs: async function (asin, limit) {
    const lib = this.requireLib();
    const queuedAt = Date.now();
    // The #1135 staleness budget, the one the artist-image and album jobs
    // carry: Spinoff's top-up asks a similar-artist set's worth of artists at
    // once (lib/spinoff-pool.js → askEach), so on a cold view one top-up can
    // queue more page loads than its own 8s step allows — and every one of
    // them is thrown away if an earlier plug-in already filled the pool.
    const stale = () => Date.now() - queuedAt > lib.ALBUM_JOB_STALE_MS;
    const fast = await this.tryTopSongsReplay(asin, limit);
    if (fast !== null) return fast;
    const run = this.enqueuePageFlow(async () => {
      // The page flow that ran while this one waited may have minted a
      // template — one refresh serves every ask queued behind it.
      const warmed = await this.tryTopSongsReplay(asin, limit);
      if (warmed !== null) return warmed;
      if (stale()) {
        console.log('[Amazon] top tracks for ' + asin + ' skipped: queued past the ' + lib.ALBUM_JOB_STALE_MS + 'ms catalog budget — the caller already moved on');
        return null;
      }
      return this.topSongsPageFlow(asin, limit);
    });
    return run;
  },

  // topSongs' fast path: replay the cached TopSongsPage with the artist, page
  // size and cursor patched, from the still-warm view. Returns the rows, or
  // null for ANY template miss (none, stale, cold/parked view, a wall URL, a
  // replay error, a response that isn't the connection) — the caller then runs
  // the page flow, which makes the structural call with a fresh capture. A
  // wall URL is a MISS and never a throw: a token-refresh redirect can park
  // the view on a wall with a LIVE session, and a throw here would block the
  // very page flow that navigates it off.
  tryTopSongsReplay: async function (asin, limit) {
    const lib = this.requireLib();
    const template = this._topSongsTemplate;
    if (!lib.specTemplateIsFresh(template, Date.now())) return null;
    const state = await this.sessionState();
    if (!state) return null;
    // The generation check inside sessionState may have dropped the template
    // (a sign-out the plugin cannot see the event of): a template replaced
    // meanwhile is simply a miss.
    if (this._topSongsTemplate !== template) return null;
    const href = state.url;
    if (!href || !lib.isAmazonMusicPage(href)) return null;
    if (lib.pageBlocksPlayback(href)) {
      console.warn('[Amazon] top tracks replay blocked: ' + href + '; the page flow will navigate it off');
      return null;
    }
    try {
      return await this.walkTopSongs(template, asin, limit);
    } catch (error) {
      // A busy gate is a miss that KEEPS the template (the M5 rule): the page
      // flow queues behind the same navigation anyway.
      if (error && error.busy) return null;
      console.warn('[Amazon] top tracks walk failed (' + ((error && error.message) || error) + '); refreshing via a page load');
      if (this._topSongsTemplate === template) this._topSongsTemplate = null;
      return null;
    }
  },

  // The connection walk: ask for the caller's limit on the first page (the
  // page itself asks for 20; firstLimit is honored well past that, but a
  // paged answer keeps one request from carrying a list nobody asked for) and
  // follow pageInfo.token as the afterCursor until the list runs out, the
  // cursor repeats (no advance), the page cap is hit or the limit is met.
  // Throws plain Errors for a replay failure and for a non-connection
  // response; the callers decide which of those is a drop-the-template miss
  // and which is structural.
  walkTopSongs: async function (template, asin, limit) {
    const lib = this.requireLib();
    const wanted = Math.max(1, Math.min(Number(limit) || lib.TOP_SONGS_DEFAULT_LIMIT, lib.TOP_SONGS_MAX_LIMIT));
    // The page's own page size is 20; asking for at least that keeps a single
    // request for the app's usual 10 (and its 20) instead of paging for them.
    const firstLimit = Math.max(20, Math.min(wanted, lib.TOP_SONGS_MAX_LIMIT));
    const rows = [];
    let cursor = null;
    // Whether the walk ran the connection out (no next cursor): only then is
    // "what came back" the whole list, which is what lets a short or empty
    // answer be cached as final (topSongs' cache rule).
    let complete = false;
    for (let i = 0; i < lib.TOP_SONGS_MAX_PAGES; i++) {
      const body = lib.topSongsBodyWithVars(template.body, { artistAsin: asin, firstLimit, afterCursor: cursor });
      // The shared patient replay: the bounded busy-gate backoff every flow
      // here rides (a concurrent navigation holds the host's readers/writer
      // gate), and the errors-with-no-data rule as the same error class.
      const outcome = await this.replayGqlPatiently(template, body);
      if (outcome.error) {
        const err = new Error(outcome.error);
        if (outcome.error === 'busy') err.busy = true;
        throw err;
      }
      const page = lib.topSongsFromGql(outcome.data);
      if (!page.envelope) throw new Error('top songs response was not the expected connection');
      rows.push(...page.tracks);
      if (rows.length >= wanted) break;
      if (!page.nextCursor) {
        // The connection's own end. A page that came back with `tracks: null`
        // MID-walk also has no cursor, but it is not the list running out —
        // only a null on the first page means "this artist has none".
        complete = !page.empty || i === 0;
        break;
      }
      // A cursor repeated is the no-advance guard, NOT completeness: the
      // server said more exist and then refused to advance, so this answer is
      // a short page and must not be cached as the whole list.
      if (page.nextCursor === cursor) break;
      cursor = page.nextCursor;
    }
    return { rows, complete };
  },

  // One row of the capability's answer, from a parsed TopSongsPage track.
  // The contract's fields (resolver-loader.js getArtistTopTracks, and
  // findArtistTopTracks maps title, artist, album, duration, listens, mbid and
  // attaches `source` under this plug-in's id), so both the cached read and a
  // cold one answer the same shape.
  //
  // `duration` is deliberately absent: these nodes carry no length at all (a
  // search's edges do, in SECONDS — not this contract's ms), so there is
  // nothing to report, and a blank length the playbar repairs beats a wrong
  // one. `listens` is absent for the same reason (Amazon ranks the list but
  // publishes no counts on it), and `mbid` because Amazon's ids are ASINs.
  //
  // `source` is the row's own source record when this account can play it
  // (playableTopSongSources): the app then plays from Amazon without a
  // resolution pass, and its absence is the honest answer for an account that
  // can't (a Prime account's unbought rows), not a claim.
  topSongsContractRow: function (track, source = null) {
    const row = { title: track.title, artist: track.artist, album: track.album || '' };
    if (source) row.source = source;
    return row;
  },

  // Which of an artist's popular songs this account can play from Amazon RIGHT
  // NOW, as each row's source record (a Map by ASIN).
  //
  // The plan's own rule decides, never a guess: on Music Unlimited every row
  // (the plan plays the catalogue), and off it only the account's bought
  // tracks — read from the plug-in's OWN purchases list, never from the node's
  // `purchaseContext.isPurchased`, which reads false even for bought tracks
  // (#1494's finding: Amazon's search never says what the account owns). A
  // purchases read that fails attaches NO source at all: the rows stay plain
  // rows the app resolves per track, which is exactly what happened on Prime
  // before a list existed, and never a promise this plug-in can't keep ("a
  // source on a row is a promise this plug-in plays it", the loves rule).
  //
  // The record is the shape the app's own resolution would have stored — the
  // resolver's row plus `confidence` (1.0 is a direct-ID match; 0.95 is
  // artist+title validated, which is what an entry in the service's own
  // ranked list is, and the floor the source icons dim below, so these never
  // render dimmed). `duration: 0` means UNKNOWN here, exactly as a search row
  // does: the engine reads the real length as it plays.
  playableTopSongSources: async function (rows) {
    const lib = this.requireLib();
    const list = Array.isArray(rows) ? rows : [];
    const out = new Map();
    if (!list.length) return out;
    let plan = null;
    try {
      plan = await this.getPlan();
    } catch (error) {
      // A plan that can't be read is not a licence to promise plays: no
      // sources, the rows resolve per track.
      console.warn('[Amazon] top tracks: plan read failed (' + ((error && error.code) || (error && error.message) || error) + '); attaching no sources');
      return out;
    }
    let owned = null;
    if (plan !== 'unlimited') {
      // The loves flow's remembered failure (PLAN_UNKNOWN_TTL_MS): a read that
      // just failed is not retried for every Play, let alone for each of
      // Spinoff's top-ups — that queue is the same page-flow chain a play
      // waits on.
      const failedAt = this._topSongsOwnedFailedAt;
      if (failedAt != null && Date.now() - failedAt < lib.PLAN_UNKNOWN_TTL_MS) {
        owned = new Set();
      } else {
        try {
          owned = (await this.getOwnedTracks()).byAsin;
          this._topSongsOwnedFailedAt = null;
        } catch (error) {
          this._topSongsOwnedFailedAt = Date.now();
          console.warn('[Amazon] top tracks: purchases read failed (' + ((error && error.code) || (error && error.message) || error) + '), so no row carries an Amazon source for ' + Math.round(lib.PLAN_UNKNOWN_TTL_MS / 1000) + 's');
          return out;
        }
      }
    }
    for (const t of list) {
      if (!t || !t.asin) continue;
      if (owned && !owned.has(t.asin)) continue;
      out.set(t.asin, {
        id: 'amazonmusic-' + t.asin,
        title: t.title,
        artist: t.artist,
        album: t.album || '',
        duration: 0,
        sources: ['amazonmusic'],
        amazonAsin: t.asin,
        albumAsin: t.albumAsin || null,
        albumArt: t.albumArt || null,
        explicit: !!t.explicit,
        confidence: 0.95
      });
    }
    return out;
  },

  // The queued page flow behind topSongs: load the artist's popular-songs page
  // through the bridge with the capture window inside the load, take the
  // page's OWN TopSongsPage request (the freshest csrf-ts among them — the
  // operation's variables are constant, so our own concurrent replay echoes in
  // byte-identical and its session-aged headers must never be re-certified;
  // an echo never mints), mint the template, and walk it. The page loads this
  // route through the shared load chain, so it serializes with every other
  // flow on the one hidden view.
  topSongsPageFlow: async function (asin, limit) {
    const lib = this.requireLib();
    const ws = this.hostBridge('webSession');
    if (!ws) throw lib.notReady('not-ready', 'Amazon webSession bridge not available');
    const url = lib.amazonTopSongsUrl(asin);
    if (!url) throw lib.notReady('not-ready', 'Not an Amazon artist id');
    const load = await ws.load(lib.SESSION, url, {
      capture: {
        urlPrefixes: [lib.GQL_URL + '*'],
        quietMs: lib.PAGE_CAPTURE_QUIET_MS,
        budgetMs: lib.PAGE_CAPTURE_BUDGET_MS
      }
    });
    if (!load || !load.success) {
      // A refused load: 'load-failed' (the page never finished), 'superseded'
      // (a sign-out cleared the session mid-load), 'not-ready' (no host
      // window). Transient/wiring classes, never a miss and never a sign-in
      // prompt.
      throw lib.notReady((load && load.reason) || 'load-failed', (load && load.error) || 'Amazon artist page did not finish loading');
    }
    // The after-load URL re-check: a genuinely dead session is caught
    // mid-flight (the page redirected to a sign-in wall while it loaded).
    if (lib.pageBlocksPlayback(load.finalUrl)) {
      console.warn('[Amazon] top tracks blocked: ' + load.finalUrl);
      throw lib.notReady('not-signed-in', 'Choose an Amazon Music profile');
    }
    this.keepCsrfHeaders(load.captures);
    const captured = (load.captures || []).filter(r => r.headers && !r.echo);
    let entry = null;
    let request = null;
    let bestTs = -1;
    for (const r of captured) {
      const req = lib.amazonTopSongsRequest([r.body], asin);
      if (!req) continue;
      const ts = Number(r.headers['csrf-ts'] || r.headers['Csrf-ts']) || 0;
      if (ts >= bestTs) { bestTs = ts; entry = r; request = req; }
    }
    if (!entry || !request) {
      // The page loaded but never ran its top-songs read: a hornet rename (or
      // an SPA failure). Log what it did fire — from the UNFILTERED captures,
      // echoes included — so a rename reads as a rename instead of a silent
      // run of empty lists.
      const ops = lib.capturedOperationNames((load.captures || []).map(r => r.body)).join(', ') || 'none';
      console.warn('[Amazon] ' + url + ' never fired ' + lib.TOP_SONGS_OP + ' for ' + asin + '; gql operations seen: ' + ops);
      throw lib.notReady('not-ready', 'Amazon artist page never issued its top songs query');
    }
    const template = lib.makeSpecSearchTemplate({ url: entry.url, headers: entry.headers, body: request, capturedAt: Date.now() });
    if (!template) throw lib.notReady('not-ready', 'Amazon artist page capture could not build a template');
    this._topSongsTemplate = template;
    try {
      return await this.walkTopSongs(template, asin, limit);
    } catch (error) {
      console.warn('[Amazon] top tracks walk failed after a fresh capture: ' + ((error && error.message) || error));
      throw lib.notReady('not-ready', 'Amazon top songs response was not the expected shape');
    }
  },

  // The album-lookup entry (lookupAlbum's flow, moved from
  // amazon-web-player.js): sign-in check, then the queued page flow. The
  // queue is the plugin's page-flow chain — the same chain the spec searches
  // ride — so an album lookup never interleaves a navigation with a search's
  // page flow, and a lookup queued behind a slow flow checks the #1135
  // staleness budget before paying its page load.
  lookupAlbumFlow: async function (rawUrl) {
    const lib = this.requireLib();
    const ws = this.hostBridge('webSession');
    if (!ws) throw lib.notReady('not-ready', 'Amazon webSession bridge not available');
    if (typeof rawUrl !== 'string' || !/^https:\/\/music\.amazon\.com\//i.test(rawUrl)) {
      throw lib.notReady('not-ready', 'Not an Amazon Music album URL');
    }
    const asin = lib.amazonAlbumAsinFromUrl(rawUrl);
    if (!asin) {
      throw lib.notReady('not-ready', 'Not an Amazon Music album URL');
    }
    if (!(await this.isSignedIn())) {
      throw lib.notReady('not-signed-in', 'Sign in and choose an Amazon Music profile');
    }
    const queuedAt = Date.now();
    const run = this.enqueuePageFlow(() => {
      if (Date.now() - queuedAt > lib.ALBUM_JOB_STALE_MS) {
        console.log('[Amazon] album lookup skipped: queued past the ' + lib.ALBUM_JOB_STALE_MS + 'ms catalog budget — the caller already moved on');
        return null;
      }
      return this.lookupAlbumPageFlow(asin);
    });
    return run;
  },

  // The album-lookup page flow: load the album page through the bridge with
  // the capture window inside the load, then replay the captured candidates
  // for the ASIN until one's response carries data.album.tracksConnection.
  // The real album page fires AlbumDetailPage with variables.id = the ASIN —
  // but it also fires AlbumSeo with the same id, a header-only op whose
  // data.album has title/trackCount but no tracksConnection, and it arrives
  // FIRST (live-captured 2026-10, which is how the first attempt shipped a
  // "0 of 12 tracks" truncation). So the winner is judged by RESPONSE:
  // amazonAlbumDetailCandidates ranks every captured read carrying the ASIN
  // (detail-named, then album-named, then — the hornet-rename hedge — any
  // name at all; write-shaped names are never replayed), candidates are
  // replayed in order with a cap, and the first replay carrying the
  // tracksConnection (albumTracksConnectionIn) wins; a replayed header-only
  // op is logged and skipped, and a replay that parses with no `album` field
  // at all is the hornet-rename shape and fails the lookup (below). Unlike
  // the old in-flow poll (which replayed candidates as they streamed in), the
  // bridge returns the whole burst once it goes quiet — so the ranking replay
  // runs over the complete candidate set. The window ends EARLY on the detail
  // op itself: doneWhen (the host's data-only stop condition) names
  // AlbumDetailPage's operation-name value, so the load returns the moment
  // that op's headers land — before the page's subresources finish — and the
  // whole flow fits the renderer's 8s catalog step instead of paying page
  // load + a 10s tail. The quiet window is the album one
  // (ALBUM_CAPTURE_QUIET_MS), not the shared default, and it is the FALLBACK
  // for a detail op the needle can't see (a hornet rename of the op name): a
  // detail op lagging its SEO sibling is still captured and matched either
  // way (#1135 review — a lagging detail op once read as a bogus header-only
  // miss).
  lookupAlbumPageFlow: async function (asin) {
    const lib = this.requireLib();
    const ws = this.hostBridge('webSession');
    if (!ws) throw lib.notReady('not-ready', 'Amazon webSession bridge not available');
    const url = 'https://music.amazon.com/albums/' + asin;
    const load = await ws.load(lib.SESSION, url, {
      capture: {
        urlPrefixes: [lib.GQL_URL + '*'],
        quietMs: lib.ALBUM_CAPTURE_QUIET_MS,
        budgetMs: lib.PAGE_CAPTURE_BUDGET_MS,
        doneWhen: { bodyIncludes: '"' + lib.ALBUM_DETAIL_OP_NAME + '"' }
      }
    });
    if (!load || !load.success) {
      // A refused load: 'load-failed' (the page never finished), 'superseded'
      // (a sign-out cleared the session mid-load), 'not-ready' (no host
      // window). Transient/wiring classes, never a miss and never a sign-in
      // prompt.
      throw lib.notReady((load && load.reason) || 'load-failed', (load && load.error) || 'Amazon album page did not finish loading');
    }
    // The after-load URL re-checks: a wall means the session died mid-flight;
    // a page that left music.amazon.com entirely cannot be replayed from.
    if (lib.pageBlocksPlayback(load.finalUrl)) {
      console.warn('[Amazon] album lookup blocked: ' + load.finalUrl);
      throw lib.notReady('not-signed-in', 'Choose an Amazon Music profile');
    }
    if (!lib.isAmazonMusicPage(load.finalUrl)) {
      throw lib.notReady('not-ready', 'Amazon album page left music.amazon.com before replay');
    }
    this.keepCsrfHeaders(load.captures);
    // The entries must have their headers — the host pairs bodies with headers
    // by request id — and every candidate is deduped by operationName +
    // variables (a same-burst sibling like AlbumSeo fires alongside the
    // detail op on one page load; both are ranked, not first-arrival).
    const captured = (load.captures || []).filter(r => r.headers);
    const reqKey = (request) => ((request && request.operationName) || '') + ':' + JSON.stringify((request && request.variables) || {});
    const entryFor = (request) => captured.find(r => lib.amazonAlbumDetailCandidates([r.body], asin, { anyName: true }).some(c => reqKey(c) === reqKey(request)));
    const candidates = lib.amazonAlbumDetailCandidates(captured.map(r => r.body), asin, { anyName: true });
    const seen = new Set();
    let winner = null;        // { request, data } — the replay that carried a tracksConnection
    let headerOnlyOp = null;   // replayed op that had data.album but no tracksConnection (AlbumSeo)
    let albumLessOp = null;    // replayed op whose response parsed with no album field at all (the hornet-rename shape)
    let lastReplayError = null;
    let replayCount = 0;
    for (const request of candidates) {
      if (winner || replayCount >= 4) break;
      const key = reqKey(request);
      if (seen.has(key)) continue;
      seen.add(key);
      replayCount += 1;
      console.log('[Amazon] album replaying ' + request.operationName + ' via gql');
      let outcome;
      // A busy gate (a concurrent navigation — the host's session mint or
      // diagnostic capture, or a playlist import's pagination replay riding
      // out this load — holds the readers/writer gate) is transient, not a
      // failed candidate: the same short bounded retry the spec-search page
      // flow carries rides it out before the candidate is given up on.
      for (let attempt = 0; ; attempt++) {
        try {
          outcome = await this.replayGql(entryFor(request), request);
        } catch (error) {
          // A HARD rejection — the invoke refused, the view destroyed
          // mid-replay — reads like any other replay error: the next ranked
          // candidate is still worth a try.
          outcome = { error: (error && error.message) || String(error) };
        }
        if (outcome.error !== 'busy') break;
        // The same bounded backoff as the spec-search page flow's replay.
        const wait = attempt < 3 ? 400 : 1000;
        if (attempt >= 3 && (attempt - 3 + 1) * 1000 > 12000) break;
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
      if (outcome.error) {
        lastReplayError = outcome.error;
        console.warn('[Amazon] album replay of ' + request.operationName + ' failed: ' + outcome.error);
        continue;
      }
      const data = outcome.parsed && outcome.parsed.data;
      if (lib.albumTracksConnectionIn(data)) {
        winner = { request, data };
        break;
      }
      if (data && data.album) {
        if (!headerOnlyOp) headerOnlyOp = request.operationName;
        console.log('[Amazon] album replay of ' + request.operationName + ' carried the header but no tracks connection');
      } else if (!lib.albumDetailFromGql(data).envelope) {
        // A replay that PARSED with no album field at all — albumDetailFromGql's
        // envelope:false, the hornet rename of the response's album field. The
        // winner is chosen by the connection, which requires data.album, so
        // this shape can never win; it is recorded and classified once the
        // pool is exhausted (lookup-failed, never a miss — a rename must not
        // be cached as a deleted album). The pool is still replayed to the
        // end: the response stays the arbiter, and a later candidate (a
        // hornet-renamed op name in the any-name tier) can still carry the
        // connection. data.album null (deleted / other region) carries the
        // field and stays the not-found miss.
        if (!albumLessOp) albumLessOp = request.operationName;
        console.warn('[Amazon] album replay of ' + request.operationName + ' carried no album field at all');
      }
    }
    if (!winner) {
      const ops = lib.capturedOperationNames(captured.map(r => r.body)).join(', ') || 'none';
      if (lastReplayError) {
        // An errored replay outranks the header-only miss: the AlbumSeo
        // header proves the album EXISTS, so a replay that failed is a failed
        // lookup — never a "deleted album" miss the catalog would cache.
        throw lib.notReady('lookup-failed', lastReplayError);
      }
      if (headerOnlyOp) {
        // An AlbumSeo-style header seen but no operation exposed a tracks
        // connection: the detail op never ran. A miss with the ops log, so a
        // hornet rename reads as a rename instead of "every album is gone".
        // The header also proves the album field intact, so an album-less
        // replay elsewhere in the pool is an unrelated read's expected shape,
        // not a rename — the header-only verdict stands over it.
        console.warn('[Amazon] album lookup: ' + asin + ' header came from ' + headerOnlyOp + ' but no operation exposed a tracks connection; gql operations seen: ' + ops);
        return null;
      }
      if (albumLessOp) {
        // A replay parsed with no album field at all and nothing carried the
        // header either: the hornet rename of the response's album field —
        // albumDetailFromGql's envelope:false, which the winner can never
        // reach (it is chosen by the connection, so the rename surfaces
        // here, on the non-winning replays). lookup-failed, never a miss: a
        // rename must not be cached as a deleted album.
        console.warn('[Amazon] album lookup: replay of ' + albumLessOp + ' carried no album field at all; gql operations seen: ' + ops);
        throw lib.notReady('lookup-failed', 'Amazon album response had no album field at all');
      }
      // The page loaded but never asked for this album: deleted, not
      // available in the user's territory — or hornet renamed everything.
      // Log what the page did fire so a rename reads as a rename instead of
      // "every album is gone".
      console.warn('[Amazon] album lookup: page never requested the album detail for ' + asin + '; gql operations seen: ' + ops);
      return null;
    }
    const { album, envelope } = lib.albumDetailFromGql(winner.data);
    if (!envelope) {
      // Belt: the loop classifies album-less replays before a winner can
      // exist (the winner is chosen by the connection, which requires
      // data.album), so this cannot fire today — but if the winner predicate
      // ever loosens, fail honestly instead of mapping a bogus album.
      console.warn('[Amazon] album lookup: response was not an album detail envelope for ' + asin);
      throw lib.notReady('lookup-failed', 'Amazon album response was not an album detail envelope');
    }
    if (album && album.trackCount > album.tracks.length) {
      // The tracksConnection has no pageInfo at all (a 100-track album
      // answers all 100 edges in one response — live-verified), so there is
      // no continuation to follow: a trackCount above the mapped rows is a
      // truncation, visible the way a short playlist page's is.
      console.warn('[Amazon] album lookup truncated: got ' + album.tracks.length + ' of ' + album.trackCount + ' tracks');
      if (album.tracks.length === 0) {
        // Every edge failed to map: either the server carries no rows for
        // this album (pre-order / delisted) or hornet changed the row shape.
        // Say which — a future "0 of N" in the field log should not need a
        // DevTools session to diagnose.
        const tc = winner.data && winner.data.album && winner.data.album.tracksConnection;
        const edges = tc && tc.edges;
        const first = Array.isArray(edges) && edges[0] && edges[0].node;
        console.warn('[Amazon] album lookup: 0 of ' + album.trackCount + ' mapped — edges=' + (Array.isArray(edges) ? edges.length : 'absent') + (first ? ', first node keys=' + Object.keys(first).join(',') : ', first node null'));
      }
    }
    console.log('[Amazon] album lookup returning ' + (album ? album.tracks.length : 0) + ' tracks "' + (album ? album.name : '') + '"');
    return album;
  },

  // capabilities.albumSearch's other half: load what searchAlbums returned.
  // A legitimate miss (data.album null — deleted / other region) is null; a
  // sign-in problem prompts and retries once (the same contract as
  // lookupPlaylist); transient/wiring failures (a stalled load, a hornet
  // rename) throw notReady — never a bogus miss — and a lookup-failed (an
  // errored replay, a response with no album field at all — the hornet-rename
  // shape) throws too.
  lookupAlbum: async function (url, config) {
    var mapAlbum = function (a) {
      return {
        id: 'amazonmusic-album-' + a.asin,
        name: a.name,
        artist: a.artist || null,
        albumArt: a.albumArt || null,
        releaseDate: a.releaseDate || null,
        // The flow reports the album's own trackCount; keep it so a
        // server-truncated load is visible instead of silently complete.
        trackCount: a.trackCount || a.tracks.length,
        url: a.url || url,
        tracks: a.tracks.map(function (t) {
          return {
            id: 'amazonmusic-' + t.asin,
            title: t.title,
            artist: t.artist || a.artist || '',
            album: a.name,
            duration: t.duration || 0,
            sources: ['amazonmusic'],
            amazonAsin: t.asin,
            albumAsin: a.asin,
            trackNumber: typeof t.trackNumber === 'number' ? t.trackNumber : null,
            discNumber: typeof t.discNumber === 'number' ? t.discNumber : null,
            explicit: !!t.explicit,
            albumArt: a.albumArt || null,
          };
        }),
      };
    };
    var loaded = function (result) {
      return !!(
        result &&
        result.success &&
        result.album &&
        result.album.tracks &&
        result.album.tracks.length > 0
      );
    };
    // The flow's throw → a result-shaped outcome, so the mapping below keeps
    // the exact semantics the IPC bridge result used to carry.
    var runFlow = async () => {
      try {
        var album = await this.lookupAlbumFlow(url);
        return { success: true, album: album };
      } catch (error) {
        return { success: false, reason: error && error.reason, error: error };
      }
    };
    var result = null;
    try {
      if (!this.hostBridge('webSession')) {
        console.warn('Amazon Music: webSession bridge not available');
        return null;
      }
      result = await runFlow();
      if (loaded(result)) return mapAlbum(result.album);
      // Only a sign-in problem is fixed by sign-in — the same rule the
      // playlist import follows.
      if (result && result.reason === 'not-signed-in') {
        console.log('Amazon Music: not signed in, asking you to sign in...');
        var managed = false;
        if (typeof window.__parachordManageAmazonMusic === 'function') {
          managed = await window.__parachordManageAmazonMusic({
            explicit: true,
            reason: 'not-signed-in',
          });
        }
        if (managed) {
          result = await runFlow();
          if (loaded(result)) return mapAlbum(result.album);
        }
        var err = new Error(
          'Amazon Music is not signed in - sign in from Settings to load albums',
        );
        err.notReady = true;
        err.code = 'not-signed-in';
        throw err;
      }
    } catch (error) {
      if (error && error.notReady) throw error;
      console.error('Amazon Music album lookup error:', error);
      return null;
    }
    // Outside the try so the catch does not swallow these, the same pattern
    // as lookupPlaylist: transient/wiring failures (a stalled load, a hornet
    // rename) must not be reported as a missing album.
    var reason = result && result.reason;
    if (
      reason === 'load-failed' ||
      reason === 'no-cdm' ||
      reason === 'not-ready' ||
      reason === 'lookup-failed' ||
      reason === 'superseded'
    ) {
      var transientErr = new Error(
        'Amazon Music is not reachable right now - check your connection and try again',
      );
      transientErr.notReady = true;
      transientErr.code = reason;
      throw transientErr;
    }
    // success with album: null is the legitimate miss (deleted / other
    // region); so is any other outcome — the catalog fallback moves on to
    // the next service.
    return null;
  },
  // ── The playlist import (#1356 M7) ─────────────────────────────────────────
  // The flow that used to live in amazon-web-player.js, moved onto the
  // webSession bridge (the last main-process capture-and-replay flow besides
  // recommendations). The playlist page has no ASINs in its DOM (rows are
  // ListItem buttons whose track identity lives in React fiber props), so
  // the import borrows the page's own GraphQL: the playlist page loads with
  // the capture window inside the load, the playlistDetail request the page
  // itself fires (a persisted query / APQ whose hash renumbers on every
  // hornet redeploy — nothing is hardcoded) is replayed to the captured URL
  // VERBATIM (the page's own firstLimit, never raised: the server serves
  // one page per request however high the limit), and a playlist longer than
  // one page continues via the response's own pageInfo.token passed as the
  // afterCursor variable (the Relay-style endCursor is a decoy the server
  // answers with page 1 for; every other variable name is dropped) — the
  // pure paginatePlaylistTracks in _lib follows it, MAX_PAGES 40 / MAX_MS
  // 120s, every stop keeping what was merged. NOT plan-gated, like the album
  // catalog: the plan gate stops playback, not discovery — the old
  // amazonmusic-lookup-playlist handler never read the plan either.

  // The playlist-lookup entry: URL shape, sign-in check, then the load phase
  // queued on the plugin's page-flow queue (the FOREGROUND lane — see
  // lookupPlaylistFlow below). The queue covers the LOAD only
  // (serialized against the spec-search and album page flows, so one flow's
  // navigation never interleaves another's); the replay + token-driven
  // pagination after it run parallel-safe — pageFetch is reader traffic, and
  // a busy gate (a concurrent navigation) is ridden out by the bounded
  // backoff inside sendPlaylistQuery rather than truncating the import.
  // A long import therefore does not hold the queue hostage (up to 120s of
  // pagination behind it would starve every search queued on it).
  //
  // The load rides the FOREGROUND lane of the per-instance page-flow queue
  // (#1423's semantics, mirrored from the host's own): the user opened this
  // playlist and is waiting on it, so it starts before every queued
  // background page flow (a spec search, an album lookup, an artist-photo
  // job), behind at most the one in progress. The hover prefetch calls the
  // same lookup, so it rides the foreground lane too.
  lookupPlaylistFlow: async function (rawUrl) {
    const lib = this.requireLib();
    const ws = this.hostBridge('webSession');
    if (!ws) throw lib.notReady('not-ready', 'Amazon webSession bridge not available');
    if (typeof rawUrl !== 'string' || !/^https:\/\/music\.amazon\.com\//i.test(rawUrl)) {
      throw lib.notReady('not-ready', 'Not an Amazon Music playlist URL');
    }
    const playlistId = lib.amazonPlaylistIdFromUrl(rawUrl);
    if (!playlistId) {
      throw lib.notReady('not-ready', 'Not an Amazon Music playlist URL');
    }
    if (!(await this.isSignedIn())) {
      throw lib.notReady('not-signed-in', 'Sign in and choose an Amazon Music profile');
    }
    const page = await this.enqueuePageFlow(() => this.lookupPlaylistPageFlow(rawUrl, playlistId), { lane: 'foreground' });
    if (!page) return null;
    return this.playlistImportPages(page.entry, page.request);
  },

  // The load phase: load the playlist page through the bridge with the
  // capture window inside the load, then match the page's own playlistDetail
  // request on the RETURNED captures. The entries must have their headers
  // (the host pairs bodies with headers by request id; onBeforeSendHeaders
  // fires milliseconds after onBeforeRequest, so accepting the body alone
  // races it) and the page's own capture is preferred over our echo (both
  // match our playlist id; the echo's headers are session-aged).
  lookupPlaylistPageFlow: async function (rawUrl, playlistId) {
    const lib = this.requireLib();
    const ws = this.hostBridge('webSession');
    if (!ws) throw lib.notReady('not-ready', 'Amazon webSession bridge not available');
    console.log('[Amazon] playlist lookup ' + rawUrl);
    const load = await ws.load(lib.SESSION, rawUrl, {
      capture: {
        urlPrefixes: [lib.GQL_URL + '*'],
        // The window ENDS AT the page's own playlistDetail op — doneWhen
        // (the host's data-only stop condition, rule 5) names the operation
        // the matcher below keys on, quoted so a rename only falls back to
        // the quiet window — restoring #1423's slow-subresource fix the right
        // way: the import proceeds the moment the op is captured, before
        // did-finish-load, instead of waiting out the 30s budget for the
        // escape below. The quiet window is the FALLBACK for a playlistDetail
        // that never comes (not found / renamed), and it is the playlist one
        // — wider than the shared 2.5s so a lagging playlistDetail survives
        // an early unrelated gql (#1437 round 2).
        quietMs: lib.PLAYLIST_CAPTURE_QUIET_MS,
        budgetMs: lib.PAGE_CAPTURE_BUDGET_MS,
        doneWhen: { bodyIncludes: '"' + lib.PLAYLIST_DETAIL_OP_NAME + '"' },
        // Rule 5's budget escape, opted in per load: this flow is the ONE
        // caller that knows how to judge a half-loaded page's captures (the
        // matcher below reads playlistDetail off whatever the window holds,
        // and a capture that holds no playlistDetail is the ordinary miss).
        // Every other flow keeps the default contract — a budget-out load
        // throws load-failed, which its callers already treat as transient —
        // so a slow page is never misread as a structural "never searched"
        // or a not-found miss. The pathological case this still covers:
        // playlistDetail never arrives but other captures are held.
        returnOnTimeout: true
      }
    });
    if (!load || !load.success) {
      // A refused load: 'load-failed' (the page never finished), 'superseded'
      // (a sign-out cleared the session mid-load), 'not-ready' (no host
      // window). Transient/wiring classes, never a miss and never a sign-in
      // prompt.
      throw lib.notReady((load && load.reason) || 'load-failed', (load && load.error) || 'Amazon playlist page did not finish loading');
    }
    if (load.loadTimedOut) {
      // The host's rule-5 escape (#1423's bug class): the navigation budget ran
      // out with the capture already holding requests — one slow subresource
      // keeps did-finish-load from firing long after the page's gql. The
      // page's requests were the point of the load, not the finished
      // document, and the host returned them with the flag; the import
      // proceeds on the still-loading page (the SPA already booted and
      // queried). A capture that holds no playlistDetail is the ordinary miss
      // below, with its ops log.
      console.log('[Amazon] playlist page still loading after the load budget; proceeding with the captured requests');
    }
    // The after-load URL re-checks: a wall means the session died mid-flight
    // (the page redirected to a sign-in wall while it loaded); a page that
    // left music.amazon.com entirely cannot be replayed from.
    if (lib.pageBlocksPlayback(load.finalUrl)) {
      console.warn('[Amazon] playlist blocked: ' + load.finalUrl);
      throw lib.notReady('not-signed-in', 'Choose an Amazon Music profile');
    }
    if (!lib.isAmazonMusicPage(load.finalUrl)) {
      throw lib.notReady('not-ready', 'Amazon playlist page left music.amazon.com before replay');
    }
    this.keepCsrfHeaders(load.captures);
    const captured = (load.captures || []).filter(r => r.headers);
    const isOurs = (r) => !!lib.amazonPlaylistDetailRequest([r.body], playlistId);
    const entry = captured.find(r => !r.echo && isOurs(r)) || captured.find(isOurs);
    if (!entry) {
      // The page loaded but never asked for this playlist: deleted, private,
      // not available in the user's territory — or hornet renamed the
      // operation. Log what the page did fire so a rename reads as a rename
      // instead of "every playlist is deleted". The ops list is built from
      // the UNFILTERED captures — every captured body's operation names,
      // header-complete or not (a playlistDetail body whose headers never
      // paired is not replayable, but the race must not hide the rename from
      // the log; the old host flow logged the same unfiltered list).
      const ops = lib.capturedOperationNames((load.captures || []).map(r => r.body)).join(', ') || 'none';
      console.warn('[Amazon] playlist lookup: page never requested playlistDetail for ' + playlistId + '; gql operations seen: ' + ops);
      return null;
    }
    const request = lib.amazonPlaylistDetailRequest([entry.body], playlistId);
    if (!request || !request.variables || typeof request.variables !== 'object') {
      throw lib.notReady('lookup-failed', 'Unexpected Amazon playlist query shape');
    }
    return { entry, request };
  },

  // The replay + token-driven pagination (parallel-safe after the load
  // phase; see lookupPlaylistFlow). fetchPage replays the page's own request
  // with the token as afterCursor — the token is the only continuation the
  // server accepts (live-verified 2026-10 against a 977-track playlist; the
  // endCursor decoy answers page 1, the dependent blob alone errors
  // "Invalid sequence token", other variable names are dropped).
  playlistImportPages: async function (entry, request) {
    const lib = this.requireLib();
    // The playlist-specific gql-error rule: errors are fatal unless
    // data.playlist came back (a null playlist with errors is the
    // deleted/private shape, which surfaces as "Playlist not found").
    const sendPlaylistQuery = async (body) => {
      let outcome;
      // A busy gate (a concurrent navigation — another plugin page flow's
      // load, the host's session mint) is transient, not a failed page: a
      // bounded backoff rides it out, so one navigation does not truncate the
      // import. The bound OUTLASTS the host's load budget
      // (PLAYLIST_BUSY_BACKOFF_MAX_MS, 45s > loadTimeoutMs + margin — the
      // pagination runs parallel-safe after the load phase, so a queued page
      // flow's load takes the gate for its whole navigation budget WHILE the
      // import paginates; the old ~13s bound gave up mid-import and truncated
      // the playlist on page-error / failed the lookup on 'busy').
      for (let attempt = 0; ; attempt++) {
        try {
          // A community playlist (/user-playlists/) answers 294: complete
          // data.playlist plus an error on a capabilities field we never read
          // (playlistPartialIsUsable, _lib). Amazon's own page renders it, so
          // the import does too — for the first page AND every continuation
          // page (each page is its own 294 candidate). Nothing else opts in.
          outcome = await this.replayGql(entry, body, { acceptPartial: lib.playlistPartialIsUsable });
        } catch (error) {
          // A HARD rejection — the invoke refused, the view destroyed
          // mid-replay (signOut, host close) — reads like any other replay
          // error here: a page that stops the pagination keeps what merged.
          outcome = { error: (error && error.message) || String(error) };
        }
        if (outcome.error !== 'busy') break;
        // The accumulated pause if this wait runs: three fast 400ms retries,
        // then 1s steps — never past the bound above.
        const wait = attempt < 3 ? 400 : 1000;
        const waited = attempt < 3 ? (attempt + 1) * 400 : 1200 + (attempt - 2) * 1000;
        if (waited > lib.PLAYLIST_BUSY_BACKOFF_MAX_MS) break;
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
      if (outcome.error) return { error: outcome.error };
      if (outcome.partial) {
        const paths = (Array.isArray(outcome.parsed.errors) ? outcome.parsed.errors : [])
          .map(e => (Array.isArray(e && e.path) ? e.path.join('.') : '?'));
        console.log('[Amazon] playlist partial answer (HTTP 294), using data.playlist; errors at: ' + (paths.join(', ') || 'none'));
      }
      const parsed = outcome.parsed;
      if (parsed && Array.isArray(parsed.errors) && parsed.errors.length && !(parsed.data && parsed.data.playlist)) {
        return { error: String((parsed.errors[0] || {}).message || 'Amazon playlist query error') };
      }
      return { parsed };
    };
    console.log('[Amazon] playlist replaying playlistDetail via gql');
    const outcome = await sendPlaylistQuery(request);
    if (outcome.error) throw lib.notReady('lookup-failed', outcome.error);
    const paginated = await lib.paginatePlaylistTracks({
      firstPageData: outcome.parsed && outcome.parsed.data,
      fetchPage: async (token) => {
        const page = await sendPlaylistQuery({
          ...request,
          variables: { ...request.variables, afterCursor: token }
        });
        if (page.error) return { error: page.error };
        return { data: page.parsed && page.parsed.data };
      },
      log: (m) => console.log('[Amazon] playlist ' + m)
    });
    const playlist = paginated.playlist;
    if (playlist && playlist.trackCount > playlist.tracks.length) {
      // A shortfall is only a truncation when pages were left unfetched
      // (paginated.stop names why). When the server is out of pages
      // ('exhausted'), the missing rows are edges with node:null — delisted
      // tracks the response carries no data for at all; there is nothing to
      // import, and the natural end is not a failure.
      if (paginated.stop === 'exhausted') {
        console.log('[Amazon] playlist complete: ' + playlist.tracks.length + ' of ' + playlist.trackCount + ' rows are importable (' + (playlist.trackCount - playlist.tracks.length) + ' unavailable on Amazon)');
      } else {
        console.warn('[Amazon] playlist lookup truncated: got ' + playlist.tracks.length + ' of ' + playlist.trackCount + ' tracks (' + paginated.stop + ')');
      }
    }
    console.log('[Amazon] playlist lookup returning ' + (playlist ? playlist.tracks.length : 0) + ' tracks "' + (playlist ? playlist.name : '') + '"');
    return playlist;
  },

  lookupPlaylist: async function (url, config) {
    var mapResult = function (p) {
      return {
        id: 'amazonmusic-playlist-' + (p.id || ''),
        name: p.name || 'Amazon Music Playlist',
        owner: p.owner || null,
        albumArt: p.albumArt || null,
        // The flow reports the playlist's own trackCount; keep it so a
        // server-truncated import is visible instead of silently complete.
        trackCount: p.trackCount || p.tracks.length,
        url: url,
        tracks: p.tracks.map(function (t) {
          return {
            id: 'amazonmusic-' + t.asin,
            title: t.title,
            artist: t.artist,
            album: t.album,
            duration: t.duration || 0,
            sources: ['amazonmusic'],
            amazonAsin: t.asin,
            albumAsin: t.albumAsin || null,
          };
        }),
      };
    };
    var loaded = function (result) {
      return !!(
        result &&
        result.success &&
        result.playlist &&
        result.playlist.tracks &&
        result.playlist.tracks.length > 0
      );
    };
    // The flow's throw → a result-shaped outcome, so the mapping below keeps
    // the exact semantics the deleted IPC bridge result used to carry. An
    // error with no reason class (a raw bridge rejection — the invoke itself
    // broke) propagates to the outer catch, which answers with the old IPC
    // handler's shape: "Amazon Music playlist import failed: <message>",
    // never a silent null (the old handler's catch-all did the same).
    var runFlow = async () => {
      try {
        var playlist = await this.lookupPlaylistFlow(url);
        return { success: true, playlist: playlist };
      } catch (error) {
        if (!error || !error.reason) throw error;
        return { success: false, reason: error.reason, error: error };
      }
    };
    var result = null;
    try {
      if (!this.hostBridge('webSession')) {
        console.warn('Amazon Music: webSession bridge not available');
        return null;
      }
      result = await runFlow();
      if (loaded(result)) return mapResult(result.playlist);
      // Only a sign-in problem is fixed by sign-in. load-failed is a network
      // condition - and prompting for sign-in on a network failure points
      // the user at the wrong fix.
      if (result && result.reason === 'not-signed-in') {
        console.log('Amazon Music: not signed in, asking you to sign in...');
        var managed = false;
        if (typeof window.__parachordManageAmazonMusic === 'function') {
          managed = await window.__parachordManageAmazonMusic({
            explicit: true,
            reason: 'not-signed-in',
          });
        }
        if (managed) {
          result = await runFlow();
          if (loaded(result)) return mapResult(result.playlist);
        }
        var err = new Error(
          'Amazon Music is not signed in - sign in from Settings to import playlists',
        );
        err.notReady = true;
        err.code = 'not-signed-in';
        throw err;
      }
    } catch (error) {
      if (error && error.notReady) throw error;
      // An error with no reason class keeps the old IPC handler's shape — the
      // handler caught every error and the renderer surfaced "Amazon Music
      // playlist import failed: <message>". Only a programming error or a
      // broken invoke reaches this path (the reason-classed outcomes are
      // handled below), but a silent null would report a real failure as a
      // missing playlist.
      console.error('Amazon Music playlist lookup error:', error);
      throw new Error('Amazon Music playlist import failed: ' + ((error && error.message) || error));
    }
    // Outside the try so the catch does not swallow these.
    // Transient/wiring failures first: a stalled load must not be reported as a
    // missing playlist (or offered a sign-in prompt) - it is a network condition.
    var reason = result && result.reason;
    if (
      reason === 'load-failed' ||
      reason === 'not-ready' ||
      reason === 'superseded'
    ) {
      var transientErr = new Error(
        'Amazon Music is not reachable right now - check your connection and try again',
      );
      transientErr.notReady = true;
      transientErr.code = reason;
      throw transientErr;
    }
    if (result && result.success && result.playlist === null) {
      throw new Error(
        'Playlist not found on Amazon Music. It may have been deleted or made private.',
      );
    }
    if (result && result.error) {
      throw new Error('Amazon Music playlist import failed: ' + ((result.error && result.error.message) || result.error));
    }
    if (result && result.success) {
      throw new Error(
        'Playlist not found on Amazon Music. It may have been deleted or made private.',
      );
    }
    return null;
  },
  // ── The recommendations (#1356 M8) ─────────────────────────────────────────
  // The two flows that used to live in amazon-web-player.js, moved onto the
  // webSession bridge (the last capture-and-replay family besides the session
  // mint, the diagnostic capture and dmls):
  //
  //   getRecommendations — the home page's MUSIC tab
  //   (https://music.amazon.com/music — the music-only home; the full home at
  //   / fires BrowseHomePage with stations and audiobooks mixed in) fires
  //   MusicHomePage; the flow captures it and walks the home connection
  //   (firstLimit 20, the offset cursor), parsing pure. A fresh template (the
  //   same makeSpecSearchTemplate contract: url + headers + APQ body) replays
  //   from the warm view with NO page load — musicHomeBodyWithVars patches
  //   ONLY the pagination variables; the hash, type and feature flags stay
  //   the capture's.
  //
  //   expandRecommendationSection — the see-more ROUTE
  //   (/browse/music-items/home/recommendation/<strategy>) fires
  //   RecommenderSeeMorePage; a section's first expansion pays the page load,
  //   which mints the see-more template, and every later page (any section,
  //   any cursor) replays it with the id/afterCursor patched
  //   (seeMoreBodyWithVars — the id is seeMoreSectionIdFor(sectionId): the
  //   see-more page prefixes browse-home even onto a music-home strategy) —
  //   one template serves all sections.
  //
  // Chain discipline (the M5 pattern, the playlist layer's lane split): the
  // page flows (the loads) ride the per-instance two-lane page-flow queue's
  // BACKGROUND lane, serialized against the spec-search and catalog flows
  // so one flow's navigation never interleaves another's, while a playlist
  // the user opened (lookupPlaylistFlow, the foreground lane) goes ahead of
  // every job queued here — the recommendations asked for the playlist, so
  // they cannot be what it waits behind (#1423's case); the replays around
  // them run parallel-safe (pageFetch is reader traffic; a busy gate is
  // ridden out or read as a miss, never a failure).
  // NOT plan-gated, like the album catalog and artist images: a Prime
  // account's home page is still its own recommendations — the plan gate stops
  // playback, not discovery. No breaker: recommendations are asked for by a
  // page (Recommendations on each visit, Home's "Albums you might love" row),
  // never on a resolution path, so a structural failure costs one capture
  // window, not a run of them. Miss policy like the album catalog's: a real
  // miss is empty sections; a readiness failure throws notReady (never cached
  // as a miss, never a sign-in prompt); signed out is notReady, never cached
  // as anything. A host whose bridge predates the capability is a quiet empty
  // provider.

  // The home-page sections for the recommendations provider. Cached per
  // process for RECOMMENDATIONS_CACHE_TTL_MS (the renderer's per-provider
  // cache answers first). The cached result includes the synthesized
  // playlists section (withPlaylistsSection below) and holds EVERY section
  // the walk parsed — the shelf filter is applied on the way out, so the
  // cache survives a filter change.
  getRecommendations: async function (config) {
    try {
      if (!this.hostBridge('webSession')) {
        console.warn('Amazon Music: webSession bridge not available');
        return { sections: [] };
      }
      const lib = this.requireLib();
      // Signed out is notReady('not-signed-in'), never cached as a miss.
      if (!(await this.isSignedIn())) {
        throw lib.notReady('not-signed-in', 'Sign in and choose an Amazon Music profile');
      }
      const cached = this._recommendationsCache;
      if (cached && (Date.now() - cached.fetchedAt) < lib.RECOMMENDATIONS_CACHE_TTL_MS) {
        return { sections: this.pageSections(cached.sections) };
      }
      let sections = null;
      const fast = await this.tryMusicHomeWalk();
      if (fast) {
        sections = fast.sections;
      } else {
        // musicHomePageFlow enqueues only the ws.load + template capture on
        // the background lane and runs the multi-page GQL walk outside the
        // queue so foreground flows (mintCsrfPageFlow, lookupPlaylistPageFlow)
        // never wait behind pagination.
        sections = await this.musicHomePageFlow();
      }
      // Outside the queue (the job above has completed): the home page
      // rotates its sections per load and often does not render the
      // playlists one.
      sections = await this.withPlaylistsSection(sections);
      this._recommendationsCache = { sections, fetchedAt: Date.now() };
      console.log('[Amazon] resolver recommendations', sections.length, 'sections,', sections.reduce((n, s) => n + s.items.length, 0), 'items');
      return { sections: this.pageSections(sections) };
    } catch (error) {
      if (error && error.notReady) throw error;
      var reason = error && error.reason;
      if (reason) {
        // A readiness failure (or any unmapped failure — the page must never
        // cache a failure as a miss) is notReady, never a quiet miss.
        var err = new Error('Amazon Music not ready');
        err.notReady = true;
        err.code = reason;
        throw err;
      }
      console.error('Amazon Music recommendations error:', error);
      return { sections: [] };
    }
  },

  // The shelf filter (#1491), applied on the way out of every
  // getRecommendations answer (the walk parses and caches every section;
  // every shelf but "Featured This Week" reaches the page, each under a
  // category). Amazon's personal shelves are named strategies
  // ("…mp3YmlRecentPlaybackStrategy", "…playlistStrategy"); its editorial
  // ones ("Top Playlists", "A Whole Mood", "On-Demand Albums This Week",
  // "Amazon Music Live", "Recently Played") carry UUID ids, the onboarding
  // shelf is GET_STARTED, and the genre shelf ("Soundtracks") is a strategy
  // but a promo. Live-captured 2026-11-12. The UUID shelves carry no other
  // mark, so the two that need telling apart ("Featured This Week",
  // "Recently Played") go by title.
  pageSections: function (sections) {
    const strategyName = (id) => String(id || '').split('/').pop().replace(/^(browse|music)-home_/, '');
    const isStrategy = (id) => /Strategy$/.test(strategyName(id));
    const isFeatured = (s) => /^\s*featured\b/i.test(String((s && s.title) || ''));
    // The category the Recommendations page files a section under (its
    // albums and playlists; songs and artists have no categories). A
    // strategy it doesn't know sends none, so the page files it under
    // "More …"; a shelf that isn't a strategy is Amazon's editors' pick.
    const STRATEGY_CATEGORIES = {
      playlistStrategy: 'personal',
      mp3YmlRecentPlaybackStrategy: 'personal',
      mp3PrimeAlbumsStrategy: 'personal',
      mp3YourHeaviestListeningStrategy: 'personal',
      newReleasesForYouStrategy: 'new',
      mp3ByArtistStrategy: 'artist',
      mp3CommunityPlaylistsStrategy: 'community',
      mp3GenreForYouStrategy: 'editorial'
    };
    const categoryOf = (s) => {
      if (isStrategy(s.id)) {
        const last = strategyName(s.id);
        return Object.prototype.hasOwnProperty.call(STRATEGY_CATEGORIES, last) ? STRATEGY_CATEGORIES[last] : undefined;
      }
      if (/^\s*recently played\s*$/i.test(String(s.title || ''))) return 'personal';
      return 'editorial';
    };
    // The artist a "by artist" shelf is seeded on: the one every album's
    // credit has, alone or with others (one "FIDLAR, Wavves" among ten
    // FIDLAR albums used to leave the shelf with no name). Amazon joins a
    // joint credit with ", ", so this is the longest run of the first credit's
    // parts found in every other one: whole parts, so "Beach" is not in
    // "Beach House", and the longest, so "Tyler, The Creator" stays whole.
    // Case-insensitive, the first credit's spelling. Never read from the shelf
    // title; mixed or blank artists give no seed and the row title falls back.
    const seedArtistOf = (items) => {
      const credits = items.map((item) => (item && typeof item.artist === 'string' ? item.artist.trim() : '').split(/\s*,\s*/));
      if (!credits.length || credits.some((parts) => !parts[0])) return undefined;
      const key = (parts) => ',' + parts.join(',').toLowerCase() + ',';
      const keys = credits.map(key);
      const first = credits[0];
      for (let size = first.length; size > 0; size--) {
        for (let at = 0; at + size <= first.length; at++) {
          const run = first.slice(at, at + size);
          if (keys.every((k) => k.includes(key(run)))) return run.join(', ');
        }
      }
      return undefined;
    };
    return (sections || [])
      .filter((s) => s && Array.isArray(s.items) && s.items.length > 0 && !isFeatured(s))
      .map((s) => {
        // The synthesized "Playlists for You" section carries its first
        // page's continuation cursor — pass it through so the page's first
        // "Load more" starts from it.
        const category = categoryOf(s);
        let out = s;
        if (s.nextCursor != null) {
          out = { id: s.id, title: s.title, description: s.description, items: s.items, nextCursor: String(s.nextCursor) };
        }
        if (category) out = Object.assign({}, out, { category: category });
        if (category === 'artist') {
          const seedArtist = seedArtistOf(s.items);
          if (seedArtist) out = Object.assign({}, out, { seedArtist: seedArtist });
        }
        return out;
      });
  },

  // The replay-first fast path for getRecommendations: the same gates as
  // trySpecReplay (a fresh template, a live session generation, an
  // Amazon-origin page world) around the whole multi-page walk. Returns the
  // merged sections, or null for any template miss — the caller queues the
  // page flow, which re-mints. A mid-walk failure drops the template and
  // defers to the page flow (the #1152 rule: only a fresh capture can prove
  // a hornet rename).
  tryMusicHomeWalk: async function () {
    const lib = this.requireLib();
    const template = this._musicHomeTemplate;
    if (!lib.specTemplateIsFresh(template, Date.now())) return null;
    const state = await this.sessionState();
    if (!state) return null;
    // The generation check inside sessionState may have dropped the template
    // (a sign-out the plugin cannot see the event of): the local snapshot
    // belongs to the previous account — its csrf headers must never replay
    // into this one. A template replaced meanwhile (a page flow re-mint) is
    // simply a miss — the caller falls to its page flow.
    if (this._musicHomeTemplate !== template) return null;
    const href = state.url;
    // A replay needs an Amazon-origin page world (cookies, CORS): a parked
    // or never-loaded view means the page flow runs instead.
    if (!href || !lib.isAmazonMusicPage(href)) return null;
    if (lib.pageBlocksPlayback(href)) {
      // A MISS, never a throw (the rule the M5 spec-search fast path
      // learned): the view keeps whatever URL its last navigation left
      // behind, so a token-refresh redirect can park it on a wall with a
      // LIVE session, and a throw would block the very page flow that
      // navigates it off — the page flow's own after-load re-check (on a
      // freshly loaded page) is where the verdict is made.
      console.warn('[Amazon] home recommendations replay blocked: ' + href + '; the page flow will navigate it off');
      return null;
    }
    const aborted = { value: false, waitingOnBusy: false };
    let timer = null;
    try {
      // The whole walk is bounded by RECOMMENDATIONS_WALK_TIMEOUT_MS (the
      // same 12s as one replay — the host's pageFetch timeout): one slow
      // page must not stretch a walk of four into a minute. A late rejection
      // after the race lost must not be unhandled; setting aborted.value
      // stops any further busy-backoff sleeps immediately.
      const walking = this.walkMusicHomePages(template, {
        maxBusyMs: lib.RECOMMENDATIONS_WALK_TIMEOUT_MS,
        aborted
      });
      walking.catch(() => {});
      const walked = await Promise.race([
        walking,
        new Promise((resolve) => {
          timer = setTimeout(() => {
            aborted.value = true;
            resolve({ timeout: true });
          }, lib.RECOMMENDATIONS_WALK_TIMEOUT_MS);
          if (typeof timer.unref === 'function') timer.unref();
        })
      ]);
      if (walked && walked.timeout) {
        if (aborted.waitingOnBusy) {
          console.warn('[Amazon] home recommendations walk stayed busy past ' + lib.RECOMMENDATIONS_WALK_TIMEOUT_MS + 'ms; keeping template and deferring to the page flow');
        } else {
          console.warn('[Amazon] home recommendations walk exceeded ' + lib.RECOMMENDATIONS_WALK_TIMEOUT_MS + 'ms; the page flow will re-capture');
          if (this._musicHomeTemplate === template) this._musicHomeTemplate = null;
        }
        return null;
      }
      console.log('[Amazon] home recommendations walk returning ' + walked.sections.length + ' sections over ' + walked.pages + ' page(s)');
      return walked;
    } catch (error) {
      // A busy gate (a concurrent navigation holds the host's readers/writer
      // gate) is a miss that KEEPS the template (the M5 rule): the page flow
      // queues behind the same navigation anyway.
      if (error && error.busy) return null;
      console.warn('[Amazon] home recommendations walk failed (' + ((error && error.message) || error) + '); the page flow will re-capture');
      if (this._musicHomeTemplate === template) this._musicHomeTemplate = null;
      return null;
    } finally {
      clearTimeout(timer);
    }
  },

  // The full section walk over the home connection. The page's own request
  // carries firstLimit 5 — the walk asks for MUSIC_HOME_FIRST_LIMIT per page
  // and follows the connection's OFFSET cursor (pageInfo.token, passed back
  // as the afterCursor variable) until it runs out (hasNextPage false / no
  // token), a page repeats the cursor it was sent (no advance — the same
  // rule the see-more pagination enforces), or the page cap is hit. Sections
  // dedupe by id across pages: the server re-ranks per request, so an offset
  // page can re-serve a section an earlier page already carried. Throws
  // plain Errors for a replay failure and for a non-envelope response — the
  // callers decide which of those is a drop-the-template miss and which is
  // structural.
  walkMusicHomePages: async function (template, { maxBusyMs, aborted = null } = {}) {
    const lib = this.requireLib();
    const busyBudgetMs = typeof maxBusyMs === 'number' ? maxBusyMs : lib.PLAYLIST_BUSY_BACKOFF_MAX_MS;
    const makeBusyError = () => {
      const err = new Error('busy');
      err.busy = true;
      return err;
    };
    const pages = [];
    let cursor = null;
    for (let i = 0; i < lib.MUSIC_HOME_MAX_PAGES; i++) {
      const body = lib.musicHomeBodyWithVars(template.body, {
        firstLimit: lib.MUSIC_HOME_FIRST_LIMIT,
        afterCursor: cursor
      });
      let outcome;
      // A busy gate (a concurrent navigation — the host's session mint,
      // another load through the same host, the idle park's blank) is
      // transient, not a failed walk: the same bounded backoff the other
      // replay flows carry rides it out (the M7 pattern).
      for (let attempt = 0; ; attempt++) {
        if (aborted && aborted.value) throw makeBusyError();
        try {
          outcome = await this.replayGql(template, body);
        } catch (error) {
          // A HARD rejection — the invoke refused, the view destroyed
          // mid-replay — is the same as an error envelope.
          outcome = { error: (error && error.message) || String(error) };
        }
        if (outcome.error !== 'busy') {
          if (aborted) aborted.waitingOnBusy = false;
          break;
        }
        if (aborted) aborted.waitingOnBusy = true;
        if (aborted && aborted.value) throw makeBusyError();
        const wait = attempt < 3 ? 400 : 1000;
        const waited = attempt < 3 ? (attempt + 1) * 400 : 1200 + (attempt - 2) * 1000;
        if (waited > busyBudgetMs) break;
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
      if (outcome.error) {
        const err = new Error(outcome.error);
        err.status = outcome.status;
        if (outcome.error === 'busy') err.busy = true;
        throw err;
      }
      const page = lib.recommendationsFromMusicHome(outcome.parsed && outcome.parsed.data);
      if (!page.envelope) throw new Error('music home response was not the expected envelope');
      pages.push(page);
      if (!page.nextCursor || page.nextCursor === cursor) break;
      cursor = page.nextCursor;
    }
    return { sections: lib.mergeMusicHomeSectionPages(pages), pages: pages.length };
  },

  // The page flow over the session's home (AMAZON_HOMES): the music tab, or
  // the full home once the music tab was refused this session. Only the
  // ws.load + template capture runs inside enqueuePageFlow so foreground flows
  // (mintCsrfPageFlow, lookupPlaylistPageFlow) do not wait behind multi-page
  // GQL pagination. A refusal (HTTP 294 — a Prime account's music tab is
  // refused while its full home answers 200 in the same envelope, #1328)
  // switches to browse, clears the template, re-enters enqueuePageFlow for the
  // browse ws.load, and walks the browse template outside the queue. The
  // switch lasts the session (the session generation change forgets it); a
  // failure that isn't a 294 never switches.
  musicHomePageFlow: async function () {
    const lib = this.requireLib();
    const expectedOpName = () => lib.AMAZON_HOMES[this._musicHomeVariant === 'browse' ? 'browse' : 'music'].operationName;
    const walkOutsideQueue = async (template, fromWarm) => {
      try {
        const walked = await this.walkMusicHomePages(template);
        console.log('[Amazon] home recommendations page flow returning ' + walked.sections.length + ' sections over ' + walked.pages + ' page(s)');
        return walked.sections;
      } catch (error) {
        console.warn('[Amazon] home recommendations walk failed after ' + (fromWarm ? 'a warm template' : 'a fresh capture') + ': ' + ((error && error.message) || error));
        const err = lib.notReady('not-ready', 'Amazon home recommendations response was not the expected shape');
        if (error && error.status === lib.HOME_REFUSED_STATUS) err.homeRefused = true;
        if (error && error.busy) err.busy = true;
        throw err;
      }
    };
    const warmCanReplay = async (template) => {
      const state = await this.sessionState();
      if (!state) return false;
      if (this._musicHomeTemplate !== template) return false;
      const href = state.url;
      if (!href || !lib.isAmazonMusicPage(href)) return false;
      if (lib.pageBlocksPlayback(href)) return false;
      return true;
    };
    const walkWithFallback = async (template, fromWarm) => {
      if (fromWarm && !(await warmCanReplay(template))) {
        const freshTemplate = await this.enqueuePageFlow(() => this.captureHomeTemplate());
        return walkWithFallback(freshTemplate, false);
      }
      try {
        return await walkOutsideQueue(template, fromWarm);
      } catch (error) {
        if (error && error.homeRefused && this._musicHomeVariant !== 'browse') {
          console.log('[Amazon] music home refused (HTTP ' + lib.HOME_REFUSED_STATUS + '); reading the full home for this session');
          this._musicHomeVariant = 'browse';
          this._musicHomeTemplate = null;
          const browseTemplate = await this.enqueuePageFlow(() => this.captureHomeTemplate());
          return walkOutsideQueue(browseTemplate, false);
        }
        if (fromWarm && !(error && error.busy)) {
          if (this._musicHomeTemplate === template) this._musicHomeTemplate = null;
          const freshTemplate = await this.enqueuePageFlow(() => this.captureHomeTemplate());
          return walkWithFallback(freshTemplate, false);
        }
        throw error;
      }
    };
    const first = await this.enqueuePageFlow(async () => {
      // Only check whether a fresh template for the active variant already
      // exists, or capture one via ws.load — never walk inside the queue so
      // foreground flows (mintCsrfPageFlow, lookupPlaylistPageFlow) do not
      // wait behind multi-page GQL pagination or busy backoff.
      const existing = this._musicHomeTemplate;
      const matchesVariant = existing && existing.body && existing.body.operationName === expectedOpName();
      if (matchesVariant && lib.specTemplateIsFresh(existing, Date.now())) {
        return { template: existing, fromWarm: true };
      }
      return { template: await this.captureHomeTemplate(), fromWarm: false };
    });
    return walkWithFallback(first.template, first.fromWarm);
  },

  // The queued capture step behind getRecommendations (the BACKGROUND lane of
  // the plugin's two-lane page-flow queue): load the home page through the
  // bridge with the capture window inside the load, harvest live CSRF headers,
  // capture its own MusicHomePage (or BrowseHomePage) request, and mint the
  // template. The mint prefers the capture with the FRESHEST csrf-ts among
  // the page's OWN requests — an echo is our replay traffic and never mints.
  captureHomeTemplate: async function () {
    const lib = this.requireLib();
    const ws = this.hostBridge('webSession');
    if (!ws) throw lib.notReady('not-ready', 'Amazon webSession bridge not available');
    const home = lib.AMAZON_HOMES[this._musicHomeVariant === 'browse' ? 'browse' : 'music'];
    const load = await ws.load(lib.SESSION, home.url, {
      capture: {
        urlPrefixes: [lib.GQL_URL + '*'],
        quietMs: lib.PAGE_CAPTURE_QUIET_MS,
        budgetMs: lib.PAGE_CAPTURE_BUDGET_MS
      }
    });
    if (!load || !load.success) {
      // A refused load: 'load-failed' (the page never finished), 'superseded'
      // (a sign-out cleared the session mid-load), 'not-ready' (no host
      // window). Transient/wiring classes, never a miss and never a sign-in
      // prompt.
      throw lib.notReady((load && load.reason) || 'load-failed', (load && load.error) || 'Amazon home page did not finish loading');
    }
    // The after-load URL re-check: a genuinely dead session is caught
    // mid-flight (the page redirected to a sign-in wall while it loaded).
    if (lib.pageBlocksPlayback(load.finalUrl)) {
      console.warn('[Amazon] home recommendations blocked: ' + load.finalUrl);
      throw lib.notReady('not-signed-in', 'Choose an Amazon Music profile');
    }
    this.keepCsrfHeaders(load.captures);
    // The entries must have their headers (the host pairs bodies with headers
    // by request id) and must be the page's OWN — an echo is our replay
    // traffic and never mints.
    const captured = (load.captures || []).filter(r => r.headers && !r.echo);
    let entry = null;
    let request = null;
    let bestTs = -1;
    for (const r of captured) {
      const req = lib.amazonMusicHomeRequest([r.body], home.operationName);
      if (!req) continue;
      const ts = Number(r.headers['csrf-ts'] || r.headers['Csrf-ts']) || 0;
      if (ts >= bestTs) { bestTs = ts; entry = r; request = req; }
    }
    if (!entry || !request) {
      // The page loaded but never ran its recommendations query: a hornet
      // rename (or an SPA failure). Log what it did fire so a rename reads
      // as a rename instead of a silent run of failed loads — the ops list
      // is built from the UNFILTERED captures (echoes included; a rename
      // must not hide behind our own traffic).
      const ops = lib.capturedOperationNames((load.captures || []).map(r => r.body)).join(', ') || 'none';
      console.warn('[Amazon] ' + home.url + ' never fired ' + home.operationName + '; gql operations seen: ' + ops);
      throw lib.notReady('not-ready', 'Amazon home page never issued its recommendations query');
    }
    const template = lib.makeSpecSearchTemplate({ url: entry.url, headers: entry.headers, body: request, capturedAt: Date.now() });
    if (!template) throw lib.notReady('not-ready', 'Amazon home page capture could not build a template');
    this._musicHomeTemplate = template;
    return template;
  },

  // The home page rotates its sections per load (live-observed 2026-11: four
  // different section sets in four loads) and does not always render a
  // playlists section — but the playlists STRATEGY answers the see-more route
  // regardless. Its first page carries the user's mixes ("My Discovery Mix",
  // "My Recent Plays and More") plus curated playlists, all /playlists/<id>
  // URLs the plugin's own playlist import (M7) already handles. So when the
  // home page's sections carry no playlist items, pull the strategy's first
  // page as a "Playlists for You" section, with the route's continuation
  // cursor riding on it (the plugin contract's section.nextCursor) so the
  // page's Load more paginates it. A renamed strategy or a route failure
  // soft-fails: the home page's own sections are unaffected.
  withPlaylistsSection: async function (sections) {
    const lib = this.requireLib();
    const hasPlaylists = (sections || []).some(s => (s.items || []).some(i => i.type === 'playlist'));
    if (hasPlaylists) return sections;
    try {
      const parsed = await this.expandRecommendationSectionParsed(lib.PLAYLISTS_SECTION_ID, null);
      if (parsed && parsed.section && parsed.section.items && parsed.section.items.length) {
        const section = { id: lib.PLAYLISTS_SECTION_ID, title: parsed.section.title || 'Playlists for You', items: parsed.section.items };
        if (parsed.nextCursor) section.nextCursor = parsed.nextCursor;
        console.log('[Amazon] home recommendations synthesized "' + section.title + '" (' + section.items.length + ' playlists' + (section.nextCursor ? ', more available' : '') + ')');
        return [...(sections || []), section];
      }
    } catch (error) {
      console.warn('[Amazon] playlists section unavailable: ' + (error && (error.reason ? error.reason + ' ' + error.message : (error.message || error))));
    }
    return sections;
  },

  // The next page of a titled recommendation section ("Load more"): one page
  // of the see-more route. Cached per section+cursor for the session. Returns
  // the full parsed result ({ section: { title, items }, nextCursor }) — a
  // section the route has nothing for carries a null section (a real
  // nothing-more, not an error). expandRecommendationSection shapes it into
  // the plugin contract; withPlaylistsSection reads the title off it.
  expandRecommendationSectionParsed: async function (sectionId, afterCursor) {
    const lib = this.requireLib();
    if (!(await this.isSignedIn())) {
      throw lib.notReady('not-signed-in', 'Sign in and choose an Amazon Music profile');
    }
    // The id the see-more REQUEST carries for this section: the see-more page
    // prefixes browse-home even onto a music-home strategy
    // (seeMoreSectionIdFor), so the echo guard and the replay's id patch key
    // on THIS id, never the section's own uri.
    const seeMoreId = lib.seeMoreSectionIdFor(sectionId);
    if (!seeMoreId) {
      throw lib.notReady('not-ready', 'Not an Amazon recommendation section id');
    }
    const cacheKey = sectionId + '|' + (afterCursor || '');
    const cached = this._seeMorePages && this._seeMorePages.get(cacheKey);
    if (cached) return cached;
    // The fast-path attempt: whatever template is current at call time (a
    // parallel flow may have re-minted one while this call queued).
    const tryFast = (noun, { keepTemplate = false } = {}) => {
      const template = this._seeMoreTemplate;
      return this.trySeeMoreReplay({
        template,
        // Drop only if nobody re-minted meanwhile — a page flow that ran in
        // parallel already put a fresh template in place. keepTemplate (the
        // cursor page off a just-minted template): the mint is fresh, a
        // replay error is not its fault.
        drop: keepTemplate ? () => {} : () => { if (this._seeMoreTemplate === template) this._seeMoreTemplate = null; },
        bodyFor: (body) => lib.seeMoreBodyWithVars(body, { sectionId: seeMoreId, afterCursor }),
        parse: lib.recommendationsFromSeeMore,
        noun
      });
    };
    const fast = await tryFast('see-more');
    if (fast) {
      this.cacheSeeMorePage(cacheKey, fast);
      return fast;
    }
    // Cold template: the see-more ROUTE (its first page) mints one. Even for
    // a cursor page — the route always answers page 1, but the minted
    // template then replays any section+cursor. The route flow rides the
    // BACKGROUND lane of the per-instance two-lane page-flow queue (a page
    // load is a real navigation; #1423's semantics, the playlist layer's
    // lane split) — a see-more expansion is speculative work a page asked
    // for, and a playlist the user opened (lookupPlaylistFlow, the
    // foreground lane) goes ahead of it. withPlaylistsSection's synthesized
    // "Playlists for You" section rides this same flow.
    const first = this.enqueuePageFlow(async () => {
      // The page flow that ran while this one waited may have refreshed
      // the template — one refresh heals every expansion queued behind it.
      const warmed = await tryFast('see-more');
      if (warmed) return warmed;
      return this.seeMorePageFlow(sectionId);
    });
    const firstParsed = await first;
    if (!afterCursor) {
      this.cacheSeeMorePage(cacheKey, firstParsed);
      return firstParsed;
    }
    // The route answered page 1 while a cursor page was wanted: replay the
    // freshly minted template with the cursor.
    const page = await tryFast('see-more cursor page', { keepTemplate: true });
    if (!page) throw lib.notReady('not-ready', 'Amazon see-more replay failed after a fresh capture');
    this.cacheSeeMorePage(cacheKey, page);
    return page;
  },

  // The plugin-contract shape of one expansion page ("Load more" of a titled
  // section, paginated by the offset cursor the flow returns). Same miss
  // policy as getRecommendations; an exhausted section answers no items and
  // no cursor, which the page renders as the end of the section.
  expandRecommendationSection: async function (sectionId, afterCursor, config) {
    try {
      if (!this.hostBridge('webSession')) {
        console.warn('Amazon Music: webSession bridge not available');
        return { items: [], nextCursor: null };
      }
      var id = (sectionId || '').trim();
      if (!id) return { items: [], nextCursor: null };
      // Only a strategy shelf has a see-more page (the route is keyed on the
      // strategy name). The editorial shelves (UUID ids, GET_STARTED) show
      // what the home page sent, so their "Load more" is at its end at
      // once, instead of loading a page that isn't there in the hidden view
      // — which here would load /browse/music-items/home/recommendation/<uuid>
      // (a route that does not exist), hold the page-flow queue for the
      // capture budget, and throw not-ready: an error on the shelf instead
      // of its end. The check rides ahead of any replay or load, so it
      // answers even before the signed-in read.
      if (!/Strategy$/.test(id.split('?')[0].split('/').pop())) return { items: [], nextCursor: null };
      var parsed = await this.expandRecommendationSectionParsed(id, afterCursor || null);
      var items = ((parsed && parsed.section && parsed.section.items) || []).filter(function (i) { return i && (i.name || i.title); });
      return { items: items, nextCursor: (parsed && parsed.nextCursor) || null };
    } catch (error) {
      if (error && error.notReady) throw error;
      var reason = error && error.reason;
      if (reason) {
        // A readiness failure (or any unmapped failure — the page must never
        // cache a failure as a miss) is notReady, never a quiet miss.
        var err = new Error('Amazon Music not ready');
        err.notReady = true;
        err.code = reason;
        throw err;
      }
      console.error('Amazon Music recommendations see-more error:', error);
      return { items: [], nextCursor: null };
    }
  },

  cacheSeeMorePage: function (key, page) {
    const lib = this.requireLib();
    if (!this._seeMorePages) this._seeMorePages = new Map();
    this._seeMorePages.set(key, page);
    while (this._seeMorePages.size > lib.SEE_MORE_CACHE_MAX) {
      this._seeMorePages.delete(this._seeMorePages.keys().next().value);
    }
  },

  // The replay-first fast path for the see-more flow: the same gates as
  // trySpecReplay (a fresh template, a live session generation, an
  // Amazon-origin page world) around one replay with the id/afterCursor
  // patched. Returns the parsed result (an object with envelope true), or
  // null for any template miss — the caller queues the page flow, which
  // re-mints. A structural-looking response (200 with data but no envelope)
  // drops the template and defers to the page flow, the #1152 rule: only a
  // fresh capture can prove a hornet rename.
  trySeeMoreReplay: async function ({ template, drop, bodyFor, parse, noun }) {
    const lib = this.requireLib();
    if (!lib.specTemplateIsFresh(template, Date.now())) return null;
    const state = await this.sessionState();
    if (!state) return null;
    // The generation check inside sessionState may have dropped the template
    // (a sign-out the plugin cannot see the event of): the local snapshot
    // belongs to the previous account — its csrf headers must never replay
    // into this one. A template replaced meanwhile (a page flow re-mint) is
    // simply a miss — the caller falls to its page flow.
    if (this._seeMoreTemplate !== template) return null;
    const href = state.url;
    if (!href || !lib.isAmazonMusicPage(href)) return null;
    if (lib.pageBlocksPlayback(href)) {
      // A MISS, never a throw (the M5 rule — see tryMusicHomeWalk): the page
      // flow's own after-load re-check is where the verdict is made.
      console.warn('[Amazon] ' + noun + ' replay blocked: ' + href + '; the page flow will navigate it off');
      return null;
    }
    const body = bodyFor(template.body);
    let outcome;
    try {
      outcome = await this.replayGql(template, body);
    } catch (error) {
      // A HARD rejection — the invoke refused, the view destroyed mid-replay
      // (signOut, host close) — is the same miss as an error envelope: the
      // fallback page flow re-evaluates view state itself.
      outcome = { error: (error && error.message) || String(error) };
    }
    if (outcome.error) {
      // A busy gate (a concurrent navigation holds the host's readers/writer
      // gate) is a miss that KEEPS the template (the M5 rule): the chained
      // page flow queues behind the same navigation anyway.
      if (outcome.error === 'busy') return null;
      console.warn('[Amazon] ' + noun + ' template replay failed (' + outcome.error + '); the page flow will re-capture');
      drop();
      return null;
    }
    const parsed = parse(outcome.parsed && outcome.parsed.data);
    if (!parsed || parsed.envelope === false) {
      console.warn('[Amazon] ' + noun + ' template replay was not the expected envelope; dropping the template');
      drop();
      return null;
    }
    return parsed;
  },

  // The queued page flow behind expandRecommendationSection (the BACKGROUND
  // lane of the plugin's two-lane page-flow queue — see
  // expandRecommendationSectionParsed): load the see-more route for the
  // section through the bridge with the capture window inside the load,
  // capture its own RecommenderSeeMorePage request, mint the
  // template (one serves every section+cursor), replay verbatim, parse pure.
  // Only THIS section's request mints or answers: our own concurrent
  // template replay of a DIFFERENT section echoes into the capture with the
  // same operationName (unlike the spec search, where variables.searchText
  // distinguishes echo from page — a see-more echo differs only in
  // variables.id), and minting or returning it would serve the wrong
  // section's items, session-cached under this key. The comparison id is the
  // SEE-MORE id (browse-home-prefixed), never the section's own uri — a
  // music-home section's page request never carries its own id.
  seeMorePageFlow: async function (sectionId) {
    const lib = this.requireLib();
    const ws = this.hostBridge('webSession');
    if (!ws) throw lib.notReady('not-ready', 'Amazon webSession bridge not available');
    const url = lib.amazonSeeMorePageUrl(sectionId);
    const seeMoreId = lib.seeMoreSectionIdFor(sectionId);
    if (!url || !seeMoreId) throw lib.notReady('not-ready', 'Not an Amazon recommendation section id');
    const load = await ws.load(lib.SESSION, url, {
      capture: {
        urlPrefixes: [lib.GQL_URL + '*'],
        quietMs: lib.PAGE_CAPTURE_QUIET_MS,
        budgetMs: lib.PAGE_CAPTURE_BUDGET_MS
      }
    });
    if (!load || !load.success) {
      throw lib.notReady((load && load.reason) || 'load-failed', (load && load.error) || 'Amazon see-more page did not finish loading');
    }
    // The after-load wall re-check: a genuinely dead session is caught
    // mid-flight.
    if (lib.pageBlocksPlayback(load.finalUrl)) {
      console.warn('[Amazon] see-more blocked: ' + load.finalUrl);
      throw lib.notReady('not-signed-in', 'Choose an Amazon Music profile');
    }
    this.keepCsrfHeaders(load.captures);
    // The page's OWN requests only (an echo never mints), and only this
    // section's, preferring the freshest csrf-ts (a re-render fires the op
    // again with fresher headers). The id guard is stricter than the host's
    // copy was (it skipped a request only when variables.id was present and
    // different): a see-more request with NO id is skipped too — the route's
    // own request always carries the see-more id (live-verified), so an
    // id-less RecommenderSeeMorePage body is some other page's call, never
    // this section's mint.
    const captured = (load.captures || []).filter(r => r.headers && !r.echo);
    let entry = null;
    let request = null;
    let bestTs = -1;
    for (const r of captured) {
      const req = lib.amazonSeeMoreRequest([r.body]);
      if (!req) continue;
      // No id is not this section's id either: skip, don't guess.
      if (!req.variables || req.variables.id !== seeMoreId) continue;
      const ts = Number(r.headers['csrf-ts'] || r.headers['Csrf-ts']) || 0;
      if (ts >= bestTs) { bestTs = ts; entry = r; request = req; }
    }
    if (!entry || !request) {
      const ops = lib.capturedOperationNames((load.captures || []).map(r => r.body)).join(', ') || 'none';
      console.warn('[Amazon] see-more page never fired RecommenderSeeMorePage; gql operations seen: ' + ops);
      throw lib.notReady('not-ready', 'Amazon see-more page never issued its query');
    }
    const template = lib.makeSpecSearchTemplate({ url: entry.url, headers: entry.headers, body: request, capturedAt: Date.now() });
    if (template) this._seeMoreTemplate = template;
    // Replay the route's own request verbatim (the section's FIRST page). A
    // busy gate (a concurrent navigation) is transient, not a failed flow:
    // the same bounded backoff the other replay flows carry rides it out.
    let outcome;
    for (let attempt = 0; ; attempt++) {
      try {
        outcome = await this.replayGql(entry, request);
      } catch (error) {
        outcome = { error: (error && error.message) || String(error) };
      }
      if (outcome.error !== 'busy') break;
      const wait = attempt < 3 ? 400 : 1000;
      if (attempt >= 3 && (attempt - 3 + 1) * 1000 > 12000) break;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
    if (outcome.error) throw lib.notReady('not-ready', outcome.error);
    const parsed = lib.recommendationsFromSeeMore(outcome.parsed && outcome.parsed.data);
    if (!parsed.envelope) {
      console.warn('[Amazon] see-more response was not the expected envelope');
      throw lib.notReady('not-ready', 'Amazon see-more response was not the expected shape');
    }
    console.log('[Amazon] see-more flow returning ' + (parsed.section ? parsed.section.items.length : 0) + ' items');
    return parsed;
  },
};
