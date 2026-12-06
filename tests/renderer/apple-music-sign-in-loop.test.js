/**
 * Apple Music's sign-in loop on Linux and Windows (2026-12):
 *
 *   1. Sign in opened Apple's window on the app's shared cookie store, found
 *      the last sign-in's cookie, "finished" at once and closed; with that
 *      token dead (or no developer token) the app came back signed out, every
 *      time. Sign out left the cookie too. The window now opens on a store
 *      with Apple's sign-in cleared, and Sign out and a token Apple refused
 *      clear it as well (main-process/apple-sign-in-reset.js).
 *   2. A copy of the app with no MusicKit developer token (a source run)
 *      opened the window anyway, and after the reload nothing could connect,
 *      with no word why. Sign in now says so instead.
 *   3. The plug-in's play() fell back to the track's 30-second preview and
 *      answered true whenever full playback wasn't possible, so the app
 *      counted a preview as the track and never tried another service. It
 *      now answers false, and the engine plays the next source.
 *   4. The plug-in configured MusicKit JS without the saved user token;
 *      configure() now falls back to the app's copy.
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const mainJs = read('main.js');
const preload = read('preload.js');
const app = read('src', 'renderer', 'app.js');
const impl = read('plugins-src', 'applemusic', 'implementation.js');

const slice = (src, from, to) => {
  const start = src.indexOf(from);
  expect(start).toBeGreaterThan(-1);
  const end = src.indexOf(to, start + from.length);
  expect(end).toBeGreaterThan(start);
  return src.slice(start, end);
};

describe('the sign-in window starts with Apple\'s sign-in cleared', () => {
  const handler = slice(mainJs, "ipcMain.handle('applemusic:open-auth-window'", "const { registerMusicKitIpc }");

  test('it clears before the window loads Apple\'s page', () => {
    const clearAt = handler.indexOf('await clearAppleSignIn(');
    const loadAt = handler.indexOf("loadURL('https://beta.music.apple.com/')");
    expect(clearAt).toBeGreaterThan(-1);
    expect(loadAt).toBeGreaterThan(clearAt);
  });

  test('it clears the store the window signs in on (the default session)', () => {
    expect(handler).toContain('await clearAppleSignIn(session.defaultSession)');
    expect(handler).not.toMatch(/partition\s*:/);
  });

  test('main and preload expose a clear for Sign out', () => {
    expect(mainJs).toMatch(/ipcMain\.handle\('applemusic:clear-sign-in'[\s\S]{0,200}clearAppleSignIn\(session\.defaultSession\)/);
    expect(preload).toContain("clearSignIn: () => ipcRenderer.invoke('applemusic:clear-sign-in')");
  });
});

describe('Sign out and a refused token clear Apple\'s sign-in too', () => {
  test('Sign out clears it, and every stored token copy', () => {
    const disconnect = slice(app, 'const disconnectAppleMusic = async', '\n  };\n');
    expect(disconnect).toContain('window.electron?.musicKit?.clearSignIn');
    expect(disconnect).toContain('AppleMusicUserToken.clearStoredUserTokens(localStorage)');
  });

  test('a token Apple refused at startup clears it, and every stored token copy', () => {
    const rejected = slice(app, "if (tokenCheck.verdict === 'rejected') {", 'const userToken = localStorage.getItem');
    expect(rejected).toContain('window.electron?.musicKit?.clearSignIn');
    expect(rejected).toContain('AppleMusicUserToken.clearStoredUserTokens(localStorage)');
  });
});

describe('Sign in without a developer token says why instead of opening the window', () => {
  const connect = slice(app, 'const connectAppleMusic = async () => {', 'if (await tryAuthWindowFlow()) return;');

  test('the web sign-in path checks for the token first', () => {
    const guard = connect.slice(connect.indexOf('if (!tryNativeFirst) {'));
    expect(guard).toContain('if (!developerToken) {');
    expect(guard).toContain('MusicKit developer token');
    expect(guard).toContain('Advanced in Settings › Plug-Ins › Apple Music');
    // A release build carries the token: nobody needs their own there.
    expect(guard).toContain('Release builds of Parachord include one');
    expect(guard).toContain('return;');
  });
});

describe('the plug-in never passes a preview off as the track', () => {
  test('play() has no preview fallback', () => {
    const play = slice(impl, 'play: async function', 'getCharts: async function');
    expect(play).not.toContain('previewUrl');
    expect(play).not.toContain('new Audio(');
  });

  test('the app no longer carries the preview player', () => {
    expect(app).not.toContain('_appleMusicPreviewAudio');
    expect(app).not.toContain('applemusic-preview-ended');
    expect(read('src', 'renderer', 'components', 'playbar.js')).not.toContain('_appleMusicPreviewAudio');
  });

  test('a play MusicKit JS can\'t make answers false, so the engine tries the next source', async () => {
    const axe = JSON.parse(read('plugins', 'applemusic.axe'));
    const fn = new Function('return ' + axe.implementation.play)();
    const created = [];
    global.Audio = function () { created.push(this); this.play = async () => {}; };
    global.window = {
      electron: { platform: 'linux', config: { get: async () => null } },
      getMusicKitWeb: () => ({
        getAuthStatus: () => ({ configured: true, authorized: false }),
        configure: async () => {},
      }),
      dispatchEvent: () => {},
    };
    jest.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const result = await fn.call({}, { id: 't', appleMusicId: '123', previewUrl: 'https://audio.example/preview.m4a' }, {});
      expect(result).toBe(false);
      expect(created).toHaveLength(0);
    } finally {
      delete global.window;
      delete global.Audio;
      console.log.mockRestore();
    }
  });
});

describe('MusicKit JS is configured with the saved user token', () => {
  test('configure() without a token uses the app\'s copy', async () => {
    const { MusicKitWeb } = require('../../musickit-web');
    const store = { musickit_user_token: 'saved-token' };
    global.localStorage = { getItem: (k) => (k in store ? store[k] : null) };
    const fakeKit = { musicUserToken: null, isAuthorized: false, addEventListener: () => {} };
    Object.defineProperty(fakeKit, 'musicUserToken', {
      get() { return this._t || null; },
      set(v) { this._t = v; this.isAuthorized = !!v; },
      configurable: true,
    });
    global.window = { MusicKit: { configure: async () => fakeKit } };
    jest.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const mk = new MusicKitWeb();
      mk.loadLibrary = async () => {};
      await mk.configure('dev-token', 'Parachord', '1.0.0');
      expect(fakeKit.musicUserToken).toBe('saved-token');
      expect(mk.isAuthorized).toBe(true);
    } finally {
      delete global.window;
      delete global.localStorage;
      console.log.mockRestore();
    }
  });
});
