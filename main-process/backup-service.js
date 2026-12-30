// main-process/backup-service.js — desktop export, inspect, full restore, and
// single-playlist restore over mobile's `.pcbackup` format.
//
// Design invariants:
// - Cross-platform: exports only mobile's known `db/<table>` names and includes
//   mobile's exact column names; desktop-specific fields ride in `desktopJson`
//   (ignored by mobile's columnBinding, read by desktop for lossless restore).
// - All-or-nothing validation: restore reads and authenticates EVERY frame
//   (manifest, formatVersion, schemaVersion, unknown tables, end counts) before
//   writing anything to disk.
// - Single-playlist restore (Parachord/parachord-mobile#925): saves one
//   playlist's backup tracks as an ordinary local edit (`locallyModified: true`,
//   `lastModified: now`, stale `xspf` cleared) so the next sync pushes it out.

'use strict';

const fsDefault = require('fs');
const path = require('path');
const { saveCollectionWithBackups } = require('./collection-file');
const {
  BACKUP_FORMAT,
  CURRENT_SCHEMA_VERSION,
  BACKUP_FRAMES,
  KNOWN_DB_TABLES,
  BACKUP_ERROR_REASONS,
  BackupFileError,
  BackupArchiveWriter,
  BackupArchiveReader,
  encodeKvSnapshot,
  decodeKvSnapshot,
  encodeDbPage,
  decodeDbPage,
  rowsToObjects,
} = require('./backup-format');
const {
  TOMBSTONE_STORE_KEYS,
  JSON_SETTINGS_META_KEY,
  JSON_SECRETS_META_KEY,
  keepAsIs,
  isSecretKey,
  isTombstoneKey,
  isBackedUpSetting,
  tableLabel,
} = require('./backup-rules');

const TRACK_COLUMNS = [
  'id', 'title', 'artist', 'album', 'albumId', 'duration', 'artworkUrl',
  'sourceType', 'sourceUrl', 'addedAt', 'resolver', 'spotifyUri',
  'soundcloudId', 'spotifyId', 'appleMusicId', 'isrc', 'recordingMbid',
  'artistMbid', 'releaseMbid', 'crossResolverEnrichedAt', 'inCollection',
  'fileAlbumArtist', 'discNumber', 'trackNumber', 'year', 'desktopJson',
];

const ALBUM_COLUMNS = [
  'id', 'title', 'artist', 'artworkUrl', 'year', 'trackCount', 'addedAt',
  'spotifyId', 'releaseGroupMbid', 'desktopJson',
];

const ARTIST_COLUMNS = [
  'id', 'name', 'imageUrl', 'spotifyId', 'genres', 'addedAt', 'mbid', 'desktopJson',
];

const PLAYLIST_COLUMNS = [
  'id', 'name', 'description', 'artworkUrl', 'trackCount', 'createdAt',
  'updatedAt', 'spotifyId', 'snapshotId', 'lastModified', 'locallyModified',
  'ownerName', 'sourceUrl', 'sourceContentHash', 'localOnly', 'writable',
  'tracksChangedAt', 'lastChangeAdded', 'autoUpdate', 'desktopJson',
];

const PLAYLIST_TRACK_COLUMNS = [
  'playlistId', 'position', 'trackTitle', 'trackArtist', 'trackAlbum',
  'trackDuration', 'trackArtworkUrl', 'trackSourceUrl', 'trackResolver',
  'trackSpotifyUri', 'trackSoundcloudId', 'trackSpotifyId',
  'trackAppleMusicId', 'trackRecordingMbid', 'trackIsrc', 'addedAt', 'desktopJson',
];

const FRIEND_COLUMNS = [
  'id', 'username', 'service', 'displayName', 'avatarUrl', 'addedAt',
  'lastFetchedAt', 'cachedTrackName', 'cachedTrackArtist', 'cachedTrackAlbum',
  'cachedTrackTimestamp', 'cachedTrackArtworkUrl', 'pinnedToSidebar',
  'autoPinned', 'hidesListening', 'desktopJson',
];

const SEARCH_HISTORY_COLUMNS = [
  'id', 'query', 'resultType', 'resultName', 'resultArtist', 'artworkUrl',
  'timestamp', 'desktopJson',
];

function safeJsonParse(text) {
  if (typeof text !== 'string' || !text) return null;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function parseJsonObjectFrame(plaintext) {
  const text = plaintext.toString('utf8');
  if (!text.trim()) return {};
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new BackupFileError(BACKUP_ERROR_REASONS.BAD_FRAME);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new BackupFileError(BACKUP_ERROR_REASONS.BAD_FRAME);
  }
  return parsed;
}

function isSafePluginFilename(name) {
  return typeof name === 'string'
    && name.endsWith('.axe')
    && path.basename(name) === name
    && /^[a-zA-Z0-9._-]+$/.test(name);
}

function toIntOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

function toStrOrNull(value) {
  if (value === null || value === undefined) return null;
  return String(value);
}

