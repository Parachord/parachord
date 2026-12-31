// Load environment variables from .env file
require('dotenv').config({ quiet: true }); // dotenv 17+ logs an "injecting env" tip line otherwise

// Handle EPIPE errors gracefully (occurs when console.log writes to closed pipe)
process.on('uncaughtException', (error) => {
  if (error.code === 'EPIPE') {
    // Ignore EPIPE errors - these happen when stdout pipe closes
    return;
  }
  // Re-throw other errors
  console.error('Uncaught exception:', error);
});

// Log .env credential status on startup
console.log('=== Parachord Startup ===');
console.log('SPOTIFY_CLIENT_ID:', process.env.SPOTIFY_CLIENT_ID ? '✅ .env' : '⚪ Not in .env (user can configure in Settings)');
console.log('MUSICKIT_DEVELOPER_TOKEN:', process.env.MUSICKIT_DEVELOPER_TOKEN ? '✅ .env' : '⚪ Will generate from .p8 key');
console.log('DISCORD_CLIENT_ID:', process.env.DISCORD_CLIENT_ID ? '✅ .env (overrides the shipped id)' : '⚪ Using the shipped Application id');
console.log('=========================');


const { app, BrowserWindow, ipcMain, globalShortcut, shell, protocol, Menu, Tray, nativeImage, nativeTheme, session, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { createLocalAudioHandler } = require('./local-files/audio-protocol');

// Discord Rich Presence. The connection owner is main-process only — the
// renderer pushes now-playing state over IPC and never sees the socket. The
// handlers, the presence singleton and the boot hydration live in
// main-process/ipc/discord-presence.js; `discord-presence.js` lazy-requires
// @xhayper/discord-rpc, so loading it costs nothing and can never fail startup.
const {
  registerDiscordPresenceIpc,
  hydrateDiscordPresence,
  disposeDiscordPresence,
} = require('./main-process/ipc/discord-presence');

// Canonical User-Agent for MetaBrainz services (MusicBrainz / ListenBrainz /
// mapper / Cover Art Archive). Their rate-limiting + bot-mitigation require a
// *meaningful* UA identifying the app with a live contact URL — see
// https://musicbrainz.org/doc/MusicBrainz_API/Rate_Limiting and the 2026-08
// LB user-agent-blocking notice. This is set CENTRALLY because renderer `fetch`
// cannot set User-Agent (it's a forbidden header — Chromium strips the value we
// pass), so MetaBrainz otherwise sees Electron's default browser-shaped UA with
// no contact info. The onBeforeSendHeaders hook (renderer traffic) and the
// proxy-fetch handler (main-process traffic) both stamp this on MetaBrainz hosts.
const METABRAINZ_UA = `Parachord/${app.getVersion()} ( https://github.com/Parachord/parachord )`;
const METABRAINZ_HOST_RE = /(^|\.)(musicbrainz\.org|listenbrainz\.org|metabrainz\.org|coverartarchive\.org)$/i;
function isMetaBrainzHost(urlStr) {
  try { return METABRAINZ_HOST_RE.test(new URL(urlStr).hostname); } catch (_e) { return false; }
}

// Preserve the userData path before changing app.name, since Electron
// derives the userData directory from app.name. Without this, changing
// the name would move the data directory and lose all user settings.
// PARACHORD_USER_DATA (optional): run a parallel, fully-isolated instance
// (own settings, own singleton lock, own MCP port via PARACHORD_MCP_PORT).
// On macOS app.getPath('appData') ignores the HOME env override — it reads
// the OS user record — so a HOME redirect cannot isolate an instance; this
// flag is the supported way (dev/testing sandboxes).
app.setPath('userData', process.env.PARACHORD_USER_DATA || path.join(app.getPath('appData'), 'parachord-desktop'));
app.name = 'Parachord';

// Amazon's web player runs in an opacity-0 window behind Parachord. Chromium
// otherwise treats that window as occluded and tears the Widevine element down
// as soon as focus returns to the main window.
//
// Linux additionally disables Chromium's OS media integration entirely
// (live-verified 2026-10, third playerctl round): Chromium registers its own
// MPRIS entry (org.mpris.MediaPlayer2.chromium) whenever ANY renderer audio
// plays — metadata, handlers and feature flags notwithstanding — duplicating
// the native org.mpris.MediaPlayer2.parachord player. The candidate features
// below (mined from the Linux binary's k... feature symbols; MediaSessionService
// is proven non-gating on its own) kill that entry, leaving the native player
// as the single MPRIS surface, with media keys arriving over its D-Bus. NOT
// disabled on macOS/Windows: the same machinery there is SMTC / Control
// Center, which the embedded-player kit deliberately feeds and receives keys
// through. A media-key-handling='never' opt-out therefore means NO MPRIS on
// Linux at all (neither player) — consistent with what the opt-out asks for.
const disabledFeatures = ['CalculateNativeWinOcclusion'];
if (process.platform === 'linux') {
  disabledFeatures.push('MediaSession', 'InternalMediaSession', 'HardwareMediaKeyHandling');
}
app.commandLine.appendSwitch('disable-features', disabledFeatures.join(','));

// Widevine (parachord#882): Parachord runs on castlabs' Electron for Content
// Security (ECS), which delivers the Widevine CDM through Chromium's Component
// Updater. Stock Electron has no Widevine at all: the old approach here
// (borrowing a browser's CDM via --widevine-cdm-path) did nothing, because that
// switch no longer exists in Electron, so MusicKit JS on Windows/Linux only ever
// got 30-second previews. castlabs recommends waiting for the CDM before opening
// a BrowserWindow. After the first launch it's already installed and resolves
// quickly; the first launch downloads it, so the wait is capped.
const WIDEVINE_WAIT_MS = 10000;
async function waitForWidevine() {
  const { components } = require('electron');
  if (!components) {
    console.log('[Widevine] Stock Electron build: no Widevine CDM (castlabs ECS required for DRM playback)');
    return;
  }
  let timer;
  try {
    await Promise.race([
      components.whenReady(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out after ${WIDEVINE_WAIT_MS}ms`)), WIDEVINE_WAIT_MS); }),
    ]);
    console.log('[Widevine] CDM ready:', JSON.stringify(components.status()));
  } catch (e) {
    // Never block startup on DRM; playback that needs it will fail visibly.
    console.warn('[Widevine] CDM not ready, continuing:', (e && e.message) || e);
  } finally {
    clearTimeout(timer);
  }
}

// electron-updater is optional - may not be available in development
let autoUpdater = null;
try {
  autoUpdater = require('electron-updater').autoUpdater;
} catch (err) {
  console.log('Auto-updater not available:', err.message);
}
// electron-store is ESM-only since v9; Electron 44's Node (24.21) loads it
// through require(esm), which hands back the module namespace, so the class
// is the default export.
const Store = require('electron-store').default;
const express = require('express');
const WebSocket = require('ws');

const LocalFilesService = require('./local-files');
const { getMusicKitBridge } = require('./musickit-bridge');
const { startMcpServer, stopMcpServer, handleRendererResponse } = require('./services/mcp-server');
const { STARTUP_POLL_INTERVAL_MS, STARTUP_GRACE_MS, matchesExpectedTrack, startupPollVerdict, endCheckDelayMs, seekRecheckPlan } = require('./spotify-startup-grace');

// Auto-updater configuration
if (autoUpdater) {
  autoUpdater.autoDownload = false; // Don't download automatically, let user decide
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowPrerelease = true;
}

// The big keys (playlists, every cache_*) live in files of their own under
// userData/store/, because electron-store rewrites and re-parses its whole
// file on every set (main-process/split-store.js). Split files are written
// compact: nobody reads a 9 MB cache by hand, and the tabs cost write time.
const { createSplitStore } = require('./main-process/split-store');
const { registerUiZoom, normalizeZoom, minSizeFor, STORE_KEY: UI_ZOOM_KEY } = require('./main-process/ui-zoom');
const {
  createTrayController,
  shouldHideOnClose,
  revealWindow,
  CLOSE_TO_TRAY_STORE_KEY,
  TRAY_ICON_RELATIVE_PATH,
} = require('./main-process/tray');
const { registerTrayIpc } = require('./main-process/ipc/tray');
const splitStoreDir = path.join(app.getPath('userData'), 'store');
const store = createSplitStore({
  main: new Store(),
  openKeyStore: (key) => new Store({ cwd: splitStoreDir, name: key, serialize: (value) => JSON.stringify(value) }),
  listKeyStores: () => {
    try {
      return fs.readdirSync(splitStoreDir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
    } catch {
      return [];
    }
  },
  // local_playlists: a file per playlist (main-process/playlist-store.js, #801).
  playlistsDir: path.join(splitStoreDir, 'playlists'),
  // The single local_playlists.json, once moved: renamed aside (never over an
  // earlier copy), so it stays on disk as a backup but is no longer read.
  retireKeyStore: (key) => {
    const from = path.join(splitStoreDir, `${key}.json`);
    let to = `${from}.premigration`;
    if (fs.existsSync(to)) to = `${from}.stale-${Date.now()}`;
    try { fs.renameSync(from, to); } catch (error) { if (error.code !== 'ENOENT') console.error(`Couldn't set ${key}.json aside:`, error.message); }
  },
});
let mainWindow;
let authServer;
// Local server port (parachord#958): OAuth callbacks + the /protocol bridge.
// Read once at startup (startAuthServer); a changed setting applies on the
// next launch. Redirect URIs use the BOUND port, never a just-saved one, so
// a sign-in before the restart still reaches this listener.
const {
  DEFAULT_AUTH_PORT,
  resolveAuthPort,
  loopbackRedirectUri,
  soundCloudSignInAllowed,
} = require('./main-process/auth-port');
// Credentials never reach a log line (#1737): every URL a log line prints goes
// through this (sign-in links, parachord:// OAuth redirects, extension URLs).
const { redactSecrets } = require('./main-process/secret-redaction');
const { windowOpenDecision } = require('./main-process/window-open-policy');
const { createSoundCloudTokenSource } = require('./main-process/soundcloud-token');
const authServerState = { port: null, listening: false, error: null };
const getAuthPort = () => authServerState.port
  ?? resolveAuthPort({ stored: store.get('oauth_callback_port'), env: process.env.AUTH_SERVER_PORT });
// SPOTIFY_REDIRECT_URI is a developer override and wins verbatim; it must
// name the same port the server binds or Spotify's callback goes nowhere.
const spotifyRedirectUri = () => process.env.SPOTIFY_REDIRECT_URI || loopbackRedirectUri(getAuthPort(), '/callback');
const soundCloudRedirectUri = () => loopbackRedirectUri(getAuthPort(), '/callback/soundcloud');
const net = require('net');
let wss; // WebSocket server for embed players
let nmIpcServer = null; // IPC socket server for native messaging host
let extensionSocket = null; // Current connected extension (native messaging IPC)
let embedSockets = new Set(); // Connected embed players
let pendingEmbedRequests = new Map(); // requestId -> { ws, resolve }
let localFilesService = null;
let userInitiatedUpdateCheck = false;
let localFilesServiceReady = null; // Promise that resolves when service is ready

// Every Spotify Web API request from the main process gives up after this
// long. A request on a dead connection otherwise hangs for minutes instead of
// failing: a hung poll never counts as an error (so recovery never starts),
// and a hung pause on quit holds the app open (parachord#1300 follow-up).
const { pauseSpotifyOnQuit } = require('./main-process/quit-cleanup');
const SPOTIFY_API_TIMEOUT_MS = 5000;
// Spotify's rate-limit pause for the main process (sync-providers/spotify-pause.js),
// shared with the sync provider: no Spotify request while Retry-After runs.
const { sharedPause, pausedResponse: spotifyPausedResponse } = require('./sync-providers/spotify-pause');
// The pause outlives a restart (#909): restored from the store before anything
// can call Spotify, and saved on every lengthening. Without this, each launch
// sent one more request into a running limit (and showed the slow-down toast
// again). The renderer hears every change (preload `spotifyPause`).
sharedPause.extendTo(store.get('spotify_pause_until'));
// When Spotify is next free for this app: the pause, or the sync breaker's
// cooldown (sync-engine/spotify-breaker.js, saved as spotify_breaker_state),
// whichever ends later. Local arithmetic only: reading it asks Spotify nothing.
function spotifyCooldown() {
  const breaker = store.get('spotify_breaker_state');
  const breakerUntil = (breaker && Number(breaker.openUntil)) || 0;
  return { pauseUntil: sharedPause.until(), until: Math.max(sharedPause.until(), breakerUntil) };
}
function announceSpotifyCooldown() {
  safeSendToRenderer('spotify-cooldown-changed', spotifyCooldown());
}
sharedPause.onChange((until) => {
  try { store.set('spotify_pause_until', until); } catch (e) { console.warn('[spotify-pause] save failed:', e && e.message); }
  announceSpotifyCooldown();
});
// Quitting waits on the pause, so it gets less.
const SPOTIFY_QUIT_PAUSE_TIMEOUT_MS = 3000;

// Spotify Playback Polling Service
// Runs in main process to avoid OS timer throttling when app is backgrounded
const spotifyPoller = {
  interval: null,
  recoveryInterval: null,
  token: null,
  expectedTrackUri: null,
  trackTitle: null,
  trackArtist: null,
  errorCount: 0,
  stuckAtZeroCount: 0,
  pollCount: 0,
  lastProgressMs: 0,
  lastKnownDurationMs: 0,
  pendingTrackChange: null,
  // Startup grace (parachord#985): until the expected track is seen playing,
  // "nothing playing" answers mean the device is still waking up.
  startedAt: 0,
  confirmedStarted: false,
  startupTimer: null,
  // One extra poll timed for just before the track ends (parachord#1300):
  // started inside its album, Spotify plays on into the album's next track.
  endCheckTimer: null,

  POLL_INTERVAL: 20000, // 20 seconds - more reliable for background execution
  RECOVERY_INTERVAL: 30000, // 30 seconds for recovery
  MAX_ERRORS: 3,
  MAX_STUCK_AT_ZERO: 3,

  async start(token, trackUri, trackTitle, trackArtist) {
    console.log('🔄 [Main] Starting Spotify polling...');
    console.log(`   Track: ${trackTitle} by ${trackArtist}`);
    console.log(`   Expected URI: ${trackUri}`);

    this.stop(); // Clear any existing polling

    this.token = token;
    this.expectedTrackUri = trackUri;
    this.trackTitle = trackTitle;
    this.trackArtist = trackArtist;
    this.errorCount = 0;
    this.stuckAtZeroCount = 0;
    this.pollCount = 0;
    this.lastProgressMs = 0;
    this.lastKnownDurationMs = 0;
    this.pendingTrackChange = null;
    this.startedAt = Date.now();
    this.confirmedStarted = false;

    // Do an immediate poll, then set up interval
    await this.poll();
    if (!this.token) return; // the immediate poll already advanced/stopped

    this.interval = setInterval(() => this.poll(), this.POLL_INTERVAL);

    // Poll faster while the device may still be waking up, so a track that
    // starts late is confirmed quickly and one that never starts is skipped
    // shortly after the grace window rather than at the next 20s tick. The
    // last tick lands just past the window and applies the normal logic.
    const startToken = this.startedAt;
    const tick = async () => {
      this.startupTimer = null;
      if (!this.token || this.confirmedStarted || this.startedAt !== startToken) return;
      await this.poll();
      if (this.token && !this.confirmedStarted && this.startedAt === startToken &&
          Date.now() - this.startedAt <= STARTUP_GRACE_MS + STARTUP_POLL_INTERVAL_MS) {
        this.startupTimer = setTimeout(tick, STARTUP_POLL_INTERVAL_MS);
      }
    };
    this.startupTimer = setTimeout(tick, STARTUP_POLL_INTERVAL_MS);
  },

  stop() {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    this.clearEndCheck();
    if (this.recoveryInterval) {
      clearInterval(this.recoveryInterval);
      this.recoveryInterval = null;
    }
    this.token = null;
    this.expectedTrackUri = null;
    console.log('⏹️ [Main] Spotify polling stopped');
  },

  updateToken(newToken) {
    console.log('🔄 [Main] Updating Spotify token for polling');
    this.token = newToken;
  },

  updateTrack(trackUri, trackTitle, trackArtist) {
    console.log(`🔄 [Main] Updating expected track: ${trackTitle} by ${trackArtist}`);
    this.expectedTrackUri = trackUri;
    this.trackTitle = trackTitle;
    this.trackArtist = trackArtist;
    this.pollCount = 0;
    this.stuckAtZeroCount = 0;
    this.lastProgressMs = 0;
    this.lastKnownDurationMs = 0;
    this.pendingTrackChange = null;
    this.clearEndCheck();
  },

  clearEndCheck() {
    if (this.endCheckTimer) {
      clearTimeout(this.endCheckTimer);
      this.endCheckTimer = null;
    }
  },

  // Called on every poll that finds the expected track playing; replaces any
  // earlier check, so a pause is picked up by the next poll. A seek from
  // Parachord retimes it at once (seeked, below).
  scheduleEndCheck(remainingMs) {
    this.clearEndCheck();
    const delay = endCheckDelayMs(remainingMs, this.POLL_INTERVAL);
    if (delay !== null) this.pollSoon(delay);
  },

  // The renderer seeked the expected track and Spotify accepted it. Retime
  // the end check from the new position (seekRecheckPlan); the position also
  // replaces lastProgressMs, which the reset-after-end check reads.
  seeked({ positionMs, durationMs, isPlaying } = {}) {
    if (!this.token || !this.expectedTrackUri) return;
    const pos = Math.max(0, Math.round(Number(positionMs) || 0));
    this.lastProgressMs = pos;
    this.stuckAtZeroCount = 0;
    const plan = seekRecheckPlan({
      positionMs: pos,
      durationMs: this.lastKnownDurationMs > 0 ? this.lastKnownDurationMs : (Number(durationMs) || 0),
      isPlaying: isPlaying !== false,
      confirmed: this.confirmedStarted,
      pollIntervalMs: this.POLL_INTERVAL,
    });
    console.log(`⏩ [Main] Spotify seeked to ${Math.floor(pos / 1000)}s: ${plan.action}${plan.delayMs != null ? ` in ${plan.delayMs}ms` : ''}`);
    if (plan.action === 'poll') this.pollSoon(plan.delayMs);
    else if (plan.action === 'clear') this.clearEndCheck();
  },

  pollSoon(delay) {
    this.clearEndCheck();
    const uri = this.expectedTrackUri;
    this.endCheckTimer = setTimeout(() => {
      this.endCheckTimer = null;
      if (this.token && this.expectedTrackUri === uri) this.poll();
    }, delay);
  },

  async poll() {
    if (!this.token || !this.expectedTrackUri) {
      console.log('🔄 [Main] Poll skipped - no token or track URI');
      return;
    }
    const uriAtStart = this.expectedTrackUri;
    // Spotify asked for no requests (a 429's Retry-After): polling on would
    // only stretch the limit. The next tick checks again.
    if (sharedPause.isPaused()) return;

    try {
      const response = await fetch('https://api.spotify.com/v1/me/player', {
        headers: { 'Authorization': `Bearer ${this.token}` },
        signal: AbortSignal.timeout(SPOTIFY_API_TIMEOUT_MS)
      });
      sharedPause.noteStatus(response.status, response.headers.get('Retry-After'));

      if (!response.ok) {
        if (response.status === 401) {
          console.log('🔄 [Main] Token expired, requesting refresh...');
          this.sendToRenderer('spotify-polling-token-expired');
          return;
        }
        throw new Error(`Spotify API error: ${response.status}`);
      }

      const data = response.status === 204 ? null : await response.json();
      // A poll can overlap another (the end check, the startup ticks); one that
      // answers after the poller stopped or moved on must not act twice.
      if (!this.token || this.expectedTrackUri !== uriAtStart) return;
      this.errorCount = 0; // Reset on success

      // Startup grace (parachord#985): the play command was accepted, but the
      // device may not be active yet. Don't read "nothing playing" as "track
      // over" until the expected track has been seen or the window runs out.
      const verdict = startupPollVerdict({
        status: response.status,
        data,
        expectedUri: this.expectedTrackUri,
        elapsedMs: Date.now() - this.startedAt,
        confirmed: this.confirmedStarted,
      });
      if (verdict === 'confirmed') {
        this.confirmedStarted = true;
        console.log(`✅ [Main] Spotify playback confirmed after ${Date.now() - this.startedAt}ms`);
      } else if (verdict === 'wait') {
        console.log(`⏳ [Main] Waiting for Spotify playback to start (${Date.now() - this.startedAt}ms, ${response.status === 204 ? 'no active device' : (data?.item?.uri || 'no item')})`);
        return;
      }

      // pollCount only counts polls past startup, so the track-changed grace
      // below still gets its two confirmation polls.
      this.pollCount++;

      // Handle 204 No Content (no active playback)
      if (response.status === 204) {
        console.log('🔄 [Main] No active Spotify playback');
        this.sendToRenderer('spotify-polling-advance', { reason: 'no-playback' });
        this.stop();
        return;
      }

      if (!data.item) {
        console.log('🎵 [Main] Spotify playback ended (no item), signaling advance...');
        this.sendToRenderer('spotify-polling-advance', { reason: 'no-item' });
        this.stop();
        return;
      }

      const currentUri = data.item.uri;
      const progressMs = data.progress_ms;
      const durationMs = data.item.duration_ms;
      const isPlaying = data.is_playing;
      const percentComplete = durationMs > 0 ? (progressMs / durationMs) * 100 : 0;

      // Send progress update to renderer (for UI updates if needed)
      this.sendToRenderer('spotify-polling-progress', {
        progressMs,
        durationMs,
        percentComplete,
        isPlaying,
        currentUri
      });

      // Check if we're still playing the expected track (relinked copies
      // report the requested URI under item.linked_from)
      if (matchesExpectedTrack(data.item, this.expectedTrackUri)) {
        const isNearEnd = progressMs >= durationMs - 2000; // Within 2 seconds
        const isAtEnd = progressMs >= durationMs - 100;

        if (isNearEnd && isPlaying) {
          console.log('🎵 [Main] Track ending, signaling advance...');
          this.sendToRenderer('spotify-polling-advance', { reason: 'near-end' });
          this.stop();
        } else if (!isPlaying && (isAtEnd || percentComplete >= 98)) {
          console.log(`🎵 [Main] Track finished (${percentComplete.toFixed(1)}%), signaling advance...`);
          this.sendToRenderer('spotify-polling-advance', { reason: 'finished' });
          this.stop();
        } else if (!isPlaying && progressMs === 0) {
          // Check for track-finished-and-reset scenario
          const effectiveDuration = this.lastKnownDurationMs > 0 ? this.lastKnownDurationMs : durationMs;
          const lastPercentComplete = effectiveDuration > 0 ? (this.lastProgressMs / effectiveDuration) * 100 : 0;

          if (this.lastProgressMs > 0 && lastPercentComplete >= 90) {
            console.log(`🎵 [Main] Track finished (was at ${lastPercentComplete.toFixed(1)}%, now 0%), signaling advance...`);
            this.sendToRenderer('spotify-polling-advance', { reason: 'reset-after-end' });
            this.stop();
          } else {
            this.stuckAtZeroCount++;
            if (this.stuckAtZeroCount >= this.MAX_STUCK_AT_ZERO) {
              console.log(`❌ [Main] Stuck at 0% for too long, signaling advance...`);
              this.sendToRenderer('spotify-polling-advance', { reason: 'stuck-at-zero' });
              this.stop();
            } else {
              console.log(`⏸️ [Main] Paused at 0% (${this.stuckAtZeroCount}/${this.MAX_STUCK_AT_ZERO})`);
            }
          }
        } else {
          // Playing normally
          this.stuckAtZeroCount = 0;
          this.lastProgressMs = progressMs;
          this.lastKnownDurationMs = durationMs;
          this.pendingTrackChange = null;
          if (isPlaying) this.scheduleEndCheck(durationMs - progressMs);
          else this.clearEndCheck();
          console.log(`▶️ [Main] Spotify: ${percentComplete.toFixed(1)}% (${Math.floor(progressMs / 1000)}s / ${Math.floor(durationMs / 1000)}s)`);
        }
      } else {
        // Track changed externally
        console.log(`🔄 [Main] Track URI mismatch (poll #${this.pollCount})`);
        console.log(`   Expected: ${this.expectedTrackUri}`);
        console.log(`   Current:  ${currentUri}`);

        if (this.pollCount <= 2) {
          // Grace period for first few polls
          if (this.pendingTrackChange === null) {
            this.pendingTrackChange = currentUri;
            console.log('   ⏳ First mismatch, waiting for confirmation...');
            // Confirm soon rather than at the next 20s poll: a short track
            // ending here has Spotify playing the album's next one (#1300).
            this.pollSoon(STARTUP_POLL_INTERVAL_MS);
          } else if (this.pendingTrackChange === currentUri) {
            console.log('   ✅ Track change confirmed');
            this.sendToRenderer('spotify-polling-advance', { reason: 'track-changed' });
            this.stop();
          } else {
            this.pendingTrackChange = currentUri;
          }
        } else {
          console.log('   ✅ Track change detected after grace period');
          this.sendToRenderer('spotify-polling-advance', { reason: 'track-changed' });
          this.stop();
        }
      }

    } catch (error) {
      console.error('[Main] Spotify polling error:', error.message);
      this.errorCount++;

      if (this.errorCount >= this.MAX_ERRORS) {
        console.log('❌ [Main] Too many errors, starting recovery...');
        this.startRecovery();
      }
    }
  },

  startRecovery() {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }

    if (this.recoveryInterval) {
      clearInterval(this.recoveryInterval);
    }

    console.log('🔄 [Main] Starting polling recovery...');

    this.recoveryInterval = setInterval(async () => {
      if (sharedPause.isPaused()) return; // see poll()
      try {
        const response = await fetch('https://api.spotify.com/v1/me/player', {
          headers: { 'Authorization': `Bearer ${this.token}` },
          signal: AbortSignal.timeout(SPOTIFY_API_TIMEOUT_MS)
        });
        sharedPause.noteStatus(response.status, response.headers.get('Retry-After'));

        if (response.ok && response.status !== 204) {
          const data = await response.json();
          if (data.is_playing) {
            console.log('🔄 [Main] Recovery: Spotify responding, restarting polling');
            clearInterval(this.recoveryInterval);
            this.recoveryInterval = null;
            this.errorCount = 0;
            this.interval = setInterval(() => this.poll(), this.POLL_INTERVAL);
          } else {
            console.log('🔄 [Main] Recovery: Spotify not playing, signaling advance');
            this.sendToRenderer('spotify-polling-advance', { reason: 'recovery-not-playing' });
            this.stop();
          }
        } else if (response.status === 401) {
          console.log('🔄 [Main] Recovery: Token expired');
          this.sendToRenderer('spotify-polling-token-expired');
        }
      } catch (error) {
        console.log('🔄 [Main] Recovery: Still unavailable...', error.message);
      }
    }, this.RECOVERY_INTERVAL);
  },

  sendToRenderer(channel, data = {}) {
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send(channel, data);
    }
  }
};

// Apple Music Playback Polling Service
// Runs in main process to avoid OS timer throttling when app is backgrounded
const appleMusicPoller = {
  interval: null,
  expectedSongId: null,
  trackTitle: null,
  trackArtist: null,
  trackDuration: 0,
  lastStatus: null,
  lastPosition: 0,
  pollCount: 0,
  playbackConfirmed: false, // Set to true once we've confirmed the expected song started playing

  POLL_INTERVAL: 5000, // 5 seconds - more frequent for native playback

  async start(songId, trackTitle, trackArtist, duration) {
    console.log('🍎 [Main] Starting Apple Music polling...');
    console.log(`   Track: ${trackTitle} by ${trackArtist}`);
    console.log(`   Song ID: ${songId}`);

    this.stop(); // Clear any existing polling

    this.expectedSongId = songId;
    this.trackTitle = trackTitle;
    this.trackArtist = trackArtist;
    this.trackDuration = duration || 0;
    this.lastStatus = null;
    this.lastPosition = 0;
    this.pollCount = 0;
    this.zeroPositionCount = 0; // Track consecutive zero-position polls after playback started
    this.playbackConfirmed = false; // Will be set to true once expected song is detected playing

    // Delay first poll slightly to give MusicKit time to start the new track
    await new Promise(resolve => setTimeout(resolve, 1500));
    await this.poll();

    this.interval = setInterval(() => this.poll(), this.POLL_INTERVAL);
  },

  stop() {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
    this.expectedSongId = null;
    console.log('⏹️ [Main] Apple Music polling stopped');
  },

  updateTrack(songId, trackTitle, trackArtist, duration) {
    console.log(`🍎 [Main] Updating expected track: ${trackTitle} by ${trackArtist}`);
    this.expectedSongId = songId;
    this.trackTitle = trackTitle;
    this.trackArtist = trackArtist;
    this.trackDuration = duration || 0;
    this.pollCount = 0;
    this.lastPosition = 0;
    this.lastStatus = null;
    this.zeroPositionCount = 0;
    this.playbackConfirmed = false; // Reset confirmation for new track
  },

  async poll() {
    if (!this.expectedSongId) {
      console.log('🍎 [Main] Poll skipped - no expected song ID');
      return;
    }

    this.pollCount++;

    try {
      const bridge = getMusicKitBridge();
      if (!bridge.isReady) {
        console.log('🍎 [Main] MusicKit bridge not ready');
        return;
      }

      const state = await bridge.send('getPlaybackState');
      const status = state?.status;
      const position = state?.position || 0;

      // Use duration from MusicKit if we don't have it (or it's 0)
      // The Swift helper now includes duration from the Song object
      if ((!this.trackDuration || this.trackDuration === 0) && state?.duration) {
        console.log(`🍎 [Main] Using duration from MusicKit: ${state.duration}s`);
        this.trackDuration = state.duration;
      }

      // Send progress update to renderer
      this.sendToRenderer('applemusic-polling-progress', {
        status,
        position,
        duration: this.trackDuration,
        percentComplete: this.trackDuration > 0 ? (position / this.trackDuration) * 100 : 0
      });

      // Detect track ended - MusicKit may report 'stopped' or 'paused' when track finishes
      if (this.lastStatus === 'playing' && (status === 'stopped' || status === 'paused')) {
        // If paused, check if we're at/near the end of the track (genuine end vs user pause)
        if (status === 'paused') {
          const isNearEnd = this.trackDuration > 0 && (this.trackDuration - position) <= 3;
          const isAtEnd = this.trackDuration > 0 && position >= this.trackDuration - 1;
          if (isNearEnd || isAtEnd) {
            console.log(`🍎 [Main] Track paused at end (pos: ${position.toFixed(1)}s, duration: ${this.trackDuration}s), signaling advance...`);
            this.sendToRenderer('applemusic-polling-advance', { reason: 'paused-at-end' });
            this.stop();
            return;
          }
          // Otherwise it's a user pause, don't advance
          console.log(`🍎 [Main] Track paused mid-playback (pos: ${position.toFixed(1)}s), not advancing`);
        } else {
          // Status is 'stopped'
          console.log('🍎 [Main] Track stopped, signaling advance...');
          this.sendToRenderer('applemusic-polling-advance', { reason: 'stopped' });
          this.stop();
          return;
        }
      }

      // Detect near end of track (while still playing)
      if (status === 'playing' && this.trackDuration > 0) {
        const remaining = this.trackDuration - position;
        if (remaining <= 2) { // Within 2 seconds of end
          console.log('🍎 [Main] Track ending soon, signaling advance...');
          this.sendToRenderer('applemusic-polling-advance', { reason: 'near-end' });
          this.stop();
          return;
        }
      }

      // Fallback: If we have duration and position has reached/passed it
      if (this.trackDuration > 0 && position >= this.trackDuration) {
        console.log(`🍎 [Main] Position (${position.toFixed(1)}s) >= duration (${this.trackDuration}s), signaling advance...`);
        this.sendToRenderer('applemusic-polling-advance', { reason: 'position-past-end' });
        this.stop();
        return;
      }

      // Check if Apple Music moved to a different track (song ID or title changed)
      const currentSongId = state?.songId;
      const currentSongTitle = state?.songTitle;

      // First, check if we can confirm playback started for the expected track
      // We need to confirm before we can detect song changes (otherwise we might
      // trigger on a previous track that hasn't been replaced yet)
      if (!this.playbackConfirmed) {
        // Confirm if: song ID matches, OR (title matches AND position > 0 AND playing)
        const songIdMatches = currentSongId && currentSongId === this.expectedSongId;
        const titleMatches = currentSongTitle && this.trackTitle &&
          currentSongTitle.toLowerCase().trim() === this.trackTitle.toLowerCase().trim();
        const isPlaying = status === 'playing' && position > 0;

        if (songIdMatches || (titleMatches && isPlaying)) {
          this.playbackConfirmed = true;
          console.log(`🍎 [Main] Playback confirmed for expected track (songId: ${songIdMatches}, title: ${titleMatches})`);
        } else {
          // Not yet confirmed - skip song-changed detection for now
          // Log if we're still waiting
          if (this.pollCount <= 3) {
            console.log(`🍎 [Main] Waiting for playback to start... (poll ${this.pollCount}, currentSongId: ${currentSongId}, expected: ${this.expectedSongId})`);
          }
        }
      }

      // Only check for song changes AFTER playback has been confirmed
      // This prevents false positives when MusicKit is still switching tracks
      if (this.playbackConfirmed && currentSongId && this.expectedSongId) {
        // Compare catalog song IDs
        if (currentSongId !== this.expectedSongId) {
          console.log(`🍎 [Main] Song ID changed from ${this.expectedSongId} to ${currentSongId}, signaling advance...`);
          this.sendToRenderer('applemusic-polling-advance', { reason: 'song-changed' });
          this.stop();
          return;
        }
      } else if (this.playbackConfirmed && currentSongTitle && this.trackTitle) {
        // Fall back to title comparison if song ID not available
        // Normalize titles for comparison (lowercase, trim)
        const normalizedCurrent = currentSongTitle.toLowerCase().trim();
        const normalizedExpected = this.trackTitle.toLowerCase().trim();
        if (normalizedCurrent !== normalizedExpected) {
          console.log(`🍎 [Main] Song title changed from "${this.trackTitle}" to "${currentSongTitle}", signaling advance...`);
          this.sendToRenderer('applemusic-polling-advance', { reason: 'song-changed' });
          this.stop();
          return;
        }
      }

      // Detect if position wrapped back (track finished - large position drop)
      // This is the primary end-of-track detection when MusicKit doesn't report stopped/paused
      if (this.playbackConfirmed && this.lastPosition > 30 && position < 5) {
        console.log(`🍎 [Main] Position wraparound detected (${this.lastPosition.toFixed(1)}s → ${position.toFixed(1)}s), signaling advance...`);
        this.sendToRenderer('applemusic-polling-advance', { reason: 'position-wraparound' });
        this.stop();
        return;
      }

      // Track consecutive zero-position polls (after playback had been confirmed)
      // This catches cases where Apple Music stops without clear status change
      if (this.playbackConfirmed && position < 1) {
        this.zeroPositionCount++;
        console.log(`🍎 [Main] Position near zero (${position.toFixed(1)}s), consecutive count: ${this.zeroPositionCount}`);
        if (this.zeroPositionCount >= 2) {
          console.log('🍎 [Main] Position stuck at 0 for multiple polls, signaling advance...');
          this.sendToRenderer('applemusic-polling-advance', { reason: 'position-stuck' });
          this.stop();
          return;
        }
      } else if (position > 1) {
        // Reset zero count when position advances
        this.zeroPositionCount = 0;
      }

      this.lastStatus = status;
      this.lastPosition = position;

    } catch (error) {
      console.error('[Main] Apple Music polling error:', error.message);
    }
  },

  sendToRenderer(channel, data = {}) {
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send(channel, data);
    }
  }
};

