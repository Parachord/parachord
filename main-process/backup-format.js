// main-process/backup-format.js — the .pcbackup binary format and primitives.
//
// Adopts mobile's `.pcbackup` format as-is (Parachord/parachord#1746,
// Parachord/parachord-mobile#924) so a backup made on a phone opens on desktop
// and vice versa:
//
//   header  "PCBK" | version (1) | PBKDF2 iterations (4, LE) | salt (16)
//   frame   name length (4, LE) | name (UTF-8) | plaintext length (4, LE) |
//           nonce (16) | ciphertext length (4, LE) | ciphertext | HMAC-SHA256 (32)
//
// Each frame's payload is zlib-deflated (RFC 1950), encrypted with AES-256-CTR,
// and authenticated with HMAC-SHA256 over:
//   nameBytes || int32LE(plaintextLength) || nonce || int32LE(ciphertextLength) || ciphertext
//
// Key derivation: PBKDF2-HMAC-SHA256(passphraseUTF8, salt, iterations, 64B);
// first 32 bytes are the cipher key, last 32 bytes are the MAC key.

'use strict';

const nodeCrypto = require('crypto');
const zlib = require('zlib');

const BACKUP_FORMAT = Object.freeze({
  MAGIC: 'PCBK',
  VERSION: 1,
  NAME: 'parachord-backup',
  FILE_EXTENSION: 'pcbackup',
  MIME_TYPE: 'application/octet-stream',
  DEFAULT_ITERATIONS: 600_000,
  MAX_ITERATIONS: 600_000 * 10,
  MIN_PASSPHRASE_LENGTH: 8,
  MAX_FILE_BYTES: 256 * 1024 * 1024,
  MAX_FRAME_PLAINTEXT_BYTES: 64 * 1024 * 1024,
  SALT_BYTES: 16,
  NONCE_BYTES: 16,
  KEY_BYTES: 64,
  CIPHER_KEY_BYTES: 32,
  MAC_KEY_BYTES: 32,
  MAC_BYTES: 32,
  PAGE_ROWS: 500,
  HEADER_BYTES: 4 + 1 + 4 + 16,
});

// Matches mobile's ParachordDb.Schema.version.
const CURRENT_SCHEMA_VERSION = 1;

const BACKUP_FRAMES = Object.freeze({
  MANIFEST: 'manifest',
  SETTINGS: 'settings',
  SECRETS: 'secrets',
  TOMBSTONES: 'tombstones',
  tombstones: (kind) => `tombstones/${String(kind).toLowerCase()}`,
  PLUGINS: 'plugins',
  END: 'end',
  table: (name) => `db/${name}`,
});

// The 14 tables defined by mobile's SQLDelight schema. A backup containing any
// other `db/<table>` is refused with UNKNOWN_TABLE rather than dropping rows.
const KNOWN_DB_TABLES = new Set([
  'tracks',
  'albums',
  'artists',
  'playlists',
  'playlist_tracks',
  'friends',
  'chat_messages',
  'search_history',
  'sync_sources',
  'sync_playlist_link',
  'sync_playlist_source',
  'sync_playlist_baseline',
  'sync_playlist_nway',
  'track_provider_id_cache',
]);

const BACKUP_ERROR_REASONS = Object.freeze({
  NOT_A_BACKUP: 'not_a_backup',
  NEWER_FORMAT: 'newer_format',
  NEWER_SCHEMA: 'newer_schema',
  UNSUPPORTED_WORK_FACTOR: 'unsupported_work_factor',
  NO_MANIFEST: 'no_manifest',
  TRUNCATED: 'truncated',
  UNKNOWN_TABLE: 'unknown_table',
  BAD_FRAME: 'bad_frame',
  UNAVAILABLE: 'unavailable',
  FILE_TOO_LARGE: 'file_too_large',
  PLAYLIST_NOT_FOUND: 'playlist_not_found',
});

class BackupFileError extends Error {
  constructor(reason, cause) {
    super(String(reason || 'bad_frame').replace(/_/g, ' '));
    this.name = 'BackupFileError';
    this.reason = reason;
    if (cause) this.cause = cause;
  }
}

