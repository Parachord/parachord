// Source of truth for plugins/applemusic.axe v1.0.2.
// Imported from the .axe by `node scripts/build-axes.js --import`.
// Edit here, bump manifest.version in manifest.json, then run `node scripts/build-axes.js`.
// The functions materialize fully isolated (resolver-loader.js uses
// new Function) — no shared scope between them; helpers must be embedded per function.
module.exports = {
  search: async function (query, config) {
    try {
      if (query.trim().length < 2) {
        console.log('Query too short (min 2 chars)');
        return [];
      }
      const storefront = config.storefront || 'us';
      // The caller's lane (config.__lane: 'priority' for a play click,
      // 'background' for a cover lookup) for the host's MusicKit and iTunes
      // queues. A host without lanes ignores the extra argument.
      const lane = config && config.__lane;
      if (window.appleMusicSearchWithMusicKit) {
        return await window.appleMusicSearchWithMusicKit(query, storefront, 20, { lane: lane });
      }
      console.log('Searching Apple Music/iTunes for:', query);
      const response = await window.iTunesRateLimiter.fetch(
        'https://itunes.apple.com/search?term=' +
          encodeURIComponent(query) +
          '&media=music&entity=song&limit=20&country=' +
          storefront,
        lane === 'background' ? { background: true } : lane === 'priority' ? { priority: true } : undefined,
      );
      if (!response.ok) {
        console.error('iTunes search failed:', response.status);
        var unavailable = new Error('iTunes search failed: ' + response.status);
        unavailable.name = 'AppleMusicSearchUnavailable';
        unavailable.status = response.status;
        throw unavailable;
      }
      const data = await response.json();
      if (!data.results || data.results.length === 0) {
        console.log('No iTunes results found');
        return [];
      }
      const results = data.results.map(function (track) {
        return {
          id: 'applemusic-' + track.trackId,
          title: track.trackName,
          artist: track.artistName,
          album: track.collectionName || '',
          duration: Math.floor((track.trackTimeMillis || 0) / 1000),
          sources: ['applemusic'],
          appleMusicId: String(track.trackId),
          appleMusicUrl: track.trackViewUrl,
          albumArt: track.artworkUrl100 ? track.artworkUrl100.replace('100x100', '500x500') : null,
          previewUrl: track.previewUrl,
          genre: track.primaryGenreName,
          releaseDate: track.releaseDate,
          artistId: track.artistId,
          collectionId: track.collectionId,
          appleMusicAlbumUrl: track.collectionViewUrl || null,
          isStreamable: track.isStreamable,
        };
      });
      console.log('Found ' + results.length + ' Apple Music results');
      return results;
    } catch (error) {
      // An error is not "no results": an empty answer is cached as Apple
      // Music having no match for the track, so a refusal or an outage would
      // be remembered as a miss. Rethrown, every caller already catches it
      // (resolveTrack caches nothing for a resolver that threw).
      console.error('Apple Music search error:', error);
      throw error;
    }
  },
  // capabilities.recommendations (docs/architecture/plugins.md,
  // "Recommendations"): Apple Music's personal recommendations, GET
  // /v1/me/recommendations, through the host's account hook
  // (window.appleMusicPersonalRecommendations, which picks the user token Apple
  // accepts). Each of Apple's groups ("Playlists Made for You", "New Releases
  // for You", "More from <artist>", "<artist> Fans Like", genre and decade
  // picks) becomes a titled section of albums, playlists and songs; stations
  // (Parachord can't play them) and "Recently Played" (history, not a
  // recommendation) are left out, and a group of groups is flattened. Albums
  // carry Apple's releaseDate for the page's "Coming" badge. A host without
  // the hook (older apps, other platforms) is a quiet empty provider; a
  // refused or missing sign-in arrives as the hook's notReady error and is
  // rethrown, never answered as a miss.
  getRecommendations: async function (config) {
    if (typeof window === 'undefined' || typeof window.appleMusicPersonalRecommendations !== 'function') {
      return { sections: [] };
    }
    var body = await window.appleMusicPersonalRecommendations(30);
    var art = function (a) {
      var u = a && a.artwork && a.artwork.url;
      return u ? String(u).replace('{w}', '600').replace('{h}', '600').replace('{f}', 'jpg') : null;
    };
    // The personal mixes made from what the account already plays (Heavy
    // Rotation, Your Essentials, Favorites, Replay) aren't recommendations, so
    // they stay off the page, like Recently Played. Apple marks every personal
    // mix 'personal-mix' alike (Chill, Get Up! and New Music are discovery), so
    // these are told apart by name or URL slug, English only; Replay has its
    // own playlistType.
    var HISTORY_MIXES = ['heavy rotation', 'your essentials', 'favorites', 'favourites'];
    var isPlayHistoryMix = function (a) {
      if (a.playlistType === 'replay') return true;
      if (a.playlistType !== 'personal-mix') return false;
      var name = String(a.name || '').toLowerCase().replace(/ mix$/, '').trim();
      var slug = (String(a.url || '').match(/\/playlist\/([^/]+)\//) || [])[1] || '';
      slug = slug.replace(/-mix$/, '').replace(/-/g, ' ');
      return HISTORY_MIXES.indexOf(name) !== -1 || HISTORY_MIXES.indexOf(slug) !== -1;
    };
    var mapItem = function (c) {
      var a = c && c.attributes;
      if (!a || typeof a.name !== 'string' || !a.name.trim()) return null;
      if (c.type === 'albums') {
        return {
          type: 'album',
          id: 'applemusic-album-' + c.id,
          name: a.name,
          artist: a.artistName || '',
          imageUrl: art(a),
          url: a.url || null,
          releaseDate: a.releaseDate || null,
        };
      }
      if (c.type === 'playlists') {
        if (isPlayHistoryMix(a)) return null;
        var item = { type: 'playlist', id: 'applemusic-playlist-' + c.id, name: a.name, imageUrl: art(a), url: a.url || null };
        // The page's category from Apple's own playlistType; other types
        // carry none.
        var cats = { 'personal-mix': 'personal', 'editorial': 'editorial', 'user-shared': 'community' };
        var cat = Object.prototype.hasOwnProperty.call(cats, a.playlistType) ? cats[a.playlistType] : null;
        if (cat) item.category = cat;
        return item;
      }
      if (c.type === 'songs') {
        var song = { type: 'song', name: a.name, artist: a.artistName || '', imageUrl: art(a), url: a.url || null };
        if (a.durationInMillis) song.duration = Math.round(a.durationInMillis / 1000);
        if (a.isrc) song.isrc = a.isrc;
        return song;
      }
      return null;
    };
    var sections = [];
    var artistGroups = [];
    var addGroup = function (g, depth) {
      var ga = g && g.attributes;
      if (!ga || ga.kind === 'recently-played') return;
      var rel = g.relationships || {};
      var nested = rel.recommendations && rel.recommendations.data;
      if (Array.isArray(nested) && depth < 2) {
        nested.forEach(function (n) { addGroup(n, depth + 1); });
      }
      var contents = (rel.contents && rel.contents.data) || [];
      var items = contents.map(mapItem).filter(Boolean);
      if (!items.length) return;
      var title = (ga.title && ga.title.stringForDisplay) || 'Apple Music';
      var section = { id: 'applemusic:' + g.id, title: title, items: items };
      sections.push(section);
      var ids = ga.title && ga.title.contentIds;
      if (Array.isArray(ids) && ids.length === 1 && /^\d+$/.test(String(ids[0]))) {
        artistGroups.push({ artistId: String(ids[0]), section: section });
      }
    };
    ((body && body.data) || []).forEach(function (g) { addGroup(g, 0); });
    // "<artist> Fans Like" and "More from <artist>" carry the artist's catalog
    // id (title.contentIds, #1378), the one structured sign of what a group is
    // built around; the title is never read for it. Apple's public lookup names
    // them all in one request. Only an id it calls an artist counts, and with
    // no answer the groups keep no category, as before.
    if (artistGroups.length) {
      var controller = new AbortController();
      var timer = setTimeout(function () { controller.abort(); }, 5000);
      try {
        var lookupIds = artistGroups.map(function (a) { return a.artistId; })
          .filter(function (id, i, all) { return all.indexOf(id) === i; });
        var res = await fetch(
          'https://itunes.apple.com/lookup?id=' + lookupIds.join(',') +
            '&country=' + ((config && config.storefront) || 'us'),
          { signal: controller.signal },
        );
        if (!res.ok) throw new Error('HTTP ' + res.status);
        var found = await res.json();
        ((found && found.results) || []).forEach(function (r) {
          if (!r || r.wrapperType !== 'artist' || !r.artistName) return;
          artistGroups.forEach(function (a) {
            if (a.artistId !== String(r.artistId)) return;
            a.section.category = 'artist';
            a.section.seedArtist = r.artistName;
            // An item's own category overrides its section's, and Apple marks
            // most of these playlists editorial.
            a.section.items.forEach(function (item) { delete item.category; });
          });
        });
      } catch (e) {
        console.warn('[AppleMusic] recommendation artists not looked up:', e && e.message);
      } finally {
        clearTimeout(timer);
      }
    }
    console.log('[AppleMusic] recommendations', sections.length, 'sections');
    return { sections: sections };
  },
  // capabilities.historyMixes (docs/architecture/plugins.md, "History
  // mixes"): the personal mixes made from what the account already plays
  // (Heavy Rotation, Your Essentials, Favorites, Replay), which
  // getRecommendations leaves off the Recommendations page. Same source body
  // (window.appleMusicPersonalRecommendations) and same ids
  // (applemusic-playlist-<id>) as getRecommendations, so the page can drop a
  // mix by id. isPlayHistoryMix and HISTORY_MIXES are a verbatim copy of
  // getRecommendations' (functions materialize isolated, so a shared
  // module-scope helper would not survive the build); keep the two in step.
  // A host without the hook answers { mixes: [] }; a refused or missing
  // sign-in arrives as the hook's notReady error and is rethrown.
  getHistoryMixes: async function (config) {
    if (typeof window === 'undefined' || typeof window.appleMusicPersonalRecommendations !== 'function') {
      return { mixes: [] };
    }
    var body = await window.appleMusicPersonalRecommendations(30);
    var art = function (a) {
      var u = a && a.artwork && a.artwork.url;
      return u ? String(u).replace('{w}', '600').replace('{h}', '600').replace('{f}', 'jpg') : null;
    };
    var HISTORY_MIXES = ['heavy rotation', 'your essentials', 'favorites', 'favourites'];
    var isPlayHistoryMix = function (a) {
      if (a.playlistType === 'replay') return true;
      if (a.playlistType !== 'personal-mix') return false;
      var name = String(a.name || '').toLowerCase().replace(/ mix$/, '').trim();
      var slug = (String(a.url || '').match(/\/playlist\/([^/]+)\//) || [])[1] || '';
      slug = slug.replace(/-mix$/, '').replace(/-/g, ' ');
      return HISTORY_MIXES.indexOf(name) !== -1 || HISTORY_MIXES.indexOf(slug) !== -1;
    };
    var mixes = [];
    var seen = {};
    var addGroup = function (g, depth) {
      var ga = g && g.attributes;
      if (!ga) return;
      var rel = g.relationships || {};
      var nested = rel.recommendations && rel.recommendations.data;
      if (Array.isArray(nested) && depth < 2) {
        nested.forEach(function (n) { addGroup(n, depth + 1); });
      }
      var contents = (rel.contents && rel.contents.data) || [];
      contents.forEach(function (c) {
        var a = c && c.attributes;
        if (!a || c.type !== 'playlists' || !c.id) return;
        if (typeof a.name !== 'string' || !a.name.trim() || !a.url) return;
        if (!isPlayHistoryMix(a)) return;
        var id = 'applemusic-playlist-' + c.id;
        if (seen[id]) return;
        seen[id] = true;
        var d = a.description || {};
        var desc = String(d.short || d.standard || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
        var mix = { type: 'playlist', id: id, name: a.name, imageUrl: art(a), url: a.url };
        if (desc) mix.description = desc;
        mixes.push(mix);
      });
    };
    ((body && body.data) || []).forEach(function (g) { addGroup(g, 0); });
    console.log('[AppleMusic] history mixes', mixes.length);
    return { mixes: mixes };
  },
  resolve: async function (artist, track, album, config) {
    // The service's results, unfiltered: which one is the track is the app's
    // choice (parachord#1258 step 2), made by the shared matcher in
    // sync-providers/resolve-answer.js and track-match.js.
    //
    // What stays here is how to ask. One "artist + album" search, kept for a
    // minute, serves every track on an album, which spares iTunes' rate limit.
    // It ends the lookup only when it plainly holds this track on this album.
    // That is not a pick: when in doubt (another spelling, another album's copy
    // of the song), the "artist + title" search runs too and the app gets both
    // lists. Every row that ends it is one the app's gate accepts, or the track
    // would be lost without its own search (applemusic-resolve-list.test.js).
    //
    // Android runs this function too, so plain ranges and no property escape,
    // which would stop the whole function parsing on an engine without them.
    var letters = function (s) {
      return (s || '')
        .toString()
        .toLowerCase()
        .replace(/[\s!-\/:-@\[-`{-~\u2010-\u2027]/g, '');
    };
    // A name without the label after it: "(feat. B)", "- 2016 Remaster".
    var unlabelled = function (s) {
      return letters((s || '').toString().split(/ [(\[]| - /)[0]);
    };
    // An album's name without the edition labels Apple adds, "(Deluxe Edition)
    // [2001 Remaster]" or "- Single". Any other label stays: "Album (Live)" is not "Album".
    var EDITION = /(?: *[(\[][^)\]]*(?:deluxe|expanded|remaster|anniversary|edition|explicit|bonus)[^)\]]*[)\]])+ *$| - (?:single|ep) *$/i;
    var albumLetters = function (s) {
      return letters((s || '').toString().replace(EDITION, ''));
    };
    var wantArtist = letters(artist);
    var wantTitle = letters(track);
    var wantAlbum = albumLetters(album);
    var holdsTrack = function (rows) {
      if (!wantArtist || !wantTitle) return false;
      var byArtist = rows.filter(function (r) {
        return letters(r.artist).indexOf(wantArtist) !== -1;
      });
      var onAlbum = byArtist.filter(function (r) {
        return albumLetters(r.album) === wantAlbum;
      });
      // With no album of that plain name, the labelled one is the one asked
      // for: Apple has Nirvana's only as "MTV Unplugged In New York (Live
      // Acoustic)", and asking on would offer Nevermind's studio cuts.
      if (onAlbum.length === 0) {
        onAlbum = byArtist.filter(function (r) {
          return unlabelled(r.album) === wantAlbum;
        });
      }
      return onAlbum.some(function (r) {
        return letters(r.title) === wantTitle || unlabelled(r.title) === wantTitle;
      });
    };
    var albumResults = [];
    if (wantAlbum) {
      var cache = window._amAlbumCache || (window._amAlbumCache = {});
      var pending = window._amAlbumPending || (window._amAlbumPending = {});
      var albumKey = wantArtist + '|' + wantAlbum;
      if (cache[albumKey]) {
        albumResults = cache[albumKey];
      } else if (pending[albumKey]) {
        albumResults = await pending[albumKey];
      } else {
        pending[albumKey] = this.search(artist + ' ' + album, config);
        // A search that fails (iTunes refusing, a timeout) must leave the
        // pending map too: left there, every later track on the album would
        // await the same rejected search for the rest of the session.
        try {
          albumResults = await pending[albumKey];
        } finally {
          delete pending[albumKey];
        }
        cache[albumKey] = albumResults;
        setTimeout(function () {
          delete cache[albumKey];
        }, 60000);
      }
      if (holdsTrack(albumResults)) return albumResults;
    }
    // The title search's order is about this track, so it goes first.
    var results = await this.search(artist + ' ' + track, config);
    var seen = {};
    results.forEach(function (r) {
      seen[r.id] = true;
    });
    return results.concat(
      albumResults.filter(function (r) {
        return !seen[r.id];
      }),
    );
  },
  lookupUrl: async function (url, config) {
    try {
      console.log('Apple Music URL lookup:', url);
      var trackId = null;
      var albumIdMatch = url.match(/\/album\/[^/]+\/(\d+)/);
      var trackIdMatch = url.match(/[?&]i=(\d+)/);
      var songIdMatch = url.match(/\/song\/[^/]+\/(\d+)/);
      if (trackIdMatch) {
        trackId = trackIdMatch[1];
      } else if (songIdMatch) {
        trackId = songIdMatch[1];
      } else if (albumIdMatch && !trackIdMatch) {
        console.log('URL is for album, not track. Use lookupAlbum instead.');
        return null;
      }
      if (!trackId) {
        console.log('Could not extract track ID from URL');
        return null;
      }
      var storefront = config.storefront || 'us';
      if (window.appleMusicLookupSong) {
        return await window.appleMusicLookupSong(trackId, storefront);
      }
      var response = await window.iTunesRateLimiter.fetch(
        'https://itunes.apple.com/lookup?id=' + trackId + '&entity=song',
      );
      if (!response.ok) return null;
      var data = await response.json();
      if (!data.results || data.results.length === 0) return null;
      var track =
        data.results.find(function (r) {
          return r.wrapperType === 'track';
        }) || data.results[0];
      return {
        id: 'applemusic-' + track.trackId,
        title: track.trackName,
        artist: track.artistName,
        album: track.collectionName || '',
        duration: Math.floor((track.trackTimeMillis || 0) / 1000),
        sources: ['applemusic'],
        appleMusicId: String(track.trackId),
        appleMusicUrl: track.trackViewUrl || url,
        albumArt: track.artworkUrl100 ? track.artworkUrl100.replace('100x100', '500x500') : null,
        previewUrl: track.previewUrl,
        genre: track.primaryGenreName,
      };
    } catch (error) {
      console.error('Apple Music URL lookup error:', error);
      return null;
    }
  },
  // Album search for the catalog fallback (docs/architecture/plugins.md,
  // "searchAlbums"). Asks the host's appleMusicSearchAlbumsWithMusicKit for
  // Apple's catalog first: iTunes Search lags new releases by days or weeks
  // (and missed some albums for months). The hook returns null when it can't
  // reach the catalog, and then the public iTunes catalog answers, with no
  // Apple Music account or sign-in. Each result's url is a music.apple.com
  // album URL, which lookupAlbum below accepts.
  searchAlbums: async function (query, config) {
    try {
      var term =
        typeof query === 'string'
          ? query
          : [query && query.artist, query && query.title].filter(Boolean).join(' ');
      term = (term || '').trim();
      if (term.length < 2) return [];
      var storefront = (config && config.storefront) || 'us';
      var fetchAlbums = async function (t, limit) {
        if (window.appleMusicSearchAlbumsWithMusicKit) {
          var catalogAlbums = await window.appleMusicSearchAlbumsWithMusicKit(t, storefront, limit);
          if (Array.isArray(catalogAlbums)) return catalogAlbums;
        }
        var response = await window.iTunesRateLimiter.fetch(
          'https://itunes.apple.com/search?term=' +
            encodeURIComponent(t) +
            '&media=music&entity=album&limit=' +
            limit +
            '&country=' +
            storefront,
        );
        if (!response.ok) {
          console.warn('Apple Music album search failed:', response.status);
          return [];
        }
        var data = await response.json();
        return ((data && data.results) || [])
          .filter(function (a) {
            return a && a.collectionId && a.collectionName && a.collectionViewUrl;
          })
          .map(function (a) {
            return {
              id: 'applemusic-album-' + a.collectionId,
              name: a.collectionName,
              artist: a.artistName || '',
              albumArt: a.artworkUrl100 ? a.artworkUrl100.replace('100x100', '500x500') : null,
              releaseDate: a.releaseDate || null,
              trackCount: a.trackCount || null,
              url: a.collectionViewUrl,
            };
          });
      };
      var results = await fetchAlbums(term, 10);
      // A combined artist + title term can miss (iTunes matches it poorly),
      // so a miss is retried with the artist alone; the caller matches the
      // title.
      if (results.length === 0 && query && typeof query === 'object' && query.artist && query.title) {
        results = await fetchAlbums(String(query.artist).trim(), 50);
      }
      return results;
    } catch (error) {
      console.error('Apple Music album search error:', error);
      return [];
    }
  },
  lookupAlbum: async function (url, config) {
    try {
      console.log('Apple Music album lookup:', url);
      var albumIdMatch = url.match(/\/album\/[^/]+\/(\d+)/);
      if (!albumIdMatch) {
        console.log('Could not extract album ID from URL');
        return null;
      }
      var albumId = albumIdMatch[1];
      var storefront = config.storefront || 'us';
      if (window.appleMusicLookupAlbum) {
        var result = await window.appleMusicLookupAlbum(albumId, storefront);
        if (result) {
          result.url = url;
          return result;
        }
      }
      var response = await window.iTunesRateLimiter.fetch(
        'https://itunes.apple.com/lookup?id=' + albumId + '&entity=song&limit=200',
      );
      if (!response.ok) return null;
      var data = await response.json();
      if (!data.results || data.results.length === 0) return null;
      var albumInfo = data.results.find(function (r) {
        return r.wrapperType === 'collection';
      });
      var trackResults = data.results.filter(function (r) {
        return r.wrapperType === 'track';
      });
      var tracks = trackResults.map(function (track) {
        return {
          id: 'applemusic-' + track.trackId,
          title: track.trackName,
          artist: track.artistName,
          album: track.collectionName,
          duration: Math.floor((track.trackTimeMillis || 0) / 1000),
          sources: ['applemusic'],
          appleMusicId: String(track.trackId),
          appleMusicUrl: track.trackViewUrl,
          albumArt: track.artworkUrl100 ? track.artworkUrl100.replace('100x100', '500x500') : null,
          previewUrl: track.previewUrl,
          trackNumber: track.trackNumber,
          discNumber: track.discNumber,
        };
      });
      tracks.sort(function (a, b) {
        if (a.discNumber !== b.discNumber) return a.discNumber - b.discNumber;
        return a.trackNumber - b.trackNumber;
      });
      return {
        id: 'applemusic-album-' + albumId,
        name: albumInfo ? albumInfo.collectionName : 'Unknown Album',
        artist: albumInfo ? albumInfo.artistName : tracks[0] ? tracks[0].artist : 'Unknown Artist',
        albumArt:
          albumInfo && albumInfo.artworkUrl100
            ? albumInfo.artworkUrl100.replace('100x100', '500x500')
            : null,
        releaseDate: albumInfo ? albumInfo.releaseDate : null,
        trackCount: albumInfo ? albumInfo.trackCount : tracks.length,
        tracks: tracks,
        url: url,
      };
    } catch (error) {
      console.error('Apple Music album lookup error:', error);
      return null;
    }
  },
  lookupPlaylist: async function (url, config) {
    try {
      console.log('Apple Music playlist lookup:', url);
      var playlistIdMatch = url.match(/\/playlist\/[^/]+\/(pl\.[a-zA-Z0-9-]+)/);
      if (!playlistIdMatch) {
        console.log('Could not extract playlist ID from URL');
        return null;
      }
      var playlistId = playlistIdMatch[1];
      var storefront = config.storefront || 'us';
      if (window.appleMusicLookupPlaylist) {
        var result = await window.appleMusicLookupPlaylist(playlistId, storefront);
        if (result) {
          result.url = url;
          return result;
        }
      }
      console.log('MusicKit not available for playlist lookup');
      return null;
    } catch (error) {
      console.error('Apple Music playlist lookup error:', error);
      return null;
    }
  },
  play: async function (track, config) {
    console.log('[AppleMusic] Play called, track:', {
      id: track.id,
      appleMusicId: track.appleMusicId,
      hasUrl: !!track.appleMusicUrl,
    });
    var nativePlaySucceeded = false;
    if (window.electron && window.electron.musicKit && track.appleMusicId) {
      try {
        var authStatus = await window.electron.musicKit.checkAuth();
        console.log('[AppleMusic] Native auth status:', authStatus);
        if (authStatus.success && authStatus.authorized) {
          console.log('[AppleMusic] Playing via native MusicKit:', track.appleMusicId);
          // _startAt: a resumed track starts where it was. The helper answers
          // startTime when it applied it (an older one starts at 0:00), and
          // _startedAt tells the host, which then skips its own seek.
          var startAt = track._startAt > 0 ? track._startAt : 0;
          var playResult = startAt > 0
            ? await window.electron.musicKit.play(track.appleMusicId, startAt)
            : await window.electron.musicKit.play(track.appleMusicId);
          console.log('[AppleMusic] Native play result:', JSON.stringify(playResult));
          if (playResult.success) {
            if (startAt > 0 && playResult.startTime === startAt) track._startedAt = startAt;
            return true;
          }
          var errMsg = playResult.error || '';
          if (errMsg.indexOf('error 6') !== -1) {
            console.log(
              '[AppleMusic] Native MusicKit error 6 (system media session not ready). Open Music.app once to fix, or playback will use next available source.',
            );
            if (!window._appleMusicError6Notified) {
              window._appleMusicError6Notified = true;
              window.dispatchEvent(new CustomEvent('applemusic-session-error'));
            }
          } else {
            console.log('[AppleMusic] Native MusicKit play failed:', errMsg);
          }
          console.log('[AppleMusic] Native MusicKit play failed, falling back to MusicKit JS');
        }
      } catch (e) {
        console.log('[AppleMusic] Native MusicKit error:', e);
      }
    }
    if (!nativePlaySucceeded) {
      var musicKitWeb = window.getMusicKitWeb ? window.getMusicKitWeb() : null;
      if (musicKitWeb && track.appleMusicId) {
        var authCooldownMs = 300000;
        var lastAuthFailAt = window._appleMusicWebAuthFailedAt || 0;
        var inAuthCooldown = lastAuthFailAt && Date.now() - lastAuthFailAt < authCooldownMs;
        if (inAuthCooldown) {
          console.log(
            '[AppleMusic] Skipping MusicKit JS — auth failed ' +
              Math.round((Date.now() - lastAuthFailAt) / 1000) +
              's ago, cooling down',
          );
        } else {
          var status = musicKitWeb.getAuthStatus();
          if (!status.configured && window.electron && window.electron.config) {
            try {
              var devToken = await window.electron.config.get('MUSICKIT_DEVELOPER_TOKEN');
              if (devToken) {
                console.log('[AppleMusic] Auto-configuring MusicKit JS with developer token');
                await musicKitWeb.configure(devToken, 'Parachord', '1.0.0');
                status = musicKitWeb.getAuthStatus();
              }
            } catch (cfgErr) {
              console.log('[AppleMusic] MusicKit JS auto-configure failed:', cfgErr.message);
            }
          }
          console.log('[AppleMusic] MusicKit JS status:', status);
          if (
            status.configured &&
            !status.authorized &&
            window.electron &&
            window.electron.platform === 'darwin'
          ) {
            try {
              console.log('[AppleMusic] MusicKit JS not authorized, requesting authorization...');
              await musicKitWeb.authorize();
              status = musicKitWeb.getAuthStatus();
              console.log('[AppleMusic] MusicKit JS auth result:', status);
            } catch (authErr) {
              console.log('[AppleMusic] MusicKit JS authorization failed:', authErr.message);
              window._appleMusicWebAuthFailedAt = Date.now();
            }
          } else if (status.configured && !status.authorized) {
            console.log(
              '[AppleMusic] MusicKit JS not authorized; skipping popup on non-macOS (sign in from Apple Music’s settings). Answering false so the next source plays.',
            );
          }
          if (status.configured && status.authorized) {
            window._appleMusicWebAuthFailedAt = 0;
            try {
              console.log('[AppleMusic] Playing via MusicKit JS:', track.appleMusicId);
              await musicKitWeb.play(track.appleMusicId);
              console.log('[AppleMusic] MusicKit JS playback started');
              return true;
            } catch (mkError) {
              console.log('[AppleMusic] MusicKit JS play failed:', mkError.message);
            }
          }
        }
      }
    }
    // No preview fallback (2026-12): it played the track's 30 seconds and
    // answered true, so the app counted a preview as the track and never
    // tried another service. A play that can't be the whole track fails, and
    // the engine plays the next source.
    console.log('[AppleMusic] All playback methods failed, returning false to try next source');
    return false;
  },
  // The charts capability (#1539 step 3): Apple's public most-played feeds
  // (no account needed), moved out of app.js (loadCharts,
  // loadAppleMusicSongsCharts). query: { kind: 'tracks' | 'albums', country,
  // limit? }. Apple has no global chart, so a query without a country (or a
  // kind it doesn't chart) is null; the manifest's top-level `charts` lists
  // the countries. Answers [{ title, artist, albumArt, url, genres,
  // releaseDate }], most played first. Each try gives up after 5 s and a
  // failed first try is tried once more (a stalled request left Pop of the
  // Tops loading for good, #1493); a failure THROWS.
  getCharts: async function (query, config) {
    var kind = query && query.kind;
    if (kind !== 'tracks' && kind !== 'albums') return null;
    var country = String((query && query.country) || '').toLowerCase();
    if (!/^[a-z]{2}$/.test(country)) return null;
    var limit = Math.max(1, Math.min(100, Number(query.limit) || 50));
    var size = limit <= 10 ? 10 : (limit <= 25 ? 25 : (limit <= 50 ? 50 : 100));
    var url = 'https://rss.marketingtools.apple.com/api/v2/' + country + '/music/most-played/' + size + '/' +
      (kind === 'tracks' ? 'songs' : 'albums') + '.json';
    var once = async function () {
      var controller = new AbortController();
      var timer = setTimeout(function () { controller.abort(); }, 5000);
      try {
        // no-store: on a cold start the HTTP cache could hold this request
        // until it timed out.
        var response = await fetch(url, { signal: controller.signal, cache: 'no-store' });
        if (!response.ok) throw new Error('Apple Music chart failed: ' + response.status);
        return await response.json();
      } finally {
        clearTimeout(timer);
      }
    };
    var data;
    try {
      data = await once();
    } catch (_firstError) {
      data = await once();
    }
    var results = (data && data.feed && data.feed.results) || [];
    return results.filter(function (item) {
      return item && item.name && item.artistName;
    }).slice(0, limit).map(function (item) {
      var art = item.artworkUrl100 || '';
      return {
        title: item.name,
        artist: item.artistName,
        albumArt: art ? (kind === 'tracks' ? art.replace('100x100', '600x600') : art.replace('100x100bb', '300x300bb')) : undefined,
        url: item.url || undefined,
        genres: (item.genres || []).map(function (g) { return g && g.name; }).filter(function (g) { return g && g !== 'Music'; }),
        releaseDate: item.releaseDate || undefined
      };
    });
  },
  // The artistReleases capability (#1539 step 2): the artist page's
  // discography from Apple's catalog when MusicBrainz is slow or doesn't know
  // the artist, moved out of app.js (fetchArtistFromMusicKit). Needs the
  // host's MusicKit instance (the developer token, not a sign-in). artist:
  // { name }. Answers { artist: { name }, releases: [{ id, title, date,
  // releaseType, albumArt }] } with Apple's album ids (the app prefixes them
  // "applemusic-"), or null when Apple doesn't know the artist. MusicKit not
  // ready, or a failed request, THROWS.
  getArtistReleases: async function (artist, config) {
    var name = artist && typeof artist.name === 'string' ? artist.name.trim() : '';
    if (!name) return null;
    var musicKitWeb = window.getMusicKitWeb ? window.getMusicKitWeb() : null;
    if (!musicKitWeb || !musicKitWeb.isConfigured || !musicKitWeb.musicKit) {
      throw new Error('Apple Music artist releases: MusicKit not ready');
    }
    var storefront = (config && config.storefront) || 'us';
    // The result whose name is the asked one: the same name ignoring case,
    // else every word of the shorter name in the longer, else the first. The
    // app checks the name again, so this only chooses among the results.
    var lower = function (s) { return String(s || '').trim().toLowerCase(); };
    var words = function (s) {
      var out = lower(s);
      try { out = out.normalize('NFD').replace(/[̀-ͯ]/g, ''); } catch (_e) { /* old engines */ }
      return out.replace(/\s*\(\d+\)$/, '').replace(/[^a-z0-9\s]/g, '').split(/\s+/).filter(Boolean);
    };
    var sameWords = function (a, b) {
      var x = words(a);
      var y = words(b);
      var shorter = x.length <= y.length ? x : y;
      var longer = x.length <= y.length ? y : x;
      return shorter.length > 0 && shorter.every(function (w) { return longer.indexOf(w) !== -1; });
    };
    var pickArtist = function (list, nameOf) {
      return list.find(function (a) { return lower(nameOf(a)) === lower(name); })
        || list.find(function (a) { return sameWords(nameOf(a), name); })
        || list[0] || null;
    };
    var api = musicKitWeb.musicKit.api;
    var search = await api.music('/v1/catalog/' + storefront + '/search', { term: name, types: 'artists', limit: 5 });
    var artists = (search && search.data && search.data.results && search.data.results.artists && search.data.results.artists.data) || [];
    var found = pickArtist(artists, function (a) { return a && a.attributes && a.attributes.name; });
    if (!found || !found.id) return null;
    var albums = await api.music('/v1/catalog/' + storefront + '/artists/' + found.id + '/albums', { limit: 100 });
    var releases = ((albums && albums.data && albums.data.data) || []).filter(function (a) {
      return a && a.id && a.attributes && a.attributes.name;
    }).map(function (a) {
      var attrs = a.attributes;
      var art = attrs.artwork && attrs.artwork.url;
      return {
        id: a.id,
        title: attrs.name,
        date: attrs.releaseDate || null,
        releaseType: attrs.isSingle ? 'single' : (attrs.isCompilation ? 'compilation' : 'album'),
        albumArt: art ? art.replace('{w}', '500').replace('{h}', '500') : null
      };
    });
    return { artist: { name: found.attributes.name }, releases: releases };
  },
  // The one place this plug-in reaches the host through the contract
  // (docs/architecture/plugins.md "The plug-in host contract"): a bridge it
  // declares in its manifest, or null. `musicKit` is optional: a host
  // without it (the phones today, an older desktop) leaves loves off.
  hostBridge: function (name) {
    return this.host ? this.host[name] || null : null;
  },
  // Loves (Parachord/parachord#1559 step 5): a song you love in Parachord is
  // favourited in Apple Music when "Push favorites to Apple Music" is on.
  // Apple's API calls it a personal rating of 1 (Love was renamed Favorite in
  // the Music app); the manifest's `loves` says so with the verb "Favorite".
  // The song is named by its catalog id (needs: 'serviceId'), so the host
  // finds it first and hands it in track.sources[this plug-in]. Apple can't
  // list your favourites by id-less request, so there's no import
  // (canImport: false). Never a dislike, never a removal.
  isSignedIn: async function () {
    var musicKit = this.hostBridge('musicKit');
    return !!(musicKit && (await musicKit.isSignedIn()));
  },
  loveTrack: async function (track, config) {
    var pluginId = this.id || 'applemusic';
    var sources = track && track.sources && typeof track.sources === 'object' && !Array.isArray(track.sources) ? track.sources : null;
    var source = sources ? sources[pluginId] : null;
    var songId = (source && source.appleMusicId) || null;
    if (!songId && source && typeof source.id === 'string' && source.id.indexOf('applemusic-') === 0) {
      songId = source.id.slice('applemusic-'.length);
    }
    if (!songId) return { ok: false, reason: 'no-match' };
    var musicKit = this.hostBridge('musicKit');
    if (!musicKit || typeof musicKit.favoriteSong !== 'function') {
      throw new Error('This app can’t favorite songs in Apple Music');
    }
    var result = await musicKit.favoriteSong(String(songId));
    if (result && result.ok === true) return { ok: true, ref: String(songId) };
    return { ok: false, reason: 'no-match' };
  },
  init: async function (config) {
    console.log('Apple Music resolver initialized');
    if (config.developerToken && window.getMusicKitWeb) {
      console.log('[AppleMusic] Configuring MusicKit JS with developer token');
      try {
        var musicKitWeb = window.getMusicKitWeb();
        await musicKitWeb.configure(config.developerToken, 'Parachord', '1.0.0');
        console.log('[AppleMusic] MusicKit JS configured successfully');
        var status = musicKitWeb.getAuthStatus();
        if (!status.authorized) {
          console.log('[AppleMusic] MusicKit JS not authorized yet - will prompt on first play');
        }
      } catch (configError) {
        console.error('[AppleMusic] Failed to configure MusicKit JS:', configError);
      }
    }
    if (window.electron && window.electron.musicKit) {
      window.electron.musicKit.isAvailable().then(function (avail) {
        if (avail) {
          console.log('Native MusicKit available for Apple Music playback');
        }
      });
    }
  },
  cleanup: async function () {
    console.log('Apple Music resolver cleanup');
    var musicKitWeb = window.getMusicKitWeb ? window.getMusicKitWeb() : null;
    if (musicKitWeb) {
      try {
        await musicKitWeb.stop();
      } catch (e) {}
    }
  },
};