// Amazon Music's ONE web-session host instance (#1356 M11, the teardown:
// amazon-web-player.js is deleted — the plugin owns every Amazon flow, the
// host owns the machinery). The instance lives in
// main-process/amazon-web-session.js and is registered with the bridge by
// reference, never re-created.
const amazonWebSession = require('./main-process/amazon-web-session');
const { registerWidevineBridgeIpc } = require('./main-process/widevine-bridge');

// Widevine playback runs in the renderer (Shaka on the shared HTMLAudioElement);
// the bridge relays manifest/license operations to main-side providers per
// resolver, OR to the renderer-mediated plugin pair (#1356 M4 — a resolver
// implementing getPlaybackManifest + relayLicense supplies the manifest itself
// and answers main-forwarded licence challenges; Amazon's DRM pair lives in
// the plugin since M9, so no provider is registered for 'amazonmusic').
// Sender gate, shared by the gated IPC bridges (the widevine license-oracle
// surface and the webSession primitives below): only the main window's top
// frame may call at all (relay gating rules in widevine-bridge.js).
const isMainWindowTopFrameSender = (event) => {
  if (!event || !event.sender || !mainWindow || mainWindow.isDestroyed()) return false;
  if (event.sender.id !== mainWindow.webContents.id) return false;
  const frame = event.senderFrame;
  return !!frame && frame.top === frame;
};
registerWidevineBridgeIpc({ ipcMain, isAllowedSender: isMainWindowTopFrameSender });

// #1220's plan-change push died with #1356 M10's status move: the plugin
// reads its own plan (its getStatus forces a fresh read on the settings
// path), and the renderer's status sweep — startup, Settings open, the
// resolver panel, a plan refusal — is what refreshes the tile. No plan-change
// event crosses this boundary anymore.

// The webSession IPC bridge (#1356): registered web-session hosts exposed to
// the renderer. Amazon's session is the ONE createWebSessionHost instance
// main-process/amazon-web-session.js owns (the one owner of the
// persist:amazon-music partition's webRequest slot) — registered here by
// reference, never re-created. The registration is LIVE as of the
// track-search move (#1356 M5): that layer is the bridge's first consumer
// (the plugin's spec-search runner drives this session through
// window.electron.webSession), the #1432 review's note-8 option — the
// exposure went on together with the preload's webSession block and its
// hostBridges entry. The bridge gates the sender like the widevine bridge,
// scopes fetch/pageFetch to the session's allowed hosts (exact hosts, https
// only, redirect hops re-checked host-side) and load/signIn to the same
// allowed hosts, caps the caller budgets, and shuttles the sign-in
// tick/decide/settled protocol (channel contract in
// docs/architecture/web-session.md, "The IPC bridge"). Every Amazon flow is
// the plugin's since #1356 — searches, catalog, playlists, recommendations,
// the DRM pair, sign-in/out, the status read and the diagnostic capture; the
// plugin drives the session through window.electron.webSession.
const { registerWebSession, registerWebSessionBridgeIpc } = require('./main-process/ipc/web-session-bridge');
registerWebSession('amazon-music', amazonWebSession);
registerWebSessionBridgeIpc({
  ipcMain,
  isAllowedSender: isMainWindowTopFrameSender,
  sendToRenderer: safeSendToRenderer
});

// macOS System Volume Monitor
// Polls system output volume and mute state, sends changes to renderer
const systemVolumeMonitor = {
  interval: null,
  lastVolume: null,
  lastMuted: null,
  POLL_INTERVAL: 1000, // 1 second

  start() {
    if (process.platform !== 'darwin') return;
    if (this.interval) return;

    console.log('[SystemVolume] Starting system volume monitoring');
    const { execFile } = require('child_process');

    this.interval = setInterval(() => {
      execFile('osascript', ['-e', 'get volume settings'], { timeout: 2000 }, (error, stdout) => {
        if (error) return;
        // Output: "output volume:70, output muted:false, alert volume:100, input volume:50"
        const volMatch = stdout.match(/output volume:(\d+)/);
        const muteMatch = stdout.match(/output muted:(true|false)/);
        if (!volMatch || !muteMatch) return;

        const volume = parseInt(volMatch[1], 10);
        const muted = muteMatch[1] === 'true';

        if (isNaN(volume)) return;

        if (volume !== this.lastVolume || muted !== this.lastMuted) {
          const wasNull = this.lastVolume === null;
          this.lastVolume = volume;
          this.lastMuted = muted;

          // Don't send the initial reading as a "change"
          if (wasNull) return;

          console.log(`[SystemVolume] Changed: volume=${volume}, muted=${muted}`);
          safeSendToRenderer('system-volume-changed', { volume, muted });
        }
      });
    }, this.POLL_INTERVAL);
  },

  stop() {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
      console.log('[SystemVolume] Stopped monitoring');
    }
  }
};

// Helper to wait for local files service to be ready
async function waitForLocalFilesService() {
  // If already initialized, return immediately
  if (localFilesService?.initialized) return localFilesService;

  // If init promise exists, wait for it
  if (localFilesServiceReady) {
    await localFilesServiceReady;
    return localFilesService;
  }

  // Service not created yet, poll until it's ready
  return new Promise((resolve, reject) => {
    let attempts = 0;
    const maxAttempts = 200; // 10 seconds max wait
    const checkInterval = setInterval(() => {
      attempts++;
      if (localFilesService?.initialized) {
        clearInterval(checkInterval);
        resolve(localFilesService);
      } else if (attempts >= maxAttempts) {
        clearInterval(checkInterval);
        reject(new Error('Timeout waiting for Local Files service'));
      }
    }, 50);
  });
}

// Read the persisted window bounds (parachord#878 splash-jump fix).
//
// Why this exists: the window used to be created at a hardcoded 1400x900
// and shown. On macOS the OS then restored the window to its actual
// last-session size *after* show() — so the splash painted at 1400x900,
// the window resized to the real size a beat later, and the
// viewport-centered splash wordmark visibly "jumped" as the viewport
// dimensions changed under it. (No CSS centering trick can fix that —
// center genuinely moves when the viewport resizes.) Persisting the
// bounds ourselves and applying them in the constructor means the window
// is BORN at its final size, there's no post-show resize, and the splash
// is stable from the first painted frame.
//
// Returns { width, height, x?, y? } or null. x/y are only included when
// the saved position still lands on a currently-connected display
// (guards against a window opening off-screen after a monitor is
// unplugged). Size is clamped to the min dimensions.
function getSavedWindowBounds() {
  try {
    const saved = store.get('window_bounds');
    if (!saved || typeof saved.width !== 'number' || typeof saved.height !== 'number') return null;
    const width = Math.max(1000, Math.round(saved.width));
    const height = Math.max(600, Math.round(saved.height));
    if (typeof saved.x === 'number' && typeof saved.y === 'number') {
      const { screen } = require('electron');
      const onScreen = screen.getAllDisplays().some(d => {
        const wa = d.workArea;
        // The saved rect must overlap this display's work area to count
        // as visible (a partial overlap is fine — the user can drag it
        // back; fully off-screen is the failure we're guarding against).
        return saved.x < wa.x + wa.width &&
               saved.x + width > wa.x &&
               saved.y < wa.y + wa.height &&
               saved.y + height > wa.y;
      });
      if (onScreen) return { x: Math.round(saved.x), y: Math.round(saved.y), width, height };
      return { width, height }; // off-screen position → keep size, let it center
    }
    return { width, height };
  } catch (e) {
    return null;
  }
}

// The window's backdrop per theme: what shows before the page paints and
// behind it while it resizes. Dark matches --bg-primary.
const WINDOW_BACKGROUND = { light: '#f3f4f6', dark: '#161616' };
function initialThemeFor(pref, systemDark) {
  return pref === 'dark' || (pref !== 'light' && systemDark) ? 'dark' : 'light';
}
function applyWindowBackground() {
  const bg = WINDOW_BACKGROUND[nativeTheme.shouldUseDarkColors ? 'dark' : 'light'];
  BrowserWindow.getAllWindows().forEach((win) => {
    try { win.setBackgroundColor(bg); } catch (_) { /* window closing */ }
  });
}

function createWindow() {
  console.log('Creating main window...');
  console.log('Preload path:', path.join(__dirname, 'preload.js'));

  const savedBounds = getSavedWindowBounds();
  // The window opens in the saved theme: its backdrop, and the renderer's
  // <html class="dark"> set by index.html before anything paints (via
  // --parachord-theme, read in preload.js). Without it a dark-mode launch
  // flashed light until React applied the class.
  const initialTheme = initialThemeFor(store.get('theme_preference'), nativeTheme.shouldUseDarkColors);
  // The saved size (main-process/ui-zoom.js): applied before the first
  // paint, and the minimum window grows with it so pages never lay out
  // narrower than at 100%.
  const initialZoom = normalizeZoom(store.get(UI_ZOOM_KEY));
  const initialMin = minSizeFor(initialZoom, require('electron').screen.getPrimaryDisplay().workAreaSize);

  mainWindow = new BrowserWindow({
    width: savedBounds?.width || 1400,
    height: savedBounds?.height || 900,
    ...(savedBounds && typeof savedBounds.x === 'number'
      ? { x: savedBounds.x, y: savedBounds.y }
      : {}),
    minWidth: initialMin.width,
    minHeight: initialMin.height,
    // Hidden title bar on macOS only — macOS menus live in the system menu bar,
    // so hiding the title bar is purely cosmetic. On Windows, the menu bar is part
    // of the window frame, so we use the default title bar to keep menus accessible.
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hidden' } : {}),
    frame: true,
    backgroundColor: WINDOW_BACKGROUND[initialTheme],
    icon: path.join(__dirname, 'assets/icons/icon512.png'),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
      zoomFactor: initialZoom,
      webviewTag: false,  // Disabled for security — use BrowserView or iframes instead
      backgroundThrottling: false,  // Prevent renderer throttle/suspension when backgrounded (music player needs this)
      // V8 code cache (parachord#878). Persists compiled bytecode for the
      // 3MB app.js between launches. First cold launch is unchanged (cache
      // populates as a side effect); every subsequent launch skips the
      // parse + compile phase entirely. Real-world saving: ~200-300ms of
      // app.js parse/compile time on a 2020-era machine. Cache lives in
      // ~/Library/Application Support/Parachord/Cache (or platform
      // equivalent) and self-invalidates when app.js content changes.
      v8CacheOptions: 'code',
      // Pass dev/prod signal to the sandboxed preload via process.argv.
      // The preload reads this to decide whether the renderer's console
      // wrapper forwards log/info to the real console (dev) or only to the
      // diagnostic ring buffer (prod). __dirname is not available in
      // sandboxed preloads, hence this argv-based path.
      additionalArguments: [`--parachord-is-dev=${!app.isPackaged}`, `--parachord-theme=${initialTheme}`]
    },
    show: false
  });

  // Text fields get the usual Cut / Copy / Paste menu, and selected text a
  // Copy menu. The app's own menus (tracks, albums, playlists) call
  // preventDefault in the page, so this only fires where nothing else
  // handles the right-click (design audit bug 31).
  mainWindow.webContents.on('context-menu', (_event, params) => {
    const flags = params.editFlags || {};
    let template = null;
    if (params.isEditable) {
      template = [
        { role: 'undo', enabled: !!flags.canUndo },
        { role: 'redo', enabled: !!flags.canRedo },
        { type: 'separator' },
        { role: 'cut', enabled: !!flags.canCut },
        { role: 'copy', enabled: !!flags.canCopy },
        { role: 'paste', enabled: !!flags.canPaste },
        { type: 'separator' },
        { role: 'selectAll', enabled: !!flags.canSelectAll },
      ];
    } else if (params.selectionText && params.selectionText.trim()) {
      template = [{ role: 'copy' }];
    }
    if (template) Menu.buildFromTemplate(template).popup({ window: mainWindow });
  });

  amazonWebSession.setHost(mainWindow);
  mainWindow.loadFile('index.html');

  let windowShown = false;
  const showWindow = () => {
    if (windowShown || !mainWindow || mainWindow.isDestroyed()) return;
    windowShown = true;
    mainWindow.show();

    // Send any pending protocol URL that was received before window was ready
    if (global.pendingProtocolUrl) {
      console.log('[Protocol] Sending pending URL:', redactSecrets(global.pendingProtocolUrl));
      safeSendToRenderer('protocol-url', global.pendingProtocolUrl);
      global.pendingProtocolUrl = null;
    }
  };

  mainWindow.once('ready-to-show', async () => {
    console.log('Window ready to show');
    // Apply dark class before showing to prevent flash of light mode
    try {
      const themePref = store.get('theme_preference');
      const shouldBeDark = themePref === 'dark' ||
        (themePref !== 'light' && nativeTheme.shouldUseDarkColors);
      if (shouldBeDark) {
        await mainWindow.webContents.executeJavaScript(
          "document.documentElement.classList.add('dark')"
        );
      }
    } catch(e) { console.warn('Theme pre-apply failed:', e); }
    showWindow();
  });

  // Fallback: force-show the window after 5 seconds even if ready-to-show
  // never fires (e.g., renderer crash or page load failure).
  setTimeout(() => {
    if (!windowShown) {
      console.warn('⚠️ Window ready-to-show did not fire within 5s — forcing show');
      showWindow();
    }
  }, 5000);

  // Detect renderer crashes and page load failures — auto-recover
  mainWindow.webContents.on('render-process-gone', (event, details) => {
    console.error('💥 Renderer process gone:', details.reason, details.exitCode);
    // Auto-reload on crash (but not on intentional kill/OOM which may recur)
    if (details.reason === 'crashed' || details.reason === 'abnormal-exit') {
      console.log('🔄 Auto-reloading after renderer crash...');
      setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.loadFile('index.html');
        }
      }, 1000);
    }
  });
  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL) => {
    console.error('❌ Page failed to load:', errorCode, errorDescription, validatedURL);
    showWindow(); // Show the window so the user sees something
  });
  mainWindow.on('unresponsive', () => {
    console.warn('⚠️ Window became unresponsive — reloading...');
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.reload();
    }
  });

  // Open DevTools in development
  if (process.argv.includes('--dev')) {
    mainWindow.webContents.openDevTools();
  }

  // Handle window.open() calls - needed for MusicKit JS Apple ID sign-in popup
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    // Apple's sign-in pop-up opens in a small app window; any other http(s)
    // URL opens in the browser; nothing else opens
    // (main-process/window-open-policy.js).
    const decision = windowOpenDecision(url);
    if (decision === 'apple-popup') {
      console.log('[MusicKit] Opening Apple auth popup');
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 600,
          height: 700,
          webPreferences: {
            nodeIntegration: false,
            contextIsolation: true
          }
        }
      };
    }

    const { shell } = require('electron');
    if (decision === 'external') shell.openExternal(url);
    else console.warn('[window-open] Refused a window for a non-http(s) URL');
    return { action: 'deny' };
  });

  // Persist window bounds so the next launch is BORN at this size — no
  // post-show resize, no splash-wordmark jump (parachord#878). Only save
  // "normal" bounds: when maximized / fullscreen / minimized, getBounds()
  // returns the special-state rect, so we skip and keep the last normal
  // size to restore to. Debounced because resize/move fire continuously
  // during a drag.
  let boundsSaveTimer = null;
  const persistWindowBounds = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized() || mainWindow.isMaximized() || mainWindow.isFullScreen()) return;
    try {
      store.set('window_bounds', mainWindow.getBounds());
    } catch (e) {
      console.warn('Failed to persist window bounds:', e && e.message);
    }
  };
  const scheduleBoundsSave = () => {
    if (boundsSaveTimer) clearTimeout(boundsSaveTimer);
    boundsSaveTimer = setTimeout(persistWindowBounds, 400);
  };
  mainWindow.on('resize', scheduleBoundsSave);
  mainWindow.on('move', scheduleBoundsSave);
  mainWindow.on('close', (event) => {
    if (boundsSaveTimer) { clearTimeout(boundsSaveTimer); boundsSaveTimer = null; }
    persistWindowBounds();
    if (shouldHideOnClose({
      platform: process.platform,
      isQuitting,
      closeToTray: Boolean(store.get(CLOSE_TO_TRAY_STORE_KEY)),
      trayActive: Boolean(trayController && trayController.isActive()),
    })) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on('show', () => { if (trayController) trayController.syncWindowVisibility(); });
  mainWindow.on('hide', () => { if (trayController) trayController.syncWindowVisibility(); });
  mainWindow.on('minimize', () => { if (trayController) trayController.syncWindowVisibility(); });
  mainWindow.on('restore', () => { if (trayController) trayController.syncWindowVisibility(); });

  mainWindow.on('closed', () => {
    amazonWebSession.setHost(null);
    mainWindow = null;
  });

  mainWindow.on('focus', () => {
    localFilesService?.onAppForeground();
    safeSendToRenderer('app-foreground');
  });

  mainWindow.on('blur', () => {
    localFilesService?.onAppBackground();
    safeSendToRenderer('app-background');
  });
}

// Spotify OAuth Server
function startAuthServer() {
  if (authServer) return;

  const expressApp = express();

  expressApp.get('/callback', (req, res) => {
    const code = req.query.code;
    const error = req.query.error;

    if (error) {
      // HTML-escape error to prevent XSS via crafted callback URLs
      const safeError = String(error).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      res.send(`
        <html>
          <body style="background: #1e1b4b; color: white; font-family: system-ui; text-align: center; padding: 50px;">
            <h1>❌ Authentication Failed</h1>
            <p>${safeError}</p>
            <p>You can close this window.</p>
          </body>
        </html>
      `);
      safeSendToRenderer('spotify-auth-error', error);
      return;
    }

    if (code) {
      res.send(`
        <html>
          <body style="background: #1e1b4b; color: white; font-family: system-ui; text-align: center; padding: 50px;">
            <h1>✅ Success!</h1>
            <p>Spotify authentication successful. You can close this window.</p>
            <script>setTimeout(() => window.close(), 2000);</script>
          </body>
        </html>
      `);

      // Exchange code for token
      exchangeCodeForToken(code);
    }
  });

  // SoundCloud OAuth callback
  expressApp.get('/callback/soundcloud', (req, res) => {
    const code = req.query.code;
    const error = req.query.error;
    const state = req.query.state;

    if (error) {
      // HTML-escape error to prevent XSS via crafted callback URLs
      const safeError = String(error).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      res.send(`
        <html>
          <body style="background: #1e1b4b; color: white; font-family: system-ui; text-align: center; padding: 50px;">
            <h1>❌ Authentication Failed</h1>
            <p>${safeError}</p>
            <p>You can close this window.</p>
          </body>
        </html>
      `);
      safeSendToRenderer('soundcloud-auth-error', error);
      return;
    }

    // Verify state parameter to prevent CSRF attacks
    if (soundcloudOAuthState && state !== soundcloudOAuthState) {
      console.error('❌ SoundCloud OAuth state mismatch — possible CSRF attack');
      res.send(`
        <html>
          <body style="background: #1e1b4b; color: white; font-family: system-ui; text-align: center; padding: 50px;">
            <h1>❌ Authentication Failed</h1>
            <p>Security validation failed. Please try again.</p>
            <p>You can close this window.</p>
          </body>
        </html>
      `);
      safeSendToRenderer('soundcloud-auth-error', 'OAuth state mismatch — please try connecting again.');
      soundcloudOAuthState = null;
      return;
    }
    soundcloudOAuthState = null;

    if (code) {
      res.send(`
        <html>
          <body style="background: #1e1b4b; color: #FF5500; font-family: system-ui; text-align: center; padding: 50px;">
            <h1>✅ Success!</h1>
            <p>SoundCloud authentication successful. You can close this window.</p>
            <script>setTimeout(() => window.close(), 2000);</script>
          </body>
        </html>
      `);

      // Exchange code for token
      exchangeSoundCloudCodeForToken(code);
    }
  });

  // Protocol command endpoint for Raycast/external control
  expressApp.get('/protocol', (req, res) => {
    const url = req.query.url;
    if (!url || !url.startsWith('parachord://')) {
      return res.status(400).json({ error: 'Invalid protocol URL' });
    }

    console.log('[Protocol HTTP] Received:', redactSecrets(url));

    // Focus the window and send to renderer
    if (mainWindow) {
      revealWindow(mainWindow);
      safeSendToRenderer('protocol-url', url);
      res.json({ success: true, url });
    } else {
      res.status(503).json({ error: 'Parachord not ready' });
    }
  });

  const port = getAuthPort();
  authServerState.port = port;
  // Express 5 also calls this callback when the bind fails, with the error;
  // that case is reported by the 'error' handler below.
  authServer = expressApp.listen(port, '127.0.0.1', (err) => {
    if (err) return;
    authServerState.listening = true;
    console.log(`Auth server running on http://127.0.0.1:${port}`);
    const envUri = process.env.SPOTIFY_REDIRECT_URI;
    if (envUri && !envUri.startsWith(`http://127.0.0.1:${port}/`)) {
      console.warn(`⚠️ SPOTIFY_REDIRECT_URI (${envUri}) does not point at the server's port ${port}; Spotify sign-in will not reach Parachord.`);
    }
  });
  // A port already in use used to fail silently: Spotify and SoundCloud
  // sign-in and the /protocol bridge just never answered. Record it for the
  // settings screen (which reads it on load) and tell an open window now.
  authServer.on('error', (err) => {
    authServerState.listening = false;
    authServerState.error = { code: err.code || 'ERROR', message: err.message };
    console.error(`❌ Auth server could not listen on 127.0.0.1:${port}:`, err.code || err.message);
    safeSendToRenderer('auth-server:error', { port, ...authServerState.error });
  });
}

// Safely send IPC message to the renderer — no-ops if the frame is disposed or window is gone
function safeSendToRenderer(channel, ...args) {
  try {
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send(channel, ...args);
    }
  } catch (e) {
    // Renderer frame disposed between check and send — ignore
  }
}

// WebSocket server for embed players (port 9876)
function startExtensionServer() {
  if (wss) return;

  const EXTENSION_PORT = 9876;

  // Create an HTTP server that handles Private Network Access (PNA) preflight
  // requests.  HTTPS pages (like parachord.com/demos) connecting to ws://127.0.0.1
  // trigger a CORS preflight in modern browsers.  Without a proper response the
  // browser silently blocks the WebSocket upgrade.
  const http = require('http');
  const httpServer = http.createServer((req, res) => {
    const origin = req.headers.origin || '*';
    const corsHeaders = {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Private-Network': 'true',
      'Access-Control-Max-Age': '86400'
    };

    // Handle CORS / PNA preflight
    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders);
      res.end();
      return;
    }

    // HTTP POST endpoint for embed buttons (fallback when WebSocket is blocked)
    if (req.method === 'POST' && req.url === '/import') {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        try {
          const message = JSON.parse(body);
          // Reuse the embed message handler with a no-op sendResponse
          const fakeWs = { send: () => {} };
          handleEmbedMessage(fakeWs, {
            type: 'embed',
            action: 'importPlaylist',
            requestId: 'http-' + Date.now(),
            payload: message
          });
          res.writeHead(200, { ...corsHeaders, 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true }));
        } catch (e) {
          res.writeHead(400, { ...corsHeaders, 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: 'Invalid JSON' }));
        }
      });
      return;
    }

    // Health check — also lets embed buttons detect if Parachord is running
    res.writeHead(200, corsHeaders);
    res.end('Parachord WS');
  });

  httpServer.listen(EXTENSION_PORT, '127.0.0.1', () => {
    console.log(`Embed WebSocket server running on ws://127.0.0.1:${EXTENSION_PORT}`);
  });

  wss = new WebSocket.Server({ server: httpServer });

  wss.on('connection', (ws) => {
    // Embed players connect here; browser extension now uses native messaging
    embedSockets.add(ws);
    console.log('Embed player connected');

    ws.on('message', (data) => {
      try {
        const message = JSON.parse(data.toString());
        if (message.type === 'embed') {
          handleEmbedMessage(ws, message);
        }
      } catch (error) {
        console.error('Failed to parse WebSocket message:', error);
      }
    });

    ws.on('close', () => {
      embedSockets.delete(ws);
      console.log('Embed player disconnected');
    });

    ws.on('error', (error) => {
      console.error('WebSocket error:', error);
    });
  });

  wss.on('error', (error) => {
    console.error('Embed server error:', error);
  });
}

// --- Native messaging IPC server ---
// The browser extension communicates via Chrome's native messaging API.
// Chrome spawns native-messaging/host.js which connects here over a local
// IPC socket (Unix socket on macOS/Linux, named pipe on Windows).

function getNativeMessagingSocketPath() {
  if (process.platform === 'win32') {
    return '\\\\.\\pipe\\parachord-native-messaging';
  }
  const os = require('os');
  return path.join(os.homedir(), '.parachord', 'native-messaging.sock');
}

function readLengthPrefixedMessages(stream, callback) {
  let buffer = Buffer.alloc(0);
  let expectedLen = null;

  stream.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);

    while (true) {
      if (expectedLen === null) {
        if (buffer.length < 4) break;
        expectedLen = buffer.readUInt32LE(0);
        buffer = buffer.subarray(4);
      }

      if (buffer.length < expectedLen) break;

      const json = buffer.subarray(0, expectedLen).toString('utf8');
      buffer = buffer.subarray(expectedLen);
      expectedLen = null;

      try {
        callback(JSON.parse(json));
      } catch (e) {
        // Skip malformed messages
      }
    }
  });
}

function sendToExtensionSocket(message) {
  if (!extensionSocket || extensionSocket.destroyed) return;
  const json = JSON.stringify(message);
  const payload = Buffer.from(json, 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(payload.length, 0);
  extensionSocket.write(header);
  extensionSocket.write(payload);
}

function startNativeMessagingServer() {
  if (nmIpcServer) return;

  const socketPath = getNativeMessagingSocketPath();

  // Ensure directory exists
  const socketDir = path.dirname(socketPath);
  fs.mkdirSync(socketDir, { recursive: true });

  // Clean up stale socket file (Unix only; named pipes clean themselves on Windows)
  if (process.platform !== 'win32') {
    try { fs.unlinkSync(socketPath); } catch (e) { /* not found — fine */ }
  }

  nmIpcServer = net.createServer((client) => {
    console.log('Native messaging host connected');

    readLengthPrefixedMessages(client, (message) => {
      // The host sends a hello message on connect — use it to register
      if (message.type === '_nm_hello') {
        extensionSocket = client;
        safeSendToRenderer('extension-connected');
        return;
      }

      // Forward all other messages to the renderer
      console.log('Extension message (NM):', message.type, message.event || message.action || redactSecrets(message.url) || '');
      safeSendToRenderer('extension-message', message);
    });

    client.on('close', () => {
      console.log('Native messaging host disconnected');
      if (extensionSocket === client) {
        extensionSocket = null;
        safeSendToRenderer('extension-disconnected');
      }
    });

    client.on('error', (error) => {
      console.error('Native messaging IPC error:', error.message);
    });
  });

  nmIpcServer.listen(socketPath, () => {
    console.log(`Native messaging IPC server listening on ${socketPath}`);
  });

  nmIpcServer.on('error', (error) => {
    console.error('Native messaging IPC server error:', error);
  });
}

// Register the native messaging host manifest so Chrome can find the host
function registerNativeMessagingHost() {
  try {
    const { install } = require('./native-messaging/install');
    // In packaged builds, native-messaging/ is asarUnpacked so Chrome can spawn it
    const hostAppPath = app.isPackaged ? app.getAppPath().replace('app.asar', 'app.asar.unpacked') : app.getAppPath();
    install(process.execPath, hostAppPath);
  } catch (error) {
    console.error('Failed to register native messaging host:', error.message);
  }
}

// Handle messages from embedded players
async function handleEmbedMessage(ws, message) {
  const { action, requestId, payload } = message;
  console.log('Embed message:', action, requestId || '');

  const sendResponse = (data) => {
    ws.send(JSON.stringify({
      type: 'embed-response',
      requestId,
      ...data
    }));
  };

  switch (action) {
    case 'ping':
      sendResponse({ success: true, parachordVersion: app.getVersion() });
      break;

    case 'getState':
      // Request state from renderer
      if (mainWindow) {
        const requestPromise = new Promise((resolve) => {
          pendingEmbedRequests.set(requestId, { ws, resolve });
          // Timeout after 5 seconds
          setTimeout(() => {
            if (pendingEmbedRequests.has(requestId)) {
              pendingEmbedRequests.delete(requestId);
              resolve({ success: false, error: 'Timeout' });
            }
          }, 5000);
        });
        safeSendToRenderer('embed-get-state', { requestId });
        const result = await requestPromise;
        sendResponse(result);
      } else {
        sendResponse({ success: false, error: 'App not ready' });
      }
      break;

    case 'search':
      // Request search from renderer
      if (mainWindow) {
        const requestPromise = new Promise((resolve) => {
          pendingEmbedRequests.set(requestId, { ws, resolve });
          setTimeout(() => {
            if (pendingEmbedRequests.has(requestId)) {
              pendingEmbedRequests.delete(requestId);
              resolve({ success: false, error: 'Timeout' });
            }
          }, 30000); // Longer timeout for search
        });
        safeSendToRenderer('embed-search', { requestId, query: payload?.query });
        const result = await requestPromise;
        sendResponse(result);
      } else {
        sendResponse({ success: false, error: 'App not ready' });
      }
      break;

    case 'play':
      if (mainWindow) {
        safeSendToRenderer('embed-play', { track: payload?.track, queue: payload?.queue });
        sendResponse({ success: true });
      } else {
        sendResponse({ success: false, error: 'App not ready' });
      }
      break;

    case 'queue':
      if (mainWindow) {
        safeSendToRenderer('embed-queue', { track: payload?.track });
        sendResponse({ success: true });
      } else {
        sendResponse({ success: false, error: 'App not ready' });
      }
      break;

    case 'pause':
      if (mainWindow) {
        safeSendToRenderer('embed-pause');
        sendResponse({ success: true });
      } else {
        sendResponse({ success: false, error: 'App not ready' });
      }
      break;

    case 'resume':
      if (mainWindow) {
        safeSendToRenderer('embed-resume');
        sendResponse({ success: true });
      } else {
        sendResponse({ success: false, error: 'App not ready' });
      }
      break;

    case 'next':
      if (mainWindow) {
        safeSendToRenderer('embed-next');
        sendResponse({ success: true });
      } else {
        sendResponse({ success: false, error: 'App not ready' });
      }
      break;

    case 'previous':
      if (mainWindow) {
        safeSendToRenderer('embed-previous');
        sendResponse({ success: true });
      } else {
        sendResponse({ success: false, error: 'App not ready' });
      }
      break;

    case 'setVolume':
      if (mainWindow) {
        safeSendToRenderer('embed-set-volume', { volume: payload?.volume });
        sendResponse({ success: true });
      } else {
        sendResponse({ success: false, error: 'App not ready' });
      }
      break;

    case 'importPlaylist':
      // Import a playlist from embed/button data
      if (mainWindow && payload) {
        // Bring window to front so the user sees the confirmation dialog
        revealWindow(mainWindow);

        if (payload.xspfUrl) {
          // XSPF URL — let the renderer fetch and parse it
          safeSendToRenderer('protocol-url',
            `parachord://import?url=${encodeURIComponent(payload.xspfUrl)}`
          );
        } else {
          const tracksB64 = Buffer.from(JSON.stringify(payload.tracks || [])).toString('base64');
          safeSendToRenderer('protocol-url',
            `parachord://import?title=${encodeURIComponent(payload.title || 'Imported Playlist')}&creator=${encodeURIComponent(payload.creator || 'Unknown')}&tracks=${encodeURIComponent(tracksB64)}`
          );
        }
        sendResponse({ success: true });
      } else {
        sendResponse({ success: false, error: 'App not ready or missing payload' });
      }
      break;

    default:
      sendResponse({ success: false, error: `Unknown action: ${action}` });
  }
}

// Broadcast playback state updates to all connected embed players
function broadcastToEmbeds(event, data) {
  const message = JSON.stringify({
    type: 'embed-event',
    event,
    ...data
  });
  embedSockets.forEach(ws => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(message);
    }
  });
}

async function exchangeCodeForToken(code) {
  console.log('=== Exchange Code for Token (PKCE) ===');
  console.log('Code received:', code ? 'Yes' : 'No');

  const { clientId, source } = getSpotifyCredentials();
  const redirectUri = spotifyRedirectUri();
  console.log('Using credentials from:', source);

  if (!spotifyCodeVerifier) {
    console.error('No PKCE code verifier found — did the auth flow start correctly?');
    safeSendToRenderer('spotify-auth-error', 'PKCE code verifier missing. Please try connecting again.');
    return;
  }

  try {
    const response = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: code,
        redirect_uri: redirectUri,
        client_id: clientId,
        code_verifier: spotifyCodeVerifier,
      }),
    });

    // Clear verifier after use (single-use)
    spotifyCodeVerifier = null;

    const data = await response.json();
    console.log('Spotify API response:', data.access_token ? 'Token received' : 'No token', data.error || '');

    if (data.access_token) {
      const expiryTime = Date.now() + (data.expires_in * 1000);
      
      console.log('Saving token to store...');
      store.set('spotify_token', data.access_token);
      store.set('spotify_refresh_token', data.refresh_token);
      store.set('spotify_token_expiry', expiryTime);
      // Record the scopes granted during this auth flow so we can detect
      // stale tokens that lack newer scopes (e.g. library sync scopes).
      if (data.scope) {
        store.set('spotify_token_scopes', data.scope);
      }
      console.log('Token saved. Expiry:', new Date(expiryTime).toISOString());

      // Verify it was saved
      const savedToken = store.get('spotify_token');
      console.log('Verification - token saved:', !!savedToken);

      safeSendToRenderer('spotify-auth-success', {
        token: data.access_token,
        expiresIn: data.expires_in
      });
      console.log('Auth success event sent to renderer');
    } else {
      console.error('No access token in response:', data);
    }
  } catch (error) {
    console.error('Token exchange error:', error);
    safeSendToRenderer('spotify-auth-error', error.message);
  }
}

// SoundCloud token exchange (OAuth 2.1 with PKCE)
async function exchangeSoundCloudCodeForToken(code) {
  console.log('=== SoundCloud Exchange Code for Token ===');
  console.log('Code received:', code ? 'Yes' : 'No');

  // Get credentials with fallback chain: user-stored > env
  const { clientId, clientSecret, source } = getSoundCloudCredentials();
  const redirectUri = soundCloudRedirectUri();
  console.log('Using credentials from:', source);

  // Validate credentials exist
  if (!clientId || !clientSecret) {
    console.error('❌ No SoundCloud credentials configured!');
    safeSendToRenderer('soundcloud-auth-error', 'SoundCloud requires API credentials. Configure them in Settings.');
    return;
  }

  if (!soundcloudCodeVerifier) {
    console.error('No PKCE code verifier found — did the auth flow start correctly?');
    safeSendToRenderer('soundcloud-auth-error', 'PKCE code verifier missing. Please try connecting again.');
    return;
  }

  try {
    const response = await fetch('https://secure.soundcloud.com/oauth/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: code,
        redirect_uri: redirectUri,
        client_id: clientId,
        client_secret: clientSecret,
        code_verifier: soundcloudCodeVerifier,
      }),
    });

    // Clear verifier after use (single-use)
    soundcloudCodeVerifier = null;

    const data = await response.json();
    console.log('SoundCloud API response:', data.access_token ? 'Token received' : 'No token', data.error || '');

    if (data.access_token) {
      const expiryTime = Date.now() + (data.expires_in * 1000);

      console.log('Saving SoundCloud token to store...');
      store.set('soundcloud_token', data.access_token);
      store.set('soundcloud_refresh_token', data.refresh_token);
      store.set('soundcloud_token_expiry', expiryTime);
      store.set('soundcloud_last_refresh', Date.now());
      console.log('SoundCloud token saved. Expiry:', new Date(expiryTime).toISOString());

      // Verify it was saved
      const savedToken = store.get('soundcloud_token');
      console.log('Verification - SoundCloud token saved:', !!savedToken);

      safeSendToRenderer('soundcloud-auth-success', {
        token: data.access_token,
        expiresIn: data.expires_in
      });
      console.log('SoundCloud auth success event sent to renderer');
    } else {
      console.error('No access token in SoundCloud response:', data);
      safeSendToRenderer('soundcloud-auth-error', data.error_description || 'Failed to get access token');
    }
  } catch (error) {
    console.error('SoundCloud token exchange error:', error);
    safeSendToRenderer('soundcloud-auth-error', error.message);
  }
}