class BackupPassphraseError extends Error {
  constructor() {
    super('wrong passphrase');
    this.name = 'BackupPassphraseError';
    this.reason = 'wrong_passphrase';
  }
}

// ── Primitives ──────────────────────────────────────────────────────

function randomBytes(count) {
  return nodeCrypto.randomBytes(count);
}

function pbkdf2Sha256(passphrase, salt, iterations, keyLength) {
  return nodeCrypto.pbkdf2Sync(Buffer.from(passphrase, 'utf8'), salt, iterations, keyLength, 'sha256');
}

function deflate(data) {
  return zlib.deflateSync(data);
}

function inflate(data, plainSize) {
  if (!Number.isInteger(plainSize) || plainSize < 0 || plainSize > BACKUP_FORMAT.MAX_FRAME_PLAINTEXT_BYTES) {
    throw new BackupFileError(BACKUP_ERROR_REASONS.BAD_FRAME);
  }
  const out = zlib.inflateSync(data, { maxOutputLength: Math.max(plainSize, 1) });
  if (out.length !== plainSize) {
    throw new BackupFileError(BACKUP_ERROR_REASONS.BAD_FRAME);
  }
  return out;
}

function aesCtr(key, nonce, data) {
  const cipher = nodeCrypto.createCipheriv('aes-256-ctr', key, nonce);
  return Buffer.concat([cipher.update(data), cipher.final()]);
}

function hmacSha256(key, data) {
  return nodeCrypto.createHmac('sha256', key).update(data).digest();
}

function constantTimeEquals(a, b) {
  if (!Buffer.isBuffer(a) || !Buffer.isBuffer(b) || a.length !== b.length) return false;
  return nodeCrypto.timingSafeEqual(a, b);
}

function deriveKeys(passphrase, salt, iterations) {
  const master = pbkdf2Sha256(passphrase, salt, iterations, BACKUP_FORMAT.KEY_BYTES);
  return {
    cipherKey: master.subarray(0, BACKUP_FORMAT.CIPHER_KEY_BYTES),
    macKey: master.subarray(BACKUP_FORMAT.CIPHER_KEY_BYTES, BACKUP_FORMAT.KEY_BYTES),
  };
}

function writeInt32LE(value) {
  const buf = Buffer.allocUnsafe(4);
  buf.writeUInt32LE(value >>> 0, 0);
  return buf;
}

function buildMacInput(nameBytes, plaintextLength, nonce, ciphertextLength, ciphertext) {
  return Buffer.concat([
    nameBytes,
    writeInt32LE(plaintextLength),
    nonce,
    writeInt32LE(ciphertextLength),
    ciphertext,
  ]);
}

// ── Archive writer ──────────────────────────────────────────────────

class BackupArchiveWriter {
  constructor(passphrase, { iterations = BACKUP_FORMAT.DEFAULT_ITERATIONS } = {}) {
    if (typeof passphrase !== 'string' || passphrase.length === 0) {
      throw new BackupFileError(BACKUP_ERROR_REASONS.UNAVAILABLE);
    }
    if (!Number.isInteger(iterations) || iterations < 1 || iterations > BACKUP_FORMAT.MAX_ITERATIONS) {
      throw new BackupFileError(BACKUP_ERROR_REASONS.UNSUPPORTED_WORK_FACTOR);
    }
    this.salt = randomBytes(BACKUP_FORMAT.SALT_BYTES);
    const keys = deriveKeys(passphrase, this.salt, iterations);
    this.cipherKey = keys.cipherKey;
    this.macKey = keys.macKey;
    this.frames = 0;

    const header = Buffer.allocUnsafe(BACKUP_FORMAT.HEADER_BYTES);
    header.write(BACKUP_FORMAT.MAGIC, 0, 4, 'utf8');
    header.writeUInt8(BACKUP_FORMAT.VERSION, 4);
    header.writeUInt32LE(iterations, 5);
    this.salt.copy(header, 9);
    this.chunks = [header];
  }

