/**
 * pickTrackMatch: which search result, if any, is the track that was asked for.
 *
 * Every path that plays a named track (parachord://play, the AI play and
 * queue_add tools, chat links) goes through this. A search result carries its
 * own names, so once it reaches handlePlay it validates against itself: this is
 * the only place that can refuse a wrong song (#1241).
 */

const fs = require('fs');
const path = require('path');
const { pickTrackMatch } = require('../../sync-providers/track-match');

const ROOT = path.join(__dirname, '..', '..');

describe('pickTrackMatch', () => {
  describe('refuses a different song', () => {
    test('the #1241 case: nothing in the results is the requested track', () => {
      const results = [
        { artist: 'The Avett Brothers', title: 'Untitled #4' },
        { artist: 'Someone Else', title: 'Another Song' },
      ];
      expect(pickTrackMatch(results, 'Biohio', 'Happy Me')).toBeNull();
    });

    test('the right title by another artist', () => {
      expect(pickTrackMatch([{ artist: 'Radio Dept.', title: 'Creep' }], 'Radiohead', 'Creep')).toBeNull();
    });

    test('another title by the right artist', () => {
      expect(pickTrackMatch([{ artist: 'Radiohead', title: 'Karma Police' }], 'Radiohead', 'Creep')).toBeNull();
    });

    test('non-Latin names do not collapse into a match', () => {
      expect(pickTrackMatch([{ artist: 'Хлеб', title: 'Молоко' }], 'Хлеб', 'Яйца')).toBeNull();
    });

    test('no results, or a result with no names', () => {
      expect(pickTrackMatch([], 'A', 'B')).toBeNull();
      expect(pickTrackMatch(null, 'A', 'B')).toBeNull();
      expect(pickTrackMatch([{ title: 'B' }, { artist: 'A' }], 'A', 'B')).toBeNull();
    });
  });

  describe('a rehearsal take is another version', () => {
    const studio = { artist: 'Nirvana', title: 'Come As You Are - Album Version', album: 'Nevermind' };
    const rehearsal = {
      artist: 'Nirvana', title: 'Come As You Are (Rehearsal)',
      album: 'MTV Unplugged In New York (Live Acoustic) [25th Anniversary Edition]',
    };

    // Live from iTunes: "(Live Acoustic)" counted as another version and
    // "(Rehearsal)" didn't, so the rehearsal beat the concert's own cut.
    test('it does not beat the concert cut listed above it', () => {
      const concert = {
        artist: 'Nirvana', title: 'Come As You Are (Live Acoustic)',
        album: 'MTV Unplugged In New York (Live Acoustic)',
      };
      expect(pickTrackMatch([concert, rehearsal], 'Nirvana', 'Come as You Are', { album: 'MTV Unplugged in New York' })).toBe(concert);
    });

    test('it does not beat the song itself', () => {
      expect(pickTrackMatch([rehearsal, studio], 'Nirvana', 'Come as You Are')).toBe(studio);
    });

    test('it still plays when asked for by name, or when nothing else matches', () => {
      expect(pickTrackMatch([studio, rehearsal], 'Nirvana', 'Come As You Are (Rehearsal)')).toBe(rehearsal);
      expect(pickTrackMatch([rehearsal], 'Nirvana', 'Come as You Are')).toBe(rehearsal);
    });
  });

  describe('accepts the same song written differently', () => {
    test.each([
      ['case', 'radiohead', 'creep', 'Radiohead', 'Creep'],
      ['a curly apostrophe', 'Queen', 'Don’t Stop Me Now', 'Queen', "Don't Stop Me Now"],
      ['a missing apostrophe', 'Queen', 'Dont Stop Me Now', 'Queen', "Don't Stop Me Now"],
      ['accents', 'Beyoncé', 'Déjà Vu', 'Beyonce', 'Deja Vu'],
      ['punctuation', 'R.E.M.', 'Losing My Religion', 'REM', 'Losing My Religion'],
      ['a catalog suffix', 'Queen', 'Bohemian Rhapsody - Remastered 2011', 'Queen', 'Bohemian Rhapsody'],
      ['a featured artist', 'Drake feat. Rihanna', 'Take Care', 'Drake', 'Take Care'],
      ['a full band name', 'Tom Petty and the Heartbreakers', 'Refugee', 'Tom Petty', 'Refugee'],
      ['non-Latin names', '東京事変', '群青日和', '東京事変', '群青日和'],
    ])('%s', (_label, resultArtist, resultTitle, artist, title) => {
      const result = { artist: resultArtist, title: resultTitle };
      expect(pickTrackMatch([result], artist, title)).toBe(result);
    });
  });

  describe('order of preference', () => {
    test('an exact match beats an earlier partial one', () => {
      const partial = { artist: 'Queen', title: 'Bohemian Rhapsody - 2011 Mix' };
      const exact = { artist: 'Queen', title: 'Bohemian Rhapsody' };
      expect(pickTrackMatch([partial, exact], 'Queen', 'Bohemian Rhapsody')).toBe(exact);
    });

    test('the plain version beats an earlier cover or live cut', () => {
      const live = { artist: 'Radiohead', title: 'Creep (Live)' };
      const plain = { artist: 'Radiohead', title: 'Creep - Remastered' };
      expect(pickTrackMatch([live, plain], 'Radiohead', 'Creep')).toBe(plain);
    });

    test('another version still plays when it is all there is', () => {
      const live = { artist: 'Radiohead', title: 'Creep (Live)' };
      expect(pickTrackMatch([live], 'Radiohead', 'Creep')).toBe(live);
    });

    test('a version the request names is an exact match, not another version', () => {
      const plain = { artist: 'The Strokes', title: 'Take Me Out' };
      const live = { artist: 'The Strokes', title: 'Take Me Out (Live)' };
      expect(pickTrackMatch([plain, live], 'The Strokes', 'Take Me Out (Live)')).toBe(live);
    });

    test('a recording id beats the names', () => {
      const byName = { artist: 'Radiohead', title: 'Creep' };
      const byMbid = { artist: 'Radiohead', title: 'Creep (Acoustic)', mbid: 'abc' };
      expect(pickTrackMatch([byName, byMbid], 'Radiohead', 'Creep', { mbid: 'abc' })).toBe(byMbid);
    });

    test('an ISRC beats the names, ignoring case and spaces', () => {
      const byName = { artist: 'Radiohead', title: 'Creep' };
      const byIsrc = { artist: 'Radiohead', title: 'Creep (Acoustic)', isrc: 'gbayd9200001 ' };
      expect(pickTrackMatch([byName, byIsrc], 'Radiohead', 'Creep', { isrc: 'GBAYD9200001' })).toBe(byIsrc);
    });
  });
});