// Register custom protocol schemes
// Must be called before app is ready
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'local-audio',
    privileges: {
      // standard is load-bearing for <audio> seeks. Without it Chromium aborts
      // the Range request a seek issues (net::ERR_ABORTED → MEDIA_ERR_NETWORK)
      // even when the 206 body is correct — the "file may have been moved or
      // deleted" dialog. Large files and network mounts hit this constantly
      // because the first response isn't fully buffered before the user seeks.
      // Verified on Electron 39: the same bytes seek successfully once the
      // scheme is standard (as file:// and http:// already do) and fail when
      // it isn't.
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
      bypassCSP: true
    }
  },
  {
    scheme: 'parachord',
    privileges: {
      secure: true,
      supportFetchAPI: false,
      standard: true
    }
  }
]);

// Handle protocol URLs - forward to renderer
function handleProtocolUrl(url) {
  console.log('[Protocol] Received URL:', redactSecrets(url));
  if (mainWindow) {
    // Focus the window
    revealWindow(mainWindow);
    // Send to renderer
    safeSendToRenderer('protocol-url', url);
  } else {
    // Store for when window is ready
    global.pendingProtocolUrl = url;
  }
}

// Handle protocol URLs on macOS (before app ready)
app.on('open-url', (event, url) => {
  event.preventDefault();
  if (url.startsWith('parachord://')) {
    handleProtocolUrl(url);
  }
});

// Single instance lock - handle protocol URLs on Windows/Linux
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', (event, argv) => {
    // Find protocol URL in argv (Windows/Linux)
    const url = argv.find(arg => arg.startsWith('parachord://'));
    if (url) {
      handleProtocolUrl(url);
    }
    // Focus the window (also unhides from Linux tray)
    if (mainWindow) {
      revealWindow(mainWindow);
    }
  });
}

app.whenReady().then(async () => {
  console.log('=== Electron App Starting ===');

  // Wait (bounded) for the Widevine CDM before anything opens a window. Kept at
  // the top so the rest of startup runs in the same order as before.
  await waitForWidevine();

  // Begin periodic in-app announcements fetch
  startAnnouncementsPolling();

  // Persist the Spotify abuse-mode circuit breaker across restarts (parachord#956
  // §2b) so a banned client_id isn't re-hammered after a relaunch.
  try {
    const spProvider = require('./sync-providers/spotify');
    if (spProvider && typeof spProvider._setBreakerStore === 'function') {
      spProvider._setBreakerStore({
        load: () => store.get('spotify_breaker_state'),
        // Every breaker transition also moves the cooldown the Sync menu shows.
        save: (s) => { store.set('spotify_breaker_state', s); announceSpotifyCooldown(); },
      });
    }
  } catch (e) { console.warn('[spotify-breaker] persistence wiring failed:', e && e.message); }

  // Extract mcp-stdio.js to a stable user-data path (parachord#866).
  //
  // AppImage mounts itself at /tmp/.mount_<RANDOMSUFFIX>/ via FUSE on
  // every launch — the suffix is regenerated per run, so resolving the
  // stdio bridge via __dirname produces a path that goes stale the
  // next time Parachord restarts. The MCP client config the user
  // copies from Settings then breaks on next launch.
  //
  // Fix: extract to app.getPath('userData')/mcp-stdio.js — XDG-conformant
  // on Linux (~/.config/Parachord/mcp-stdio.js), stable per-user on
  // every platform, independent of how Parachord was installed
  // (AppImage / .deb / source / Mac / Windows). Cheap — the bridge is a
  // few-KB Node script with no dependencies.
  //
  // Re-copies on every launch so the on-disk file always matches the
  // bundled version (handles upgrades automatically without a version
  // check).
  try {
    const sourceBase = app.isPackaged ? __dirname.replace('app.asar', 'app.asar.unpacked') : __dirname;
    const stdioSource = path.join(sourceBase, 'mcp-stdio.js');
    const stdioDest = path.join(app.getPath('userData'), 'mcp-stdio.js');
    fs.copyFileSync(stdioSource, stdioDest);
    console.log(`[MCP] Extracted stdio bridge to ${stdioDest}`);
  } catch (err) {
    // Non-fatal — Settings UI will fall back to __dirname-based path.
    // Logged so we know when this path silently degrades.
    console.warn('[MCP] Failed to extract stdio bridge to userData:', err.message);
  }

  // Register as default handler for parachord:// protocol
  if (process.defaultApp) {
    if (process.argv.length >= 2) {
      app.setAsDefaultProtocolClient('parachord', process.execPath, [path.resolve(process.argv[1])]);
    }
  } else {
    app.setAsDefaultProtocolClient('parachord');
  }
  console.log('[Protocol] Registered parachord:// protocol handler');

  // Check if launched with protocol URL in argv (Windows/Linux first launch)
  const protocolUrlArg = process.argv.find(arg => arg.startsWith('parachord://'));
  if (protocolUrlArg) {
    console.log('[Protocol] Found URL in argv:', redactSecrets(protocolUrlArg));
    global.pendingProtocolUrl = protocolUrlArg;
  }

  // Register protocol handler for local audio files. Streams the file
  // (including Range requests) instead of buffering the whole range — a seek
  // on a network mount asks for `bytes=<offset>-` through EOF, and reading
  // that in one shot is what turns an SMB stall into MEDIA_ERR_NETWORK.
  protocol.handle('local-audio', createLocalAudioHandler({
    fs,
    path,
    log: (...args) => console.log(...args),
    warn: (...args) => console.warn(...args), // retries are recoverable, not errors
    // null until the library service is up (serve the path, same as before).
    // After that, restoreWatchedPath allowlists against watch folders and
    // puts back the original case Chromium stripped from the URL host.
    watchFolders: () => {
      if (!localFilesService?.initialized) return null;
      return localFilesService.getWatchFolders();
    }
  }));

  // Generate MusicKit developer token from .p8 key.
  // Store the promise so config-get can await it (avoids race with renderer).
  musicKitTokenReady = generateMusicKitDeveloperToken().catch(err => {
    console.error('🍎 MusicKit: Token generation error:', err.message);
    return null;
  });

  // Before the window: the renderer must read the migrated collection (#1401).
  await runCollectionIdMigration();

  createWindow();

  // Explicitly allow all permission requests. This is needed because some
  // Electron versions silently deny HID/USB by default, which blocks Apple's
  // sign-in popup (Touch ID / passkeys) in the auth window. Rather than
  // maintaining a fragile whitelist of permission names (which varies across
  // Electron versions and can inadvertently block page rendering), allow all.
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    callback(true);
  });
  session.defaultSession.setPermissionCheckHandler(() => true);

  // Apple Music request-header rewrite (parachord#834). Apple's catalog +
  // library APIs accept requests with `Origin: https://beta.music.apple.com`
  // because that's the legitimate Apple Music web client. From a
  // parachord://app origin (or anything else that isn't beta.music.apple.com)
  // the requests fail with 403 even when authentication is otherwise fine,
  // because Apple's edge gates on the Origin / Referer pair. Rewriting these
  // headers — and the `:authority` pseudo-header that Electron's net stack
  // derives from the URL host — makes us look like the real web client.
  //
  // Filter is `apple.com`-broad rather than narrow to a specific path, because
  // the same gate trips on multiple sub-endpoints (catalog lookup, library
  // operations, user-token validation, playback license). Cider's prior art
  // shipping in production confirms this scope is correct. Headers below are
  // a byte-identical mirror of their setup.
  //
  // The auth window also runs on defaultSession (no partition) but its
  // requests are already FROM beta.music.apple.com — Origin would already be
  // beta.music.apple.com, so the rewrite is idempotent on that traffic.
  session.defaultSession.webRequest.onBeforeSendHeaders(async (details, callback) => {
    if (details.url.includes('apple.com')) {
      details.requestHeaders['Origin'] = 'https://beta.music.apple.com';
      details.requestHeaders['Referer'] = 'https://beta.music.apple.com';
      details.requestHeaders['DNT'] = '1';
      // `authority` is the HTTP/2 :authority pseudo-header. Electron exposes
      // it as a regular header here. Forcing it to amp-api.music.apple.com
      // makes Apple's edge route the request like it came from the web app
      // even when the URL host varies (e.g. api.music.apple.com).
      details.requestHeaders['authority'] = 'amp-api.music.apple.com';
      details.requestHeaders['sec-fetch-dest'] = 'empty';
      details.requestHeaders['sec-fetch-mode'] = 'cors';
      details.requestHeaders['sec-fetch-site'] = 'same-site';

      // One endpoint needs explicit Cookie injection: the account-info
      // probe at buy.itunes.apple.com/account/web/info. MusicKit JS reads
      // most cookies from its own localStorage state and includes them in
      // headers itself, but `itspod` for this endpoint specifically lives
      // outside that flow. Pull it from the main window's localStorage if
      // available (will be set after a successful auth-window cookie
      // harvest).
      if (details.url === 'https://buy.itunes.apple.com/account/web/info' && mainWindow && !mainWindow.isDestroyed()) {
        try {
          const itspod = await mainWindow.webContents.executeJavaScript(
            "window.localStorage.getItem('music.ampwebplay.itspod')"
          );
          if (itspod) {
            details.requestHeaders['Cookie'] = `itspod=${itspod}`;
          }
        } catch (e) {
          // Renderer not ready yet, or storage access failed. Proceed without
          // the cookie — the endpoint will 401 and the caller will handle it.
        }
      }
    }
    // Stamp the canonical MetaBrainz UA on their hosts. Renderer `fetch` can't
    // set User-Agent (forbidden header), so this override is the only place a
    // meaningful UA reaches MusicBrainz/ListenBrainz/CAA from renderer traffic.
    if (isMetaBrainzHost(details.url)) {
      details.requestHeaders['User-Agent'] = METABRAINZ_UA;
    }
    callback({ requestHeaders: details.requestHeaders });
  });

  // Start background services — wrap each in try/catch so a single
  // failure doesn't prevent the menu from being set up or the window
  // from showing.
  try { startAuthServer(); } catch (e) { console.error('Failed to start auth server:', e.message); }
  try { startExtensionServer(); } catch (e) { console.error('Failed to start extension server:', e.message); }
  try { startNativeMessagingServer(); } catch (e) { console.error('Failed to start native messaging server:', e.message); }
  try { registerNativeMessagingHost(); } catch (e) { console.error('Failed to register native messaging host:', e.message); }
  try { startMcpServer(mainWindow); } catch (e) { console.error('Failed to start MCP server:', e.message); }
  try { systemVolumeMonitor.start(); } catch (e) { console.error('Failed to start system volume monitor:', e.message); }

  // Set up application menu
  const isMac = process.platform === 'darwin';

  const template = [
    // App menu (macOS only)
    ...(isMac ? [{
      label: app.name,
      submenu: [
        {
          label: `About ${app.name}`,
          click: () => safeSendToRenderer('menu-action', 'open-about')
        },
        { type: 'separator' },
        {
          label: 'Settings…',
          accelerator: 'CmdOrCtrl+,',
          click: () => safeSendToRenderer('menu-action', 'open-settings')
        },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' }
      ]
    }] : []),

    // File menu
    {
      label: 'File',
      submenu: [
        {
          label: 'New Playlist',
          accelerator: 'CmdOrCtrl+N',
          click: () => safeSendToRenderer('menu-action', 'new-playlist')
        },
        {
          label: 'Add Friend…',
          click: () => safeSendToRenderer('menu-action', 'add-friend')
        },
        { type: 'separator' },
        {
          label: 'Import Playlist…',
          click: () => safeSendToRenderer('menu-action', 'import-playlist')
        },
        {
          label: 'Save Queue as Playlist…',
          click: () => safeSendToRenderer('menu-action', 'export-playlist')
        },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' }
      ]
    },

    // Edit menu
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        ...(isMac ? [
          { role: 'pasteAndMatchStyle' },
          { role: 'delete' },
          { role: 'selectAll' }
        ] : [
          { role: 'delete' },
          { type: 'separator' },
          { role: 'selectAll' }
        ]),
        { type: 'separator' },
        {
          label: 'Find…',
          accelerator: 'CmdOrCtrl+F',
          click: () => safeSendToRenderer('menu-action', 'focus-search')
        }
      ]
    },

    // Playback menu
    {
      label: 'Playback',
      submenu: [
        {
          label: 'Play/Pause',
          // Note: Space accelerator removed - conflicts with text input in chat
          // Use media keys or click the playbar button instead
          click: () => safeSendToRenderer('menu-action', 'play-pause')
        },
        {
          label: 'Previous Track',
          accelerator: 'CmdOrCtrl+Left',
          click: () => safeSendToRenderer('menu-action', 'previous-track')
        },
        {
          label: 'Next Track',
          accelerator: 'CmdOrCtrl+Right',
          click: () => safeSendToRenderer('menu-action', 'next-track')
        },
        { type: 'separator' },
        {
          label: 'Shuffle',
          accelerator: 'CmdOrCtrl+S',
          click: () => safeSendToRenderer('menu-action', 'toggle-shuffle')
        }
      ]
    },

    // View menu
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { type: 'separator' },
        // The size setting's steps (main-process/ui-zoom.js), saved like the
        // Settings choice; not the built-in zoom roles, which don't persist
        // or move the window's minimum size.
        { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: () => uiZoom.step(0) },
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+=', click: () => uiZoom.step(1) },
        { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: () => uiZoom.step(-1) }
      ]
    },

    // Window menu
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        ...(isMac ? [
          { type: 'separator' },
          { role: 'front' },
          { type: 'separator' },
          { role: 'window' }
        ] : [
          { role: 'close' }
        ])
      ]
    },

    // Help menu
    {
      label: 'Help',
      submenu: [
        {
          label: 'Check for Updates…',
          click: () => {
            safeSendToRenderer('menu-action', 'check-for-updates');
          }
        },
        { type: 'separator' },
        {
          label: 'Parachord Website',
          click: async () => {
            await shell.openExternal('https://parachord.com');
          }
        },
        {
          label: 'Report a Problem…',
          click: async () => {
            await shell.openExternal('https://github.com/Parachord/parachord/issues');
          }
        },
        {
          label: 'Keyboard Shortcuts',
          accelerator: 'CmdOrCtrl+/',
          click: () => safeSendToRenderer('menu-action', 'show-shortcuts')
        },
        {
          // Routes to window.copyDiagnosticLog() in the renderer; see
          // app.js's diagnostic-log buffer block. Lets bug reporters
          // attach a recent-history dump without opening DevTools.
          label: 'Copy Diagnostic Log',
          accelerator: process.platform === 'darwin' ? 'Cmd+Shift+L' : 'Ctrl+Shift+L',
          click: () => {
            safeSendToRenderer('menu-action', 'copy-diagnostic-log');
          }
        },
        { type: 'separator' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' }
      ]
    }
  ];

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);

  // Auto-updater setup (only if available)
  if (autoUpdater) {
    autoUpdater.on('checking-for-update', () => {
      console.log('🔄 Checking for updates...');
      safeSendToRenderer('updater-status', { status: 'checking' });
    });

    autoUpdater.on('update-available', (info) => {
      console.log('✅ Update available:', info.version);
      userInitiatedUpdateCheck = false;
      safeSendToRenderer('updater-status', {
        status: 'available',
        version: info.version,
        releaseNotes: info.releaseNotes
      });
    });

    autoUpdater.on('update-not-available', () => {
      console.log('✅ App is up to date');
      userInitiatedUpdateCheck = false;
      safeSendToRenderer('updater-status', { status: 'up-to-date' });
    });

    autoUpdater.on('download-progress', (progress) => {
      console.log(`📥 Download progress: ${Math.round(progress.percent)}%`);
      safeSendToRenderer('updater-status', {
        status: 'downloading',
        percent: progress.percent
      });
    });

    autoUpdater.on('update-downloaded', (info) => {
      console.log('✅ Update downloaded:', info.version);
      safeSendToRenderer('updater-status', {
        status: 'downloaded',
        version: info.version
      });
    });

    autoUpdater.on('error', (err) => {
      console.error('❌ Auto-updater error:', err.message);
      // Always forward errors to the renderer so download/install failures
      // are visible. Only suppress the generic startup check errors.
      if (userInitiatedUpdateCheck) {
        userInitiatedUpdateCheck = false;
      }
      safeSendToRenderer('updater-status', {
        status: 'error',
        error: err.message || 'An update error occurred.'
      });
    });

    // Check for updates after a short delay (don't block startup)
    setTimeout(() => {
      autoUpdater.checkForUpdates().catch(err => {
        console.log('Update check skipped:', err.message);
      });
    }, 5000);
  }

  // Initialize Local Files service
  localFilesService = new LocalFilesService(app.getPath('userData'));
  localFilesServiceReady = localFilesService.init().then(() => {
    console.log('Local Files service ready');

    // Set up library change notifications
    localFilesService.setLibraryChangedCallback((changes) => {
      safeSendToRenderer('localFiles:libraryChanged', changes);
    });

    return localFilesService;
  }).catch(err => {
    console.error('Failed to initialize Local Files service:', err);
    throw err;
  });

  // Register media key shortcuts
  globalShortcut.register('MediaPlayPause', () => {
    safeSendToRenderer('media-key', 'playpause');
  });

  globalShortcut.register('MediaNextTrack', () => {
    safeSendToRenderer('media-key', 'next');
  });

  globalShortcut.register('MediaPreviousTrack', () => {
    safeSendToRenderer('media-key', 'previous');
  });

  // Apply saved media key setting on startup
  const savedMediaKeySetting = store.get('media-key-handling') || 'always';
  if (savedMediaKeySetting === 'never') {
    globalShortcut.unregister('MediaPlayPause');
    globalShortcut.unregister('MediaNextTrack');
    globalShortcut.unregister('MediaPreviousTrack');
    mediaKeysRegistered = false;
  }

  // MPRIS init (parachord#848) — Linux-only D-Bus integration so
  // playerctl + DE media widgets (KDE Plasma, GNOME, etc.) see
  // Parachord with full now-playing metadata and can route media keys
  // through the standard MPRIS dispatch. Gated on the same setting as
  // globalShortcut so opting out of media-key capture also silences
  // MPRIS controls (user opts out for a reason — usually Spotify
  // desktop's own MPRIS competing for the same dispatch).
  if (process.platform === 'linux' && savedMediaKeySetting !== 'never') {
    try {
      const createMprisPlayer = require('./mpris-player');
      mprisPlayer = createMprisPlayer({
        onControl: (event) => {
          // Forward DE control to renderer via the existing IPC channel
          safeSendToRenderer('mpris-control', event);
        },
      });
    } catch (err) {
      console.warn('[MPRIS] init failed (non-fatal):', err.message);
    }
  }

  // Linux system tray — always visible on Linux (restricted to Linux for now).
  // Left-click toggles the main window; right-click exposes playback controls
  // (Play/Pause, Next, Previous), Show/Hide, and Quit. Uses the same
  // mpris-control channel as MPRIS so tray clicks hit the renderer's
  // idempotent, deduped transport handler regardless of media-key-handling.
  if (process.platform === 'linux') {
    trayController = createTrayController({
      platform: process.platform,
      Tray,
      Menu,
      nativeImage,
      iconPath: path.join(__dirname, TRAY_ICON_RELATIVE_PATH),
      getWindow: () => mainWindow,
      onControl: (event) => {
        safeSendToRenderer('mpris-control', event);
      },
      onQuit: () => {
        app.quit();
      },
      onCreateWindow: () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow();
      },
    });
  }

  // Discord Rich Presence — only start connecting when the user has opted in,
  // so a disabled feature costs no socket attempt and no reconnect timer.
  hydrateDiscordPresence(store);

  // Embedded web players (Amazon's hidden views) — OS media keys that
  // Chromium routes to the embedded page's active media session are hijacked
  // by the preload's mediaSession shim (embedded-player-kit.js) and arrive
  // on `embedded-player-media-key`; forward them into the same channel
  // native MPRIS uses so they hit the renderer's idempotent, deduped
  // transport handler. Gated on the same setting as globalShortcuts/MPRIS.
  const { registerEmbeddedPlayerIpc } = require('./main-process/ipc/embedded-player');
  registerEmbeddedPlayerIpc({
    ipcMain,
    safeSendToRenderer,
    mediaKeysEnabled: () => (store.get('media-key-handling') || 'always') !== 'never'
  });
  // Widevine audio plays in the MAIN window now — its mediaSession is the
  // app's own (#976 feed), so no embedded-player mirror is bound for Amazon.
  // The kit stays registered above for future third-party embedders.

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

// Pause Spotify on quit: it plays in the Spotify app, so it would play on
// with nothing in control. The token goes through ensureValidSpotifyToken
// (an expired one is refreshed first, and a 401 forces one refresh), and the
// whole step is bounded (main-process/quit-cleanup.js).
const pauseSpotifyPlayback = async () => {
  const outcome = await pauseSpotifyOnQuit({
    getToken: ensureValidSpotifyToken,
    // While Spotify's rate-limit pause runs, a request would only be refused.
    sendPause: (token) => (sharedPause.isPaused()
      ? Promise.resolve(spotifyPausedResponse(sharedPause.msRemaining()))
      : fetch('https://api.spotify.com/v1/me/player/pause', {
        method: 'PUT',
        headers: { 'Authorization': `Bearer ${token}` },
        signal: AbortSignal.timeout(SPOTIFY_QUIT_PAUSE_TIMEOUT_MS)
      }))
  });
  if (outcome === 'paused') console.log('✅ Spotify playback paused on quit');
  else if (outcome === 'nothing-playing') console.log('ℹ️ Spotify: no active playback to pause');
  else if (outcome !== 'no-token') console.log(`⚠️ Spotify pause on quit: ${outcome}`);
};

let isQuitting = false;

app.on('before-quit', async (event) => {
  // Prevent multiple quit attempts and ensure we wait for cleanup
  if (isQuitting) return;

  // Prevent default quit to allow async cleanup
  event.preventDefault();
  isQuitting = true;

  // Destroy the tray icon before app.exit(0) so no ghost icon lingers on Linux panels
  if (trayController) trayController.destroy();

  // Pause Spotify before quitting
  await pauseSpotifyPlayback();

  // Now actually quit
  app.exit(0);
});

app.on('window-all-closed', async () => {
  if (process.platform !== 'darwin' && trayController) {
    trayController.destroy();
  }
  globalShortcut.unregisterAll();
  if (authServer) {
    authServer.close();
  }
  if (wss) {
    wss.close();
  }
  if (nmIpcServer) {
    nmIpcServer.close();
    // Clean up socket file on shutdown
    if (process.platform !== 'win32') {
      try { fs.unlinkSync(getNativeMessagingSocketPath()); } catch (e) { /* ignore */ }
    }
  }
  stopMcpServer();
  if (localFilesService) {
    localFilesService.shutdown();
  }
  // Also try to pause Spotify here as a backup
  await pauseSpotifyPlayback();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// Media key handling IPC handlers
// Allows renderer to update media key capture settings dynamically
let mediaKeysRegistered = true; // Track current state

// MPRIS (Linux D-Bus media-key + DE widget integration, parachord#848).
// Null on non-Linux or when init failed; methods are gated at call sites.
let mprisPlayer = null;

// Linux system tray controller (main-process/tray.js). Null on non-Linux or
// when Tray creation failed; methods are gated at call sites.
let trayController = null;

// Now-playing mirror for embedded web players (Amazon's hidden views) — the
// embedded view's session is the app's ACTIVE session during its playback,
// and with the page's metadata blocked the OS card falls back to the page's
// own label ("Amazon Music", the document title). Created in whenReady;
// the mpris:update-* handlers below feed it alongside the native MPRIS
// player. Skipped on Linux: Chromium's OS media integration is disabled
// process-wide there (the disable-features block at the top of this file),
// so there is no entry to mirror into — the native player is the single
// surface.

const registerMediaKeys = () => {
  if (mediaKeysRegistered) return;
  globalShortcut.register('MediaPlayPause', () => {
    safeSendToRenderer('media-key', 'playpause');
  });
  globalShortcut.register('MediaNextTrack', () => {
    safeSendToRenderer('media-key', 'next');
  });
  globalShortcut.register('MediaPreviousTrack', () => {
    safeSendToRenderer('media-key', 'previous');
  });
  mediaKeysRegistered = true;
};

const unregisterMediaKeys = () => {
  if (!mediaKeysRegistered) return;
  globalShortcut.unregister('MediaPlayPause');
  globalShortcut.unregister('MediaNextTrack');
  globalShortcut.unregister('MediaPreviousTrack');
  mediaKeysRegistered = false;
};

ipcMain.handle('media-keys-set-mode', (event, mode) => {
  // mode: 'always' | 'non-spotify' | 'never'
  store.set('media-key-handling', mode);

  if (mode === 'never') {
    unregisterMediaKeys();
  } else if (mode === 'always') {
    registerMediaKeys();
  }
  // 'non-spotify' mode is handled dynamically based on playback source
  return { success: true };
});

ipcMain.handle('media-keys-get-mode', () => {
  return store.get('media-key-handling') || 'always';
});

// Called by renderer when playback source changes (for 'non-spotify' mode)
ipcMain.handle('media-keys-update-playback-source', (event, source) => {
  const mode = store.get('media-key-handling') || 'always';
  if (mode === 'non-spotify') {
    if (source === 'spotify') {
      unregisterMediaKeys();
    } else {
      registerMediaKeys();
    }
  }
  return { success: true };
});

// ── MPRIS state push (parachord#848) ─────────────────────────────
//
// Renderer fires these on track change, play/pause, seek, shuffle/loop
// toggles. Main forwards to the MPRIS wrapper which talks to D-Bus.
// All no-ops when mprisPlayer is null (non-Linux, init failed, or user
// has media-key-handling set to 'never').
ipcMain.handle('mpris:update-track', (event, track) => {
  if (mprisPlayer) mprisPlayer.updateTrack(track);
  if (trayController) trayController.updateTrack(track);
});

ipcMain.handle('mpris:update-playback-state', (event, state) => {
  if (mprisPlayer) mprisPlayer.updatePlaybackState(state);
  if (trayController) trayController.updatePlaybackState(state);
});

ipcMain.handle('mpris:update-position', (event, positionSeconds) => {
  if (mprisPlayer) mprisPlayer.updatePosition(positionSeconds);
});

ipcMain.handle('mpris:update-shuffle', (event, shuffle) => {
  if (mprisPlayer) mprisPlayer.updateShuffle(shuffle);
});

ipcMain.handle('mpris:update-loop', (event, loop) => {
  if (mprisPlayer) mprisPlayer.updateLoop(loop);
});

// ── Discord Rich Presence state push ────────────────────────────
//
// Same shape as the MPRIS feed above: the renderer fires these on track
// change / play-pause / seek — those handlers live in
// main-process/ipc/discord-presence.js with the presence singleton.
registerDiscordPresenceIpc({ ipcMain, store });

// Crypto utilities for scrobbling (Last.fm requires MD5 signatures)
const crypto = require('crypto');

ipcMain.handle('crypto-md5', (event, input) => {
  return crypto.createHash('md5').update(input).digest('hex');
});

// The app's built-in Last.fm key and secret: a developer's .env, else the
// lastfm.json the release build writes from GitHub secrets (bundled as keys/).
// Never in the source: the repository is public (main-process/lastfm-credentials.js).
// `legacy` is the previous built-in pair after a rotation, kept only so the
// Last.fm sessions made with it keep signing.
const { loadLastfmCredentials, LASTFM_CREDENTIALS_FILE } = require('./main-process/lastfm-credentials');
const LASTFM_CREDENTIALS = loadLastfmCredentials({
  env: process.env,
  paths: [
    path.join(__dirname, 'resources', 'keys', LASTFM_CREDENTIALS_FILE),
    path.join(process.resourcesPath || __dirname, 'keys', LASTFM_CREDENTIALS_FILE),
  ],
  readFile: (p) => fs.readFileSync(p, 'utf8'),
});
if (LASTFM_CREDENTIALS.current) {
  console.log(`Last.fm: built-in key from ${LASTFM_CREDENTIALS.current.source === 'environment' ? '.env' : 'the build'}${LASTFM_CREDENTIALS.legacy ? ' (and the previous key, for older sessions)' : ''}`);
} else {
  console.warn('Last.fm: this build has no built-in key, so Last.fm needs a key of your own (the Last.fm plug-in\'s Advanced settings)');
}
// Spotify requires BYOK (Bring Your Own Key) — each user must register their own app
// at developer.spotify.com/dashboard due to Spotify's 5-user dev mode limit
// SoundCloud fallback credentials - app's registered OAuth client
const FALLBACK_SOUNDCLOUD_CLIENT_ID = 'O2HcIaRQu87Kbf4CP34FpDi87nR2XTcr';
const FALLBACK_SOUNDCLOUD_CLIENT_SECRET = 'ylYKJ1OW7YKqd3iSPreTc1wTeHcZRAMD';

// PKCE (Proof Key for Code Exchange) helpers for OAuth 2.1 flows
// Used by Spotify and SoundCloud to securely exchange authorization codes.
let spotifyCodeVerifier = null;
let soundcloudCodeVerifier = null;
let soundcloudOAuthState = null;

function generateCodeVerifier() {
  return crypto.randomBytes(32).toString('base64url');
}

function generateCodeChallenge(verifier) {
  return crypto.createHash('sha256').update(verifier).digest('base64url');
}

// MusicKit developer token - generated from .p8 private key at startup
const MUSICKIT_TEAM_ID = 'YR3XETE537';
const MUSICKIT_KEY_ID = '437JVHZMMK';
let generatedMusicKitToken = null;
const {
  tokenExpiry: musicKitTokenExpiry,
  isTokenExpired: isMusicKitTokenExpired,
  pickDeveloperToken: pickMusicKitDeveloperToken,
} = require('./main-process/musickit-token');
const loggedExpiredMusicKitTokens = new Set(); // config-get is called often; warn once per source
let musicKitTokenReady = Promise.resolve(null); // resolved by generateMusicKitDeveloperToken()

/**
 * Generate a MusicKit developer token from the bundled .p8 private key.
 * Called at app startup. The token is cached for the process lifetime.
 * Users auth with their own Apple Music subscription via MusicKit JS.
 */
async function generateMusicKitDeveloperToken() {
  // If user set a token via env, skip generation, unless it has expired
  // (MusicKit refuses an expired one; generate a fresh one from the key instead)
  if (process.env.MUSICKIT_DEVELOPER_TOKEN) {
    if (!isMusicKitTokenExpired(process.env.MUSICKIT_DEVELOPER_TOKEN)) {
      console.log('🍎 MusicKit: Using developer token from environment');
      generatedMusicKitToken = process.env.MUSICKIT_DEVELOPER_TOKEN;
      return generatedMusicKitToken;
    }
    console.warn(`🍎 MusicKit: MUSICKIT_DEVELOPER_TOKEN in the environment expired on ${new Date(musicKitTokenExpiry(process.env.MUSICKIT_DEVELOPER_TOKEN) * 1000).toISOString().slice(0, 10)}; generating one from the key instead`);
  }

  const keyFileName = `AuthKey_${MUSICKIT_KEY_ID}.p8`;

  // Search for .p8 key in known locations
  const searchPaths = [
    path.join(__dirname, 'resources', 'keys', keyFileName),
    path.join(__dirname, 'resources', 'keys'),
    path.join(process.resourcesPath || __dirname, 'keys', keyFileName),
    path.join(process.resourcesPath || __dirname, 'keys'),
  ];

  let keyPath = null;
  for (const searchPath of searchPaths) {
    try {
      const stat = fs.statSync(searchPath);
      if (stat.isFile() && searchPath.endsWith('.p8')) {
        keyPath = searchPath;
        break;
      }
      if (stat.isDirectory()) {
        const files = fs.readdirSync(searchPath);
        const p8File = files.find(f => f.endsWith('.p8'));
        if (p8File) {
          keyPath = path.join(searchPath, p8File);
          break;
        }
      }
    } catch (e) {
      // Path doesn't exist, skip
    }
  }

  if (!keyPath) {
    console.log('🍎 MusicKit: No .p8 private key found — MusicKit JS will require manual token config');
    console.log('🍎 Place your AuthKey_*.p8 file in resources/keys/ for automatic token generation');
    return null;
  }

  try {
    const crypto = require('crypto');
    const privateKeyContent = fs.readFileSync(keyPath, 'utf8').trim();

    // Validate PEM format
    if (!privateKeyContent.startsWith('-----BEGIN PRIVATE KEY-----')) {
      console.error('🍎 MusicKit: Key file does not contain a valid PKCS#8 PEM private key');
      console.error('🍎 MusicKit: First 40 chars:', JSON.stringify(privateKeyContent.substring(0, 40)));
      return null;
    }

    // Base64url encode helper
    const base64url = (data) => {
      const buf = typeof data === 'string' ? Buffer.from(data) : data;
      return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
    };

    const now = Math.floor(Date.now() / 1000);
    const expiryDays = 180;

    // Build JWT using Node.js built-in crypto (avoids fragile ESM import of jose)
    const header = JSON.stringify({ alg: 'ES256', kid: MUSICKIT_KEY_ID });
    const payload = JSON.stringify({
      iss: MUSICKIT_TEAM_ID,
      iat: now,
      exp: now + (expiryDays * 24 * 60 * 60)
    });

    const signingInput = `${base64url(header)}.${base64url(payload)}`;
    const privateKey = crypto.createPrivateKey(privateKeyContent);
    const signature = crypto.sign('SHA256', Buffer.from(signingInput), {
      key: privateKey,
      dsaEncoding: 'ieee-p1363' // JWT requires raw R||S format, not DER
    });

    const token = `${signingInput}.${base64url(signature)}`;
    generatedMusicKitToken = token;
    console.log(`🍎 MusicKit: Developer token generated from ${path.basename(keyPath)} (expires in ${expiryDays} days)`);
    return token;
  } catch (error) {
    console.error('🍎 MusicKit: Failed to generate developer token:', error.message);
    console.error('🍎 MusicKit: Stack:', error.stack);
    return null;
  }
}

// Helper to get Spotify credentials with priority: user-stored > env
// No fallback — Spotify requires BYOK due to 5-user dev mode limit
function getSpotifyCredentials() {
  // First check user-configured Client ID (stored via UI)
  const userClientId = store.get('spotify_client_id');

  if (userClientId) {
    console.log('🔑 Using user-configured Spotify Client ID');
    return {
      clientId: userClientId,
      source: 'user'
    };
  }

  // Then check environment variable
  if (process.env.SPOTIFY_CLIENT_ID) {
    console.log('🔑 Using environment Spotify Client ID');
    return {
      clientId: process.env.SPOTIFY_CLIENT_ID,
      source: 'env'
    };
  }

  // No fallback — user must provide their own Client ID
  console.log('🔑 No Spotify Client ID configured');
  return {
    clientId: null,
    source: 'none'
  };
}

/**
 * Clear all persisted Spotify user-token state. Shared by the
 * spotify-disconnect IPC and the invalid_grant terminal-failure path so
 * both wipe exactly the same keys. Does NOT touch credentials
 * (spotify_client_id) — only the per-user token set.
 */
function clearSpotifyTokens() {
  store.delete('spotify_token');
  store.delete('spotify_refresh_token');
  store.delete('spotify_token_expiry');
  store.delete('spotify_token_scopes');
}

// Throttle so a burst of concurrent failed refreshes (e.g. 20 tracks
// resolving at once when the token just died) only prompts re-auth once.
let lastSpotifyReauthPromptAt = 0;

/**
 * Broadcast `spotify:reauth-required` to the renderer so it can flip to
 * the disconnected state and prompt the user to sign in again. Mirrors
 * the Apple Music `applemusic:reauth-required` pattern.
 */
function emitSpotifyReauthRequired(reason) {
  const now = Date.now();
  if (now - lastSpotifyReauthPromptAt < 30_000) return;
  lastSpotifyReauthPromptAt = now;
  try {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win && !win.isDestroyed()) {
        win.webContents.send('spotify:reauth-required', { reason });
      }
    }
    console.warn(`[Spotify] Emitted spotify:reauth-required (reason=${reason})`);
  } catch (err) {
    console.warn('[Spotify] Could not emit reauth prompt:', err && err.message);
  }
}

