/**
 * The playlist source rule (parachord#1707), over the cases mobile's port runs
 * too (tests/fixtures/playlist-source-rule-cases.json). Add a case there, not
 * here, so both clients check it.
 */

const cases = require('../fixtures/playlist-source-rule-cases.json');
const rule = require('../../sync-engine/playlist-source-rule');

const key = (c) => `${c.providerId}:${c.externalId}`;

describe('markerLine', () => {
  test.each(cases.markerLine.map(c => [c.name, c]))('%s', (_name, c) => {
    expect(rule.markerLine(c.source)).toBe(c.expect);
  });
  test('needs a service name', () => {
    expect(() => rule.markerLine({ serviceName: '' })).toThrow();
  });
});

describe('parseMarker', () => {
  test.each(cases.parseMarker.map(c => [c.name, c]))('%s', (_name, c) => {
    expect(rule.parseMarker(c.description)).toEqual(c.expect);
  });
  test('a line it wrote reads back as itself', () => {
    const source = { serviceName: 'Spotify', link: 'https://open.spotify.com/playlist/abc' };
    expect(rule.parseMarker(rule.withMarker('Songs.', rule.markerLine(source), 300))).toEqual(source);
  });
});

describe('withMarker', () => {
  test.each(cases.withMarker.map(c => [c.name, c]))('%s', (_name, c) => {
    const out = rule.withMarker(c.description, c.marker, c.maxLength);
    expect(out).toBe(c.expect);
    if (c.maxLength) expect(out.length).toBeLessThanOrEqual(c.maxLength);
  });
});

describe('withoutMarker', () => {
  test.each(cases.withoutMarker.map(c => [c.name, c]))('%s', (_name, c) => {
    expect(rule.withoutMarker(c.description)).toBe(c.expect);
  });
});

describe('playlistNameKey', () => {
  test.each(cases.playlistNameKey.map(c => [c.name, c]))('%s', (_name, c) => {
    expect(rule.playlistNameKey(c.input)).toBe(c.expect);
  });
});

describe('pickPlaylistSource', () => {
  test.each(cases.pickPlaylistSource.map(c => [c.name, c]))('%s', (_name, c) => {
    const out = rule.pickPlaylistSource(c.candidates);
    if (c.expect === null) {
      expect(out).toBeNull();
      return;
    }
    expect({
      source: key(out.source),
      copies: out.copies.map(key),
      others: out.others.map(key),
      reason: out.reason,
    }).toEqual(c.expect);
  });

  test('the answer does not depend on the order the playlists are given in', () => {
    for (const c of cases.pickPlaylistSource) {
      if (!c.expect) continue;
      const reversed = rule.pickPlaylistSource([...c.candidates].reverse());
      expect(key(reversed.source)).toBe(c.expect.source);
    }
  });
});

describe('the providers declare the service order', () => {
  test('Spotify 1, Apple Music 2, ListenBrainz 3 (playlistRules.sourceRank, mobile has the same)', () => {
    const rank = (file) => require(`../../sync-providers/${file}`).playlistRules.sourceRank;
    expect([rank('spotify'), rank('applemusic'), rank('listenbrainz')]).toEqual([1, 2, 3]);
  });
});
