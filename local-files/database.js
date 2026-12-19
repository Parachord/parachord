const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const { validateResolvedTrack } = require('../sync-providers/confidence-scoring');

const SEARCH_MAX_WORDS = 32;

// The most copies of one song resolve() hands over, as search() caps its rows.
const RESOLVE_MAX_ROWS = 50;

// Bump when normalize() changes: the normalized columns are stored, and a file
// that hasn't changed is never scanned again, so every row is rewritten once.
const NORMALIZED_COLUMNS_VERSION = 1;

class LocalFilesDatabase {
  constructor(userDataPath) {
    this.dbPath = path.join(userDataPath, 'local-files.db');
    this.db = null;
  }

  init() {
    // Ensure directory exists
    const dir = path.dirname(this.dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    this.db = new Database(this.dbPath);
    this.db.pragma('journal_mode = WAL');
    this.createTables();
    return this;
  }

  createTables() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS tracks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        file_path TEXT UNIQUE NOT NULL,
        file_hash TEXT,
        modified_at INTEGER,

        title TEXT NOT NULL,
        artist TEXT,
        album TEXT,
        album_artist TEXT,
        track_number INTEGER,
        disc_number INTEGER,
        year INTEGER,
        genre TEXT,
        duration REAL,
        isrc TEXT,

        format TEXT,
        bitrate INTEGER,
        sample_rate INTEGER,

        has_embedded_art INTEGER DEFAULT 0,
        folder_art_path TEXT,
        musicbrainz_art_url TEXT,

        musicbrainz_track_id TEXT,
        musicbrainz_artist_id TEXT,
        musicbrainz_release_id TEXT,
        enriched_at INTEGER,

        indexed_at INTEGER NOT NULL,

        title_normalized TEXT,
        artist_normalized TEXT,
        album_normalized TEXT
      );