/**
 * Classify a Spotify token-refresh response.
 *   - 'ok'       — refresh succeeded (caller reads the body for the new token)
 *   - 'terminal' — invalid_grant / invalid_client: the refresh token is dead.
 *                  Discard stored tokens and prompt re-auth. Do NOT retry.
 *   - 'transient'— 429 / 5xx / network: keep the stored token, fail this
 *                  attempt only, retry on the next call.
 *
 * Per Spotify's June 2026 notice: refresh tokens expire after six months,
 * and an expired one returns HTTP 400 `{ "error": "invalid_grant" }`. The
 * required handling is: discard the token (don't retry) + re-auth. We treat
 * invalid_grant/invalid_client as terminal; everything else as transient so
 * a server blip or rate-limit never logs the user out.
 */
function classifySpotifyRefresh(status, body) {
  if (status >= 200 && status < 300) return 'ok';
  const err = body && typeof body.error === 'string' ? body.error : null;
  if (status === 400 && (err === 'invalid_grant' || err === 'invalid_client')) {
    return 'terminal';
  }
  // 401/403 with invalid_grant/invalid_client are also terminal (some
  // Spotify edges return 401 for a revoked grant).
  if ((status === 401 || status === 403) && (err === 'invalid_grant' || err === 'invalid_client')) {
    return 'terminal';
  }
  return 'transient';
}

// Single-flight Spotify token refresh (parachord stampede guard).
//
// `ensureValidSpotifyToken` is called from ~14 sites in main (sync track/
// album/artist/playlist passes, playback, library fetch — several run
// concurrently) and the `spotify-check-token` IPC is called from several
// renderer spots. Without coordination, an expired token makes every one
// of those callers fire its OWN `POST /api/token` at the same instant —
// a burst of identical refreshes against Spotify's token endpoint. Rapid
// app relaunches stack these bursts with no client-side throttle (the
// Spotify resolver is intentionally exempt from the global limiter).
//
// This collapses all concurrent refreshes — across BOTH main callers and
// the renderer IPC — into exactly one in-flight POST; everyone awaits the
// same promise. It also fixes a latent correctness bug: with Spotify's
// refresh-token rotation, two racing refreshes would each POST a token
// the other just rotated away, which can invalidate the whole grant.
//
// Resolves to one of:
//   { ok: true, token, expiresAt }
//   { ok: false, terminal: true }   // invalid_grant — tokens cleared + reauth emitted
//   { ok: false, terminal: false }  // transient / no-creds — stored token left intact
let spotifyRefreshInFlight = null;

function refreshSpotifyTokenOnce() {
  if (spotifyRefreshInFlight) return spotifyRefreshInFlight;
  spotifyRefreshInFlight = (async () => {
    const refreshToken = store.get('spotify_refresh_token');
    if (!refreshToken) return { ok: false, terminal: false };
    const { clientId } = getSpotifyCredentials();
    if (!clientId) return { ok: false, terminal: false };

    try {
      console.log('🔄 [Spotify] Refreshing access token (single-flight)...');
      const response = await fetch('https://accounts.spotify.com/api/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
          client_id: clientId
        })
      });

      let data = null;
      try { data = await response.json(); } catch (_e) { /* non-JSON error body */ }
      const verdict = classifySpotifyRefresh(response.status, data);

      if (verdict === 'terminal') {
        console.error('❌ [Spotify] Refresh token invalid (invalid_grant) — discarding and prompting re-auth');
        clearSpotifyTokens();
        emitSpotifyReauthRequired('invalid_grant');
        return { ok: false, terminal: true };
      }
      if (verdict === 'transient' || !data || !data.access_token) {
        console.error('❌ [Spotify] Token refresh failed (transient):', response.status);
        return { ok: false, terminal: false };
      }

      const newExpiry = Date.now() + ((data.expires_in || 3600) * 1000);
      store.set('spotify_token', data.access_token);
      store.set('spotify_token_expiry', newExpiry);
      if (data.refresh_token) {
        store.set('spotify_refresh_token', data.refresh_token);
      }
      if (data.scope) {
        store.set('spotify_token_scopes', data.scope);
      }
      console.log('✅ [Spotify] Token refreshed, expires:', new Date(newExpiry).toISOString());
      return { ok: true, token: data.access_token, expiresAt: newExpiry };
    } catch (error) {
      console.error('❌ [Spotify] Token refresh error (transient):', error && error.message);
      return { ok: false, terminal: false };
    }
  })();

  // Clear the in-flight latch once settled so the NEXT genuine expiry can
  // refresh again. Concurrent callers that arrived during the window all
  // share the promise above; only callers after it settles start fresh.
  spotifyRefreshInFlight.finally(() => { spotifyRefreshInFlight = null; });
  return spotifyRefreshInFlight;
}

/**
 * Ensure we have a valid (non-expired) Spotify access token.
 * Refreshes automatically (single-flight) if the stored token is expired.
 * Returns the valid access token string, or null if unavailable.
 */
async function ensureValidSpotifyToken(force = false) {
  const token = store.get('spotify_token');
  const expiry = store.get('spotify_token_expiry');
  const refreshToken = store.get('spotify_refresh_token');

  // Token is still valid — return it (unless force-refresh requested)
  if (!force && token && expiry && Date.now() < expiry) {
    return token;
  }
  if (!refreshToken) return token || null;

  const result = await refreshSpotifyTokenOnce();
  return result.ok ? result.token : null;
}

// Build an Apple Music token refresh callback suitable for passing to a
// provider method (e.g. fetchPlaylists, deletePlaylist). On 401, the
// provider invokes this callback to request a fresh user token via the
// MusicKit native bridge.
//
// Notes on Apple's behavior:
//   - Apple's token provider typically returns the SAME long-lived user
//     token on successive refresh calls — even with `.ignoreCache`. That
//     is normal, not a failure. Most 401s on Apple Music writes aren't
//     session-expiry problems; they're endpoint-specific restrictions
//     (e.g. DELETE /me/library/playlists/{id} returns 401 even when the
//     same token happily handles POST /tracks on the same playlist).
//     The right handler per endpoint decides how to react — this
//     callback's only job is to hand back a fresh token value.
//   - If the MusicKit bridge actually fails (no dev token, threw, or
//     returned nothing), we emit a one-shot reauth prompt so the user
//     can reconnect. Debounced to once per 30s.
let lastAppleMusicReauthPromptAt = 0;
function buildAppleMusicRefreshCb(_initialToken, onTokenChanged) {
  const emitReauthPromptOnce = (reason) => {
    const now = Date.now();
    if (now - lastAppleMusicReauthPromptAt < 30_000) return;
    lastAppleMusicReauthPromptAt = now;
    try {
      const win = require('electron').BrowserWindow.getAllWindows()[0];
      if (win && !win.isDestroyed()) {
        win.webContents.send('applemusic:reauth-required', { reason });
        console.warn(`[AppleMusic] Emitted applemusic:reauth-required (reason=${reason})`);
      }
    } catch (err) {
      console.warn('[AppleMusic] Could not emit reauth prompt:', err.message);
    }
  };

  return async () => {
    try {
      const bridge = getMusicKitBridge();
      const freshDevToken = generatedMusicKitToken
        || process.env.MUSICKIT_DEVELOPER_TOKEN
        || store.get('applemusic_developer_token');
      if (!freshDevToken) {
        emitReauthPromptOnce('no-developer-token');
        return null;
      }

      // ignoreCache: true (parachord#773) — this callback fires in response
      // to an actual 401 from Apple, so we genuinely need to bust the local
      // MusicKit token cache and pull a fresh one. Every other fetchUserToken
      // call site (renderer-initiated startup / sync paths) intentionally uses
      // the cached default to avoid spurious native sign-in dialogs.
      const result = await bridge.fetchUserToken(freshDevToken, { ignoreCache: true });
      if (!result || !result.userToken) {
        emitReauthPromptOnce('bridge-returned-no-token');
        return null;
      }

      // Don't treat same-token-as-before as a failure — Apple routinely
      // returns long-lived tokens. Let callers handle endpoint-specific
      // 401s via their own fallback paths (e.g. deletePlaylist → rename).
      store.set('applemusic_user_token', result.userToken);
      const newToken = JSON.stringify({ developerToken: freshDevToken, userToken: result.userToken });
      if (typeof onTokenChanged === 'function') onTokenChanged(newToken);
      return newToken;
    } catch (err) {
      console.warn('[AppleMusic] Failed to refresh user token:', err.message);
      emitReauthPromptOnce('refresh-threw');
      return null;
    }
  };
}

// Helper to get SoundCloud credentials with priority: user-stored > env > fallback
function getSoundCloudCredentials() {
  // First check user-configured credentials (stored via UI)
  const userClientId = store.get('soundcloud_client_id');
  const userClientSecret = store.get('soundcloud_client_secret');

  if (userClientId && userClientSecret) {
    console.log('🔑 Using user-configured SoundCloud credentials');
    return {
      clientId: userClientId,
      clientSecret: userClientSecret,
      source: 'user'
    };
  }

  // Then check environment variables
  if (process.env.SOUNDCLOUD_CLIENT_ID && process.env.SOUNDCLOUD_CLIENT_SECRET) {
    console.log('🔑 Using environment SoundCloud credentials');
    return {
      clientId: process.env.SOUNDCLOUD_CLIENT_ID,
      clientSecret: process.env.SOUNDCLOUD_CLIENT_SECRET,
      source: 'env'
    };
  }

  // Fallback to hardcoded app credentials
  if (FALLBACK_SOUNDCLOUD_CLIENT_ID && FALLBACK_SOUNDCLOUD_CLIENT_SECRET) {
    console.log('🔑 Using fallback SoundCloud credentials');
    return {
      clientId: FALLBACK_SOUNDCLOUD_CLIENT_ID,
      clientSecret: FALLBACK_SOUNDCLOUD_CLIENT_SECRET,
      source: 'fallback'
    };
  }

  console.log('⚠️ No SoundCloud credentials available');
  return {
    clientId: null,
    clientSecret: null,
    source: 'none'
  };
}

// Scrobbler config - expose Last.fm API credentials from environment
// This provides a dedicated API for scrobbler initialization, returning both key and secret together.
// The secret supports a fallback to LASTFM_SHARED_SECRET for compatibility with different env var naming.
// Falls back to app's default API keys if user hasn't configured their own.
ipcMain.handle('get-scrobbler-config', () => {
  const current = LASTFM_CREDENTIALS.current;
  const legacy = LASTFM_CREDENTIALS.legacy;
  return {
    lastfmApiKey: current ? current.apiKey : null,
    lastfmApiSecret: current ? current.apiSecret : null,
    // The previous built-in pair, for sessions made with it (lib/lastfm-key.js).
    lastfmLegacyApiKey: legacy ? legacy.apiKey : null,
    lastfmLegacyApiSecret: legacy ? legacy.apiSecret : null
  };
});

// Auto-updater IPC handlers
ipcMain.handle('updater-check', async () => {
  if (!autoUpdater) {
    return { success: false, error: 'Auto-updater not available' };
  }
  try {
    userInitiatedUpdateCheck = true;
    const result = await autoUpdater.checkForUpdates();
    return { success: true, updateInfo: result?.updateInfo };
  } catch (error) {
    userInitiatedUpdateCheck = false;
    return { success: false, error: error.message };
  }
});

ipcMain.handle('updater-download', async () => {
  if (!autoUpdater) {
    return { success: false, error: 'Auto-updater not available' };
  }
  try {
    await autoUpdater.downloadUpdate();
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('updater-install', () => {
  if (!autoUpdater) {
    return;
  }
  isQuitting = true;
  if (trayController) trayController.destroy();
  autoUpdater.quitAndInstall(false, true);
});

ipcMain.handle('updater-get-version', () => {
  return app.getVersion();
});

// "1 track", "2 tracks": the item menus printed "(1 tracks)" (audit bug 38).
const trackCount = (n) => `${n} ${n === 1 ? 'track' : 'tracks'}`;

// The window's size setting (main-process/ui-zoom.js, #1452): Settings and
// the View menu's Zoom In / Zoom Out / Actual Size. electron's screen is
// read lazily (it can't be touched before app ready).
const uiZoom = registerUiZoom({
  ipcMain,
  store,
  screen: { getDisplayMatching: (bounds) => require('electron').screen.getDisplayMatching(bounds) },
  getWindow: () => mainWindow,
});

// Theme IPC handlers
ipcMain.handle('theme-get-system', () => {
  return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
});

ipcMain.handle('theme-set-native', (event, mode) => {
  // mode: 'light', 'dark', or 'system'
  nativeTheme.themeSource = mode;
  applyWindowBackground();
  return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
});

// Notify renderer when system theme changes
nativeTheme.on('updated', () => {
  const effectiveTheme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  applyWindowBackground();
  BrowserWindow.getAllWindows().forEach(win => {
    win.webContents.send('theme-changed', effectiveTheme);
  });
});

// IPC handlers for storage — the key allowlist + the store-* handlers live in
// main-process/ipc/store.js (dependency-injected, unit-tested there).
// Pauses store, collection, playlist, and sync writes from the moment a full
// backup restore starts until the app relaunches (#1746).
let backupRestoreWritesPaused = false;
const isRestoreWritesPaused = () => backupRestoreWritesPaused;
const setRestoreWritesPaused = (paused) => {
  backupRestoreWritesPaused = Boolean(paused);
};

const { registerStoreIpc } = require('./main-process/ipc/store');
registerStoreIpc({ ipcMain, store, app, getPluginsCacheDir, isWritesPaused: isRestoreWritesPaused });

// Encrypted .pcbackup export, full restore, and single-playlist restore (#1746).
const { createBackupService } = require('./main-process/backup-service');
const { registerBackupIpc } = require('./main-process/ipc/backup');
const backupService = createBackupService({
  store,
  collectionPath: path.join(app.getPath('userData'), 'collection.json'),
  pluginsDir: getPluginsCacheDir(),
  appVersion: app.getVersion(),
});
registerBackupIpc({
  ipcMain,
  dialog,
  getMainWindow: () => mainWindow,
  store,
  backupService,
  setWritesPaused: setRestoreWritesPaused,
  relaunchApp: () => {
    isQuitting = true;
    if (trayController) trayController.destroy();
    app.relaunch();
    app.exit(0);
  },
});

// System tray settings (Linux only): main-process/ipc/tray.js.
registerTrayIpc({
  ipcMain,
  store,
  platform: process.platform,
  getTrayController: () => trayController,
});

// Local server port setting (parachord#958): main-process/ipc/auth-server.js.
const { registerAuthServerIpc } = require('./main-process/ipc/auth-server');
registerAuthServerIpc({ ipcMain, store, getAuthServerState: () => authServerState });

// MetaBrainz over IPv4, for when its IPv6 endpoint resets the TLS handshake
// (2026-11-01): main-process/ipc/metabrainz-ipv4.js.
const { registerMetaBrainzIpv4Ipc } = require('./main-process/ipc/metabrainz-ipv4');
registerMetaBrainzIpv4Ipc({ ipcMain, userAgent: METABRAINZ_UA });
// Plex-scoped HTTP for the Plex resolver (plex.tv, *.plex.direct and the
// user's saved server connections only; see main-process/ipc/plex-fetch.js).
const { registerPlexFetchIpc } = require('./main-process/ipc/plex-fetch');
registerPlexFetchIpc({ ipcMain, store });

// ─── In-app announcements ────────────────────────────────────────────────────
// Polls a public JSON file on achordion.xyz for product announcements
// (banner notifications). The fetched payload is cached in electron-store
// (`cached_announcements`); user dismissals are tracked by id in
// `dismissed_announcement_ids`. The renderer reads both via existing
// store IPC. Refreshes are pushed via the `announcements:updated` event.
//
// Schema (announcements.json):
//   [
//     {
//       "id": "2026-05-08-launch-discord",   // required, stable; dismissals key off this
//       "severity": "info" | "success" | "warn" | "error",   // default 'info'
//       "title": "string",                    // required
//       "body":  "string",                    // optional
//       "icon":  "📡",                         // optional — emoji or short glyph (≤4 chars)
//       "iconUrl": "https://...png",          // optional — small image (https only); preferred over icon
//       "cta":   { "label": "string", "url": "https://..." }, // optional
//       "minVersion": "0.9.2",                // optional inclusive lower bound
//       "maxVersion": "1.0.0",                // optional inclusive upper bound
//       "expiresAt": "2026-06-01T00:00:00Z"   // optional ISO-8601
//     }
//   ]
const ANNOUNCEMENTS_URL = 'https://achordion.xyz/api/announcements';
const ANNOUNCEMENTS_INITIAL_DELAY_MS = 10 * 1000; // ~10s after launch
// Refetch on window focus only when this much time has passed since the last
// successful fetch — covers the "user kept the app open for days" case
// without burning per-hour requests for installs that already restart often.
const ANNOUNCEMENTS_FOCUS_STALE_MS = 6 * 60 * 60 * 1000; // 6h

const isPlainAnnouncement = (a) => {
  if (!a || typeof a !== 'object') return false;
  if (typeof a.id !== 'string' || !a.id.trim()) return false;
  if (typeof a.title !== 'string' || !a.title.trim()) return false;
  if (a.severity != null && typeof a.severity !== 'string') return false;
  if (a.body != null && typeof a.body !== 'string') return false;
  if (a.icon != null) {
    if (typeof a.icon !== 'string' || a.icon.length > 4) return false;
  }
  if (a.iconUrl != null) {
    if (typeof a.iconUrl !== 'string') return false;
    if (!/^https:\/\//i.test(a.iconUrl)) return false; // https only — banner is rendered, no mixed-content
  }
  if (a.cta != null) {
    if (typeof a.cta !== 'object') return false;
    if (typeof a.cta.label !== 'string' || typeof a.cta.url !== 'string') return false;
    if (!/^https?:\/\//i.test(a.cta.url)) return false;
  }
  return true;
};

const fetchAnnouncements = async (reason = 'scheduled') => {
  const ctrl = new AbortController();
  const timeout = setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await fetch(ANNOUNCEMENTS_URL, {
      signal: ctrl.signal,
      redirect: 'error',
      cache: 'no-store',
      headers: { 'Accept': 'application/json' }
    });
    if (!res.ok) {
      console.warn(`📢 [Announcements] Fetch (${reason}) returned HTTP ${res.status}`);
      return;
    }
    const ct = res.headers.get('content-type') || '';
    if (!/json/i.test(ct)) {
      console.warn(`📢 [Announcements] Fetch (${reason}) returned non-JSON content-type: ${ct}`);
      return;
    }
    const text = await res.text();
    if (text.length > 64 * 1024) {
      console.warn(`📢 [Announcements] Fetch (${reason}) payload too large: ${text.length} bytes — ignored`);
      return;
    }
    let data;
    try { data = JSON.parse(text); }
    catch (e) {
      console.warn(`📢 [Announcements] Fetch (${reason}) invalid JSON:`, e.message);
      return;
    }
    if (!Array.isArray(data)) {
      console.warn(`📢 [Announcements] Fetch (${reason}) not an array`);
      return;
    }
    const items = data.filter(isPlainAnnouncement).slice(0, 20);
    const payload = { fetchedAt: Date.now(), items };
    store.set('cached_announcements', payload);
    console.log(`📢 [Announcements] Fetched (${reason}): ${items.length} item(s)${data.length !== items.length ? ` (${data.length - items.length} dropped as malformed)` : ''}`);
    BrowserWindow.getAllWindows().forEach(win => {
      try { win.webContents.send('announcements:updated', payload); } catch (_) {}
    });
  } catch (err) {
    if (err.name === 'AbortError') {
      console.warn(`📢 [Announcements] Fetch (${reason}) timed out`);
    } else {
      console.warn(`📢 [Announcements] Fetch (${reason}) failed:`, err && err.message ? err.message : err);
    }
  } finally {
    clearTimeout(timeout);
  }
};

let announcementsLastFetchAt = 0;
let announcementsStarted = false;
const fetchAnnouncementsTracked = async (reason) => {
  await fetchAnnouncements(reason);
  announcementsLastFetchAt = Date.now();
};
const startAnnouncementsPolling = () => {
  if (announcementsStarted) return;
  announcementsStarted = true;
  // Initial fetch ~10s after launch — gives the renderer time to register
  // the broadcast listener before main pushes the first payload.
  setTimeout(() => fetchAnnouncementsTracked('initial'), ANNOUNCEMENTS_INITIAL_DELAY_MS);
  // No setInterval polling. Refetch only when the window regains focus AND
  // enough time has passed since the last fetch to be worth the round-trip.
  app.on('browser-window-focus', () => {
    const stale = Date.now() - announcementsLastFetchAt > ANNOUNCEMENTS_FOCUS_STALE_MS;
    if (stale) fetchAnnouncementsTracked('focus');
  });
};

ipcMain.handle('announcements:refresh', () => fetchAnnouncementsTracked('manual'));

// Engagement telemetry posted from the renderer when a banner is viewed,
// dismissed, or its CTA is clicked. Best-effort: errors are logged and
// swallowed so a failed telemetry call never affects the UI.
const ANNOUNCEMENTS_EVENT_URL = 'https://achordion.xyz/api/announcements/event';
ipcMain.handle('announcements:record-event', async (_event, payload) => {
  if (!payload || typeof payload.id !== 'string' || typeof payload.event !== 'string') {
    return { ok: false, reason: 'invalid-payload' };
  }
  const ctrl = new AbortController();
  const timeout = setTimeout(() => ctrl.abort(), 4000);
  try {
    const res = await fetch(ANNOUNCEMENTS_EVENT_URL, {
      method: 'POST',
      signal: ctrl.signal,
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ id: payload.id, event: payload.event })
    });
    if (!res.ok) {
      console.warn(`📢 [Announcements] Event POST returned HTTP ${res.status} for ${payload.event}/${payload.id}`);
      return { ok: false, reason: `status-${res.status}` };
    }
    return { ok: true };
  } catch (err) {
    if (err && err.name !== 'AbortError') {
      console.warn(`📢 [Announcements] Event POST failed for ${payload.event}/${payload.id}:`, err.message || err);
    }
    return { ok: false, reason: 'network' };
  } finally {
    clearTimeout(timeout);
  }
});

// Config handler - expose select environment variables to renderer
// Only expose whitelisted keys for security
// Uses fallback values for services that support shared app credentials
const ALLOWED_CONFIG_KEYS = ['LASTFM_API_KEY', 'LASTFM_API_SECRET', 'MUSICKIT_DEVELOPER_TOKEN'];
const CONFIG_FALLBACKS = {
  'LASTFM_API_KEY': LASTFM_CREDENTIALS.current ? LASTFM_CREDENTIALS.current.apiKey : null,
  'LASTFM_API_SECRET': LASTFM_CREDENTIALS.current ? LASTFM_CREDENTIALS.current.apiSecret : null
};
ipcMain.handle('config-get', async (event, key) => {
  if (ALLOWED_CONFIG_KEYS.includes(key)) {
    // MusicKit token: env var > auto-generated from .p8 > user-configured in Settings,
    // skipping any that has expired (main-process/musickit-token.js).
    // Await token generation so the renderer doesn't race ahead and get null.
    if (key === 'MUSICKIT_DEVELOPER_TOKEN') {
      if (!generatedMusicKitToken) {
        await musicKitTokenReady;
      }
      return pickMusicKitDeveloperToken([
        { source: 'environment', token: process.env[key] },
        { source: 'generated', token: generatedMusicKitToken },
        { source: 'Settings', token: store.get('applemusic_developer_token') },
      ], {
        onSkip: (source, expiredAt) => {
          if (loggedExpiredMusicKitTokens.has(source)) return;
          loggedExpiredMusicKitTokens.add(source);
          console.warn(`🍎 MusicKit: skipping the developer token from ${source}, which expired on ${expiredAt.toISOString().slice(0, 10)}`);
        },
      });
    }
    return process.env[key] || CONFIG_FALLBACKS[key] || null;
  }
  console.warn(`⚠️ Attempted to access non-whitelisted config key: ${key}`);
  return null;
});

// Diagnostic endpoint for Apple Music token status (helps debug auth issues)
ipcMain.handle('musickit:token-status', async () => {
  const keyFileName = `AuthKey_${MUSICKIT_KEY_ID}.p8`;
  const searchPaths = [
    path.join(__dirname, 'resources', 'keys', keyFileName),
    path.join(__dirname, 'resources', 'keys'),
    path.join(process.resourcesPath || __dirname, 'keys', keyFileName),
    path.join(process.resourcesPath || __dirname, 'keys'),
  ];

  let keyFound = false;
  let keyPath = null;
  for (const sp of searchPaths) {
    try {
      const stat = fs.statSync(sp);
      if (stat.isFile() && sp.endsWith('.p8')) {
        keyFound = true;
        keyPath = sp;
        break;
      }
      if (stat.isDirectory()) {
        const files = fs.readdirSync(sp);
        const p8 = files.find(f => f.endsWith('.p8'));
        if (p8) {
          keyFound = true;
          keyPath = path.join(sp, p8);
          break;
        }
      }
    } catch (_) {}
  }

  return {
    hasGeneratedToken: !!generatedMusicKitToken,
    hasEnvToken: !!process.env.MUSICKIT_DEVELOPER_TOKEN,
    hasStoredToken: !!store.get('applemusic_developer_token'),
    hasUserToken: !!store.get('applemusic_user_token'),
    keyFileFound: keyFound,
    keyFilePath: keyPath,
    isAuthorized: !!store.get('applemusic_authorized'),
  };
});

// Spotify OAuth handler
// Spotify's cooldown for the renderer (#909): its fetch gate adopts
// `pauseUntil`, and the Sync menu shows `until`. Asks Spotify nothing.
ipcMain.handle('spotify-cooldown-get', () => spotifyCooldown());
// A 429 the renderer got: main adopts it, saves it, and re-announces it.
// extendTo only lengthens and caps at 24h, so a bad value can't do more.
ipcMain.on('spotify-pause-note', (_event, until) => { sharedPause.extendTo(until); });

ipcMain.handle('spotify-auth', async () => {
  const { clientId, source } = getSpotifyCredentials();
  const redirectUri = spotifyRedirectUri();
  console.log('🔑 Spotify auth using credentials from:', source);

  // Require user-provided Client ID — no fallback
  if (!clientId) {
    return {
      success: false,
      error: 'no_client_id',
      message: 'Please enter your Spotify Client ID in Settings before connecting. You can get one at developer.spotify.com/dashboard.'
    };
  }

  // No 'streaming': that scope is for the Web Playback SDK, which the app does
  // not load (Spotify is Connect-only; Connect control needs
  // user-modify-playback-state). In-app SDK playback (parachord#1077) would
  // add it back. Dropping it forces no re-auth: the sync scope checks in
  // main-process/ipc/sync-*.js never required it.
  const scopes = [
    'user-read-playback-state',
    'user-modify-playback-state',
    'user-read-currently-playing',
    'user-library-read',
    'user-library-modify',
    'user-follow-read',
    'user-follow-modify',
    'playlist-read-private',
    'playlist-read-collaborative',
    'playlist-modify-private',
    'playlist-modify-public'
  ].join(' ');

  // Generate PKCE code verifier and challenge
  spotifyCodeVerifier = generateCodeVerifier();
  const codeChallenge = generateCodeChallenge(spotifyCodeVerifier);

  const authUrl = `https://accounts.spotify.com/authorize?client_id=${clientId}&response_type=code&redirect_uri=${encodeURIComponent(redirectUri)}&scope=${encodeURIComponent(scopes)}&show_dialog=true&code_challenge_method=S256&code_challenge=${codeChallenge}`;

  // Open in system browser
  shell.openExternal(authUrl);

  return { success: true };
});

// Check if token exists and auto-refresh if expired
// Pass { force: true } to skip expiry check and always refresh (e.g. after a 400/401 from Spotify API)
ipcMain.handle('spotify-check-token', async (event, { force = false } = {}) => {
  console.log('=== Spotify Check Token Handler Called ===', force ? '(forced)' : '');
  const token = store.get('spotify_token');
  const expiry = store.get('spotify_token_expiry');
  const refreshToken = store.get('spotify_refresh_token');

  // If token is valid and not a forced refresh, return it
  if (!force && token && expiry && Date.now() < expiry) {
    console.log('✓ Returning valid token');
    return { token, expiresAt: expiry };
  }

  if (!refreshToken) {
    console.log('✗ No refresh token available');
    return null;
  }

  // Funnel through the single-flight refresher so concurrent callers
  // (this IPC fired from several renderer spots + the ~14 main-side
  // ensureValidSpotifyToken callers) share ONE POST instead of each
  // hammering Spotify's token endpoint. See refreshSpotifyTokenOnce.
  const result = await refreshSpotifyTokenOnce();
  if (result.ok) {
    return { token: result.token, expiresAt: result.expiresAt };
  }
  if (result.terminal) {
    // invalid_grant — tokens already cleared + reauth broadcast emitted.
    // Signal the renderer so it can distinguish "sign in again" from a
    // transient failure (where it keeps using the stale token).
    return { reauthRequired: true };
  }
  console.log('✗ Token refresh failed (transient) — leaving stored token intact');
  return null;
});

// Get Spotify credentials (for UI to show which source is being used)
ipcMain.handle('spotify-get-credentials', () => {
  const userClientId = store.get('spotify_client_id');
  const { source } = getSpotifyCredentials();

  return {
    clientId: userClientId || '',
    source
  };
});

// Save user-configured Spotify Client ID
ipcMain.handle('spotify-set-credentials', (event, { clientId }) => {
  if (clientId) {
    store.set('spotify_client_id', clientId);
    // Clean up any legacy client secret from previous versions
    store.delete('spotify_client_secret');
    console.log('💾 Saved user Spotify Client ID');
    return { success: true, source: 'user' };
  } else {
    // Clear user credentials — Spotify will be unavailable until a new key is provided
    store.delete('spotify_client_id');
    store.delete('spotify_client_secret');
    console.log('🗑️ Cleared user Spotify Client ID');
    return { success: true, source: 'none' };
  }
});

// Get SoundCloud credentials (for UI to show which source is being used)
ipcMain.handle('soundcloud-get-credentials', () => {
  const userClientId = store.get('soundcloud_client_id');
  const userClientSecret = store.get('soundcloud_client_secret');
  const { source } = getSoundCloudCredentials();

  return {
    clientId: userClientId || '',
    clientSecret: userClientSecret || '',
    source
  };
});

// Save user-configured SoundCloud credentials
ipcMain.handle('soundcloud-set-credentials', (event, { clientId, clientSecret }) => {
  if (clientId && clientSecret) {
    store.set('soundcloud_client_id', clientId);
    store.set('soundcloud_client_secret', clientSecret);
    console.log('💾 Saved user SoundCloud credentials');
    return { success: true, source: 'user' };
  } else if (!clientId && !clientSecret) {
    // Clear user credentials
    store.delete('soundcloud_client_id');
    store.delete('soundcloud_client_secret');
    console.log('🗑️ Cleared user SoundCloud credentials');
    return { success: true, source: 'none' };
  } else {
    return { success: false, error: 'Both Client ID and Client Secret are required' };
  }
});

// SoundCloud OAuth handler (OAuth 2.1 with PKCE)
ipcMain.handle('soundcloud-auth', async () => {
  // Get credentials with fallback chain: user-stored > env
  const { clientId, source } = getSoundCloudCredentials();
  const redirectUri = soundCloudRedirectUri();
  console.log('🔑 SoundCloud auth using credentials from:', source);

  // Validate client ID exists
  if (!clientId) {
    console.error('❌ No SoundCloud credentials configured!');
    return { success: false, error: 'SoundCloud requires API credentials. Configure them in Settings › Plug-Ins › SoundCloud › Advanced.' };
  }

  // The bundled (and .env) SoundCloud app is registered at :8888 and
  // SoundCloud matches the redirect URI exactly, so on another port only the
  // user's own app can complete sign-in. Say so instead of sending them to a
  // SoundCloud error page.
  const authPort = getAuthPort();
  if (!soundCloudSignInAllowed({ source, port: authPort })) {
    return {
      success: false,
      error: `SoundCloud's built-in sign-in only works on port ${DEFAULT_AUTH_PORT}, and Parachord's local server is on port ${authPort}. `
        + `Either set the port back to ${DEFAULT_AUTH_PORT} in Settings → General, or add your own SoundCloud app credentials `
        + `(Settings › Plug-Ins › SoundCloud › Advanced) with ${redirectUri} registered as its redirect URI.`
    };
  }

  // Generate PKCE code verifier and challenge (required by SoundCloud OAuth 2.1)
  soundcloudCodeVerifier = generateCodeVerifier();
  const codeChallenge = generateCodeChallenge(soundcloudCodeVerifier);

  // Generate state parameter for CSRF protection
  soundcloudOAuthState = crypto.randomBytes(16).toString('hex');

  // SoundCloud OAuth 2.1 — PKCE required, new authorization endpoint
  const authUrl = `https://secure.soundcloud.com/authorize?client_id=${clientId}&response_type=code&redirect_uri=${encodeURIComponent(redirectUri)}&code_challenge=${codeChallenge}&code_challenge_method=S256&state=${soundcloudOAuthState}`;

  console.log('Opening SoundCloud auth URL:', redactSecrets(authUrl));

  // Open in system browser
  shell.openExternal(authUrl);

  return { success: true };
});

// Check if SoundCloud token exists and auto-refresh if expired. One refresh
// at a time: SoundCloud refresh tokens are single-use, and parallel refreshes
// used to sign the user out (main-process/soundcloud-token.js).
const soundCloudTokenSource = createSoundCloudTokenSource({
  store,
  fetch: (...args) => fetch(...args),
  getCredentials: () => getSoundCloudCredentials()
});
ipcMain.handle('soundcloud-check-token', () => soundCloudTokenSource.checkToken());

// Disconnect SoundCloud (clear tokens)
ipcMain.handle('spotify-disconnect', async () => {
  console.log('=== Spotify Disconnect ===');
  clearSpotifyTokens();
  console.log('Spotify tokens cleared');
  return { success: true };
});

// Scrape Spotify playlist data from the public embed page (no auth required)
// Used as fallback when the API returns 403 (Development Mode restrictions)
ipcMain.handle('spotify-scrape-playlist', async (event, playlistId) => {
  console.log(`=== Spotify Embed Scrape: ${playlistId} ===`);
  try {
    const https = require('https');
    const url = `https://open.spotify.com/embed/playlist/${playlistId}`;

    const html = await new Promise((resolve, reject) => {
      https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36' } }, (res) => {
        if (res.statusCode !== 200) {
          reject(new Error(`Embed page returned ${res.statusCode}`));
          return;
        }
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => resolve(body));
      }).on('error', reject);
    });

    // Extract __NEXT_DATA__ JSON from the page
    const match = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
    if (!match) {
      console.log('  ❌ Could not find __NEXT_DATA__ in embed page');
      return { success: false, error: 'Could not parse embed page' };
    }

    const nextData = JSON.parse(match[1]);
    const entity = nextData?.props?.pageProps?.state?.data?.entity;
    if (!entity) {
      console.log('  ❌ No entity data in __NEXT_DATA__');
      return { success: false, error: 'No playlist data found in embed page' };
    }

    const tracks = (entity.trackList || []).map((t, i) => {
      // Extract Spotify track ID from URI (spotify:track:XXXXX)
      const trackId = t.uri ? t.uri.split(':').pop() : null;
      return {
        id: trackId ? 'spotify-' + trackId : 'spotify-embed-' + i,
        title: t.title || 'Unknown Track',
        artist: t.subtitle || 'Unknown Artist',
        album: '', // Embed doesn't include album name
        duration: t.duration ? Math.floor(t.duration / 1000) : 0,
        sources: ['spotify'],
        spotifyUri: t.uri || null,
        spotifyId: trackId,
        previewUrl: t.audioPreview?.url || null
      };
    });

    console.log(`  ✅ Scraped ${tracks.length} tracks from embed: ${entity.name}`);
    return {
      success: true,
      playlist: {
        id: 'spotify-playlist-' + playlistId,
        name: entity.name || 'Unknown Playlist',
        owner: entity.subtitle || '',
        albumArt: entity.coverArt?.sources?.[0]?.url || entity.images?.[0]?.url || null,
        trackCount: tracks.length,
        tracks: tracks,
        url: `https://open.spotify.com/playlist/${playlistId}`,
        scraped: true
      }
    };
  } catch (error) {
    console.error(`  ❌ Embed scrape failed:`, error.message);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('soundcloud-disconnect', async () => {
  console.log('=== SoundCloud Disconnect ===');
  store.delete('soundcloud_token');
  store.delete('soundcloud_refresh_token');
  store.delete('soundcloud_token_expiry');
  store.delete('soundcloud_last_refresh');
  console.log('SoundCloud tokens cleared');
  return { success: true };
});

// Debug handler removed for security — exposed all credentials to renderer

// Shell handler to open external URLs
ipcMain.handle('shell-open-external', async (event, url) => {
  console.log('=== Shell Open External ===');
  console.log('Requested URL:', redactSecrets(url));
  
  // Validate URL format
  try {
    const urlObj = new URL(url);
    console.log('URL protocol:', urlObj.protocol);
    
    // Only allow http/https for security
    if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') {
      console.error('❌ Invalid protocol:', urlObj.protocol);
      throw new Error('Only HTTP and HTTPS URLs are allowed');
    }
    
    console.log('Opening URL in external browser...');
    await shell.openExternal(url);
    console.log('✅ Successfully opened URL');
    return { success: true };
  } catch (error) {
    console.error('❌ Failed to open URL:', redactSecrets(error && error.message ? error.message : String(error)));
    return { success: false, error: error.message };
  }
});

// Launch Spotify app in background (minimized/hidden)
ipcMain.handle('spotify-launch-background', async () => {
  console.log('=== Launch Spotify in Background ===');

  const { exec } = require('child_process');
  const platform = process.platform;

  try {
    if (platform === 'darwin') {
      // macOS: Open Spotify and immediately hide it
      // First check if Spotify is already running
      exec('pgrep -x "Spotify"', (error, stdout) => {
        if (stdout.trim()) {
          console.log('✅ Spotify is already running');
          return;
        }

        // Launch Spotify in background using AppleScript
        exec(`osascript -e 'tell application "Spotify" to activate' -e 'delay 1' -e 'tell application "System Events" to set visible of process "Spotify" to false'`, (err) => {
          if (err) {
            console.error('Failed to launch Spotify via AppleScript:', err);
            // Fallback: just open the app
            shell.openExternal('spotify:');
          } else {
            console.log('✅ Spotify launched and hidden');
          }
        });
      });
    } else if (platform === 'win32') {
      // Windows: Launch Spotify minimized
      exec('start /min spotify:', (err) => {
        if (err) {
          console.error('Failed to launch Spotify on Windows:', err);
          shell.openExternal('spotify:');
        } else {
          console.log('✅ Spotify launched minimized');
        }
      });
    } else {
      // Linux: Just open Spotify (minimized launch varies by DE)
      exec('spotify &', (err) => {
        if (err) {
          console.error('Failed to launch Spotify on Linux:', err);
        } else {
          console.log('✅ Spotify launched');
        }
      });
    }

    return { success: true };
  } catch (error) {
    console.error('❌ Failed to launch Spotify:', error);
    return { success: false, error: error.message };
  }
});

// Spotify Polling IPC Handlers
// These allow the renderer to control background polling from the main process
ipcMain.handle('spotify-polling-start', async (event, { token, trackUri, trackTitle, trackArtist }) => {
  console.log('=== Start Spotify Polling (IPC) ===');
  await spotifyPoller.start(token, trackUri, trackTitle, trackArtist);
  return { success: true };
});

ipcMain.handle('spotify-polling-stop', async () => {
  console.log('=== Stop Spotify Polling (IPC) ===');
  spotifyPoller.stop();
  return { success: true };
});

ipcMain.handle('spotify-polling-update-token', async (event, token) => {
  console.log('=== Update Spotify Polling Token (IPC) ===');
  spotifyPoller.updateToken(token);
  return { success: true };
});

ipcMain.handle('spotify-polling-update-track', async (event, { trackUri, trackTitle, trackArtist }) => {
  console.log('=== Update Spotify Polling Track (IPC) ===');
  spotifyPoller.updateTrack(trackUri, trackTitle, trackArtist);
  return { success: true };
});

ipcMain.handle('spotify-polling-seeked', async (event, params) => {
  spotifyPoller.seeked(params || {});
  return { success: true };
});

ipcMain.handle('spotify-polling-status', async () => {
  return {
    active: spotifyPoller.interval !== null || spotifyPoller.recoveryInterval !== null,
    expectedTrackUri: spotifyPoller.expectedTrackUri
  };
});

// Apple Music Polling IPC Handlers
ipcMain.handle('applemusic-polling-start', async (event, { songId, trackTitle, trackArtist, duration }) => {
  console.log('=== Start Apple Music Polling (IPC) ===');
  await appleMusicPoller.start(songId, trackTitle, trackArtist, duration);
  return { success: true };
});

ipcMain.handle('applemusic-polling-stop', async () => {
  console.log('=== Stop Apple Music Polling (IPC) ===');
  appleMusicPoller.stop();
  return { success: true };
});

ipcMain.handle('applemusic-polling-update-track', async (event, { songId, trackTitle, trackArtist, duration }) => {
  console.log('=== Update Apple Music Polling Track (IPC) ===');
  appleMusicPoller.updateTrack(songId, trackTitle, trackArtist, duration);
  return { success: true };
});

ipcMain.handle('applemusic-polling-status', async () => {
  return {
    active: appleMusicPoller.interval !== null,
    expectedSongId: appleMusicPoller.expectedSongId
  };
});

// Bandcamp plays in a hidden embed the main process drives: main-process/ipc/bandcamp-embed.js.
const { registerBandcampEmbedIpc } = require('./main-process/ipc/bandcamp-embed');
registerBandcampEmbedIpc({
  ipcMain,
  getMainWindow: () => mainWindow,
  sendToRenderer: safeSendToRenderer,
  fetch: (...args) => require('electron').net.fetch(...args)
});

// Fetches of a URL a user or link supplied (a hosted playlist, a
// parachord://play tracklist, a SoundCloud short link): every redirect hop is
// checked before it is requested, and the body is read only up to the cap.
// main-process/public-fetch.js.
const { registerPublicFetchIpc } = require('./main-process/ipc/public-fetch');
registerPublicFetchIpc({ ipcMain });

// Proxy fetch: the CORS-bypass fetch for the scrobblers and a few lookups.
// Every redirect hop is checked like the first URL, and the body is capped
// (main-process/ipc/proxy-fetch.js).
const { registerProxyFetchIpc } = require('./main-process/ipc/proxy-fetch');
registerProxyFetchIpc({
  ipcMain,
  isMetaBrainzHost,
  metabrainzUserAgent: METABRAINZ_UA,
});

// Plugin marketplace configuration
const PLUGIN_MARKETPLACE_URL = 'https://raw.githubusercontent.com/Parachord/parachord-plugins/main';
const PLUGIN_MANIFEST_URL = `${PLUGIN_MARKETPLACE_URL}/manifest.json`;

// Get the plugins cache directory
function getPluginsCacheDir() {
  const os = require('os');
  const path = require('path');
  return path.join(os.homedir(), '.parachord', 'plugins');
}

// Fetch plugin manifest from marketplace
async function fetchPluginManifest() {
  try {
    const response = await fetch(PLUGIN_MANIFEST_URL);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } catch (error) {
    console.error('Failed to fetch plugin manifest:', error.message);
    return null;
  }
}

// Whether this app can run a plugin: its manifest's minAppVersion.desktop
// (main-process/plugin-compat.js). Checked before a marketplace download, on
// install, and on loading a downloaded copy; the copy bundled with the app is
// always runnable here.
const { pluginCompatibility } = require('./main-process/plugin-compat');
const desktopPluginCompatibility = (manifest) => pluginCompatibility(manifest, app.getVersion(), 'desktop');
const pluginNeedsNewerAppMessage = (manifest, requires) =>
  `${manifest.name} ${manifest.version} needs Parachord ${requires} or later. This is Parachord ${app.getVersion()}; update Parachord to install it.`;

// Fetch a single plugin from marketplace
async function fetchPlugin(pluginId) {
  try {
    const url = `${PLUGIN_MARKETPLACE_URL}/${pluginId}.axe`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const content = await response.text();
    return JSON.parse(content);
  } catch (error) {
    console.error(`Failed to fetch plugin ${pluginId}:`, error.message);
    return null;
  }
}

// Plugin loading handler - loads from cache and syncs with marketplace
ipcMain.handle('resolvers-load-builtin', async () => {
  console.log('=== Load All Plugins ===');
  const fs = require('fs').promises;
  const path = require('path');

  const plugins = [];
  const pluginsDir = getPluginsCacheDir();
  console.log('Plugins cache directory:', pluginsDir);

  // Also check app's local plugins directory (for development)
  const appPluginsDir = path.join(__dirname, 'plugins');

  // Compare semver strings (e.g. "2.0.0" > "1.0.0"). Returns >0 if a>b, <0 if a<b, 0 if equal.
  const compareSemver = (a, b) => {
    const pa = (a || '0.0.0').split('.').map(Number);
    const pb = (b || '0.0.0').split('.').map(Number);
    for (let i = 0; i < 3; i++) {
      if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
    }
    return 0;
  };

  // Helper to load plugins from a directory
  const loadPluginsFromDir = async (dir, source) => {
    try {
      // Only create the directory for writable locations (cache).
      // The app plugins dir may be inside an ASAR archive where mkdir
      // throws and aborts the entire function, silently skipping all
      // shipped plugins in packaged builds.
      if (source !== 'app') {
        await fs.mkdir(dir, { recursive: true });
      }
      const files = await fs.readdir(dir);
      const axeFiles = files.filter(f => f.endsWith('.axe'));

      for (const filename of axeFiles) {
        const filepath = path.join(dir, filename);
        try {
          const content = await fs.readFile(filepath, 'utf8');
          const axe = JSON.parse(content);

          // A downloaded copy that needs a newer app is skipped, so the
          // bundled copy (loaded first) stays in use.
          if (source !== 'app') {
            const compat = desktopPluginCompatibility(axe.manifest);
            if (!compat.ok) {
              console.log(`  ⏭️  Skipping ${axe.manifest.name} v${axe.manifest.version} from ${source} (needs Parachord ${compat.requires}, this is ${app.getVersion()})`);
              continue;
            }
          }

          // Check for duplicates - only override if the new version is actually newer
          const existingIdx = plugins.findIndex(p => p.manifest.id === axe.manifest.id);
          if (existingIdx !== -1) {
            const existing = plugins[existingIdx];
            const versionCmp = compareSemver(axe.manifest.version, existing.manifest.version);
            if (versionCmp > 0) {
              // Newer version found - override regardless of source
              plugins[existingIdx] = axe;
              axe._filename = filename;
              axe._source = source;
              console.log(`  🔄 Upgraded: ${axe.manifest.name} v${existing.manifest.version} → v${axe.manifest.version} (${source})`);
            } else if (versionCmp === 0 && existing._source === 'cache' && source === 'app') {
              // Same version but shipped app plugin is more authoritative than cache
              // (cache may have stale format from old marketplace downloads)
              plugins[existingIdx] = axe;
              axe._filename = filename;
              axe._source = source;
              console.log(`  🔄 Preferring shipped: ${axe.manifest.name} v${axe.manifest.version} over cached`);
            } else {
              console.log(`  ⚠️  Skipping ${axe.manifest.name} v${axe.manifest.version} from ${source} (already have v${existing.manifest.version} from ${existing._source})`);
            }
            continue;
          }

          axe._filename = filename;
          axe._source = source;
          plugins.push(axe);
          console.log(`  ✅ Loaded (${source}) ${axe.manifest.name} v${axe.manifest.version}`);
        } catch (error) {
          console.error(`  ❌ Failed to load ${filename}:`, error.message);
        }
      }
    } catch (error) {
      // Directory may not exist, that's ok
      if (error.code !== 'ENOENT') {
        console.error(`  ❌ Failed to read ${source} plugins:`, error.message);
      }
    }
  };

  // Load shipped plugins first (baseline)
  await loadPluginsFromDir(appPluginsDir, 'app');

  // Then load marketplace cache (overrides shipped versions with updates)
  await loadPluginsFromDir(pluginsDir, 'cache');

  console.log(`✅ Loaded ${plugins.length} plugin(s) total`);
  return plugins;
});

// Sync plugins with marketplace (fetch updates)
ipcMain.handle('plugins-sync-marketplace', async () => {
  console.log('=== Sync Plugins with Marketplace ===');
  const fs = require('fs').promises;
  const path = require('path');

  const pluginsDir = getPluginsCacheDir();
  await fs.mkdir(pluginsDir, { recursive: true });

  // Fetch manifest to get list of available plugins
  const manifest = await fetchPluginManifest();
  if (!manifest || !manifest.plugins) {
    console.log('  ❌ Could not fetch marketplace manifest');
    return { success: false, error: 'Could not reach marketplace' };
  }

  console.log(`  Found ${manifest.plugins.length} plugins in marketplace`);

  const updated = [];
  const added = [];
  const failed = [];
  const skipped = [];

  for (const pluginInfo of manifest.plugins) {
    const pluginId = pluginInfo.id;
    const marketplaceVersion = pluginInfo.version;
    const cacheFile = path.join(pluginsDir, `${pluginId}.axe`);

    // A version that needs a newer app isn't downloaded; whatever copy this
    // app has keeps running.
    const entryCompat = desktopPluginCompatibility(pluginInfo);
    if (!entryCompat.ok) {
      skipped.push({ id: pluginId, version: marketplaceVersion, requires: entryCompat.requires });
      console.log(`  ⏭️  ${pluginId} v${marketplaceVersion} needs Parachord ${entryCompat.requires} (this is ${app.getVersion()}), not downloading`);
      continue;
    }

    // Check if we have this plugin cached and what version
    let cachedVersion = null;
    try {
      const cached = await fs.readFile(cacheFile, 'utf8');
      const cachedPlugin = JSON.parse(cached);
      cachedVersion = cachedPlugin.manifest?.version;
    } catch (e) {
      // Not cached yet
    }

    // Download if not cached or outdated
    if (!cachedVersion || cachedVersion !== marketplaceVersion) {
      console.log(`  📥 Fetching ${pluginId} v${marketplaceVersion}...`);
      const plugin = await fetchPlugin(pluginId);
      // The .axe itself is the authority: the catalog entry can lag it.
      const pluginCompat = plugin ? desktopPluginCompatibility(plugin.manifest) : { ok: true };

      if (plugin && !pluginCompat.ok) {
        skipped.push({ id: pluginId, version: marketplaceVersion, requires: pluginCompat.requires });
        console.log(`    ⏭️  ${pluginId} v${marketplaceVersion} needs Parachord ${pluginCompat.requires} (this is ${app.getVersion()}), not saving`);
      } else if (plugin) {
        await fs.writeFile(cacheFile, JSON.stringify(plugin, null, 2), 'utf8');
        if (cachedVersion) {
          updated.push({ id: pluginId, from: cachedVersion, to: marketplaceVersion });
          console.log(`    ✅ Updated ${pluginId}: ${cachedVersion} → ${marketplaceVersion}`);
        } else {
          added.push({ id: pluginId, version: marketplaceVersion });
          console.log(`    ✅ Added ${pluginId} v${marketplaceVersion}`);
        }
      } else {
        failed.push(pluginId);
        console.log(`    ❌ Failed to fetch ${pluginId}`);
      }
    } else {
      console.log(`  ✓ ${pluginId} v${cachedVersion} (up to date)`);
    }
  }

  console.log(`✅ Sync complete: ${added.length} added, ${updated.length} updated, ${failed.length} failed, ${skipped.length} need a newer app`);
  return { success: true, added, updated, failed, skipped };
});

// File picker for resolvers
ipcMain.handle('resolvers-pick-file', async () => {
  console.log('=== Pick Resolver File ===');
  const { dialog } = require('electron');
  
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose a Plug-In',
    buttonLabel: 'Install',
    filters: [
      { name: 'Parachord Plug-In', extensions: ['axe'] },
      { name: 'All Files', extensions: ['*'] }
    ],
    properties: ['openFile']
  });
  
  if (result.canceled || result.filePaths.length === 0) {
    console.log('  ❌ User cancelled');
    return null;
  }
  
  const filepath = result.filePaths[0];
  console.log('  Selected:', filepath);
  
  try {
    const fs = require('fs').promises;
    const path = require('path');
    const content = await fs.readFile(filepath, 'utf8');
    const filename = path.basename(filepath);
    
    // Validate it's valid JSON
    const axe = JSON.parse(content);
    
    // Validate it has required fields
    if (!axe.manifest || !axe.manifest.id || !axe.manifest.name) {
      throw new Error('Invalid .axe file: missing manifest.id or manifest.name');
    }
    
    console.log(`  ✅ Valid resolver: ${axe.manifest.name}`);
    return { content, filename };
  } catch (error) {
    console.error('  ❌ Failed to read file:', error.message);
    return { error: error.message };
  }
});

