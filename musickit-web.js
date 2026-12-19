/**
 * MusicKit JS Integration for Apple Music
 *
 * Provides full Apple Music streaming via MusicKit JS in the renderer process.
 * Requires a MusicKit Developer Token (JWT) from Apple Developer account.
 */

class MusicKitWeb {
  constructor() {
    this.musicKit = null;
    this.isConfigured = false;
    this.isAuthorized = false;
    this.developerToken = null;
    this.loadPromise = null;
    // Tracks the token value most recently used in a late re-injection
    // attempt (see getAuthStatus). One attempt per distinct token keeps
    // us from looping if the SDK truly won't honor injection, while
    // still letting a fresh post-reauth token try once.
    // One play at a time, newest wins (_runPlay).
    this._playChain = Promise.resolve();
    this._playIntent = 0;
    this._pauseIntent = 0;
    this._lastLateInjectionToken = null;
    // MusicKit's stream bitrate, from the global Quality setting
    // (setQuality); applied after every configure.
    this.preferredBitrate = null;
  }

  /**
   * Follow the global Quality setting (Settings › General › Playback
   * Quality, store key playback_quality). MusicKit JS has two bitrates, so
   * 'saver' picks the standard one and every other level the high one.
   * The settings stay global; this is where Apple Music reads them.
   */
  setQuality(quality) {
    this.preferredBitrate = musicKitBitrateForQuality(quality);
    this._applyBitrate();
  }

  _applyBitrate() {
    const mk = this.musicKit;
    if (!mk || this.preferredBitrate == null) return;
    try {
      if (!('bitrate' in mk)) {
        console.log('[MusicKitWeb] This MusicKit has no bitrate setting; playing at its default');
        return;
      }
      mk.bitrate = this.preferredBitrate;
      console.log(`[MusicKitWeb] Bitrate set to ${this.preferredBitrate} (reads back ${mk.bitrate})`);
    } catch (e) {
      console.warn('[MusicKitWeb] Could not set the bitrate:', e && e.message);
    }
  }

  /**
   * Load MusicKit JS library from Apple's CDN
   */
  async loadLibrary() {
    if (this.loadPromise) {
      return this.loadPromise;
    }

    if (window.MusicKit) {
      console.log('[MusicKitWeb] Library already loaded');
      return true;
    }

    this.loadPromise = new Promise((resolve, reject) => {
      console.log('[MusicKitWeb] Loading MusicKit JS library...');

      const script = document.createElement('script');
      script.src = 'https://js-cdn.music.apple.com/musickit/v3/musickit.js';
      script.async = true;
      script.crossOrigin = 'anonymous';

      script.onload = () => {
        console.log('[MusicKitWeb] Library loaded successfully');
        resolve(true);
      };

      script.onerror = (error) => {
        console.error('[MusicKitWeb] Failed to load library:', error);
        this.loadPromise = null;
        reject(new Error('Failed to load MusicKit JS'));
      };

      document.head.appendChild(script);
    });

    return this.loadPromise;
  }

