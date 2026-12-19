/**
 * YouTube 1.1.0 returns its search results, unfiltered (parachord#1258 step 2,
 * parachord#1739): the app picks, with the shared matcher. The plug-in used to
 * hand over the first one, so when a re-uploader's copy came first the app
 * refused it and the artist's own video below it was never seen.
 *
 * The list is only as good as its rows, so this also holds how the results page
 * is read: one video at a time, text decoded, and a refusal never an empty list.
 */
const fs = require('fs');
const path = require('path');
const { ARTIST_CREDIT_VECTORS } = require('../helpers/artist-credit-vectors');
const { pickResolveAnswer } = require('../../sync-providers/resolve-answer');
const { calculateConfidence, MIN_CONFIDENCE_THRESHOLD } = require('../../sync-providers/confidence-scoring');

const axe = JSON.parse(fs.readFileSync(path.join(__dirname, '../../plugins/youtube.axe'), 'utf8'));
const build = (name) => new Function('return ' + axe.implementation[name])();

// Text as YouTube writes it into the page: JSON, with "&" (and "<", ">") escaped.
const text = (s) => JSON.stringify(s).replace(/[&<>]/g, (c) => '\\u00' + c.charCodeAt(0).toString(16));
let nextId = 0;
const video = (channel, title) => ({ id: `video${String(++nextId).padStart(6, '0')}`, channel, title });
const renderer = ({ id, channel, title }) =>
  `{"videoRenderer":{"videoId":"${id}","thumbnail":{"thumbnails":[]},"title":{"runs":[{"text":${text(title)}}]},` +
  `"lengthText":{"simpleText":"3:57"},"ownerText":{"runs":[{"text":${text(channel)}}]}}}`;
const page = (videos) => `<script>var ytInitialData = {"contents":[${videos.map(renderer).join(',')}]};</script>`;

function plugin(html, reply = { ok: true, status: 200 }) {
  const self = { search: build('search'), resolve: build('resolve') };
  const urls = [];
  global.fetch = jest.fn(async (url) => {
    urls.push(url);
    return { ...reply, text: async () => html };
  });
  return { urls, resolve: (artist, title, album = null) => self.resolve(artist, title, album, {}) };
}
const pick = async (videos, artist, title) => {
  const picked = pickResolveAnswer(await plugin(page(videos)).resolve(artist, title), { artist, title });
  return picked && picked.youtubeId;
};

beforeEach(() => {
  ['log', 'warn', 'error'].forEach((m) => jest.spyOn(console, m).mockImplementation(() => {}));
});
afterEach(() => {
  delete global.fetch;
  jest.restoreAllMocks();
});

describe('youtube resolve hands its results to the app', () => {
  test('is the whole list, unfiltered, in YouTube’s order, from one search', async () => {
    const videos = [video('Spectrummaker', 'The xx - Intro'), video('The xx', 'Intro'), video('Someone', 'Else')];
    const p = plugin(page(videos));
    expect((await p.resolve('The xx', 'Intro')).map((r) => r.youtubeId)).toEqual(videos.map((v) => v.id));
    expect(p.urls).toHaveLength(1);
  });

  test('a page with no videos is an empty list', async () => {
    expect(await plugin(page([])).resolve('Nobody', 'Nothing')).toEqual([]);
  });

  test('a re-upload listed first no longer hides the artist’s own video', async () => {
    const own = video('Pink Floyd', 'Pink Floyd - Wish You Were Here (Official Video)');
    expect(await pick([video('chartrand', 'Pink Floyd - Wish You Were Here'), own], 'Pink Floyd', 'Wish You Were Here')).toBe(own.id);
  });

  test('a live or cover version listed first loses to the song', async () => {
    const song = video('Katatonia', 'Katatonia - Leaders (Official Video)');
    expect(await pick([video('Katatonia', 'Leaders (Live)'), song], 'Katatonia', 'Leaders')).toBe(song.id);
  });

  test('only other people’s uploads is no match', async () => {
    expect(await pick([video('Joe', 'Ramones - Judy Is a Punk')], 'Ramones', 'Judy Is a Punk')).toBeNull();
  });

  test.each(ARTIST_CREDIT_VECTORS)(
    'behind a wrong result, %s / %s takes %s / %s exactly when the gate accepts it',
    async (artist, title, resultArtist, resultTitle) => {
      const result = video(resultArtist, resultTitle);
      const accepted = calculateConfidence({ artist, title }, { artist: resultArtist, title: resultTitle }) >= MIN_CONFIDENCE_THRESHOLD;
      expect(await pick([video('Nobody At All', 'Nothing Alike'), result], artist, title)).toBe(accepted ? result.id : null);
    },
  );
});

describe('reading the results page', () => {
  // "&" arrives as \u0026, so an artist with one in their name was never matched.
  test('escaped text is decoded', async () => {
    const boxer = video('Simon & Garfunkel', 'Simon & Garfunkel - The Boxer (Audio)');
    expect(await plugin(page([boxer])).resolve('Simon & Garfunkel', 'The Boxer')).toMatchObject([
      { artist: 'Simon & Garfunkel', title: 'Simon & Garfunkel - The Boxer (Audio)' },
    ]);
    expect(await pick([boxer], 'Simon & Garfunkel', 'The Boxer')).toBe(boxer.id);
  });

  // A quote in a title ended the match early, and the pattern ran on into the
  // next video: its title and channel went on this video's id.
  test('a title with quotes keeps its own video', async () => {
    const videos = [video('"Weird Al" Yankovic', 'Amish "Paradise" Parody'), video('Coolio', 'Gangsta’s Paradise')];
    const rows = await plugin(page(videos)).resolve('Coolio', 'Gangsta’s Paradise');
    expect(rows.map((r) => [r.youtubeId, r.artist, r.title])).toEqual(videos.map((v) => [v.id, v.channel, v.title]));
  });

  test('a video it can’t read is left out, not given the next one’s name', async () => {
    const good = video('Coolio', 'Gangsta’s Paradise');
    const html = page([good]).replace('"contents":[', '"contents":[{"videoRenderer":{"videoId":"unreadable1","thumbnail":{}}},');
    expect((await plugin(html).resolve('Coolio', 'Gangsta’s Paradise')).map((r) => r.youtubeId)).toEqual([good.id]);
  });
});

// An empty list is saved as YouTube not having the song.
describe('a search that didn’t work throws', () => {
  test('refused, with the status the shared queue backs off on', async () => {
    await expect(plugin('', { ok: false, status: 429 }).resolve('Muse', 'Uprising')).rejects.toThrow('429');
    await expect(plugin('', { ok: false, status: 503 }).resolve('Muse', 'Uprising')).rejects.toThrow('503');
  });

  test('offline, or sent in circles by YouTube’s robot check', async () => {
    const p = plugin('');
    global.fetch = jest.fn(async () => { throw new TypeError('Failed to fetch'); });
    await expect(p.resolve('Muse', 'Uprising')).rejects.toThrow('Failed to fetch');
  });

  test('a page that isn’t search results', async () => {
    await expect(plugin('<html>Before you continue to YouTube</html>').resolve('Muse', 'Uprising')).rejects.toThrow('search results');
  });
});

test('the manifest asks for the first apps that accept a list', () => {
  expect(axe.manifest.minAppVersion).toEqual({ desktop: '0.9.15', android: '0.9.14', ios: '0.3.1' });
});
