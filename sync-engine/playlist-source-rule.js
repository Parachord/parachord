/**
 * Which copy of a playlist is the original (parachord#1707).
 *
 * Each client keeps its own links (which service a playlist comes from, which
 * it's copied to), and those never leave the device. Two clients that meet the
 * same playlist on two services must still agree which one is the source, or
 * each reads the other's pushes as remote edits (parachord#1705: desktop held a
 * playlist as Spotify's while mobile held its Apple Music copy as the source).
 * So the answer comes only from what every client can see on the services:
 *
 *   1. A playlist carrying Parachord's marker is a copy of the playlist the
 *      marker names (`markerLine` writes it into a copy's description when a
 *      client creates one).
 *   2. A playlist you don't own is the source: no Parachord client can have
 *      created it, so a same-name playlist you own elsewhere is its copy.
 *   3. You own both: the providers' `playlistRules.sourceRank` decides (lower
 *      wins; Spotify 1, Apple Music 2, ListenBrainz 3). Arbitrary, but every
 *      client gets the same answer whatever order it synced in.
 *
 * Pure: no store, no network, no provider names. Mobile ports this function
 * and runs the same cases (tests/fixtures/playlist-source-rule-cases.json), so
 * the two clients can't drift; change both together.
 */

const MARKER_PREFIX = 'Synced by Parachord from ';
const MARKER_SEPARATOR = ' · ';

// What a service may have done to the marker's characters on the way back:
// Spotify returns descriptions HTML-escaped ("&#x2F;" for "/").
const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', middot: '·',
};
function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, code) => {
    if (code[0] === '#') {
      const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 ? String.fromCodePoint(n) : whole;
    }
    const named = ENTITIES[code.toLowerCase()];
    return named === undefined ? whole : named;
  });
}

/**
 * The marker line for a copy: "Synced by Parachord from <Service> · <link>".
 * `serviceName` is the source plug-in's manifest name; `link` its public link,
 * left out when it has none (an Apple Music library playlist).
 * @param {{ serviceName: string, link?: string|null }} source
 * @returns {string}
 */
function markerLine({ serviceName, link = null }) {
  const name = String(serviceName || '').trim();
  if (!name) throw new Error('markerLine needs the source service name');
  const url = link ? String(link).trim() : '';
  return url ? `${MARKER_PREFIX}${name}${MARKER_SEPARATOR}${url}` : `${MARKER_PREFIX}${name}`;
}

/**
 * The marker a description carries, or null. Reads the last one, after
 * undoing a service's HTML escaping.
 * @param {string|null|undefined} description
 * @returns {{ serviceName: string, link: string|null }|null}
 */
function parseMarker(description) {
  if (typeof description !== 'string' || !description) return null;
  const text = decodeEntities(description);
  const at = text.lastIndexOf(MARKER_PREFIX);
  if (at < 0) return null;
  const rest = text.slice(at + MARKER_PREFIX.length).trim();
  if (!rest) return null;
  const sep = rest.indexOf(MARKER_SEPARATOR.trim());
  const serviceName = (sep < 0 ? rest : rest.slice(0, sep)).trim();
  const tail = sep < 0 ? '' : rest.slice(sep + 1).trim();
  const link = /^https?:\/\/\S+$/i.test(tail) ? tail : null;
  if (!serviceName) return null;
  return { serviceName, link };
}

/**
 * The description without its marker, for showing a copy's description.
 * @param {string|null|undefined} description
 * @returns {string}
 */
function withoutMarker(description) {
  if (typeof description !== 'string') return '';
  const text = decodeEntities(description);
  const at = text.lastIndexOf(MARKER_PREFIX);
  return (at < 0 ? text : text.slice(0, at)).trim();
}

/**
 * A copy's description: its own text, then the marker, replacing a marker it
 * already had. With `maxLength` (Spotify allows 300), the text is shortened
 * with "…" so the marker always fits whole.
 * @param {string|null|undefined} description
 * @param {string} marker - from markerLine
 * @param {number} [maxLength]
 * @returns {string}
 */