function writeTablePages(writer, table, columns, rows, state, onProgress) {
  if (!rows.length) return;
  const frameName = BACKUP_FRAMES.table(table);
  for (let offset = 0; offset < rows.length; offset += BACKUP_FORMAT.PAGE_ROWS) {
    const slice = rows.slice(offset, offset + BACKUP_FORMAT.PAGE_ROWS);
    writer.frame(frameName, encodeDbPage(columns, slice));
    state.rowsWritten += slice.length;
    if (onProgress) {
      onProgress({
        phase: 'tables',
        done: state.rowsWritten,
        total: state.totalRows,
        detail: tableLabel(table),
      });
    }
  }
}

function validateManifest(manifest) {
  if (!manifest || typeof manifest !== 'object') {
    throw new BackupFileError(BACKUP_ERROR_REASONS.NO_MANIFEST);
  }
  if (manifest.format !== BACKUP_FORMAT.NAME) {
    throw new BackupFileError(BACKUP_ERROR_REASONS.NOT_A_BACKUP);
  }
  if ((manifest.formatVersion || 0) > BACKUP_FORMAT.VERSION) {
    throw new BackupFileError(BACKUP_ERROR_REASONS.NEWER_FORMAT);
  }
  if ((manifest.schemaVersion || 0) > CURRENT_SCHEMA_VERSION) {
    throw new BackupFileError(BACKUP_ERROR_REASONS.NEWER_SCHEMA);
  }
}

function encodeTrackRow(track, idx) {
  const id = track.id || `track-${idx}`;
  return [
    id,
    track.title || '',
    track.artist || '',
    toStrOrNull(track.album),
    toStrOrNull(track.albumId),
    toIntOrNull(track.duration),
    toStrOrNull(track.albumArt || track.artworkUrl),
    toStrOrNull(track.sourceType),
    toStrOrNull(track.sourceUrl),
    toIntOrNull(track.addedAt) ?? 0,
    toStrOrNull(track.resolver),
    toStrOrNull(track.spotifyUri),
    toStrOrNull(track.soundcloudId),
    toStrOrNull(track.spotifyId),
    toStrOrNull(track.appleMusicId),
    toStrOrNull(track.isrc),
    toStrOrNull(track.recordingMbid),
    toStrOrNull(track.artistMbid),
    toStrOrNull(track.releaseMbid),
    toIntOrNull(track.crossResolverEnrichedAt),
    track.inCollection === false || track.inCollection === 0 ? 0 : 1,
    toStrOrNull(track.fileAlbumArtist),
    toIntOrNull(track.discNumber),
    toIntOrNull(track.trackNumber),
    toIntOrNull(track.year),
    JSON.stringify(track),
  ];
}

function decodeTrackRow(row) {
  const desktop = safeJsonParse(row.desktopjson);
  if (desktop) return desktop;
  // Library-only local file rows from mobile are never saved to collection.json.
  if (row.incollection === 0) return null;
  const track = {
    id: row.id,
    title: row.title || '',
    artist: row.artist || '',
    addedAt: Number(row.addedat) || 0,
  };
  if (row.album) track.album = row.album;
  if (row.albumid) track.albumId = row.albumid;
  if (row.duration !== null && row.duration !== undefined) track.duration = Number(row.duration);
  if (row.artworkurl) track.albumArt = row.artworkurl;
  if (row.sourcetype) track.sourceType = row.sourcetype;
  if (row.sourceurl) track.sourceUrl = row.sourceurl;
  if (row.resolver) track.resolver = row.resolver;
  if (row.spotifyuri) track.spotifyUri = row.spotifyuri;
  if (row.soundcloudid) track.soundcloudId = row.soundcloudid;
  if (row.spotifyid) track.spotifyId = row.spotifyid;
  if (row.applemusicid) track.appleMusicId = row.applemusicid;
  if (row.isrc) track.isrc = row.isrc;
  if (row.recordingmbid) track.recordingMbid = row.recordingmbid;
  if (row.artistmbid) track.artistMbid = row.artistmbid;
  if (row.releasembid) track.releaseMbid = row.releasembid;
  return track;
}

function encodeAlbumRow(album, idx) {
  return [
    album.id || `album-${idx}`,
    album.title || '',
    album.artist || '',
    toStrOrNull(album.artworkUrl || album.albumArt || album.coverArt),
    toIntOrNull(album.year),
    toIntOrNull(album.trackCount),
    toIntOrNull(album.addedAt) ?? 0,
    toStrOrNull(album.spotifyId),
    toStrOrNull(album.releaseGroupMbid || album.mbid),
    JSON.stringify(album),
  ];
}

function decodeAlbumRow(row) {
  const desktop = safeJsonParse(row.desktopjson);
  if (desktop) return desktop;
  const album = {
    id: row.id,
    title: row.title || '',
    artist: row.artist || '',
    addedAt: Number(row.addedat) || 0,
  };
  if (row.artworkurl) album.albumArt = row.artworkurl;
  if (row.year !== null && row.year !== undefined) album.year = Number(row.year);
  if (row.trackcount !== null && row.trackcount !== undefined) album.trackCount = Number(row.trackcount);
  if (row.spotifyid) album.spotifyId = row.spotifyid;
  if (row.releasegroupmbid) album.mbid = row.releasegroupmbid;
  return album;
}

function encodeArtistRow(artist, idx) {
  const genres = Array.isArray(artist.genres) ? JSON.stringify(artist.genres) : toStrOrNull(artist.genres);
  return [
    artist.id || `artist-${idx}`,
    artist.name || '',
    toStrOrNull(artist.imageUrl || artist.image),
    toStrOrNull(artist.spotifyId),
    genres,
    toIntOrNull(artist.addedAt) ?? 0,
    toStrOrNull(artist.mbid || artist.artistMbid),
    JSON.stringify(artist),
  ];
}

