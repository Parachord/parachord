/**
 * Apple Music's sign-in window shares the app's cookie store, and a saved
 * Apple sign-in in it made every Sign in "finish" at once: the window found
 * the old media-user-token cookie (or beta.music.apple.com's own saved
 * sign-in said it was authorized), took it, reloaded the app and closed. A
 * token Apple no longer accepts, or a source run with no developer token,
 * then left the app signed out, and no click could reach Apple's sign-in
 * form. Sign out didn't clear the cookie either, so the next Sign in quietly
 * took the same account back.
 *
 * clearAppleSignIn removes only Apple's: cookies on apple.com and its
 * subdomains, and the saved state of the two Apple Music web origins. Spotify
 * and every other service's cookies in the shared store stay.
 */
const { clearAppleSignIn, isAppleCookieDomain, APPLE_MUSIC_ORIGINS } = require('../../main-process/apple-sign-in-reset');

function fakeSession(cookies, { failRemove = () => false } = {}) {
  const removed = [];
  const cleared = [];
  return {
    removed,
    cleared,
    cookies: {
      get: jest.fn(async () => cookies),
      remove: jest.fn(async (url, name) => {
        if (failRemove(url, name)) throw new Error('remove failed');
        removed.push(`${url} ${name}`);
      }),
    },
    clearStorageData: jest.fn(async (opts) => { cleared.push(opts); }),
  };
}

describe('isAppleCookieDomain', () => {
  test.each([
    ['.apple.com', true],
    ['apple.com', true],
    ['.music.apple.com', true],
    ['beta.music.apple.com', true],
    ['idmsa.apple.com', true],
    ['.spotify.com', false],
    ['notapple.com', false],
    ['apple.com.evil.example', false],
    ['', false],
    [undefined, false],
  ])('%s → %s', (domain, expected) => {
    expect(isAppleCookieDomain(domain)).toBe(expected);
  });
});

describe('clearAppleSignIn', () => {
  test('removes every Apple cookie and keeps the rest', async () => {
    const session = fakeSession([
      { name: 'media-user-token', domain: '.apple.com', path: '/', secure: true },
      { name: 'itua', domain: '.music.apple.com', path: '/', secure: true },
      { name: 'myacinfo', domain: 'idmsa.apple.com', path: '/appleauth', secure: true },
      { name: 'sp_dc', domain: '.spotify.com', path: '/', secure: true },
      { name: 'x', domain: 'notapple.com', path: '/', secure: false },
    ]);
    const result = await clearAppleSignIn(session);
    expect(session.removed).toEqual([
      'https://apple.com/ media-user-token',
      'https://music.apple.com/ itua',
      'https://idmsa.apple.com/appleauth myacinfo',
    ]);
    expect(result.cookies).toBe(3);
  });

  test('clears the saved state of the Apple Music web origins, and only theirs', async () => {
    const session = fakeSession([]);
    await clearAppleSignIn(session);
    expect(APPLE_MUSIC_ORIGINS).toEqual(['https://beta.music.apple.com', 'https://music.apple.com']);
    expect(session.cleared.map((o) => o.origin)).toEqual(APPLE_MUSIC_ORIGINS);
    for (const opts of session.cleared) {
      expect(opts.storages).toEqual(expect.arrayContaining(['localstorage', 'indexdb']));
      expect(opts.storages).not.toContain('cookies');
    }
  });

  test('one cookie that won\'t go doesn\'t stop the others', async () => {
    const session = fakeSession([
      { name: 'a', domain: '.apple.com', path: '/' },
      { name: 'b', domain: '.apple.com', path: '/' },
    ], { failRemove: (_url, name) => name === 'a' });
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await clearAppleSignIn(session);
    expect(session.removed).toEqual(['https://apple.com/ b']);
    expect(result.cookies).toBe(1);
    expect(session.cleared).toHaveLength(2);
    console.warn.mockRestore();
  });

  test('a store that refuses to list its cookies still clears the origins', async () => {
    const session = fakeSession([]);
    session.cookies.get = jest.fn(async () => { throw new Error('no'); });
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await clearAppleSignIn(session);
    expect(result.cookies).toBe(0);
    expect(session.cleared).toHaveLength(2);
    console.warn.mockRestore();
  });

  test('no session is a no-op, not a crash', async () => {
    await expect(clearAppleSignIn(null)).resolves.toEqual({ cookies: 0 });
  });
});
