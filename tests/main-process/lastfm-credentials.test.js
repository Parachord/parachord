// main-process/lastfm-credentials.js: where the app's built-in Last.fm key
// and secret come from, now that they're not in the source (the repo is
// public). A developer's .env first; else the lastfm.json the release build
// writes from GitHub secrets into resources/keys/ (bundled as keys/ in the
// packaged app). An older pair can ride along in the same file, so a Last.fm
// session made with the previous built-in key keeps signing after a rotation.
const { loadLastfmCredentials, LASTFM_CREDENTIALS_FILE } = require('../../main-process/lastfm-credentials');

const KEY = 'a'.repeat(32);
const SECRET = 'b'.repeat(32);
const OLD_KEY = 'c'.repeat(32);
const OLD_SECRET = 'd'.repeat(32);

const files = (map) => (p) => {
  if (Object.prototype.hasOwnProperty.call(map, p)) return map[p];
  const err = new Error('ENOENT'); err.code = 'ENOENT'; throw err;
};

describe('loadLastfmCredentials', () => {
  test('the .env pair comes first', () => {
    const out = loadLastfmCredentials({
      env: { LASTFM_API_KEY: KEY, LASTFM_API_SECRET: SECRET },
      paths: ['/res/keys/lastfm.json'],
      readFile: files({ '/res/keys/lastfm.json': JSON.stringify({ apiKey: OLD_KEY, apiSecret: OLD_SECRET }) }),
    });
    expect(out.current).toEqual({ apiKey: KEY, apiSecret: SECRET, source: 'environment' });
  });

  test('LASTFM_SHARED_SECRET is accepted for the secret, as before', () => {
    const out = loadLastfmCredentials({ env: { LASTFM_API_KEY: KEY, LASTFM_SHARED_SECRET: SECRET }, paths: [], readFile: files({}) });
    expect(out.current).toMatchObject({ apiKey: KEY, apiSecret: SECRET });
  });

  test('a build-time file is the next place, in path order', () => {
    const out = loadLastfmCredentials({
      env: {},
      paths: ['/dev/resources/keys/lastfm.json', '/app/Resources/keys/lastfm.json'],
      readFile: files({ '/app/Resources/keys/lastfm.json': JSON.stringify({ apiKey: KEY, apiSecret: SECRET }) }),
    });
    expect(out.current).toEqual({ apiKey: KEY, apiSecret: SECRET, source: '/app/Resources/keys/lastfm.json' });
  });

  test('the older pair comes with it, for sessions made before a rotation', () => {
    const out = loadLastfmCredentials({
      env: {},
      paths: ['/k/lastfm.json'],
      readFile: files({ '/k/lastfm.json': JSON.stringify({ apiKey: KEY, apiSecret: SECRET, legacy: { apiKey: OLD_KEY, apiSecret: OLD_SECRET } }) }),
    });
    expect(out.legacy).toEqual({ apiKey: OLD_KEY, apiSecret: OLD_SECRET });
  });

  test('the older pair can come from the environment too, and is dropped when it is the current one', () => {
    const env = { LASTFM_API_KEY: KEY, LASTFM_API_SECRET: SECRET, LASTFM_LEGACY_API_KEY: OLD_KEY, LASTFM_LEGACY_API_SECRET: OLD_SECRET };
    expect(loadLastfmCredentials({ env, paths: [], readFile: files({}) }).legacy).toEqual({ apiKey: OLD_KEY, apiSecret: OLD_SECRET });
    const same = { ...env, LASTFM_LEGACY_API_KEY: KEY, LASTFM_LEGACY_API_SECRET: SECRET };
    expect(loadLastfmCredentials({ env: same, paths: [], readFile: files({}) }).legacy).toBeNull();
  });

  test('a half pair, a bad file or none at all is no built-in key, never a throw', () => {
    expect(loadLastfmCredentials({ env: { LASTFM_API_KEY: KEY }, paths: [], readFile: files({}) }).current).toBeNull();
    expect(loadLastfmCredentials({ env: {}, paths: ['/x.json'], readFile: files({ '/x.json': 'not json' }) }).current).toBeNull();
    expect(loadLastfmCredentials({ env: {}, paths: ['/x.json'], readFile: files({ '/x.json': '{"apiKey":"  "}' }) }).current).toBeNull();
    expect(loadLastfmCredentials({ env: {}, paths: ['/missing.json'], readFile: files({}) })).toEqual({ current: null, legacy: null });
  });

  test('the file is named for the build step and the packager to agree on', () => {
    expect(LASTFM_CREDENTIALS_FILE).toBe('lastfm.json');
  });
});

