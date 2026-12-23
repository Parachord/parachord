// A library sync's result is applied as changes to the Collection as it is
// on screen, never by replacing it (#1816): anything saved while the sync ran
// would be dropped from the screen and then from collection.json.
const { appWithPages } = require('../helpers/renderer-source');

describe('applying a sync result', () => {
  const src = appWithPages();

  test('no place reads a whole collection from a sync result', () => {
    expect(src).not.toMatch(/result\??\.collection\b/);
    expect(src).not.toMatch(/latestCollection/);
  });

  test('every sync start applies its changes through applySyncChanges, with the save count from its start', () => {
    expect((src.match(/applySyncChanges\(result\.changes, \{ since: syncSince \}\)/g) || []).length).toBe(3);
    expect(src).toMatch(/applySyncChanges\(result\.changes, \{ guard: false, since: syncSince \}\)/);
    expect(src).toMatch(/const since = collectionSaveCount\(\);\s*const result = await window\.electron\.sync\.start\(providerId, \{ settings, fullSync: true \}\);/);
    expect(src).toMatch(/applySyncChanges\(result\.changes, \{ since \}\)/);
    expect((src.match(/syncSince = collectionSaveCount\(\);/g) || []).length).toBe(4);
  });

  test('the app saves after applying only when it saved since the sync started; a push always saves', () => {
    expect(src).toMatch(/if \(since == null \|\| collectionSaveCountRef\.current !== since\) saveCollectionRef\.current\?\.\(next\);/);
    const save = src.slice(src.indexOf('const saveCollection = useCallback('));
    expect(save.slice(0, save.indexOf('window.electron.collection.save('))).toMatch(/collectionSaveCountRef\.current\+\+;/);
  });

  test('the push after a sync marks the Collection as it is, not the copy it loaded', () => {
    expect(src).not.toMatch(/setCollectionData\(collection\);/);
    expect((src.match(/applySyncChanges\(collectionChanges\(loaded, collection\), \{ guard: false \}\)/g) || []).length).toBe(2);
  });

  test('applySyncChanges merges into what is on screen and saves it', () => {
    const start = src.indexOf('const applySyncChanges = useCallback(');
    const body = src.slice(start, src.indexOf('}, []);', start));
    expect(body).toMatch(/setCollectionData\(prev => \{/);
    expect(body).toMatch(/applyCollectionChanges\(prev, changes\)/);
    expect(body).toMatch(/saveCollectionRef\.current\?\.\(next\)/);
  });
});
