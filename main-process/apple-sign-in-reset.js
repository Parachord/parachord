/**
 * Clear Apple's sign-in from an Electron session, and nothing else.
 *
 * Apple Music's sign-in window (`applemusic:open-auth-window` in main.js)
 * signs in on the default session, which every other service's cookies share,
 * so a blanket clearStorageData() is out. But a saved Apple sign-in in it
 * made every Sign in "finish" the moment the window loaded: the window's
 * cookie check found the old media-user-token, and beta.music.apple.com's own
 * saved sign-in reported authorized, so the window took the old token,
 * reloaded the app and closed. With that token dead, or with no developer
 * token, the app came back signed out, and nothing reached Apple's sign-in
 * form (2026-12).
 *
 * So before the window opens, on Sign out, and when Apple refuses the saved
 * token, this removes:
 *   - every cookie on apple.com or a subdomain (the media-user-token and its
 *     companions, and the Apple Account session on idmsa.apple.com, so a
 *     Sign out really signs out and another account can sign in);
 *   - the saved state (local storage, IndexedDB, service workers, cache) of
 *     the two Apple Music web origins, where Apple's own player keeps its
 *     copy of the token.
 *
 * The renderer's own copies (musickit_user_token and the music.* slots in the
 * app's local storage) are the renderer's to clear; this never touches them.
 */

const APPLE_MUSIC_ORIGINS = ['https://beta.music.apple.com', 'https://music.apple.com'];
const ORIGIN_STORAGES = ['localstorage', 'indexdb', 'serviceworkers', 'cachestorage'];

function isAppleCookieDomain(domain) {
  if (typeof domain !== 'string' || !domain) return false;
  const host = domain.replace(/^\./, '').toLowerCase();
  return host === 'apple.com' || host.endsWith('.apple.com');
}

async function clearAppleSignIn(session) {
  if (!session) return { cookies: 0 };
  let removed = 0;

  let cookies = [];
  try {
    cookies = await session.cookies.get({});
  } catch (err) {
    console.warn('[AppleMusic] Could not list cookies to clear the Apple sign-in:', err && err.message);
  }
  for (const cookie of cookies) {
    if (!isAppleCookieDomain(cookie.domain)) continue;
    const host = cookie.domain.replace(/^\./, '');
    const url = `https://${host}${cookie.path || '/'}`;
    try {
      await session.cookies.remove(url, cookie.name);
      removed++;
    } catch (err) {
      console.warn(`[AppleMusic] Could not remove Apple cookie ${cookie.name}:`, err && err.message);
    }
  }

  for (const origin of APPLE_MUSIC_ORIGINS) {
    try {
      await session.clearStorageData({ origin, storages: ORIGIN_STORAGES });
    } catch (err) {
      console.warn(`[AppleMusic] Could not clear ${origin}:`, err && err.message);
    }
  }

  return { cookies: removed };
}

module.exports = { clearAppleSignIn, isAppleCookieDomain, APPLE_MUSIC_ORIGINS };
