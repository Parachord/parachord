/**
 * #1515 step 2's wiring: the switch, the enrichment gate, the hook's call,
 * the store keys, and "shown is not saved" (the hook never writes the
 * Collection). The rules themselves are tests/renderer/plugin-library.test.js.
 */
const fs = require('fs');
const path = require('path');
const { librarySwitchState } = require('../../src/renderer/lib/plugin-switch');

const ROOT = path.join(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const plex = { id: 'plex', name: 'Plex', capabilities: { library: true } };

describe('"Show my library in the Collection"', () => {
  test('shown for an enabled plug-in with the capability; on unless switched off', () => {
    expect(librarySwitchState({ plugin: plex, active: true, libraryOff: false })).toMatchObject({ shown: true, checked: true, disabled: false });
    expect(librarySwitchState({ plugin: plex, active: true, libraryOff: true })).toMatchObject({ shown: true, checked: false });
    expect(librarySwitchState({ plugin: plex, active: false }).shown).toBe(false);
    expect(librarySwitchState({ plugin: { ...plex, capabilities: {} }, active: true }).shown).toBe(false);
  });
  test('signed out: off and locked, like the other switches', () => {
    expect(librarySwitchState({ plugin: plex, active: true, signedIn: false })).toMatchObject({ checked: false, disabled: true });
  });
  test('the dialog draws it by the capability, never by id', () => {
    const dialog = read('src/renderer/components/plugin-settings-dialog.js');
    expect(dialog).toContain("const lib = librarySwitchState({ plugin: selectedResolver, active: state.checked, libraryOff: (libraryOffResolvers || []).includes(id), signedIn });");
    expect(dialog).toContain("label: 'Show my library in the Collection',");
    expect(dialog).toContain('onToggle: () => setResolverLibraryOn(id, !lib.checked)');
  });
});

describe('app.js', () => {
  const app = read('src/renderer/app.js');
  test('the hook runs once the plug-ins are known, and its feeds join the Collection\'s', () => {
    expect(app).toContain('usePluginLibraries({');
    expect(app).toContain('onFeeds: setPluginLibraryFeeds,');
    expect(app.indexOf('const [pluginLibraryFeeds, setPluginLibraryFeeds] = useState([]);')).toBeLessThan(app.indexOf('const libraryFeeds = useMemo('));
    expect(app.indexOf('const [loadedResolvers, setLoadedResolvers] = useState([]);')).toBeLessThan(app.indexOf('usePluginLibraries({'));
  });
  test('the switch is saved and loaded like the others', () => {
    expect(app).toContain("window.electron.store.set('library_off_resolvers', next)");
    expect(app).toContain("if (Array.isArray(d['library_off_resolvers'])) setLibraryOffResolvers(d['library_off_resolvers']);");
  });
  test('the enrichment gate counts a library row\'s source as local', () => {
    expect(app).toContain('(isLocalResolver(resolverId) || (source && source.fromLibrary === true))');
  });
});

test('both keys are allowed in the store (an unlisted key is silently refused)', () => {
  const store = read('main-process/ipc/store.js');
  expect(store).toContain("'library_off_resolvers'");
  expect(store).toContain("'cache_plugin_libraries'");
});

test('shown is not saved: the hook never touches the Collection or a push', () => {
  const hook = read('src/renderer/hooks/use-plugin-libraries.js');
  for (const forbidden of ['setCollectionData', 'collection.save', 'saveCollection', 'addTrackToCollection', 'pushLove', 'sync.']) {
    expect(hook).not.toContain(forbidden);
  }
});

test('the hook uses the app\'s global React, never a second copy (require("react") broke startup)', () => {
  const hook = read('src/renderer/hooks/use-plugin-libraries.js');
  expect(hook).not.toMatch(/require\(['"]react['"]\)/);
  expect(hook).toContain('React.useState(');
});

// #1725: the hook is given each plug-in's sign-in, a refused play's
// signed-out list included, so a signed-out plug-in's library leaves the
// Collection (behaviour: plugin-library-signed-out.test.js).
test('app.js passes the plug-ins\' sign-in to the library hook', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../../src/renderer/app.js'), 'utf8');
  const call = src.slice(src.indexOf('usePluginLibraries({'), src.indexOf('usePluginLibraries({') + 300);
  expect(call).toMatch(/signedIn: pluginLibrarySignedIn/);
  expect(src).toMatch(/PluginSetup\.signedInMap\(\{\}, pluginStatuses\)/);
  expect(src).toMatch(/for \(const id of pluginsSignedOut \|\| \[\]\) out\[id\] = false;/);
});