function withMarker(description, marker, maxLength) {
  let own = withoutMarker(description);
  if (Number.isFinite(maxLength) && maxLength > 0) {
    if (marker.length >= maxLength) return marker.slice(0, maxLength);
    const room = maxLength - marker.length - 1; // the space between
    if (own.length > room) own = room > 1 ? `${own.slice(0, room - 1).trimEnd()}…` : '';
  }
  return own ? `${own} ${marker}` : marker;
}

/**
 * The key two services' copies of one playlist share by name: trimmed and
 * lowercased (mobile's `name.trim().lowercase()`).
 * @param {string|null|undefined} name
 * @returns {string}
 */
function playlistNameKey(name) {
  return typeof name === 'string' ? name.trim().toLowerCase() : '';
}

/**
 * @typedef {Object} SourceCandidate
 * @property {string} providerId
 * @property {string} externalId
 * @property {boolean} [isOwnedByUser] - false only when someone else owns it
 * @property {number} [rank] - the provider's playlistRules.sourceRank (lower wins)
 * @property {{ providerId: string, externalId?: string|null }|null} [markedFrom]
 *   - the marker, resolved by the caller (plug-in registry) to the playlist it names
 */

const byRank = (a, b) => {
  const ra = Number.isFinite(a.rank) ? a.rank : Infinity;
  const rb = Number.isFinite(b.rank) ? b.rank : Infinity;
  if (ra !== rb) return ra < rb ? -1 : 1;
  if (a.providerId !== b.providerId) return a.providerId < b.providerId ? -1 : 1;
  return String(a.externalId) < String(b.externalId) ? -1 : String(a.externalId) > String(b.externalId) ? 1 : 0;
};

/**
 * Given the playlists that are one playlist on different services, which is
 * the source. Copies are the rest you own; a playlist someone else owns that
 * isn't the source is never a copy (`others`): Parachord can't have made it.
 * @param {SourceCandidate[]} candidates
 * @returns {{ source: SourceCandidate, copies: SourceCandidate[], others: SourceCandidate[], reason: 'only'|'marker'|'not-owned'|'order' }|null}
 */
function pickPlaylistSource(candidates) {
  const all = (candidates || []).filter(c => c && c.providerId && c.externalId);
  if (all.length === 0) return null;
  const result = (source, reason) => ({
    source,
    copies: all.filter(c => c !== source && c.isOwnedByUser !== false).sort(byRank),
    others: all.filter(c => c !== source && c.isOwnedByUser === false).sort(byRank),
    reason,
  });
  if (all.length === 1) return result(all[0], 'only');

  // 1. A marked playlist you own is a copy of the one its marker names, when
  //    that one is here. If every playlist is marked (copies of copies, or a
  //    marker pointing round in a circle), the markers decide nothing.
  const names = (c) => all.some(o => o !== c
    && o.providerId === c.markedFrom.providerId
    && (!c.markedFrom.externalId || String(o.externalId) === String(c.markedFrom.externalId)));
  const marked = all.filter(c => c.markedFrom && c.markedFrom.providerId && c.isOwnedByUser !== false && names(c));
  let pool = all.filter(c => !marked.includes(c));
  if (pool.length === 0) pool = all;
  else if (pool.length === 1) return result(pool[0], 'marker');

  // 2. Someone else's playlist is the source.
  const notOwned = pool.filter(c => c.isOwnedByUser === false).sort(byRank);
  if (notOwned.length > 0) return result(notOwned[0], 'not-owned');

  // 3. You own them all: the service order.
  return result([...pool].sort(byRank)[0], 'order');
}

module.exports = {
  MARKER_PREFIX,
  markerLine,
  parseMarker,
  withoutMarker,
  withMarker,
  playlistNameKey,
  pickPlaylistSource,
};
