/**
 * A track row that already shows a match, and is still asking other services,
 * says so: a grey placeholder per service still being asked, beside its icons
 * (a Spotify playlist's rows while the other services are asked).
 *
 * app.js keeps { trackId: how many services are still being asked }
 * (lookingSources), set around resolveTrack's waits on the services; every
 * list hands it to TrackRow as `sources.looking`.
 */
const fs = require('fs');
const path = require('path');
const React = require('react');
global.React = React;
const { renderToStaticMarkup } = require('react-dom/server');
const { TrackRow } = require('../../src/renderer/components/track-lists');

const ROOT = path.join(__dirname, '../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const resolvers = [{ id: 'spotify', name: 'Spotify', color: '#1DB954', play() {} }];
const track = { id: 't1', title: 'Pyramid Song', artist: 'Radiohead', sources: { spotify: { id: 'sp:1', confidence: 1 } } };
const row = (looking, t = track) => renderToStaticMarkup(React.createElement(TrackRow, {
  track: t, number: '01', allResolvers: resolvers, onPlay() {},
  sources: { trackSources: {}, looking, playbackResolvers: ['spotify'], resolverOrder: ['spotify'] },
}));
const placeholders = (html) => (html.match(/data-looking-placeholder/g) || []).length;

test('a playable row still being asked about: its icon, then a placeholder per service', () => {
  const html = row({ t1: 2 });
  expect(html).toContain('aria-label="Play from Spotify (100% match)"');
  expect(placeholders(html)).toBe(2);
  expect(html).toContain('aria-label="Finding more sources…"');
  expect(html.indexOf('Play from Spotify')).toBeLessThan(html.indexOf('data-looking-placeholder'));
});

test('at most three placeholders, however many services are asked', () => {
  expect(placeholders(row({ t1: 7 }))).toBe(3);
});

test('not being asked about: just the icon', () => {
  expect(placeholders(row({}))).toBe(0);
  expect(placeholders(row(undefined))).toBe(0);
  expect(placeholders(row({ other: 2 }))).toBe(0);
});

test('a row with nothing yet keeps its own "Finding sources" shimmer, unchanged', () => {
  const html = row({ t1: 3 }, { id: 't1', title: 'X', artist: 'Y', sources: {} });
  expect(html).toContain('aria-label="Finding sources…"');
  expect(placeholders(html)).toBe(0);
});

describe('wiring', () => {
  const app = read('src/renderer/app.js');
  test('resolveTrack marks a track around each wait on the services', () => {
    expect(app.match(/await whileLooking\(trackKey, /g)).toHaveLength(3);
    expect(app).toContain('const [lookingSources, setLookingSources] = useState({});');
  });
  test('every list hands it to TrackRow', () => {
    for (const f of ['charts-page', 'collection-page', 'friend-history-page', 'history-page', 'playlist-view-page', 'recommendations-page', 'search-page', 'cards']) {
      expect(read(`src/renderer/components/${f}.js`)).toMatch(/sources: \{ trackSources, looking: lookingSources,/);
    }
  });
});
