// tests/backup/backup-format.test.js — pins desktop's `.pcbackup` cipher and
// framing to the exact RFC / NIST / Android vectors mobile runs in
// BackupArchiveTest.kt, so files written on one platform open on the other.

const {
  BACKUP_FORMAT,
  BACKUP_FRAMES,
  BACKUP_ERROR_REASONS,
  BackupFileError,
  BackupPassphraseError,
  pbkdf2Sha256,
  deflate,
  inflate,
  aesCtr,
  hmacSha256,
  BackupArchiveWriter,
  BackupArchiveReader,
  encodeKvSnapshot,
  decodeKvSnapshot,
  encodeDbPage,
  decodeDbPage,
  rowsToObjects,
} = require('../../main-process/backup-format');

const hex = (text) => Buffer.from(text.replace(/\s+/g, ''), 'hex');
const toHex = (buf) => Buffer.from(buf).toString('hex');

describe('backup-format crypto vectors (mobile parity)', () => {
  test('PBKDF2-HMAC-SHA256 matches RFC 7914 §11 (c=1)', () => {
    const derived = pbkdf2Sha256('password', Buffer.from('salt', 'utf8'), 1, 32);
    expect(toHex(derived)).toBe('120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b');
  });

  test('PBKDF2-HMAC-SHA256 matches c=4096 and non-ASCII UTF-8 passphrase', () => {
    expect(toHex(pbkdf2Sha256('password', Buffer.from('salt', 'utf8'), 4096, 32)))
      .toBe('c5e478d59288c841aa530db6845c4c8d962893a001ce4e11a4963873aa98134a');
    expect(toHex(pbkdf2Sha256('pässwörd-Кино', Buffer.from('salt', 'utf8'), 1, 32)))
      .toBe('5229dd3b9f8e288755113f47a6089849ee139d3300587abe52c1b98df65bbad6');
  });

  test('HMAC-SHA256 matches RFC 4231 case 1', () => {
    const mac = hmacSha256(Buffer.alloc(20, 0x0b), Buffer.from('Hi There', 'utf8'));
    expect(toHex(mac)).toBe('b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7');
  });

  test('AES-256-CTR matches NIST SP 800-38A F.5.5 (all 4 blocks)', () => {
    const key = hex('603deb1015ca71be2b73aef0857d77811f352c073b6108d72d9810a30914dff4');
    const counter = hex('f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff');
    const plaintext = hex(
      '6bc1bee22e409f96e93d7e117393172a'
      + 'ae2d8a571e03ac9c9eb76fac45af8e51'
      + '30c81c46a35ce411e5fbc1191a0a52ef'
      + 'f69f2445df4f9b17ad2b417be66c3710',
    );
    expect(toHex(aesCtr(key, counter, plaintext))).toBe(
      '601ec313775789a5b7a7f504bbf3d228'
      + 'f443e3ca4d62b59aca84e990cacaf5c5'
      + '2b0930daa23de94ce87017ba2d84988d'
      + 'dfc9c58db67aada613c2dd08457941a6',
    );
  });

  test('zlib inflates a stream written by Android java.util.zip.Deflater', () => {
    const vector = hex(
      '78daab562ac948cd4d8dcfcd4f4955b2aa562a51b2522a56d2512a03d2298945d94ab53a4a053989'
      + '954989c9d9f189494530354910352545a5a9b5b500092a162a',
    );
    const expected = '{"theme_mode":{"t":"s","v":"dark"},"playback_abr":{"t":"b","v":true}}';
    expect(inflate(vector, expected.length).toString('utf8')).toBe(expected);
  });

  test('zlib round-trips with RFC 1950 header byte 0x78', () => {
    const text = 'Parachord'.repeat(500);
    const compressed = deflate(Buffer.from(text, 'utf8'));
    expect(compressed[0]).toBe(0x78);
    expect(inflate(compressed, Buffer.byteLength(text, 'utf8')).toString('utf8')).toBe(text);
  });
});