  frame(name, plaintext) {
    const nameBytes = Buffer.from(name, 'utf8');
    const plainBuf = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(plaintext);
    if (plainBuf.length > BACKUP_FORMAT.MAX_FRAME_PLAINTEXT_BYTES) {
      throw new BackupFileError(BACKUP_ERROR_REASONS.BAD_FRAME);
    }
    const compressed = deflate(plainBuf);
    const nonce = randomBytes(BACKUP_FORMAT.NONCE_BYTES);
    const ciphertext = aesCtr(this.cipherKey, nonce, compressed);
    const tag = hmacSha256(
      this.macKey,
      buildMacInput(nameBytes, plainBuf.length, nonce, ciphertext.length, ciphertext),
    );

    this.chunks.push(
      writeInt32LE(nameBytes.length),
      nameBytes,
      writeInt32LE(plainBuf.length),
      nonce,
      writeInt32LE(ciphertext.length),
      ciphertext,
      tag,
    );
    this.frames += 1;
  }

  toBuffer() {
    return Buffer.concat(this.chunks);
  }
}

// ── Archive reader ──────────────────────────────────────────────────

class BytesCursor {
  constructor(buffer) {
    this.buffer = buffer;
    this.position = 0;
  }

  get remaining() {
    return this.buffer.length - this.position;
  }

  get atEnd() {
    return this.position >= this.buffer.length;
  }

  readByte() {
    if (this.remaining < 1) throw new Error('truncated');
    return this.buffer.readUInt8(this.position++);
  }

  readUInt32() {
    if (this.remaining < 4) throw new Error('truncated');
    const value = this.buffer.readUInt32LE(this.position);
    this.position += 4;
    return value;
  }

  readBytes(count) {
    if (!Number.isInteger(count) || count < 0 || this.remaining < count) {
      throw new Error('truncated');
    }
    const slice = this.buffer.subarray(this.position, this.position + count);
    this.position += count;
    return slice;
  }
}

class BackupArchiveReader {
  constructor(bytes, passphrase) {
    const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
    if (buffer.length > BACKUP_FORMAT.MAX_FILE_BYTES) {
      throw new BackupFileError(BACKUP_ERROR_REASONS.FILE_TOO_LARGE);
    }
    this.cursor = new BytesCursor(buffer);
    try {
      const magic = this.cursor.readBytes(BACKUP_FORMAT.MAGIC.length).toString('utf8');
      if (magic !== BACKUP_FORMAT.MAGIC) {
        throw new BackupFileError(BACKUP_ERROR_REASONS.NOT_A_BACKUP);
      }
      const version = this.cursor.readByte();
      if (version > BACKUP_FORMAT.VERSION) {
        throw new BackupFileError(BACKUP_ERROR_REASONS.NEWER_FORMAT);
      }
      if (version < 1) {
        throw new BackupFileError(BACKUP_ERROR_REASONS.NOT_A_BACKUP);
      }
      const iterations = this.cursor.readUInt32();
      if (iterations < 1 || iterations > BACKUP_FORMAT.MAX_ITERATIONS) {
        throw new BackupFileError(BACKUP_ERROR_REASONS.UNSUPPORTED_WORK_FACTOR);
      }
      const salt = this.cursor.readBytes(BACKUP_FORMAT.SALT_BYTES);
      const keys = deriveKeys(String(passphrase || ''), salt, iterations);
      this.cipherKey = keys.cipherKey;
      this.macKey = keys.macKey;
    } catch (err) {
      if (err instanceof BackupFileError) throw err;
      throw new BackupFileError(BACKUP_ERROR_REASONS.NOT_A_BACKUP, err);
    }
  }

