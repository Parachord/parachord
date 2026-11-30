/**
 * Plex's sign-in on the host's status surface (#1727), so the phones can run
 * it: getStatus, signIn and signOut, with the token kept through
 * this.host.saveConfig and every music library used until someone narrows
 * them. Driven with a fake host and a fake window.electron.plex.fetch.
 */
const fs = require('fs');
const path = require('path');
const plex = require('../../plugins-src/plex/implementation');
const ResolverLoader = require('../../resolver-loader');

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../../plugins-src/plex/manifest.json'), 'utf8'));

const BASE = 'https://10-0-0-5.abc.plex.direct:32400';
const resources = [{
  name: 'Attic', clientIdentifier: 'srv1', owned: true, accessToken: 'SERVER-TOKEN', provides: 'server',
  connections: [{ uri: BASE, local: true, protocol: 'https', relay: false, address: '10.0.0.5', port: 32400 }],
}];

function fakePlex({ pinApproved = true } = {}) {
  const calls = [];
  global.window = { electron: { plex: { fetch: async (url, options = {}) => {
    calls.push([options.method || 'GET', url]);
    const json = (body) => ({ ok: true, status: 200, text: JSON.stringify(body) });
    if (url.endsWith('/api/v2/pins?strong=true')) return json({ id: 42, code: 'CODE' });
    if (url.endsWith('/api/v2/pins/42')) return json(pinApproved ? { authToken: 'ACCOUNT-TOKEN' } : {});
    if (url.endsWith('/api/v2/user')) return json({ username: 'listener' });
    if (url.includes('/api/v2/resources')) return json(resources);
    if (url.includes('/identity')) return json({});
    if (url.includes('/library/sections')) return json({ MediaContainer: { Directory: [
      { type: 'artist', key: '3', title: 'Music' }, { type: 'movie', key: '1', title: 'Films' }, { type: 'artist', key: '7', title: 'Rips' },
    ] } });
    return { ok: false, status: 404, text: '' };
  } } } };
  return calls;
}

function hostWith(stored = {}) {
  const host = {
    stored: { ...stored },
    opened: [],
    getConfig: async () => ({ ...host.stored }),
    saveConfig: async (patch) => { host.stored = ResolverLoader.mergeConfigPatch(host.stored, patch); return host.stored; },
    openExternal: async (url) => { host.opened.push(url); return true; },
  };
  return host;
}

const instance = (host) => Object.assign(Object.create(plex), { host });

// Time passes only when the plug-in waits: each setTimeout moves a fake clock
// on by its delay and runs at once, so the PIN poll ends at its deadline.
let clock;
beforeEach(() => {
  clock = 1_000_000;
  jest.spyOn(Date, 'now').mockImplementation(() => clock);
  jest.spyOn(global, 'setTimeout').mockImplementation((fn, ms) => { clock += ms || 0; Promise.resolve().then(fn); return 0; });
});
afterEach(() => { jest.restoreAllMocks(); delete global.window; delete global.__plexIndexTest; });

test('the manifest is on the status surface, loads on the phones, and needs the app with saveConfig', () => {
  expect(manifest.capabilities.status).toBe(true);
  expect('mobile' in manifest.capabilities).toBe(false);
  expect(manifest.manifest.minAppVersion.desktop).toBe('0.9.15');
  expect(manifest.manifest.version).toBe('0.5.1');
});

describe('getStatus', () => {
  test('signed out', async () => {
    await expect(plex.getStatus({})).resolves.toMatchObject({ signedIn: false, statusLabel: 'Not signed in' });
  });
  // Desktop's loader calls getStatus with resolver.config, which it never
  // fills (it hands config to each call instead), so the plug-in reads its
  // saved settings from the host. Seen live: the panel showed the account
  // while the row said "Not signed in".
  test('reads the saved settings from the host, not the argument', async () => {
    const r = instance(hostWith({ authToken: 't', username: 'listener', libraries: [{}] }));
    await expect(r.getStatus({})).resolves.toMatchObject({ signedIn: true, statusLabel: 'Signed in as listener' });
  });

  test('signed in: who, and how many libraries', async () => {
    const one = await plex.getStatus({ authToken: 't', username: 'listener', libraries: [{}] });
    expect(one).toEqual({ signedIn: true, statusLabel: 'Signed in as listener', statusMessage: 'Using 1 music library.' });
    expect((await plex.getStatus({ authToken: 't', libraries: [{}, {}] })).statusMessage).toBe('Using 2 music libraries.');
    expect((await plex.getStatus({ authToken: 't', libraries: [] })).statusMessage).toMatch(/^No music libraries found/);
  });
});

describe('signIn', () => {
  test('opens Plex through the host, keeps the token, and uses every music library', async () => {
    fakePlex();
    const host = hostWith({ clientId: 'parachord-device' });
    const r = instance(host);
    r.buildIndex = jest.fn();
    await expect(r.signIn()).resolves.toEqual({ success: true });
    expect(host.opened).toHaveLength(1);
    expect(host.opened[0]).toMatch(/^https:\/\/app\.plex\.tv\/auth#\?clientID=parachord-device&code=CODE/);
    expect(host.stored).toMatchObject({ authToken: 'ACCOUNT-TOKEN', clientId: 'parachord-device', username: 'listener' });
    expect(host.stored.libraries.map(l => [l.serverId, l.key, l.title, l.accessToken])).toEqual([
      ['srv1', '3', 'Music', 'SERVER-TOKEN'], ['srv1', '7', 'Rips', 'SERVER-TOKEN'],
    ]);
    expect(host.stored.libraries[0].connections[0]).toBe(BASE);
    expect(r.isConfigured(host.stored)).toBe(true);
    expect(r.buildIndex).toHaveBeenCalled();
  });

  test('libraries someone already chose are kept', async () => {
    fakePlex();
    const chosen = [{ serverId: 'srv1', key: '7', title: 'Rips' }];
    const host = hostWith({ libraries: chosen });
    const r = instance(host);
    r.buildIndex = jest.fn();
    await r.signIn();
    expect(host.stored.libraries).toEqual(chosen);
  });

  test('a sign-in that isn\'t approved saves nothing and says what to do', async () => {
    fakePlex({ pinApproved: false });
    const host = hostWith();
    const result = await instance(host).signIn();
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Approve Parachord on the Plex page/);
    expect(host.stored).toEqual({});
  });

  test('a host without saveConfig is told to update, and nothing opens', async () => {
    fakePlex();
    const host = hostWith();
    delete host.saveConfig;
    await expect(instance(host).signIn()).resolves.toEqual({ success: false, error: 'Update Parachord to sign in to Plex here.' });
    expect(host.opened).toEqual([]);
  });
});

test('signOut forgets the account and its libraries, keeps the device id, and clears the index', async () => {
  const host = hostWith({ authToken: 't', username: 'listener', clientId: 'device', libraries: [{}] });
  const r = instance(host);
  r.clearIndex = jest.fn();
  await expect(r.signOut()).resolves.toEqual({ success: true });
  expect(host.stored).toEqual({ clientId: 'device' });
  expect(r.clearIndex).toHaveBeenCalled();
});
