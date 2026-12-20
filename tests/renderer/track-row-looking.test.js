/**
 * A track row that already shows a match, and is still asking other services,
 * says so: one grey placeholder after its icons, however many services are
 * still being asked (a Spotify playlist's rows while the other services are
 * asked). One, not one per service: three squares beside three icons
 * overflowed the column and squeezed the icons (2026-12-01).
 *
 * app.js keeps { trackId: { count, found } } (lookingSources: how many services
 * are being asked, and the sources so far, #1808), set around resolveTrack's waits on the services; every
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

test('a playable row still being asked about: its icon, then one placeholder', () => {
  const html = row({ t1: { count: 2 } });
  expect(html).toContain('aria-label="Play from Spotify (100% match)"');
  expect(placeholders(html)).toBe(1);
  expect(html).toContain('aria-label="Finding more sources…"');
  expect(html.indexOf('Play from Spotify')).toBeLessThan(html.indexOf('data-looking-placeholder'));
});

test('one placeholder, however many services are asked', () => {
  expect(placeholders(row({ t1: { count: 1 } }))).toBe(1);
  expect(placeholders(row({ t1: { count: 7 } }))).toBe(1);
});

test('short of room, the placeholder is what gets cut off, never an icon', () => {
  const html = row({ t1: { count: 2 } });
  // Past what the column holds, places start at its left edge (max(0px, …)).
  expect(html).toContain('translateX(calc(max(0px, var(--source-col, 140px) - 44px) + 0px))');
  expect(html).toContain('translateX(calc(max(0px, var(--source-col, 140px) - 44px) + 24px))');
  expect(html).toMatch(/overflow:\s*hidden/);
});

test('not being asked about: just the icon', () => {
  expect(placeholders(row({}))).toBe(0);
  expect(placeholders(row(undefined))).toBe(0);
  expect(placeholders(row({ other: { count: 2 } }))).toBe(0);
});

test('a row with nothing yet keeps its own "Finding sources" shimmer, unchanged', () => {
  const html = row({ t1: { count: 3 } }, { id: 't1', title: 'X', artist: 'Y', sources: {} });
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
