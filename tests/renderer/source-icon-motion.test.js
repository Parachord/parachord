/**
 * @jest-environment jsdom
 *
 * #1808: when a row's sources change, each icon eases to its new place on its
 * own, the one on the side they move toward first, and a new icon fades in. A
 * row drawn for the first time, or reused for another track, shows its icons
 * in place.
 */
global.React = global.React || require('react');
global.ReactDOM = global.ReactDOM || require('react-dom');
const fs = require('fs');
const path = require('path');
const React = global.React;
const { createRoot } = require('react-dom/client');
const { act } = require('react');
const { TrackSources, TrackRow } = require('../../src/renderer/components/track-lists');

global.IS_REACT_ACT_ENVIRONMENT = true;

// Frames run when a test says so (paint()).
let frames = [];
beforeEach(() => {
  frames = [];
  global.requestAnimationFrame = window.requestAnimationFrame = (fn) => frames.push(fn);
  global.cancelAnimationFrame = window.cancelAnimationFrame = () => {};
});
const paint = () => { frames.forEach((fn) => fn()); frames = []; };

const allResolvers = ['spotify', 'bandcamp', 'applemusic'].map((id) => ({ id, name: id, color: 'red', play() {} }));
const shown = (...ids) => ids.map((resolverId) => ({ resolverId, source: { confidence: 1 }, dim: false }));
const column = (props) => React.createElement(TrackSources, { state: 'playable', allResolvers, onPlay() {}, ...props });

function render(ui) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const update = (next) => act(() => { root.render(next); });
  update(ui);
  return { host, update };
}
const slots = (host) => Object.fromEntries([...host.querySelectorAll('[data-source-slot]')]
  .map((el) => [el.getAttribute('data-source-slot'), el]));
const delay = (el) => Number(el.style.getPropertyValue('--turn'));

test('first drawn: in place, no fade', () => {
  const { host } = render(column({ shown: shown('spotify', 'applemusic') }));
  expect(Object.keys(slots(host))).toEqual(['spotify', 'applemusic']);
  expect(host.querySelector('.source-fade-in')).toBeNull();
});

test('a new icon fades in; the ones that stay keep their elements', () => {
  const { host, update } = render(column({ shown: shown('applemusic') }));
  const before = slots(host).applemusic;
  paint();
  update(column({ shown: shown('spotify', 'applemusic') }));
  const after = slots(host);
  expect(after.applemusic).toBe(before);
  expect(after.spotify.classList.contains('source-fade-in')).toBe(true);
  expect(after.applemusic.classList.contains('source-fade-in')).toBe(false);
});

test('a page that renders twice before it is painted shows its icons in place', () => {
  const { host, update } = render(column({ shown: shown('applemusic') }));
  update(column({ shown: shown('spotify', 'applemusic') }));
  expect(host.querySelector('.source-fade-in')).toBeNull();
});

test('moving left, the leftmost goes first', () => {
  const { host, update } = render(column({ shown: shown('spotify', 'bandcamp') }));
  update(column({ shown: shown('spotify', 'bandcamp', 'applemusic') }));
  const s = slots(host);
  expect([s.spotify, s.bandcamp].map(delay)).toEqual([0, 1]);
});

test('moving right (the "still looking" square goes), the rightmost goes first', () => {
  const { host, update } = render(column({ shown: shown('spotify', 'bandcamp'), looking: 1 }));
  update(column({ shown: shown('spotify', 'bandcamp'), looking: 0 }));
  const s = slots(host);
  expect([s.spotify, s.bandcamp].map(delay)).toEqual([1, 0]);
});

test('a row reused for another track draws its icons in place', () => {
  const row = (id, sources) => React.createElement(TrackRow, {
    track: { id, title: 'Song', artist: 'Artist', sources }, number: '01', allResolvers, onPlay() {},
    sources: { trackSources: {}, resolverOrder: ['spotify', 'applemusic'] },
  });
  const { host, update } = render(row('a', { applemusic: { confidence: 1 } }));
  paint();
  update(row('b', { spotify: { confidence: 1 }, applemusic: { confidence: 1 } }));
  expect(Object.keys(slots(host))).toEqual(['spotify', 'applemusic']);
  expect(host.querySelector('.source-fade-in')).toBeNull();
});

test('the stagger is a token, and reduced motion zeroes it and the fade', () => {
  const html = fs.readFileSync(path.join(__dirname, '../../index.html'), 'utf8');
  expect(html).toContain('--motion-stagger: 60ms;');
  expect(html).toMatch(/prefers-reduced-motion: reduce\) \{\s*:root \{[^}]*--motion-stagger: 0ms;/);
  expect(html).toContain('.source-slot { transition: transform var(--motion-base) var(--ease-standard) calc(var(--motion-stagger) * var(--turn, 0)); }');
  expect(html).toContain('.source-fade-in { animation: motionFadeIn var(--motion-base) var(--ease-standard) calc(var(--motion-stagger) * var(--join-turn, 0)) both; }');
  expect(html).toMatch(/\.motion-rise-in, \.source-fade-in \{ animation: none; \}/);
});
