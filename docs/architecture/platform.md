# Platform: Widevine (castlabs ECS) and the local server port

> Moved verbatim out of `CLAUDE.md` on 2026-10-22 so the always-loaded guide stays short; `CLAUDE.md` indexes this file. Line references such as `app.js L####` date from when each passage was written and have drifted: search for the named function instead. Cross-references to other sections point at sibling files in `docs/architecture/`.

## Widevine / castlabs Electron (ECS)

Parachord is built on [castlabs Electron for Content Security](https://github.com/castlabs/electron-releases), not stock Electron (`package.json` `devDependencies.electron` is a GitHub URL with a `+wvcus` tag; electron-builder downloads the matching binary via `build.electronDownload.mirror`). **Stock Electron has no Widevine at all.** The old `--widevine-cdm-path` block in main.js that tried to borrow a browser's CDM did nothing (the switch no longer exists in Electron), which is why Apple Music through MusicKit JS on Windows/Linux only ever played 30-second previews (parachord#882). Tracking issue with the spike results: parachord#988; landed in #989, shipped in v0.9.8.

- **Startup:** `waitForWidevine()` (main.js, called first thing in the `app.whenReady` handler) awaits `components.whenReady()` with a 10s cap, then the rest of startup runs in the old order. It's a no-op on stock Electron (`components` undefined). Don't move window creation ahead of it: a page already open may not pick up a CDM that finishes installing later.
- **VMP signing is what makes production licence servers accept the build.** castlabs' prebuilt binaries are signed for development only: Widevine's test servers and the Amazon Music web player accept that, Apple's licence server refuses it (`MEDIA_LICENSE`). `scripts/vmp-sign.js` production-signs via `python -m castlabs_evs.vmp sign-pkg --streaming`. **Order is platform-specific and load-bearing:** macOS before Apple code signing (`scripts/after-pack.js`), Windows after Authenticode (`scripts/after-sign.js`, which then hands off to `scripts/notarize.js`). Linux has no VMP. Verified on v0.9.8: app, zip and DMG notarize, staple and pass Gatekeeper with the VMP `.sig` in place.
- **EVS account:** free, named `parachord`. CI logs in every run from `EVS_ACCOUNT_NAME` / `EVS_PASSWD` (tokens expire monthly). `EVS_REQUIRED=1` is set on release tags so a tag can't ship with the dev signature; other builds (including fork PRs with no secrets) warn and keep it. Locally, `python3 -m castlabs_evs.account reauth` once, then `EVS_PYTHON=<python with castlabs-evs>` for the hooks.
- **What Widevine does and doesn't give us:** Amazon's web player can stream its lossless tier once the build has a **production** VMP signature. A development signature is not enough: `POST /NA/api/dmls/` returns 400 `DrmLicenseDeniedException` / `UNTRUSTED_DEVICE_CERTIFICATE` / `DEVELOPMENT_CERTIFICATE_NOT_ALLOWED` (verified 2026-10 against hornet 1.181). Apple via MusicKit JS stays at 256 kbps AAC (no lossless on Apple's web stack, no ALAC in Chromium) and also refuses the development signature. macOS Apple Music uses the native MusicKit helper, not Widevine. See castlabs' [VMP Lab](https://castlabs.github.io/wv-vmp-lab/) for a build's status.
- **Version tracking:** castlabs tags follow stock Electron (`v44.5.1+wvcus`). Their supported majors are the three latest (44/43/42 as of 2026-10); 44 is the newest of them, fully in the support window. Bump together with the electron-builder upgrade, and run `npx electron-builder install-app-deps` after changing it so `better-sqlite3` is rebuilt.

## Local server port (OAuth callbacks + `/protocol` bridge)

One loopback Express server (`startAuthServer`, main.js) serves the Spotify (`/callback`) and SoundCloud (`/callback/soundcloud`) OAuth redirects AND the `parachord://` HTTP bridge (`/protocol`, used by Raycast and curl). Its port is a user setting since parachord#958: Settings → General → Local Server Port, stored as `oauth_callback_port`, resolved once at startup as stored → `AUTH_SERVER_PORT` env → 8888 (`main-process/auth-port.js`, pure + tested; 1024–65535, never 9876, the extension server's port). It applies on the next launch, so **redirect URIs always use the BOUND port** (`authServerState.port`), never a just-saved one, or a sign-in before the restart would go to a port nothing listens on. Spotify's authorize request and token exchange both call `spotifyRedirectUri()` (Spotify rejects the exchange unless the two are byte-identical; `SPOTIFY_REDIRECT_URI` is a dev override that wins verbatim and is warned about when its port differs). Don't hardcode `8888` anywhere a redirect URI or the bridge URL is built: `tests/main-process/auth-port.test.js` fails on one in main.js or the renderer. The port is user-chosen, never auto-picked, because providers match the redirect URI exactly, port included: an unregistered port fails sign-in with no visible cause. SoundCloud has no loopback-port exception and Parachord's bundled SoundCloud app is registered at :8888, so on another port `soundcloud-auth` refuses up front with an explanation unless the user's own SoundCloud credentials are set (`soundCloudSignInAllowed`); token refresh sends no redirect URI and keeps working. A bind failure (EADDRINUSE) used to be silent; it is now kept in `authServerState.error` (the renderer reads it on mount, the failure usually precedes the window) and pushed as `auth-server:error`, and the renderer shows a persistent toast pointing at the setting. Express 5's `app.listen` callback also fires on a bind failure, with the error, so it must ignore that case. IPC: `auth-server:get-status` / `auth-server:set-port` (`main-process/ipc/auth-server.js`; validation errors come back as `message`, because `error` is the bind error). The Raycast extension still assumes 8888 (documented in docs/protocol-schema.md). Design: `docs/plans/2026-07-01-configurable-oauth-callback-port-958.md`.

**The built-in SoundCloud app's redirect stays on 8888.** Parachord on Android and iOS signs in to SoundCloud through `http://127.0.0.1:8888/callback/soundcloud` too: during sign-in the phones listen on 127.0.0.1:8888 and forward the redirect to their own callback ([parachord-mobile#532](https://github.com/Parachord/parachord-mobile/pull/532)). The phones have no port setting, so the built-in app (`FALLBACK_SOUNDCLOUD_CLIENT_ID`) keeps that one registered redirect, and a person's own SoundCloud app registered for it works on desktop and both phones. SoundCloud allows one redirect per app and matches it exactly, so an app registered for a custom desktop port won't sign in on the phones. The SoundCloud settings hint says so (parachord#1280).

**SoundCloud refresh tokens are single-use.** Every refresh returns a new one and kills the old, and the renderer asks for a token each time it builds the SoundCloud resolver config, so an album page asks a dozen times at once. `soundcloud-check-token` goes through `main-process/soundcloud-token.js`: concurrent checks share one in-flight refresh, and an `invalid_grant` reply clears the stored tokens only if the stored refresh token is still the one that was sent. Without both, the losers of a parallel refresh deleted the tokens the winner had just saved, and the user was signed out about once an hour of use. A failed proactive (weekly) refresh keeps returning the still-valid access token.

## Window size (zoom)

Settings › General › Appearance › Size, and View › Actual Size / Zoom In / Zoom Out (⌘0 / ⌘= / ⌘-), set Chromium's zoom factor: 90, 100, 110, 125 or 150% (`main-process/ui-zoom.js`, #1452). It scales text, art, controls and spacing together. It stands in for text-size and density settings: type and spacing tokens across ~1,000 inline pixel values were decided against (2026-11-16).

- **Where it lives.** The main process owns it. It is stored as `ui_zoom` and applied at window creation (`webPreferences.zoomFactor`), so the first paint is at the right size. IPC is `ui-zoom:get` / `:set` / `:step`, and every change is sent back as `ui-zoom-changed`, so Settings shows a change made from the menu. The renderer reaches it as `window.electron.ui`.
- **The window's minimum grows with the zoom.** The layout is built for a window at least 1000×600 points (a 744px content area). Zoom divides the CSS width, so the minimum is 1000×600 times the zoom, capped at the display's work area. A window smaller than the new minimum grows to it. Pages never lay out narrower than at 100%, so the 1000px checks in DESIGN_SYSTEM.md hold at every size.
- **Not the built-in zoom roles.** The menu items are custom, because Electron's `zoomIn` / `zoomOut` / `resetZoom` roles neither persist nor move the minimum size.


## System tray (Linux)

Restricted to Linux (`process.platform === 'linux'`) until Windows can be verified directly (`main-process/tray.js`, `main-process/ipc/tray.js`). On macOS and Windows no tray is created and the setting is hidden.

- **Always visible on Linux:** `createTrayController` creates the tray icon in `whenReady` using `assets/icons/icon48.png` (non-fatal if Tray init fails). Left-click toggles the main window (`hide()` when visible and not minimized; `revealWindow()` otherwise). Right-click shows the current track (with `&` escaped for GTK/SNI), Play/Pause, Next, Previous, Show/Hide Parachord (so desktop environments whose StatusNotifierItem opens the menu on left-click can still toggle the window), and Quit.
- **Transport reuse:** tray playback controls emit on the existing `mpris-control` channel and receive track/play-state updates from `mpris:update-track` / `mpris:update-playback-state`, independent of the `media-key-handling` setting. Menu and tooltip writes are deduped against the last rendered state so track-object churn never flickers an open DBus menu.
- **Close to tray:** Settings › General › System Tray › **Close to tray**, stored as `close_to_tray` (in `ALLOWED_STORE_KEYS`, default off, main process is the single writer via `tray:get-settings` / `tray:set-close-to-tray`; disabled in Settings when `!trayActive`). `mainWindow.on('close')` hides instead of closing only when `shouldHideOnClose` is true (`platform === 'linux'`, `!isQuitting`, `closeToTray`, and `trayController.isActive()`, so a failed tray never traps the window hidden). Explicit quits and restarts (`File › Quit`, Tray › `Quit`, `before-quit`, `window-all-closed`, `will-quit`, `updater-install`, and `relaunchApp`) disarm close-to-tray and destroy the tray before exit; `second-instance`, `parachord://` links, and playlist imports call `revealWindow` so a hidden window comes back.

## New windows from the main window

A `window.open()` or a link that asks for a new window goes through `windowOpenDecision` (`main-process/window-open-policy.js`), the main window's `setWindowOpenHandler`:
- an https page on `apple.com` or `icloud.com`, or one of their subdomains, opens in a small app window. That's MusicKit JS's Apple ID sign-in. The host is compared whole, never searched for as text in the URL;
- any other http(s) URL opens in the user's browser;
- anything else opens nowhere.

This is the same rule as the `shell-open-external` IPC handler: only http(s) leaves the app. Tests: `tests/main-process/window-open-policy.test.js`.

## Logs carry no credentials (#1737)

The main process logs to stdout, which people see when Parachord runs from a terminal and paste into bug reports. **Every log line that prints a URL, or a body or error that can hold one, goes through `redactSecrets`** (`main-process/secret-redaction.js`).

**What it does:**
- **Query values:** it replaces the values of credential query parameters with `REDACTED`: `key`, `api_key`, `apikey`, `access_token`, `refresh_token`, `token`, `t`, `s`, `sk`, `code`, `state`, `client_secret`, `code_verifier` and `X-Plex-Token`. These count after `?` or `&` only, a fragment's `#?…&code=` included, so `artist=` and `format=` are kept.
- **JSON:** it does the same for credential JSON fields: `access_token`, `refresh_token`, `id_token`, `token`, `key`, `api_key`, `session_key`, `client_secret`, `code`, `authToken` and `accessToken`.
- **Free text:** it also replaces `Bearer` tokens and `sk-…` / `AIza…` key literals.
- **Headers:** `isSecretHeader` names the header credentials: `Authorization`, `x-api-key`, `x-goog-api-key`, `api-key`, `Music-User-Token` and `X-Plex-Token`.

**Where it runs:**
- **proxy-fetch:** its request line, a failed answer's body, and its error line. It used to print every request's full URL, Last.fm's `api_key` and `auth.getSession`'s token included.
- **`shell-open-external`'s "Requested URL":** the sign-in links it opens, such as Last.fm's and Libre.fm's `api_key` and `token`, and Plex's PIN `code`.
- **SoundCloud's auth URL.**
- **The protocol handlers:** every incoming `parachord://` link, an OAuth redirect's `code` and `state` included.
- **The extension's URL messages.**
- **The marketplace download URL.**
- **The renderer's diagnostic log:** Settings › About's **Copy Diagnostic Log** (`window.copyDiagnosticLog`, #769) is redacted as it's copied, and `getDiagnosticLog` redacts the lines it returns for the in-app view. Nothing is done per log call, so logging costs nothing extra.

It is a port of mobile's `SecretRedaction` (parachord-mobile#910), with the same lists and its test vectors (`tests/main-process/secret-redaction.test.js`), so change both together. What a caller gets back is never redacted; only the log line is. A new log line that prints a URL uses it too.
