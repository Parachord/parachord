/**
 * parachord#1707 step 2: a copy carries the marker naming its source, and a
 * pulled remote that is a copy of a local playlist links to it instead of
 * coming in as a second playlist.
 */

const { copyDescription, resolveMarker, findCopyOwner } = require('../../sync-engine/playlist-copies');
const { parseMarker } = require('../../sync-engine/playlist-source-rule');
const spotify = require('../../sync-providers/spotify');
const applemusic = require('../../sync-providers/applemusic');
const listenbrainz = require('../../sync-providers/listenbrainz');

const providers = [spotify, applemusic, listenbrainz];
const MBID = '1b2c3d4e-0000-4000-8000-000000000001';

function local(overrides = {}) {
  return {
    id: 'spotify-abc',
    title: 'Road Trip',
    description: 'Songs for the drive.',
    source: 'spotify-sync',
    syncedFrom: { resolver: 'spotify', externalId: 'abc' },
    syncedTo: {},
    ...overrides,
  };
}

describe('copyDescription', () => {
  test('a copy of a Spotify playlist names it with its link', () => {
    const d = copyDescription(local(), 'applemusic', providers);
    expect(d).toBe('Songs for the drive. Synced by Parachord from Spotify · https://open.spotify.com/playlist/abc');
    expect(parseMarker(d)).toEqual({ serviceName: 'Spotify', link: 'https://open.spotify.com/playlist/abc' });
  });

  test('a copy of an Apple Music playlist has no link to give', () => {
    const p = local({ source: 'applemusic-sync', syncedFrom: { resolver: 'applemusic', externalId: 'p.1' }, description: '' });
    expect(copyDescription(p, 'spotify', providers)).toBe('Synced by Parachord from Apple Music');
  });

  test('a copy on Spotify fits its 300-character limit', () => {
    const p = local({ syncedFrom: { resolver: 'listenbrainz', externalId: MBID }, description: 'x'.repeat(400) });
    const d = copyDescription(p, 'spotify', providers);
    expect(d.length).toBeLessThanOrEqual(300);
    expect(parseMarker(d)).toEqual({ serviceName: 'ListenBrainz', link: `https://listenbrainz.org/playlist/${MBID}` });
  });

  test('a push back to the source, or a playlist made here, keeps its text as is', () => {
    expect(copyDescription(local(), 'spotify', providers)).toBe('Songs for the drive.');
    expect(copyDescription(local({ syncedFrom: null }), 'applemusic', providers)).toBe('Songs for the drive.');
    expect(copyDescription(local({ syncedFrom: { resolver: 'hosted', externalId: 'x' } }), 'applemusic', providers)).toBe('Songs for the drive.');
  });

  test('an old marker on the text is replaced, never stacked', () => {
    const p = local({ description: 'Songs. Synced by Parachord from Apple Music' });
    expect(copyDescription(p, 'listenbrainz', providers)).toBe('Songs. Synced by Parachord from Spotify · https://open.spotify.com/playlist/abc');
  });
});

describe('resolveMarker', () => {
  test('by link, through the provider that knows it', () => {
    expect(resolveMarker({ serviceName: 'Spotify', link: 'https://open.spotify.com/playlist/abc' }, providers))
      .toEqual({ providerId: 'spotify', externalId: 'abc' });
    expect(resolveMarker({ serviceName: 'ListenBrainz', link: `https://listenbrainz.org/playlist/${MBID}` }, providers))
      .toEqual({ providerId: 'listenbrainz', externalId: MBID });
  });
  test('by name when there is no link', () => {
    expect(resolveMarker({ serviceName: 'apple music', link: null }, providers)).toEqual({ providerId: 'applemusic', externalId: null });
  });
  test('a service it does not know', () => {
    expect(resolveMarker({ serviceName: 'Tidal', link: null }, providers)).toBeNull();
    expect(resolveMarker(null, providers)).toBeNull();
  });
});

describe('findCopyOwner', () => {
  const remote = (overrides = {}) => ({ externalId: 'p.copy', name: 'Road Trip', description: '', isOwnedByUser: true, ...overrides });

  test('a same-name Apple Music playlist you own is a copy of a followed Spotify playlist (#1705)', () => {
    const followed = local({ source: 'spotify-import' });
    expect(findCopyOwner(remote(), 'applemusic', [followed], providers)).toBe(followed);
  });

  test('you own both: a lower-ranked service is the copy', () => {
    const mine = local();
    expect(findCopyOwner(remote(), 'applemusic', [mine], providers)).toBe(mine);
  });

  test('you own both: a higher-ranked service is not a copy (it is imported as before)', () => {
    const amSourced = local({ id: 'applemusic-p.1', source: 'applemusic-sync', syncedFrom: { resolver: 'applemusic', externalId: 'p.1' } });
    expect(findCopyOwner(remote({ externalId: 'sp1' }), 'spotify', [amSourced], providers)).toBeNull();
  });

  test('the marker beats the order', () => {
    const amSourced = local({ id: 'applemusic-p.1', source: 'applemusic-sync', syncedFrom: { resolver: 'applemusic', externalId: 'p.1' } });
    const marked = remote({ externalId: 'sp1', description: 'Synced by Parachord from Apple Music' });
    expect(findCopyOwner(marked, 'spotify', [amSourced], providers)).toBe(amSourced);
  });

  test('a marker with a link finds its playlist even under another name', () => {
    const lb = local({ id: `listenbrainz-${MBID}`, title: 'Renamed here', source: 'listenbrainz-sync', syncedFrom: { resolver: 'listenbrainz', externalId: MBID } });
    const marked = remote({ name: 'Road Trip', description: `Synced by Parachord from ListenBrainz · https://listenbrainz.org/playlist/${MBID}` });
    expect(findCopyOwner(marked, 'applemusic', [lb], providers)).toBe(lb);
  });

  test('a marker naming another service does not match by name alone', () => {
    const p = local();
    const marked = remote({ description: 'Synced by Parachord from ListenBrainz' });
    expect(findCopyOwner(marked, 'applemusic', [p], providers)).toBeNull();
  });

  test('a playlist someone else owns is never a copy', () => {
    expect(findCopyOwner(remote({ isOwnedByUser: false }), 'applemusic', [local({ source: 'spotify-import' })], providers)).toBeNull();
  });

  test('two same-name candidates decide nothing', () => {
    const a = local({ id: 'spotify-a', syncedFrom: { resolver: 'spotify', externalId: 'a' } });
    const b = local({ id: 'spotify-b', syncedFrom: { resolver: 'spotify', externalId: 'b' } });
    expect(findCopyOwner(remote(), 'applemusic', [a, b], providers)).toBeNull();
  });

  test('a local already linked to this provider, a playlist made here, or one from this provider is not a candidate', () => {
    expect(findCopyOwner(remote(), 'applemusic', [local({ syncedTo: { applemusic: { externalId: 'p.other' } } })], providers)).toBeNull();
    expect(findCopyOwner(remote(), 'applemusic', [local({ id: 'local-1', syncedFrom: null })], providers)).toBeNull();
    expect(findCopyOwner(remote(), 'applemusic', [local({ syncedFrom: { resolver: 'applemusic', externalId: 'p.9' } })], providers)).toBeNull();
  });

  test('names match trimmed and case-folded', () => {
    const p = local({ title: '  road trip ' });
    expect(findCopyOwner(remote({ name: 'ROAD TRIP' }), 'applemusic', [p], providers)).toBe(p);
  });
});