function decodeArtistRow(row) {
  const desktop = safeJsonParse(row.desktopjson);
  if (desktop) return desktop;
  const artist = {
    id: row.id,
    name: row.name || '',
    addedAt: Number(row.addedat) || 0,
  };
  if (row.imageurl) artist.imageUrl = row.imageurl;
  if (row.spotifyid) artist.spotifyId = row.spotifyid;
  if (row.mbid) artist.mbid = row.mbid;
  if (row.genres) {
    try {
      const parsed = JSON.parse(row.genres);
      artist.genres = Array.isArray(parsed) ? parsed : [row.genres];
    } catch {
      artist.genres = String(row.genres).split(',').map((s) => s.trim()).filter(Boolean);
    }
  }
  return artist;
}

function encodePlaylistRow(playlist, idx) {
  const { tracks, ...meta } = playlist || {};
  const id = playlist.id || `playlist-${idx}`;
  const name = playlist.title || playlist.name || '';
  const spotifyId = (playlist.syncedFrom && playlist.syncedFrom.resolver === 'spotify' && playlist.syncedFrom.externalId)
    || (playlist.syncedTo && playlist.syncedTo.spotify && playlist.syncedTo.spotify.externalId)
    || playlist.spotifyId
    || null;
  const snapshotId = (playlist.syncedFrom && playlist.syncedFrom.snapshotId) || playlist.snapshotId || null;
  const ownerName = (playlist.syncedFrom && playlist.syncedFrom.ownerName) || playlist.creator || playlist.ownerName || null;
  const autoUpdate = playlist.autoUpdate === true ? 1 : (playlist.autoUpdate === false ? 0 : null);
  return [
    id,
    name,
    toStrOrNull(playlist.description),
    toStrOrNull(playlist.coverArt || playlist.artworkUrl),
    Array.isArray(tracks) ? tracks.length : (toIntOrNull(playlist.trackCount) ?? 0),
    toIntOrNull(playlist.createdAt) ?? 0,
    toIntOrNull(playlist.updatedAt || playlist.lastModified) ?? 0,
    toStrOrNull(spotifyId),
    toStrOrNull(snapshotId),
    toIntOrNull(playlist.lastModified) ?? 0,
    playlist.locallyModified ? 1 : 0,
    toStrOrNull(ownerName),
    toStrOrNull(playlist.sourceUrl),
    toStrOrNull(playlist.sourceContentHash),
    playlist.localOnly ? 1 : 0,
    playlist.writable === false ? 0 : 1,
    toIntOrNull(playlist.tracksChangedAt),
    toIntOrNull(playlist.lastChangeAdded) ?? 0,
    autoUpdate,
    JSON.stringify(meta),
  ];
}

function encodePlaylistTrackRow(playlistId, track, position) {
  return [
    playlistId,
    position,
    track.title || '',
    track.artist || '',
    toStrOrNull(track.album),
    toIntOrNull(track.duration),
    toStrOrNull(track.albumArt || track.artworkUrl),
    toStrOrNull(track.sourceUrl),
    toStrOrNull(track.resolver),
    toStrOrNull(track.spotifyUri),
    toStrOrNull(track.soundcloudId),
    toStrOrNull(track.spotifyId),
    toStrOrNull(track.appleMusicId),
    toStrOrNull(track.recordingMbid),
    toStrOrNull(track.isrc),
    toIntOrNull(track.addedAt) ?? 0,
    JSON.stringify(track),
  ];
}

function decodePlaylistTrackRow(row) {
  const desktop = safeJsonParse(row.desktopjson);
  if (desktop) return desktop;
  const track = {
    title: row.tracktitle || '',
    artist: row.trackartist || '',
  };
  if (row.trackalbum) track.album = row.trackalbum;
  if (row.trackduration !== null && row.trackduration !== undefined) track.duration = Number(row.trackduration);
  if (row.trackartworkurl) track.albumArt = row.trackartworkurl;
  if (row.tracksourceurl) track.sourceUrl = row.tracksourceurl;
  if (row.trackresolver) track.resolver = row.trackresolver;
  if (row.trackspotifyuri) track.spotifyUri = row.trackspotifyuri;
  if (row.tracksoundcloudid) track.soundcloudId = row.tracksoundcloudid;
  if (row.trackspotifyid) track.spotifyId = row.trackspotifyid;
  if (row.trackapplemusicid) track.appleMusicId = row.trackapplemusicid;
  if (row.trackrecordingmbid) track.recordingMbid = row.trackrecordingmbid;
  if (row.trackisrc) track.isrc = row.trackisrc;
  if (row.addedat) track.addedAt = Number(row.addedat);
  return track;
}

