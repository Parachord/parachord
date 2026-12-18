// Source of truth for plugins/subsonic.axe v0.6.0
// Imported from the .axe by `node scripts/build-axes.js --import`.
// Edit here, bump manifest.version in manifest.json, then run `node scripts/build-axes.js`.
// The functions materialize fully isolated (resolver-loader.js uses
// new Function) — no shared scope between them; helpers must be embedded per function.
module.exports = {
  search: async function (query, config) {
    try {
      if (typeof query !== 'string' || !query.trim() || query.trim().length < 2) return [];

      var ensureHelpers = function () {
        if (window.__subsonicHelpers) return window.__subsonicHelpers;
        var md5cycle = function (x, k) {
          var a = x[0],
            b = x[1],
            c = x[2],
            d = x[3];
          a = ff(a, b, c, d, k[0], 7, -680876936);
          d = ff(d, a, b, c, k[1], 12, -389564586);
          c = ff(c, d, a, b, k[2], 17, 606105819);
          b = ff(b, c, d, a, k[3], 22, -1044525330);
          a = ff(a, b, c, d, k[4], 7, -176418897);
          d = ff(d, a, b, c, k[5], 12, 1200080426);
          c = ff(c, d, a, b, k[6], 17, -1473231341);
          b = ff(b, c, d, a, k[7], 22, -45705983);
          a = ff(a, b, c, d, k[8], 7, 1770035416);
          d = ff(d, a, b, c, k[9], 12, -1958414417);
          c = ff(c, d, a, b, k[10], 17, -42063);
          b = ff(b, c, d, a, k[11], 22, -1990404162);
          a = ff(a, b, c, d, k[12], 7, 1804603682);
          d = ff(d, a, b, c, k[13], 12, -40341101);
          c = ff(c, d, a, b, k[14], 17, -1502002290);
          b = ff(b, c, d, a, k[15], 22, 1236535329);
          a = gg(a, b, c, d, k[1], 5, -165796510);
          d = gg(d, a, b, c, k[6], 9, -1069501632);
          c = gg(c, d, a, b, k[11], 14, 643717713);
          b = gg(b, c, d, a, k[0], 20, -373897302);
          a = gg(a, b, c, d, k[5], 5, -701558691);
          d = gg(d, a, b, c, k[10], 9, 38016083);
          c = gg(c, d, a, b, k[15], 14, -660478335);
          b = gg(b, c, d, a, k[4], 20, -405537848);
          a = gg(a, b, c, d, k[9], 5, 568446438);
          d = gg(d, a, b, c, k[14], 9, -1019803690);
          c = gg(c, d, a, b, k[3], 14, -187363961);
          b = gg(b, c, d, a, k[8], 20, 1163531501);
          a = gg(a, b, c, d, k[13], 5, -1444681467);
          d = gg(d, a, b, c, k[2], 9, -51403784);
          c = gg(c, d, a, b, k[7], 14, 1735328473);
          b = gg(b, c, d, a, k[12], 20, -1926607734);
          a = hh(a, b, c, d, k[5], 4, -378558);
          d = hh(d, a, b, c, k[8], 11, -2022574463);
          c = hh(c, d, a, b, k[11], 16, 1839030562);
          b = hh(b, c, d, a, k[14], 23, -35309556);
          a = hh(a, b, c, d, k[1], 4, -1530992060);
          d = hh(d, a, b, c, k[4], 11, 1272893353);
          c = hh(c, d, a, b, k[7], 16, -155497632);
          b = hh(b, c, d, a, k[10], 23, -1094730640);
          a = hh(a, b, c, d, k[13], 4, 681279174);
          d = hh(d, a, b, c, k[0], 11, -358537222);
          c = hh(c, d, a, b, k[3], 16, -722521979);
          b = hh(b, c, d, a, k[6], 23, 76029189);
          a = hh(a, b, c, d, k[9], 4, -640364487);
          d = hh(d, a, b, c, k[12], 11, -421815835);
          c = hh(c, d, a, b, k[15], 16, 530742520);
          b = hh(b, c, d, a, k[2], 23, -995338651);
          a = ii(a, b, c, d, k[0], 6, -198630844);
          d = ii(d, a, b, c, k[7], 10, 1126891415);
          c = ii(c, d, a, b, k[14], 15, -1416354905);
          b = ii(b, c, d, a, k[5], 21, -57434055);
          a = ii(a, b, c, d, k[12], 6, 1700485571);
          d = ii(d, a, b, c, k[3], 10, -1894986606);
          c = ii(c, d, a, b, k[10], 15, -1051523);
          b = ii(b, c, d, a, k[1], 21, -2054922799);
          a = ii(a, b, c, d, k[8], 6, 1873313359);
          d = ii(d, a, b, c, k[15], 10, -30611744);
          c = ii(c, d, a, b, k[6], 15, -1560198380);
          b = ii(b, c, d, a, k[13], 21, 1309151649);
          a = ii(a, b, c, d, k[4], 6, -145523070);
          d = ii(d, a, b, c, k[11], 10, -1120210379);
          c = ii(c, d, a, b, k[2], 15, 718787259);
          b = ii(b, c, d, a, k[9], 21, -343485551);
          x[0] = add32(a, x[0]);
          x[1] = add32(b, x[1]);
          x[2] = add32(c, x[2]);
          x[3] = add32(d, x[3]);
        };
        var cmn = function (q, a, b, x, s, t) {
          a = add32(add32(a, q), add32(x, t));
          return add32((a << s) | (a >>> (32 - s)), b);
        };
        var ff = function (a, b, c, d, x, s, t) {
          return cmn((b & c) | (~b & d), a, b, x, s, t);
        };
        var gg = function (a, b, c, d, x, s, t) {
          return cmn((b & d) | (c & ~d), a, b, x, s, t);
        };
        var hh = function (a, b, c, d, x, s, t) {
          return cmn(b ^ c ^ d, a, b, x, s, t);
        };
        var ii = function (a, b, c, d, x, s, t) {
          return cmn(c ^ (b | ~d), a, b, x, s, t);
        };
        var md51 = function (s) {
          var n = s.length,
            state = [1732584193, -271733879, -1732584194, 271733878],
            i;
          for (i = 64; i <= s.length; i += 64) {
            md5cycle(state, md5blk(s.substring(i - 64, i)));
          }
          s = s.substring(i - 64);
          var tail = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
          for (i = 0; i < s.length; i++) tail[i >> 2] |= s.charCodeAt(i) << ((i % 4) << 3);
          tail[i >> 2] |= 0x80 << ((i % 4) << 3);
          if (i > 55) {
            md5cycle(state, tail);
            for (i = 0; i < 16; i++) tail[i] = 0;
          }
          tail[14] = n * 8;
          md5cycle(state, tail);
          return state;
        };
        var md5blk = function (s) {
          var md5blks = [],
            i;
          for (i = 0; i < 64; i += 4) {
            md5blks[i >> 2] =
              s.charCodeAt(i) +
              (s.charCodeAt(i + 1) << 8) +
              (s.charCodeAt(i + 2) << 16) +
              (s.charCodeAt(i + 3) << 24);
          }
          return md5blks;
        };
        var hex_chr = '0123456789abcdef'.split('');
        var rhex = function (n) {
          var s = '',
            j = 0;
          for (; j < 4; j++)
            s += hex_chr[(n >> (j * 8 + 4)) & 0x0f] + hex_chr[(n >> (j * 8)) & 0x0f];
          return s;
        };
        var hex = function (x) {
          for (var i = 0; i < x.length; i++) x[i] = rhex(x[i]);
          return x.join('');
        };
        var hexmd5 = function (s) {
          return hex(md51(unescape(encodeURIComponent(s))));
        };
        var add32 = function (a, b) {
          return (a + b) & 0xffffffff;
        };
        // ---- Subsonic URL builders ----
        // Tolerate "http://host:4533", "http://host:4533/", "http://host:4533/rest"
        // and "http://host:4533/rest/" — every one of those gets pasted by users.
        var normalizeBase = function (raw) {
          var u = (raw || '').toString().trim();
          if (!u) return null;
          if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
          u = u.replace(/\/+$/, '');
          u = u.replace(/\/rest$/i, '');
          return u;
        };
        var makeSalt = function () {
          try {
            if (window.crypto && window.crypto.getRandomValues) {
              var bytes = new Uint8Array(6);
              window.crypto.getRandomValues(bytes);
              var s = '';
              for (var i = 0; i < bytes.length; i++) s += ('0' + bytes[i].toString(16)).slice(-2);
              return s;
            }
          } catch (e) {}
          return ('' + Math.random()).slice(2, 14);
        };
        // Token auth (Subsonic API >= 1.13): t = md5(password + salt). The
        // plaintext password never appears in a URL.
        //
        // "Send the password itself" (settings.switches.sendPassword, off by
        // default): a server that keeps only a hash of the password (app
        // passwords, LDAP accounts) can't check that token and answers 41 or 42.
        // For it the password goes as p=enc:<hex of its UTF-8 bytes>.
        var authParams = function (config) {
          var user = 'u=' + encodeURIComponent((config && config.username) || '');
          var password = (config && config.password) || '';
          var client = '&v=1.16.1&c=parachord';
          if (config && config.sendPassword === true) {
            var bytes = unescape(encodeURIComponent(password));
            var hexed = '';
            for (var i = 0; i < bytes.length; i++) hexed += ('0' + bytes.charCodeAt(i).toString(16)).slice(-2);
            return user + '&p=enc:' + hexed + client;
          }
          var salt = makeSalt();
          return user + '&t=' + hexmd5(password + salt) + '&s=' + salt + client;
        };
        var apiUrl = function (config, endpoint, extra) {
          var base = normalizeBase(config && config.serverUrl);
          if (!base) return null;
          var url = base + '/rest/' + endpoint + '.view?' + authParams(config);
          if (extra) url += '&' + extra;
          return url;
        };
        window.__subsonicHelpers = {
          hexmd5: hexmd5,
          normalizeBase: normalizeBase,
          authParams: authParams,
          apiUrl: apiUrl,
        };
        return window.__subsonicHelpers;
      };

      var h = ensureHelpers();

      // One search3 call. Returns the raw songs, or null when there is no
      // server to ask (unconfigured). Every failure THROWS with the status or
      // the Subsonic error code in the message (Parachord/parachord#1358): a
      // resolver that couldn't answer must not read as "no match", or one
      // trip away from home Wi-Fi would record misses across the library.
      var searchOnce = async function (q) {
        var url = h.apiUrl(
          config,
          'search3',
          'f=json&query=' + encodeURIComponent(q) + '&songCount=20&artistCount=0&albumCount=0',
        );
        if (!url) {
          console.log('Subsonic: no server URL configured, skipping search');
          return null;
        }
        var resp = await fetch(url);
        if (!resp.ok) throw new Error('Subsonic search failed: HTTP ' + resp.status);
        var data = await resp.json();
        var sub = data && data['subsonic-response'];
        if (!sub || sub.status !== 'ok') {
          var apiErr = sub && sub.error ? sub.error.code + ' ' + sub.error.message : 'not a Subsonic response';
          throw new Error('Subsonic search failed: ' + apiErr);
        }
        return (sub.searchResult3 && sub.searchResult3.song) || [];
      };

      var songs = await searchOnce(query.trim());
      if (songs === null) return [];

      // A query with CJK in it is matched by Navidrome word-for-word as
      // written — a literal substring of the title/album/artist text,
      // punctuation included (its non-CJK FTS path strips punctuation on both
      // sides instead). The same title tagged two ways, 'ぶっ生き返す!!' and
      // 'ぶっ生き返す！！' (half-width and full-width exclamation marks), is no
      // substring match either way, so the track as spelled by the request
      // finds nothing. So when such a query finds nothing, ask again with its
      // runs of letters and numbers, each its own word: every run is a
      // substring of the spelling we were given (a library tagged exactly like
      // the request is no worse off — the first ask already found it), and a
      // library with the punctuation spelled the other way matches too. The
      // re-ask only happens after a miss, which was a dead end before, so a
      // server that reads the query differently keeps getting it as written.
      // No property-escape literal (an engine without them must still parse
      // the function); a query left with no runs keeps the miss. Only the
      // constructors are guarded — a re-ask that fails must throw, not read
      // as another miss (#1358).
      if (songs.length === 0) {
        var cjkRe = null;
        var nonAlnumRe = /[^a-z0-9]/g;
        try {
          cjkRe = new RegExp(
            '[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}]',
            'u',
          );
          nonAlnumRe = new RegExp('[^\\p{L}\\p{N}]', 'gu');
        } catch (e) {}
        if (cjkRe && cjkRe.test(query)) {
          var runs = query.trim().split(nonAlnumRe);
          var words = [];
          for (var i = 0; i < runs.length; i++) {
            if (runs[i]) words.push(runs[i]);
          }
          var folded = words.length ? words.join(' ') : '';
          if (folded && folded !== query.trim()) {
            console.log(
              'Subsonic: CJK query found nothing as written, asking again as "' + folded + '"',
            );
            songs = (await searchOnce(folded)) || [];
          }
        }
      }
      var results = [];
      for (var i = 0; i < songs.length; i++) {
        var s = songs[i];
        if (!s || !s.id || !s.title) continue;
        // No stream URL and no cover URL. Both bake u=/t=/s= into the result,
        // and that result is spread into track.sources (track-sources cache,
        // saved queue, embed broadcast). A token+salt pair replays until the
        // password changes. getStreamUrl builds a fresh stream URL at play
        // time. Covers come from the shared album-art pipeline.
        // streamQuality is held back too: these are the server's tagged file
        // properties, and stream.view may transcode, so a 'claimed' record
        // would render in the hover as if it had been measured.
        var track = {
          id: 'subsonic-' + s.id,
          title: s.title,
          artist: s.artist || 'Unknown Artist',
          album: s.album || '',
          duration: s.duration || 0,
          sources: ['subsonic'],
          subsonicId: s.id,
          subsonicServer: h.normalizeBase(config && config.serverUrl),
          genre: s.genre || null,
          year: s.year || null,
          trackNumber: s.track || null,
        };
        // The recording's MusicBrainz id, when the server publishes one: the
        // host's identity tier compares it (case-insensitively) and settles two
        // recordings of one song that share artist and title, which no name rule
        // can. The fields below are read in this order — OpenSubsonic's
        // `mbzRecordingId` first, then the deprecated `musicBrainzId` (what
        // Navidrome and others fill), then `recordingMbid` (a home-grown tagger).
        //
        // Only a UUID is taken, and the first field that holds one wins: a
        // server that puts an album or artist id here can't be told apart by
        // shape (that is a UUID too), so a mislabelled id simply never matches
        // the recording asked for — and, as with a Plex source's mbid, it rides
        // onto the played track, where the MBID mapper and Achordion read it.
        // A malformed value is skipped rather than compared as an id.
        var UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
        var mbidKeys = ['mbzRecordingId', 'musicBrainzId', 'recordingMbid'];
        for (var k = 0; k < mbidKeys.length; k++) {
          var candidate = s[mbidKeys[k]];
          if (typeof candidate !== 'string') continue;
          var mbid = candidate.trim().toLowerCase();
          if (!UUID_SHAPE.test(mbid)) continue;
          track.mbid = mbid;
          track.recordingMbid = mbid;
          break;
        }
        // ISRC per the cross-cutting resolver result shape: upper-case,
        // trimmed, format-validated. OpenSubsonic servers return a string or
        // an array (Navidrome: array, usually empty).
        var isrcRaw = '';
        if (typeof s.isrc === 'string') isrcRaw = s.isrc;
        else if (s.isrc && s.isrc.length) isrcRaw = String(s.isrc[0] || '');
        var isrc = (isrcRaw || '').toUpperCase().trim();
        if (/^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(isrc)) track.isrc = isrc;
        results.push(track);
      }
      console.log('Subsonic: found ' + results.length + ' song(s) for "' + query + '"');
      return results;
    } catch (error) {
      console.error('Subsonic search error:', error);
      throw error;
    }
  },
  resolve: async function (artist, track, album, config) {
    // The server's results, unfiltered: which one is the track is the app's
    // choice now (parachord#1258 step 2), made by the shared matcher in
    // sync-providers/resolve-answer.js and track-match.js. The host is the one
    // that can prefer the album asked for, and it has to: a studio cut and a
    // live album's copy of one song share an artist and a title exactly, so this
    // function had no way to tell them apart and the server's order decided
    // (Katatonia's "Leaders" played from Live Consternation while The Great
    // Cold Distance sat on the same library).
    //
    // What stays here is how to ask THIS server, which is service-specific.
    // Navidrome requires every word of a query (its FTS and legacy backends both
    // AND them, after dropping punctuation), so a word only this request's
    // credit has would find nothing: "A and B" misses a library tagged "A & B".
    // Search by the names alone, in the spelling we were given rather than a
    // folded one. A CJK query that finds nothing is re-asked inside search().
    // No property-escape literal, which would stop the whole function parsing on
    // an engine without them — and no `RegExp` constructor: what is left are four
    // plain literals, which every engine parses the same way.
    //
    // A title whose part before the credit is empty ("(feat. B)") is asked in
    // full; one whose part before the credit is only punctuation ("… (feat. B)")
    // is asked as "…", since the server would AND the credit's words, which the
    // library's own tag doesn't carry.
    var ARTIST_JOIN = /,|&| (?:and|x) | [(\[]?(?:feat\.?|ft\.?|featuring) /i;
    var TITLE_CREDIT = / *[(\[] *(?:feat|ft|featuring)[. ][^)\]]*[)\]] *$/i;
    var artistTerms = (artist || '').toString().split(ARTIST_JOIN).join(' ').replace(/[()\[\]]/g, ' ');
    var bareTrack = (track || '').toString().replace(TITLE_CREDIT, '');
    var query = (artistTerms + ' ' + (bareTrack.trim() ? bareTrack : track || ''))
      .replace(/\s+/g, ' ')
      .trim();
    if (!query) return [];
    var results = await this.search(query, config);
    return results || [];
  },
  // Album search for the catalog fallback (docs/architecture/plugins.md,
  // "searchAlbums"). search3 with albums only. Each result's url is
  // "subsonic:album:<id>", which lookupAlbum below accepts; no URL here
  // carries the auth token.
  searchAlbums: async function (query, config) {
    try {
      var term =
        typeof query === 'string'
          ? query
          : [query && query.artist, query && query.title].filter(Boolean).join(' ');
      term = (term || '').trim();
      if (term.length < 2) return [];
      // The URL helpers are set up by ensureHelpers, which each function used
      // to embed in full (functions share no scope). getStreamUrl runs it
      // before it looks at the track or config, so a call with a placeholder
      // id primes window.__subsonicHelpers without a request.
      if (!window.__subsonicHelpers) await this.getStreamUrl({ subsonicId: 'init' }, config);
      var h = window.__subsonicHelpers;
      if (!h) return [];

      // One albums-only search3 call. Returns the raw albums, or null when
      // there is no server to ask (unconfigured). Every failure THROWS with
      // the status or the Subsonic error code in the message (#1358), like
      // search's searchOnce.
      var askAlbums = async function (t) {
        var url = h.apiUrl(
          config,
          'search3',
          'f=json&query=' + encodeURIComponent(t) + '&songCount=0&artistCount=0&albumCount=20',
        );
        if (!url) return null;
        var resp = await fetch(url);
        if (!resp.ok) throw new Error('Subsonic album search failed: HTTP ' + resp.status);
        var data = await resp.json();
        var sub = data && data['subsonic-response'];
        if (!sub || sub.status !== 'ok') {
          var apiErr = sub && sub.error ? sub.error.code + ' ' + sub.error.message : 'not a Subsonic response';
          throw new Error('Subsonic album search failed: ' + apiErr);
        }
        return (sub.searchResult3 && sub.searchResult3.album) || [];
      };

      var albums = await askAlbums(term);
      if (albums === null) return [];

      // The same CJK re-ask as search(): an album name with CJK in it is
      // matched by Navidrome word-for-word with punctuation as written, so
      // '!!' vs '！！' in the same title is a miss there. Runs of letters and
      // numbers, asked only after an answered miss; a query left with no runs
      // keeps it. Only the constructors are guarded — a re-ask that fails
      // must throw, not read as another miss (#1358).
      if (albums.length === 0) {
        var albumCjkRe = null;
        var albumNonAlnumRe = /[^a-z0-9]/g;
        try {
          albumCjkRe = new RegExp(
            '[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}]',
            'u',
          );
          albumNonAlnumRe = new RegExp('[^\\p{L}\\p{N}]', 'gu');
        } catch (e) {}
        if (albumCjkRe && albumCjkRe.test(term)) {
          var runs = term.split(albumNonAlnumRe);
          var words = [];
          for (var i = 0; i < runs.length; i++) {
            if (runs[i]) words.push(runs[i]);
          }
          var folded = words.length ? words.join(' ') : '';
          if (folded && folded !== term) {
            console.log(
              'Subsonic: CJK album query found nothing as written, asking again as "' + folded + '"',
            );
            albums = (await askAlbums(folded)) || [];
          }
        }
      }
      var out = [];
      for (var i = 0; i < albums.length; i++) {
        var a = albums[i];
        if (!a || !a.id || !(a.name || a.title)) continue;
        out.push({
          id: 'subsonic-album-' + a.id,
          name: a.name || a.title,
          artist: a.artist || '',
          albumArt: null, // a cover URL would carry the auth token
          releaseDate: a.year ? String(a.year) : null,
          trackCount: a.songCount || null,
          url: 'subsonic:album:' + a.id,
        });
      }
      return out;
    } catch (error) {
      console.error('Subsonic album search error:', error);
      throw error;
    }
  },
  // An artist photo from the user's own server (docs/architecture/plugins.md,
  // "searchArtistImage"), for artists in the library: search3 for the artist,
  // then the OpenSubsonic artistImageUrl or getArtistInfo2's image. Only a
  // URL without credentials is returned: a getCoverArt URL bakes u=/t=/s=
  // into it, and the host persists artist photos in its image cache.
  // Navidrome's share links (/share/img/<id>) carry no account credentials.
  searchArtistImage: async function (artistName, config) {
    try {
      var name = (artistName || '').trim();
      if (name.length < 2 || !(config && config.serverUrl && config.username && config.password)) return null;
      if (!window.__subsonicHelpers) await this.getStreamUrl({ subsonicId: 'init' }, config);
      var h = window.__subsonicHelpers;
      if (!h) return null;
      var clean = function (u) {
        if (typeof u !== 'string' || !/^https?:\/\//i.test(u)) return null;
        if (/[?&](u|t|s|p|token|jwt|apikey|api_key)=/i.test(u)) return null;
        // Last.fm's grey-star placeholder, relayed by servers that ask Last.fm.
        if (u.indexOf('2a96cbd8b46e442fc41c2b86b821562f') !== -1) return null;
        return u;
      };
      // One API call. A failure THROWS, as search's do (#1358): the photo
      // chain remembers "no photo" for 6 hours only when every step answered,
      // so a server that's away or refusing must not read as a miss. Error 70
      // ("data not found": getArtistInfo2 for an artist with no info) is an
      // answer, and so is a missing server URL (null, no request).
      var call = async function (endpoint, extra) {
        var url = h.apiUrl(config, endpoint, 'f=json&' + extra);
        if (!url) return null;
        var resp = await fetch(url);
        if (!resp.ok) throw new Error('Subsonic artist image failed: HTTP ' + resp.status);
        var data = await resp.json();
        var sub = data && data['subsonic-response'];
        if (sub && sub.status === 'ok') return sub;
        if (sub && sub.error && sub.error.code === 70) return null;
        var apiErr = sub && sub.error ? sub.error.code + ' ' + sub.error.message : 'not a Subsonic response';
        throw new Error('Subsonic artist image failed: ' + apiErr);
      };
      var found = await call(
        'search3',
        'query=' + encodeURIComponent(name) + '&artistCount=5&albumCount=0&songCount=0',
      );
      var artists = (found && found.searchResult3 && found.searchResult3.artist) || [];
      var wanted = name.toLowerCase();
      var artist = null;
      for (var i = 0; i < artists.length; i++) {
        if (artists[i] && artists[i].name && artists[i].name.trim().toLowerCase() === wanted) {
          artist = artists[i];
          break;
        }
      }
      if (!artist || !artist.id) return null;
      var direct = clean(artist.artistImageUrl);
      if (direct) return direct;
      var info = await call('getArtistInfo2', 'id=' + encodeURIComponent(artist.id));
      var ai = info && info.artistInfo2;
      return (ai && (clean(ai.largeImageUrl) || clean(ai.mediumImageUrl))) || null;
    } catch (error) {
      console.error('Subsonic artist image error:', error);
      throw error;
    }
  },
  // An album's tracks (getAlbum), for a "subsonic:album:<id>" url from
  // searchAlbums. Tracks have the same shape as search results.
  lookupAlbum: async function (url, config) {
    try {
      var m = /^subsonic:album:(.+)$/.exec(url || '');
      if (!m) return null;
      var albumId = m[1];
      if (!window.__subsonicHelpers) await this.getStreamUrl({ subsonicId: 'init' }, config);
      var h = window.__subsonicHelpers;
      if (!h) return null;
      var apiUrl = h.apiUrl(config, 'getAlbum', 'f=json&id=' + encodeURIComponent(albumId));
      if (!apiUrl) return null;
      var resp = await fetch(apiUrl);
      if (!resp.ok) return null;
      var data = await resp.json();
      var sub = data && data['subsonic-response'];
      if (!sub || sub.status !== 'ok' || !sub.album) return null;
      var album = sub.album;
      var songs = album.song || [];
      var server = h.normalizeBase(config && config.serverUrl);
      var tracks = [];
      for (var i = 0; i < songs.length; i++) {
        var s = songs[i];
        if (!s || !s.id || !s.title) continue;
        tracks.push({
          id: 'subsonic-' + s.id,
          title: s.title,
          artist: s.artist || album.artist || 'Unknown Artist',
          album: s.album || album.name || '',
          duration: s.duration || 0,
          sources: ['subsonic'],
          subsonicId: s.id,
          subsonicServer: server,
          trackNumber: s.track || i + 1,
          discNumber: s.discNumber || 1,
        });
      }
      tracks.sort(function (a, b) {
        return a.discNumber !== b.discNumber ? a.discNumber - b.discNumber : a.trackNumber - b.trackNumber;
      });
      if (tracks.length === 0) return null;
      return {
        id: 'subsonic-album-' + albumId,
        name: album.name || '',
        artist: album.artist || '',
        albumArt: null,
        releaseDate: album.year ? String(album.year) : null,
        trackCount: tracks.length,
        tracks: tracks,
        url: url,
      };
    } catch (error) {
      console.error('Subsonic album lookup error:', error);
      return null;
    }
  },
  getStreamUrl: async function (track, config) {
    var ensureHelpers = function () {
      if (window.__subsonicHelpers) return window.__subsonicHelpers;
      var md5cycle = function (x, k) {
        var a = x[0],
          b = x[1],
          c = x[2],
          d = x[3];
        a = ff(a, b, c, d, k[0], 7, -680876936);
        d = ff(d, a, b, c, k[1], 12, -389564586);
        c = ff(c, d, a, b, k[2], 17, 606105819);
        b = ff(b, c, d, a, k[3], 22, -1044525330);
        a = ff(a, b, c, d, k[4], 7, -176418897);
        d = ff(d, a, b, c, k[5], 12, 1200080426);
        c = ff(c, d, a, b, k[6], 17, -1473231341);
        b = ff(b, c, d, a, k[7], 22, -45705983);
        a = ff(a, b, c, d, k[8], 7, 1770035416);
        d = ff(d, a, b, c, k[9], 12, -1958414417);
        c = ff(c, d, a, b, k[10], 17, -42063);
        b = ff(b, c, d, a, k[11], 22, -1990404162);
        a = ff(a, b, c, d, k[12], 7, 1804603682);
        d = ff(d, a, b, c, k[13], 12, -40341101);
        c = ff(c, d, a, b, k[14], 17, -1502002290);
        b = ff(b, c, d, a, k[15], 22, 1236535329);
        a = gg(a, b, c, d, k[1], 5, -165796510);
        d = gg(d, a, b, c, k[6], 9, -1069501632);
        c = gg(c, d, a, b, k[11], 14, 643717713);
        b = gg(b, c, d, a, k[0], 20, -373897302);
        a = gg(a, b, c, d, k[5], 5, -701558691);
        d = gg(d, a, b, c, k[10], 9, 38016083);
        c = gg(c, d, a, b, k[15], 14, -660478335);
        b = gg(b, c, d, a, k[4], 20, -405537848);
        a = gg(a, b, c, d, k[9], 5, 568446438);
        d = gg(d, a, b, c, k[14], 9, -1019803690);
        c = gg(c, d, a, b, k[3], 14, -187363961);
        b = gg(b, c, d, a, k[8], 20, 1163531501);
        a = gg(a, b, c, d, k[13], 5, -1444681467);
        d = gg(d, a, b, c, k[2], 9, -51403784);
        c = gg(c, d, a, b, k[7], 14, 1735328473);
        b = gg(b, c, d, a, k[12], 20, -1926607734);
        a = hh(a, b, c, d, k[5], 4, -378558);
        d = hh(d, a, b, c, k[8], 11, -2022574463);
        c = hh(c, d, a, b, k[11], 16, 1839030562);
        b = hh(b, c, d, a, k[14], 23, -35309556);
        a = hh(a, b, c, d, k[1], 4, -1530992060);
        d = hh(d, a, b, c, k[4], 11, 1272893353);
        c = hh(c, d, a, b, k[7], 16, -155497632);
        b = hh(b, c, d, a, k[10], 23, -1094730640);
        a = hh(a, b, c, d, k[13], 4, 681279174);
        d = hh(d, a, b, c, k[0], 11, -358537222);
        c = hh(c, d, a, b, k[3], 16, -722521979);
        b = hh(b, c, d, a, k[6], 23, 76029189);
        a = hh(a, b, c, d, k[9], 4, -640364487);
        d = hh(d, a, b, c, k[12], 11, -421815835);
        c = hh(c, d, a, b, k[15], 16, 530742520);
        b = hh(b, c, d, a, k[2], 23, -995338651);
        a = ii(a, b, c, d, k[0], 6, -198630844);
        d = ii(d, a, b, c, k[7], 10, 1126891415);
        c = ii(c, d, a, b, k[14], 15, -1416354905);
        b = ii(b, c, d, a, k[5], 21, -57434055);
        a = ii(a, b, c, d, k[12], 6, 1700485571);
        d = ii(d, a, b, c, k[3], 10, -1894986606);
        c = ii(c, d, a, b, k[10], 15, -1051523);
        b = ii(b, c, d, a, k[1], 21, -2054922799);
        a = ii(a, b, c, d, k[8], 6, 1873313359);
        d = ii(d, a, b, c, k[15], 10, -30611744);
        c = ii(c, d, a, b, k[6], 15, -1560198380);
        b = ii(b, c, d, a, k[13], 21, 1309151649);
        a = ii(a, b, c, d, k[4], 6, -145523070);
        d = ii(d, a, b, c, k[11], 10, -1120210379);
        c = ii(c, d, a, b, k[2], 15, 718787259);
        b = ii(b, c, d, a, k[9], 21, -343485551);
        x[0] = add32(a, x[0]);
        x[1] = add32(b, x[1]);
        x[2] = add32(c, x[2]);
        x[3] = add32(d, x[3]);
      };
      var cmn = function (q, a, b, x, s, t) {
        a = add32(add32(a, q), add32(x, t));
        return add32((a << s) | (a >>> (32 - s)), b);
      };
      var ff = function (a, b, c, d, x, s, t) {
        return cmn((b & c) | (~b & d), a, b, x, s, t);
      };
      var gg = function (a, b, c, d, x, s, t) {
        return cmn((b & d) | (c & ~d), a, b, x, s, t);
      };
      var hh = function (a, b, c, d, x, s, t) {
        return cmn(b ^ c ^ d, a, b, x, s, t);
      };
      var ii = function (a, b, c, d, x, s, t) {
        return cmn(c ^ (b | ~d), a, b, x, s, t);
      };
      var md51 = function (s) {
        var n = s.length,
          state = [1732584193, -271733879, -1732584194, 271733878],
          i;
        for (i = 64; i <= s.length; i += 64) {
          md5cycle(state, md5blk(s.substring(i - 64, i)));
        }
        s = s.substring(i - 64);
        var tail = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        for (i = 0; i < s.length; i++) tail[i >> 2] |= s.charCodeAt(i) << ((i % 4) << 3);
        tail[i >> 2] |= 0x80 << ((i % 4) << 3);
        if (i > 55) {
          md5cycle(state, tail);
          for (i = 0; i < 16; i++) tail[i] = 0;
        }
        tail[14] = n * 8;
        md5cycle(state, tail);
        return state;
      };
      var md5blk = function (s) {
        var md5blks = [],
          i;
        for (i = 0; i < 64; i += 4) {
          md5blks[i >> 2] =
            s.charCodeAt(i) +
            (s.charCodeAt(i + 1) << 8) +
            (s.charCodeAt(i + 2) << 16) +
            (s.charCodeAt(i + 3) << 24);
        }
        return md5blks;
      };
      var hex_chr = '0123456789abcdef'.split('');
      var rhex = function (n) {
        var s = '',
          j = 0;
        for (; j < 4; j++) s += hex_chr[(n >> (j * 8 + 4)) & 0x0f] + hex_chr[(n >> (j * 8)) & 0x0f];
        return s;
      };
      var hex = function (x) {
        for (var i = 0; i < x.length; i++) x[i] = rhex(x[i]);
        return x.join('');
      };
      var hexmd5 = function (s) {
        return hex(md51(unescape(encodeURIComponent(s))));
      };
      var add32 = function (a, b) {
        return (a + b) & 0xffffffff;
      };
      // ---- Subsonic URL builders ----
      // Tolerate "http://host:4533", "http://host:4533/", "http://host:4533/rest"
      // and "http://host:4533/rest/" — every one of those gets pasted by users.
      var normalizeBase = function (raw) {
        var u = (raw || '').toString().trim();
        if (!u) return null;
        if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
        u = u.replace(/\/+$/, '');
        u = u.replace(/\/rest$/i, '');
        return u;
      };
      var makeSalt = function () {
        try {
          if (window.crypto && window.crypto.getRandomValues) {
            var bytes = new Uint8Array(6);
            window.crypto.getRandomValues(bytes);
            var s = '';
            for (var i = 0; i < bytes.length; i++) s += ('0' + bytes[i].toString(16)).slice(-2);
            return s;
          }
        } catch (e) {}
        return ('' + Math.random()).slice(2, 14);
      };
      // Token auth (Subsonic API >= 1.13): t = md5(password + salt). The
      // plaintext password never appears in a URL.
      //
      // "Send the password itself" (settings.switches.sendPassword, off by
      // default): a server that keeps only a hash of the password (app
      // passwords, LDAP accounts) can't check that token and answers 41 or 42.
      // For it the password goes as p=enc:<hex of its UTF-8 bytes>.
      var authParams = function (config) {
        var user = 'u=' + encodeURIComponent((config && config.username) || '');
        var password = (config && config.password) || '';
        var client = '&v=1.16.1&c=parachord';
        if (config && config.sendPassword === true) {
          var bytes = unescape(encodeURIComponent(password));
          var hexed = '';
          for (var i = 0; i < bytes.length; i++) hexed += ('0' + bytes.charCodeAt(i).toString(16)).slice(-2);
          return user + '&p=enc:' + hexed + client;
        }
        var salt = makeSalt();
        return user + '&t=' + hexmd5(password + salt) + '&s=' + salt + client;
      };
      var apiUrl = function (config, endpoint, extra) {
        var base = normalizeBase(config && config.serverUrl);
        if (!base) return null;
        var url = base + '/rest/' + endpoint + '.view?' + authParams(config);
        if (extra) url += '&' + extra;
        return url;
      };
      window.__subsonicHelpers = {
        hexmd5: hexmd5,
        normalizeBase: normalizeBase,
        authParams: authParams,
        apiUrl: apiUrl,
      };
      return window.__subsonicHelpers;
    };

    try {
      var t = track || {};
      var subsonicId =
        t.subsonicId || (t.sources && t.sources.subsonic && t.sources.subsonic.subsonicId) || null;
      if (!subsonicId) return null;
      var h = ensureHelpers();
      // Always a fresh salt. Never fall back to a URL stored on the track —
      // that URL would carry a replayable token.
      var cfg = config || {};
      if (!(cfg.serverUrl && cfg.username && typeof cfg.password === 'string')) return null;
      return h.apiUrl(cfg, 'stream', 'id=' + encodeURIComponent(subsonicId) + '&maxBitRate=0');
    } catch (error) {
      console.error('Subsonic getStreamUrl error:', error);
      return null;
    }
  },
  play: async function (track, config) {
    // In-app streaming playback is host-owned: handlePlay's subsonic branch
    // streams via the shared HTML5 audio element and never reaches this.
    // Hosts without that branch get an honest failure instead of ghost audio.
    console.log(
      'Subsonic: play() is host-owned (HTML5 audio branch in handlePlay); not handled here',
    );
    return false;
  },
  // The URL builders the search and stream functions share (each function
  // is isolated, so they live on window.__subsonicHelpers, built the first
  // time getStreamUrl runs). One reader for the functions that call the
  // server's other endpoints: scrobble, star, getStarred2.
  serverHelpers: async function (config) {
    if (!window.__subsonicHelpers) await this.getStreamUrl({ subsonicId: 'init' }, config);
    return window.__subsonicHelpers || null;
  },
  // Loves (Parachord/parachord#1559, #1658): a heart in Parachord stars the
  // song on your server when "Push loves to Subsonic" is on, and Import adds
  // your starred songs to the Collection, each playable from the server. The
  // manifest's `loves` field says the song is identified by its id on the
  // server (needs: 'serviceId'), so the host finds it first: the track
  // arrives with its source here in track.sources[this plug-in]. Never
  // unstar: Parachord never removes a love on any service. Songs only, not
  // starred albums or artists.
  loveTrack: async function (track, config) {
    var pluginId = this.id || 'subsonic';
    var sources = track && track.sources && typeof track.sources === 'object' && !Array.isArray(track.sources) ? track.sources : null;
    var source = sources ? sources[pluginId] : null;
    var songId = (source && source.subsonicId) || null;
    if (!songId) return { ok: false, reason: 'no-match' };
    var h = await this.serverHelpers(config);
    // A source found on another server (the address changed since) names a
    // different song here: no match, never a guess.
    var server = h ? h.normalizeBase(config && config.serverUrl) : null;
    if (source.subsonicServer && server && source.subsonicServer !== server) return { ok: false, reason: 'no-match' };
    var url = h ? h.apiUrl(config, 'star', 'f=json&id=' + encodeURIComponent(songId)) : null;
    if (!url) throw new Error('Subsonic star failed: no server address');
    var resp;
    try {
      resp = await fetch(url);
    } catch (_e) {
      throw new Error('Subsonic star failed: the server could not be reached');
    }
    if (!resp || !resp.ok) throw new Error('Subsonic star failed: HTTP ' + (resp ? resp.status : 0));
    var data = null;
    try {
      data = await resp.json();
    } catch (_e) {}
    var sub = data && data['subsonic-response'];
    if (!sub) throw new Error('Subsonic star failed: not a Subsonic response');
    if (sub.status !== 'ok') {
      throw new Error(
        'Subsonic star failed: ' +
          (sub.error ? 'error ' + sub.error.code + (sub.error.message ? ' ' + sub.error.message : '') : 'status ' + sub.status),
      );
    }
    return { ok: true, ref: String(songId) };
  },
  // Your starred songs (getStarred2), newest first, in one page: the server
  // answers them all at once. Each carries its source on this server, built
  // like a search result (no stream URL: that bakes in the token), so an
  // imported love plays from the server straight away. `account` isn't
  // needed: the server answers for the signed-in user.
  getLovedPage: async function (args, config) {
    if (!(config && config.serverUrl && config.username && config.password)) throw new Error('Not connected');
    var h = await this.serverHelpers(config);
    var url = h ? h.apiUrl(config, 'getStarred2', 'f=json') : null;
    if (!url) throw new Error('Not connected');
    var resp = await fetch(url);
    if (!resp.ok) throw new Error('Subsonic starred list failed: HTTP ' + resp.status);
    var data = await resp.json();
    var sub = data && data['subsonic-response'];
    if (!sub || sub.status !== 'ok') {
      var apiErr = sub && sub.error ? sub.error.code + ' ' + sub.error.message : 'not a Subsonic response';
      throw new Error('Subsonic starred list failed: ' + apiErr);
    }
    var songs = (sub.starred2 && sub.starred2.song) || [];
    var server = h.normalizeBase(config.serverUrl);
    var items = [];
    for (var i = 0; i < songs.length; i++) {
      var s = songs[i];
      if (!s || !s.id || !s.title) continue;
      var starredAt = s.starred ? Date.parse(s.starred) : NaN;
      var source = this._songSource(s, server);
      items.push({
        artist: s.artist || '',
        title: s.title,
        album: s.album || '',
        lovedAt: isNaN(starredAt) ? null : Math.floor(starredAt / 1000),
        source: source,
      });
    }
    items.sort(function (a, b) {
      return (b.lovedAt || 0) - (a.lovedAt || 0);
    });
    return { items: items, total: items.length, returned: items.length, next: null };
  },
  // A song's source on this server, built like a search result: no stream
  // URL and no cover URL, both of which carry the token (u=/t=/s=). Loves
  // and the library build theirs here.
  _songSource: function (s, server, album) {
    return {
      id: 'subsonic-' + s.id,
      title: s.title,
      artist: s.artist || 'Unknown Artist',
      album: s.album || (album && album.name) || '',
      duration: s.duration || 0,
      subsonicId: s.id,
      subsonicServer: server,
      genre: s.genre || null,
      year: s.year || null,
      trackNumber: s.track || null,
    };
  },
  // One API call: the subsonic-response on success. It throws on anything
  // else, with the HTTP status or the server's error code in the message;
  // a Subsonic error also sets `error.subsonicError` (its code), so a caller
  // can tell a refused request from an unreachable server.
  _call: async function (config, endpoint, extra, what) {
    var h = await this.serverHelpers(config);
    var url = h ? h.apiUrl(config, endpoint, 'f=json' + (extra ? '&' + extra : '')) : null;
    if (!url) throw new Error('Subsonic ' + what + ' failed: no server address');
    var resp = await fetch(url);
    if (!resp || !resp.ok) throw new Error('Subsonic ' + what + ' failed: HTTP ' + (resp ? resp.status : 0));
    var data = await resp.json();
    var sub = data && data['subsonic-response'];
    if (!sub || sub.status !== 'ok') {
      var err = new Error('Subsonic ' + what + ' failed: ' + (sub && sub.error ? sub.error.code + ' ' + sub.error.message : 'not a Subsonic response'));
      if (sub && sub.error) err.subsonicError = sub.error.code;
      throw err;
    }
    return sub;
  },
  // Your library in the Collection (Parachord/parachord#1515 step 3): shown,
  // never saved. `cursor` says how far a read got:
  //   "s:<offset>"  every song, 500 a page, from search3 with an empty query
  //                 (query="", the way sync clients read Navidrome and gonic);
  //   "a:<offset>"  every album, 50 a page (getAlbumList2 alphabeticalByName),
  //                 each one's songs from getAlbum: for a server that refuses
  //                 an empty query, or answers it with nothing;
  //   "n:<offset>"  what's new: the newest albums (getAlbumList2 newest) until
  //                 one was added before `since` (seconds).
  // A tag edit inside an old album isn't "new" to the server, so the host's
  // daily full read catches it, and the deletions. Each item's source is
  // built like a search result (_songSource). Every failure throws.
  getLibrary: async function (config, args) {
    if (!this.isConfigured(config)) throw new Error('Not connected to Subsonic');
    var opts = args || {};
    var h = await this.serverHelpers(config);
    var server = h ? h.normalizeBase(config.serverUrl) : null;
    var self = this;
    var hasSince = Number.isFinite(opts.since) && opts.since > 0;
    var parts = String(opts.cursor || (hasSince ? 'n:0' : 's:0')).split(':');
    var mode = parts[0];
    var offset = Math.max(0, parseInt(parts[1], 10) || 0);
    var SONG_PAGE = 500;
    var ALBUM_PAGE = 50;
    var item = function (s, album) {
      var source = self._songSource(s, server, album);
      var created = s.created ? Date.parse(s.created) : NaN;
      return {
        title: s.title,
        artist: s.artist || '',
        album: source.album,
        albumArtist: s.displayAlbumArtist ||
          (s.albumArtists && s.albumArtists[0] && s.albumArtists[0].name) ||
          (album && album.artist) || s.artist || '',
        trackNumber: s.track || 0,
        discNumber: s.discNumber || 1,
        duration: s.duration || 0,
        year: s.year || null,
        addedAt: isNaN(created) ? null : Math.floor(created / 1000),
        source: source,
      };
    };
    var songsOf = function (list, album) {
      var out = [];
      for (var i = 0; i < (list || []).length; i++) {
        var s = list[i];
        if (s && s.id && s.title) out.push(item(s, album));
      }
      return out;
    };
    // A page of albums, each one's songs; `stopBefore` (ms) ends the walk at
    // the first album added before it.
    var albumPage = async function (type, at, stopBefore) {
      var sub = await self._call(config, 'getAlbumList2', 'type=' + type + '&size=' + ALBUM_PAGE + '&offset=' + at, 'library');
      var albums = (sub.albumList2 && sub.albumList2.album) || [];
      var items = [];
      var stopped = false;
      for (var i = 0; i < albums.length; i++) {
        var a = albums[i];
        if (!a || !a.id) continue;
        if (stopBefore) {
          var created = a.created ? Date.parse(a.created) : NaN;
          if (!isNaN(created) && created < stopBefore) { stopped = true; break; }
        }
        var one = await self._call(config, 'getAlbum', 'id=' + encodeURIComponent(a.id), 'library');
        var album = one.album || {};
        items = items.concat(songsOf(album.song, { name: album.name || a.name, artist: album.artist || a.artist }));
      }
      var more = !stopped && albums.length >= ALBUM_PAGE;
      return { items: items, next: more ? (type === 'newest' ? 'n:' : 'a:') + (at + albums.length) : null };
    };

    if (mode === 'a') return albumPage('alphabeticalByName', offset, 0);
    if (mode === 'n') return albumPage('newest', offset, hasSince ? opts.since * 1000 : 0);

    var sub;
    try {
      sub = await this._call(config, 'search3',
        'query=' + encodeURIComponent('""') + '&songCount=' + SONG_PAGE + '&songOffset=' + offset + '&artistCount=0&albumCount=0',
        'library');
    } catch (e) {
      // Only the first ask falls back, and never on a sign-in refusal (40,
      // 41, 50): a server that refuses an empty query.
      if (offset === 0 && e && e.subsonicError != null && [40, 41, 50].indexOf(e.subsonicError) === -1) {
        console.log('Subsonic: the server refused an empty search, reading the library album by album');
        return albumPage('alphabeticalByName', 0, 0);
      }
      throw e;
    }
    var songs = (sub.searchResult3 && sub.searchResult3.song) || [];
    // Nothing for an empty query may mean the server doesn't list everything
    // that way: the album walk tells an empty library from that.
    if (offset === 0 && songs.length === 0) return albumPage('alphabeticalByName', 0, 0);
    return { items: songsOf(songs), next: songs.length >= SONG_PAGE ? 's:' + (offset + songs.length) : null };
  },
  // Your playlists on your server (Parachord/parachord#1515 step 4), for the
  // plug-in's settings to import (getPlaylists.view). A server has no public
  // link for a playlist, so each `url` is this plug-in's own,
  // "subsonic:playlist:<id>" (manifest urlPatterns and urlTypes), the way
  // its albums are "subsonic:album:<id>": an import is a link import (kept
  // updated or a snapshot), and lookupPlaylist reads it. Throws on failure.
  getPlaylists: async function (config) {
    if (!this.isConfigured(config)) throw new Error('Not connected to Subsonic');
    var sub = await this._call(config, 'getPlaylists', '', 'playlists');
    var list = (sub.playlists && sub.playlists.playlist) || [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      if (!p || !p.id || !p.name) continue;
      out.push({
        id: 'subsonic-playlist-' + p.id,
        title: p.name,
        trackCount: typeof p.songCount === 'number' ? p.songCount : null,
        url: 'subsonic:playlist:' + p.id,
      });
    }
    return out;
  },
  // One playlist (getPlaylist.view), its songs built like search results (no
  // stream or cover URL: both carry the token). A playlist the server says
  // doesn't exist (error 70) is gone for good: the host turns a kept-updated
  // copy into a snapshot. Any other failure throws, so a refresh keeps the
  // tracks it has.
  lookupPlaylist: async function (url, config) {
    var m = /^subsonic:playlist:(.+)$/.exec(String(url || ''));
    if (!m) return null;
    if (!this.isConfigured(config)) throw new Error('Not connected to Subsonic');
    var id = m[1];
    var sub;
    try {
      sub = await this._call(config, 'getPlaylist', 'id=' + encodeURIComponent(id), 'playlist');
    } catch (e) {
      if (e && e.subsonicError === 70) e.reason = 'not-found';
      throw e;
    }
    var h = await this.serverHelpers(config);
    var server = h ? h.normalizeBase(config.serverUrl) : null;
    var p = sub.playlist || {};
    var entries = p.entry || [];
    var tracks = [];
    for (var i = 0; i < entries.length; i++) {
      var s = entries[i];
      if (!s || !s.id || !s.title) continue;
      var t = this._songSource(s, server);
      t.sources = ['subsonic'];
      tracks.push(t);
    }
    return {
      id: 'subsonic-playlist-' + id,
      name: p.name || '',
      owner: p.owner || '',
      albumArt: null,
      trackCount: tracks.length,
      tracks: tracks,
      url: url,
    };
  },
  // The host asks this before flagging the resolver as "needs configuration".
  isConfigured: function (config) {
    return !!(config && config.serverUrl && config.username && config.password);
  },

  // "Report plays to your server" (settings.switches.reportPlays, off by
  // default; Parachord/parachord#1546): while it's on, a track that plays
  // from this plug-in is reported to the server with scrobble.view, as its
  // Now Playing when it starts (submission=false) and as a play once it
  // passes the scrobble threshold (submission=true: the server's play count,
  // and its own Last.fm/ListenBrainz scrobbling if set up there). Off by
  // default because someone who already scrobbles from Parachord may not
  // want the server to count the same play again.
  //
  // It rides the scrobble manager's plugin contract
  // (window.scrobbleManager.registerPlugin), like Achordion: the manager
  // decides when (start, threshold) and queues a failed submission for a
  // retry. The host calls init only for a playing plug-in that declares
  // capabilities.playbackTelemetry, and passes host.getConfig so the
  // switch and the credentials are read at each call. A host without either
  // (an older desktop, the mobile apps today) gets nothing registered: the
  // plug-in works as before.
  init: async function (config, host) {
    console.log('Subsonic resolver initialized');
    var manager = typeof window !== 'undefined' ? window.scrobbleManager : null;
    var getConfig = host && typeof host.getConfig === 'function' ? host.getConfig : null;
    if (!manager || typeof manager.registerPlugin !== 'function' || !getConfig) return true;

    var self = this;
    var pluginId = self.id || 'subsonic';
    var warned = {};
    // One line per kind of failure per session; never the URL (it carries
    // the token and salt).
    var warnOnce = function (key, message) {
      if (warned[key]) return;
      warned[key] = true;
      console.warn('Subsonic: ' + message);
    };
    var readConfig = async function () {
      try {
        return (await getConfig()) || {};
      } catch (e) {
        return {};
      }
    };
    var reporting = function (cfg) {
      return !!(cfg && cfg.reportPlays === true && cfg.serverUrl && cfg.username && cfg.password);
    };
    // The song id, only when this track played from this plug-in: the
    // playing source's fields are spread onto the track, and
    // _activeResolver names what played it. A play from anywhere else is
    // never reported.
    var songIdOf = function (track) {
      if (!track || track._activeResolver !== pluginId) return null;
      var sources = track.sources && typeof track.sources === 'object' && !Array.isArray(track.sources) ? track.sources : null;
      var source = sources ? sources[pluginId] : null;
      var id = track.subsonicId || (source && source.subsonicId) || null;
      return id ? String(id) : null;
    };
    // Subsonic error codes. Wrong credentials (40, 44) may be fixed in
    // Settings, so a queued play waits for that; one the server will never
    // take (a missing parameter, a version it won't speak, token auth it
    // doesn't offer, a user it won't let scrobble, a song it doesn't have) is
    // dropped instead of retried.
    var AUTH_CODES = { 40: true, 44: true };
    var PERMANENT_CODES = { 10: true, 20: true, 30: true, 41: true, 42: true, 43: true, 50: true, 60: true, 70: true };
    var report = async function (cfg, songId, submission, timestamp) {
      var h = await self.serverHelpers(cfg);
      var extra = 'f=json&id=' + encodeURIComponent(songId) + '&submission=' + (submission ? 'true' : 'false');
      if (submission && typeof timestamp === 'number' && timestamp > 0) extra += '&time=' + Math.floor(timestamp * 1000);
      var url = h ? h.apiUrl(cfg, 'scrobble', extra) : null;
      if (!url) throw new Error('Subsonic scrobble failed: no server address');
      var resp;
      try {
        resp = await fetch(url);
      } catch (e) {
        throw new Error('Subsonic scrobble failed: the server could not be reached');
      }
      if (!resp || !resp.ok) {
        var status = resp ? resp.status : 0;
        var httpError = new Error('Subsonic scrobble failed: HTTP ' + status);
        if (status === 401 || status === 403) httpError.authError = true;
        if (status === 404 || status === 410 || status === 501) httpError.permanent = true;
        throw httpError;
      }
      var data = null;
      try {
        data = await resp.json();
      } catch (e) {}
      var sub = data && data['subsonic-response'];
      if (!sub) throw new Error('Subsonic scrobble failed: not a Subsonic response');
      if (sub.status !== 'ok') {
        var code = sub.error && typeof sub.error.code === 'number' ? sub.error.code : null;
        var apiError = new Error(
          'Subsonic scrobble failed: ' + (code !== null ? 'error ' + code : 'status ' + sub.status) +
            (sub.error && sub.error.message ? ' ' + sub.error.message : ''),
        );
        if (code !== null && AUTH_CODES[code]) apiError.authError = true;
        if (code !== null && PERMANENT_CODES[code]) apiError.permanent = true;
        throw apiError;
      }
      return true;
    };

    manager.registerPlugin({
      id: pluginId,
      isEnabled: async function () {
        return reporting(await readConfig());
      },
      // The server's Now Playing. A failure is only logged (once): the
      // play itself is what counts, and it's reported at the threshold.
      updateNowPlaying: async function (track) {
        var songId = songIdOf(track);
        if (!songId) return;
        var cfg = await readConfig();
        if (!reporting(cfg)) return;
        try {
          await report(cfg, songId, false);
        } catch (e) {
          warnOnce('now-playing', 'couldn’t send Now Playing to the server (' + e.message + ')');
        }
      },
      // The play. A failure throws, so the manager queues it and retries it
      // at the next launch (queuedTrack keeps the song id for that), except
      // one the server will never take, which is logged and dropped.
      scrobble: async function (track, timestamp) {
        var songId = songIdOf(track);
        if (!songId) return;
        var cfg = await readConfig();
        if (!reporting(cfg)) return;
        try {
          await report(cfg, songId, true, timestamp);
        } catch (e) {
          if (e && e.permanent) {
            warnOnce('permanent ' + e.message, e.message + '; not retrying');
            return;
          }
          throw e;
        }
      },
      queuedTrack: function (track) {
        var songId = songIdOf(track);
        return songId ? { _activeResolver: pluginId, subsonicId: songId } : null;
      },
    });
    return true;
  },
  cleanup: async function () {
    console.log('Subsonic resolver cleanup');
    try {
      if (typeof window !== 'undefined' && window.scrobbleManager && typeof window.scrobbleManager.unregisterPlugin === 'function') {
        window.scrobbleManager.unregisterPlugin(this.id || 'subsonic');
      }
    } catch (e) {}
  },
};