  /**
   * Configure MusicKit with developer token.
   *
   * @param {string} developerToken — JWT MusicKit dev token
   * @param {string} appName
   * @param {string} appBuild
   * @param {string=} userToken — Optional Music-User-Token. If provided, we
   *   try to inject it post-configure to skip the popup-based authorize()
   *   flow. This is the path used after our Cider-style auth window
   *   completes (parachord#834): the cookies + user token were harvested
   *   from a sign-in session on beta.music.apple.com, persisted to
   *   localStorage + electron-store, and on subsequent boots we want
   *   MusicKit to start already-authorized rather than pop a fresh
   *   sign-in window.
   *
   *   Why this is needed: MusicKit JS v3 (CDN-loaded `musickit.js`) and
   *   the internal `webPlayer.js` Apple loads on beta.music.apple.com are
   *   DIFFERENT bundles. Cider's docs claim the CDN MusicKit reads
   *   `music.ampwebplay.media-user-token` from localStorage on init —
   *   moop250's evidence on Arch suggests this isn't reliably true (at
   *   least not for our developer token / sourceType configuration). So
   *   we inject the token explicitly as a fallback.
   */
  async configure(developerToken, appName = 'Parachord', appBuild = '1.0.0', userToken = null) {
    if (!developerToken) {
      throw new Error('Developer token is required');
    }

    this.developerToken = developerToken;

    // Load library if not loaded
    await this.loadLibrary();

    if (!window.MusicKit) {
      throw new Error('MusicKit JS not available');
    }

    try {
      // Build configuration object with explicit app name
      const musicKitConfig = {
        developerToken: developerToken,
        app: {
          name: 'Parachord',
          build: '1.0.0',
        },
        sourceType: 24, // Web player source type
        // MusicKit otherwise shows its own dialog for every playback error
        // (a play another play interrupted read "The play() request was
        // interrupted by a call to pause()"). Parachord handles a failed
        // play itself: the plug-in falls back, the engine tries another
        // source.
        suppressErrorDialog: true,
      };

      // Debug: Log the full configuration to verify app name is correct
      console.log('[MusicKitWeb] Configuring MusicKit with config:', JSON.stringify({
        ...musicKitConfig,
        developerToken: musicKitConfig.developerToken.substring(0, 20) + '...' // Truncate token for privacy
      }, null, 2));

      this.musicKit = await window.MusicKit.configure(musicKitConfig);

      this.isConfigured = true;
      this._applyBitrate();
      const initialAuth = this.musicKit.isAuthorized;
      console.log(`[MusicKitWeb] Configured. isAuthorized at configure: ${initialAuth}`);

      // Inject user token if provided (parachord#834). Attempts a few API
      // shapes since MusicKit JS v3 doesn't have one canonical "set this"
      // method documented publicly. Order them by safety: property
      // assignment first (idempotent if the SDK uses a setter); then
      // setMusicUserToken if present; then setUserToken (legacy v2 API
      // some bundles still expose). All three are wrapped in try/catch —
      // failing one shouldn't take down the others.
      //
      // Inject whenever MusicKit holds a different token, not only when it
      // starts signed out: MusicKit restores its own stored copy at configure,
      // and until 2026-11 a stale copy (Apple answered 403 to every /v1/me
      // call) won over every fresh sign-in because it already counted as
      // authorized. The caller's token is the one of record; the caller also
      // writes it into MusicKit's slot first (syncMusicKitTokenSlots in
      // src/renderer/lib/apple-music-user-token.js).
      // A caller that passes no token (the plug-in configuring on a first
      // play) gets the app's copy, the one of record: without it MusicKit
      // came up with whatever it had restored, or signed out.
      if (!userToken) {
        try {
          userToken = (typeof localStorage !== 'undefined' && localStorage.getItem('musickit_user_token')) || null;
        } catch (_e) { userToken = null; }
      }
      if (userToken && this.musicKit.musicUserToken !== userToken) {
        console.log(`[MusicKitWeb] Attempting userToken injection (token length: ${userToken.length})`);
        try {
          this.musicKit.musicUserToken = userToken;
          console.log(`[MusicKitWeb] After .musicUserToken = …, isAuthorized: ${this.musicKit.isAuthorized}`);
        } catch (e) {
          console.warn('[MusicKitWeb] .musicUserToken assignment threw:', e && e.message ? e.message : e);
        }
        try {
          if (typeof this.musicKit.setMusicUserToken === 'function') {
            this.musicKit.setMusicUserToken(userToken);
            console.log(`[MusicKitWeb] After setMusicUserToken(), isAuthorized: ${this.musicKit.isAuthorized}`);
          }
        } catch (e) {
          console.warn('[MusicKitWeb] setMusicUserToken() threw:', e && e.message ? e.message : e);
        }
        try {
          if (typeof this.musicKit.setUserToken === 'function') {
            this.musicKit.setUserToken(userToken);
            console.log(`[MusicKitWeb] After setUserToken(), isAuthorized: ${this.musicKit.isAuthorized}`);
          }
        } catch (e) {
          console.warn('[MusicKitWeb] setUserToken() threw:', e && e.message ? e.message : e);
        }
      }

      this.isAuthorized = this.musicKit.isAuthorized;

      console.log(`[MusicKitWeb] Configured successfully, final isAuthorized: ${this.isAuthorized}`);

      // Set up event listeners
      this.setupEventListeners();

      return true;
    } catch (error) {
      console.error('[MusicKitWeb] Configuration failed:', error);
      throw error;
    }
  }

