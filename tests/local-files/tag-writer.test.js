/**
 * Writing the tags edited in the tag editor to the audio file.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const mm = require('music-metadata');
const { writeTags } = require('../../local-files/tag-writer');
const MetadataReader = require('../../local-files/metadata-reader');

// MPEG-1 Layer 3, 128 kbps, 44.1 kHz: frames of 417 bytes
const mp3Audio = () => {
  const frame = Buffer.alloc(417);
  frame.writeUInt32BE(0xfffb9000, 0);
  return Buffer.concat(Array.from({ length: 8 }, () => frame));
};

const id3v23TextFrame = (id, text) => {
  const value = Buffer.concat([Buffer.from([0]), Buffer.from(text, 'latin1')]);
  const header = Buffer.alloc(10);
  header.write(id, 0, 'latin1');
  header.writeUInt32BE(value.length, 4);
  return Buffer.concat([header, value]);
};

const id3v23Tag = (...frames) => {
  const body = Buffer.concat(frames);
  const header = Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, body.length >> 7, body.length & 0x7f]);
  return Buffer.concat([header, body]);
};

// 16-bit mono PCM, 8 kHz
const wavAudio = () => {
  const data = Buffer.alloc(800);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8, 'latin1');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(8000, 24);
  header.writeUInt32LE(16000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
};

const aiffAudio = () => {
  const common = Buffer.alloc(26);
  common.write('COMM', 0, 'latin1');
  common.writeUInt32BE(18, 4);
  common.writeUInt16BE(1, 8);
  const form = Buffer.alloc(12);
  form.write('FORM', 0, 'latin1');
  form.writeUInt32BE(4 + common.length, 4);
  form.write('AIFF', 8, 'latin1');
  return Buffer.concat([form, common]);
};

describe('writeTags', () => {
  let dir;
  const fixture = (name, bytes) => {
    const filePath = path.join(dir, name);
    fs.writeFileSync(filePath, bytes);
    return filePath;
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parachord tag-writer '));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  test('writes the edited fields and a front cover to an untagged MP3', async () => {
    const filePath = fixture('track.mp3', mp3Audio());
    const cover = { data: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), format: 'image/jpeg' };

    await expect(
      writeTags(filePath, { title: 'Title', artist: 'Artist', album: 'Album', trackNumber: '3', year: '1999' }, cover)
    ).resolves.toBe(true);

    const { common } = await mm.parseFile(filePath);
    expect(common).toMatchObject({ title: 'Title', artist: 'Artist', album: 'Album', trackNumber: 3, year: 1999 });
    expect(common.picture).toHaveLength(1);
    expect(common.picture[0]).toMatchObject({ format: 'image/jpeg', type: 'Cover (front)' });
    expect(Buffer.from(common.picture[0].data)).toEqual(cover.data);
  });

  test('keeps the fields which are not edited', async () => {
    const filePath = fixture('track.mp3', mp3Audio());
    await writeTags(filePath, { title: 'Title', artist: 'Artist', year: 1999 });

    await writeTags(filePath, { title: 'New title' });

    const { common } = await mm.parseFile(filePath);
    expect(common).toMatchObject({ title: 'New title', artist: 'Artist', year: 1999 });
  });

  test('keeps the fields of an ID3v2.3 tag which the editor does not show', async () => {
    const tag = id3v23Tag(
      id3v23TextFrame('TIT2', 'Old title'),
      id3v23TextFrame('TPE2', 'Album artist'),
      id3v23TextFrame('TYER', '1987'),
      id3v23TextFrame('TCON', 'Rock')
    );
    const filePath = fixture('track.mp3', Buffer.concat([tag, mp3Audio()]));

    await expect(writeTags(filePath, { title: 'New title', year: 2001 })).resolves.toBe(true);

    const { common, format } = await mm.parseFile(filePath);
    expect(format.tagTypes).toEqual(['ID3v2.4']);
    expect(common).toMatchObject({ title: 'New title', albumArtist: 'Album artist', year: 2001, genres: ['Rock'] });
  });

  test('the library reader reads back what was written', async () => {
    const tag = id3v23Tag(
      id3v23TextFrame('TPE2', 'Album artist'),
      id3v23TextFrame('TPOS', '2/3'),
      id3v23TextFrame('TCON', 'Rock'),
      id3v23TextFrame('TSRC', 'usrc17607839')
    );
    const filePath = fixture('track.mp3', Buffer.concat([tag, mp3Audio()]));
    await writeTags(filePath, { title: 'Title', artist: 'Artist', album: 'Album', trackNumber: 7, year: 2001 });

    await expect(MetadataReader.readFile(filePath)).resolves.toMatchObject({
      title: 'Title',
      artist: 'Artist',
      album: 'Album',
      albumArtist: 'Album artist',
      trackNumber: 7,
      discNumber: 2,
      year: 2001,
      genre: 'Rock',
      isrc: 'USRC17607839',
      hasEmbeddedArt: false
    });
  });

  test('writes tags to formats other than MP3', async () => {
    const filePath = fixture('track.wav', wavAudio());

    await expect(writeTags(filePath, { title: 'Title', artist: 'Artist' })).resolves.toBe(true);

    const { common, format } = await mm.parseFile(filePath);
    expect(format.container).toBe('WAVE');
    expect(common).toMatchObject({ title: 'Title', artist: 'Artist' });
  });

  test('reports a format which cannot be written and leaves the file as it is', async () => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    const bytes = aiffAudio();
    const filePath = fixture('track.aiff', bytes);

    await expect(writeTags(filePath, { title: 'Title' })).resolves.toBe(false);

    expect(fs.readFileSync(filePath)).toEqual(bytes);
  });
});