function decodePlaylistRow(row, tracks) {
  const desktop = safeJsonParse(row.desktopjson);
  if (desktop) {
    return {
      ...desktop,
      id: desktop.id || row.id,
      tracks,
      trackCount: tracks.length,
    };
  }
  const playlist = {
    id: row.id,
    title: row.name || '',
    name: row.name || '',
    tracks,
    trackCount: tracks.length,
    createdAt: Number(row.createdat) || 0,
    updatedAt: Number(row.updatedat) || 0,
    lastModified: Number(row.lastmodified) || 0,
    locallyModified: Boolean(row.locallymodified),
    localOnly: Boolean(row.localonly),
    writable: row.writable === null || row.writable === undefined ? true : Boolean(row.writable),
  };
  if (row.description) playlist.description = row.description;
  if (row.artworkurl) playlist.coverArt = row.artworkurl;
  if (row.ownername) playlist.creator = row.ownername;
  if (row.sourceurl) playlist.sourceUrl = row.sourceurl;
  if (row.sourcecontenthash) playlist.sourceContentHash = row.sourcecontenthash;
  if (row.trackschangedat !== null && row.trackschangedat !== undefined) playlist.tracksChangedAt = Number(row.trackschangedat);
  if (row.lastchangeadded) playlist.lastChangeAdded = Number(row.lastchangeadded);
  if (row.autoupdate === 1 || row.autoupdate === 0) playlist.autoUpdate = row.autoupdate === 1;
  return playlist;
}

function encodeFriendRow(friend, idx) {
  return [
    friend.id || `${friend.service || 'lastfm'}:${friend.username || idx}`,
    friend.username || '',
    friend.service || 'lastfm',
    friend.displayName || friend.username || '',
    toStrOrNull(friend.avatarUrl || friend.avatar),
    toIntOrNull(friend.addedAt) ?? 0,
    toIntOrNull(friend.lastFetchedAt) ?? 0,
    toStrOrNull(friend.cachedTrackName),
    toStrOrNull(friend.cachedTrackArtist),
    toStrOrNull(friend.cachedTrackAlbum),
    toIntOrNull(friend.cachedTrackTimestamp) ?? 0,
    toStrOrNull(friend.cachedTrackArtworkUrl),
    friend.pinnedToSidebar ? 1 : 0,
    friend.autoPinned ? 1 : 0,
    friend.hidesListening ? 1 : 0,
    JSON.stringify(friend),
  ];
}

function decodeFriendRow(row) {
  const desktop = safeJsonParse(row.desktopjson);
  if (desktop) return desktop;
  return {
    id: row.id,
    username: row.username || '',
    service: row.service || 'lastfm',
    displayName: row.displayname || row.username || '',
    avatarUrl: row.avatarurl || undefined,
    addedAt: Number(row.addedat) || 0,
    pinnedToSidebar: Boolean(row.pinnedtosidebar),
    autoPinned: Boolean(row.autopinned),
    hidesListening: Boolean(row.hideslistening),
  };
}

function encodeSearchHistoryRow(entry, idx) {
  const isString = typeof entry === 'string';
  const query = isString ? entry : (entry.query || '');
  const timestamp = isString ? 0 : (toIntOrNull(entry.timestamp) ?? 0);
  return [
    idx + 1,
    query,
    isString ? null : toStrOrNull(entry.resultType),
    isString ? null : toStrOrNull(entry.resultName),
    isString ? null : toStrOrNull(entry.resultArtist),
    isString ? null : toStrOrNull(entry.artworkUrl),
    timestamp,
    JSON.stringify(entry),
  ];
}

function decodeSearchHistoryRow(row) {
  if (row.desktopjson !== null && row.desktopjson !== undefined) {
    try {
      return JSON.parse(row.desktopjson);
    } catch {
      // Fall through to column reconstruction.
    }
  }
  return {
    query: row.query || '',
    resultType: row.resulttype || undefined,
    resultName: row.resultname || undefined,
    resultArtist: row.resultartist || undefined,
    artworkUrl: row.artworkurl || undefined,
    timestamp: Number(row.timestamp) || 0,
  };
}