  /**
   * Set up MusicKit event listeners
   */
  setupEventListeners() {
    if (!this.musicKit) return;

    // Authorization status change
    this.musicKit.addEventListener('authorizationStatusDidChange', (event) => {
      this.isAuthorized = this.musicKit.isAuthorized;
      console.log('[MusicKitWeb] Authorization status changed:', this.isAuthorized);
      window.dispatchEvent(new CustomEvent('musickit-auth-change', {
        detail: { authorized: this.isAuthorized }
      }));
    });

    // Playback state changes
    this.musicKit.addEventListener('playbackStateDidChange', (event) => {
      const state = this.musicKit.playbackState;
      console.log('[MusicKitWeb] Playback state changed:', state);
      window.dispatchEvent(new CustomEvent('musickit-playback-state', {
        detail: { state }
      }));
      // A natural end of track is state 5 (PlaybackStates.ended): the SDK
      // sets it only from the media element's own "ended" event, and skips
      // that once the element was cleaned up for a track change, so a pause,
      // stop, seek or skip never produces it. app.js advances the queue on
      // musickit-track-ended. The SDK the app loads has no
      // mediaItemDidEndPlaying event (the name isn't in the bundle), which is
      // what this used to listen for, so an Apple Music track playing here
      // just stopped at its end (#1672). Don't add that listener back as a
      // fallback: if Apple restored the event, both would fire on every end
      // and the queue would skip a track.
      if (state === 5) {
        console.log('[MusicKitWeb] Track ended');
        window.dispatchEvent(new CustomEvent('musickit-track-ended'));
      }
    });

    // Now playing item changed
    this.musicKit.addEventListener('nowPlayingItemDidChange', (event) => {
      const item = this.musicKit.nowPlayingItem;
      console.log('[MusicKitWeb] Now playing changed:', item?.title);
      window.dispatchEvent(new CustomEvent('musickit-now-playing', {
        detail: { item }
      }));
    });

    // Playback time changed
    this.musicKit.addEventListener('playbackTimeDidChange', (event) => {
      window.dispatchEvent(new CustomEvent('musickit-time-update', {
        detail: {
          currentTime: this.musicKit.currentPlaybackTime,
          duration: this.musicKit.currentPlaybackDuration
        }
      }));
    });
  }

  /**
   * Request user authorization (Apple ID sign-in)
   */
  async authorize({ fresh = false } = {}) {
    if (!this.musicKit) {
      throw new Error('MusicKit not configured');
    }

    try {
      // MusicKit's authorize() resolves with the token it already holds when
      // it counts itself authorized, without asking Apple. After Apple has
      // refused that token, `fresh` signs out first so this is a real sign-in.
      if (fresh && this.musicKit.isAuthorized) {
        console.log('[MusicKitWeb] Signing out the refused token before authorizing again');
        try { await this.musicKit.unauthorize(); } catch (_e) { /* best effort */ }
      }
      console.log('[MusicKitWeb] Requesting authorization...');
      const musicUserToken = await this.musicKit.authorize();
      this.isAuthorized = true;
      // Persist user token for sync and future sessions
      if (typeof localStorage !== 'undefined' && musicUserToken) {
        localStorage.setItem('musickit_user_token', musicUserToken);
      }
      console.log('[MusicKitWeb] Authorization successful');
      return { authorized: true, userToken: musicUserToken };
    } catch (error) {
      console.error('[MusicKitWeb] Authorization failed:', error);
      throw error;
    }
  }

