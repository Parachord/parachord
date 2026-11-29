/**
 * parachord#1710: a copy of a playlist imported from a plug-in's link names
 * that plug-in, by its manifest name, and the link when it's a web link.
 */

const { copySourceFor } = require('../../src/renderer/lib/copy-source');
const { setPluginLookup } = require('../../src/renderer/lib/plugin-names');

beforeAll(() => {
  const registry = { plex: { name: 'Plex' }, subsonic: { name: 'Subsonic' }, spotify: { name: 'Spotify' } };
  setPluginLookup((id) => registry[id] || null);
});
afterAll(() => setPluginLookup(null));

describe('copySourceFor', () => {
  test('a Plex playlist names Plex and its link', () => {
    expect(copySourceFor({ source: 'plex-import', sourceUrl: 'https://app.plex.tv/desktop/#!/playlist?key=1' }))
      .toEqual({ serviceName: 'Plex', link: 'https://app.plex.tv/desktop/#!/playlist?key=1' });
  });

  test('a Subsonic playlist is named only: its link is not a web link', () => {
    expect(copySourceFor({ source: 'subsonic-import', sourceUrl: 'subsonic:playlist:42' })).toEqual({ serviceName: 'Subsonic', link: null });
  });

  test('the name comes from the plug-in registry', () => {
    setPluginLookup((id) => (id === 'plex' ? { name: 'Plex Media Server' } : null));
    expect(copySourceFor({ source: 'plex-import', sourceUrl: 'https://app.plex.tv/x' }).serviceName).toBe('Plex Media Server');
    setPluginLookup((id) => ({ plex: { name: 'Plex' }, subsonic: { name: 'Subsonic' }, spotify: { name: 'Spotify' } }[id] || null));
  });

  test('nothing for a playlist made here, a hosted XSPF, or one with no link', () => {
    expect(copySourceFor({ source: 'local' })).toBeNull();
    expect(copySourceFor({ source: 'hosted-xspf', sourceUrl: 'https://example.com/a.xspf' })).toBeNull();
    expect(copySourceFor({ source: 'plex-import' })).toBeNull();
    expect(copySourceFor(null)).toBeNull();
  });
});
