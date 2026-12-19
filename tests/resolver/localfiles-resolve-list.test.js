/**
 * Local Files 1.3.0 returns every file that could be the track (parachord#1258
 * step 2, parachord#1739): the app picks, with the shared matcher. The plug-in
 * used to hand over the database's first row, without its ISRC.
 *
 * Run end to end: the plug-in, the local-files service and a real SQLite file.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ARTIST_CREDIT_VECTORS } = require('../helpers/artist-credit-vectors');
const { pickResolveAnswer } = require('../../sync-providers/resolve-answer');
const { calculateConfidence, MIN_CONFIDENCE_THRESHOLD } = require('../../sync-providers/confidence-scoring');
const LocalFilesDatabase = require('../../local-files/database');
const LocalFilesService = require('../../local-files');

const axe = JSON.parse(fs.readFileSync(path.join(__dirname, '../../plugins/localfiles.axe'), 'utf8'));
const pluginResolve = new Function('return ' + axe.implementation.resolve)();

let dir;
let db;
let resolveArt;
let nextFile = 0;

const add = (artist, title, album = null, extra = {}) => {
  const filePath = `/music/${++nextFile}.flac`;
  db.insertTrack({ filePath, title, artist, album, duration: 200, trackNumber: 1, discNumber: 1, ...extra });
  return filePath;
};
const resolve = (artist, title, album = null) => pluginResolve.call({}, artist, title, album, {});
const pick = async (artist, title, album, ids = {}) => {
  const picked = pickResolveAnswer(await resolve(artist, title, album), { artist, title, album, ...ids });
  return picked && picked.filePath;
};

beforeEach(() => {
  ['log', 'warn', 'error'].forEach((m) => jest.spyOn(console, m).mockImplementation(() => {}));
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parachord-lf-resolve-'));
  db = new LocalFilesDatabase(dir).init();
  resolveArt = jest.fn(async () => 'file:///art.jpg');
  const service = Object.assign(Object.create(LocalFilesService.prototype), { db, albumArt: { resolveArt, cacheDir: dir } });
  global.window = { electron: { localFiles: { resolve: (params) => service.resolve(params) } } };
});
afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
  delete global.window;
  jest.restoreAllMocks();
});

describe('localfiles resolve hands its files to the app', () => {
  test('every copy of the song, with what the app picks and plays by', async () => {
    const live = add('Katatonia', 'Leaders', 'Live Consternation');
    const studio = add('Katatonia', 'Leaders', 'The Great Cold Distance', { isrc: 'GBCQV0600012' });
    add('Katatonia', 'Another Song', 'The Great Cold Distance');
    const rows = await resolve('Katatonia', 'Leaders');
    expect(rows.map((r) => r.filePath).sort()).toEqual([live, studio].sort());
    expect(rows.find((r) => r.filePath === studio)).toMatchObject({
      title: 'Leaders', artist: 'Katatonia', album: 'The Great Cold Distance', isrc: 'GBCQV0600012',
      fileUrl: `file://${studio}`, duration: 200, albumArt: 'file:///art.jpg',
    });
  });

  test('nothing like it in the library is an empty list', async () => {
    add('Katatonia', 'Leaders');
    expect(await resolve('Nobody', 'Nothing')).toEqual([]);
    expect(await resolve('Katatonia', '!!!')).toEqual([]);
  });

  test('a lookup that failed throws: an empty list is saved as not in the library', async () => {
    window.electron.localFiles.resolve = async () => { throw new Error('database is locked'); };
    await expect(resolve('Katatonia', 'Leaders')).rejects.toThrow('database is locked');
  });

  test('the album asked for, also when the file’s album carries an edition label', async () => {
    const live = add('Katatonia', 'Leaders', 'Live Consternation');
    const studio = add('Katatonia', 'Leaders', 'The Great Cold Distance (Deluxe Edition)');
    expect(await pick('Katatonia', 'Leaders', 'The Great Cold Distance')).toBe(studio);
    expect(await pick('Katatonia', 'Leaders', 'Live Consternation')).toBe(live);
  });

  test('an ISRC settles it without the album', async () => {
    add('Katatonia', 'Leaders', 'Live Consternation');
    const studio = add('Katatonia', 'Leaders', 'The Great Cold Distance', { isrc: 'GBCQV0600012' });
    expect(await pick('Katatonia', 'Leaders', null, { isrc: 'GBCQV0600012' })).toBe(studio);
  });

  test('a remastered studio file is offered behind many live ones', async () => {
    for (let i = 0; i < 8; i++) add('Ramones', 'Judy Is a Punk', `Live ${i}`);
    const studio = add('Ramones', 'Judy Is a Punk - 2016 Remaster', 'Ramones');
    expect(await pick('Ramones', 'Judy Is a Punk', 'Ramones')).toBe(studio);
  });

  test('covers are read for the likeliest few, not every copy', async () => {
    for (let i = 0; i < 12; i++) add('Ramones', 'Judy Is a Punk', `Live ${i}`);
    expect(await resolve('Ramones', 'Judy Is a Punk')).toHaveLength(12);
    expect(resolveArt).toHaveBeenCalledTimes(5);
  });
});

describe('a file is found by every name the app would accept', () => {
  test.each([
    ...ARTIST_CREDIT_VECTORS,
    ['Ramones', 'Judy Is a Punk - 2016 Remaster', 'Ramones', 'Judy Is a Punk'],
    ['AC DC', 'Back in Black', 'AC/DC', 'Back in Black'],
    ['Björk', 'Jóga', 'Bjork', 'Joga'],
  ])('%s / %s takes a file tagged %s / %s exactly when the gate accepts it', async (artist, title, fileArtist, fileTitle) => {
    add('Nobody At All', 'Nothing Alike');
    const file = add(fileArtist, fileTitle);
    const accepted = calculateConfidence({ artist, title }, { artist: fileArtist, title: fileTitle }) >= MIN_CONFIDENCE_THRESHOLD;
    expect(await pick(artist, title)).toBe(accepted ? file : null);
  });

  test('a song named like a common word still comes back, whoever else recorded one', async () => {
    for (let i = 0; i < 200; i++) add(`Band ${i}`, 'Hello');
    const file = add('Simon & Garfunkel', 'Hello');
    expect(await pick('Simon and Garfunkel', 'Hello')).toBe(file);
  });
});

test('the manifest asks for the first apps that accept a list', () => {
  expect(axe.manifest.minAppVersion).toEqual({ desktop: '0.9.15', android: '0.9.14', ios: '0.3.1' });
});