  /**
   * Sign out
   */
  async unauthorize() {
    if (!this.musicKit) return;

    try {
      await this.musicKit.unauthorize();
      this.isAuthorized = false;
      console.log('[MusicKitWeb] Signed out');
    } catch (error) {
      console.error('[MusicKitWeb] Sign out failed:', error);
    }
  }

  /**
   * Check authorization status
   */
  getAuthStatus() {
    // Query live MusicKit authorization state instead of relying on cached
    // this.isAuthorized, which can become stale if the user's session expires
    // or authorization is revoked externally (e.g. via System Settings).
    if (this.musicKit) {
      // Late re-injection (parachord#882). On Linux and Windows the
      // CDN-loaded MusicKit JS v3 bundle frequently reports
      // isAuthorized=false after configure even though the three injection
      // paths (musicUserToken setter / setMusicUserToken / setUserToken)
      // ran cleanly, leaving the .axe play path to fall through to the 30s
      // preview. If we still have a stored user token from the auth-window
      // cookie handoff, try the same three paths again right now — at
      // play time (every play calls getAuthStatus first), the SDK's
      // internal state is fully initialized in a way configure-time
      // injection sometimes raced ahead of. Keyed on the token value so
      // we retry once per distinct token (a fresh post-reauth token gets
      // its own attempt) without looping when the SDK genuinely won't
      // honor injection.
      if (!this.musicKit.isAuthorized && typeof localStorage !== 'undefined') {
        let storedToken = null;
        try { storedToken = localStorage.getItem('musickit_user_token'); } catch (_e) { /* ignore */ }
        if (storedToken && storedToken !== this._lastLateInjectionToken) {
          this._lastLateInjectionToken = storedToken;
          console.log('[MusicKitWeb] Late re-injection: SDK reports not authorized but stored token present');
          try {
            this.musicKit.musicUserToken = storedToken;
            console.log(`[MusicKitWeb] After late .musicUserToken =, isAuthorized: ${this.musicKit.isAuthorized}`);
          } catch (e) {
            console.warn('[MusicKitWeb] Late .musicUserToken = threw:', e && e.message ? e.message : e);
          }
          try {
            if (typeof this.musicKit.setMusicUserToken === 'function') {
              this.musicKit.setMusicUserToken(storedToken);
              console.log(`[MusicKitWeb] After late setMusicUserToken(), isAuthorized: ${this.musicKit.isAuthorized}`);
            }
          } catch (e) {
            console.warn('[MusicKitWeb] Late setMusicUserToken() threw:', e && e.message ? e.message : e);
          }
          try {
            if (typeof this.musicKit.setUserToken === 'function') {
              this.musicKit.setUserToken(storedToken);
              console.log(`[MusicKitWeb] After late setUserToken(), isAuthorized: ${this.musicKit.isAuthorized}`);
            }
          } catch (e) {
            console.warn('[MusicKitWeb] Late setUserToken() threw:', e && e.message ? e.message : e);
          }
        }
      }
      this.isAuthorized = this.musicKit.isAuthorized;
    }
    return {
      configured: this.isConfigured,
      authorized: this.isAuthorized,
      hasDeveloperToken: !!this.developerToken
    };
  }