// Install plugin (from file picker or marketplace)
ipcMain.handle('resolvers-install', async (event, axeContent, filename) => {
  console.log('=== Install Plugin ===');
  console.log('  Installing:', filename);

  try {
    const fs = require('fs').promises;
    const path = require('path');

    // Validate content
    const axe = JSON.parse(axeContent);
    console.log(`  Plugin: ${axe.manifest.name} v${axe.manifest.version}`);

    const compat = desktopPluginCompatibility(axe.manifest);
    if (!compat.ok) {
      throw new Error(pluginNeedsNewerAppMessage(axe.manifest, compat.requires));
    }

    // Sanitize filename — strip path separators and directory traversal
    const safeFilename = path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, '_');
    if (!safeFilename.endsWith('.axe')) {
      throw new Error('Invalid filename: must end with .axe');
    }

    // Validate manifest.id format — alphanumeric, dots, dashes only
    if (axe.manifest.id && !/^[a-zA-Z0-9._-]+$/.test(axe.manifest.id)) {
      throw new Error('Invalid manifest.id: must contain only alphanumeric characters, dots, dashes, and underscores');
    }

    // Save to plugins cache directory
    const pluginsDir = getPluginsCacheDir();
    await fs.mkdir(pluginsDir, { recursive: true });

    const targetPath = path.join(pluginsDir, safeFilename);
    // Verify target is still within pluginsDir after path.join
    if (!targetPath.startsWith(pluginsDir)) {
      throw new Error('Invalid filename: path traversal detected');
    }
    await fs.writeFile(targetPath, axeContent, 'utf8');

    console.log(`  ✅ Installed to: ${targetPath}`);
    return { success: true, resolver: axe };
  } catch (error) {
    console.error('  ❌ Installation failed:', error.message);
    return { success: false, error: error.message };
  }
});

// Uninstall plugin
ipcMain.handle('resolvers-uninstall', async (event, resolverId) => {
  console.log('=== Uninstall Plugin ===');
  console.log('  Plugin ID:', resolverId);

  try {
    const fs = require('fs').promises;
    const path = require('path');

    const pluginsDir = getPluginsCacheDir();

    // Find the .axe file for this plugin
    const files = await fs.readdir(pluginsDir);
    const axeFiles = files.filter(f => f.endsWith('.axe'));

    for (const filename of axeFiles) {
      const filepath = path.join(pluginsDir, filename);
      const content = await fs.readFile(filepath, 'utf8');
      const axe = JSON.parse(content);

      if (axe.manifest.id === resolverId) {
        await fs.unlink(filepath);
        console.log(`  ✅ Uninstalled: ${filename}`);
        return { success: true, name: axe.manifest.name };
      }
    }

    return { success: false, error: 'Plugin not found' };
  } catch (error) {
    console.error('  ❌ Uninstall failed:', error.message);
    return { success: false, error: error.message };
  }
});

// Show context menu for resolver
ipcMain.handle('resolvers-show-context-menu', async (event, resolverId, opts) => {
  console.log('=== Show Resolver Context Menu ===');
  console.log('  Resolver ID:', resolverId);

  const { Menu } = require('electron');

  const menu = Menu.buildFromTemplate([
    // Raise / Lower Priority: the keyboard path for dragging the tiles
    // (#1386). opts comes from the renderer: { canRaise, canLower }.
    {
      label: 'Raise Priority',
      enabled: !!(opts && opts.canRaise),
      click: () => safeSendToRenderer('resolver-context-menu-action', { action: 'raise-priority', resolverId })
    },
    {
      label: 'Lower Priority',
      enabled: !!(opts && opts.canLower),
      click: () => safeSendToRenderer('resolver-context-menu-action', { action: 'lower-priority', resolverId })
    },
    { type: 'separator' },
    {
      label: 'Remove Plug-In',
      click: () => {
        // Send back to renderer
        safeSendToRenderer('resolver-context-menu-action', {
          action: 'uninstall',
          resolverId: resolverId
        });
      }
    }
  ]);

  menu.popup({ window: mainWindow });

  return { shown: true };
});

// Show context menu for playbar source (right-click on resolver name in playbar dropdown)
ipcMain.handle('show-playbar-source-context-menu', async (event, data) => {
  console.log('=== Show Playbar Source Context Menu ===');
  console.log('  Resolver ID:', data.resolverId);
  console.log('  Track:', data.track?.artist, '-', data.track?.title);

  const { Menu } = require('electron');

  const menuItems = [
    {
      label: 'Report Bad Match',
      click: () => {
        safeSendToRenderer('playbar-source-context-menu-action', {
          action: 'report-bad-match',
          resolverId: data.resolverId,
          track: data.track
        });
      }
    }
  ];

  const menu = Menu.buildFromTemplate(menuItems);
  menu.popup({ window: mainWindow });

  return { shown: true };
});

// Show context menu for tracks/playlists/releases
ipcMain.handle('show-track-context-menu', async (event, data) => {
  console.log('=== Show Track Context Menu ===');
  console.log('  Type:', data.type);

  const { Menu } = require('electron');

  let menuLabel;
  let enabled = true;

  switch (data.type) {
    case 'track':
      menuLabel = 'Add to Queue';
      break;
    case 'playlist':
      // A service's playlist whose tracks are still on their way (a
      // recommended playlist right-clicked before its lookup landed, #1659).
      if (!(data.tracks?.length > 0) && data.loading) {
        menuLabel = 'Add All to Queue (loading…)';
        enabled = false;
        break;
      }
      menuLabel = `Add All to Queue (${trackCount(data.tracks?.length || 0)})`;
      enabled = data.tracks?.length > 0;
      break;
    case 'release':
      if (data.tracks?.length > 0) {
        menuLabel = `Add All to Queue (${trackCount(data.tracks.length)})`;
      } else if (data.loading) {
        menuLabel = 'Add All to Queue (loading...)';
        enabled = false;
      } else {
        menuLabel = 'Add All to Queue (click album first)';
        enabled = false;
      }
      break;
    default:
      menuLabel = 'Add to Queue';
  }

  // Determine label for "Add to Playlist" option
  let addToPlaylistLabel;
  switch (data.type) {
    case 'track':
      addToPlaylistLabel = 'Add to Playlist...';
      break;
    case 'playlist':
      addToPlaylistLabel = !(data.tracks?.length > 0) && data.loading
        ? 'Add All to Playlist… (loading…)'
        : `Add All to Playlist... (${trackCount(data.tracks?.length || 0)})`;
      break;
    case 'release':
      if (data.tracks?.length > 0) {
        addToPlaylistLabel = `Add All to Playlist... (${trackCount(data.tracks.length)})`;
      } else if (data.loading) {
        addToPlaylistLabel = 'Add All to Playlist... (loading...)';
      } else {
        addToPlaylistLabel = 'Add All to Playlist... (click album first)';
      }
      break;
    default:
      addToPlaylistLabel = 'Add to Playlist...';
  }

  const menuItems = [];

  // A service's playlist that isn't saved yet (a recommended playlist, #1659):
  // save it without opening it. The renderer runs the same save as the
  // opened playlist's Save (lib/save-service-playlist.js).
  if (data.type === 'playlist' && data.saveUrl) {
    menuItems.push({
      label: 'Save to Playlists',
      click: () => safeSendToRenderer('track-context-menu-action', { action: 'save-service-playlist', url: data.saveUrl, name: data.name, coverArt: data.coverArt || null })
    });
    menuItems.push({ type: 'separator' });
  }

  // Only add queue/playlist options for types that have playable tracks
  // Exclude friend-track since it has its own specific menu items
  // A queue row's menu can remove that row (design audit bug 19). "Add to
  // Queue" stays: queueing a song again is a real choice.
  if (data.type === 'track' && data.inQueue) {
    // Play Sooner / Play Later: reordering without a drag (#1386). The
    // drawer shows the next track at the bottom, so "up"/"down" would
    // read backwards; these name the effect instead.
    if (Number.isInteger(data.queueIndex) && Number.isInteger(data.queueLength)) {
      const i = data.queueIndex;
      menuItems.push({
        label: 'Play Sooner',
        enabled: i > 0,
        click: () => safeSendToRenderer('track-context-menu-action', { action: 'move-in-queue', from: i, to: i - 1 })
      });
      menuItems.push({
        label: 'Play Later',
        enabled: i < data.queueLength - 1,
        click: () => safeSendToRenderer('track-context-menu-action', { action: 'move-in-queue', from: i, to: i + 1 })
      });
    }
    menuItems.push({
      label: 'Remove from Queue',
      click: () => {
        safeSendToRenderer('track-context-menu-action', {
          action: 'remove-from-queue',
          trackId: data.track?.id,
          queueIndex: data.queueIndex
        });
      }
    });
  }
  if (data.type !== 'artist' && data.type !== 'friend' && data.type !== 'friend-track' && data.type !== 'collection-album' && data.type !== 'loves') {
    menuItems.push({
      label: menuLabel,
      enabled: enabled,
      click: () => {
        // Send tracks back to renderer
        const tracks = data.type === 'track' ? [data.track] : data.tracks;
        safeSendToRenderer('track-context-menu-action', {
          action: 'add-to-queue',
          tracks: tracks
        });
      }
    });
    menuItems.push({
      label: addToPlaylistLabel,
      enabled: enabled,
      click: () => {
        // Send tracks back to renderer to open Add to Playlist panel
        const tracks = data.type === 'track' ? [data.track] : data.tracks;
        console.log(`  📋 Add to Playlist clicked: type=${data.type}, tracks=${tracks?.length || 0}`);
        safeSendToRenderer('track-context-menu-action', {
          action: 'add-to-playlist',
          tracks: tracks,
          sourceName: data.type === 'track' ? data.track?.title : data.name,
          sourceType: data.type
        });
      }
    });
  }

  // An artist's top tracks go to the queue from its menu (the cards' hover
  // keeps only Play).
  if (data.type === 'artist' && data.artist?.name) {
    menuItems.push({
      label: 'Add Top 10 to Queue',
      click: () => {
        safeSendToRenderer('track-context-menu-action', {
          action: 'queue-artist-top-tracks',
          artist: data.artist
        });
      }
    });
  }

  // Home's recent-loves tile: Add to Queue, and Open in Collection
  // (Collection's songs, newest loved first).
  if (data.type === 'loves') {
    menuItems.push({
      label: `Add to Queue (${trackCount(data.tracks?.length || 0)})`,
      enabled: data.tracks?.length > 0,
      click: () => {
        safeSendToRenderer('track-context-menu-action', {
          action: 'add-to-queue',
          tracks: data.tracks,
          sourceType: 'loves'
        });
      }
    });
    menuItems.push({
      label: 'Open in Collection',
      click: () => {
        safeSendToRenderer('track-context-menu-action', { action: 'open-collection-loves' });
      }
    });
  }

  // Add "Remove from Playlist" option for tracks within a playlist
  if (data.type === 'track' && data.inPlaylist && data.playlistId !== undefined) {
    menuItems.push({ type: 'separator' });
    menuItems.push({
      label: 'Remove from Playlist',
      click: () => {
        safeSendToRenderer('track-context-menu-action', {
          action: 'remove-from-playlist',
          playlistId: data.playlistId,
          trackIndex: data.trackIndex,
          trackTitle: data.track?.title
        });
      }
    });
  }

  // Add sync + delete options for playlists
  if (data.type === 'playlist' && data.playlistId) {
    const pl = (store.get('local_playlists') || []).find(p => p.id === data.playlistId);

    // "Sync ▸" submenu (parachord#911, parity with mobile's PlaylistSyncChannels
    // sheet) — manually choose WHERE this playlist syncs, plus the one-way
    // "Mirror only" toggle. One channel toggle per available provider; toggling
    // writes the per-playlist channel override (authoritative). "Mirror only"
    // sits at the bottom, locked-on for followed/hosted (inherently one-way).
    if (pl && !pl.localOnly) {
      const channels = getPlaylistSyncChannelsForMenu(pl).filter(c => c.available);
      // A provider URL import has sourceUrl too, but it is a snapshot
      // (source ends with -import), not a hosted document. Label it followed.
      const { isFollowed, isHostedXspf, mirrorForced } = playlistOneWayKind(pl);
      const mirrorEffective = mirrorForced || getPlaylistMirrorOnly(data.playlistId);

      const submenu = channels.map(ch => {
        // Source-only channels (the playlist's pull source) are shown checked
        // but LOCKED — detaching a pull source is a "Delete playlist" concern,
        // not a channel toggle. Push targets are togglable when connected.
        const togglable = ch.connected && ch.pushTarget;
        const label = ch.isSource && !ch.pushTarget
          ? `${ch.displayName} (source)`
          : (ch.connected ? ch.displayName : `${ch.displayName} (connect in Settings)`);
        return {
          label,
          type: 'checkbox',
          checked: ch.enabled,
          enabled: togglable,
          click: togglable ? () => {
            safeSendToRenderer('track-context-menu-action', {
              action: 'sync-channel-toggle',
              playlistId: data.playlistId,
              name: data.name,
              providerId: ch.providerId,
              providerLabel: ch.displayName,
              enabling: !ch.enabled,
              currentlyMirrored: !!(pl.syncedTo && pl.syncedTo[ch.providerId] && pl.syncedTo[ch.providerId].externalId)
            });
          } : undefined
        };
      });

      submenu.push({ type: 'separator' });
      submenu.push({
        label: mirrorForced
          ? (isHostedXspf ? 'Mirror only (one-way · hosted)' : 'Mirror only (one-way · followed)')
          : 'Mirror only (one-way)',
        type: 'checkbox',
        checked: mirrorEffective,
        enabled: !mirrorForced, // locked on for followed/hosted — inherently one-way
        click: () => {
          const next = !getPlaylistMirrorOnly(data.playlistId);
          setPlaylistMirrorOnly(data.playlistId, next);
          safeSendToRenderer('track-context-menu-action', {
            action: 'mirror-only-changed',
            playlistId: data.playlistId,
            name: data.name,
            mirrorOnly: next
          });
        }
      });

      if (submenu.length > 1) { // at least one channel + the mirror-only row
        menuItems.push({ type: 'separator' });
        menuItems.push({ label: 'Sync', submenu });
      }
    }

    // Export and Delete act on a saved local playlist. A service's playlist
    // shown in Parachord (Weekly Exploration, a recommended mix) is
    // ephemeral: Export silently did nothing and Delete had nothing to delete.
    if (!data.isEphemeral) {
    menuItems.push({ type: 'separator' });
    menuItems.push({
      label: 'Export as XSPF…',
      click: () => {
        safeSendToRenderer('track-context-menu-action', {
          action: 'export-playlist',
          playlistId: data.playlistId,
          name: data.name
        });
      }
    });
    menuItems.push({
      label: 'Delete Playlist',
      click: () => {
        safeSendToRenderer('track-context-menu-action', {
          action: 'delete-playlist',
          playlistId: data.playlistId,
          name: data.name
        });
      }
    });
    }
  }

  // Add "Edit ID3 Tags" option for local files (tracks with filePath)
  const trackFilePath = data.track?.filePath || data.track?.sources?.localfiles?.filePath;
  if (data.type === 'track' && trackFilePath) {
    menuItems.push({ type: 'separator' });
    menuItems.push({
      label: 'Edit ID3 Tags',
      click: () => {
        // Ensure filePath is at top level (may only be in sources.localfiles for multi-source tracks)
        const trackWithFilePath = data.track.filePath ? data.track : { ...data.track, filePath: trackFilePath };
        safeSendToRenderer('track-context-menu-action', {
          action: 'edit-id3-tags',
          track: trackWithFilePath
        });
      }
    });

    // A track whose file is in the local library (#1002): the Collection
    // view lists these too, and for one that isn't saved its only removal
    // action used to be "Remove from Collection", which cannot apply. Offer
    // what does: show the file, or drop the row when the file is gone. A
    // saved song merged with its file (#1532) gets these as well as Remove
    // from Collection (isInCollection), which still means the saved record.
    if (data.isLibraryTrack) {
      const service = await waitForLocalFilesService().catch(() => null);
      const status = service ? await service.fileStatus(trackFilePath).catch(() => 'unknown') : 'unknown';
      if (status === 'missing') {
        menuItems.push({
          label: 'Remove Missing File from Library',
          click: () => {
            safeSendToRenderer('track-context-menu-action', {
              action: 'remove-missing-local-file',
              track: data.track,
              filePath: trackFilePath
            });
          }
        });
      } else if (status === 'present') {
        menuItems.push({
          label: process.platform === 'darwin' ? 'Show in Finder' : 'Show in Folder',
          click: () => shell.showItemInFolder(trackFilePath)
        });
      }
    }
  }

  // Add "Remove from Collection" option for collection albums
  if (data.type === 'collection-album') {
    menuItems.push({
      label: 'Remove from Collection',
      click: () => {
        safeSendToRenderer('track-context-menu-action', {
          action: 'remove-from-collection',
          type: 'album',
          album: data.album
        });
      }
    });
  }

  // Add "Add to Collection" option for tracks, albums, and artists
  if (data.type === 'track' || data.type === 'release' || data.type === 'artist') {
    // Only add separator if there are items before (not for artist-only menus)
    if (menuItems.length > 0) {
      menuItems.push({ type: 'separator' });
    }

    if (data.type === 'track') {
      if (data.isInCollection) {
        menuItems.push({
          label: 'Remove from Collection',
          click: () => {
            safeSendToRenderer('track-context-menu-action', {
              action: 'remove-from-collection',
              type: 'track',
              track: data.track,
              // Collection's own rows remove that row; anywhere else, every
              // saved copy of the song (#1240).
              oneRow: data.oneRow === true
            });
          }
        });
      } else {
        menuItems.push({
          label: 'Add to Collection',
          click: () => {
            safeSendToRenderer('track-context-menu-action', {
              action: 'add-to-collection',
              type: 'track',
              track: data.track
            });
          }
        });
      }
    } else if (data.type === 'release') {
      // The renderer says whether the album is saved
      // (lib/menu-collection-state.js), so a saved one offers Remove.
      const album = data.album || {
        title: data.name,
        artist: data.artist,
        year: data.year,
        art: data.albumArt
      };
      menuItems.push({
        label: data.isInCollection ? 'Remove Album from Collection' : 'Add Album to Collection',
        click: () => {
          safeSendToRenderer('track-context-menu-action', {
            action: data.isInCollection ? 'remove-from-collection' : 'add-to-collection',
            type: 'album',
            album
          });
        }
      });
    } else if (data.type === 'artist') {
      menuItems.push({
        label: data.isInCollection ? 'Remove Artist from Collection' : 'Add Artist to Collection',
        click: () => {
          safeSendToRenderer('track-context-menu-action', {
            action: data.isInCollection ? 'remove-from-collection' : 'add-to-collection',
            type: 'artist',
            artist: data.artist
          });
        }
      });
    }
  }

  // Copy Link and View on Achordion for tracks, releases, artists, collection
  // albums and playlists. A playlist is on Achordion when it's on ListenBrainz
  // (the renderer sends its listenbrainzMbid); a saved one that isn't gets
  // Copy Link alone, which offers to sync it. An unsaved one from another
  // service (a recommendation) has no link to copy.
  const playlistLinkable = data.type === 'playlist' && (!!data.listenbrainzMbid || !data.isEphemeral);
  if (data.type === 'track' || data.type === 'release' || data.type === 'artist' || data.type === 'collection-album' || playlistLinkable) {
    menuItems.push({ type: 'separator' });

    if (data.type === 'track') {
      // Single track smart link
      menuItems.push({
        label: 'Copy Link',
        click: () => {
          safeSendToRenderer('track-context-menu-action', {
            action: 'publish-smart-link',
            track: data.track
          });
        }
      });
      menuItems.push({
        label: 'View on Achordion',
        click: () => {
          safeSendToRenderer('track-context-menu-action', {
            action: 'view-on-achordion-track',
            track: data.track
          });
        }
      });

    } else if (data.type === 'artist') {
      menuItems.push({
        label: 'Copy Link',
        click: () => {
          safeSendToRenderer('track-context-menu-action', {
            action: 'publish-artist-smart-link',
            artist: data.artist
          });
        }
      });
      menuItems.push({
        label: 'View on Achordion',
        click: () => {
          safeSendToRenderer('track-context-menu-action', {
            action: 'view-on-achordion-artist',
            artist: data.artist
          });
        }
      });

    } else {
      // Album/playlist smart link with tracklist
      const isPlaylist = data.type === 'playlist';
      const collectionArtist = data.album?.artist || data.artist || data.tracks?.[0]?.artist || null;
      const collectionArt = data.album?.art || data.albumArt || data.tracks?.[0]?.albumArt || null;
      // Harvest any available album MBID. Achordion's entity-link endpoint
      // builds /release-group/<mbid> from whatever it is given and does NOT
      // map a release MBID to its group (that link 404s;
      // jherskowitz/achordion#107), so release-group fields come first. Any
      // of these wires us into a direct URL instead of falling through to
      // /release-group/lookup. Fields, in
      // priority order: explicit album MBID fields → the data.id at this
      // level (typically a release-group MBID for MB-derived album data) →
      // the first track's releaseMbid (mapper-enriched specific edition).
      const albumMbid = data.album?.releaseGroupMbid
        || data.releaseGroupMbid
        || data.album?.mbid
        || data.album?.id
        || data.mbid
        || (data.type === 'release' || data.type === 'collection-album' ? data.id : null)
        || data.tracks?.[0]?.releaseMbid
        || null;
      const collectionData = {
        // The renderer looks the playlist's ListenBrainz link up by id
        // (parachord#1084); this summary carries no sync fields.
        playlistId: isPlaylist ? (data.playlistId || null) : undefined,
        listenbrainzMbid: isPlaylist ? (data.listenbrainzMbid || null) : undefined,
        title: data.name || data.title || data.album?.title,
        artist: collectionArtist,
        creator: data.creator || null,
        albumArt: collectionArt,
        type: isPlaylist ? 'playlist' : 'album',
        mbid: albumMbid,
        tracks: (data.tracks || []).map((t, i) => ({
          title: t.title || 'Unknown',
          artist: t.artist || collectionArtist || null,
          duration: t.duration || (t.length ? Math.round(t.length / 1000) : null),
          trackNumber: t.trackNumber || t.position || (i + 1)
        }))
      };

      menuItems.push({
        label: 'Copy Link',
        click: () => {
          safeSendToRenderer('track-context-menu-action', {
            action: 'publish-collection-smart-link',
            collection: collectionData
          });
        }
      });
      // A playlist is on Achordion only when it's on ListenBrainz.
      if (!isPlaylist || data.listenbrainzMbid) {
        menuItems.push({
          label: 'View on Achordion',
          click: () => {
            safeSendToRenderer('track-context-menu-action', {
              action: 'view-on-achordion-collection',
              collection: collectionData
            });
          }
        });
      }

    }
  }

  // Add friend-specific menu items
  if (data.type === 'friend') {
    menuItems.push({
      label: 'View History',
      click: () => {
        safeSendToRenderer('track-context-menu-action', {
          action: 'view-friend-history',
          friend: data.friend
        });
      }
    });

    // Listen Along option - only show when friend is on-air
    if (data.isOnAir) {
      menuItems.push({
        label: data.isListeningAlong ? 'Stop Listening Along' : 'Listen Along',
        click: () => {
          safeSendToRenderer('track-context-menu-action', {
            action: data.isListeningAlong ? 'stop-listen-along' : 'start-listen-along',
            friend: data.friend
          });
        }
      });
    }

    if (data.isPinned) {
      menuItems.push({
        label: 'Unpin from Sidebar',
        click: () => {
          safeSendToRenderer('track-context-menu-action', {
            action: 'unpin-friend',
            friendId: data.friend.id
          });
        }
      });
    } else {
      menuItems.push({
        label: 'Pin to Sidebar',
        click: () => {
          safeSendToRenderer('track-context-menu-action', {
            action: 'pin-friend',
            friendId: data.friend.id
          });
        }
      });
    }

    // Show "Add to Collection" for unsaved friends, "Remove from Collection" for saved friends
    // Note: undefined/null treated as saved (backwards compatibility for friends added before this feature)
    const isSaved = data.isSavedToCollection !== false;
    if (!isSaved) {
      menuItems.push({
        label: 'Add to Collection',
        click: () => {
          safeSendToRenderer('track-context-menu-action', {
            action: 'save-friend-to-collection',
            friendId: data.friend.id
          });
        }
      });
    } else {
      menuItems.push({
        label: 'Remove from Collection',
        click: () => {
          safeSendToRenderer('track-context-menu-action', {
            action: 'remove-friend-from-collection',
            friendId: data.friend.id
          });
        }
      });
    }

    // Only show "Remove Friend" if saved to collection (for unsaved+pinned friends, Unpin handles removal)
    if (isSaved) {
      menuItems.push({ type: 'separator' });
      menuItems.push({
        label: 'Remove Friend',
        click: () => {
          safeSendToRenderer('track-context-menu-action', {
            action: 'remove-friend',
            friendId: data.friend.id
          });
        }
      });
    }
    // Every ListenBrainz user has an Achordion profile.
    if (data.friend?.service === 'listenbrainz' && data.friend.username) {
      menuItems.push({ type: 'separator' });
      menuItems.push({
        label: 'View on Achordion',
        click: () => safeSendToRenderer('track-context-menu-action', { action: 'view-on-achordion-user', username: data.friend.username })
      });
    }
  }

  // Friend's now-playing track context menu
  if (data.type === 'friend-track') {
    menuItems.push({
      label: 'Add to Queue',
      click: () => {
        safeSendToRenderer('track-context-menu-action', {
          action: 'add-to-queue',
          track: data.track
        });
      }
    });
    menuItems.push({
      label: 'Add to Playlist',
      click: () => {
        safeSendToRenderer('track-context-menu-action', {
          action: 'add-to-playlist',
          track: data.track
        });
      }
    });
    menuItems.push({
      label: 'Add to Collection',
      click: () => {
        safeSendToRenderer('track-context-menu-action', {
          action: 'add-track-to-collection',
          track: data.track
        });
      }
    });
    menuItems.push({ type: 'separator' });
    menuItems.push({
      label: 'Go to Artist',
      click: () => {
        safeSendToRenderer('track-context-menu-action', {
          action: 'go-to-artist',
          artistName: data.track.artist
        });
      }
    });
    // The same link items as any other track.
    menuItems.push({ type: 'separator' });
    menuItems.push({
      label: 'Copy Link',
      click: () => {
        safeSendToRenderer('track-context-menu-action', { action: 'publish-smart-link', track: data.track });
      }
    });
    menuItems.push({
      label: 'View on Achordion',
      click: () => {
        safeSendToRenderer('track-context-menu-action', { action: 'view-on-achordion-track', track: data.track });
      }
    });
  }

  // A Listener (Recommendations: someone like you, not a friend yet): open
  // their profile, follow them, and, for a ListenBrainz user, their
  // Achordion profile (every ListenBrainz user has one).
  if (data.type === 'listener' && data.listener) {
    menuItems.push({
      label: 'View History',
      click: () => safeSendToRenderer('track-context-menu-action', { action: 'open-listener', listener: data.listener })
    });
    menuItems.push({
      label: 'Follow',
      click: () => safeSendToRenderer('track-context-menu-action', { action: 'follow-listener', listener: data.listener })
    });
    if (data.listener.service === 'listenbrainz') {
      menuItems.push({ type: 'separator' });
      menuItems.push({
        label: 'View on Achordion',
        click: () => safeSendToRenderer('track-context-menu-action', { action: 'view-on-achordion-user', username: data.listener.username })
      });
    }
  }

  const menu = Menu.buildFromTemplate(menuItems);

  menu.popup({ window: mainWindow });

  return { shown: true };
});

