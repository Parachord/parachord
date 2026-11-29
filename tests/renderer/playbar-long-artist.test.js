/**
 * A long artist name truncates in the playbar ("Richard Edwards Margot & The
 * Nuclear So and So's, Margot & The Nuclear So And So's" ran on under the
 * Spinoff and heart buttons and the time, 2026-11-29).
 *
 * The artist line is a flex row. Its button had `truncate` but also
 * `maxWidth: 'none'` and no `minWidth: 0`, so as a flex item it never shrank
 * below its text; and the bio tooltip around it is an inline-flex container,
 * which sizes to its content unless it's `tooltip-fill` (as the title's is).
 */
const fs = require('fs');
const path = require('path');

const playbar = fs.readFileSync(path.join(__dirname, '../../src/renderer/components/playbar.js'), 'utf8');

test('the artist button can shrink, so truncate ellipsizes', () => {
  expect(playbar).not.toContain("style: { maxWidth: 'none' }");
  expect(playbar).toMatch(/onClick: \(\) => fetchArtistData\(currentTrack\.artist\),[\s\S]{0,400}style: \{ minWidth: 0, maxWidth: '100%' \}/);
});

test('its bio tooltip is capped at the column, like the title\'s', () => {
  expect(playbar).toContain("className: 'tooltip-bio tooltip-fill'");
});

test('a name with no artist page (plain text) truncates too', () => {
  expect(playbar).toContain("React.createElement('span', { className: 'truncate min-w-0' }, currentTrack.artist)");
});

test('the On Tour mark after it keeps its size', () => {
  expect(playbar).toMatch(/On Tour[\s\S]{0,3000}flex-shrink-0/);
});