  /**
   * Play a song by Apple Music catalog ID
   */
  // One play at a time, newest wins. Two setQueue calls in flight together
  // broke playback: the second cut into the first's play() ("interrupted by
  // a call to pause()") and the first, landing late, left MusicKit stopped.
  // Each play waits for the one before it; when its turn comes, it runs only
  // if no newer play or pause was asked for meanwhile. A play already
  // running when a pause comes (handlePlay pauses MusicKit before every
  // play, whatever engine plays next) is paused once its setQueue lands, so
  // it can't start Apple Music under another engine. Answers
  // { playing: true } or { playing: false, superseded: true }.
  _runPlay(label, run) {
    const intent = ++this._playIntent;
    const turn = this._playChain.catch(() => {}).then(async () => {
      if (intent !== this._playIntent) {
        console.log(`[MusicKitWeb] Skipping ${label}: a newer play or a pause came first`);
        return { playing: false, superseded: true };
      }
      const result = await run();
      if (this._pauseIntent > intent) {
        console.log(`[MusicKitWeb] ${label} landed after a pause; pausing it`);
        try { await this.musicKit.pause(); } catch (e) { /* not playing */ }
        return { playing: false, superseded: true };
      }
      return result;
    });
    this._playChain = turn;
    return turn;
  }

  async play(songId) {
    if (!this.musicKit) {
      throw new Error('MusicKit not configured');
    }

    if (!this.isAuthorized) {
      throw new Error('Not authorized - call authorize() first');
    }

    return this._runPlay(`song ${songId}`, async () => {
      try {
        console.log('[MusicKitWeb] Playing song:', songId);

        // Set the queue to the song
        await this.musicKit.setQueue({
          song: songId,
          startPlaying: true
        });

        return { playing: true, songId };
      } catch (error) {
        console.error('[MusicKitWeb] Play failed:', error);
        throw error;
      }
    });
  }

  /**
   * Play multiple songs (queue)
   */
  async playQueue(songIds, startIndex = 0) {
    if (!this.musicKit) {
      throw new Error('MusicKit not configured');
    }

    if (!this.isAuthorized) {
      throw new Error('Not authorized');
    }

    return this._runPlay(`a queue of ${songIds.length}`, async () => {
      try {
        console.log('[MusicKitWeb] Setting queue with', songIds.length, 'songs');

        await this.musicKit.setQueue({
          songs: songIds,
          startWith: startIndex,
          startPlaying: true
        });

        return { playing: true, queueLength: songIds.length };
      } catch (error) {
        console.error('[MusicKitWeb] Play queue failed:', error);
        throw error;
      }
    });
  }

  /**
   * Pause playback
   */
  async pause() {
    if (!this.musicKit) return;
    // A pause overtakes any play still waiting its turn, and one still
    // running pauses itself when it lands (_runPlay).
    this._pauseIntent = ++this._playIntent;

    try {
      await this.musicKit.pause();
      return { paused: true };
    } catch (error) {
      console.error('[MusicKitWeb] Pause failed:', error);
      throw error;
    }
  }

  /**
   * Resume playback
   */
  async resume() {
    if (!this.musicKit) return;

    try {
      await this.musicKit.play();
      return { playing: true };
    } catch (error) {
      console.error('[MusicKitWeb] Resume failed:', error);
      throw error;
    }
  }

  /**
   * Stop playback
   */
  async stop() {
    if (!this.musicKit) return;
    this._pauseIntent = ++this._playIntent;

    try {
      await this.musicKit.stop();
      return { stopped: true };
    } catch (error) {
      console.error('[MusicKitWeb] Stop failed:', error);
      throw error;
    }
  }

  /**
   * Skip to next track
   */
  async skipToNext() {
    if (!this.musicKit) return;

    try {
      await this.musicKit.skipToNextItem();
      return { skipped: 'next' };
    } catch (error) {
      console.error('[MusicKitWeb] Skip next failed:', error);
      throw error;
    }
  }

  /**
   * Skip to previous track
   */
  async skipToPrevious() {
    if (!this.musicKit) return;

    try {
      await this.musicKit.skipToPreviousItem();
      return { skipped: 'previous' };
    } catch (error) {
      console.error('[MusicKitWeb] Skip previous failed:', error);
      throw error;
    }
  }