// Marketplace handlers
ipcMain.handle('release-notes-get', async () => {
  const fs = require('fs').promises;
  const notesPath = require('path').join(__dirname, 'RELEASE_NOTES.md');
  const currentVersion = app.getVersion();

  function parseHighlights(content) {
    // Extract section highlights: each "##" or "###" heading with its first bullet or paragraph
    const sections = content.split(/\n(?=#{2,3} )/);
    const highlights = [];
    for (const section of sections) {
      const titleMatch = section.match(/^#{2,3} (.+)/);
      if (!titleMatch) continue;
      const title = titleMatch[1].trim()
        .replace(/\*\*\*(.+?)\*\*\*/g, '$1')
        .replace(/\*\*(.+?)\*\*/g, '$1')
        .replace(/\*(.+?)\*/g, '$1');

      const lines = section.split('\n').slice(1);
      let text = '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed === '---') continue;
        // Skip sub-headings within the section
        if (/^#{1,6} /.test(trimmed)) continue;
        text = trimmed
          .replace(/^[-*+] /, '')
          .replace(/\*\*\*(.+?)\*\*\*/g, '$1')
          .replace(/\*\*(.+?)\*\*/g, '$1')
          .replace(/\*(.+?)\*/g, '$1')
          .replace(/`([^`]+)`/g, '$1');
        break;
      }
      if (title && text) {
        highlights.push({ title, text });
      }
    }
    return highlights;
  }

  // Try GitHub Releases API — exact version first, then latest as fallback
  try {
    const { net } = require('electron');
    const headers = { 'Accept': 'application/vnd.github+json' };
    const fetchOpts = { signal: AbortSignal.timeout(5000), headers };

    // 1) Try the release matching this app's version
    let release = null;
    const tagResponse = await net.fetch(
      `https://api.github.com/repos/Parachord/parachord/releases/tags/v${currentVersion}`,
      fetchOpts
    );
    if (tagResponse.ok) {
      release = await tagResponse.json();
    } else {
      // 2) Tag not found — fall back to latest release
      console.log(`📋 No GitHub release for v${currentVersion}, trying latest`);
      const latestResponse = await net.fetch(
        'https://api.github.com/repos/Parachord/parachord/releases?per_page=1',
        fetchOpts
      );
      if (latestResponse.ok) {
        const releases = await latestResponse.json();
        release = releases[0];
      }
    }

    if (release?.body) {
      console.log(`📋 Loaded release notes from GitHub: ${release.tag_name}`);
      const highlights = parseHighlights(release.body);
      if (highlights.length > 0) {
        return { success: true, highlights };
      }
    }
  } catch (e) {
    console.log('📋 GitHub releases fetch failed, using bundled notes:', e.message);
  }

  // Fall back to bundled RELEASE_NOTES.md (first release section only)
  try {
    const content = await fs.readFile(notesPath, 'utf8');
    const firstRelease = content.split(/\n(?=# Parachord )/)[0] || '';
    return { success: true, highlights: parseHighlights(firstRelease) };
  } catch (error) {
    console.error('Failed to load release notes:', error.message);
    return { success: false, highlights: [] };
  }
});

ipcMain.handle('marketplace-get-manifest', async () => {
  console.log('=== Get Marketplace Manifest ===');
  const fs = require('fs').promises;
  const path = require('path');

  try {
    // Try to load embedded manifest
    const manifestPath = path.join(__dirname, 'marketplace-manifest.json');
    const content = await fs.readFile(manifestPath, 'utf8');
    const manifest = JSON.parse(content);

    console.log(`✅ Loaded ${manifest.plugins.length} marketplace plugins`);
    return { success: true, manifest };
  } catch (error) {
    console.error('Failed to load marketplace manifest:', error.message);
    return { success: false, error: error.message, manifest: { version: '1.0.0', plugins: [] } };
  }
});

ipcMain.handle('marketplace-download-resolver', async (event, url) => {
  console.log('=== Download Resolver from URL ===');
  console.log('  URL:', redactSecrets(url));

  try {
    // Validate URL
    const urlObj = new URL(url);
    if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') {
      throw new Error('Only HTTP and HTTPS URLs are allowed');
    }

    // Fetch the .axe file
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    const content = await response.text();

    // Validate it's valid JSON
    const axe = JSON.parse(content);

    // Validate required fields
    if (!axe.manifest || !axe.manifest.id || !axe.manifest.name) {
      throw new Error('Invalid .axe file: missing required manifest fields');
    }

    console.log(`✅ Downloaded resolver: ${axe.manifest.name}`);

    const compat = desktopPluginCompatibility(axe.manifest);
    if (!compat.ok) {
      throw new Error(pluginNeedsNewerAppMessage(axe.manifest, compat.requires));
    }

    // Validate and sanitize manifest.id for use as filename
    if (!/^[a-zA-Z0-9._-]+$/.test(axe.manifest.id)) {
      throw new Error('Invalid manifest.id: must contain only alphanumeric characters, dots, dashes, and underscores');
    }
    const filename = `${axe.manifest.id}.axe`;

    return { success: true, content, filename, resolver: axe };
  } catch (error) {
    console.error('  ❌ Download failed:', error.message);
    return { success: false, error: error.message };
  }
});

// Playlist handlers - all playlists stored in electron-store (local_playlists key)
ipcMain.handle('playlists-load', async () => {
  console.log('=== Load Playlists from electron-store ===');

  try {
    const playlists = store.get('local_playlists') || [];

    // Sort by addedAt descending (newest first) before returning
    playlists.sort((a, b) => {
      const aTime = Number(a.addedAt) || Number(a.lastModified) || Number(a.createdAt) || 0;
      const bTime = Number(b.addedAt) || Number(b.lastModified) || Number(b.createdAt) || 0;
      return bTime - aTime;
    });

    console.log(`✅ Loaded ${playlists.length} playlist(s) from electron-store`);
    return playlists;
  } catch (error) {
    console.error('Error loading playlists:', error.message);
    return [];
  }
});

ipcMain.handle('playlists-import', async () => {
  console.log('=== Import Playlist ===');
  const { dialog } = require('electron');
  const fs = require('fs').promises;
  
  try {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Import Playlist',
      filters: [
        { name: 'XSPF Playlists', extensions: ['xspf'] }
      ],
      properties: ['openFile']
    });
    
    if (result.canceled || result.filePaths.length === 0) {
      console.log('  User cancelled');
      return null;
    }
    
    const filepath = result.filePaths[0];
    console.log('  Selected:', filepath);
    
    const content = await fs.readFile(filepath, 'utf8');
    const filename = require('path').basename(filepath);
    
    // Validate it's valid XML
    try {
      // Basic validation
      if (!content.includes('<playlist') || !content.includes('</playlist>')) {
        throw new Error('Not a valid XSPF playlist file');
      }
    } catch (error) {
      throw new Error('Invalid XSPF file: ' + error.message);
    }
    
    console.log('  ✅ Valid XSPF file');
    return { content, filename };
  } catch (error) {
    console.error('  ❌ Import failed:', error.message);
    return { error: error.message };
  }
});

const { keepDroppedLinks } = require('./sync-engine/playlist-save-guard');

ipcMain.handle('playlists-save', async (event, playlistData) => {
  if (isRestoreWritesPaused()) return { success: false, error: 'restore_in_progress' };
  console.log('=== Save Playlist to electron-store ===');
  console.log('  Playlist ID:', playlistData?.id);

  try {
    // One record: read the stored one and write its file only, never the
    // whole list (main-process/playlist-store.js, #801).
    const existing = store.getPlaylist(playlistData.id);

    if (existing) {
      // Update existing playlist. A stale renderer copy must not erase a
      // mirror link that is still live (sync-engine/playlist-save-guard.js).
      const { playlist: guarded, kept } = keepDroppedLinks(playlistData, existing, getSyncLinks());
      if (kept.length > 0) {
        console.warn(`  ⚠️ Save of "${playlistData.title}" left out its ${kept.join(', ')} link(s); kept them`);
      }
      store.savePlaylist(guarded);
      console.log('  ✅ Updated existing playlist');
    } else {
      // Add new playlist
      store.savePlaylist(playlistData);
      console.log('  ✅ Added new playlist');
    }
    return { success: true };
  } catch (error) {
    console.error('  ❌ Save failed:', error.message);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('playlists-delete', async (event, playlistId) => {
  if (isRestoreWritesPaused()) return { success: false, error: 'restore_in_progress' };
  console.log('=== Delete Playlist from electron-store ===');
  console.log('  Playlist ID:', playlistId);

  try {
    const playlists = store.get('local_playlists') || [];
    const initialCount = playlists.length;

    // Filter out the playlist with matching ID
    const filteredPlaylists = playlists.filter(p => p.id !== playlistId);

    if (filteredPlaylists.length === initialCount) {
      console.log('  ❌ Playlist not found');
      return { success: false, error: 'Playlist not found' };
    }

    store.set('local_playlists', filteredPlaylists);

    // Drop the playlist's per-playlist sync prefs + durable links/state so they
    // don't leak — and so re-adding a hosted XSPF (id = hosted-<hash(url)>, which
    // is re-derivable) doesn't reuse a stale link (parachord#911).
    for (const key of ['sync_playlist_channels', 'sync_playlist_mirror_only', 'sync_playlist_links', 'sync_playlist_state']) {
      const map = store.get(key);
      if (map && typeof map === 'object' && playlistId in map) {
        delete map[playlistId];
        store.set(key, map);
      }
    }

    console.log('  ✅ Deleted playlist');
    return { success: true };
  } catch (error) {
    console.error('  ❌ Delete failed:', error.message);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('playlists-suppress-sync', async (event, providerId, externalId) => {
  if (isRestoreWritesPaused()) return { success: false, error: 'restore_in_progress' };
  console.log(`=== Suppress Sync: ${providerId}/${externalId} ===`);
  try {
    const suppressed = store.get('suppressed_sync_playlists') || {};
    if (!suppressed[providerId]) {
      suppressed[providerId] = [];
    }
    if (!suppressed[providerId].includes(externalId)) {
      suppressed[providerId].push(externalId);
    }
    store.set('suppressed_sync_playlists', suppressed);
    console.log('  ✅ Playlist suppressed from future syncs');
    return { success: true };
  } catch (error) {
    console.error('  ❌ Suppress failed:', error.message);
    return { success: false, error: error.message };
  }
});

// ---------------------------------------------------------
// Sync playlist links — durable local→remote ID map
// (the map, its startup migration, and the sync-links:* IPC live in
// main-process/sync-links.js; everything below consumes this instance)
// ---------------------------------------------------------
const { createSyncLinks } = require('./main-process/sync-links');
const syncLinks = createSyncLinks({ store, isWritesPaused: isRestoreWritesPaused });
const { getSyncLinks, setSyncLink, removeSyncLink, migrateSyncLinksFromPlaylists } = syncLinks;
syncLinks.registerSyncLinksIpc({ ipcMain });

// ── N-way state model (Phase 1, parachord#911) ──────────────────────
//
// `sync_playlist_state` is an independent, main-write-only electron-store
// map — same durability pattern as `sync_playlist_links` (renderer playlist
// saves can't clobber it). It holds the per-playlist 3-way-merge baseline +
// per-(playlist, provider) sync record, ALONGSIDE the existing canonical-
// source fields (which stay). NOTHING reads or writes this yet: Phase 2
// (bootstrap migration) populates it, Phase 3 (shadow mode) reads it, Phase
// 4 enables propagation. Adding the schema + accessors now, behavior-neutral.
//
// Shape:
//   { [localPlaylistId]: {
//       baseline: string[],            // ordered canonical keys (merge ancestor)
//       baselineSyncedAt: number,
//       providers: {
//         [providerId]: { changeToken: string|null, editedAt: number, lastSyncedAt: number }
//       }
//   } }
//
// Derivations for what goes IN here live in the pure module
// sync-engine/playlist-sync-state.js (buildBaseline / deriveChangeToken /
// deriveEditedAt) — kept separate + unit-tested.
function getSyncStates() {
  return store.get('sync_playlist_state') || {};
}

function getPlaylistSyncState(localPlaylistId) {
  if (!localPlaylistId) return null;
  return getSyncStates()[localPlaylistId] || null;
}

function setPlaylistBaseline(localPlaylistId, baseline, baselineSyncedAt) {
  if (!localPlaylistId || !Array.isArray(baseline)) return;
  const states = getSyncStates();
  const entry = states[localPlaylistId] || { baseline: [], baselineSyncedAt: 0, providers: {} };
  entry.baseline = baseline.slice();
  entry.baselineSyncedAt = typeof baselineSyncedAt === 'number' ? baselineSyncedAt : Date.now();
  if (!entry.providers) entry.providers = {};
  states[localPlaylistId] = entry;
  store.set('sync_playlist_state', states);
}

function setProviderSyncState(localPlaylistId, providerId, { changeToken, editedAt, lastSyncedAt } = {}) {
  if (!localPlaylistId || !providerId) return;
  const states = getSyncStates();
  const entry = states[localPlaylistId] || { baseline: [], baselineSyncedAt: 0, providers: {} };
  if (!entry.providers) entry.providers = {};
  const prev = entry.providers[providerId] || {};
  entry.providers[providerId] = {
    changeToken: changeToken !== undefined ? (changeToken || null) : (prev.changeToken || null),
    editedAt: typeof editedAt === 'number' ? editedAt : (prev.editedAt || 0),
    lastSyncedAt: typeof lastSyncedAt === 'number' ? lastSyncedAt : (prev.lastSyncedAt || Date.now()),
  };
  states[localPlaylistId] = entry;
  store.set('sync_playlist_state', states);
}

function removePlaylistSyncState(localPlaylistId, providerId) {
  if (!localPlaylistId) return;
  const states = getSyncStates();
  if (!states[localPlaylistId]) return;
  if (providerId) {
    if (states[localPlaylistId].providers) delete states[localPlaylistId].providers[providerId];
  } else {
    delete states[localPlaylistId];
  }
  store.set('sync_playlist_state', states);
}

ipcMain.handle('sync-state:get-all', async () => getSyncStates());
ipcMain.handle('sync-state:get', async (event, localPlaylistId) => getPlaylistSyncState(localPlaylistId));

// Per-playlist Sync CHANNEL override (parachord#911, parity with mobile
// PlaylistSyncChannelManager). `sync_playlist_channels = { [localId]:
// ['spotify','applemusic','listenbrainz'] }` — when present it is AUTHORITATIVE:
// the playlist syncs ONLY to the listed providers (the user picked them in the
// Sync menu). Absent → no override → default auto-sync (with the listenbrainz-*
// re-export opt-in still gating streaming). Its own pull-safe electron-store map
// (not a playlist row field). The pure gate + channel-state predicates live in
// sync-engine/playlist-push-candidate.js so the renderer push loops (inlined)
// and the main-process side-doors (relinkOrphansFor + the create gateway) stay
// byte-consistent.
const {
  channelGateBlocksCreate,
  channelOverrideExcludes,
  computeSyncChannels,
  findNonOwnedSourceConflict,
  isPlaylistWritable,
} = require('./sync-engine/playlist-push-candidate');
// A remote another local playlist already has (its source or mirror) is never
// a name-match's to take (#1716): relinkOrphansFor's guard.
const { remotesClaimedElsewhere } = require('./sync-engine/playlist-copies');

// parachord#953 — LB MBID-hydration flood guard. Singleton per process: a
// persistent negative cache (electron-store `lb_mbid_hydration_cache`) + a
// per-cycle live-lookup budget that refills after an idle gap. Passed as
// `{ hydration }` into the LB provider's resolveTracks/updatePlaylistTracks so an
// un-findable track (mapper down → null) isn't re-queried every sync cycle.
const { hydrationKey, shouldLookup, recordAttempt, createBudget } = require('./sync-engine/lb-hydration');
let _lbHydrationCtx = null;
function getLbHydration() {
  if (_lbHydrationCtx) return _lbHydrationCtx;
  const cache = new Map(Object.entries(store.get('lb_mbid_hydration_cache') || {}));
  // One-time cleanup: until mbid-lookup.js landed, a lookup that couldn't reach
  // the mapper was recorded as a miss, so the 2026-09 outage (TLS mismatch +
  // 502 for weeks) put every LB-synced track into the 7→30 day cooldown. Drop
  // the misses once; resolved ids are kept.
  if (store.get('lb_mbid_hydration_misses_reset') !== 1) {
    let dropped = 0;
    for (const [key, entry] of cache) {
      if (!entry || !entry.mbid) { cache.delete(key); dropped++; }
    }
    try {
      store.set('lb_mbid_hydration_cache', Object.fromEntries(cache));
      store.set('lb_mbid_hydration_misses_reset', 1);
    } catch {}
    if (dropped) console.log(`[LB hydration] Dropped ${dropped} cached misses recorded while the MBID mapper was unreachable`);
  }
  const budget = createBudget();
  let dirty = false;
  _lbHydrationCtx = {
    resolve(track) {
      const key = hydrationKey(track);
      if (!key) return { skip: false };
      const entry = cache.get(key);
      if (entry && entry.mbid) return { skip: true, mbid: entry.mbid }; // resolved — reuse
      if (!shouldLookup(entry, Date.now())) return { skip: true, mbid: null }; // miss in cooldown
      // Budget spent this cycle: not a miss, a lookup still owed (`pending`), so a
      // push holds rather than dropping the track (#1637).
      if (!budget.tryConsume(Date.now())) return { skip: true, mbid: null, pending: true };
      return { skip: false }; // fresh / cooldown-expired → look up live
    },
    record(track, mbid) {
      const key = hydrationKey(track);
      if (!key) return;
      cache.set(key, recordAttempt(cache.get(key), mbid, Date.now()));
      dirty = true;
    },
    flush() {
      if (!dirty) return;
      try { store.set('lb_mbid_hydration_cache', Object.fromEntries(cache)); } catch {}
      dirty = false;
    },
  };
  return _lbHydrationCtx;
}
// The opts arg to pass into a provider's resolveTracks/updatePlaylistTracks —
// the LB hydration guard for ListenBrainz, undefined (no-op) for other providers.
function lbHydrationOpts(providerId) {
  return providerId === 'listenbrainz' ? { hydration: getLbHydration() } : undefined;
}

const SYNC_PROVIDER_DISPLAY = { spotify: 'Spotify', applemusic: 'Apple Music', listenbrainz: 'ListenBrainz' };

function getChannelMap() {
  const m = store.get('sync_playlist_channels');
  return m && typeof m === 'object' ? m : {};
}
function getChannelOverride(localPlaylistId) {
  const v = getChannelMap()[localPlaylistId];
  return Array.isArray(v) ? v : null; // null = no override (default behavior)
}
function setChannelOverride(localPlaylistId, providers) {
  if (!localPlaylistId) return;
  const map = getChannelMap();
  map[localPlaylistId] = Array.isArray(providers) ? [...new Set(providers)] : [];
  store.set('sync_playlist_channels', map);
}

// Providers the user has configured for sync (for the Sync menu connected/dim).
function getEnabledSyncProviders() {
  const s = store.get('resolver_sync_settings') || {};
  return Object.keys(s).filter(pid => s[pid] && s[pid].enabled !== false);
}

// The providers a playlist currently syncs with (its source + its push mirrors).
function getCurrentMirrorProviders(playlist) {
  if (!playlist) return [];
  const out = new Set();
  if (playlist.syncedFrom && playlist.syncedFrom.resolver) out.add(playlist.syncedFrom.resolver);
  if (playlist.syncedTo) {
    for (const pid of Object.keys(playlist.syncedTo)) {
      if (playlist.syncedTo[pid] && playlist.syncedTo[pid].externalId) out.add(pid);
    }
  }
  return [...out];
}

// Channel states (+ display names) for a playlist's Sync submenu.
function getPlaylistSyncChannelsForMenu(playlist) {
  return computeSyncChannels(playlist, {
    enabledProviders: getEnabledSyncProviders(),
    override: getChannelOverride(playlist.id),
    currentMirrors: getCurrentMirrorProviders(playlist),
  }).map(c => ({ ...c, displayName: SYNC_PROVIDER_DISPLAY[c.providerId] || c.providerId }));
}

// Detach a playlist from one provider's mirror: drop the durable link, the
// per-provider sync state, and the playlist's `syncedTo[provider]` so the
// edit-push branch stops pushing to it. Keeps the remote (caller deletes it
// separately if the user chose to).
function detachPlaylistMirror(localPlaylistId, providerId) {
  removeSyncLink(localPlaylistId, providerId);
  removePlaylistSyncState(localPlaylistId, providerId);
  const playlists = store.get('local_playlists') || [];
  const idx = playlists.findIndex(p => p.id === localPlaylistId);
  if (idx >= 0 && playlists[idx].syncedTo && playlists[idx].syncedTo[providerId]) {
    const syncedTo = { ...playlists[idx].syncedTo };
    delete syncedTo[providerId];
    playlists[idx] = { ...playlists[idx], syncedTo };
    store.set('local_playlists', playlists);
  }
}

// Best-effort remote delete for the "delete from this service too" choice.
// Returns { deleted } or { deleted:false, reason } where reason 'unsupported'
// means the user must remove it manually (Apple Music library playlists).
async function deleteRemotePlaylistBestEffort(providerId, externalId) {
  try {
    const provider = SyncEngine.getProvider(providerId);
    if (!provider || !provider.deletePlaylist) return { deleted: false, reason: 'unsupported' };
    const token = await getNwayProviderToken(providerId);
    if (!token) return { deleted: false, reason: 'no-token' };
    const refreshCb = providerId === 'spotify'
      ? (async () => { try { return await ensureValidSpotifyToken(true); } catch { return null; } })
      : null;
    const result = await provider.deletePlaylist(externalId, token, refreshCb);
    if (result && result.success === false) {
      return { deleted: false, reason: result.reason === 'endpoint-unsupported' ? 'unsupported' : (result.reason || 'failed') };
    }
    return { deleted: true };
  } catch (e) {
    return { deleted: false, reason: (e && e.message) || 'failed' };
  }
}

// Toggle one Sync channel for a playlist (parity with mobile setChannel /
// disableChannel). Enabling materializes the override from the current mirrors +
// adds the provider (the next sync creates/links the mirror). Disabling removes
// it from the override, optionally deletes the remote, and detaches locally.
ipcMain.handle('sync:set-channel', async (event, localPlaylistId, providerId, enabled, opts = {}) => {
  const playlists = store.get('local_playlists') || [];
  const playlist = playlists.find(p => p.id === localPlaylistId);
  if (!playlist) return { success: false, error: 'Playlist not found' };
  const base = getChannelOverride(localPlaylistId) || getCurrentMirrorProviders(playlist);
  const set = new Set(base);
  if (enabled) set.add(providerId); else set.delete(providerId);
  setChannelOverride(localPlaylistId, [...set]);

  let remoteDelete = null;
  if (!enabled) {
    const externalId = playlist.syncedTo && playlist.syncedTo[providerId] && playlist.syncedTo[providerId].externalId;
    if (opts.deleteRemote && externalId) {
      remoteDelete = await deleteRemotePlaylistBestEffort(providerId, externalId);
    }
    detachPlaylistMirror(localPlaylistId, providerId);
  }
  return { success: true, override: getChannelOverride(localPlaylistId), remoteDelete };
});

// Where one playlist syncs, for the playlist page's sync line
// (components/playlist-sync-line.js): the channels the native "Sync ▸" menu
// shows, and whether it's one-way (mirror only, or forced for a followed or
// hosted playlist). Read-only; changes go through sync:set-channel.
ipcMain.handle('sync:get-playlist-channels', async (event, localPlaylistId) => {
  const playlist = (store.get('local_playlists') || []).find(p => p.id === localPlaylistId);
  if (!playlist) return { channels: [], mirrorOnly: false, mirrorForced: false };
  const channels = getPlaylistSyncChannelsForMenu(playlist).map(c => ({
    providerId: c.providerId, available: !!c.available, connected: !!c.connected,
    pushTarget: !!c.pushTarget, isSource: !!c.isSource, enabled: !!c.enabled,
  }));
  return { channels, mirrorOnly: getPlaylistMirrorOnly(localPlaylistId), mirrorForced: playlistOneWayKind(playlist).mirrorForced };
});

// ── N-way reconcile driver wiring (parachord#911, Step 2 / PR-4b) ──────
// DORMANT by default. The pure reconcile engine (sync-engine/playlist-
// reconcile.js, unit-tested by the no-false-drop harness) is run here over the
// real store + providers. Two flags gate it, BOTH default OFF:
//   nway_shadow_enabled — run the engine at all (compute plan + structured log)
//   nway_propagate      — perform REAL writes (dryRun = !nway_propagate)
// So: shadow OFF → nothing runs. shadow ON, propagate OFF → compute + log, ZERO
// writes (the Step-2 milestone — verified side-effect-free: the core stops
// before A13/A14/A15, so only fetchPlaylistTracks is called and no effect
// fires). shadow ON, propagate ON → real N-way materialize (NOT armed until the
// no-false-drop harness is validated on a real library + the mobile parity
// (parachord-mobile#277) lands). There is intentionally NO auto-hook into the
// hot sync path yet — this runs only when explicitly invoked via the
// `nway:shadow-run` IPC, so it can never perturb a normal sync.
function isNwayShadowEnabled() { return store.get('nway_shadow_enabled') === true; }
function isNwayPropagateEnabled() { return store.get('nway_propagate') === true; }

// Per-client sync-engine mode (parachord#911 migration). `legacyPlaylistSyncEnabled`
// is false ONLY in 'new' mode, where N-way owns playlist sync and the legacy
// playlist push/create/import paths must stand down. Library/collection sync is
// never gated here. require() is cached, so the lazy require is cheap.
function getSyncEngineMode() {
  const { normalizeEngineMode } = require('./sync-engine/sync-engine-mode');
  return normalizeEngineMode(store.get('sync_engine_mode'));
}
function legacyPlaylistSyncEnabled() {
  const { legacyPlaylistSyncEnabled: fn } = require('./sync-engine/sync-engine-mode');
  return fn(store.get('sync_engine_mode'));
}

// Per-playlist MIRROR-ONLY flag (parachord#911 / parachord-mobile#277). When
// set, the playlist is reconciled as a ONE-WAY mirror FROM its source: the
// source is single-authority and its rotate-out drops IMMEDIATELY (no
// missingStreak gate), exactly like a followed playlist — for OWNED-but-dynamic
// playlists the source-writability split alone can't catch (e.g. a
// SmarterPlaylists-managed Daily Brew the provider reports as user-owned).
// Stored in its OWN electron-store map (parallel to sync_playlist_links /
// sync_playlist_state), NOT on the playlist row — a pull refreshes the playlist
// (and its owned/followed signal) and must NEVER clobber the user's intent.
function getMirrorOnlyMap() { return store.get('sync_playlist_mirror_only') || {}; }
// A followed playlist (a provider URL import: a snapshot, source ending
// -import) or a hosted XSPF syncs one way by nature, so its "Mirror only" is
// locked on (the native Sync menu; the playlist page's sync line).
function playlistOneWayKind(pl) {
  const isFollowed = !!pl && typeof pl.source === 'string' && pl.source.endsWith('-import');
  const isHostedXspf = !!pl && !!pl.sourceUrl && !isFollowed;
  return { isFollowed, isHostedXspf, mirrorForced: isFollowed || isHostedXspf };
}
function getPlaylistMirrorOnly(localPlaylistId) {
  return getMirrorOnlyMap()[localPlaylistId] === true;
}
function setPlaylistMirrorOnly(localPlaylistId, value) {
  if (!localPlaylistId) return;
  const map = getMirrorOnlyMap();
  if (value) map[localPlaylistId] = true;
  else delete map[localPlaylistId];
  store.set('sync_playlist_mirror_only', map);
}

// Desktop's owned-vs-followed (writable) signal for a playlist's pull source —
// the equivalent of mobile's `playlist.writable` (#269). Followed/read-only
// imports stamp `source: <provider>-import`; owned imports + user-created
// playlists are writable. (The import path at sync:start sets this from
// remotePlaylist.isOwnedByUser.)
// isPlaylistWritable lives in sync-engine/playlist-push-candidate.js (parity
// anchor + unit-tested); imported in the require block above. Per-copy
// writability gates the N-way reconcile's source-copy push target (A3/A9):
// owned + COLLABORATOR → writable (collaborative edits round-trip to the
// original); followed (non-collaborator) → mirror-only.

async function getNwayProviderToken(providerId) {
  if (providerId === 'spotify') return await ensureValidSpotifyToken();
  if (providerId === 'applemusic') {
    if (!generatedMusicKitToken) { try { await musicKitTokenReady; } catch {} }
    const developerToken = generatedMusicKitToken || process.env.MUSICKIT_DEVELOPER_TOKEN || store.get('applemusic_developer_token');
    const userToken = store.get('applemusic_user_token');
    return developerToken && userToken ? JSON.stringify({ developerToken, userToken }) : null;
  }
  if (providerId === 'listenbrainz') {
    const cfg = store.get('scrobbler-config-listenbrainz') || {};
    return cfg.userToken || null;
  }
  return null;
}

// Derive a playlist's remote mirrors { providerId -> externalId } from its
// syncedFrom (pull source) + syncedTo (push mirrors).
function nwayMirrorsOf(playlist) {
  const m = {};
  if (playlist && playlist.syncedFrom && playlist.syncedFrom.resolver && playlist.syncedFrom.externalId) {
    m[playlist.syncedFrom.resolver] = playlist.syncedFrom.externalId;
  }
  if (playlist && playlist.syncedTo) {
    for (const [pid, st] of Object.entries(playlist.syncedTo)) {
      if (st && st.externalId) m[pid] = st.externalId;
    }
  }
  return m;
}

async function runNwayShadowReconcile(options = {}) {
  if (isRestoreWritesPaused()) return { skipped: 'restore-in-progress' };
  // `force` bypasses the nway_shadow_enabled dev gate (the migration preview runs
  // a reconcile on demand without requiring the dev flag); `forceDryRun` pins it
  // to compute-only regardless of nway_propagate (the preview NEVER writes).
  const { force = false, forceDryRun = false } = options;
  const { nwayShouldRun, nwayDryRun } = require('./sync-engine/sync-engine-mode');
  const engineMode = getSyncEngineMode();
  // Run when forced (dev/preview), the shadow dev-flag is on, OR the user armed
  // 'new' mode via the preview/accept flow (parachord#911 — N-way then DRIVES).
  if (!nwayShouldRun(engineMode, { force, shadowFlag: isNwayShadowEnabled() })) {
    return { skipped: 'shadow-disabled' };
  }
  const { bindProviderToken, makeStoreEffects, runNwayReconcileCycle, createHydrationCache, nwayReconcilable } =
    require('./sync-engine/nway-reconcile-driver');
  // REAL writes only when armed ('new' mode) or the dev propagate flag; the
  // migration preview (forceDryRun) NEVER writes.
  const dryRun = nwayDryRun(engineMode, { forceDryRun, propagateFlag: isNwayPropagateEnabled() });
  const now = Date.now();
  const states = getSyncStates();
  const playlists = store.get('local_playlists') || [];
  // CLEAN store of rows — the effects read+persist these, so they must NOT carry
  // the derived `writable` (it's a per-cycle computed signal, never a row field).
  const playlistById = new Map(playlists.map((p) => [p.id, p]));
  const mirrorsOf = (localId) => nwayMirrorsOf(playlistById.get(localId));
  // The reconcile reads `playlist.writable` (owned vs followed → immediate
  // authority); attach it ONLY to the per-cycle copy handed to the engine.
  const reconcileGetPlaylist = (localId) => {
    const p = playlistById.get(localId);
    return p ? { ...p, writable: isPlaylistWritable(p) } : null;
  };

  // The tracked playlists to run: still here, and not kept local only
  // (#1729: Keep local only promises nothing is sent).
  const reconcilable = nwayReconcilable(states, (id) => playlistById.get(id) || null);

  // Which providers are referenced by those playlists' mirrors?
  const neededProviders = new Set();
  for (const localId of reconcilable) {
    for (const pid of Object.keys(mirrorsOf(localId))) neededProviders.add(pid);
  }
  // A provider the user switched off (the Sync menu's pause) is never called:
  // its mirrors are skipped exactly as a provider with no token is.
  const providerSyncSettings = store.get('resolver_sync_settings') || {};
  for (const pid of [...neededProviders]) {
    if (providerSyncSettings[pid] && providerSyncSettings[pid].enabled === false) {
      console.log(`[nway-shadow] ${pid} sync is off; skipping its mirrors`);
      neededProviders.delete(pid);
    }
  }

  // Acquire tokens, bind providers, fetch authoritative remote playlist
  // metadata (snapshotId + trackCount — the partial-fetch floor's count source).
  const boundProviders = {};
  const remoteLists = {};
  for (const pid of neededProviders) {
    const provider = SyncEngine.getProvider(pid);
    if (!provider) continue;
    let token = null;
    try { token = await getNwayProviderToken(pid); } catch { token = null; }
    if (!token) { console.warn(`[nway-shadow] no token for ${pid}; skipping its mirrors`); continue; }
    boundProviders[pid] = bindProviderToken(provider, token);
    try {
      const res = await provider.fetchPlaylists(token);
      const map = {};
      for (const rp of (res && res.playlists) || []) {
        if (rp.externalId) {
          map[rp.externalId] = {
            snapshotId: rp.snapshotId != null ? rp.snapshotId : null,
            trackCount: typeof rp.trackCount === 'number' ? rp.trackCount : null,
          };
        }
      }
      remoteLists[pid] = map;
    } catch (e) {
      console.warn(`[nway-shadow] fetchPlaylists failed for ${pid}: ${e && e.message}`);
      remoteLists[pid] = {};
    }
  }

  // Only run playlists at least one of whose mirrors we could bind (have a token).
  const runnableStates = {};
  for (const localId of reconcilable) {
    if (Object.keys(mirrorsOf(localId)).some((pid) => boundProviders[pid])) runnableStates[localId] = states[localId];
  }

  if (isRestoreWritesPaused()) return { skipped: 'restore-in-progress' };

  // Store abstraction for the effects (these fire only when !dryRun).
  const storeAbstraction = {
    getPlaylist: (id) => playlistById.get(id) || null,
    savePlaylist: (p) => {
      if (isRestoreWritesPaused()) return;
      playlistById.set(p.id, p);
      const arr = store.get('local_playlists') || [];
      const idx = arr.findIndex((x) => x.id === p.id);
      if (idx >= 0) { arr[idx] = p; store.set('local_playlists', arr); }
    },
    getState: (id) => getSyncStates()[id] || null,
    saveState: (id, s) => {
      if (isRestoreWritesPaused()) return;
      const all = getSyncStates();
      all[id] = s;
      store.set('sync_playlist_state', all);
    },
    removeSyncLink: (id, pid) => {
      if (isRestoreWritesPaused()) return;
      removeSyncLink(id, pid);
      removePlaylistSyncState(id, pid);
    },
  };
  const cache = createHydrationCache(store.get('nway_hydration_cache') || undefined);

  const out = await runNwayReconcileCycle({
    states: runnableStates,
    getPlaylist: reconcileGetPlaylist, // carries the derived `writable`
    getMirrors: mirrorsOf,
    boundProviders,
    remoteLists,
    getPullSource: (localId) => {
      const pl = playlistById.get(localId);
      return pl && pl.syncedFrom && pl.syncedFrom.resolver && pl.syncedFrom.externalId
        ? { providerId: pl.syncedFrom.resolver, externalId: pl.syncedFrom.externalId }
        : null;
    },
    getMirrorOnly: (localId) => getPlaylistMirrorOnly(localId),
    cache,
    effects: makeStoreEffects(storeAbstraction),
    now,
    dryRun,
    log: console,
  });

  // Persist the negative cache only after a real (non-dry) cycle — shadow
  // doesn't mutate it (A5.5 + the coordinator are gated off in dryRun).
  if (!dryRun && !isRestoreWritesPaused()) {
    try { store.set('nway_hydration_cache', Object.fromEntries(cache.entries())); } catch {}
  }
  console.log(`[nway-shadow] cycle done (dryRun=${dryRun}): ${out.results.length} planned across ${out.cycles}, ${out.errors.length} error(s)`);
  // Enrich each result with the playlist's display name so the migration preview
  // (#911) can render a human diff without a second lookup. The reconcile core is
  // store-agnostic and only knows localId; the name lives on the playlist object.
  const results = (out.results || []).map((r) => {
    const pl = r && r.localId ? playlistById.get(r.localId) : null;
    return { ...r, displayName: (pl && (pl.title || pl.name)) || (r && r.localId) || 'Playlist' };
  });
  return { dryRun, ...out, results };
}

ipcMain.handle('nway:shadow-run', async () => {
  try { return await runNwayShadowReconcile(); }
  catch (e) { return { error: e && e.message }; }
});

// Migration preview (#911): a forced, compute-only reconcile that returns the
// named per-target diff regardless of the dev flags. Never writes. The "Use new
// sync" toggle calls this, renders the diff, and only on Accept flips
// sync_engine_mode to 'new'.
ipcMain.handle('nway:preview', async () => {
  try { return await runNwayShadowReconcile({ force: true, forceDryRun: true }); }
  catch (e) { return { error: e && e.message }; }
});

// ARMED DRIVE (parachord#911). When the user has opted into 'new' mode, N-way is
// the playlist authority and must run on the regular cadence with REAL writes
// (legacy playlist sync has stood down). runNwayShadowReconcile resolves
// dryRun=false for 'new' mode itself; this just triggers it. The renderer calls
// `nway:run` immediately after Accept (so the switch takes effect at once) and
// the timer below keeps it cadenced. No-op in legacy/shadow (the reconcile
// returns `skipped` unless armed/forced). A simple in-flight guard prevents
// overlapping cycles.
let _nwayDriveInFlight = false;
async function runNwayArmedDrive(reason) {
  if (isRestoreWritesPaused()) return { skipped: 'restore-in-progress' };
  if (getSyncEngineMode() !== 'new') return { skipped: 'not-armed' };
  if (_nwayDriveInFlight) return { skipped: 'in-flight' };
  _nwayDriveInFlight = true;
  try {
    console.log(`[nway] armed drive cycle (${reason})`);
    return await runNwayShadowReconcile();
  } catch (e) {
    console.warn('[nway] armed drive cycle failed:', e && e.message);
    return { error: e && e.message };
  } finally {
    _nwayDriveInFlight = false;
  }
}
ipcMain.handle('nway:run', async () => runNwayArmedDrive('renderer-trigger'));
// Cadence: every 15 min (matches the legacy background-sync floor), plus a
// delayed initial run so a client that launches already-armed starts syncing.
setInterval(() => { runNwayArmedDrive('timer'); }, 15 * 60 * 1000);
setTimeout(() => { runNwayArmedDrive('startup'); }, 90 * 1000);

// ---------------------------------------------------------------------------
// Achordion playlist-links submission (LB-anchored mirror map)
// ---------------------------------------------------------------------------
//
// After a successful LB-anchored playlist sync write (create or push), submit
// the playlist's mirror links to Achordion's /api/playlist-links/submit. The
// ListenBrainz MBID is the cross-platform anchor for Achordion's keyspace:
// either Parachord pushed local→LB (so syncedTo.listenbrainz.externalId is
// the MBID) or Parachord imported LB→local (so syncedFrom.externalId is the
// MBID). Either path lets Achordion stitch a Spotify/Apple Music/LB mirror
// together by the LB MBID. Submission is fire-and-forget — sync success
// must not depend on this network call.
//
// Bearer token is shared with track-links/submit (plugins/achordion.axe).
const ACHORDION_BEARER = 'parachord_rgOgj2trN2KeIovar9DYA-yOCRkxgO6KlSyAo_jHtgg';
const ACHORDION_PLAYLIST_LINKS_URL = 'https://achordion.xyz/api/playlist-links/submit';

// Slugify a playlist title for Apple Music share URLs. AM's share URL form is
// `https://music.apple.com/us/playlist/<slug>/<pl.u-id>`. The slug is for
// readability — AM redirects to the canonical slug regardless of what you
// pass, but matching their convention keeps things stable.
function slugifyForAppleMusic(title) {
  if (typeof title !== 'string') return 'playlist';
  return title
    .toLowerCase()
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')  // strip diacritics
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100)
    || 'playlist';
}

// Fetch the public-share URL for an Apple Music library playlist by reading
// `attributes.playParams.globalId` (the `pl.u-XXXX` form) and combining with
// a title slug. Returns `null` when the globalId isn't yet available (newly-
// created playlists may take a few seconds before iCloud Music Library
// reflects them) or when AM auth is missing.
async function fetchAppleMusicPublicPlaylistUrl(libraryId) {
  if (!libraryId) return null;
  // Acquire AM credentials the same way every other AM IPC handler does.
  if (!generatedMusicKitToken) {
    await musicKitTokenReady;
  }
  const developerToken = generatedMusicKitToken
    || process.env.MUSICKIT_DEVELOPER_TOKEN
    || store.get('applemusic_developer_token');
  const userToken = store.get('applemusic_user_token');
  if (!developerToken || !userToken) return null;

  const res = await fetch(`https://api.music.apple.com/v1/me/library/playlists/${encodeURIComponent(libraryId)}`, {
    headers: {
      'Authorization': `Bearer ${developerToken}`,
      'Music-User-Token': userToken,
    },
  });
  if (!res.ok) {
    // 404 happens for playlists not yet reflected in iCloud Music Library, or
    // when the user has revoked AM access. Either way, return null and let
    // the caller omit the AM link rather than send a broken URL.
    return null;
  }
  const data = await res.json();
  const item = Array.isArray(data?.data) ? data.data[0] : null;
  const attrs = item?.attributes;
  const globalId = attrs?.playParams?.globalId;
  // For Parachord-created library playlists, Apple does NOT auto-generate a
  // catalog reflection — `hasCatalog: false` and `playParams.globalId` is
  // absent until the user manually taps "Share Playlist" in the Music app
  // (which is what creates the `pl.u-XXXX` ID). Without that step there's
  // no public URL to construct. See follow-up issue #826 for ideas on
  // closing this gap (private share endpoint, manual entry, etc.).
  if (!globalId || typeof globalId !== 'string' || !globalId.startsWith('pl.')) {
    if (attrs && attrs.hasCatalog === false) {
      // One-line breadcrumb for the common case so it's clear WHY we omit.
      console.log(`[achordion] AM playlist ${libraryId} not yet published (hasCatalog=false) — omitting AM link`);
    }
    return null;
  }
  const slug = slugifyForAppleMusic(attrs?.name);
  return `https://music.apple.com/us/playlist/${slug}/${globalId}`;
}

// Sends only what changed (main-process/achordion-submit-memo.js): every
// ListenBrainz push used to re-send unchanged links, and the bursts came
// back as 429s.
const { playlistLinksAnchor, playlistLinksFingerprint, createSubmitMemo } = require('./main-process/achordion-submit-memo');
const achordionSubmitMemo = createSubmitMemo(store);

async function pushPlaylistLinksToAchordion(localPlaylist) {
  if (!localPlaylist) return;
  // Unchanged since Achordion last accepted it: nothing to send, and no
  // Apple Music lookup either.
  // The LB MBID is the cross-platform anchor for Achordion's keyspace: from
  // syncedTo (Parachord pushed local→LB) or syncedFrom (imported LB→local).
  const lbMbid = playlistLinksAnchor(localPlaylist);
  const fingerprint = playlistLinksFingerprint(localPlaylist);
  if (achordionSubmitMemo.unchanged(lbMbid, fingerprint)) return;
  const links = [];
  const syncedTo = localPlaylist.syncedTo || {};
  if (syncedTo.spotify?.externalId) {
    links.push({
      host: 'open.spotify.com',
      url: `https://open.spotify.com/playlist/${syncedTo.spotify.externalId}`,
      label: 'Spotify',
    });
  }
  // Apple Music: the library playlist ID (`p.XXXX`) only resolves at
  // `https://music.apple.com/library/playlist/<id>`, which is the owner's
  // private library view — non-owners get "This playlist isn't available."
  // The shareable URL form is
  // `https://music.apple.com/us/playlist/<slug>/<pl.u-XXXX>` where the
  // `pl.u-` ID is Apple Music's catalog reflection of the library playlist
  // (auto-generated for every iCloud-synced playlist; no explicit "publish"
  // step). That ID is exposed via `attributes.playParams.globalId` on the
  // LibraryPlaylists resource. Fetch it on demand and construct the URL.
  if (syncedTo.applemusic?.externalId) {
    try {
      const amPublicUrl = await fetchAppleMusicPublicPlaylistUrl(syncedTo.applemusic.externalId);
      if (amPublicUrl) {
        links.push({ host: 'music.apple.com', url: amPublicUrl, label: 'Apple Music' });
      } else {
        console.log(`[achordion] AM publicUrl unavailable for ${syncedTo.applemusic.externalId} — omitting AM link`);
      }
    } catch (err) {
      console.warn(`[achordion] AM publicUrl fetch failed for ${syncedTo.applemusic.externalId}: ${err && err.message ? err.message : err}`);
      // Omit AM link rather than send the owner-only library URL.
    }
  }
  if (syncedTo.listenbrainz?.externalId) {
    links.push({
      host: 'listenbrainz.org',
      url: `https://listenbrainz.org/playlist/${syncedTo.listenbrainz.externalId}`,
      label: 'ListenBrainz',
    });
  }
  if (!lbMbid || links.length === 0) return;
  // An Apple Music copy whose public link couldn't be had (not shared in the
  // Music app yet, or the lookup failed): remembered as partial, so it's
  // looked up again tomorrow rather than in a month.
  const partial = !!syncedTo.applemusic?.externalId && !links.some((l) => l.host === 'music.apple.com');

  // Build the payload with `name`/`creatorName` ONLY when they're non-empty
  // strings. Achordion's zod schema declares these as `.optional()` — accepts
  // string OR omitted, but NOT `null`. Sending `creatorName: null` causes a
  // 400 "invalid body" with a `[pl-links] submit: invalid body —
  // creatorName: Expected string, received null` line in Achordion's logs
  // (no signal visible from the Parachord side). This was the root cause of
  // empty Upstash playlist-links storage despite the submit code firing —
  // every submission was silently rejected because `buildLocalPlaylistMirrorContext`
  // hardcodes `creator: null`, which then surfaced as `creatorName: null` here.
  const payload = { mbid: lbMbid, links };
  if (typeof localPlaylist.title === 'string' && localPlaylist.title.trim()) {
    payload.name = localPlaylist.title.trim().slice(0, 500);
  }
  if (typeof localPlaylist.creator === 'string' && localPlaylist.creator.trim()) {
    payload.creatorName = localPlaylist.creator.trim().slice(0, 200);
  }
  if (Array.isArray(localPlaylist.tracks)) {
    payload.trackCount = localPlaylist.tracks.length;
  }

  try {
    const res = await fetch(ACHORDION_PLAYLIST_LINKS_URL, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${ACHORDION_BEARER}`,
      },
      body: JSON.stringify(payload),
    });
    if (res && res.status === 401) {
      // Token mismatch — log and move on; do NOT escalate to user UI.
      console.warn('[achordion] playlist-links submit returned 401 (auth) — skipping');
      return;
    }
    if (res && !res.ok) {
      console.warn(`[achordion] playlist-links submit returned HTTP ${res.status} for mbid=${lbMbid}`);
      return;
    }
    achordionSubmitMemo.remember(lbMbid, fingerprint, { partial });
    console.log(`[achordion] playlist-links submitted: mbid=${lbMbid} links=${links.length}`);
  } catch (err) {
    console.warn('[achordion] playlist-links submit failed:', err && err.message ? err.message : err);
  }
}

// Build a localPlaylist-shaped object for pushPlaylistLinksToAchordion from
// main-process state (sync_playlist_links + the just-completed write). Used
// at the sync:create-playlist / sync:push-playlist call sites where we don't
// have the full renderer-side playlist object.
//
// Pulls `title` and `creator` from `local_playlists` when available so the
// Achordion submission carries real metadata. The caller's `name` is used
// as a fallback for `title` (covers freshly-created playlists that may not
// have synced to disk yet) but `creator` falls back to undefined rather
// than null — pushPlaylistLinksToAchordion omits the field entirely when
// it isn't a non-empty string, which is what Achordion's zod schema
// expects (`.optional()` rejects explicit null).
function buildLocalPlaylistMirrorContext({ localPlaylistId, providerId, externalId, name, tracks, syncedFromOverride }) {
  // Start with all known mirrors from the durable link map.
  const allLinks = (localPlaylistId && getSyncLinks()[localPlaylistId]) || {};
  const syncedTo = {};
  for (const [pid, entry] of Object.entries(allLinks)) {
    if (entry?.externalId) {
      syncedTo[pid] = { externalId: entry.externalId };
    }
  }
  // Overlay the just-written link in case sync_playlist_links hasn't been
  // updated yet for this op (defense-in-depth).
  if (providerId && externalId) {
    syncedTo[providerId] = { externalId };
  }

  // Look up the on-disk local playlist to recover real `creator` and to
  // backfill `title` if the caller didn't pass `name`. Cheap — the
  // local_playlists array is already cached in electron-store's in-memory
  // parsed form.
  let storedTitle, storedCreator;
  if (localPlaylistId) {
    const playlists = store.get('local_playlists') || [];
    const stored = playlists.find(p => p.id === localPlaylistId);
    if (stored) {
      storedTitle = stored.title;
      storedCreator = stored.creator;
    }
  }

  return {
    title: name || storedTitle,
    tracks: Array.isArray(tracks) ? tracks : [],
    syncedTo,
    syncedFrom: syncedFromOverride || null,
    creator: storedCreator,
  };
}

// Relink orphaned local playlists to matching remotes by name.
//
// A local playlist is "orphaned" for a provider when:
//   - it has tracks and isn't localOnly
//   - syncedTo[provider] is missing
//   - syncedFrom for that provider is also missing
//   - the sync_playlist_links map has no entry either
//
// When an orphan has an unambiguous 1:1 name match against a user-owned
// remote, we set syncedTo and the link-map entry. When either side has
// multiple candidates, we refuse to pick automatically and surface the
// case in `ambiguous`.
//
// Does NOT mark playlists as locallyModified — relinking is pure
// bookkeeping, not a user intent to push track changes.
//
// Returns { linked: [...], ambiguous: [...], orphanCount }. Mutates store
// on-disk state (local_playlists, sync_playlist_links).
function relinkOrphansFor(providerId, ownedRemote) {
  const localPlaylists = store.get('local_playlists') || [];
  const links = getSyncLinks();
  const normalize = s => (s || '').trim().toLowerCase();

  const remoteByName = new Map();
  for (const r of ownedRemote || []) {
    const key = normalize(r.name);
    if (!remoteByName.has(key)) remoteByName.set(key, []);
    remoteByName.get(key).push(r);
  }

  const isLinked = (p) =>
    p.syncedTo?.[providerId]?.externalId ||
    (p.syncedFrom?.resolver === providerId && p.syncedFrom?.externalId) ||
    links[p.id]?.[providerId]?.externalId;

  const orphans = localPlaylists.filter(p =>
    !p.localOnly &&
    !isLinked(p) &&
    (p.tracks?.length || 0) > 0 &&
    // CHANNEL gate (parachord#911) — a side-door twin of the push loops'
    // create-branch gate. relinkOrphansFor name-matches an orphan to an owned
    // remote and writes syncedTo + locallyModified, which then syncs via the
    // (un-gated) `locallyModified` push branch. So a playlist whose channel
    // override excludes this provider — or an un-opted-in `listenbrainz-*`
    // playlist — must NOT be a relink candidate, else a same-named owned remote
    // would auto-link against the user's intent (and flood a pulled LB library).
    !channelGateBlocksCreate(p, providerId, getChannelOverride(p.id))
  );

  const orphansByName = new Map();
  for (const o of orphans) {
    const key = normalize(o.title);
    if (!orphansByName.has(key)) orphansByName.set(key, []);
    orphansByName.get(key).push(o);
  }

  const linked = [];
  const ambiguous = [];
  // A remote that's already another playlist's source or mirror is never an
  // orphan's to take, the same guard as the create gateway's name-match
  // (#1716). An orphan has no link to this provider, so none of these are its own.
  const claimed = remotesClaimedElsewhere(providerId, null, localPlaylists, links);
  // Nor is a remote whose playlist was deleted here and kept on the service
  // (Stop syncing suppresses it): it belongs to that deleted playlist.
  for (const id of ((store.get('suppressed_sync_playlists') || {})[providerId] || [])) claimed.add(String(id));

  for (const [key, orphanList] of orphansByName) {
    const remoteMatches = (remoteByName.get(key) || []).filter(r => !claimed.has(String(r.externalId)));
    if (remoteMatches.length === 0) continue; // no remote match — create path will handle

    if (orphanList.length > 1) {
      ambiguous.push({
        name: orphanList[0].title,
        localIds: orphanList.map(o => o.id),
        remoteExternalIds: remoteMatches.map(r => r.externalId),
        reason: 'multiple-locals'
      });
      continue;
    }
    if (remoteMatches.length > 1) {
      ambiguous.push({
        name: orphanList[0].title,
        localIds: [orphanList[0].id],
        remoteExternalIds: remoteMatches.map(r => r.externalId),
        reason: 'multiple-remotes'
      });
      continue;
    }

    const orphan = orphanList[0];
    const match = remoteMatches[0];
    linked.push({
      localId: orphan.id,
      localTitle: orphan.title,
      externalId: match.externalId,
      remoteName: match.name,
      trackCountLocal: orphan.tracks?.length || 0,
      trackCountRemote: match.trackCount || 0
    });
  }

  if (linked.length > 0) {
    const linkedByLocalId = new Map(linked.map(l => [l.localId, l]));
    const now = Date.now();
    const updatedLocal = localPlaylists.map(p => {
      const link = linkedByLocalId.get(p.id);
      if (!link) return p;
      const existingSyncedTo = p.syncedTo || {};
      // Flag the freshly-linked playlist as locallyModified so the next
      // sync push populates the remote. This covers three cases:
      //   - Remote is empty (common — we just linked to a placeholder that
      //     another buggy sync had created but never populated).
      //   - Remote has drifted from local content (mirror contract says
      //     local wins on next push).
      //   - Remote already matches local (push diff is empty, near-zero
      //     cost with the full-diff update semantics we use now).
      // Without this flag the push loop skips (!syncInfo branch doesn't
      // fire because syncedTo exists; the else-if branch needs
      // locallyModified) and the linked remote stays empty forever.
      return {
        ...p,
        locallyModified: true,
        lastModified: now,
        syncedTo: {
          ...existingSyncedTo,
          [providerId]: {
            externalId: link.externalId,
            snapshotId: null,
            syncedAt: now,
            unresolvedTracks: [],
            pendingAction: null
          }
        }
      };
    });
    store.set('local_playlists', updatedLocal);
    for (const l of linked) {
      setSyncLink(l.localId, providerId, l.externalId);
    }
    console.log(`[Sync Relink] Linked ${linked.length} orphan(s) to ${providerId}${ambiguous.length > 0 ? ` (${ambiguous.length} ambiguous)` : ''}`);
  }

  return {
    linked,
    ambiguous,
    orphanCount: orphans.length
  };
}

// Run once at startup. Fire-and-forget because it only reads/writes the store
// and never touches the network.
migrateSyncLinksFromPlaylists();

// Startup heal: a regression in an earlier code path could rewrite
// `syncedFrom` on a Spotify-imported playlist to point at another provider
// (most often Apple Music, after a sync:start matched the local via
// syncedTo[applemusic].externalId at a moment when syncedFrom was missing).
// The current `isOwnPullSource` guard at sync:start prevents this going
// forward, but existing corrupted state needs healing. The heuristic is
// safe: imported playlist IDs are `${providerId}-${externalId}` by
// construction (docs/architecture/sync.md "Imported playlist ID convention"), so any
// playlist whose ID starts with `spotify-` was, historically, imported
// from Spotify and `syncedFrom.resolver` MUST be `spotify`. If it isn't,
// we restore it and demote the wrong provider to a `syncedTo` mirror so
// outbound sync to that provider keeps working.
//
// Idempotent: if `syncedFrom.resolver === 'spotify'` already, the function
// is a no-op for that playlist. Same applies for the Apple Music inverse
// (`applemusic-` prefix → syncedFrom must be applemusic) — symmetric so
// either kind of regression heals.
function healImportedSyncedFromMismatch() {
  try {
    const playlists = store.get('local_playlists') || [];
    let healed = 0;
    let demoted = 0;
    const updated = playlists.map(p => {
      if (!p.id) return p;
      // Determine the implied source provider from the ID prefix.
      let impliedProvider = null;
      let externalId = null;
      for (const provider of ['spotify', 'applemusic']) {
        const prefix = `${provider}-`;
        if (p.id.startsWith(prefix)) {
          impliedProvider = provider;
          externalId = p.id.slice(prefix.length);
          break;
        }
      }
      if (!impliedProvider) return p;
      if (p.syncedFrom?.resolver === impliedProvider) return p;

      const oldSyncedFrom = p.syncedFrom;
      const newSyncedTo = { ...(p.syncedTo || {}) };

      // Demote the wrong syncedFrom into syncedTo so we don't lose the link.
      if (
        oldSyncedFrom?.resolver
        && oldSyncedFrom.resolver !== impliedProvider
        && oldSyncedFrom.externalId
      ) {
        const otherProvider = oldSyncedFrom.resolver;
        if (!newSyncedTo[otherProvider]?.externalId) {
          newSyncedTo[otherProvider] = {
            externalId: oldSyncedFrom.externalId,
            snapshotId: oldSyncedFrom.snapshotId || null,
            syncedAt: p.syncSources?.[otherProvider]?.syncedAt || Date.now(),
            unresolvedTracks: [],
            pendingAction: null,
          };
          demoted++;
        }
      }

      healed++;
      return {
        ...p,
        syncedFrom: {
          resolver: impliedProvider,
          externalId,
          snapshotId: null,                 // next sync from impliedProvider repopulates
          ownerId: oldSyncedFrom?.resolver === impliedProvider ? oldSyncedFrom.ownerId : null,
        },
        syncedTo: Object.keys(newSyncedTo).length > 0 ? newSyncedTo : undefined,
        hasUpdates: false,
        locallyModified: false,
      };
    });
    if (healed > 0) {
      store.set('local_playlists', updated);
      console.log(`[Sync Heal] Restored syncedFrom on ${healed} imported playlist(s); demoted ${demoted} cross-provider link(s) to syncedTo`);
    }
  } catch (err) {
    console.warn('[Sync Heal] Migration failed (non-fatal):', err.message);
  }
}
healImportedSyncedFromMismatch();

// #1748: hosted XSPF playlists whose service mirror a pull had written into
// syncedFrom (sync:start's isOwnPullSource let one pass as a first-time link).
// The push skipped that service as the "source", so the copy there froze. Drop
// the syncedFrom (or turn it back into the mirror) and mark the playlist for a
// push if it changed since; sync-engine/auto-pull.js unpullHostedXspf. Idempotent.
function repairHostedXspfSyncedFrom() {
  try {
    const { unpullHostedXspf } = require('./sync-engine/auto-pull');
    const playlists = store.get('local_playlists') || [];
    let repaired = 0;
    const updated = playlists.map((p) => {
      const fixed = unpullHostedXspf(p);
      if (!fixed) return p;
      repaired++;
      console.log(`[Sync Heal] Hosted playlist "${p.title || p.id}": its ${p.syncedFrom.resolver} mirror was set as its source; cleared${fixed.locallyModified && !p.locallyModified ? ', and it will be pushed again' : ''}`);
      return fixed;
    });
    if (repaired > 0) store.set('local_playlists', updated);
  } catch (err) {
    console.warn('[Sync Heal] Hosted XSPF repair failed (non-fatal):', err.message);
  }
}
repairHostedXspfSyncedFrom();

// Bootstrap + upgrade the N-way sync state (Phase 2, parachord#911). One pass,
// idempotent, no network. Two jobs, both seeded from existing local_playlists:
//   1. SEED — a sync-intent playlist with no state entry gets a fresh
//      baseline (tier records) + per-provider record.
//   2. UPGRADE — an entry whose `baseline` is the LEGACY collapsed-string
//      shape (from the first Phase-2 ship) is re-derived to `{isrc,mbid,norm}`
//      tier records, losslessly, from the live tracklist (NOT by exploding the
//      collapsed strings — a collapsed key has lost its sibling tiers). This
//      resolves design #4: the Layer-A reconcile needs the ancestor's full
//      tiers to re-unify it. Providers/baselineSyncedAt are preserved on
//      upgrade.
// Skips no-sync-intent playlists and already-tier-shaped entries, so a re-run
// is a no-op. Behavior-neutral — nothing READS this map for reconciliation
// yet. The pure builders are unit-tested in sync-engine/playlist-sync-state.js;
// this is the thin iterate-and-persist glue.
function bootstrapNwayPlaylistState() {
  try {
    const { bootstrapPlaylistState, buildBaselineTiers, isLegacyStringBaseline } =
      require('./sync-engine/playlist-sync-state');
    const playlists = store.get('local_playlists');
    if (!Array.isArray(playlists) || playlists.length === 0) return;
    const states = getSyncStates();
    const now = Date.now();
    let seeded = 0;
    let upgraded = 0;
    for (const pl of playlists) {
      if (!pl || !pl.id) continue;
      const existing = states[pl.id];
      if (!existing) {
        const entry = bootstrapPlaylistState(pl, now);
        if (!entry) continue; // no sync intent
        states[pl.id] = entry;
        seeded++;
      } else if (isLegacyStringBaseline(existing.baseline)) {
        // Re-derive tiers from source tracks; keep providers + baselineSyncedAt.
        existing.baseline = buildBaselineTiers(pl.tracks || []);
        upgraded++;
      }
      // else: already tier-shaped (or empty) — idempotent skip.
    }
    if (seeded > 0 || upgraded > 0) {
      store.set('sync_playlist_state', states); // single write
      console.log(`[NwayState] Bootstrap seeded ${seeded}, upgraded ${upgraded} playlist baseline(s) to tier records`);
    }
  } catch (err) {
    console.warn('[NwayState] Bootstrap failed (non-fatal):', err && err.message);
  }
}
bootstrapNwayPlaylistState();

// Prune expired tombstones at app start (tracks parachord#864, albums and
// artists #1815). One-shot
// per launch; entries older than TOMBSTONE_TTL_MS (365 days) are
// dropped. Tombstones get re-armed every time the sync filter sees the
// remote still has the track, so this only catches "user removed,
// never re-added, stopped syncing the provider OR remote also removed"
// — i.e. genuinely stale state.
//
// The require must stay above the prune: with it further down (next to
// SyncEngine) the call hit the `const` TDZ, the catch logged "Cannot access
// 'Tombstones' before initialization" and nothing was ever pruned.
const Tombstones = require('./sync-engine/tombstones');
try {
  const pruned = Tombstones.pruneAllExpired(store);
  if (pruned > 0) console.log(`[Tombstones] Pruned ${pruned} expired entries at startup`);
} catch (err) {
  console.warn('[Tombstones] Prune failed (non-fatal):', err.message);
}

ipcMain.handle('playlists-delete-from-source', async (event, providerId, externalId) => {
  console.log(`=== Delete Playlist from Source: ${providerId}/${externalId} ===`);
  try {
    const providers = {
      spotify: require('./sync-providers/spotify'),
      applemusic: require('./sync-providers/applemusic'),
      listenbrainz: require('./sync-providers/listenbrainz')
    };

    const provider = providers[providerId];
    if (!provider || !provider.deletePlaylist) {
      return { success: false, error: `Provider ${providerId} does not support playlist deletion` };
    }

    // Get auth token for the provider
    let token;
    if (providerId === 'spotify') {
      token = store.get('spotify_token');
    } else if (providerId === 'applemusic') {
      if (!generatedMusicKitToken) {
        await musicKitTokenReady;
      }
      const developerToken = generatedMusicKitToken || process.env.MUSICKIT_DEVELOPER_TOKEN || store.get('applemusic_developer_token');
      const userToken = store.get('applemusic_user_token');
      if (developerToken && userToken) {
        token = JSON.stringify({ developerToken, userToken });
      }
    } else if (providerId === 'listenbrainz') {
      // LB user token lives in the scrobbler-side config, not a separate
      // sync key. See docs/architecture/android-parity.md "ListenBrainz auth token auto-attach".
      const cfg = store.get('scrobbler-config-listenbrainz') || {};
      token = cfg.userToken || null;
    }

    if (!token) {
      return { success: false, error: 'Not authenticated with provider' };
    }

    // Provide a token refresh callback for Apple Music 401 recovery
    let refreshTokenCb = null;
    if (providerId === 'applemusic') {
      refreshTokenCb = buildAppleMusicRefreshCb(token, (newToken) => { token = newToken; });
    }

    await provider.deletePlaylist(externalId, token, refreshTokenCb);
    console.log('  ✅ Deleted playlist from source');
    return { success: true };
  } catch (error) {
    console.error('  ❌ Delete from source failed:', error.message);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('playlists-export', async (event, defaultFilename, xspfContent) => {
  console.log('=== Export Playlist ===');
  const { dialog } = require('electron');
  const fs = require('fs').promises;

  try {
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Export Playlist',
      defaultPath: defaultFilename,
      filters: [
        { name: 'XSPF Playlists', extensions: ['xspf'] }
      ]
    });

    if (result.canceled || !result.filePath) {
      console.log('  User cancelled');
      return null;
    }

    const filepath = result.filePath;
    console.log('  Saving to:', filepath);

    await fs.writeFile(filepath, xspfContent, 'utf8');

    console.log('  ✅ Exported to:', filepath);
    return { success: true, filepath };
  } catch (error) {
    console.error('  ❌ Export failed:', error.message);
    return { success: false, error: error.message };
  }
});

// Search history handlers - stored in electron-store (search_history key)
ipcMain.handle('search-history-load', async () => {
  console.log('=== Load Search History from electron-store ===');
  try {
    const history = store.get('search_history') || [];
    console.log(`✅ Loaded ${history.length} search history entries`);
    return history;
  } catch (error) {
    console.error('Error loading search history:', error.message);
    return [];
  }
});

ipcMain.handle('search-history-save', async (event, entry) => {
  console.log('=== Save Search History Entry ===');
  console.log('  Query:', entry?.query);

  // Validate input
  if (!entry || typeof entry.query !== 'string' || !entry.query.trim()) {
    console.error('  ❌ Invalid entry: missing or empty query');
    return { success: false, error: 'Invalid entry: missing or empty query' };
  }

  try {
    const history = store.get('search_history') || [];
    const MAX_HISTORY = 50;

    // Check if this query already exists (case-insensitive)
    const existingIndex = history.findIndex(h =>
      h.query?.toLowerCase() === entry.query.toLowerCase()
    );

    if (existingIndex >= 0) {
      // Update existing entry with new timestamp and selected result
      history[existingIndex] = {
        ...history[existingIndex],
        ...entry,
        timestamp: Date.now()
      };
      console.log('  ✅ Updated existing entry');
    } else {
      // Add new entry at the beginning
      history.unshift({
        ...entry,
        timestamp: Date.now()
      });
      console.log('  ✅ Added new entry');
    }

    // Trim to max size
    const trimmedHistory = history.slice(0, MAX_HISTORY);

    // Sort by timestamp descending (most recent first)
    trimmedHistory.sort((a, b) => b.timestamp - a.timestamp);

    store.set('search_history', trimmedHistory);
    console.log(`  ✅ Saved ${trimmedHistory.length} history entries`);
    return { success: true };
  } catch (error) {
    console.error('  ❌ Save failed:', error.message);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('search-history-clear', async (event, entryQuery) => {
  console.log('=== Clear Search History ===');
  console.log('  Entry query:', entryQuery || 'ALL');

  try {
    if (entryQuery) {
      // Clear single entry
      const history = store.get('search_history') || [];
      const filtered = history.filter(h =>
        h.query?.toLowerCase() !== entryQuery.toLowerCase()
      );
      store.set('search_history', filtered);
      console.log(`  ✅ Removed entry, ${filtered.length} remaining`);
    } else {
      // Clear all
      store.set('search_history', []);
      console.log('  ✅ Cleared all history');
    }
    return { success: true };
  } catch (error) {
    console.error('  ❌ Clear failed:', error.message);
    return { success: false, error: error.message };
  }
});

// Browser extension IPC handlers (native messaging via IPC socket)
ipcMain.handle('extension-send-command', (event, command) => {
  console.log('=== Send Extension Command ===');
  console.log('  Command:', command.type, command.action || '');

  if (extensionSocket && !extensionSocket.destroyed) {
    sendToExtensionSocket(command);
    return { success: true };
  }

  console.log('  ❌ No extension connected');
  return { success: false, error: 'No extension connected' };
});

ipcMain.handle('extension-get-status', () => {
  return {
    connected: extensionSocket !== null && !extensionSocket.destroyed
  };
});

// Embed player IPC handlers
ipcMain.handle('embed-response', (event, { requestId, data }) => {
  const pending = pendingEmbedRequests.get(requestId);
  if (pending) {
    pendingEmbedRequests.delete(requestId);
    pending.resolve(data);
  }
});

ipcMain.handle('embed-broadcast', (event, { eventType, data }) => {
  broadcastToEmbeds(eventType, data);
});

// MCP server IPC handler - receives tool call and state query results from renderer
ipcMain.handle('mcp-response', (event, { requestId, data }) => {
  handleRendererResponse(requestId, data);
});

// MCP server info — expose path for Claude Desktop config UI.
//
// Returns the user-data extracted copy (parachord#866). The asarUnpacked
// path inside `__dirname` would also work on Mac/Windows, but it's
// unstable on Linux AppImage (the /tmp/.mount_<RANDOM>/ FUSE mount
// regenerates per launch). Uniform userData path across platforms keeps
// the code simple and the on-disk location predictable for users.
//
// Falls back to the __dirname-derived path if the userData copy is
// missing for any reason (extraction errored at startup) so the IPC
// still returns something usable.
ipcMain.handle('mcp-get-info', () => {
  const stableStdioPath = path.join(app.getPath('userData'), 'mcp-stdio.js');
  let stdioPath = stableStdioPath;
  if (!fs.existsSync(stableStdioPath)) {
    const fallbackBase = app.isPackaged ? __dirname.replace('app.asar', 'app.asar.unpacked') : __dirname;
    stdioPath = path.join(fallbackBase, 'mcp-stdio.js');
    console.warn(`[MCP] Stable stdio path missing, falling back to ${stdioPath}`);
  }
  return {
    stdioPath,
    port: 9421
  };
});

// Local Files IPC surface — the handlers live in
// main-process/ipc/local-files.js (dependency-injected, unit-tested there).
const { registerLocalFilesIpc } = require('./main-process/ipc/local-files');
registerLocalFilesIpc({
  ipcMain,
  dialog,
  getMainWindow: () => mainWindow,
  waitForLocalFilesService,
  safeSendToRenderer,
});
// Atomic collection.json writer (parachord#795). Plain writeFile to an
// existing path will leave a truncated file if the process crashes / is
// force-quit / runs out of disk mid-write, and JSON.parse fails on the
// next launch with "Unterminated string in JSON at position N". The
// load path silently falls back to an empty collection, which means
// anything reading collection.json between corruption and the next
// save sees empty data — track scrobbling, background resolution, etc.
// all operate on the empty state until the next sync rewrites it.
//
// main-process/collection-file.js writes it (tmp + rename) and runs every
// write one at a time (#1814). All collection.json writes in main.js go
// through it:
//   - collection:save IPC handler (saveCollectionWithBackups: .bak rotation
//     and the write as one queued step)
//   - finalizeCancelled and the end-of-sync save inside sync:start
//     (updateCollectionFile: the sync's changes applied to the file as it is
//     then, #1816)
//   - the id migration below
const { writeCollectionAtomic, saveCollectionWithBackups, updateCollectionFile } = require('./main-process/collection-file');

// The collection id migration (#1401). Collection ids used to drop every
// non-Latin character, so all-Cyrillic or all-CJK names collapsed (a second
// such album couldn't be saved). The id formula now folds them
// (sync-engine/collection-id.js); this moves stored rows, and the love marks
// keyed by them, to the new ids, once. It runs at startup before the window
// opens, so the renderer never reads a half-migrated collection, and keeps a
// copy of the file it rewrote (collection.json.pre-id-v2.bak). Only ids the
// old formula had broken change, so most profiles rewrite nothing. A file it
// can't read or parse is left alone and the migration tries again next launch.
const { COLLECTION_ID_VERSION } = require('./sync-engine/collection-id');
const { migrateCollectionIds } = require('./sync-engine/collection-id-migration');
async function runCollectionIdMigration() {
  try {
    if ((store.get('collection_id_version') || 1) >= COLLECTION_ID_VERSION) return;
    const fsPromises = require('fs').promises;
    const collectionPath = path.join(app.getPath('userData'), 'collection.json');
    let collection = null;
    try {
      collection = JSON.parse(await fsPromises.readFile(collectionPath, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') {
        console.warn('[CollectionIds] collection.json unreadable, migration retries next launch:', error.message);
        return;
      }
    }
    if (collection) {
      const lovePushedKeys = store.get('love_pushed_keys') || {};
      const result = migrateCollectionIds(collection, lovePushedKeys);
      const { tracks, albums, artists, loveKeysMoved, loveKeysDropped } = result.changed;
      if (tracks || albums || artists) {
        await fsPromises.copyFile(collectionPath, `${collectionPath}.pre-id-v2.bak`).catch(() => {});
        await writeCollectionAtomic(collectionPath, result.collection);
        if (result.lovePushedKeys !== lovePushedKeys) store.set('love_pushed_keys', result.lovePushedKeys);
      }
      console.log(`[CollectionIds] v${COLLECTION_ID_VERSION}: ${tracks} tracks, ${albums} albums, ${artists} artists moved to new ids; love marks ${loveKeysMoved} moved, ${loveKeysDropped} dropped`);
    }
    store.set('collection_id_version', COLLECTION_ID_VERSION);
  } catch (error) {
    console.error('[CollectionIds] migration failed, retries next launch:', error);
  }
}

// Collection handlers - store in userData directory for persistence across app updates
ipcMain.handle('collection:load', async () => {
  console.log('=== Load Collection ===');
  const fsPromises = require('fs').promises;

  const collectionPath = path.join(app.getPath('userData'), 'collection.json');
  console.log('  Collection path:', collectionPath);

  try {
    const content = await fsPromises.readFile(collectionPath, 'utf8');
    const data = JSON.parse(content);
    console.log(`✅ Loaded collection: ${data.tracks?.length || 0} tracks, ${data.albums?.length || 0} albums, ${data.artists?.length || 0} artists`);
    return data;
  } catch (error) {
    if (error.code === 'ENOENT') {
      console.log('  No collection file found, returning empty collection');
      return { tracks: [], albums: [], artists: [] };
    }
    console.error('  ❌ Load failed:', error.message);
    return { tracks: [], albums: [], artists: [] };
  }
});

ipcMain.handle('collection:save', async (event, collection) => {
  if (isRestoreWritesPaused()) return { success: false, error: 'restore_in_progress' };
  console.log('=== Save Collection ===');
  try {
    const collectionPath = path.join(app.getPath('userData'), 'collection.json');
    // Backup-before-write (#758, three deep) and the write, queued behind any
    // write still running (main-process/collection-file.js).
    await saveCollectionWithBackups(collectionPath, collection);
    console.log(`✅ Saved collection: ${collection.tracks?.length || 0} tracks, ${collection.albums?.length || 0} albums, ${collection.artists?.length || 0} artists`);
    return { success: true };
  } catch (error) {
    console.error('  ❌ Save failed:', error.message);
    return { success: false, error: error.message };
  }
});

// Resolver sync settings
ipcMain.handle('sync-settings:load', async () => {
  try {
    return store.get('resolver_sync_settings') || {};
  } catch (error) {
    console.error('  ❌ Load sync settings failed:', error.message);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('sync-settings:save', async (event, settings) => {
  if (isRestoreWritesPaused()) return { success: false, error: 'restore_in_progress' };
  try {
    store.set('resolver_sync_settings', settings);
    return { success: true };
  } catch (error) {
    console.error('  ❌ Save sync settings failed:', error.message);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('sync-settings:get-provider', async (event, providerId) => {
  try {
    const settings = store.get('resolver_sync_settings') || {};
    return settings[providerId] || null;
  } catch (error) {
    console.error('  ❌ Get provider sync settings failed:', error.message);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('sync-settings:set-provider', async (event, providerId, providerSettings) => {
  if (isRestoreWritesPaused()) return { success: false, error: 'restore_in_progress' };
  try {
    const settings = store.get('resolver_sync_settings') || {};
    settings[providerId] = providerSettings;
    store.set('resolver_sync_settings', settings);

    // Re-SELECTING a playlist in the sync wizard is an unambiguous "sync this
    // again" — so clear it from the suppression list (which the import filter
    // also checks). Without this there is NO UI path to undo a suppression: a
    // playlist deleted with "Stop syncing" stays hidden forever even after the
    // user re-ticks it. (parachord#911 — surfaced by "deleted LB playlist won't
    // come back".)
    const selectedIds = Array.isArray(providerSettings && providerSettings.selectedPlaylistIds)
      ? providerSettings.selectedPlaylistIds
      : null;
    if (selectedIds && selectedIds.length) {
      const suppressed = store.get('suppressed_sync_playlists') || {};
      const list = Array.isArray(suppressed[providerId]) ? suppressed[providerId] : [];
      const selectedSet = new Set(selectedIds);
      const pruned = list.filter(id => !selectedSet.has(id));
      if (pruned.length !== list.length) {
        suppressed[providerId] = pruned;
        store.set('suppressed_sync_playlists', suppressed);
        console.log(`[Sync] Un-suppressed ${list.length - pruned.length} re-selected ${providerId} playlist(s)`);
      }
    }
    return { success: true };
  } catch (error) {
    console.error('  ❌ Set provider sync settings failed:', error.message);
    return { success: false, error: error.message };
  }
});

// =============================================================================
// RESOLVER LIBRARY SYNC
// =============================================================================

const SyncEngine = require('./sync-engine');

// Inbound sync engine — the active-syncs map and the sync:get-providers /
// sync:check-auth / sync:start / sync:cancel IPC live in
// main-process/ipc/sync-start.js (dependency-injected, unit-tested there).
const { registerSyncStartIpc } = require('./main-process/ipc/sync-start');
registerSyncStartIpc({
  ipcMain,
  SyncEngine,
  store,
  app,
  ensureValidSpotifyToken,
  getGeneratedMusicKitToken: async () => {
    if (!generatedMusicKitToken) {
      await musicKitTokenReady;
    }
    return generatedMusicKitToken;
  },
  updateCollectionFile,
  getSyncLinks,
  setSyncLink,
  legacyPlaylistSyncEnabled,
  getChannelOverride,
  isWritesPaused: isRestoreWritesPaused,
});

// Remaining sync IPC (playlists + library writes) — the handlers live in
// main-process/ipc/sync-playlists.js (dependency-injected, unit-tested there).
const { registerSyncPlaylistsIpc } = require('./main-process/ipc/sync-playlists');
registerSyncPlaylistsIpc({
  ipcMain,
  SyncEngine,
  store,
  ensureValidSpotifyToken,
  awaitGeneratedMusicKitToken: async () => {
    if (!generatedMusicKitToken) {
      await musicKitTokenReady;
    }
    return generatedMusicKitToken;
  },
  readGeneratedMusicKitToken: () => generatedMusicKitToken,
  lbHydrationOpts,
  getChannelOverride,
  legacyPlaylistSyncEnabled,
  relinkOrphansFor,
  removePlaylistSyncState,
  buildAppleMusicRefreshCb,
  deleteRemotePlaylistBestEffort,
  achordion: { buildLocalPlaylistMirrorContext, pushPlaylistLinksToAchordion },
  syncLinks,
  isWritesPaused: isRestoreWritesPaused,
});

// Create/link gateway + track resolution — the sync:create-playlist and
// sync:resolve-tracks handlers live in main-process/ipc/sync-create.js
// (dependency-injected, unit-tested there). Token resolution stays here with
// the provider token clusters (spotify refresh, MusicKit dev+user, LB token).
const { registerSyncCreateIpc } = require('./main-process/ipc/sync-create');
registerSyncCreateIpc({
  ipcMain,
  SyncEngine,
  getLocalPlaylist: (id) => store.getPlaylist(id),
  getLocalPlaylists: () => store.get('local_playlists') || [],
  getSuppressedPlaylists: () => store.get('suppressed_sync_playlists') || {},
  legacyPlaylistSyncEnabled,
  getChannelOverride,
  resolveProviderToken: async (providerId) => {
    const auth = { token: null, refreshTokenCb: null };
    if (providerId === 'spotify') {
      auth.token = await ensureValidSpotifyToken();
      auth.refreshTokenCb = async () => {
        const newToken = await ensureValidSpotifyToken(true);
        if (newToken) auth.token = newToken;
        return newToken;
      };
    } else if (providerId === 'applemusic') {
      if (!generatedMusicKitToken) {
        await musicKitTokenReady;
      }
      const developerToken = generatedMusicKitToken || process.env.MUSICKIT_DEVELOPER_TOKEN || store.get('applemusic_developer_token');
      const userToken = store.get('applemusic_user_token');
      if (developerToken && userToken) {
        auth.token = JSON.stringify({ developerToken, userToken });
      }
    } else if (providerId === 'listenbrainz') {
      const cfg = store.get('scrobbler-config-listenbrainz') || {};
      auth.token = cfg.userToken || null;
    }
    return auth;
  },
  lbHydrationOpts,
  achordion: { buildLocalPlaylistMirrorContext, pushPlaylistLinksToAchordion },
  syncLinks,
  isWritesPaused: isRestoreWritesPaused,
});
// ==============================================
// MusicKit (Apple Music) Native Bridge Handlers
// ==============================================

// Cookie-harvesting Apple Music auth window (parachord#834).
//
// Background: Apple's MusicKit JS uses a popup → parent handshake that depends
// on cookies set on *.music.apple.com inside the popup remaining visible to
// the parent window. Under Electron, those cookies are partitioned away from
// any parent that isn't ALSO on a music.apple.com top-level — including our
// `parachord://app` origin. The flag fix we shipped (storage partitioning
// disabled) gets us part of the way; Electron's separate third-party-cookie
// block, which has no public API, gates the rest. So MusicKit's own popup
// flow doesn't reach a working auth state on Linux or Windows.
//
// Cider and Sidra both solve this by NOT using MusicKit's popup. Instead they
// open a dedicated BrowserWindow at https://beta.music.apple.com/, let the
// user sign in directly on Apple's real origin (where cookies set normally),
// then harvest the auth cookies via Electron's main-process cookie API and
// inject them into the main window as `music.ampwebplay.*` localStorage keys.
// MusicKit JS reads those keys on init, so the next reload of the main window
// starts up already-authorized. This handler is our mirror of that flow.
//
// Cookies harvested (Cider's list, byte-identical):
//   itspod, pltvcid, pldfltcid, itua, media-user-token, acn1, dslang
//
// `media-user-token` is the actual carrier; the others are auth-supporting
// (rotation, region, fraud-protection). Renderer-side: `recv-cookies` IPC
// writes them all to localStorage with the `music.ampwebplay.<name>` prefix
// MusicKit JS expects, then triggers a reload so MusicKit picks them up.
//
// All applemusic:* IPC handlers below this comment are part of this flow.

// Safari user-agent — apple.com rejects Electron's default UA on sign-in,
// flagging the request as an automated bot. Setting a real Safari UA on the
// auth window's webContents makes the sign-in form actually render. We use a
// recent Safari/Mac UA regardless of the host platform (the goal is to look
// like a real browser to apple.com, not to match the host OS).
const APPLE_AUTH_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 13_3_1) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.4 Safari/605.1.15';

// Cookie list to harvest, in the exact order Cider uses. The renderer-side
// MusicKit JS gates on `music.ampwebplay.media-user-token`, but writing all
// seven matches Cider's known-working configuration.
const APPLE_AUTH_COOKIE_NAMES = [
  'itspod', 'pltvcid', 'pldfltcid', 'itua', 'media-user-token', 'acn1', 'dslang'
];

let appleAuthWindow = null;

const { clearAppleSignIn } = require('./main-process/apple-sign-in-reset');

// Sign out (and a saved token Apple refused) clears Apple's sign-in from the
// shared session too, or the next Sign in quietly takes the same account back.
ipcMain.handle('applemusic:clear-sign-in', async () => {
  const result = await clearAppleSignIn(session.defaultSession);
  console.log(`[AppleMusic] Cleared the Apple sign-in (${result.cookies} cookies)`);
  return { success: true };
});

ipcMain.handle('applemusic:open-auth-window', async () => {
  // Coalesce repeat clicks while a window is already open.
  if (appleAuthWindow && !appleAuthWindow.isDestroyed()) {
    appleAuthWindow.focus();
    return { success: true, alreadyOpen: true };
  }

  // Start from a signed-out Apple: the window's sign-in check would otherwise
  // take the last sign-in's cookie the moment it loads and close, so a token
  // Apple no longer accepts could never be replaced (2026-12). Only Apple's
  // cookies and Apple Music's own origins go; see
  // main-process/apple-sign-in-reset.js.
  const cleared = await clearAppleSignIn(session.defaultSession);
  console.log(`[AppleMusic Auth] Cleared the previous Apple sign-in (${cleared.cookies} cookies)`);

  return new Promise((resolve) => {
    appleAuthWindow = new BrowserWindow({
      width: 500,
      height: 700,
      show: false,  // Gated on `applemusic:auth-window-ready` from the preload.
      titleBarStyle: 'default',
      resizable: false,
      parent: mainWindow,
      modal: false,
      title: 'Sign in to Apple Music',
      webPreferences: {
        // Matches Cider — node + ipcRenderer access in the preload lets us
        // poll MusicKit and IPC back without a contextBridge dance.
        contextIsolation: false,
        nodeIntegration: true,
        sandbox: false,
        webSecurity: true,
        preload: path.join(__dirname, 'preload-am-auth.js')
      }
    });

    // The auth window uses defaultSession (no partition), shared with the
    // main window, so a blanket clearStorageData() would wipe Spotify and
    // every other service. The scoped clear above (Apple's cookies and Apple
    // Music's origins only) runs instead. Without it, a previously signed-in
    // user was auto-completed on the old cookie, which was not harmless: a
    // dead token came straight back and the window closed before anyone
    // could sign in again.

    // Apple rejects Electron's default UA. Safari UA makes sign-in render.
    appleAuthWindow.webContents.setUserAgent(APPLE_AUTH_USER_AGENT);

    // Defense in depth: the auth window has nodeIntegration: true (required so
    // the preload can poll window.MusicKit + ipcRenderer.send back to main).
    // That means a page in this window has full Node access — fine for
    // apple.com (trusted), but we should not allow navigation away from the
    // Apple auth flow. Block any non-apple.com / non-icloud.com navigation,
    // and deny window.open() entirely (popups to Apple's external help pages
    // can open in the user's default browser via shell.openExternal).
    appleAuthWindow.webContents.on('will-navigate', (event, url) => {
      try {
        const host = new URL(url).host.toLowerCase();
        const allowed = host.endsWith('apple.com') || host.endsWith('icloud.com');
        if (!allowed) {
          console.warn('[AppleMusic Auth] Blocking navigation to non-Apple host:', host);
          event.preventDefault();
        }
      } catch (_e) {
        event.preventDefault();
      }
    });
    appleAuthWindow.webContents.setWindowOpenHandler(({ url }) => {
      try {
        if (url.startsWith('http://') || url.startsWith('https://')) {
          shell.openExternal(url).catch(() => {});
        }
      } catch (_e) {}
      return { action: 'deny' };
    });

    // Stash window-scoped state so the IPC handlers below can find their
    // window. Cleared on close. Using a closure rather than module-scope so
    // a second opener never races with a first.
    const windowState = { resolved: false, resolve };

    // Declared upfront (rather than at the setInterval site below) so the
    // cleanup helper can reference it without hitting a TDZ ReferenceError
    // if cleanup somehow runs between IPC registration and the cookie-poll
    // assignment. Practically unreachable today (the auth window's preload
    // can't IPC before loadURL fires) but explicit beats clever.
    let cookiePoll = null;

    // Cleanup helper: remove IPC listeners + close window. Called from
    // either auth-completed (success) OR window close (user cancel).
    const cleanup = () => {
      if (cookiePoll) clearInterval(cookiePoll);
      ipcMain.removeListener('applemusic:auth-completed', handleAuthCompleted);
      ipcMain.removeListener('applemusic:auth-window-ready', handleAuthWindowReady);
      ipcMain.removeListener('applemusic:auth-debug', handleAuthDebug);
      if (appleAuthWindow && !appleAuthWindow.isDestroyed()) {
        appleAuthWindow.close();
      }
      appleAuthWindow = null;
    };

    const handleAuthWindowReady = (event) => {
      // Only honor the ready signal from OUR auth window (other renderers
      // could in theory send the same IPC; gate on sender).
      if (!appleAuthWindow || event.sender !== appleAuthWindow.webContents) return;
      if (!appleAuthWindow.isVisible()) {
        appleAuthWindow.show();
      }
    };

    // Diagnostic relay — preload-am-auth.js sends progress messages so we
    // can debug detection failures on external testers' machines without
    // requiring DevTools (parachord#834 — added after moop250's Arch Linux
    // trace showed the preload was firing but no auth-completed IPC ever
    // arrived). Logs to main's stdout so testers can capture with
    // terminal-launched builds.
    const handleAuthDebug = (event, msg) => {
      if (!appleAuthWindow || event.sender !== appleAuthWindow.webContents) return;
      console.log(`[AppleMusic Auth][preload] ${msg}`);
    };

    const handleAuthCompleted = async (event) => {
      // The cookie-polling fallback synthesizes a minimal event with
      // `sender: appleAuthWindow.webContents` so this check still passes;
      // see the polling block below.
      if (!appleAuthWindow || event.sender !== appleAuthWindow.webContents) return;
      if (windowState.resolved) return;
      windowState.resolved = true;

      try {
        // Harvest cookies from the auth window's session. Cider does this
        // with a bare `.get({})` and filters in JS; we filter by name in the
        // query to skip the rest of the cookie jar (smaller payload).
        const session = appleAuthWindow.webContents.session;
        const harvested = {};
        for (const name of APPLE_AUTH_COOKIE_NAMES) {
          const cookies = await session.cookies.get({ name });
          // Prefer the cookie set on the broadest apple.com domain — there
          // can be multiple entries for the same name across subdomains.
          if (cookies.length > 0) {
            const cookie = cookies.find(c => c.domain === '.apple.com')
              || cookies.find(c => c.domain === '.music.apple.com')
              || cookies[0];
            harvested[`music.ampwebplay.${name}`] = cookie.value;
          }
        }

        // Sanity check: media-user-token is the actual carrier. Without it
        // the auth handshake didn't really complete.
        if (!harvested['music.ampwebplay.media-user-token']) {
          console.warn('[AppleMusic Auth] auth-completed fired but media-user-token cookie missing');
          cleanup();
          resolve({ success: false, error: 'No user token cookie found after auth' });
          return;
        }

        // Push the harvested cookies to the main window's renderer. The
        // renderer writes them to localStorage and reloads — MusicKit JS
        // reads `music.ampwebplay.*` on init, so the next boot starts
        // already-authorized.
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('applemusic:recv-cookies', harvested);
        }

        cleanup();
        resolve({ success: true });
      } catch (error) {
        console.error('[AppleMusic Auth] Harvest failed:', error);
        cleanup();
        resolve({ success: false, error: error.message });
      }
    };

    ipcMain.on('applemusic:auth-window-ready', handleAuthWindowReady);
    ipcMain.on('applemusic:auth-completed', handleAuthCompleted);
    ipcMain.on('applemusic:auth-debug', handleAuthDebug);

    // Cookie-polling fallback (parachord#834).
    //
    // The preload-side detection depends on MusicKit JS being present on
    // beta.music.apple.com, on the `MusicKit.Events.authorizationStatusDidChange`
    // constant existing under the expected name, AND on `instance.isAuthorized`
    // being readable in our preload's context. Any of those can fail
    // silently — moop250's Arch Linux trace was the first hint, the
    // post-auth navigation hypothesis was the second. Rather than rely on a
    // single detection path, also poll the auth window's cookie jar every
    // 2s. The moment `media-user-token` appears, treat as auth-completed
    // regardless of whether the preload event fired. This is more robust
    // than the MusicKit-JS event because the cookie IS the actual auth
    // carrier — Apple sets it BECAUSE the handshake succeeded, so its
    // presence is direct evidence.
    //
    // Cheap: one cookies.get() every 2s while the auth window is open.
    // Self-terminates on resolve (cleanup() calls clearInterval) or on
    // window close. Both handlers gate on `windowState.resolved` so the
    // preload event and the poll racing each other can't double-fire.
    cookiePoll = setInterval(async () => {
      if (!appleAuthWindow || appleAuthWindow.isDestroyed() || windowState.resolved) {
        clearInterval(cookiePoll);
        return;
      }
      try {
        const cookies = await appleAuthWindow.webContents.session.cookies.get({ name: 'media-user-token' });
        if (cookies.length > 0) {
          console.log('[AppleMusic Auth][poll] media-user-token cookie detected — treating as auth-completed');
          clearInterval(cookiePoll);
          // Synthesize a minimal event so handleAuthCompleted's sender
          // check passes. We're calling it directly (in-process), not via
          // IPC, so no listener-registration concerns.
          handleAuthCompleted({ sender: appleAuthWindow.webContents });
        }
      } catch (_e) {
        // Swallow — next tick will retry.
      }
    }, 2000);

    // User closed the window before completing auth — resolve as cancel.
    appleAuthWindow.on('closed', () => {
      if (!windowState.resolved) {
        windowState.resolved = true;
        if (cookiePoll) clearInterval(cookiePoll);
        ipcMain.removeListener('applemusic:auth-completed', handleAuthCompleted);
        ipcMain.removeListener('applemusic:auth-window-ready', handleAuthWindowReady);
        ipcMain.removeListener('applemusic:auth-debug', handleAuthDebug);
        appleAuthWindow = null;
        resolve({ success: false, cancelled: true });
      }
    });

    appleAuthWindow.loadURL('https://beta.music.apple.com/').catch((err) => {
      console.error('[AppleMusic Auth] Failed to load beta.music.apple.com:', err);
      cleanup();
      resolve({ success: false, error: 'Failed to open Apple Music sign-in page' });
    });
  });
});

// MusicKit IPC surface — the thin bridge delegations live in
// main-process/ipc/musickit.js (musickit:token-status stays here with the
// token-generation cluster it diagnoses).
const { registerMusicKitIpc } = require('./main-process/ipc/musickit');
registerMusicKitIpc({
  ipcMain,
  getMusicKitBridge,
  getDeveloperToken: async () => {
    // MusicKit developer token: generated-from-.p8 > env > user-configured.
    // Await generation so the renderer does not race ahead and get null.
    if (!generatedMusicKitToken) {
      await musicKitTokenReady;
    }
    return generatedMusicKitToken || process.env.MUSICKIT_DEVELOPER_TOKEN || store.get('applemusic_developer_token');
  },
});
// Ollama process management
let ollamaProcess = null;

ipcMain.handle('ollama:start', async () => {
  // Check if already running
  if (ollamaProcess && !ollamaProcess.killed) {
    return { success: true, message: 'Ollama is already running' };
  }

  try {
    // First check if ollama is available
    const { spawn, execSync } = require('child_process');

    // Try to find ollama executable
    let ollamaPath = 'ollama';
    try {
      if (process.platform === 'win32') {
        execSync('where ollama', { stdio: 'ignore' });
      } else {
        execSync('which ollama', { stdio: 'ignore' });
      }
    } catch (e) {
      return {
        success: false,
        error: 'Ollama is not installed. Please install it from https://ollama.ai'
      };
    }

    // Try to connect first - maybe it's already running
    try {
      const response = await fetch('http://localhost:11434/api/tags', {
        signal: AbortSignal.timeout(2000)
      });
      if (response.ok) {
        return { success: true, message: 'Ollama is already running' };
      }
    } catch (e) {
      // Not running, proceed to start it
    }

    // Start ollama serve in background
    ollamaProcess = spawn(ollamaPath, ['serve'], {
      detached: true,
      stdio: 'ignore',
      shell: process.platform === 'win32'
    });

    ollamaProcess.unref();

    // Wait a bit for it to start
    await new Promise(resolve => setTimeout(resolve, 2000));

    // Verify it started
    try {
      const response = await fetch('http://localhost:11434/api/tags', {
        signal: AbortSignal.timeout(3000)
      });
      if (response.ok) {
        return { success: true, message: 'Ollama started successfully' };
      }
    } catch (e) {
      return {
        success: false,
        error: 'Ollama started but is not responding. Please try again.'
      };
    }

    return { success: true, message: 'Ollama started' };
  } catch (error) {
    return { success: false, error: error.message || 'Failed to start Ollama' };
  }
});

ipcMain.handle('ollama:check', async () => {
  try {
    const response = await fetch('http://localhost:11434/api/tags', {
      signal: AbortSignal.timeout(2000)
    });
    if (response.ok) {
      const data = await response.json();
      return {
        running: true,
        models: (data.models || []).map(m => m.name)
      };
    }
    return { running: false };
  } catch (e) {
    return { running: false };
  }
});

// Stop MusicKit helper and system volume monitor on app quit
app.on('will-quit', () => {
  if (trayController) trayController.destroy();
  systemVolumeMonitor.stop();
  // Clear the Discord activity and close the socket so a presence does not
  // outlive the process that set it.
  disposeDiscordPresence();
  const bridge = getMusicKitBridge();
  bridge.stop();

  // Clean up Ollama process if we started it
  if (ollamaProcess && !ollamaProcess.killed) {
    try {
      ollamaProcess.kill();
    } catch (e) {
      // Ignore errors during cleanup
    }
  }
});