/**
 * A playlist's cover is a plain image URL (plain-cover.js): one that carries
 * an account credential (a user and password, a token, password, API key, JWT
 * or session parameter, Subsonic's user-and-token pair) is never kept on a
 * playlist record. A signed image URL is kept: its signature grants the
 * image, not the account. The playlist store enforces it on every
 * write and cleans records already stored on load; the import never sets one.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { isCredentialCoverUrl, withoutCredentialCover } = require('../../plain-cover');
const { createPlaylistStore, fileNameFor } = require('../../main-process/playlist-store');

const PLAIN = 'https://i.scdn.co/image/ab67616d0000b273';
const SERVER = 'http://192.168.1.5:32400/playlists/12/composite/1?X-Plex-Token=SECRET';
const SUBSONIC = 'https://music.example/rest/getCoverArt.view?id=1&u=alice&t=abc&s=xyz';
const USERINFO = 'https://alice:pw@music.example/cover.jpg';

describe('isCredentialCoverUrl', () => {
  test('a credential in the query or the address', () => {
    expect(isCredentialCoverUrl(SERVER)).toBe(true);
    expect(isCredentialCoverUrl(SUBSONIC)).toBe(true);
    expect(isCredentialCoverUrl(USERINFO)).toBe(true);
  });
  test('a Jellyfin key, a JWT', () => {
    expect(isCredentialCoverUrl('https://jf.example/Items/1/Images/Primary?api_key=K')).toBe(true);
    expect(isCredentialCoverUrl('https://x/cover.jpg?jwt=abc')).toBe(true);
  });
  test('a signed image URL is kept (Apple Music\'s playlist covers, a signed bucket, a cache-buster)', () => {
    expect(isCredentialCoverUrl('https://is1-ssl.mzstatic.com/image/thumb/a/b/300x300SC.jpg?c1=a&c2=b&c3=c&c4=d&signature=z&t=1&tc=2&vkey=3')).toBe(false);
    expect(isCredentialCoverUrl('https://bucket.s3.amazonaws.com/c.jpg?X-Amz-Credential=AKIA&X-Amz-Signature=abc&X-Amz-Expires=60')).toBe(false);
    expect(isCredentialCoverUrl('https://cdn.example/c.jpg?Signature=x&Key-Pair-Id=y&Expires=1')).toBe(false);
    expect(isCredentialCoverUrl('https://x/cover.jpg?t=1700000000')).toBe(false);
  });
  test('a plain image URL, a data URI, nothing', () => {
    expect(isCredentialCoverUrl(PLAIN)).toBe(false);
    expect(isCredentialCoverUrl('https://x/cover.jpg?width=600')).toBe(false);
    expect(isCredentialCoverUrl('data:image/png;base64,AAAA')).toBe(false);
    expect(isCredentialCoverUrl('')).toBe(false);
    expect(isCredentialCoverUrl(null)).toBe(false);
    expect(isCredentialCoverUrl('not a url')).toBe(false);
  });
});

describe('withoutCredentialCover', () => {
  const xspf = (img) => `<?xml version="1.0"?>\n<playlist>\n  <title>Road trip</title>\n${img ? `  <image>${img.replace(/&/g, '&amp;')}</image>\n` : ''}  <date>x</date>\n  <trackList>\n    <track><image>${PLAIN}</image></track>\n  </trackList>\n</playlist>`;
  test('a clean record is returned as is', () => {
    const p = { id: 'a', coverArt: PLAIN, xspf: xspf(PLAIN) };
    expect(withoutCredentialCover(p)).toBe(p);
    expect(withoutCredentialCover(null)).toBe(null);
  });
  test('the cover goes, and the document\'s playlist-level <image> with it; nothing else changes', () => {
    const p = { id: 'a', title: 'Road trip', coverArt: SERVER, xspf: xspf(SERVER), tracks: [{ title: 't' }] };
    const out = withoutCredentialCover(p);
    expect(out).not.toBe(p);
    expect(out.coverArt).toBeUndefined();
    expect(out.xspf).not.toContain('SECRET');
    expect(out.xspf).toContain(`<track><image>${PLAIN}</image></track>`); // a track's own art stays
    expect(out.xspf).toContain('<date>x</date>');
    expect(out.tracks).toBe(p.tracks);
    expect(p.coverArt).toBe(SERVER); // never mutates
  });
  test('a plain cover with a credential-bearing <image> in its document: only the document changes', () => {
    const p = { id: 'a', coverArt: PLAIN, xspf: xspf(SUBSONIC) };
    const out = withoutCredentialCover(p);
    expect(out.coverArt).toBe(PLAIN);
    expect(out.xspf).not.toContain('getCoverArt');
  });
});

describe('the playlist store', () => {
  let dir;
  const open = () => createPlaylistStore({ dir, log: () => {}, now: () => 1000 });
  beforeEach(() => { dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'playlist-cover-')), 'playlists'); });
  afterEach(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true }));

  test('never writes one', () => {
    const s = open();
    s.set([{ id: 'a', title: 'A', coverArt: SERVER, tracks: [] }, { id: 'b', title: 'B', coverArt: PLAIN, tracks: [] }]);
    expect(fs.readFileSync(path.join(dir, fileNameFor('a')), 'utf8')).not.toContain('SECRET');
    expect(s.get().map((p) => p.coverArt)).toEqual([undefined, PLAIN]);
    expect(open().get().map((p) => p.coverArt)).toEqual([undefined, PLAIN]);
  });

  test('cleans records stored before, on load, and writes them back', () => {
    // Write the old record straight to disk, the way an older version left it.
    open().set([{ id: 'a', title: 'A', tracks: [] }, { id: 'b', title: 'B', coverArt: PLAIN, tracks: [] }]);
    const file = path.join(dir, fileNameFor('a'));
    fs.writeFileSync(file, JSON.stringify({ id: 'a', title: 'A', coverArt: SERVER, tracks: [] }));
    const before = fs.readFileSync(path.join(dir, fileNameFor('b')), 'utf8');
    const s = open();
    expect(s.get().map((p) => p.coverArt)).toEqual([undefined, PLAIN]);
    expect(fs.readFileSync(file, 'utf8')).not.toContain('SECRET');
    expect(fs.readFileSync(path.join(dir, fileNameFor('b')), 'utf8')).toBe(before); // a clean one isn't rewritten
  });
});

test('the link import never sets one', () => {
  const app = fs.readFileSync(path.join(__dirname, '../../src/renderer/app.js'), 'utf8');
  expect(app).toContain(".find(a => typeof a === 'string' && a.trim() && !isCredentialCoverUrl(a)) || null;");
});

test('savePlaylist (one playlist\'s write) never writes one either', () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'playlist-cover-one-')), 'playlists');
  try {
    const s = createPlaylistStore({ dir, log: () => {}, now: () => 1000 });
    const saved = s.savePlaylist({ id: 'a', title: 'A', coverArt: SERVER, tracks: [] });
    expect(saved.coverArt).toBeUndefined();
    expect(fs.readFileSync(path.join(dir, fileNameFor('a')), 'utf8')).not.toContain('SECRET');
    expect(s.getPlaylist('a').coverArt).toBeUndefined();
  } finally {
    fs.rmSync(path.dirname(dir), { recursive: true, force: true });
  }
});