  /**
   * Seek to position (in seconds)
   */
  async seek(position) {
    if (!this.musicKit) return;

    try {
      await this.musicKit.seekToTime(position);
      return { position };
    } catch (error) {
      console.error('[MusicKitWeb] Seek failed:', error);
      throw error;
    }
  }

  /**
   * Set volume (0.0 to 1.0)
   */
  setVolume(volume) {
    if (!this.musicKit) return;

    this.musicKit.volume = Math.max(0, Math.min(1, volume));
    return { volume: this.musicKit.volume };
  }

  /**
   * Get current playback state
   */
  getPlaybackState() {
    if (!this.musicKit) {
      return { state: 'none', position: 0, duration: 0 };
    }

    const stateMap = {
      0: 'none',
      1: 'loading',
      2: 'playing',
      3: 'paused',
      4: 'stopped',
      5: 'ended',
      6: 'seeking',
      7: 'waiting',
      8: 'stalled',
      9: 'completed'
    };

    return {
      state: stateMap[this.musicKit.playbackState] || 'unknown',
      position: this.musicKit.currentPlaybackTime || 0,
      duration: this.musicKit.currentPlaybackDuration || 0,
      volume: this.musicKit.volume
    };
  }

  /**
   * Get now playing info
   */
  getNowPlaying() {
    if (!this.musicKit || !this.musicKit.nowPlayingItem) {
      return null;
    }

    const item = this.musicKit.nowPlayingItem;
    return {
      id: item.id,
      title: item.title,
      artist: item.artistName,
      album: item.albumName,
      duration: item.playbackDuration,
      artworkUrl: item.artwork?.url?.replace('{w}', '500').replace('{h}', '500')
    };
  }

  /**
   * Get the stored user token
   */
  getUserToken() {
    if (this.musicKit) {
      return this.musicKit.musicUserToken || null;
    }
    return null;
  }

  /**
   * Fetch paginated results from a MusicKit API endpoint
   */
  async fetchAllPaginated(endpoint, params = {}, limit = 100) {
    if (!this.musicKit) {
      throw new Error('MusicKit not configured');
    }

    const allItems = [];
    let offset = 0;
    let hasMore = true;

    while (hasMore) {
      const response = await this.musicKit.api.music(endpoint, {
        ...params,
        limit,
        offset
      });

      const data = response.data;
      const items = data.data || [];
      allItems.push(...items);

      // Check for next page
      hasMore = !!data.next;
      offset += items.length;

      // Rate limit delay
      if (hasMore) {
        await new Promise(resolve => setTimeout(resolve, 150));
      }
    }

    return allItems;
  }

  /**
   * Fetch user's library songs
   */
  async fetchLibrarySongs(onProgress) {
    if (!this.isAuthorized) {
      throw new Error('Not authorized - call authorize() first');
    }

    console.log('[MusicKitWeb] Fetching library songs...');
    const allSongs = [];
    let offset = 0;
    let hasMore = true;

    while (hasMore) {
      const response = await this.musicKit.api.music('/v1/me/library/songs', {
        limit: 100,
        offset
      });

      const songs = response.data.data || [];
      allSongs.push(...songs);

      if (onProgress) {
        onProgress({ current: allSongs.length, total: allSongs.length });
      }

      hasMore = !!response.data.next;
      offset += songs.length;

      if (hasMore) {
        await new Promise(resolve => setTimeout(resolve, 150));
      }
    }

    console.log(`[MusicKitWeb] Fetched ${allSongs.length} library songs`);
    return allSongs.map(song => ({
      id: song.id,
      catalogId: song.attributes?.playParams?.catalogId || null,
      title: song.attributes?.name,
      artist: song.attributes?.artistName,
      album: song.attributes?.albumName,
      duration: song.attributes?.durationInMillis
        ? Math.floor(song.attributes.durationInMillis / 1000)
        : 0,
      artworkUrl: song.attributes?.artwork?.url
        ?.replace('{w}', '500').replace('{h}', '500') || null,
      dateAdded: song.attributes?.dateAdded || null
    }));
  }

