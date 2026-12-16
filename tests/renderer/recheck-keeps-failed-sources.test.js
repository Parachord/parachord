/**
 * The 24-hour re-check of a track's saved sources (validateCachedSources in
 * app.js) keeps what a service couldn't answer.
 *
 * It asked every service again and kept only what came back: a service that
 * threw, timed out (RESOLVE_BUDGET_MS) or was rate-limited was simply left
 * out, the entry read as "changed", and both the saved sources and the row
 * were replaced with the smaller set. Opening an older playlist showed its
 * matches, then a second later (dozens of re-checks at once, slower services
 * timing out) only Spotify (2026-11-29). An error is never "no results"
 * (CLAUDE.md, "No resolver holds a row").
 *
 * recheckedSources(cached, answered): a service in `answered` replaces its
 * entry (its source, or gone when it answered no match); every other service
 * (it failed, or wasn't asked) keeps what was saved.
 */
const fs = require('fs');
const path = require('path');
const { recheckedSources, sourcesChangedOnRecheck, sourceIdentity } = require('../../src/renderer/lib/playback-helpers');

const src = (id, extra = {}) => ({ id: `${id}-1`, confidence: 0.95, ...extra });
const MISS = { noMatch: true };

describe('recheckedSources', () => {
  const cached = { spotify: src('spotify'), applemusic: src('applemusic'), bandcamp: src('bandcamp'), soundcloud: MISS };

  test('a service that failed keeps its saved source', () => {
    // Only Spotify answered; Apple Music and Bandcamp threw or timed out.
    const out = recheckedSources(cached, { spotify: src('spotify', { confidence: 1 }) });
    expect(Object.keys(out).sort()).toEqual(['applemusic', 'bandcamp', 'soundcloud', 'spotify']);
    expect(out.spotify.confidence).toBe(1);
    expect(out.applemusic).toBe(cached.applemusic);
    expect(sourcesChangedOnRecheck(cached, out)).toBe(false);
  });

  test('a service that answered "no match" drops its source', () => {
    const out = recheckedSources(cached, { spotify: src('spotify'), applemusic: null });
    expect(out.applemusic).toBeUndefined();
    expect(out.bandcamp).toBe(cached.bandcamp);
    expect(sourcesChangedOnRecheck(cached, out)).toBe(true);
  });

  test('a service that newly found it is added', () => {
    const out = recheckedSources(cached, { soundcloud: src('soundcloud') });
    expect(out.soundcloud).toEqual(src('soundcloud'));
    expect(sourcesChangedOnRecheck(cached, out)).toBe(true);
  });

  test('nothing answered: the saved sources, unchanged', () => {
    const out = recheckedSources(cached, {});
    expect(out).toEqual(cached);
    expect(sourcesChangedOnRecheck(cached, out)).toBe(false);
  });

  test('a source whose id changed under the same resolver is a change', () => {
    // A subsonic server that rescanned its library answers the same song
    // under a new id. The resolver set is identical, so this read as
    // "unchanged": the fresh answer was dropped and the dead id re-stamped.
    const cachedSubsonic = { ...cached, subsonic: { ...src('subsonic'), id: 'subsonic-old', subsonicId: 'old' } };
    const freshSubsonic = { ...cached, subsonic: { ...src('subsonic'), id: 'subsonic-new', subsonicId: 'new' } };
    expect(sourcesChangedOnRecheck(cachedSubsonic, freshSubsonic)).toBe(true);
  });

  test('a new confidence on the same source is not a change', () => {
    const cachedSpotify = { ...cached, spotify: src('spotify', { confidence: 0.7 }) };
    const out = recheckedSources(cachedSpotify, { spotify: src('spotify', { confidence: 1 }) });
    expect(sourcesChangedOnRecheck(cachedSpotify, out)).toBe(false);
  });

  test('a source with no id is identified by what names the song', () => {
    const noId = (name) => ({ title: name, artist: 'A', album: '', confidence: 0.95 });
    expect(sourceIdentity(noId('One'))).toBe(sourceIdentity(noId('One')));
    expect(sourceIdentity(noId('One'))).not.toBe(sourceIdentity(noId('Two')));
    // A sentinel is not a source at all.
    expect(sourceIdentity(MISS)).toBe('');
    expect(sourceIdentity(null)).toBe('');
  });

  test('never mutates the saved entry', () => {
    const copy = JSON.parse(JSON.stringify(cached));
    recheckedSources(cached, { applemusic: null, soundcloud: src('soundcloud') });
    expect(cached).toEqual(copy);
  });
});

describe('validateCachedSources records who answered', () => {
  const app = fs.readFileSync(path.join(__dirname, '../../src/renderer/app.js'), 'utf8');
  const start = app.indexOf('const validateCachedSources = async (');
  const body = app.slice(start, app.indexOf('\n  };\n', start));
  test('a result, or no result, is an answer; a throw is not', () => {
    expect(body).toContain('answered[resolver.id] = null;');
    expect(body).toMatch(/answered\[resolver\.id\] = \{ \.\.\.result, confidence \};/);
    expect(body).toContain('const freshSources = recheckedSources(cachedSources, answered);');
  });
  test('the old "only what came back" set is gone', () => {
    expect(body).not.toContain('const freshSources = {};');
  });
});