      CREATE TABLE IF NOT EXISTS watch_folders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        path TEXT UNIQUE NOT NULL,
        enabled INTEGER DEFAULT 1,
        last_scan_at INTEGER,
        track_count INTEGER DEFAULT 0
      );

      CREATE INDEX IF NOT EXISTS idx_tracks_artist ON tracks(artist_normalized);
      CREATE INDEX IF NOT EXISTS idx_tracks_title ON tracks(title_normalized);
      CREATE INDEX IF NOT EXISTS idx_tracks_album ON tracks(album_normalized);
      CREATE INDEX IF NOT EXISTS idx_tracks_file_path ON tracks(file_path);
    `);

    // Idempotent migration for existing DBs created before the `isrc`
    // column existed. CREATE TABLE IF NOT EXISTS above is a no-op for
    // them, so the column has to be added explicitly. PRAGMA check
    // keeps this safe to run on every startup.
    const columns = this.db.prepare("PRAGMA table_info(tracks)").all();
    if (!columns.some(c => c.name === 'isrc')) {
      this.db.exec("ALTER TABLE tracks ADD COLUMN isrc TEXT");
    }

    this.rewriteNormalizedColumns();
  }

  // Runs once per NORMALIZED_COLUMNS_VERSION, in one transaction. If it fails,
  // the rows keep their old values and the next start tries again; a library
  // that searches less well beats one that doesn't open.
  rewriteNormalizedColumns() {
    if (this.db.pragma('user_version', { simple: true }) >= NORMALIZED_COLUMNS_VERSION) return;
    try {
      const rows = this.db.prepare(`
        SELECT id, title, artist, album, title_normalized, artist_normalized, album_normalized
        FROM tracks
      `).all();
      const update = this.db.prepare(`
        UPDATE tracks SET title_normalized = ?, artist_normalized = ?, album_normalized = ? WHERE id = ?
      `);
      this.db.transaction(() => {
        for (const row of rows) {
          const title = this.normalize(row.title);
          const artist = this.normalize(row.artist);
          const album = this.normalize(row.album);
          if (title !== row.title_normalized || artist !== row.artist_normalized || album !== row.album_normalized) {
            update.run(title, artist, album, row.id);
          }
        }
        this.db.pragma(`user_version = ${NORMALIZED_COLUMNS_VERSION}`);
      })();
    } catch (err) {
      console.warn('[LocalFiles] Could not rewrite the normalized columns:', err.message);
    }
  }

  // Folds a name the way the match gate does (normalizeStr in
  // sync-providers/confidence-scoring.js), keeping the spaces: lower case, no
  // accents, letters and digits of any script. It used to keep only ASCII, so
  // "光" was stored and searched as nothing and matched every row, and "Björk"
  // was stored as "bjrk", which the plain spelling the gate accepts couldn't
  // find. No LIKE wildcard survives this.
  normalize(str) {
    if (!str) return '';
    return str
      .toLowerCase()
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .replace(/[^\p{L}\p{N}\s]/gu, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // Watch folder methods
  addWatchFolder(folderPath) {
    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO watch_folders (path, enabled, last_scan_at, track_count)
      VALUES (?, 1, NULL, 0)
    `);
    return stmt.run(folderPath);
  }

  removeWatchFolder(folderPath) {
    // Escape LIKE wildcards in folder path to prevent pattern injection
    const escapedPath = folderPath.replace(/[%_]/g, '\\$&');
    const deleteTracksStmt = this.db.prepare(`
      DELETE FROM tracks WHERE file_path LIKE ? ESCAPE '\\'
    `);
    deleteTracksStmt.run(escapedPath + '%');

    const deleteFolderStmt = this.db.prepare(`
      DELETE FROM watch_folders WHERE path = ?
    `);
    return deleteFolderStmt.run(folderPath);
  }

  getWatchFolders() {
    const stmt = this.db.prepare(`
      SELECT * FROM watch_folders ORDER BY path
    `);
    return stmt.all();
  }

  updateWatchFolderStats(folderPath, trackCount) {
    const stmt = this.db.prepare(`
      UPDATE watch_folders
      SET last_scan_at = ?, track_count = ?
      WHERE path = ?
    `);
    return stmt.run(Date.now(), trackCount, folderPath);
  }

  // Track methods
  insertTrack(track) {
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO tracks (
        file_path, file_hash, modified_at,
        title, artist, album, album_artist,
        track_number, disc_number, year, genre, duration, isrc,
        format, bitrate, sample_rate,
        has_embedded_art, folder_art_path,
        indexed_at,
        title_normalized, artist_normalized, album_normalized
      ) VALUES (
        ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?,
        ?,
        ?, ?, ?
      )
    `);
    return stmt.run(
      track.filePath, track.fileHash, track.modifiedAt,
      track.title, track.artist, track.album, track.albumArtist,
      track.trackNumber, track.discNumber, track.year, track.genre, track.duration, track.isrc || null,
      track.format, track.bitrate, track.sampleRate,
      track.hasEmbeddedArt ? 1 : 0, track.folderArtPath,
      Date.now(),
      this.normalize(track.title), this.normalize(track.artist), this.normalize(track.album)
    );
  }

  removeTrack(filePath) {
    const stmt = this.db.prepare(`DELETE FROM tracks WHERE file_path = ?`);
    return stmt.run(filePath);
  }

  getTrackByPath(filePath) {
    const stmt = this.db.prepare(`SELECT * FROM tracks WHERE file_path = ?`);
    return stmt.get(filePath);
  }

  updateTrackMetadata(filePath, tags) {
    const setClauses = [];
    const values = [];

    if (tags.title !== undefined) {
      setClauses.push('title = ?');
      setClauses.push('title_normalized = ?');
      values.push(tags.title);
      values.push(this.normalize(tags.title));
    }
    if (tags.artist !== undefined) {
      setClauses.push('artist = ?');
      setClauses.push('artist_normalized = ?');
      values.push(tags.artist);
      values.push(this.normalize(tags.artist));
    }
    if (tags.album !== undefined) {
      setClauses.push('album = ?');
      setClauses.push('album_normalized = ?');
      values.push(tags.album);
      values.push(this.normalize(tags.album));
    }
    if (tags.trackNumber !== undefined) {
      setClauses.push('track_number = ?');
      values.push(tags.trackNumber);
    }
    if (tags.year !== undefined) {
      setClauses.push('year = ?');
      values.push(tags.year);
    }

    if (setClauses.length === 0) return;

    values.push(filePath);
    const stmt = this.db.prepare(`
      UPDATE tracks SET ${setClauses.join(', ')} WHERE file_path = ?
    `);
    return stmt.run(...values);
  }

  getAllTracks() {
    const stmt = this.db.prepare(`SELECT * FROM tracks ORDER BY artist, album, track_number`);
    return stmt.all();
  }

  // Every file path, nothing else (the missing-files check walks the whole
  // library; SELECT * would load every metadata column for nothing).
  getAllFilePaths() {
    return this.db.prepare(`SELECT file_path FROM tracks`).all().map((row) => row.file_path);
  }

  // The search box, and every "artist title" search: the play deep links, the
  // AI play and queue tools, MCP and the track-art album lookup all search for
  // the two names joined, which no single column holds. So a row also matches
  // when every word of the query is a whole word somewhere in its title, artist
  // or album. Whole words because the artist + album cover lookup takes a result
  // with art: "Go" + "It" must not pull in Gorillaz "Sit Down". Those rows rank
  // below any phrase match, so a phrase search keeps the rows it had, and the
  // exact "artist title" ranks first so that the row limit can't cut it.
  search(query) {
    const normalized = this.normalize(query);
    // Only punctuation or emoji: an empty pattern would match every row.
    if (!normalized) return [];
    const pattern = `%${normalized}%`;
    // A cap, because SQLite refuses a very long AND chain. Dropping the extra
    // words only widens the match, and callers pick from the results.
    const words = normalized.split(/\s+/).filter(Boolean).slice(0, SEARCH_MAX_WORDS);
    const haystack = `(' ' || COALESCE(title_normalized, '') || ' ' || COALESCE(artist_normalized, '') || ' ' || COALESCE(album_normalized, '') || ' ')`;
    const allWords = words.length > 1
      ? `OR (${words.map(() => `${haystack} LIKE ?`).join(' AND ')})`
      : '';
    const stmt = this.db.prepare(`
      SELECT * FROM tracks
      WHERE title_normalized LIKE ?
         OR artist_normalized LIKE ?
         OR album_normalized LIKE ?
         ${allWords}
      ORDER BY
        CASE
          WHEN artist_normalized || ' ' || title_normalized = ? THEN 0
          WHEN title_normalized LIKE ? THEN 1
          WHEN artist_normalized LIKE ? THEN 2
          WHEN album_normalized LIKE ? THEN 3
          ELSE 4
        END,
        artist, album, track_number
      LIMIT 50
    `);
    const wordPatterns = words.length > 1 ? words.map((word) => `% ${word} %`) : [];
    return stmt.all(pattern, pattern, pattern, ...wordPatterns, normalized, pattern, pattern, pattern);
  }

  // Albums whose name contains the query, one row per album and album artist
  // (the album-page catalog fallback, through the Local Files plugin's
  // searchAlbums). search() above can't serve this: it matches tracks and
  // stops at 50 rows.
  searchAlbums(query) {
    const normalized = this.normalize(query);
    if (!normalized) return [];
    const stmt = this.db.prepare(`
      SELECT album,
             COALESCE(NULLIF(album_artist, ''), artist) AS album_artist_name,
             MIN(year) AS year,
             COUNT(*) AS track_count
      FROM tracks
      WHERE album IS NOT NULL AND album != '' AND album_normalized LIKE ?
      GROUP BY album_normalized, COALESCE(NULLIF(album_artist, ''), artist)
      ORDER BY track_count DESC
      LIMIT 20
    `);
    return stmt.all(`%${normalized}%`);
  }

  // Every track on one album, in disc and track order. The artist is matched
  // on the album artist, else the track artist, with the same normalizer the
  // album column was stored with.
  getAlbumTracks(album, albumArtist) {
    const albumNorm = this.normalize(album);
    if (!albumNorm) return [];
    const artistNorm = this.normalize(albumArtist);
    const rows = this.db.prepare(`
      SELECT * FROM tracks
      WHERE album_normalized = ?
      ORDER BY COALESCE(disc_number, 1), COALESCE(track_number, 0), title
    `).all(albumNorm);
    return artistNorm
      ? rows.filter(r => this.normalize(r.album_artist || r.artist) === artistNorm)
      : rows;
  }

  // Every file that could be the named track, best first: the rows the app's own
  // gate accepts (validateResolvedTrack), so a file tagged "Simon & Garfunkel"
  // is found for "Simon and Garfunkel". Which one is the track is the app's
  // choice (sync-providers/resolve-answer.js). It used to need the tag to
  // contain the whole name as asked, and missed most joint credits.
  resolve(artist, track, album) {
    const squash = (str) => this.normalize(str).replace(/ /g, '');
    const wanted = squash(track);
    // A title that is only punctuation or emoji names nothing, and an empty
    // pattern would match every row.
    if (!wanted) return [];
    // SQL narrows by title, the gate decides. The narrowing must keep every row
    // the gate accepts, and the gate ignores a "(feat. A)" at the end, so a
    // trailing bracket comes off what the file's title has to contain.
    const core = squash(String(track).normalize('NFKD').replace(/[([][^)\]]*[)\]]\s*$/, '')) || wanted;
    // The inner query reads only the title index, not whole rows: every lookup
    // runs it over the full library, on the main process.
    const candidates = this.db.prepare(`
      SELECT * FROM tracks WHERE id IN (
        SELECT id FROM tracks INDEXED BY idx_tracks_title
        WHERE title_normalized <> ''
          AND (instr(REPLACE(title_normalized, ' ', ''), ?) OR instr(?, REPLACE(title_normalized, ' ', '')))
      )
    `).all(core, wanted);

    const artistNorm = this.normalize(artist);
    const trackNorm = this.normalize(track);
    const albumNorm = this.normalize(album);
    const score = (row) =>
      (row.artist_normalized === artistNorm ? 60 : row.artist_normalized.includes(artistNorm) ? 20 : 0) +
      (row.title_normalized === trackNorm ? 60 : row.title_normalized.includes(trackNorm) ? 20 : 0) +
      (albumNorm && row.album_normalized === albumNorm ? 15 : 0);

    return candidates
      .filter((row) => validateResolvedTrack(row, artist, track))
      .map((row) => {
        const points = score(row);
        return { ...row, score: points, confidence: Math.min((points + 5) / 100, 1.0) };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, RESOLVE_MAX_ROWS);
  }

  getStats() {
    const trackCount = this.db.prepare(`SELECT COUNT(*) as count FROM tracks`).get();
    const folderCount = this.db.prepare(`SELECT COUNT(*) as count FROM watch_folders WHERE enabled = 1`).get();
    const lastScan = this.db.prepare(`SELECT MAX(last_scan_at) as last FROM watch_folders`).get();
    return {
      totalTracks: trackCount.count,
      totalFolders: folderCount.count,
      lastScan: lastScan.last
    };
  }

  getTracksNeedingEnrichment(limit = 100) {
    const stmt = this.db.prepare(`
      SELECT * FROM tracks
      WHERE enriched_at IS NULL
      ORDER BY indexed_at DESC
      LIMIT ?
    `);
    return stmt.all(limit);
  }

  updateTrackMusicBrainz(trackId, data) {
    const stmt = this.db.prepare(`
      UPDATE tracks SET
        musicbrainz_track_id = ?,
        musicbrainz_artist_id = ?,
        musicbrainz_release_id = ?,
        enriched_at = ?
      WHERE id = ?
    `);
    return stmt.run(
      data.musicbrainzTrackId,
      data.musicbrainzArtistId,
      data.musicbrainzReleaseId,
      Date.now(),
      trackId
    );
  }

  updateTrackArt(trackId, data) {
    const updates = [];
    const values = [];

    if (data.folderArtPath !== undefined) {
      updates.push('folder_art_path = ?');
      values.push(data.folderArtPath);
    }
    if (data.musicbrainzArtUrl !== undefined) {
      updates.push('musicbrainz_art_url = ?');
      values.push(data.musicbrainzArtUrl);
    }

    if (updates.length === 0) return;

    values.push(trackId);
    const stmt = this.db.prepare(`UPDATE tracks SET ${updates.join(', ')} WHERE id = ?`);
    return stmt.run(...values);
  }

  updateTrackHasEmbeddedArt(filePath, hasArt) {
    const stmt = this.db.prepare(`UPDATE tracks SET has_embedded_art = ? WHERE file_path = ?`);
    return stmt.run(hasArt ? 1 : 0, filePath);
  }

  close() {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }
}

module.exports = LocalFilesDatabase;