  /**
   * Fetch user's library albums
   */
  async fetchLibraryAlbums(onProgress) {
    if (!this.isAuthorized) {
      throw new Error('Not authorized - call authorize() first');
    }

    console.log('[MusicKitWeb] Fetching library albums...');
    const allAlbums = [];
    let offset = 0;
    let hasMore = true;

    while (hasMore) {
      const response = await this.musicKit.api.music('/v1/me/library/albums', {
        limit: 100,
        offset
      });

      const albums = response.data.data || [];
      allAlbums.push(...albums);

      if (onProgress) {
        onProgress({ current: allAlbums.length, total: allAlbums.length });
      }

      hasMore = !!response.data.next;
      offset += albums.length;

      if (hasMore) {
        await new Promise(resolve => setTimeout(resolve, 150));
      }
    }

    console.log(`[MusicKitWeb] Fetched ${allAlbums.length} library albums`);
    return allAlbums.map(album => ({
      id: album.id,
      catalogId: album.attributes?.playParams?.catalogId || null,
      title: album.attributes?.name,
      artist: album.attributes?.artistName,
      trackCount: album.attributes?.trackCount || 0,
      artworkUrl: album.attributes?.artwork?.url
        ?.replace('{w}', '500').replace('{h}', '500') || null,
      releaseDate: album.attributes?.releaseDate || null,
      dateAdded: album.attributes?.dateAdded || null
    }));
  }

  /**
   * Fetch user's library playlists
   */
  async fetchLibraryPlaylists(onProgress) {
    if (!this.isAuthorized) {
      throw new Error('Not authorized - call authorize() first');
    }

    console.log('[MusicKitWeb] Fetching library playlists...');
    const allPlaylists = [];
    let offset = 0;
    let hasMore = true;

    while (hasMore) {
      const response = await this.musicKit.api.music('/v1/me/library/playlists', {
        limit: 100,
        offset
      });

      const playlists = response.data.data || [];
      allPlaylists.push(...playlists);

      if (onProgress) {
        onProgress({ current: allPlaylists.length, total: allPlaylists.length });
      }

      hasMore = !!response.data.next;
      offset += playlists.length;

      if (hasMore) {
        await new Promise(resolve => setTimeout(resolve, 150));
      }
    }

    console.log(`[MusicKitWeb] Fetched ${allPlaylists.length} library playlists`);
    return allPlaylists.map(playlist => ({
      id: playlist.id,
      name: playlist.attributes?.name,
      description: playlist.attributes?.description?.standard || '',
      trackCount: playlist.attributes?.trackCount || 0,
      artworkUrl: playlist.attributes?.artwork?.url
        ?.replace('{w}', '500').replace('{h}', '500') || null,
      dateAdded: playlist.attributes?.dateAdded || null,
      lastModifiedDate: playlist.attributes?.lastModifiedDate || null,
      isPublic: playlist.attributes?.isPublic || false,
      canEdit: playlist.attributes?.canEdit || false
    }));
  }

  /**
   * Fetch tracks for a specific library playlist
   */
  async fetchPlaylistTracks(playlistId, onProgress) {
    if (!this.isAuthorized) {
      throw new Error('Not authorized - call authorize() first');
    }

    console.log('[MusicKitWeb] Fetching playlist tracks for:', playlistId);
    const allTracks = [];
    let offset = 0;
    let hasMore = true;

    while (hasMore) {
      const response = await this.musicKit.api.music(
        `/v1/me/library/playlists/${playlistId}/tracks`,
        { limit: 100, offset }
      );

      const tracks = response.data.data || [];
      allTracks.push(...tracks);

      if (onProgress) {
        onProgress({ current: allTracks.length, total: allTracks.length });
      }

      hasMore = !!response.data.next;
      offset += tracks.length;

      if (hasMore) {
        await new Promise(resolve => setTimeout(resolve, 150));
      }
    }

    console.log(`[MusicKitWeb] Fetched ${allTracks.length} playlist tracks`);
    return allTracks.map(track => ({
      id: track.id,
      catalogId: track.attributes?.playParams?.catalogId || null,
      title: track.attributes?.name,
      artist: track.attributes?.artistName,
      album: track.attributes?.albumName,
      duration: track.attributes?.durationInMillis
        ? Math.floor(track.attributes.durationInMillis / 1000)
        : 0,
      artworkUrl: track.attributes?.artwork?.url
        ?.replace('{w}', '500').replace('{h}', '500') || null
    }));
  }

