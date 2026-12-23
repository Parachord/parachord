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

  test('every sync start applies its changes through applySyncChanges', () => {
    expect((src.match(/applySyncChanges\(result\.changes\)/g) || []).length).toBe(4);
    expect(src).toMatch(/applySyncChanges\(result\.changes, \{ guard: false \}\)/);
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
    expect(body).toMatch(/saveCollectionRef\.current\?\.\(next\);/);
  });
});