function createBackupService({
  store,
  collectionPath,
  pluginsDir,
  appVersion = '0.0.0',
  platform = 'desktop',
  fs = fsDefault,
  now = () => Date.now(),
  iterations = BACKUP_FORMAT.DEFAULT_ITERATIONS,
  writeCollection = saveCollectionWithBackups,
  log = console,
}) {
  function readCollection() {
    try {
      const content = fs.readFileSync(collectionPath, 'utf8');
      const data = JSON.parse(content);
      return {
        tracks: Array.isArray(data.tracks) ? data.tracks : [],
        albums: Array.isArray(data.albums) ? data.albums : [],
        artists: Array.isArray(data.artists) ? data.artists : [],
      };
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        return { tracks: [], albums: [], artists: [] };
      }
      throw err;
    }
  }

  function listPluginFiles() {
    try {
      const entries = fs.readdirSync(pluginsDir);
      return entries.filter(isSafePluginFilename).sort();
    } catch (err) {
      if (err && err.code === 'ENOENT') return [];
      throw err;
    }
  }

  function collectSettingsAndSecrets(allData) {
    const settings = {};
    const jsonSettingsKeys = [];
    const secrets = {};
    const jsonSecretKeys = [];

    for (const [key, value] of Object.entries(allData)) {
      if (value === undefined) continue;
      if (isSecretKey(key)) {
        if (typeof value === 'string') {
          secrets[key] = value;
        } else {
          secrets[key] = JSON.stringify(value);
          jsonSecretKeys.push(key);
        }
        continue;
      }
      if (!isBackedUpSetting(key)) continue;
      const isPrimitive = typeof value === 'string'
        || typeof value === 'boolean'
        || (typeof value === 'number' && Number.isFinite(value));
      const isStringArray = Array.isArray(value) && value.every((v) => typeof v === 'string');
      if (isPrimitive || isStringArray) {
        settings[key] = value;
      } else {
        settings[key] = JSON.stringify(value);
        jsonSettingsKeys.push(key);
      }
    }

    if (jsonSettingsKeys.length > 0) {
      settings[JSON_SETTINGS_META_KEY] = jsonSettingsKeys;
    }
    if (jsonSecretKeys.length > 0) {
      secrets[JSON_SECRETS_META_KEY] = JSON.stringify(jsonSecretKeys);
    }

    return { settings, secrets, settingsCount: Object.keys(settings).filter((k) => k !== JSON_SETTINGS_META_KEY).length, secretsCount: Object.keys(secrets).filter((k) => k !== JSON_SECRETS_META_KEY).length };
  }

  function readArchive(bytes, passphrase, { stopAfterManifest = false } = {}) {
    const reader = new BackupArchiveReader(bytes, passphrase);
    const result = {
      manifest: null,
      settings: null,
      secrets: null,
      tombstones: null,
      albumTombstones: null,
      artistTombstones: null,
      plugins: null,
      tables: new Map(),
      sawEnd: false,
      framesSeen: 0,
      rowsWritten: 0,
    };

    reader.readEach((name, plaintext) => {
      if (result.sawEnd) {
        throw new BackupFileError(BACKUP_ERROR_REASONS.BAD_FRAME);
      }
      if (name === BACKUP_FRAMES.MANIFEST) {
        const parsed = parseJsonObjectFrame(plaintext);
        validateManifest(parsed);
        result.manifest = parsed;
        if (stopAfterManifest) return false;
      } else if (name === BACKUP_FRAMES.SETTINGS) {
        result.settings = decodeKvSnapshot(plaintext);
      } else if (name === BACKUP_FRAMES.SECRETS) {
        result.secrets = parseJsonObjectFrame(plaintext);
      } else if (name === BACKUP_FRAMES.TOMBSTONES) {
        result.tombstones = parseJsonObjectFrame(plaintext);
      } else if (name === BACKUP_FRAMES.tombstones('albums')) {
        result.albumTombstones = parseJsonObjectFrame(plaintext);
      } else if (name === BACKUP_FRAMES.tombstones('artists')) {
        result.artistTombstones = parseJsonObjectFrame(plaintext);
      } else if (name === BACKUP_FRAMES.PLUGINS) {
        const parsed = parseJsonObjectFrame(plaintext);
        if (!Array.isArray(parsed.files)) {
          throw new BackupFileError(BACKUP_ERROR_REASONS.BAD_FRAME);
        }
        result.plugins = parsed.files;
      } else if (name === BACKUP_FRAMES.END) {
        const end = safeJsonParse(plaintext.toString('utf8'));
        if (!end || end.frames !== result.framesSeen + 1 || end.rows !== result.rowsWritten) {
          throw new BackupFileError(BACKUP_ERROR_REASONS.TRUNCATED);
        }
        result.sawEnd = true;
      } else if (name.startsWith('db/')) {
        if (!result.manifest) {
          throw new BackupFileError(BACKUP_ERROR_REASONS.NO_MANIFEST);
        }
        const table = name.slice(3);
        if (!KNOWN_DB_TABLES.has(table)) {
          throw new BackupFileError(BACKUP_ERROR_REASONS.UNKNOWN_TABLE);
        }
        const page = decodeDbPage(plaintext);
        const objects = rowsToObjects(page.columns, page.rows);
        if (!result.tables.has(table)) result.tables.set(table, []);
        result.tables.get(table).push(...objects);
        result.rowsWritten += page.rows.length;
      }
      result.framesSeen += 1;
      return true;
    });

    if (!result.manifest) {
      throw new BackupFileError(BACKUP_ERROR_REASONS.NO_MANIFEST);
    }
    if (!stopAfterManifest && !result.sawEnd) {
      throw new BackupFileError(BACKUP_ERROR_REASONS.TRUNCATED);
    }
    return result;
  }

  function exportBackup(passphrase, onProgress) {
    if (onProgress) onProgress({ phase: 'preparing' });

    const allData = store.store || {};
    const collection = readCollection();
    const playlists = Array.isArray(allData.local_playlists) ? allData.local_playlists : [];
    const friends = Array.isArray(allData.friends) ? allData.friends : [];
    const searchHistory = Array.isArray(allData.search_history) ? allData.search_history : [];
    const { settings, secrets, settingsCount, secretsCount } = collectSettingsAndSecrets(allData);

    const pluginNames = listPluginFiles();
    const pluginFiles = pluginNames.map((name) => ({
      name,
      content: fs.readFileSync(path.join(pluginsDir, name), 'utf8'),
    }));

    const trackRows = collection.tracks.map(encodeTrackRow);
    const albumRows = collection.albums.map(encodeAlbumRow);
    const artistRows = collection.artists.map(encodeArtistRow);
    const playlistRows = playlists.map(encodePlaylistRow);
    const playlistTrackRows = [];
    playlists.forEach((playlist, pIdx) => {
      const pid = playlist.id || `playlist-${pIdx}`;
      const tracks = Array.isArray(playlist.tracks) ? playlist.tracks : [];
      tracks.forEach((track, pos) => {
        playlistTrackRows.push(encodePlaylistTrackRow(pid, track, pos));
      });
    });
    const friendRows = friends.map(encodeFriendRow);
    const searchHistoryRows = searchHistory.map(encodeSearchHistoryRow);

    const tableRows = {
      tracks: trackRows.length,
      albums: albumRows.length,
      artists: artistRows.length,
      playlists: playlistRows.length,
      playlist_tracks: playlistTrackRows.length,
      friends: friendRows.length,
      search_history: searchHistoryRows.length,
    };

    const totalRows = Object.values(tableRows).reduce((sum, n) => sum + n, 0);
    const manifest = {
      format: BACKUP_FORMAT.NAME,
      formatVersion: BACKUP_FORMAT.VERSION,
      createdAt: now(),
      appVersion,
      platform,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      tableRows,
      settingsCount,
      secretsCount,
      pluginCount: pluginFiles.length,
    };

    const writer = new BackupArchiveWriter(passphrase, { iterations });
    writer.frame(BACKUP_FRAMES.MANIFEST, Buffer.from(JSON.stringify(manifest), 'utf8'));

    if (onProgress) onProgress({ phase: 'settings', done: settingsCount, total: settingsCount });
    writer.frame(BACKUP_FRAMES.SETTINGS, encodeKvSnapshot(settings));

    if (onProgress) onProgress({ phase: 'secrets' });
    writer.frame(BACKUP_FRAMES.SECRETS, Buffer.from(JSON.stringify(secrets), 'utf8'));

    writer.frame(
      BACKUP_FRAMES.TOMBSTONES,
      Buffer.from(JSON.stringify(allData[TOMBSTONE_STORE_KEYS.tracks] || {}), 'utf8'),
    );
    writer.frame(
      BACKUP_FRAMES.tombstones('albums'),
      Buffer.from(JSON.stringify(allData[TOMBSTONE_STORE_KEYS.albums] || {}), 'utf8'),
    );
    writer.frame(
      BACKUP_FRAMES.tombstones('artists'),
      Buffer.from(JSON.stringify(allData[TOMBSTONE_STORE_KEYS.artists] || {}), 'utf8'),
    );

    if (onProgress) onProgress({ phase: 'plugins', done: 0, total: pluginFiles.length });
    writer.frame(BACKUP_FRAMES.PLUGINS, Buffer.from(JSON.stringify({ files: pluginFiles }), 'utf8'));

    const state = { rowsWritten: 0, totalRows };
    writeTablePages(writer, 'tracks', TRACK_COLUMNS, trackRows, state, onProgress);
    writeTablePages(writer, 'albums', ALBUM_COLUMNS, albumRows, state, onProgress);
    writeTablePages(writer, 'artists', ARTIST_COLUMNS, artistRows, state, onProgress);
    writeTablePages(writer, 'playlists', PLAYLIST_COLUMNS, playlistRows, state, onProgress);
    writeTablePages(writer, 'playlist_tracks', PLAYLIST_TRACK_COLUMNS, playlistTrackRows, state, onProgress);
    writeTablePages(writer, 'friends', FRIEND_COLUMNS, friendRows, state, onProgress);
    writeTablePages(writer, 'search_history', SEARCH_HISTORY_COLUMNS, searchHistoryRows, state, onProgress);

    if (onProgress) onProgress({ phase: 'finishing' });
    writer.frame(
      BACKUP_FRAMES.END,
      Buffer.from(JSON.stringify({ frames: writer.frames + 1, rows: state.rowsWritten }), 'utf8'),
    );

    return {
      buffer: writer.toBuffer(),
      manifest,
    };
  }

  function inspectBackup(bytes, passphrase) {
    const archive = readArchive(bytes, passphrase, { stopAfterManifest: true });
    return { manifest: archive.manifest };
  }

  function groupPlaylistTracks(rows) {
    const byPlaylist = new Map();
    for (const row of rows) {
      const pid = row.playlistid;
      if (!pid) continue;
      if (!byPlaylist.has(pid)) byPlaylist.set(pid, []);
      byPlaylist.get(pid).push(row);
    }
    for (const list of byPlaylist.values()) {
      list.sort((a, b) => (Number(a.position) || 0) - (Number(b.position) || 0));
    }
    return byPlaylist;
  }

  function syncedServicesForPlaylist(playlist, linksMap, channelsMap) {
    const services = new Set();
    if (playlist && playlist.syncedFrom && playlist.syncedFrom.resolver) {
      services.add(playlist.syncedFrom.resolver);
    }
    if (playlist && playlist.syncedTo && typeof playlist.syncedTo === 'object') {
      for (const id of Object.keys(playlist.syncedTo)) services.add(id);
    }
    const links = playlist && linksMap && linksMap[playlist.id];
    if (links && typeof links === 'object') {
      for (const id of Object.keys(links)) services.add(id);
    }
    const channels = playlist && channelsMap && channelsMap[playlist.id];
    if (Array.isArray(channels)) {
      for (const id of channels) services.add(id);
    }
    return [...services];
  }

  function listPlaylists(bytes, passphrase) {
    const archive = readArchive(bytes, passphrase);
    const playlistRows = archive.tables.get('playlists') || [];
    const trackRowsByPl = groupPlaylistTracks(archive.tables.get('playlist_tracks') || []);
    const localPlaylists = store.get('local_playlists') || [];
    const localById = new Map(localPlaylists.map((p) => [p.id, p]));
    const linksMap = store.get('sync_playlist_links') || {};
    const channelsMap = store.get('sync_playlist_channels') || {};

    const playlists = playlistRows.map((row) => {
      const backupTracks = trackRowsByPl.get(row.id) || [];
      const existing = localById.get(row.id) || null;
      return {
        id: row.id,
        name: row.name || 'Untitled playlist',
        trackCount: backupTracks.length,
        updatedAt: Number(row.updatedat || row.lastmodified) || 0,
        existsLocally: Boolean(existing),
        localTrackCount: existing && Array.isArray(existing.tracks) ? existing.tracks.length : 0,
        syncedServices: existing ? syncedServicesForPlaylist(existing, linksMap, channelsMap) : [],
      };
    });

    playlists.sort((a, b) => (b.updatedAt - a.updatedAt) || a.name.localeCompare(b.name));
    return { manifest: archive.manifest, playlists };
  }

  async function restoreBackup(bytes, passphrase, onProgress, options = {}) {
    if (onProgress) onProgress({ phase: 'preparing' });
    // Validate the entire archive before touching anything on disk.
    const archive = readArchive(bytes, passphrase);

    const trackRows = archive.tables.get('tracks') || [];
    const albumRows = archive.tables.get('albums') || [];
    const artistRows = archive.tables.get('artists') || [];
    const playlistRows = archive.tables.get('playlists') || [];
    const trackRowsByPl = groupPlaylistTracks(archive.tables.get('playlist_tracks') || []);
    const friendRows = archive.tables.get('friends') || [];
    const searchRows = archive.tables.get('search_history') || [];

    const collection = {
      tracks: trackRows.map(decodeTrackRow).filter(Boolean),
      albums: albumRows.map(decodeAlbumRow).filter(Boolean),
      artists: artistRows.map(decodeArtistRow).filter(Boolean),
    };

    const playlists = playlistRows.map((row) => {
      const pTracks = (trackRowsByPl.get(row.id) || []).map(decodePlaylistTrackRow);
      return decodePlaylistRow(row, pTracks);
    });

    const friends = friendRows.map(decodeFriendRow);
    const searchHistory = searchRows.map(decodeSearchHistoryRow);

    // Replace collection.json first (atomic tmp + rename). If this throws,
    // collection.json is untouched, so only signal commit after it succeeds.
    await writeCollection(collectionPath, collection);
    if (options && typeof options.onCommitted === 'function') {
      options.onCommitted();
    }

    let incomplete = false;
    const settingsInput = archive.settings || {};
    const secretsInput = archive.secrets || {};
    let settingsCount = 0;
    let secretsCount = 0;
    let pluginCount = 0;

    // 1. Replace settings (preserving kept keys, clearing derived caches & excluded keys).
    if (onProgress) onProgress({ phase: 'settings' });
    try {
      const existingData = store.store || {};
      const jsonSettingsKeys = new Set(
        Array.isArray(settingsInput[JSON_SETTINGS_META_KEY]) ? settingsInput[JSON_SETTINGS_META_KEY] : [],
      );
      for (const key of Object.keys(existingData)) {
        if (keepAsIs(key)) continue;
        if (isSecretKey(key)) continue;
        if (isTombstoneKey(key)) continue;
        if (key === 'local_playlists' || key === 'friends' || key === 'search_history') continue;
        store.delete(key);
      }
      for (const [key, rawValue] of Object.entries(settingsInput)) {
        if (key === JSON_SETTINGS_META_KEY) continue;
        if (!isBackedUpSetting(key)) continue;
        let value = rawValue;
        if (jsonSettingsKeys.has(key) && typeof rawValue === 'string') {
          try {
            value = JSON.parse(rawValue);
          } catch {
            // Keep string if malformed.
          }
        }
        store.set(key, value);
        settingsCount += 1;
      }
      store.set('local_playlists', playlists);
      store.set('friends', friends);
      store.set('search_history', searchHistory);
    } catch (err) {
      incomplete = true;
      log.error('backup restore: settings could not be written:', err && err.message);
    }

    // 2. Replace secrets.
    if (onProgress) onProgress({ phase: 'secrets' });
    try {
      const existingData = store.store || {};
      let jsonSecretKeys = new Set();
      if (typeof secretsInput[JSON_SECRETS_META_KEY] === 'string') {
        try {
          const parsed = JSON.parse(secretsInput[JSON_SECRETS_META_KEY]);
          if (Array.isArray(parsed)) jsonSecretKeys = new Set(parsed);
        } catch {
          jsonSecretKeys = new Set();
        }
      }
      for (const key of Object.keys(existingData)) {
        if (isSecretKey(key) && !(key in secretsInput)) {
          store.delete(key);
        }
      }
      for (const [key, rawValue] of Object.entries(secretsInput)) {
        if (key === JSON_SECRETS_META_KEY) continue;
        if (!isSecretKey(key)) continue;
        let value = rawValue;
        if (jsonSecretKeys.has(key) && typeof rawValue === 'string') {
          try {
            value = JSON.parse(rawValue);
          } catch {
            // Keep raw string.
          }
        }
        store.set(key, value);
        secretsCount += 1;
      }
    } catch (err) {
      incomplete = true;
      log.error('backup restore: secrets could not be written:', err && err.message);
    }

    // 3. Replace tombstones (album/artist markers only when the archive carries them).
    try {
      if (archive.tombstones !== null) {
        store.set(TOMBSTONE_STORE_KEYS.tracks, archive.tombstones);
      }
      if (archive.albumTombstones !== null) {
        store.set(TOMBSTONE_STORE_KEYS.albums, archive.albumTombstones);
      }
      if (archive.artistTombstones !== null) {
        store.set(TOMBSTONE_STORE_KEYS.artists, archive.artistTombstones);
      }
    } catch (err) {
      incomplete = true;
      log.error('backup restore: tombstones could not be written:', err && err.message);
    }

    // 4. Replace downloaded .axe plugins.
    const pluginFiles = Array.isArray(archive.plugins) ? archive.plugins : [];
    if (onProgress) onProgress({ phase: 'plugins', done: 0, total: pluginFiles.length });
    try {
      const validFiles = pluginFiles.filter((f) => f && isSafePluginFilename(f.name) && typeof f.content === 'string');
      const backedUpNames = new Set(validFiles.map((f) => f.name));
      fs.mkdirSync(pluginsDir, { recursive: true });
      for (const existing of listPluginFiles()) {
        if (!backedUpNames.has(existing)) {
          fs.unlinkSync(path.join(pluginsDir, existing));
        }
      }
      const resolvedPluginsDir = path.resolve(pluginsDir);
      for (const file of validFiles) {
        const target = path.resolve(pluginsDir, file.name);
        if (!target.startsWith(`${resolvedPluginsDir}${path.sep}`)) continue;
        fs.writeFileSync(target, file.content, 'utf8');
        pluginCount += 1;
      }
    } catch (err) {
      incomplete = true;
      log.error('backup restore: plug-in files could not be written:', err && err.message);
    }

    if (onProgress) onProgress({ phase: 'finishing' });

    return {
      tracks: collection.tracks.length,
      albums: collection.albums.length,
      artists: collection.artists.length,
      playlists: playlists.length,
      settings: settingsCount,
      secrets: secretsCount,
      plugins: pluginCount,
      incomplete,
    };
  }

  function restoreSinglePlaylist(bytes, passphrase, playlistId, { timestamp = now() } = {}) {
    const archive = readArchive(bytes, passphrase);
    const playlistRows = archive.tables.get('playlists') || [];
    const targetRow = playlistRows.find((r) => r.id === playlistId);
    if (!targetRow) {
      throw new BackupFileError(BACKUP_ERROR_REASONS.PLAYLIST_NOT_FOUND);
    }
    const trackRowsByPl = groupPlaylistTracks(archive.tables.get('playlist_tracks') || []);
    const restoredTracks = (trackRowsByPl.get(playlistId) || []).map(decodePlaylistTrackRow);

    const localPlaylists = store.get('local_playlists') || [];
    const existing = localPlaylists.find((p) => p && p.id === playlistId) || null;
    const linksMap = store.get('sync_playlist_links') || {};
    const channelsMap = store.get('sync_playlist_channels') || {};

    let saved;
    if (existing) {
      saved = {
        ...existing,
        tracks: restoredTracks,
        trackCount: restoredTracks.length,
        locallyModified: true,
        lastModified: timestamp,
        updatedAt: timestamp,
      };
      // Drop stale XSPF so storedXspfFor and the playlist page never show pre-restore tracks.
      delete saved.xspf;
    } else {
      const desktop = safeJsonParse(targetRow.desktopjson);
      saved = {
        id: targetRow.id,
        title: (desktop && (desktop.title || desktop.name)) || targetRow.name || 'Restored playlist',
        name: (desktop && (desktop.name || desktop.title)) || targetRow.name || 'Restored playlist',
        tracks: restoredTracks,
        trackCount: restoredTracks.length,
        createdAt: timestamp,
        updatedAt: timestamp,
        lastModified: timestamp,
        locallyModified: true,
      };
      if (targetRow.description) saved.description = targetRow.description;
      if (targetRow.artworkurl) saved.coverArt = targetRow.artworkurl;
    }

    if (typeof store.savePlaylist === 'function') {
      store.savePlaylist(saved);
    } else {
      const next = existing
        ? localPlaylists.map((p) => (p && p.id === playlistId ? saved : p))
        : [...localPlaylists, saved];
      store.set('local_playlists', next);
    }

    const syncedServices = syncedServicesForPlaylist(saved, linksMap, channelsMap);
    const appleMusicWarning = syncedServices.includes('applemusic');

    return {
      playlistId: saved.id,
      playlistName: saved.title || saved.name || 'Playlist',
      trackCount: restoredTracks.length,
      created: !existing,
      appleMusicWarning,
    };
  }

  return {
    exportBackup,
    inspectBackup,
    listPlaylists,
    restoreBackup,
    restoreSinglePlaylist,
  };
}

module.exports = {
  createBackupService,
  isSafePluginFilename,
};