  /**
   * Search Apple Music catalog
   */
  async search(query, limit = 25) {
    if (!this.musicKit) {
      throw new Error('MusicKit not configured');
    }

    try {
      const results = await this.musicKit.api.music(`/v1/catalog/us/search`, {
        term: query,
        types: 'songs',
        limit: limit
      });

      const songs = results.data.results.songs?.data || [];

      return songs.map(song => ({
        id: song.id,
        title: song.attributes.name,
        artist: song.attributes.artistName,
        album: song.attributes.albumName,
        duration: Math.floor(song.attributes.durationInMillis / 1000),
        artworkUrl: song.attributes.artwork?.url?.replace('{w}', '500').replace('{h}', '500'),
        isrc: song.attributes.isrc,
        audioTraits: song.attributes.audioTraits || []
      }));
    } catch (error) {
      console.error('[MusicKitWeb] Search failed:', error);
      throw error;
    }
  }

  /**
   * Search for an artist and return their image URL
   * Returns { url, name } or null if not found
   */
  async getArtistImage(artistName, size = 500) {
    if (!this.musicKit) {
      return null;
    }

    try {
      const results = await this.musicKit.api.music(`/v1/catalog/us/search`, {
        term: artistName,
        types: 'artists',
        limit: 5
      });

      const artists = results.data.results.artists?.data || [];
      if (artists.length === 0) {
        return null;
      }

      // Find exact match (case-insensitive) or use first result
      const exactMatch = artists.find(a =>
        a.attributes.name.toLowerCase() === artistName.toLowerCase()
      );
      const artist = exactMatch || artists[0];

      const artwork = artist.attributes.artwork;
      if (!artwork?.url) {
        return null;
      }

      // Replace {w} and {h} placeholders with actual size
      const imageUrl = artwork.url
        .replace('{w}', String(size))
        .replace('{h}', String(size));

      return {
        url: imageUrl,
        name: artist.attributes.name,
        id: artist.id
      };
    } catch (error) {
      console.error('[MusicKitWeb] Artist search failed:', error);
      return null;
    }
  }
}

// Singleton instance
let musicKitWebInstance = null;

function getMusicKitWeb() {
  if (!musicKitWebInstance) {
    musicKitWebInstance = new MusicKitWeb();
  }
  return musicKitWebInstance;
}

// The MusicKit bitrate for a Quality setting: MusicKit.PlaybackBitrate's
// STANDARD (64 kbps) for Low (`saver`), HIGH (256 kbps) for the rest.
function musicKitBitrateForQuality(quality) {
  const rates = (typeof window !== 'undefined' && window.MusicKit && window.MusicKit.PlaybackBitrate) || {};
  const high = typeof rates.HIGH === 'number' ? rates.HIGH : 256;
  const standard = typeof rates.STANDARD === 'number' ? rates.STANDARD : 64;
  return quality === 'saver' ? standard : high;
}

// Export for use in app
if (typeof window !== 'undefined') {
  window.MusicKitWeb = MusicKitWeb;
  window.getMusicKitWeb = getMusicKitWeb;
}

// For module systems
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { MusicKitWeb, getMusicKitWeb, musicKitBitrateForQuality };
}
