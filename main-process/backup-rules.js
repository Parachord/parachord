// main-process/backup-rules.js — what a desktop backup carries and what a
// restore must leave alone (mirrors mobile's BackupRules.kt).

'use strict';

const { BACKUP_FORMAT } = require('./backup-format');

// Settings keys a restore leaves exactly as this device has them:
// one-time repair markers, the sync engine's mode (a restore must never switch
// it), this device's Spotify Connect id and rate-limit cooldown, and local
// window/server state.
const KEPT_KEYS = new Set([
  // Mobile's kept markers
  '_migration_v1',
  'track_dedup_v1_done',
  'earlier_saves_marked_1036',
  'wrong_song_sources_purge',
  'track_sources_stored_id_purge_566',
  'sync_data_version',
  'sync_engine_mode',
  'nway_enabled',
  'nway_propagate',
  'preferred_spotify_device_id',
  'local_album_rows_dropped_713',
  'local_tags_rescan_713',
  'keychain_accessibility_v2',
  // Desktop equivalents
  'nway_shadow_enabled',
  'collection_id_version',
  'lb_mbid_hydration_misses_reset',
  'spotify_pause_until',
  'spotify_breaker_state',
  'window_bounds',
  'oauth_callback_port',
  'close_to_tray',
]);

const KEPT_PREFIXES = [
  'migration_',
  'spotify_rate_limit_',
  'plugin_active_seeded_',
];

// Settings never carried in a backup: device queue state pointing at files or
// streams this device may not have, plus ephemeral caches.
const NOT_BACKED_UP_KEYS = new Set([
  'persisted_queue_state',
  'persisted_queue_position',
  'recent_play_contexts',
  'saved_queue',
  'saved_queue_position',
  'saved_playback_context',
  'saved_shuffle_state',
  'cached_announcements',
  'lb_mbid_hydration_cache',
  'nway_hydration_cache',
]);

// Store keys carried in dedicated frames (not duplicated in `settings`).
const TABLE_BACKED_KEYS = new Set([
  'local_playlists',
  'friends',
  'search_history',
]);

const TOMBSTONE_STORE_KEYS = Object.freeze({
  tracks: 'removed_track_tombstones',
  albums: 'removed_album_tombstones',
  artists: 'removed_artist_tombstones',
});

const TOMBSTONE_KEY_SET = new Set(Object.values(TOMBSTONE_STORE_KEYS));

// Auth tokens, client credentials, and scrobbler configs go into the `secrets` frame.
const SECRET_KEYS = new Set([
  'spotify_token',
  'spotify_refresh_token',
  'spotify_token_expiry',
  'spotify_token_scopes',
  'spotify_client_id',
  'spotify_client_secret',
  'applemusic_developer_token',
  'applemusic_user_token',
  'soundcloud_token',
  'soundcloud_refresh_token',
  'soundcloud_token_expiry',
  'soundcloud_last_refresh',
  'soundcloud_client_id',
  'soundcloud_client_secret',
]);

const SECRET_PREFIXES = [
  'scrobbler-config-',
];

// Internal metadata keys inside `settings` / `secrets` recording which desktop
// keys were JSON-stringified so restore parses only those exact keys back into
// objects or non-string arrays (plain strings stay strings).
const JSON_SETTINGS_META_KEY = '_desktop_json_settings';
const JSON_SECRETS_META_KEY = '_desktop_json_secrets';

const SUMMARY_TABLES = Object.freeze([
  { table: 'tracks', singular: 'song', plural: 'songs' },
  { table: 'albums', singular: 'album', plural: 'albums' },
  { table: 'artists', singular: 'artist', plural: 'artists' },
  { table: 'playlists', singular: 'playlist', plural: 'playlists' },
  { table: 'friends', singular: 'friend', plural: 'friends' },
  { table: 'chat_messages', singular: 'AI chat', plural: 'AI chats' },
  { table: 'search_history', singular: 'search', plural: 'searches' },
]);

function keepAsIs(key) {
  return KEPT_KEYS.has(key) || KEPT_PREFIXES.some((prefix) => key.startsWith(prefix));
}

function isDerivedCacheKey(key) {
  return typeof key === 'string' && (
    key.startsWith('cache_')
    || key === 'lb_mbid_hydration_cache'
    || key === 'nway_hydration_cache'
  );
}

function isSecretKey(key) {
  return SECRET_KEYS.has(key) || SECRET_PREFIXES.some((prefix) => key.startsWith(prefix));
}

function isTombstoneKey(key) {
  return TOMBSTONE_KEY_SET.has(key);
}

function isBackedUpSetting(key) {
  if (keepAsIs(key)) return false;
  if (NOT_BACKED_UP_KEYS.has(key)) return false;
  if (isDerivedCacheKey(key)) return false;
  if (TABLE_BACKED_KEYS.has(key)) return false;
  if (isSecretKey(key)) return false;
  if (isTombstoneKey(key)) return false;
  if (key === JSON_SETTINGS_META_KEY || key === JSON_SECRETS_META_KEY) return false;
  return true;
}

function tableLabel(table) {
  const entry = SUMMARY_TABLES.find((t) => t.table === table);
  return entry ? entry.plural : table;
}

function canUsePassphrase(passphrase) {
  return typeof passphrase === 'string' && passphrase.length >= BACKUP_FORMAT.MIN_PASSPHRASE_LENGTH;
}

function suggestedFileName(nowMillis = Date.now()) {
  const date = new Date(nowMillis);
  if (Number.isNaN(date.getTime())) {
    return `parachord-backup.${BACKUP_FORMAT.FILE_EXTENSION}`;
  }
  const pad = (n) => (n < 10 ? `0${n}` : String(n));
  const stamp = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
  return `parachord-backup-${stamp}.${BACKUP_FORMAT.FILE_EXTENSION}`;
}

module.exports = {
  KEPT_KEYS,
  KEPT_PREFIXES,
  NOT_BACKED_UP_KEYS,
  TABLE_BACKED_KEYS,
  TOMBSTONE_STORE_KEYS,
  SECRET_KEYS,
  SECRET_PREFIXES,
  JSON_SETTINGS_META_KEY,
  JSON_SECRETS_META_KEY,
  SUMMARY_TABLES,
  keepAsIs,
  isDerivedCacheKey,
  isSecretKey,
  isTombstoneKey,
  isBackedUpSetting,
  tableLabel,
  canUsePassphrase,
  suggestedFileName,
};