describe('BackupArchiveWriter / BackupArchiveReader', () => {
  test('frames round-trip and header matches PCBK layout', () => {
    const writer = new BackupArchiveWriter('a passphrase', { iterations: 1000 });
    writer.frame(BACKUP_FRAMES.MANIFEST, Buffer.from('{"format":"parachord-backup"}', 'utf8'));
    writer.frame(BACKUP_FRAMES.table('tracks'), Buffer.from('rows', 'utf8'));
    const bytes = writer.toBuffer();

    expect(bytes.subarray(0, 4).toString('utf8')).toBe('PCBK');
    expect(bytes.readUInt8(4)).toBe(BACKUP_FORMAT.VERSION);
    expect(bytes.readUInt32LE(5)).toBe(1000);

    const seen = [];
    const count = new BackupArchiveReader(bytes, 'a passphrase').readEach((name, payload) => {
      seen.push([name, payload.toString('utf8')]);
      return true;
    });
    expect(count).toBe(2);
    expect(seen).toEqual([
      [BACKUP_FRAMES.MANIFEST, '{"format":"parachord-backup"}'],
      [BACKUP_FRAMES.table('tracks'), 'rows'],
    ]);
  });

  test('compresses and encrypts payload', () => {
    const plaintext = Buffer.from('x'.repeat(20_000), 'utf8');
    const writer = new BackupArchiveWriter('passphrase-1', { iterations: 1000 });
    writer.frame(BACKUP_FRAMES.SETTINGS, plaintext);
    const bytes = writer.toBuffer();
    expect(bytes.length).toBeLessThan(plaintext.length / 4);
    expect(bytes.includes(Buffer.from('xxxx'))).toBe(false);
  });

  test('refuses wrong passphrase', () => {
    const writer = new BackupArchiveWriter('right-passphrase', { iterations: 1000 });
    writer.frame(BACKUP_FRAMES.MANIFEST, Buffer.from('{}', 'utf8'));
    const bytes = writer.toBuffer();
    expect(() => new BackupArchiveReader(bytes, 'wrong-passphrase').readEach(() => true))
      .toThrow(BackupPassphraseError);
  });

  test('refuses tampered ciphertext', () => {
    const writer = new BackupArchiveWriter('right-passphrase', { iterations: 1000 });
    writer.frame(BACKUP_FRAMES.MANIFEST, Buffer.from('{"a":1}', 'utf8'));
    const bytes = Buffer.from(writer.toBuffer());
    bytes[bytes.length - 20] ^= 0x01;
    expect(() => new BackupArchiveReader(bytes, 'right-passphrase').readEach(() => true))
      .toThrow(BackupPassphraseError);
  });

  test('refuses renamed frame', () => {
    const writer = new BackupArchiveWriter('passphrase-1', { iterations: 1000 });
    writer.frame(BACKUP_FRAMES.MANIFEST, Buffer.from('{}', 'utf8'));
    const bytes = Buffer.from(writer.toBuffer());
    bytes[BACKUP_FORMAT.HEADER_BYTES + 4] = 'X'.charCodeAt(0);
    expect(() => new BackupArchiveReader(bytes, 'passphrase-1').readEach(() => true))
      .toThrow(BackupPassphraseError);
  });

  test('refuses tampered plaintext length', () => {
    const writer = new BackupArchiveWriter('passphrase-1', { iterations: 1000 });
    writer.frame(BACKUP_FRAMES.MANIFEST, Buffer.from('{}', 'utf8'));
    const bytes = Buffer.from(writer.toBuffer());
    const plaintextLengthAt = BACKUP_FORMAT.HEADER_BYTES + 4 + BACKUP_FRAMES.MANIFEST.length;
    bytes[plaintextLengthAt] = 0xff;
    expect(() => new BackupArchiveReader(bytes, 'passphrase-1').readEach(() => true))
      .toThrow(BackupPassphraseError);
  });

  test('refuses absurd work factor without hanging', () => {
    const writer = new BackupArchiveWriter('passphrase-1', { iterations: 1000 });
    writer.frame(BACKUP_FRAMES.MANIFEST, Buffer.from('{}', 'utf8'));
    const bytes = Buffer.from(writer.toBuffer());
    bytes.writeUInt32LE(BACKUP_FORMAT.MAX_ITERATIONS + 1, 5);
    try {
      new BackupArchiveReader(bytes, 'passphrase-1');
      throw new Error('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(BackupFileError);
      expect(err.reason).toBe(BACKUP_ERROR_REASONS.UNSUPPORTED_WORK_FACTOR);
    }
  });

  test('refuses newer format version', () => {
    const writer = new BackupArchiveWriter('passphrase-1', { iterations: 1000 });
    writer.frame(BACKUP_FRAMES.MANIFEST, Buffer.from('{}', 'utf8'));
    const bytes = Buffer.from(writer.toBuffer());
    bytes.writeUInt8(BACKUP_FORMAT.VERSION + 1, 4);
    try {
      new BackupArchiveReader(bytes, 'passphrase-1');
      throw new Error('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(BackupFileError);
      expect(err.reason).toBe(BACKUP_ERROR_REASONS.NEWER_FORMAT);
    }
  });

  test('refuses non-backup file and truncated file', () => {
    expect(() => new BackupArchiveReader(Buffer.from('not a backup file'), 'x'))
      .toThrow(BackupFileError);

    const writer = new BackupArchiveWriter('passphrase-1', { iterations: 1000 });
    writer.frame(BACKUP_FRAMES.MANIFEST, Buffer.from('{}', 'utf8'));
    writer.frame(BACKUP_FRAMES.SETTINGS, Buffer.from('{"a":"b"}', 'utf8'));
    const bytes = writer.toBuffer();
    expect(() => new BackupArchiveReader(bytes.subarray(0, bytes.length - 10), 'passphrase-1').readEach(() => true))
      .toThrow(BackupPassphraseError);
  });

  test('supports early stop during readEach', () => {
    const writer = new BackupArchiveWriter('passphrase-1', { iterations: 1000 });
    writer.frame(BACKUP_FRAMES.MANIFEST, Buffer.from('one', 'utf8'));
    writer.frame(BACKUP_FRAMES.SETTINGS, Buffer.from('two', 'utf8'));
    let seen = 0;
    const frames = new BackupArchiveReader(writer.toBuffer(), 'passphrase-1').readEach(() => {
      seen += 1;
      return false;
    });
    expect(frames).toBe(1);
    expect(seen).toBe(1);
  });
});

describe('KV snapshot and DB page JSON', () => {
  test('encodes and decodes typed settings matching mobile schema', () => {
    const input = {
      theme_preference: 'dark',
      playback_abr: true,
      sort_albums: 2,
      spotify_authorized_at: 1_763_000_000_000,
      ratio: 1.5,
      active_resolvers: ['spotify', 'bandcamp'],
      greeting: 'Кино — Группа крови',
    };
    const encoded = encodeKvSnapshot(input);
    const raw = JSON.parse(encoded.toString('utf8'));
    expect(raw.theme_preference).toEqual({ t: 's', v: 'dark' });
    expect(raw.playback_abr).toEqual({ t: 'b', v: true });
    expect(raw.sort_albums).toEqual({ t: 'i', v: 2 });
    expect(raw.spotify_authorized_at).toEqual({ t: 'l', v: 1_763_000_000_000 });
    expect(raw.ratio).toEqual({ t: 'd', v: 1.5 });
    expect(raw.active_resolvers).toEqual({ t: 'a', v: ['spotify', 'bandcamp'] });
    expect(decodeKvSnapshot(encoded)).toEqual(input);
  });

  test('encodes and decodes DB pages keeping nulls and case-insensitive columns', () => {
    const encoded = encodeDbPage(
      ['id', 'trackTitle', 'duration'],
      [['t1', 'Song', 245000], ['t2', 'Other', null]],
    );
    const decoded = decodeDbPage(encoded);
    expect(rowsToObjects(decoded.columns, decoded.rows)).toEqual([
      { id: 't1', tracktitle: 'Song', duration: 245000 },
      { id: 't2', tracktitle: 'Other', duration: null },
    ]);
  });
});
