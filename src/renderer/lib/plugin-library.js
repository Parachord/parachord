// src/renderer/lib/plugin-library.js: a plug-in's library in the Collection
// (#1515 step 2). Shown, never saved: the rows are a library feed
// (lib/local-albums.js mergeLibraryFeeds), like Local Files, and nothing here
// writes collectionData, so a row that's there only because of the server is
// never followed, hearted or pushed.
//
// The plug-in declares `capabilities.library` and implements
// `getLibrary(config, { since, cursor })` → `{ items, next }`: each item
// `{ title, artist, album, albumArtist, trackNumber, discNumber, duration,
// year, addedAt (seconds), source }`, `source` being the record its own search
// returns (what its play takes), never a credential. `since` (seconds) asks
// only what was added or changed since then; `cursor` pages a big library.
//
// hooks/use-plugin-libraries.js keeps each plug-in's last library in
// `cache_plugin_libraries` (so the Collection shows it at startup and while
// the server is off) and refreshes it by refreshPlan. Pure; loads under plain
// Node.

'use strict';

const HOUR = 3600 * 1000;
// A read of what's new this often; a full read (it catches deletions, which a
// `since` read can't see) once a day.
const INCREMENTAL_EVERY_MS = 6 * HOUR;
const FULL_EVERY_MS = 24 * HOUR;

// An item → a Collection row shaped like a Local Files one. Its source is
// marked `fromLibrary` at full confidence: the enrichment gate then treats it
// like a local file (a 50k-track server must not fire a search per track on
// every service), and the merge carries it to every row of that song. No art
// on the row or the source: a server's cover URL can carry its token, and the
// art pipeline (getAlbumArt) finds covers. Null for an item it can't use.
function libraryRow(pluginId, item) {
  if (!item || !item.title || !item.artist || !item.source || !item.source.id) return null;
  const { albumArt, ...source } = item.source;
  return {
    id: String(item.source.id),
    title: item.title,
    artist: item.artist,
    album: item.album || '',
    albumArtist: item.albumArtist || item.artist,
    trackNumber: item.trackNumber || 0,
    discNumber: item.discNumber || 1,
    duration: item.duration || 0,
    year: item.year || null,
    indexedAt: Number.isFinite(item.addedAt) && item.addedAt > 0 ? item.addedAt * 1000 : null,
    albumArt: null,
    sources: { [pluginId]: { ...source, confidence: 1, fromLibrary: true } },
  };
}

// A page of rows into the cached list: `replace` starts a full read over, any
// other page updates rows by id and adds new ones. Never mutates.
function applyLibraryPage(rows, pageRows, { replace = false } = {}) {
  const base = replace ? [] : (Array.isArray(rows) ? rows : []);
  const at = new Map(base.map((r, i) => [r.id, i]));
  const out = base.slice();
  for (const r of pageRows || []) {
    if (!r || !r.id) continue;
    if (at.has(r.id)) out[at.get(r.id)] = r;
    else { at.set(r.id, out.length); out.push(r); }
  }
  return out;
}

// What a cached entry needs next: a full read (nothing cached, the plug-in's
// settings changed, a day since the last full read, or `force`), a read of
// what's new since the last read (6 hours since it), or null.
//   entry: { configKey, fullAt, readAt } (ms)
function refreshPlan(entry, { now = Date.now(), configKey: key, force = false } = {}) {
  if (!entry || force || entry.configKey !== key || !entry.fullAt || now - entry.fullAt >= FULL_EVERY_MS) {
    return { full: true, since: null };
  }
  if (!entry.readAt || now - entry.readAt >= INCREMENTAL_EVERY_MS) {
    return { full: false, since: Math.floor((entry.readAt || entry.fullAt) / 1000) };
  }
  return null;
}

// A short, stable key for what a plug-in's library depends on (its config:
// the servers and libraries chosen, the account): a hash, so no credential is
// ever stored with the cache.
function configKey(config) {
  const stable = (v) => {
    if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
    if (v && typeof v === 'object') return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
    return JSON.stringify(v === undefined ? null : v);
  };
  const s = stable(config || {});
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

// Whether the Collection shows a plug-in's library: it declares the
// capability, it's turned on, its "Show my library in the Collection" switch
// isn't off, and it's set up (its isConfigured) and not known to be signed
// out (`signedIn === false`, the host's verdict).
function showsLibrary(plugin, { active, libraryOff, config, signedIn } = {}) {
  if (!plugin || !plugin.capabilities || !plugin.capabilities.library) return false;
  if (!active || libraryOff || signedIn === false) return false;
  if (typeof plugin.isConfigured === 'function' && !plugin.isConfigured(config || {})) return false;
  return true;
}

// Read a plug-in's library by `plan` (refreshPlan's answer): every page of a
// full read, or of what's new since `plan.since`, applied to `previousRows`.
// Resolves to the new row list; throws when a page fails, so the caller keeps
// the cached list and tries again later (never an empty library from an
// outage). `maxPages` bounds a runaway cursor.
async function readLibrary(plugin, config, { pluginId, plan, previousRows = [], maxPages = 500 } = {}) {
  let rows = plan.full ? [] : previousRows;
  let cursor = null;
  for (let page = 0; page < maxPages; page++) {
    const answer = await plugin.getLibrary(config, { since: plan.full ? null : plan.since, cursor });
    const pageRows = ((answer && answer.items) || []).map(item => libraryRow(pluginId, item)).filter(Boolean);
    rows = applyLibraryPage(rows, pageRows);
    cursor = answer && answer.next;
    if (!cursor) return rows;
  }
  throw new Error(`${pluginId} library read stopped after ${maxPages} pages`);
}

module.exports = {
  INCREMENTAL_EVERY_MS, FULL_EVERY_MS,
  libraryRow, applyLibraryPage, refreshPlan, configKey, showsLibrary, readLibrary,
};