describe('no play path falls back to the first result', () => {
  const app = fs.readFileSync(path.join(ROOT, 'src/renderer/app.js'), 'utf8');
  const tools = fs.readFileSync(path.join(ROOT, 'tools/dj-tools.js'), 'utf8');

  // A name check followed by `|| results[0]` is the #1241 bug.
  const FALLBACK = /r\.title\?\.toLowerCase\(\)[^;]*?\|\|\s*results\[0\]/;

  test('app.js', () => expect(app).not.toMatch(FALLBACK));
  test('tools/dj-tools.js', () => expect(tools).not.toMatch(FALLBACK));

  test('a parachord://play link that finds nothing leaves the queue alone', () => {
    const start = app.indexOf('// Default: parachord://play?artist=X&title=Y');
    expect(start).toBeGreaterThan(-1);
    const block = app.slice(start, app.indexOf("case 'control':", start));
    const picked = block.indexOf('pickTrackMatch(');
    expect(picked).toBeGreaterThan(-1);
    expect(block.indexOf('clearQueue()')).toBeGreaterThan(picked);
    expect(block.indexOf('exitSpinoffRef.current()')).toBeGreaterThan(picked);
    expect(block.indexOf('deactivateListenAlongRef.current()')).toBeGreaterThan(picked);
  });

  // The handler swapped in a loading placeholder before the switch, which took
  // the current track off the playbar for a link that then found nothing.
  test('a parachord://play link changes nothing while it searches', () => {
    const start = app.indexOf('// Surface a quick acknowledgment toast for commands');
    expect(start).toBeGreaterThan(-1);
    const end = app.indexOf('_protocolLoading: true', start);
    expect(end).toBeGreaterThan(start);
    const guard = app.slice(app.lastIndexOf('if (', app.indexOf('const placeholderTitle', start)), end);
    expect(guard).not.toMatch(/if \(command === 'play'/);
    // album and playlist links still show the placeholder; radio checks its
    // pool plays before replacing anything, so it skips it too (#1319)
    expect(app.slice(start, end)).toMatch(/\['album', 'playlist'\]\.includes\(playKind\)/);
  });

  test('a chat link that finds nothing says so', () => {
    const start = app.indexOf('// The commands chat links handle in-app (CHAT_PARACHORD_COMMANDS).');
    expect(start).toBeGreaterThan(-1);
    const block = app.slice(start, app.indexOf("case 'queue':", start));
    expect(block).toContain('pickTrackMatch(');
    expect(block).toContain('Could not find');
  });
});

describe('the packaged app can load the matcher', () => {
  // package.json build.files excludes src/, and main.js loads tools/dj-tools.js
  // through services/mcp-server.js. A require into src/ from any of these works
  // in dev and jest, then crashes the packaged app at launch.
  test.each([
    'tools/dj-tools.js',
    'tools/queue-add.js',
    'sync-providers/track-match.js',
    'sync-providers/track-variants.js',
    'sync-providers/album-title.js',
    'sync-providers/resolve-answer.js',
  ])('%s requires nothing under src/', (file) => {
    const source = fs.readFileSync(path.join(ROOT, file), 'utf8');
    expect(source).not.toMatch(/require\(['"][^'"]*\bsrc\//);
  });

  // Spotify labels remastered studio tracks ("- 2016 Remaster") while a live
  // album or an outtakes set carries the bare title, so comparing raw titles,
  // the exact tier picked those editions (#1304; Spotify results, Nov 2026).
  describe('a remaster label does not make a title less exact', () => {
    test('a remastered studio track is an exact match for the bare title', () => {
      const studio = { artist: 'Ramones', title: 'Judy Is a Punk - 2016 Remaster' };
      const live = { artist: 'Ramones', title: 'Judy Is a Punk' }; // "It's Alive"
      expect(pickTrackMatch([studio, live], 'Ramones', 'Judy Is a Punk')).toBe(studio);
    });

    test('a remaster beats an outtake ranked above it', () => {
      const outtakes = { artist: 'The Beatles', title: 'Her Majesty - Takes 1-3' };
      const remaster = { artist: 'The Beatles', title: 'Her Majesty - Remastered 2009' };
      expect(pickTrackMatch([outtakes, remaster], 'The Beatles', 'Her Majesty')).toBe(remaster);
    });

    test('a remaster label still counts as exact', () => {
      const remaster = { artist: 'Queen', title: 'Bohemian Rhapsody - Remastered' };
      const bare = { artist: 'Queen', title: 'Bohemian Rhapsody' };
      expect(pickTrackMatch([remaster, bare], 'Queen', 'Bohemian Rhapsody')).toBe(remaster);
    });

    test.each([
      'Creep - Remastered 2008', 'Creep - Remastered', 'Creep - 2016 Remaster', 'Creep (Remastered)',
      'Creep (2011 Remaster)', 'Creep [Remastered 2009]', 'Creep - Remastered Version',
      'Creep - 2003 Digital Remaster', 'Creep （Remastered）',
    ])('%s', (title) => {
      // The competitor carries no version word, so only the exact tier tells them apart.
      const other = { artist: 'Radiohead', title: 'Creep - Session Takes' };
      const labelled = { artist: 'Radiohead', title };
      expect(pickTrackMatch([other, labelled], 'Radiohead', 'Creep')).toBe(labelled);
    });

    test('a requested remaster still matches itself', () => {
      const bare = { artist: 'Radiohead', title: 'Creep' };
      const remaster = { artist: 'Radiohead', title: 'Creep - Remastered 2008' };
      expect(pickTrackMatch([bare, remaster], 'Radiohead', 'Creep - Remastered 2008')).toBe(remaster);
    });

    test('only a trailing remaster label is ignored', () => {
      const inName = { artist: 'X', title: 'Remaster Me Baby' };
      const exact = { artist: 'X', title: 'Remaster' };
      expect(pickTrackMatch([inName, exact], 'X', 'Remaster')).toBe(exact);
    });
  });
});

// The album is a tie-break, never a gate (parachord#1258 step 1). Two
// recordings of one song can share an artist and a title exactly — a studio cut
// and the live album's copy of it, both tagged without a "(Live)" — so the
// names alone can't separate them and the plug-in's order decided which one
// played. Katatonia's "Leaders" played live from Live Consternation while The
// Great Cold Distance sat on the same server.
describe('pickTrackMatch: the album breaks a tie', () => {
  const studio = { artist: 'Katatonia', title: 'Leaders', album: 'The Great Cold Distance' };
  const live = { artist: 'Katatonia', title: 'Leaders', album: 'Live Consternation' };

  test('the requested album wins even when the other recording is listed first', () => {
    expect(pickTrackMatch([live, studio], 'Katatonia', 'Leaders', { album: 'The Great Cold Distance' })).toBe(studio);
    expect(pickTrackMatch([studio, live], 'Katatonia', 'Leaders', { album: 'Live Consternation' })).toBe(live);
  });

  test('no album asked for is no opinion: the plug-in order stands', () => {
    expect(pickTrackMatch([live, studio], 'Katatonia', 'Leaders')).toBe(live);
  });

  test('a library that tags the album its own way still resolves', () => {
    // A hit naming another album is never rejected for that alone.
    const tagged = { artist: 'Katatonia', title: 'Leaders', album: 'Great Cold Distance' };
    expect(pickTrackMatch([tagged], 'Katatonia', 'Leaders', { album: 'The Great Cold Distance' })).toBe(tagged);
    expect(pickTrackMatch([live], 'Katatonia', 'Leaders', { album: 'Viva Emptiness' })).toBe(live);
  });

  test('edition suffixes are not a different album', () => {
    const deluxe = { artist: 'Katatonia', title: 'Leaders', album: 'The Great Cold Distance (Deluxe Edition)' };
    expect(pickTrackMatch([live, deluxe], 'Katatonia', 'Leaders', { album: 'The Great Cold Distance' })).toBe(deluxe);
  });

  test('a hit with no album sits between the two: after one that agrees, before one that disagrees', () => {
    const noAlbum = { artist: 'Katatonia', title: 'Leaders' };
    // After: a plug-in that omits the album (YouTube, some Subsonic views) must
    // not beat a hit naming the album asked for.
    expect(pickTrackMatch([noAlbum, studio], 'Katatonia', 'Leaders', { album: 'The Great Cold Distance' })).toBe(studio);
    // Before: it is still a candidate once nothing agrees.
    expect(pickTrackMatch([live, noAlbum], 'Katatonia', 'Leaders', { album: 'The Great Cold Distance' })).toBe(noAlbum);
  });

  test('a symbol-only album is compared as written, so its own edition still wins', () => {
    const deluxe = { artist: 'Ed Sheeran', title: 'Eraser', album: '÷ (Deluxe)' };
    const live = { artist: 'Ed Sheeran', title: 'Eraser', album: 'Live at Wembley' };
    expect(pickTrackMatch([live, deluxe], 'Ed Sheeran', 'Eraser', { album: '÷' })).toBe(deluxe);
  });

  test('a recording MBID decides whatever case either side tagged it in', () => {
    const tagged = { artist: 'Katatonia', title: 'Leaders', album: 'The Great Cold Distance', mbid: 'ABC-123' };
    const other = { artist: 'Katatonia', title: 'Leaders', album: 'Live Consternation', mbid: 'def-456' };
    expect(pickTrackMatch([other, tagged], 'Katatonia', 'Leaders', { mbid: 'abc-123' })).toBe(tagged);
  });

  test('the same preference inside the containment tiers', () => {
    // No version word on either side, or isOtherVersion would drop one and the
    // test would pass without the album mattering.
    const otherPart = { artist: 'Katatonia', title: 'Leaders - Part 2', album: 'Live Consternation' };
    const wantedPart = { artist: 'Katatonia', title: 'Leaders - Part 1', album: 'The Great Cold Distance' };
    expect(pickTrackMatch([otherPart, wantedPart], 'Katatonia', 'Leaders', { album: 'The Great Cold Distance' })).toBe(wantedPart);
  });

  test('a near-equal album ranks with the equal one, so an untagged copy never wins', () => {
    const untagged = { artist: 'Katatonia', title: 'Leaders' };
    const taggedShorter = { artist: 'Katatonia', title: 'Leaders', album: 'Great Cold Distance' };
    expect(pickTrackMatch([untagged, taggedShorter], 'Katatonia', 'Leaders', { album: 'The Great Cold Distance' }))
      .toBe(taggedShorter);
  });

  test('a joint credit is the same artist however it is joined', () => {
    // containment alone accepts the solo row (it shares the first name), and it
    // used to rank above the joint one (parachord#1258 step 1 review).
    const solo = { artist: 'Erykah Badu', title: 'Breezy' };
    const joint = { artist: 'Erykah Badu, The Alchemist', title: 'Breezy' };
    for (const asked of ['Erykah Badu and The Alchemist', 'Erykah Badu & The Alchemist', 'Erykah Badu, The Alchemist']) {
      expect(pickTrackMatch([solo, joint], asked, 'Breezy')).toBe(joint);
      expect(pickTrackMatch([joint, solo], asked, 'Breezy')).toBe(joint);
    }
    // A different collaboration is not the one asked for.
    const otherJoint = { artist: 'Erykah Badu & Madlib', title: 'Breezy' };
    expect(pickTrackMatch([solo, otherJoint], 'Erykah Badu and The Alchemist', 'Breezy')).toBe(solo);
  });
});
