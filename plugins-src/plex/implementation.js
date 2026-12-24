// Source of truth for plugins/plex.axe.
// Edit here, bump manifest.version in manifest.json, then run `node scripts/build-axes.js`.
//
// Plex Media Server resolver, contributed by JP Hastings-Spital (parachord#926).
// Sign-in is Plex's PIN OAuth; servers and libraries come from plex.tv's
// resources API; search/resolve run against a per-library index built in the
// background (window._plexIndex) with a live /hubs/search fallback; playback
// is a direct HTTP(S) stream URL into the app's shared HTML5 audio element
// (capabilities.html5Stream + getStreamUrl: the host never names this
// resolver). Sign-in is on the host's status surface (capabilities.status:
// getStatus, signIn, signOut; #1727), so the phones run it too: the token is
// kept through this.host.saveConfig, and every music library on the account
// is used until the person narrows them in desktop's panel (renderSettings,
// settings.authType 'custom', which holds the library switches and the index;
// the dialog draws the one account row). isConfigured tells the host when the
// card needs attention.
//
// Every request goes through window.electron.plex.fetch, a main-process
// handler scoped to plex.tv, *.plex.direct and the connection hosts saved in
// this plugin's config (main-process/ipc/plex-fetch.js). Renderer fetch is
// blocked by CORS and the general proxy-fetch refuses LAN addresses.
//
// Tracks never carry the server access token: _mapTrack keeps only
// plexServerId / plexRatingKey / plexPartKey, and play()/getStreamUrl()
// resolve the token and connections from the saved config. Tracks are
// persisted into the saved queue and playlists, so a token on the track would
// be written to disk a second time. (Album-art URLs still embed the token:
// Plex thumbs cannot be fetched without one.)
//
// The functions materialize fully isolated (resolver-loader.js uses
// new Function) but are installed as methods of one object, so `this.x` works.
module.exports = {
  // A library, playlist or loved-tracks page passes timeoutProfile: 'long'.
  // Where there's no serverFetch bridge (mobile), this falls back to the
  // plug-in fetch, which fails fast unless the method is on the host's long
  // list; this helper isn't, so a big page would be cut off at 12 s (#1810).
  // Desktop's bridge ignores the option and keeps its own timeoutMs.
  _fetch: async function (url, options) {
    options = options || {};
    if (window.electron && window.electron.plex && window.electron.plex.fetch) {
      var res = await window.electron.plex.fetch(url, options);
      return {
        ok: !!res.ok,
        status: res.status || 0,
        error: res.error || null,
        json: function () {
          return new Promise(function (resolve, reject) {
            try { resolve(JSON.parse(res.text || 'null')); } catch (e) { reject(e); }
          });
        },
        text: function () { return Promise.resolve(res.text || ''); }
      };
    }
    return fetch(url, options);
  },

  // A reachable connection for a server, probed concurrently and cached for
  // five minutes. Callers that arrive during a probe share it. No connection
  // answering is remembered too, for 45 seconds: each probe waits up to 6 s,
  // and every track lookup with the server off used to wait again
  // (parachord#1783). `retry` (looking for servers) and a changed connection
  // list ask at once.
  _baseUrl: async function (server, retry) {
    if (!server) return null;
    // Held locally: a probe that ends after a sign-out (clearIndex) writes to
    // the caches it started with, not the next account's.
    var cache = window._plexBaseCache || (window._plexBaseCache = {});
    var probes = window._plexBaseProbes || (window._plexBaseProbes = {});
    var cached = cache[server.serverId];
    var addresses = (server.connections || []).join(' ');
    if (cached && cached.baseUrl && (Date.now() - cached.ts) < 300000) return cached.baseUrl;
    if (cached && !cached.baseUrl && !retry && cached.addresses === addresses && (Date.now() - cached.ts) < 45000) return null;
    if (probes[server.serverId]) return probes[server.serverId];
    var conns = (server.connections || []).map(function (c) { return String(c).replace(/\/$/, ''); });
    if (!conns.length) return null;
    var self = this;
    var isUp = function (base) {
      return self._fetch(base + '/identity?X-Plex-Token=' + encodeURIComponent(server.accessToken), {
        headers: { 'Accept': 'application/json' },
        timeoutMs: 6000
      }).then(function (r) { return !!(r && r.ok); });
    };
    var running = this._firstReachable(conns, isUp).then(function (base) {
      cache[server.serverId] = { baseUrl: base, addresses: addresses, ts: Date.now() };
      delete probes[server.serverId];
      return base;
    });
    probes[server.serverId] = running;
    return running;
  },

  // The best-ranked connection that answers (conns is in preference order:
  // local before remote, https before http, relay last). A server usually lists
  // addresses that can't be reached from here, such as its LAN address when
  // you're away, so once one connection has answered, better-ranked ones still
  // probing get 300ms rather than their whole timeout.
  _firstReachable: function (conns, isUp) {
    return new Promise(function (resolve) {
      var up = []; // per connection: true, false, or undefined while probing
      var graceTimer = null;
      var bestUp = function () {
        for (var i = 0; i < conns.length; i++) if (up[i]) return conns[i];
        return null;
      };
      var onAnswer = function (index, ok) {
        up[index] = ok;
        for (var i = 0; i < conns.length; i++) {
          if (up[i] === undefined) {
            if (!graceTimer && bestUp()) graceTimer = setTimeout(function () { resolve(bestUp()); }, 300);
            return;
          }
          if (up[i]) break;
        }
        clearTimeout(graceTimer);
        resolve(bestUp());
      };
      conns.forEach(function (base, index) {
        isUp(base).then(function (ok) { onAnswer(index, ok); }, function () { onAnswer(index, false); });
      });
    });
  },

  // Plex metadata → the app's track shape. No token, no connection list on
  // the track (see the header); ISRC normalised and validated at capture so
  // the resolver is the source of truth for it.
  _mapTrack: function (t, server, baseUrl) {
    var partKey = null;
    if (t.Media && t.Media[0] && t.Media[0].Part && t.Media[0].Part[0]) {
      partKey = t.Media[0].Part[0].key;
    }
    var albumArt = t.thumb ? baseUrl + t.thumb + '?X-Plex-Token=' + encodeURIComponent(server.accessToken) : null;
    // Correlation IDs. Plex's `guid` (plex://track/...) is a stable catalogue
    // identifier; the `Guid` array (populated with includeGuids=1) carries
    // MusicBrainz / ISRC external IDs when the library matched via the Plex
    // Music agent. These feed the app's ISRC/MBID enrichment pipeline.
    var mbid = null, isrc = null;
    var guidList = t.Guid || [];
    for (var gi = 0; gi < guidList.length; gi++) {
      var gid = (guidList[gi] && guidList[gi].id) ? String(guidList[gi].id) : '';
      if (gid.indexOf('mbid://') === 0) mbid = gid.slice(7);
      else if (gid.indexOf('isrc://') === 0) isrc = gid.slice(7);
    }
    if (isrc) {
      isrc = String(isrc).trim().toUpperCase();
      if (!/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(isrc)) isrc = null;
    }
    var out = {
      id: 'plex-' + server.serverId + '-' + t.ratingKey,
      title: t.title || '',
      artist: t.grandparentTitle || t.originalTitle || 'Unknown Artist',
      album: t.parentTitle || '',
      duration: Math.floor((t.duration || 0) / 1000),
      sources: ['plex'],
      plexRatingKey: t.ratingKey,
      plexServerId: server.serverId,
      plexServerName: server.serverName,
      plexPartKey: partKey,
      trackNumber: t.index || 0,
      albumArt: albumArt,
      plexGuid: t.guid || null,
      plexAlbumGuid: t.parentGuid || null,
      plexArtistGuid: t.grandparentGuid || null
    };
    if (mbid) { out.mbid = mbid; out.recordingMbid = mbid; }
    if (isrc) out.isrc = isrc;
    return out;
  },

  // Server record (token + connections) for a server id, from the saved
  // library selection first, then from a live discovery.
  _serverFor: async function (serverId, config) {
    if (config && config.libraries) {
      var lib = config.libraries.find(function (l) { return l.serverId === serverId; });
      if (lib) {
        return { serverId: serverId, serverName: lib.serverName, accessToken: lib.accessToken, connections: lib.connections };
      }
    }
    if (config && config.authToken) {
      var disc = await this.discoverLibraries(config);
      var srv = (disc.servers || []).find(function (s) { return s.serverId === serverId; });
      if (srv) return srv;
    }
    return null;
  },

  _indexKey: function (serverId, libKey) { return serverId + '::' + libKey; },

  _allIndexed: function (config) {
    if (!config || !config.libraries || !config.libraries.length) return false;
    if (!window._plexIndex) return false;
    var self = this;
    return config.libraries.every(function (l) {
      var e = window._plexIndex[self._indexKey(l.serverId, l.key)];
      return e && e.status === 'ready';
    });
  },

  // Kick off (idempotent) background index builds for every selected library.
  buildIndex: function (config) {
    if (!config || !config.libraries || !config.libraries.length) return;
    if (!window._plexIndex) window._plexIndex = {};
    var self = this;
    var byServer = {};
    config.libraries.forEach(function (l) {
      if (!byServer[l.serverId]) byServer[l.serverId] = { serverId: l.serverId, serverName: l.serverName, accessToken: l.accessToken, connections: l.connections, libs: [] };
      byServer[l.serverId].libs.push({ key: l.key, title: l.title });
    });
    Object.keys(byServer).forEach(function (sid) {
      var server = byServer[sid];
      server.libs.forEach(function (lib) { self._buildLibraryIndex(server, lib.key, lib.title); });
    });
  },

  // Drop the in-memory index and connection cache (sign-out, or the resolver
  // being unloaded). The next buildIndex starts from scratch.
  clearIndex: function () {
    try { delete window._plexIndex; } catch (e) { window._plexIndex = undefined; }
    try { delete window._plexBaseCache; } catch (e) { window._plexBaseCache = undefined; }
    try { delete window._plexBaseProbes; } catch (e) { window._plexBaseProbes = undefined; }
  },

  _buildLibraryIndex: async function (server, libKey, libTitle) {
    if (!window._plexIndex) window._plexIndex = {};
    var key = this._indexKey(server.serverId, libKey);
    var existing = window._plexIndex[key];
    if (existing && (existing.status === 'building' || (existing.status === 'ready' && (Date.now() - existing.ts) < 3600000))) {
      return; // already building, or fresh within the last hour
    }
    var entry = {
      status: 'building', scanned: 0, total: 0,
      serverId: server.serverId, serverName: server.serverName,
      libraryKey: libKey, libraryTitle: libTitle,
      byMbid: {}, byIsrc: {}, byTitle: {}, ts: Date.now(), error: null
    };
    window._plexIndex[key] = entry;
    var stripFeat = function (s) { return (s || '').replace(/[([]\s*(feat|ft|featuring|with)\b[^)\]]*[)\]]/ig, '').replace(/\s{2,}/g, ' ').trim(); };
    // The title without the label after it ("- 2016 Remaster", "(Live)"), so
    // the index finds a labelled copy by the bare title, as the server's own
    // search does. Which copy plays is the app's choice.
    var unlabelled = function (s) { return s.replace(/(?:\s+[-–—]\s+[^-–—]+|\s*[([][^)\]]*[)\]])\s*$/, ''); };
    var norm = function (s) { return (s || '').toString().toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]/gu, ''); };
    try {
      var base = await this._baseUrl(server);
      if (!base) { entry.status = 'error'; entry.error = 'Server unreachable'; return; }
      var tok = encodeURIComponent(server.accessToken);
      var pageSize = 1000, start = 0;
      while (true) {
        var url = base + '/library/sections/' + libKey + '/all?type=10&includeGuids=1&X-Plex-Container-Start=' + start + '&X-Plex-Container-Size=' + pageSize + '&X-Plex-Token=' + tok;
        var resp = await this._fetch(url, { headers: { 'Accept': 'application/json' }, timeoutMs: 30000, timeoutProfile: 'long' });
        if (!resp.ok) { entry.status = 'error'; entry.error = 'HTTP ' + resp.status; return; }
        var data = await resp.json();
        var c = data.MediaContainer || {};
        var meta = c.Metadata || [];
        entry.total = c.totalSize || c.size || (start + meta.length);
        for (var i = 0; i < meta.length; i++) {
          var trk = this._mapTrack(meta[i], server, base);
          if (trk.mbid) entry.byMbid[trk.mbid] = trk;
          if (trk.isrc) entry.byIsrc[trk.isrc] = trk;
          var tk = {};
          tk[norm(trk.title)] = 1;
          tk[norm(stripFeat(trk.title))] = 1;
          tk[norm(unlabelled(stripFeat(trk.title)))] = 1;
          for (var nk in tk) { if (nk) { (entry.byTitle[nk] = entry.byTitle[nk] || []).push(trk); } }
        }
        entry.scanned += meta.length;
        start += pageSize;
        if (meta.length < pageSize || (entry.total && entry.scanned >= entry.total)) break;
      }
      entry.status = 'ready';
      entry.ts = Date.now();
      console.log('Plex index ready:', libTitle, '—', entry.scanned, 'tracks (' + Object.keys(entry.byMbid).length + ' MBID, ' + Object.keys(entry.byIsrc).length + ' ISRC)');
    } catch (e) {
      entry.status = 'error';
      entry.error = e.message;
      console.error('Plex index build failed for', libTitle, e);
    }
  },

  indexStatus: function (config) {
    var self = this;
    if (!config || !config.libraries) return [];
    return config.libraries.map(function (l) {
      var e = (window._plexIndex || {})[self._indexKey(l.serverId, l.key)];
      return {
        serverName: l.serverName,
        libraryTitle: l.title,
        status: e ? e.status : 'pending',
        scanned: e ? e.scanned : 0,
        total: e ? e.total : 0,
        error: e ? e.error : null
      };
    });
  },

  _indexCandidatesByTitle: function (config, nTitleClean, nTitleFull) {
    var self = this;
    var out = [], seen = {};
    config.libraries.forEach(function (l) {
      var e = (window._plexIndex || {})[self._indexKey(l.serverId, l.key)];
      if (!e || e.status !== 'ready') return;
      [nTitleClean, nTitleFull].forEach(function (k) {
        if (!k) return;
        var arr = e.byTitle[k];
        if (arr) arr.forEach(function (t) { if (!seen[t.id]) { seen[t.id] = 1; out.push(t); } });
      });
    });
    return out;
  },

  _searchIndex: function (config, query) {
    var self = this;
    var norm = function (s) { return (s || '').toString().toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]/gu, ''); };
    var nq = norm(query);
    if (!nq) return [];
    var out = [], seen = {};
    config.libraries.forEach(function (l) {
      var e = (window._plexIndex || {})[self._indexKey(l.serverId, l.key)];
      if (!e || e.status !== 'ready') return;
      // Either way round: a resolve's query ("artist title") contains the
      // title, and a typed search ("cavalcade of indignities") is contained in
      // a longer title ("Cavalcade of Indignities (#2)"). Matching only the
      // first way made a ready index answer typed searches with nothing, while
      // the live search before it was ready found them.
      for (var titleKey in e.byTitle) {
        if (titleKey && titleKey.length >= 3 && (nq.indexOf(titleKey) !== -1 || (nq.length >= 3 && titleKey.indexOf(nq) !== -1))) {
          e.byTitle[titleKey].forEach(function (t) { if (!seen[t.id]) { seen[t.id] = 1; out.push(t); } });
        }
      }
    });
    return out;
  },

  // PIN OAuth: create a PIN, open plex.tv's sign-in in the browser, poll the
  // PIN until it carries an auth token (two minutes), then read the username.
  connect: async function (config) {
    try {
      var clientId = (config && config.clientId);
      if (!clientId) {
        var tmpl = 'xxxxxxxxxxxx4xxxyxxxxxxxxxxxxxxx';
        var out = '';
        for (var i = 0; i < tmpl.length; i++) {
          var ch = tmpl[i];
          if (ch === 'x') out += Math.floor(Math.random() * 16).toString(16);
          else if (ch === 'y') out += (8 + Math.floor(Math.random() * 4)).toString(16);
          else out += ch;
        }
        clientId = 'parachord-' + out;
      }
      var product = 'Parachord';
      var headers = {
        'Accept': 'application/json',
        'X-Plex-Product': product,
        'X-Plex-Version': '1.0.0',
        'X-Plex-Client-Identifier': clientId,
        'X-Plex-Device': 'Parachord',
        'X-Plex-Platform': 'Web'
      };
      var pinResp = await this._fetch('https://plex.tv/api/v2/pins?strong=true', { method: 'POST', headers: headers });
      if (!pinResp.ok) return { success: false, error: 'Could not start Plex sign-in (HTTP ' + pinResp.status + ')' };
      var pin = await pinResp.json();
      var authUrl = 'https://app.plex.tv/auth#?clientID=' + encodeURIComponent(clientId) +
        '&code=' + encodeURIComponent(pin.code) +
        '&context%5Bdevice%5D%5Bproduct%5D=' + encodeURIComponent(product);
      // The browser opens through the host contract (#1561); an older host
      // falls back to the globals it had.
      if (this.host && typeof this.host.openExternal === 'function') {
        await this.host.openExternal(authUrl);
      } else if (window.electron && window.electron.shell && window.electron.shell.openExternal) {
        window.electron.shell.openExternal(authUrl);
      } else {
        window.open(authUrl, '_blank');
      }
      // Five minutes: on a phone the person switches to the browser, maybe
      // signs in to Plex first, and comes back (the phones wait up to ten).
      var deadline = Date.now() + 300000;
      while (Date.now() < deadline) {
        await new Promise(function (r) { setTimeout(r, 2000); });
        var chk = await this._fetch('https://plex.tv/api/v2/pins/' + pin.id, {
          headers: { 'Accept': 'application/json', 'X-Plex-Client-Identifier': clientId }
        });
        if (!chk.ok) continue;
        var pd = await chk.json();
        if (pd && pd.authToken) {
          var username = '';
          try {
            var uResp = await this._fetch('https://plex.tv/api/v2/user', {
              headers: { 'Accept': 'application/json', 'X-Plex-Token': pd.authToken, 'X-Plex-Client-Identifier': clientId }
            });
            if (uResp.ok) {
              var u = await uResp.json();
              username = u.username || u.title || u.friendlyName || u.email || '';
            }
          } catch (e) { /* username is cosmetic */ }
          return { success: true, authToken: pd.authToken, clientId: clientId, username: username };
        }
      }
      return { success: false, error: 'Timed out waiting for Plex sign-in. Please try again.' };
    } catch (e) {
      return { success: false, error: e.message };
    }
  },

  // Every server on the account with its music ("artist" type) libraries.
  // Connections are ordered local first, https preferred, relay last.
  discoverLibraries: async function (config) {
    try {
      if (!config || !config.authToken) return { error: 'Not signed in to Plex', servers: [] };
      var clientId = config.clientId || 'parachord';
      var resResp = await this._fetch('https://plex.tv/api/v2/resources?includeHttps=1&includeRelay=1', {
        headers: { 'Accept': 'application/json', 'X-Plex-Token': config.authToken, 'X-Plex-Client-Identifier': clientId }
      });
      if (!resResp.ok) return { error: 'Could not list Plex servers (HTTP ' + resResp.status + ')', servers: [] };
      var resources = await resResp.json();
      var self = this;
      var serverResources = (resources || []).filter(function (r) {
        return r.provides && r.provides.indexOf('server') !== -1;
      });
      // Probe every server concurrently so discovery is fast even with several.
      var servers = await Promise.all(serverResources.map(async function (r) {
        // Each local connection also gets its plain address
        // (http://<LAN IP>:<port>), as Plex's own apps fall back to it: many
        // home routers drop DNS answers for *.plex.direct names that point at
        // private addresses, and then the secure name never resolves. It ranks
        // after the secure local URI and before anything remote; plex-fetch
        // allows it only because plex.tv reported it in this answer.
        var candidates = (r.connections || []).slice();
        (r.connections || []).forEach(function (c) {
          if (c && c.local && !c.relay && c.address && c.port && /^\d{1,3}(\.\d{1,3}){3}$/.test(String(c.address))) {
            candidates.push({ uri: 'http://' + c.address + ':' + c.port, local: true, protocol: 'http', relay: false, plain: true });
          }
        });
        var seen = {};
        var conns = candidates.sort(function (a, b) {
          var score = function (c) { var s = 0; if (c.local) s -= 2; if (c.protocol === 'https') s -= 1; if (c.plain) s += 0.5; if (c.relay) s += 3; return s; };
          return score(a) - score(b);
        }).map(function (c) { return c.uri; }).filter(function (u) {
          if (!u || seen[u]) return false;
          seen[u] = true;
          return true;
        });
        var server = {
          serverId: r.clientIdentifier,
          serverName: r.name,
          owned: !!r.owned,
          accessToken: r.accessToken,
          connections: conns,
          libraries: [],
          reachable: false
        };
        var base = await self._baseUrl(server, true);
        if (base) {
          server.reachable = true;
          try {
            var secResp = await self._fetch(base + '/library/sections?X-Plex-Token=' + encodeURIComponent(server.accessToken), {
              headers: { 'Accept': 'application/json' }
            });
            if (secResp.ok) {
              var secData = await secResp.json();
              var dirs = (secData.MediaContainer && secData.MediaContainer.Directory) || [];
              for (var j = 0; j < dirs.length; j++) {
                if (dirs[j].type === 'artist') {
                  // The library's folder tells apart two libraries with the
                  // same name (two "Music" libraries on one server).
                  const loc = Array.isArray(dirs[j].Location) && dirs[j].Location[0] && dirs[j].Location[0].path;
                  server.libraries.push({ key: String(dirs[j].key), title: dirs[j].title, folder: loc ? String(loc).split(/[\\/]/).filter(Boolean).pop() || null : null });
                }
              }
            }
          } catch (e) { /* reachable but section listing failed */ }
        }
        return server;
      }));
      return { servers: servers };
    } catch (e) {
      return { error: e.message, servers: [] };
    }
  },

  // Nothing found is an empty list only when every server answered: the app
  // saves an empty answer as "not on Plex", so a server that couldn't be asked
  // fails the search instead, unless another one found something.
  search: async function (query, config) {
    var libs = (config && config.libraries) || [];
    if (!libs.length) return [];
    var self = this;
    // First use kicks off the background index (idempotent); the live search
    // below answers until it is ready. No host-side warm-up needed.
    try { this.buildIndex(config); } catch (e) { /* best-effort */ }
    // Fast path: serve from the local index when every library is ready.
    if (this._allIndexed(config)) {
      var idxResults = this._searchIndex(config, query);
      if (idxResults.length > 0) {
        var withId = idxResults.filter(function (r) { return r.mbid || r.isrc; }).length;
        console.log('Found ' + idxResults.length + ' Plex result(s) [indexed] — ' + withId + ' with MusicBrainz/ISRC');
      }
      return idxResults;
    }
    var byServer = {};
    for (var i = 0; i < libs.length; i++) {
      var l = libs[i];
      if (!byServer[l.serverId]) {
        byServer[l.serverId] = { serverId: l.serverId, serverName: l.serverName, accessToken: l.accessToken, connections: l.connections, keys: {} };
      }
      byServer[l.serverId].keys[String(l.key)] = true;
    }
    var ids = Object.keys(byServer);
    var results = [];
    var failure = null;
    for (var s = 0; s < ids.length; s++) {
      var server = byServer[ids[s]];
      var base = await self._baseUrl(server);
      if (!base) {
        failure = failure || new Error('Plex search failed: ' + (server.serverName || 'a server') + ' could not be reached');
        continue;
      }
      var status = 0;
      try {
        var url = base + '/hubs/search?query=' + encodeURIComponent(query) + '&limit=50&includeGuids=1&X-Plex-Token=' + encodeURIComponent(server.accessToken);
        var resp = await self._fetch(url, { headers: { 'Accept': 'application/json' } });
        status = resp.status;
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        var data = await resp.json();
        var container = data.MediaContainer;
        if (!container || !container.Hub) continue;
        for (var h = 0; h < container.Hub.length; h++) {
          var hub = container.Hub[h];
          if (hub.type !== 'track' || !hub.Metadata) continue;
          for (var m = 0; m < hub.Metadata.length; m++) {
            var t = hub.Metadata[m];
            if (t.librarySectionID != null && !server.keys[String(t.librarySectionID)]) continue;
            results.push(self._mapTrack(t, server, base));
          }
        }
      } catch (e) {
        console.error('Plex search error on', server.serverName, e);
        failure = failure || new Error('Plex search failed: ' + (server.serverName || 'a server') + (status ? ' answered HTTP ' + status : ' did not answer'));
        // No answer at all: the address may be gone (the laptop left home), so
        // the next call looks for one that works rather than waiting on it.
        var kept = window._plexBaseCache && window._plexBaseCache[server.serverId];
        if (!status && kept && kept.baseUrl === base) kept.ts = 0;
      }
    }
    if (!results.length && failure) throw failure;
    if (results.length > 0) {
      var withMb = results.filter(function (r) { return r.mbid || r.isrc; }).length;
      var withGuid = results.filter(function (r) { return r.plexGuid; }).length;
      console.log('Found ' + results.length + ' Plex result(s) — ' + withMb + ' with MusicBrainz/ISRC, ' + withGuid + ' with Plex guid');
    }
    return results;
  },

  // The server's results, unfiltered: which one is the track is the app's
  // choice (parachord#1258 step 2), made by the shared matcher in
  // sync-providers/resolve-answer.js and track-match.js, which can use the
  // album and the ids (MBID, ISRC) each row carries.
  //
  // What stays here is how to ask. Plex's search matches titles and names, and
  // the full credit list or a "(feat. ...)" suffix matches nothing, so both are
  // left out of the question.
  resolve: async function (artist, track, album, config) {
    if (!config || !config.libraries || !config.libraries.length || !track) return [];
    var self = this;
    try { this.buildIndex(config); } catch (e) { /* best-effort */ }

    var cleanTitle = (track || '')
      .replace(/[([]\s*(feat|ft|featuring|with)\b[^)\]]*[)\]]/ig, '')
      .replace(/\s*[-–—]\s*(feat|ft|featuring)\b.*$/ig, '')
      .replace(/\s+(feat|ft|featuring)\.?\s.*$/ig, '')
      .replace(/\s{2,}/g, ' ')
      .trim();

    // When every selected library is fully indexed, answer from memory: every
    // copy of that title, whoever it is by.
    if (this._allIndexed(config)) {
      var norm = function (s) {
        return (s || '').toString().toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]/gu, '');
      };
      return this._indexCandidatesByTitle(config, norm(cleanTitle), norm(track));
    }

    // Until then, ask the server by title and by artist + title: a search is
    // capped at 50 rows, so a common title alone can miss the artist.
    var primaryArtist = (artist || '').split(/\s*[,;&/]\s*|\s+(?:feat|ft|featuring|with|x|vs)\.?\s+/i).find(Boolean) || '';
    var asked = {}, found = {};
    var queries = [cleanTitle, (primaryArtist + ' ' + cleanTitle).trim(), track.trim()].filter(function (q) {
      var k = q.toLowerCase();
      if (!q || asked[k]) return false;
      return (asked[k] = true);
    });
    var failure = null;
    var lists = await Promise.all(queries.map(function (q) {
      return self.search(q, config).catch(function (e) { failure = failure || e; return []; });
    }));
    var results = [].concat.apply([], lists).filter(function (r) {
      if (found[r.id]) return false;
      return (found[r.id] = true);
    });
    if (!results.length && failure) throw failure;
    return results;
  },

  // Stream URL for a track: the server's token and connections come from the
  // saved config (never from the track). Null when the server is unreachable.
  getStreamUrl: async function (track, config) {
    if (!track || !track.plexPartKey || !track.plexServerId) { console.error('Plex: no stream key for track'); return null; }
    var server = await this._serverFor(track.plexServerId, config);
    if (!server || !server.accessToken) { console.error('Plex: server', track.plexServerName || track.plexServerId, 'is not in the saved library selection'); return null; }
    var base = await this._baseUrl(server);
    if (!base) { console.error('Plex: no reachable connection for', track.plexServerName || track.plexServerId); return null; }
    return base + track.plexPartKey + '?X-Plex-Token=' + encodeURIComponent(server.accessToken);
  },

  // Resolver play contract: the app streams the returned URL through its
  // shared HTML5 audio element.
  play: async function (track, config) {
    var streamUrl = await this.getStreamUrl(track, config);
    if (!streamUrl) return false;
    console.log('Plex streaming:', track.title, 'by', track.artist);
    return { type: 'local', url: streamUrl };
  },

  // app.plex.tv share links carry the server id and a metadata key. Album and
  // track links share the same key shape, so this fetches the metadata first;
  // an album key is answered through lookupAlbum (the result then carries
  // `tracks`, which the URL-import path treats as an album).
  lookupUrl: async function (url, config) {
    try {
      var serverId = null;
      var sm = url.match(/\/server\/([0-9a-f]+)/i);
      if (sm) serverId = sm[1];
      var keyMatch = url.match(/key=([^&]+)/);
      if (!keyMatch) { console.log('Could not extract key from Plex URL'); return null; }
      var metadataKey = decodeURIComponent(keyMatch[1]);
      var server = serverId ? await this._serverFor(serverId, config) : null;
      if (!server && config && config.libraries && config.libraries.length) {
        var l0 = config.libraries[0];
        server = { serverId: l0.serverId, serverName: l0.serverName, accessToken: l0.accessToken, connections: l0.connections };
      }
      if (!server) return null;
      var base = await this._baseUrl(server);
      if (!base) return null;
      var resp = await this._fetch(base + metadataKey + '?includeGuids=1&X-Plex-Token=' + encodeURIComponent(server.accessToken), { headers: { 'Accept': 'application/json' } });
      if (!resp.ok) { console.error('Plex metadata lookup failed:', resp.status); return null; }
      var data = await resp.json();
      var c = data.MediaContainer;
      if (!c || !c.Metadata || !c.Metadata[0]) return null;
      var t = c.Metadata[0];
      if (t.type === 'album') return this.lookupAlbum(url, config);
      if (t.type !== 'track') return null;
      return this._mapTrack(t, server, base);
    } catch (e) {
      console.error('Plex URL lookup error:', e);
      return null;
    }
  },

  lookupAlbum: async function (url, config) {
    try {
      var serverId = null;
      var sm = url.match(/\/server\/([0-9a-f]+)/i);
      if (sm) serverId = sm[1];
      var keyMatch = url.match(/key=([^&]+)/);
      if (!keyMatch) return null;
      var metadataKey = decodeURIComponent(keyMatch[1]);
      var server = serverId ? await this._serverFor(serverId, config) : null;
      if (!server && config && config.libraries && config.libraries.length) {
        var l0 = config.libraries[0];
        server = { serverId: l0.serverId, serverName: l0.serverName, accessToken: l0.accessToken, connections: l0.connections };
      }
      if (!server) return null;
      var base = await this._baseUrl(server);
      if (!base) return null;
      var tok = encodeURIComponent(server.accessToken);
      var aResp = await this._fetch(base + metadataKey + '?includeGuids=1&X-Plex-Token=' + tok, { headers: { 'Accept': 'application/json' } });
      if (!aResp.ok) return null;
      var aData = await aResp.json();
      var ac = aData.MediaContainer;
      if (!ac || !ac.Metadata || !ac.Metadata[0]) return null;
      var album = ac.Metadata[0];
      if (album.type !== 'album') return null;
      var cResp = await this._fetch(base + metadataKey + '/children?includeGuids=1&X-Plex-Token=' + tok, { headers: { 'Accept': 'application/json' } });
      if (!cResp.ok) return null;
      var cData = await cResp.json();
      var cc = cData.MediaContainer;
      var albumArt = album.thumb ? base + album.thumb + '?X-Plex-Token=' + tok : null;
      var tracks = [];
      if (cc && cc.Metadata) {
        for (var i = 0; i < cc.Metadata.length; i++) {
          var mt = this._mapTrack(cc.Metadata[i], server, base);
          if (!mt.album) mt.album = album.title || '';
          if (!mt.albumArt) mt.albumArt = albumArt;
          mt.artist = cc.Metadata[i].grandparentTitle || album.parentTitle || mt.artist;
          tracks.push(mt);
        }
      }
      tracks.sort(function (a, b) { return (a.trackNumber || 0) - (b.trackNumber || 0); });
      return {
        id: 'plex-album-' + album.ratingKey,
        name: album.title || '',
        title: album.title || '',
        artist: album.parentTitle || 'Unknown Artist',
        albumArt: albumArt,
        releaseDate: album.originallyAvailableAt || '',
        trackCount: tracks.length,
        tracks: tracks,
        url: url
      };
    } catch (e) {
      console.error('Plex album lookup error:', e);
      return null;
    }
  },

  lookupPlaylist: async function (url, config) {
    try {
      var serverId = null;
      var sm = url.match(/\/server\/([0-9a-f]+)/i);
      if (sm) serverId = sm[1];
      var playlistId = null;
      var keyMatch = url.match(/key=([^&]+)/);
      if (keyMatch) {
        var mk = decodeURIComponent(keyMatch[1]);
        var im = mk.match(/\/playlists\/(\d+)/);
        if (im) playlistId = im[1];
      }
      if (!playlistId) {
        var pm = url.match(/\/playlists\/(\d+)/);
        if (pm) playlistId = pm[1];
      }
      if (!playlistId) return null;
      var server = serverId ? await this._serverFor(serverId, config) : null;
      if (!server && config && config.libraries && config.libraries.length) {
        var l0 = config.libraries[0];
        server = { serverId: l0.serverId, serverName: l0.serverName, accessToken: l0.accessToken, connections: l0.connections };
      }
      if (!server) throw new Error('Plex playlist failed: that server isn’t one you’ve chosen');
      var base = await this._baseUrl(server);
      if (!base) throw new Error('Plex playlist failed: ' + (server.serverName || 'the server') + ' could not be reached');
      var tok = encodeURIComponent(server.accessToken);
      // Gone for good (404): the host turns a kept-updated copy into a
      // snapshot. Any other failure throws too, so a refresh keeps the tracks.
      var failed = function (what, status) {
        var err = new Error('Plex playlist ' + what + ' failed: HTTP ' + status);
        if (status === 404) err.reason = 'not-found';
        return err;
      };
      var pResp = await this._fetch(base + '/playlists/' + playlistId + '?X-Plex-Token=' + tok, { headers: { 'Accept': 'application/json' }, timeoutProfile: 'long' });
      if (!pResp.ok) throw failed('fetch', pResp.status);
      var pData = await pResp.json();
      var pc = pData.MediaContainer;
      if (!pc || !pc.Metadata || !pc.Metadata[0]) { var gone = new Error('Plex playlist failed: not found'); gone.reason = 'not-found'; throw gone; }
      var playlist = pc.Metadata[0];
      var iResp = await this._fetch(base + '/playlists/' + playlistId + '/items?includeGuids=1&X-Plex-Token=' + tok, { headers: { 'Accept': 'application/json' }, timeoutProfile: 'long' });
      if (!iResp.ok) throw failed('items fetch', iResp.status);
      var iData = await iResp.json();
      var ic = iData.MediaContainer;
      var tracks = [];
      if (ic && ic.Metadata) {
        for (var i = 0; i < ic.Metadata.length; i++) {
          if (ic.Metadata[i].type !== 'track') continue;
          tracks.push(this._mapTrack(ic.Metadata[i], server, base));
        }
      }
      console.log('Plex playlist loaded:', playlist.title, '(' + tracks.length + ' tracks)');
      return {
        id: 'plex-playlist-' + playlistId,
        name: playlist.title || '',
        owner: '',
        // No cover: a playlist record never carries a credential-bearing
        // URL. The playlist shows its tracks' covers instead.
        albumArt: null,
        trackCount: tracks.length,
        tracks: tracks,
        url: url
      };
    } catch (e) {
      console.error('Plex playlist lookup error:', e && e.message ? e.message : e);
      throw e;
    }
  },

  // Your playlists on your servers (Parachord/parachord#1515 step 4), for
  // the plug-in's settings to import: every music playlist on each server a
  // chosen library is on, smart ones included. Each `url` is an app.plex.tv
  // link lookupPlaylist reads, so an import is a link import (kept updated or
  // a snapshot). Throws when a server can't be read.
  getPlaylists: async function (config) {
    if (!this.isConfigured(config)) throw new Error('Not connected to Plex');
    var seen = {};
    var out = [];
    for (var i = 0; i < config.libraries.length; i++) {
      var lib = config.libraries[i];
      if (!lib || !lib.serverId || seen[lib.serverId]) continue;
      seen[lib.serverId] = true;
      var server = { serverId: lib.serverId, serverName: lib.serverName, accessToken: lib.accessToken, connections: lib.connections };
      var base = await this._baseUrl(server);
      if (!base) throw new Error('Plex playlists failed: ' + (lib.serverName || 'a server') + ' could not be reached');
      var resp = await this._fetch(base + '/playlists?playlistType=audio&X-Plex-Token=' + encodeURIComponent(server.accessToken), { headers: { 'Accept': 'application/json' }, timeoutProfile: 'long' });
      if (!resp.ok) throw new Error('Plex playlists failed: HTTP ' + resp.status);
      var data = await resp.json();
      var rows = (data && data.MediaContainer && data.MediaContainer.Metadata) || [];
      for (var j = 0; j < rows.length; j++) {
        var p = rows[j];
        if (!p || !p.ratingKey || !p.title) continue;
        out.push({
          id: 'plex-playlist-' + p.ratingKey,
          title: p.title,
          trackCount: typeof p.leafCount === 'number' ? p.leafCount : null,
          url: 'https://app.plex.tv/desktop/#!/server/' + lib.serverId + '/playlist?key=' + encodeURIComponent('/playlists/' + p.ratingKey),
        });
      }
    }
    return out;
  },

  // Your library in the Collection (Parachord/parachord#1515): shown, never
  // saved. One page at a time over every chosen library, the walk the search
  // index already does (/library/sections/<key>/all?type=10). `cursor` is
  // "<library index>:<start>"; `since` (seconds) asks only what was added or
  // changed since then (Plex's updatedAt filter; a server that refuses it is
  // asked for everything, which the host merges by id). Each item carries its
  // source as search returns it, minus the art (that URL holds the token).
  getLibrary: async function (config, args) {
    if (!this.isConfigured(config)) throw new Error('Not connected to Plex');
    var opts = args || {};
    var libs = config.libraries;
    var parts = String(opts.cursor || '0:0').split(':');
    var li = Math.max(0, parseInt(parts[0], 10) || 0);
    var start = Math.max(0, parseInt(parts[1], 10) || 0);
    if (li >= libs.length) return { items: [], next: null };
    var lib = libs[li];
    var server = { serverId: lib.serverId, serverName: lib.serverName, accessToken: lib.accessToken, connections: lib.connections };
    var base = await this._baseUrl(server);
    if (!base) throw new Error('Plex library failed: ' + (lib.serverName || 'a server') + ' could not be reached');
    var pageSize = 1000;
    var self = this;
    var ask = function (withSince) {
      return self._fetch(base + '/library/sections/' + encodeURIComponent(lib.key) + '/all?type=10&includeGuids=1' +
        (withSince ? '&updatedAt%3E%3E=' + Math.floor(opts.since) : '') +
        '&X-Plex-Container-Start=' + start + '&X-Plex-Container-Size=' + pageSize +
        '&X-Plex-Token=' + encodeURIComponent(server.accessToken), { headers: { 'Accept': 'application/json' }, timeoutMs: 30000, timeoutProfile: 'long' });
    };
    var hasSince = Number.isFinite(opts.since) && opts.since > 0;
    var resp = await ask(hasSince);
    if (!resp.ok && hasSince && resp.status === 400) resp = await ask(false);
    if (!resp.ok) throw new Error('Plex library failed: HTTP ' + resp.status);
    var data = await resp.json();
    var c = (data && data.MediaContainer) || {};
    var rows = c.Metadata || [];
    var items = [];
    for (var i = 0; i < rows.length; i++) {
      var t = rows[i];
      if (!t || !t.ratingKey) continue;
      var source = this._mapTrack(t, server, base);
      delete source.albumArt;
      items.push({
        title: source.title,
        artist: t.originalTitle || t.grandparentTitle || source.artist,
        album: source.album,
        albumArtist: t.grandparentTitle || source.artist,
        trackNumber: t.index || 0,
        discNumber: t.parentIndex || 1,
        duration: source.duration,
        year: t.parentYear || t.year || null,
        addedAt: typeof t.addedAt === 'number' ? t.addedAt : null,
        source: source
      });
    }
    var total = c.totalSize || 0;
    var more = rows.length >= pageSize && (!total || start + rows.length < total);
    var next = more ? li + ':' + (start + rows.length) : (li + 1 < libs.length ? (li + 1) + ':0' : null);
    return { items: items, next: next };
  },

  // The host asks this before flagging the resolver as "needs configuration".
  isConfigured: function (config) {
    return !!(config && config.authToken && config.libraries && config.libraries.length);
  },

  // Every music library on the servers discoverLibraries found, in the shape
  // the saved settings keep: each carries its server's token and connection
  // list, which getStreamUrl streams with and the host's plex-fetch policy
  // allowlists (a LAN server is reachable only once it's saved here).
  // `chosen`, a Set of "serverId:key", narrows it; none means all of them.
  _savedLibraries: function (servers, chosen) {
    var out = [];
    (servers || []).forEach(function (srv) {
      (srv.libraries || []).forEach(function (lib) {
        if (chosen && !chosen.has(srv.serverId + ':' + lib.key)) return;
        out.push({
          serverId: srv.serverId, serverName: srv.serverName,
          accessToken: srv.accessToken, connections: srv.connections,
          key: lib.key, title: lib.title
        });
      });
    });
    return out;
  },

  // Sign-in on the host's status surface (capabilities.status, #1727), so the
  // phones can run it as well as desktop: the settings dialog draws one
  // account row from getStatus and calls signIn / signOut. The token is kept
  // in the plug-in's own settings through this.host.saveConfig.
  getStatus: async function (config) {
    // The saved settings from the host, read fresh: desktop's loader passes
    // resolver.config, which it never fills (config goes to each call), so
    // the argument alone said "Not signed in" while the panel showed the
    // account. An older host without the contract: the argument.
    var c = (this.host && typeof this.host.getConfig === 'function' ? await this.host.getConfig() : null) || config || {};
    var signedIn = !!c.authToken;
    var n = (c.libraries || []).length;
    return {
      signedIn: signedIn,
      statusLabel: signedIn ? ('Signed in' + (c.username ? ' as ' + c.username : '')) : 'Not signed in',
      statusMessage: !signedIn
        ? 'Sign in with your Plex account to search and play your servers.'
        : n
          ? ('Using ' + n + ' music ' + (n === 1 ? 'library' : 'libraries') + '.')
          : 'No music libraries found. Check that your Plex Media Server is on, then sign in again.'
    };
  },

  // Plex's PIN sign-in (connect), then every music library on the account
  // when none were chosen: the phones have no picker, and desktop's panel
  // can narrow the list afterwards. The token is saved before the libraries
  // are listed, so a server that's off doesn't lose the sign-in.
  signIn: async function () {
    var host = this.host;
    if (!host || typeof host.saveConfig !== 'function' || typeof host.getConfig !== 'function') {
      return { success: false, error: 'Update Parachord to sign in to Plex here.' };
    }
    var saved = (await host.getConfig()) || {};
    var res = await this.connect({ clientId: saved.clientId });
    if (!res || !res.success) {
      console.error('Plex sign-in failed:', res && res.error);
      return { success: false, error: 'Plex sign-in didn\u2019t finish. Approve Parachord on the Plex page in your browser, then try again.' };
    }
    var account = { authToken: res.authToken, clientId: res.clientId, username: res.username || null };
    await host.saveConfig(account);
    if (!(saved.libraries && saved.libraries.length)) {
      var disc = await this.discoverLibraries(account);
      var libraries = this._savedLibraries((disc && disc.servers) || []);
      if (libraries.length) {
        await host.saveConfig({ libraries: libraries });
        try { this.buildIndex(Object.assign({}, account, { libraries: libraries })); } catch (e) { /* best-effort */ }
      }
    }
    return { success: true };
  },

  // Forgets the account and its libraries; the device id (clientId) stays.
  signOut: async function () {
    var host = this.host;
    if (!host || typeof host.saveConfig !== 'function') {
      return { success: false, error: 'Update Parachord to sign out of Plex here.' };
    }
    await host.saveConfig({ authToken: null, username: null, libraries: null });
    this.clearIndex();
    return { success: true };
  },

  // Loves (Parachord/parachord#1559 step 7): Plex has no like of its own.
  // Plexamp's like is a 5-star rating, stored as userRating 10 on Plex's
  // 0-10 scale, so a heart in Parachord rates the track 10 when "Push likes
  // to Plex" is on, and Import adds your 5-star tracks to the Collection,
  // each playable from your server. A love is a like, so the heart raises
  // whatever rating the track had; Parachord never lowers or clears one.
  // The write is PUT /:/rate (python-plexapi's rate(); Plex doesn't document
  // it). The manifest's `loves` field says the track is identified by its
  // ratingKey on its server (needs: 'serviceId'), so the host finds it
  // first: the track arrives with its source here in track.sources.plex.
  // Built without a live server (2026-11-28): see the list's filter below.
  loveTrack: async function (track, config) {
    var pluginId = this.id || 'plex';
    var sources = track && track.sources && typeof track.sources === 'object' && !Array.isArray(track.sources) ? track.sources : null;
    var source = sources ? sources[pluginId] : null;
    var ratingKey = source && source.plexRatingKey;
    var serverId = source && source.plexServerId;
    if (!ratingKey || !serverId) return { ok: false, reason: 'no-match' };
    var server = await this._serverFor(serverId, config);
    if (!server) return { ok: false, reason: 'no-match' };
    var base = await this._baseUrl(server);
    if (!base) throw new Error('Plex like failed: ' + (server.serverName || 'the server') + ' could not be reached');
    var url = base + '/:/rate?key=' + encodeURIComponent(ratingKey) + '&identifier=com.plexapp.plugins.library&rating=10' +
      '&X-Plex-Token=' + encodeURIComponent(server.accessToken);
    var resp = await this._fetch(url, { method: 'PUT', headers: { 'Accept': 'application/json' } });
    if (!resp || !resp.ok) throw new Error('Plex like failed: HTTP ' + (resp ? resp.status : 0));
    return { ok: true, ref: String(ratingKey) };
  },

  // Your 5-star tracks in the chosen libraries, newest rating first
  // (lastRatedAt), in one page: each carries its source on its server, built
  // like a search result without the album art (its URL bakes in the token).
  // The server is asked for tracks rated above 9 (Plex's `>>=` filter); every
  // row is checked again here, and a server that refuses the filter is asked
  // without it, so the list is 5-star tracks only either way. `account`
  // isn't needed: each server answers for the signed-in user.
  getLovedPage: async function (args, config) {
    if (!this.isConfigured(config)) throw new Error('Not connected to Plex');
    var self = this;
    var byId = {};
    var items = [];
    var pageSize = 1000;
    var listUrl = function (base, libKey, start, filtered) {
      return base + '/library/sections/' + encodeURIComponent(libKey) + '/all?type=10&includeGuids=1' +
        (filtered ? '&userRating%3E%3E=9' : '') +
        '&X-Plex-Container-Start=' + start + '&X-Plex-Container-Size=' + pageSize;
    };
    for (var li = 0; li < config.libraries.length; li++) {
      var lib = config.libraries[li];
      var server = { serverId: lib.serverId, serverName: lib.serverName, accessToken: lib.accessToken, connections: lib.connections };
      var base = await self._baseUrl(server);
      if (!base) throw new Error('Plex liked tracks failed: ' + (lib.serverName || 'a server') + ' could not be reached');
      var tok = '&X-Plex-Token=' + encodeURIComponent(server.accessToken);
      var filtered = true;
      var start = 0;
      for (;;) {
        var resp = await self._fetch(listUrl(base, lib.key, start, filtered) + tok, { headers: { 'Accept': 'application/json' }, timeoutMs: 30000, timeoutProfile: 'long' });
        if (!resp.ok && filtered && start === 0 && resp.status === 400) {
          filtered = false;
          continue;
        }
        if (!resp.ok) throw new Error('Plex liked tracks failed: HTTP ' + resp.status);
        var data = await resp.json();
        var c = (data && data.MediaContainer) || {};
        var rows = c.Metadata || [];
        for (var i = 0; i < rows.length; i++) {
          var t = rows[i];
          if (!t || !t.ratingKey || !(Number(t.userRating) >= 10)) continue;
          var mapped = self._mapTrack(t, server, base);
          if (byId[mapped.id]) continue;
          byId[mapped.id] = true;
          mapped.albumArt = null;
          var item = {
            artist: mapped.artist,
            title: mapped.title,
            album: mapped.album,
            lovedAt: typeof t.lastRatedAt === 'number' && t.lastRatedAt > 0 ? t.lastRatedAt : null,
            source: mapped
          };
          if (mapped.mbid) item.mbid = mapped.mbid;
          items.push(item);
        }
        start += rows.length;
        var total = c.totalSize || 0;
        if (rows.length < pageSize || (total && start >= total)) break;
      }
    }
    items.sort(function (a, b) { return (b.lovedAt || 0) - (a.lovedAt || 0); });
    return { items: items, total: items.length, returned: items.length, next: null };
  },

  // Settings panel. The host renders this through PluginSettingsPanel when
  // settings.authType is 'custom'. `ctx` carries React (hooks are fine: this
  // runs inside a real component, so call them unconditionally), the saved
  // config, and saveConfig / clearConfig / setActive so the plugin never
  // touches host state directly. Sign in with a PIN, discover every server on
  // the account, pick music libraries (auto-saved), watch the index build.
  renderSettings: function (ctx) {
    const React = ctx.React;
    const h = React.createElement;
    const self = this;
    const saved = ctx.config || {};
    const account = saved.authToken
      ? { authToken: saved.authToken, clientId: saved.clientId, username: saved.username }
      : null;
    const connected = !!account;
    const libId = function (serverId, key) { return serverId + ':' + key; };
    const savedLibIds = (saved.libraries || []).map(function (l) { return libId(l.serverId, l.key); });
    const savedKey = savedLibIds.slice().sort().join('|');

    const s3 = React.useState(false); const discovering = s3[0], setDiscovering = s3[1];
    const s4 = React.useState([]); const servers = s4[0], setServers = s4[1];
    const s5 = React.useState(function () { return new Set(savedLibIds); }); const selected = s5[0], setSelected = s5[1];
    const s6 = React.useState(null); const error = s6[0], setError = s6[1];
    const s7 = React.useState([]); const indexStatus = s7[0], setIndexStatus = s7[1];

    // The chosen libraries, saved with their servers' tokens and connections
    // (_savedLibraries).
    const persistSelection = async function (selectedSet, acct, serversArg) {
      const a = acct || account || {};
      const libraries = self._savedLibraries(serversArg || servers, selectedSet);
      const config = { authToken: a.authToken, clientId: a.clientId, username: a.username, libraries: libraries };
      await ctx.saveConfig(config);
      try { self.buildIndex(config); } catch (e) { /* best-effort */ }
      if (libraries.length > 0 && !ctx.isActive) ctx.setActive(true);
    };

    const loadLibraries = async function (acct) {
      setDiscovering(true);
      setError(null);
      try {
        const disc = await self.discoverLibraries(acct);
        if (disc && disc.error) setError('Parachord couldn\u2019t list your Plex servers. Check your connection, then try again.');
        const found = (disc && disc.servers) || [];
        setServers(found);
        const next = savedLibIds.length
          ? new Set(savedLibIds)
          : new Set([].concat.apply([], found.map(function (srv) {
              return srv.libraries.map(function (l) { return libId(srv.serverId, l.key); });
            })));
        setSelected(next);
        // Auto-save the initial selection (all libraries on a fresh connect) so
        // it persists without a Save button. No-op when it already matches.
        if (Array.from(next).sort().join('|') !== savedKey) await persistSelection(next, acct, found);
      } catch (e) {
        console.error('Plex library discovery failed:', e);
        setError('Parachord couldn\u2019t list your Plex servers. Check your connection, then try again.');
      } finally {
        setDiscovering(false);
      }
    };

    const toggleLibrary = function (serverId, key) {
      const id = libId(serverId, key);
      const next = new Set(selected);
      if (next.has(id)) next.delete(id); else next.add(id);
      setSelected(next);
      persistSelection(next);
    };

    // Load libraries the moment the panel opens while signed in.
    React.useEffect(function () {
      if (connected && servers.length === 0 && !discovering) loadLibraries(account);
    }, [connected]);

    // Poll the background index while the panel is open. The build itself
    // lives on `window`, so it keeps running after the panel is gone.
    React.useEffect(function () {
      if (!saved.libraries || !saved.libraries.length) { setIndexStatus([]); return undefined; }
      try { self.buildIndex(saved); } catch (e) { /* best-effort */ }
      const tick = function () { try { setIndexStatus(self.indexStatus(saved) || []); } catch (e) { /* ignore */ } };
      tick();
      const id = setInterval(tick, 1000);
      return function () { clearInterval(id); };
    }, [savedKey]);

    // Drawn only with the host's shared parts (ctx.components), so this panel
    // looks and behaves like every other plug-in's settings: setting rows
    // with switches, the progress bar, the empty and error states. The
    // account row isn't here: the settings dialog draws it from getStatus,
    // with signIn / signOut, so there's one (#1727). Signed out, there's
    // nothing to choose yet.
    const C = ctx.components || {};
    const SettingRow = C.SettingRow, NestedSettings = C.NestedSettings;
    const Switch = C.Switch, Button = C.Button, ProgressBar = C.ProgressBar;
    const EmptyState = C.EmptyState, ErrorState = C.ErrorState;
    if (!SettingRow || !Switch || !Button) return null; // a host without the parts
    if (!connected) return null;

    const libraryRows = [];
    servers.forEach(function (srv) {
      srv.libraries.forEach(function (lib) {
        // Two libraries with one name (two "Music" libraries) are told apart
        // by their folder.
        const sameName = srv.libraries.filter(function (o) { return o.title === lib.title; }).length > 1;
        libraryRows.push(h(SettingRow, {
          key: srv.serverId + ':' + lib.key,
          label: lib.title,
          hint: srv.serverName + (srv.owned ? '' : ' (shared with you)') + (sameName && lib.folder ? ' \u00b7 ' + lib.folder : ''),
        }, h(Switch, {
          size: 'sm',
          checked: selected.has(libId(srv.serverId, lib.key)),
          onToggle: function () { toggleLibrary(srv.serverId, lib.key); },
          'aria-label': 'Use ' + lib.title + ' on ' + srv.serverName,
        })));
      });
    });

    const indexRows = indexStatus.map(function (st, i) {
      const ready = st.status === 'ready';
      const hint = ready ? ('Indexed ' + (st.scanned || 0).toLocaleString() + ' tracks')
        : st.status === 'error' ? 'Couldn\u2019t scan this library. Try Refresh.'
          : st.status === 'building' ? ('Scanning ' + (st.scanned || 0).toLocaleString() + (st.total ? ' of ' + st.total.toLocaleString() : '') + '\u2026')
            : 'Waiting to scan\u2026';
      return h(SettingRow, {
        key: (st.serverName || '') + ':' + (st.libraryTitle || '') + ':' + i,
        label: (st.libraryTitle || 'Library') + ' search index',
        hint: hint,
      }, ready || !ProgressBar ? h('span', null) : h(ProgressBar, {
        value: st.scanned || 0, max: st.total || 0, color: 'var(--accent-fill)', label: 'Scanning ' + (st.libraryTitle || 'library'),
        style: { width: '96px' },
      }));
    });

    const anyLibraries = libraryRows.length > 0;
    return h('div', { style: { padding: '16px 0', borderTop: '1px solid var(--border-subtle)' } },
      error && ErrorState && h(ErrorState, {
        compact: true, align: 'start', title: 'Couldn\u2019t reach Plex', body: error,
        onRetry: function () { loadLibraries(account); },
      }),
      NestedSettings && h(NestedSettings, { style: { marginTop: error ? '12px' : 0 } },
        h(SettingRow, {
          label: 'Music libraries',
          hint: discovering ? 'Looking for your servers and libraries\u2026' : 'Choose which to search and play',
        }, h(Button, { variant: 'secondary', size: 'sm', busy: discovering, disabled: discovering, onClick: function () { loadLibraries(account); } }, 'Refresh')),
        !discovering && !anyLibraries && !error && EmptyState && h(EmptyState, {
          compact: true, align: 'start', icon: null,
          title: servers.length ? 'No music libraries yet' : 'No Plex servers found',
          body: servers.length
            ? 'Add a Music library in Plex, or check that the server is on and reachable, then Refresh.'
            : 'Check that your Plex Media Server is running and signed in to this account, then Refresh.',
        }),
        libraryRows,
        indexRows
      )
    );
  },

  init: async function (config) {
    if (!config || !config.libraries || !config.libraries.length) {
      console.log('Plex: awaiting sign-in and library selection');
      return;
    }
    var n = config.libraries.length;
    console.log('Plex: ' + n + ' librar' + (n === 1 ? 'y' : 'ies') + ' configured; building search index in background');
    try { this.buildIndex(config); } catch (e) { /* index build is best-effort */ }
  },

  cleanup: async function () {
    console.log('Plex resolver cleanup');
    this.clearIndex();
  }
};