describe('the key is out of the repo', () => {
  const fs = require('fs');
  const path = require('path');
  const ROOT = path.join(__dirname, '../..');
  const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

  test('main.js carries no hard-coded Last.fm pair', () => {
    const main = read('main.js');
    expect(main).not.toMatch(/FALLBACK_LASTFM_API_(KEY|SECRET)\s*=\s*'[0-9a-f]{32}'/);
    expect(main).not.toMatch(/'[0-9a-f]{32}'/);
    expect(main).toMatch(/loadLastfmCredentials\(/);
  });

  test('the build writes the file from secrets, the packager bundles it, and git ignores it', () => {
    expect(read('.github/workflows/build.yml')).toMatch(/LASTFM_API_KEY: \$\{\{ secrets\.LASTFM_API_KEY \}\}/);
    expect(read('.github/workflows/build.yml')).toMatch(/resources\/keys\/lastfm\.json/);
    const keysResource = require(path.join(ROOT, 'package.json')).build.extraResources.find((r) => r.from === 'resources/keys/');
    expect(keysResource.filter).toContain('lastfm.json');
    expect(read('.gitignore')).toMatch(/^resources\/keys\/lastfm\.json$/m);
  });
});

describe('scripts/write-lastfm-keys.js', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const { lastfmKeysFile, main } = require('../../scripts/write-lastfm-keys');
  const quiet = () => { jest.spyOn(console, 'log').mockImplementation(() => {}); jest.spyOn(console, 'warn').mockImplementation(() => {}); jest.spyOn(console, 'error').mockImplementation(() => {}); };
  afterEach(() => jest.restoreAllMocks());

  test('writes the pair, and the previous one when it differs', () => {
    expect(lastfmKeysFile({ LASTFM_API_KEY: KEY, LASTFM_API_SECRET: SECRET, LASTFM_LEGACY_API_KEY: OLD_KEY, LASTFM_LEGACY_API_SECRET: OLD_SECRET }))
      .toEqual({ apiKey: KEY, apiSecret: SECRET, legacy: { apiKey: OLD_KEY, apiSecret: OLD_SECRET } });
    expect(lastfmKeysFile({ LASTFM_API_KEY: KEY, LASTFM_API_SECRET: SECRET, LASTFM_LEGACY_API_KEY: KEY, LASTFM_LEGACY_API_SECRET: SECRET }))
      .toEqual({ apiKey: KEY, apiSecret: SECRET });
  });

  test('the file it writes is what the loader reads', () => {
    quiet();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lfm-'));
    expect(main({ LASTFM_API_KEY: KEY, LASTFM_API_SECRET: SECRET }, root)).toBe(0);
    const written = path.join(root, 'resources', 'keys', LASTFM_CREDENTIALS_FILE);
    const out = loadLastfmCredentials({ env: {}, paths: [written], readFile: (p) => fs.readFileSync(p, 'utf8') });
    expect(out.current).toMatchObject({ apiKey: KEY, apiSecret: SECRET });
  });

  test('a release with no secrets fails; anything else only warns', () => {
    quiet();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lfm-'));
    expect(main({ LASTFM_REQUIRED: '1' }, root)).toBe(1);
    expect(main({}, root)).toBe(0);
    expect(fs.existsSync(path.join(root, 'resources', 'keys', LASTFM_CREDENTIALS_FILE))).toBe(false);
  });
});