  readEach(onFrame) {
    let frames = 0;
    while (!this.cursor.atEnd) {
      let name;
      let plaintext;
      try {
        const nameBytes = this.cursor.readBytes(this.cursor.readUInt32());
        name = nameBytes.toString('utf8');
        const plaintextLength = this.cursor.readUInt32();
        const nonce = this.cursor.readBytes(BACKUP_FORMAT.NONCE_BYTES);
        const ciphertextLength = this.cursor.readUInt32();
        const ciphertext = this.cursor.readBytes(ciphertextLength);
        const tag = this.cursor.readBytes(BACKUP_FORMAT.MAC_BYTES);

        const expected = hmacSha256(
          this.macKey,
          buildMacInput(nameBytes, plaintextLength, nonce, ciphertext.length, ciphertext),
        );
        if (!constantTimeEquals(expected, tag)) {
          throw new BackupPassphraseError();
        }
        if (plaintextLength < 0 || plaintextLength > BACKUP_FORMAT.MAX_FRAME_PLAINTEXT_BYTES) {
          throw new BackupFileError(BACKUP_ERROR_REASONS.BAD_FRAME);
        }
        const compressed = aesCtr(this.cipherKey, nonce, ciphertext);
        plaintext = inflate(compressed, plaintextLength);
      } catch (err) {
        if (err instanceof BackupPassphraseError || err instanceof BackupFileError) {
          throw err;
        }
        // Wrong passphrase and damaged body look the same from outside.
        throw new BackupPassphraseError();
      }
      frames += 1;
      if (onFrame(name, plaintext) === false) return frames;
    }
    return frames;
  }
}

// ── Typed KV settings JSON (matches mobile's KvSnapshotJson) ────────

function encodeKvValue(value) {
  if (typeof value === 'string') return { t: 's', v: value };
  if (typeof value === 'boolean') return { t: 'b', v: value };
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (Number.isInteger(value)) {
      if (value >= -2147483648 && value <= 2147483647) return { t: 'i', v: value };
      return { t: 'l', v: value };
    }
    return { t: 'd', v: value };
  }
  if (Array.isArray(value) && value.every((item) => typeof item === 'string')) {
    return { t: 'a', v: value };
  }
  return null;
}

function encodeKvSnapshot(record) {
  const root = {};
  for (const [key, value] of Object.entries(record || {})) {
    const encoded = encodeKvValue(value);
    if (encoded) root[key] = encoded;
  }
  return Buffer.from(JSON.stringify(root), 'utf8');
}

function decodeKvValue(entry) {
  if (!entry || typeof entry !== 'object') return undefined;
  const { t, v } = entry;
  if (t === 's' && typeof v === 'string') return v;
  if (t === 'b' && typeof v === 'boolean') return v;
  if ((t === 'i' || t === 'l' || t === 'f' || t === 'd') && typeof v === 'number' && Number.isFinite(v)) return v;
  if (t === 'a' && Array.isArray(v) && v.every((item) => typeof item === 'string')) return [...v];
  return undefined;
}

function decodeKvSnapshot(bytes) {
  const raw = JSON.parse(Buffer.from(bytes).toString('utf8'));
  const result = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;
  for (const [key, entry] of Object.entries(raw)) {
    const value = decodeKvValue(entry);
    if (value !== undefined) result[key] = value;
  }
  return result;
}

// ── Database page JSON (matches mobile's DbPageJson) ────────────────

function encodeDbPage(columns, rows) {
  return Buffer.from(JSON.stringify({ columns, rows }), 'utf8');
}

function decodeDbPage(bytes) {
  const raw = JSON.parse(Buffer.from(bytes).toString('utf8'));
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.columns)) {
    return { columns: [], rows: [] };
  }
  const columns = raw.columns.filter((c) => typeof c === 'string');
  if (columns.length === 0 || !Array.isArray(raw.rows)) {
    return { columns, rows: [] };
  }
  const rows = raw.rows.filter(Array.isArray);
  return { columns, rows };
}

function rowsToObjects(columns, rows) {
  const lower = columns.map((c) => c.toLowerCase());
  return rows.map((row) => {
    const obj = {};
    for (let i = 0; i < columns.length; i += 1) {
      obj[lower[i]] = row[i] === undefined ? null : row[i];
    }
    return obj;
  });
}

module.exports = {
  BACKUP_FORMAT,
  CURRENT_SCHEMA_VERSION,
  BACKUP_FRAMES,
  KNOWN_DB_TABLES,
  BACKUP_ERROR_REASONS,
  BackupFileError,
  BackupPassphraseError,
  randomBytes,
  pbkdf2Sha256,
  deflate,
  inflate,
  aesCtr,
  hmacSha256,
  constantTimeEquals,
  BackupArchiveWriter,
  BackupArchiveReader,
  encodeKvValue,
  encodeKvSnapshot,
  decodeKvSnapshot,
  encodeDbPage,
  decodeDbPage,
  rowsToObjects,
};
